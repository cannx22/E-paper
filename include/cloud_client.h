#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>

// Bulut sunucu baglantisi (server/src/gateways.js ile ayni protokol).
// Gateway NAT/modem arkasinda oldugu icin baglantiyi kendisi acar ve acik
// tutar: ws(s)://<sunucu>/ws/gateway. Baglaninca "hello" ile kimligini
// (MAC) ve cihaza ozel gizli anahtarini bildirir; sunucu etiket verisini
// "send" mesajiyla yollar, gateway hemen "ack" ile aldigini bildirir, nRF24
// ile gonderip sonucu "result" ile cevaplar.
//
// Firmware 2.5: device_cmd (etiket komutlari), config (kanal / ag), log_request,
// diag, ota; gateway -> sunucu: device_telemetry, button, ota_status,
// late_result (baglanti koparken biten gonderimin sonucu).

// "send" mesaji geldiginde cagrilir: fields icindeki etiket alanlarini board
// ("ESA"/"ESB") adresine gonderir, sonucu message'a yazar.
typedef bool (*CloudSendHandler)(JsonObjectConst fields, const String &board, String &message);

// "send_image" mesaji ve ardindan gelen ikili (binary) veri tamamlaninca
// cagrilir (resim modu, docs/resim-modu.md): blob'u serial seri numarali
// aliciya gonderir, sonucu message'a yazar.
typedef bool (*CloudImageHandler)(const String &serial, const uint8_t *blob, size_t len, String &message);

// "command" mesaji geldiginde cagrilir ("restart", "wifi_reset").
typedef void (*CloudCommandHandler)(const String &command);

// "device_cmd": [0xA5][code][data] etikete gonderilir; info'ya etiketten
// gelen bilgi (quality, batteryMv, temp, fw, page) yazilir.
typedef bool (*CloudDeviceCmdHandler)(const String &serial, uint8_t code, const uint8_t *data, uint8_t len, JsonObject info, String &message);
// "config": {channel, net:{mode, ip, mask, gateway, dns, proxy, vlan}}
typedef void (*CloudConfigHandler)(JsonObjectConst cfg);
// "diag": result'a teshis sonucu yazilir (serials: ping atilacak etiketler)
typedef void (*CloudDiagHandler)(JsonArrayConst serials, JsonObject result);
// "ota": firmware guncellemesi (ota.h)
typedef void (*CloudOtaHandler)(JsonObjectConst msg);

struct CloudConfig {
    String url;        // ornek: "wss://etiket.1.2.3.4.sslip.io/ws/gateway"
    String gatewayId;  // MAC adresi, 12 hex (buyuk harf)
    String secret;     // cihaza ozel rastgele anahtar (NVS'de saklanir)
    String fwVersion;
    bool nrfReady = false;
};

struct CloudHandlers {
    CloudDeviceCmdHandler onDeviceCmd = nullptr;
    CloudConfigHandler onConfig = nullptr;
    CloudDiagHandler onDiag = nullptr;
    CloudOtaHandler onOta = nullptr;
};

// URL gecersizse false doner (baglanti denenmez).
bool CloudClient_Begin(const CloudConfig &cfg, CloudSendHandler onSend, CloudCommandHandler onCommand);
void CloudClient_Loop();
// Resim modu isleyicisini kaydeder (verilmezse send_image reddedilir).
void CloudClient_SetImageHandler(CloudImageHandler onImage);
void CloudClient_SetHandlers(const CloudHandlers &h);
// Uzun suren nRF gonderimi sirasinda WebSocket baglantisini canli tutar
// (ping/pong). Sadece gonderim isleyicisinin icinden cagrilir.
void CloudClient_Poll();
bool CloudClient_IsConnected();

// Etiket telemetrisi (her gonderimden sonra): baglanti kalitesi %0-100,
// varsa pil (mV), sicaklik, firmware, sayfa. Degeri bilinmeyen alan -1 / "".
void CloudClient_SendDeviceTelemetry(const String &serial, int quality, int batteryMv, int temp, const String &fw, int page);
void CloudClient_SendButton(const String &serial, int button, const String &event);
void CloudClient_SendOtaStatus(const String &reqId, const char *status, int progress, const String &message, const String &version);

// url'yi parcalarina ayirir; "ws://", "wss://", "http://", "https://" kabul
// edilir, yol verilmemisse "/ws/gateway" kullanilir.
bool CloudClient_ParseUrl(const String &url, bool &tls, String &host, uint16_t &port, String &path);
