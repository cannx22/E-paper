#include "cloud_client.h"
#include <WiFi.h>
#include <WebSocketsClient.h>
#include "image_sender.h"
#include "nrf_gateway.h"
#include "gw_log.h"

static const char *DEFAULT_WS_PATH = "/ws/gateway";
static const uint32_t RECONNECT_INTERVAL_MS = 5000;
// Panelde calisma suresi / WiFi sinyali / bos bellek / hata durumu icin.
static const uint32_t TELEMETRY_INTERVAL_MS = 60000;
// Sunucu anahtari reddettiyse (bad_secret) her 5 sn'de bir denemek yerine
// seyrek dene - admin panelden "Anahtar Sifirla" yapilinca kendiliginden baglanir.
static const uint32_t REJECTED_RECONNECT_INTERVAL_MS = 60000;

static WebSocketsClient ws;
static CloudConfig g_cfg;
static CloudSendHandler g_onSend = nullptr;
static CloudCommandHandler g_onCommand = nullptr;
static bool g_connected = false;
static bool g_telemetryDue = false;
static unsigned long g_lastTelemetryMillis = 0;

// nRF gonderimi ~1 sn surebilir; WebSocket olay callback'i icinde degil,
// CloudClient_Loop() icinde (ws.loop() dondukten sonra) yapiyoruz.
static JsonDocument g_pendingJob;
static bool g_hasPendingJob = false;
static String g_pendingCommand;

// Resim modu: "send_image" mesajindan sonra gelen ikili parcalar burada
// birlestirilir; tamamlaninca CloudClient_Loop() icinde nRF ile gonderilir.
static CloudImageHandler g_onImage = nullptr;
struct PendingImage {
    String reqId;
    String serial;
    uint8_t *buf = nullptr;
    size_t size = 0;
    size_t received = 0;
    bool ready = false;   // tum veri geldi, gonderilmeyi bekliyor
};
static PendingImage g_img;
static bool g_inImageSend = false;

// Faz C (2.5): etiket komutu, teshis, OTA, log istegi. Radyo tek oldugu icin
// ayni anda tek is; gonderimle cakisirsa "mesgul" doner, sunucu tekrar dener.
static CloudHandlers g_h;
static JsonDocument g_pendingCmd;
static bool g_hasPendingCmd = false;
static JsonDocument g_pendingDiag;
static bool g_hasPendingDiag = false;
static JsonDocument g_pendingOta;
static bool g_hasPendingOta = false;
static JsonDocument g_pendingConfig;
static bool g_hasPendingConfig = false;
static String g_logReqId;
static int g_logLines = 0;

// Baglanti koparken biten gonderimin sonucu; yeniden baglaninca late_result.
struct LateResult { bool has = false; String serial; bool ok = false; String message; uint32_t crc = 0; };
static LateResult g_late;

static void freeImage() {
    if (g_img.buf) free(g_img.buf);
    g_img = PendingImage();
}

static bool isBusy() {
    return g_hasPendingJob || g_img.buf != nullptr || g_inImageSend || g_hasPendingCmd || g_hasPendingDiag || g_hasPendingOta;
}

bool CloudClient_ParseUrl(const String &url, bool &tls, String &host, uint16_t &port, String &path) {
    String rest;
    if (url.startsWith("wss://")) { tls = true; rest = url.substring(6); }
    else if (url.startsWith("https://")) { tls = true; rest = url.substring(8); }
    else if (url.startsWith("ws://")) { tls = false; rest = url.substring(5); }
    else if (url.startsWith("http://")) { tls = false; rest = url.substring(7); }
    else return false;

    int slash = rest.indexOf('/');
    String hostPort = (slash == -1) ? rest : rest.substring(0, slash);
    path = (slash == -1) ? String("") : rest.substring(slash);
    if (path.length() <= 1) path = DEFAULT_WS_PATH;

    int colon = hostPort.indexOf(':');
    if (colon == -1) {
        host = hostPort;
        port = tls ? 443 : 80;
    } else {
        host = hostPort.substring(0, colon);
        long p = hostPort.substring(colon + 1).toInt();
        if (p <= 0 || p > 65535) return false;
        port = (uint16_t)p;
    }
    return host.length() > 0;
}

static void sendJson(JsonDocument &doc) {
    String out;
    serializeJson(doc, out);
    ws.sendTXT(out);
}

static void sendHello() {
    JsonDocument doc;
    doc["type"] = "hello";
    doc["id"] = g_cfg.gatewayId;
    doc["secret"] = g_cfg.secret;
    doc["fw"] = g_cfg.fwVersion;
    doc["nrf"] = g_cfg.nrfReady;
    sendJson(doc);
}

static void sendTelemetry() {
    JsonDocument doc;
    doc["type"] = "telemetry";
    doc["uptime"] = millis() / 1000;
    doc["rssi"] = WiFi.RSSI();
    doc["ssid"] = WiFi.SSID();
    doc["heap"] = ESP.getFreeHeap();
    doc["nrf"] = g_cfg.nrfReady;
    uint32_t total = ESP.getHeapSize();
    if (total) doc["mem"] = (int)(100 - (uint64_t)ESP.getFreeHeap() * 100 / total);
    doc["temp"] = (int)temperatureRead();
    doc["channel"] = NrfGateway_Channel();
    doc["error"] = g_cfg.nrfReady ? "" : "nRF24 modulu baslatilamadi (kablo/pin baglantisini kontrol edin)";
    sendJson(doc);
    g_lastTelemetryMillis = millis();
}

static void sendResultInfo(const String &reqId, bool ok, const String &message, JsonObjectConst info) {
    JsonDocument doc;
    doc["type"] = "result";
    doc["reqId"] = reqId;
    doc["ok"] = ok;
    doc["message"] = message;
    if (!info.isNull()) doc["info"] = info;
    sendJson(doc);
}

static void sendLateResult() {
    if (!g_late.has) return;
    JsonDocument doc;
    doc["type"] = "late_result";
    doc["serial"] = g_late.serial;
    doc["ok"] = g_late.ok;
    doc["message"] = g_late.message;
    doc["crc"] = g_late.crc;
    sendJson(doc);
    GwLog.println("[bulut] baglanti koparken biten gonderimin sonucu bildirildi (late_result).");
    g_late = LateResult();
}

static void sendResult(const String &reqId, bool ok, const String &message) {
    JsonDocument doc;
    doc["type"] = "result";
    doc["reqId"] = reqId;
    doc["ok"] = ok;
    doc["message"] = message;
    sendJson(doc);
}

static void handleMessage(uint8_t *payload, size_t length) {
    JsonDocument doc;
    if (deserializeJson(doc, payload, length)) {
        GwLog.println("[bulut] gecersiz JSON mesaj, atlandi.");
        return;
    }
    String type = doc["type"] | "";

    if (type == "hello_ack" || type == "status") {
        String status = doc["status"] | "";
        String name = doc["name"] | "";
        ws.setReconnectInterval(RECONNECT_INTERVAL_MS);
        const char *label =
            status == "active"     ? "AKTIF" :
            status == "pending"    ? "BEKLEMEDE (merkez panelden kaydedilmeli)" :
            status == "registered" ? "KAYITLI (bayi hesabina eklenmeli - QR/sahiplenme kodu)" :
            status == "awaiting"   ? "BAGLANTI BEKLENIYOR" :
            status == "disabled"   ? "DEVRE DISI" : status.c_str();
        GwLog.print("[bulut] durum: ");
        GwLog.print(label);
        GwLog.print(" - isim: ");
        GwLog.println(name);
        if (type == "hello_ack") {
            g_telemetryDue = true;
            sendLateResult();
        }
    } else if (type == "send_image") {
        String reqId = doc["reqId"] | "";
        size_t size = doc["size"] | 0;
        if (isBusy()) {
            sendResult(reqId, false, "HATA: Gateway mesgul, onceki gonderim suruyor.");
            return;
        }
        if (!g_onImage) {
            sendResult(reqId, false, "HATA: Bu gateway firmware'i resim modunu desteklemiyor.");
            return;
        }
        if (size < IMG_HEADER_LEN || size > IMG_MAX_BLOB) {
            sendResult(reqId, false, "HATA: Goruntu boyutu gecersiz (" + String((unsigned)size) + " byte).");
            return;
        }
        uint8_t *buf = (uint8_t *)malloc(size);
        if (!buf) {
            sendResult(reqId, false, "HATA: Gateway bellegi yetersiz (" + String((unsigned)size) + " byte, bos " + String(ESP.getMaxAllocHeap()) + ").");
            return;
        }
        g_img.reqId = reqId;
        g_img.serial = doc["serial"] | "";
        g_img.buf = buf;
        g_img.size = size;
        g_img.received = 0;
        g_img.ready = false;
        GwLog.print("[bulut] resim istegi: seri ");
        GwLog.print(g_img.serial);
        GwLog.print(", ");
        GwLog.print((unsigned)size);
        GwLog.println(" byte bekleniyor.");
    } else if (type == "send") {
        if (isBusy()) {
            sendResult(doc["reqId"] | "", false, "HATA: Gateway mesgul, onceki gonderim suruyor.");
            return;
        }
        g_pendingJob = doc;
        g_hasPendingJob = true;
        // Sunucuya "aldim" bildir (kuyrukta durum: Gateway aldi); asil sonuc
        // nRF gonderimi bitince "result" ile gider.
        JsonDocument ack;
        ack["type"] = "ack";
        ack["reqId"] = doc["reqId"] | "";
        sendJson(ack);
    } else if (type == "command") {
        g_pendingCommand = doc["command"] | "";
    } else if (type == "device_cmd") {
        if (isBusy()) { sendResult(doc["reqId"] | "", false, "HATA: Gateway mesgul, onceki gonderim suruyor."); return; }
        if (!g_h.onDeviceCmd) { sendResult(doc["reqId"] | "", false, "HATA: Bu firmware etiket komutlarini desteklemiyor."); return; }
        g_pendingCmd = doc;
        g_hasPendingCmd = true;
        JsonDocument ack;
        ack["type"] = "ack";
        ack["reqId"] = doc["reqId"] | "";
        sendJson(ack);
    } else if (type == "config") {
        g_pendingConfig = doc;
        g_hasPendingConfig = true;
    } else if (type == "log_request") {
        g_logReqId = doc["reqId"] | "";
        g_logLines = doc["lines"] | 200;
    } else if (type == "diag") {
        if (isBusy()) {
            JsonDocument r;
            r["type"] = "diag_result";
            r["reqId"] = doc["reqId"] | "";
            r["result"]["busy"] = true;
            sendJson(r);
            return;
        }
        g_pendingDiag = doc;
        g_hasPendingDiag = true;
    } else if (type == "ota") {
        if (g_hasPendingOta) return;
        g_pendingOta = doc;
        g_hasPendingOta = true;
    } else if (type == "error") {
        String error = doc["error"] | "";
        GwLog.print("[bulut] sunucu baglantiyi reddetti: ");
        GwLog.println(error);
        if (error == "bad_secret") {
            GwLog.println("[bulut] Anahtar eslesmiyor - admin panelden bu gateway icin 'Anahtar Sifirla' yapin.");
            ws.setReconnectInterval(REJECTED_RECONNECT_INTERVAL_MS);
        }
    }
}

static void onEvent(WStype_t type, uint8_t *payload, size_t length) {
    switch (type) {
        case WStype_CONNECTED:
            g_connected = true;
            GwLog.println("[bulut] sunucuya baglandi, kimlik gonderiliyor...");
            sendHello();
            break;
        case WStype_DISCONNECTED:
            if (g_connected) GwLog.println("[bulut] sunucu baglantisi koptu, yeniden denenecek.");
            g_connected = false;
            // Yarim kalan resim aktarimi gecersiz; sunucu isi tekrar siraya alir.
            if (g_img.buf && !g_inImageSend) freeImage();
            break;
        case WStype_BIN:
            if (!g_img.buf || g_img.ready) {
                GwLog.println("[bulut] beklenmeyen ikili veri, atlandi.");
                break;
            }
            if (g_img.received + length > g_img.size) {
                GwLog.println("[bulut] resim verisi beklenenden uzun, iptal.");
                sendResult(g_img.reqId, false, "HATA: Goruntu verisi beklenenden uzun geldi.");
                freeImage();
                break;
            }
            memcpy(g_img.buf + g_img.received, payload, length);
            g_img.received += length;
            if (g_img.received == g_img.size) {
                g_img.ready = true;
                JsonDocument ack;
                ack["type"] = "ack";
                ack["reqId"] = g_img.reqId;
                sendJson(ack);
            }
            break;
        case WStype_TEXT:
            handleMessage(payload, length);
            break;
        default:
            break;
    }
}

bool CloudClient_Begin(const CloudConfig &cfg, CloudSendHandler onSend, CloudCommandHandler onCommand) {
    g_cfg = cfg;
    g_onSend = onSend;
    g_onCommand = onCommand;

    bool tls;
    String host, path;
    uint16_t port;
    if (!CloudClient_ParseUrl(cfg.url, tls, host, port, path)) {
        GwLog.print("[bulut] gecersiz sunucu adresi: '");
        GwLog.print(cfg.url);
        GwLog.println("' - WiFi kurulum sayfasindan duzeltin.");
        return false;
    }

    GwLog.print("[bulut] sunucu: ");
    GwLog.print(tls ? "wss://" : "ws://");
    GwLog.print(host); GwLog.print(':'); GwLog.print(port); GwLog.println(path);

    if (tls) {
        // Sertifika verilmedigi icin kutuphane setInsecure() kullanir: trafik
        // sifreli ama sunucu sertifikasi dogrulanmaz. Gateway'in kimligi
        // zaten sunucuda anahtarla dogrulaniyor.
        ws.beginSSL(host.c_str(), port, path.c_str());
    } else {
        ws.begin(host.c_str(), port, path.c_str());
    }
    ws.onEvent(onEvent);
    ws.setReconnectInterval(RECONNECT_INTERVAL_MS);
    // 15 sn'de bir ping; 3 sn icinde 2 pong gelmezse baglanti koptu sayilir.
    ws.enableHeartbeat(15000, 3000, 2);
    return true;
}

void CloudClient_Loop() {
    ws.loop();

    if (g_hasPendingJob) {
        String reqId = g_pendingJob["reqId"] | "";
        String board = g_pendingJob["board"] | "ESA";
        String message;
        bool ok = g_onSend ? g_onSend(g_pendingJob["fields"].as<JsonObjectConst>(), board, message) : false;
        g_pendingJob.clear();
        g_hasPendingJob = false;
        sendResult(reqId, ok, message);
    }

    if (g_img.ready && !g_inImageSend) {
        String reqId = g_img.reqId;
        String message;
        g_inImageSend = true;
        bool ok = g_onImage ? g_onImage(g_img.serial, g_img.buf, g_img.size, message) : false;
        g_inImageSend = false;
        if (g_connected) {
            sendResult(reqId, ok, message);
        } else {
            // Gonderim surerken baglanti koptu: sunucu isi tekrar siraya aldi;
            // yeniden baglaninca sonuc ve CRC ile bildirilir (ayni goruntu
            // ikinci kez gonderilmesin).
            g_late.has = true;
            g_late.serial = g_img.serial;
            g_late.ok = ok;
            g_late.message = message;
            g_late.crc = g_img.size >= 20 ? ((uint32_t)g_img.buf[16] | ((uint32_t)g_img.buf[17] << 8) | ((uint32_t)g_img.buf[18] << 16) | ((uint32_t)g_img.buf[19] << 24)) : 0;
        }
        freeImage();
    }

    if (g_hasPendingCmd) {
        String reqId = g_pendingCmd["reqId"] | "";
        String serial = g_pendingCmd["serial"] | "";
        JsonObjectConst args = g_pendingCmd["args"].as<JsonObjectConst>();
        uint8_t code = args["code"] | 0;
        uint8_t data[30];
        uint8_t len = 0;
        for (JsonVariantConst v : args["data"].as<JsonArrayConst>()) { if (len < sizeof(data)) data[len++] = v.as<uint8_t>(); }
        JsonDocument infoDoc;
        JsonObject info = infoDoc.to<JsonObject>();
        String message;
        bool ok = g_h.onDeviceCmd(serial, code, data, len, info, message);
        g_pendingCmd.clear();
        g_hasPendingCmd = false;
        sendResultInfo(reqId, ok, message, info);
    }

    if (g_hasPendingConfig) {
        if (g_h.onConfig) g_h.onConfig(g_pendingConfig.as<JsonObjectConst>());
        g_pendingConfig.clear();
        g_hasPendingConfig = false;
    }

    if (g_logReqId.length()) {
        JsonDocument r;
        r["type"] = "log";
        r["reqId"] = g_logReqId;
        GwLog.lines(r["lines"].to<JsonArray>(), g_logLines > 0 ? g_logLines : 200);
        sendJson(r);
        g_logReqId = "";
    }

    if (g_hasPendingDiag) {
        JsonDocument r;
        r["type"] = "diag_result";
        r["reqId"] = g_pendingDiag["reqId"] | "";
        JsonObject res = r["result"].to<JsonObject>();
        res["uptime"] = millis() / 1000;
        res["heap"] = ESP.getFreeHeap();
        res["maxAlloc"] = ESP.getMaxAllocHeap();
        res["rssi"] = WiFi.RSSI();
        res["nrf"] = g_cfg.nrfReady;
        res["channel"] = NrfGateway_Channel();
        if (g_h.onDiag) g_h.onDiag(g_pendingDiag["serials"].as<JsonArrayConst>(), res);
        g_pendingDiag.clear();
        g_hasPendingDiag = false;
        sendJson(r);
    }

    if (g_hasPendingOta) {
        if (g_h.onOta) g_h.onOta(g_pendingOta.as<JsonObjectConst>());
        g_pendingOta.clear();
        g_hasPendingOta = false;
    }

    if (g_connected && (g_telemetryDue || millis() - g_lastTelemetryMillis > TELEMETRY_INTERVAL_MS)) {
        g_telemetryDue = false;
        sendTelemetry();
    }

    if (g_pendingCommand.length() > 0) {
        String command = g_pendingCommand;
        g_pendingCommand = "";
        if (g_onCommand) g_onCommand(command);
    }
}

void CloudClient_SetImageHandler(CloudImageHandler onImage) {
    g_onImage = onImage;
}

void CloudClient_SetHandlers(const CloudHandlers &h) {
    g_h = h;
}

void CloudClient_SendDeviceTelemetry(const String &serial, int quality, int batteryMv, int temp, const String &fw, int page) {
    if (!g_connected) return;
    JsonDocument doc;
    doc["type"] = "device_telemetry";
    doc["serial"] = serial;
    if (quality >= 0) doc["quality"] = quality;
    if (batteryMv > 0) doc["batteryMv"] = batteryMv;
    if (temp > -100) doc["temp"] = temp;
    if (fw.length()) doc["fw"] = fw;
    if (page > 0) doc["page"] = page;
    sendJson(doc);
}

void CloudClient_SendButton(const String &serial, int button, const String &event) {
    if (!g_connected) return;
    JsonDocument doc;
    doc["type"] = "button";
    doc["serial"] = serial;
    doc["button"] = button;
    doc["event"] = event;
    sendJson(doc);
}

void CloudClient_SendOtaStatus(const String &reqId, const char *status, int progress, const String &message, const String &version) {
    if (!g_connected) return;
    JsonDocument doc;
    doc["type"] = "ota_status";
    doc["reqId"] = reqId;
    doc["status"] = status;
    doc["progress"] = progress;
    doc["message"] = message;
    doc["version"] = version;
    sendJson(doc);
    ws.loop();
}

void CloudClient_Poll() {
    ws.loop();
}

bool CloudClient_IsConnected() {
    return g_connected;
}
