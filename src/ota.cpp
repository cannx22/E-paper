#include "ota.h"
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Update.h>
#include "mbedtls/pk.h"
#include "mbedtls/md.h"
#include "mbedtls/base64.h"
// SHA-256: Arduino-ESP32 3.x/4.x Hash kutuphanesi (mbedtls 4'te sha256.h kaldirildi);
// eski cekirdekte mbedtls dogrudan kullanilir.
#if __has_include(<SHA2Builder.h>)
#include <SHA2Builder.h>
#define OTA_SHA_BUILDER 1
#else
#include "mbedtls/sha256.h"
#endif
#if __has_include("psa/crypto.h")
#include "psa/crypto.h"
#define OTA_PSA 1
#endif
#include "ota_pubkey.h"
#include "gw_log.h"

static const size_t BUF_LEN = 1024;

// Cekirdek surumunden bagimsiz SHA-256
struct Sha256 {
#ifdef OTA_SHA_BUILDER
    SHA256Builder b;
    void begin() { b.begin(); }
    void add(const uint8_t *p, size_t n) { b.add(p, n); }
    void finish(uint8_t out[32]) { b.calculate(); b.getBytes(out); }
#else
    mbedtls_sha256_context c;
    void begin() { mbedtls_sha256_init(&c); mbedtls_sha256_starts(&c, 0); }
    void add(const uint8_t *p, size_t n) { mbedtls_sha256_update(&c, p, n); }
    void finish(uint8_t out[32]) { mbedtls_sha256_finish(&c, out); mbedtls_sha256_free(&c); }
#endif
};
static const uint8_t PKT_TRIES = 3;

static String toHex(const uint8_t *b, size_t n) {
    static const char *h = "0123456789abcdef";
    String s;
    s.reserve(n * 2);
    for (size_t i = 0; i < n; i++) { s += h[b[i] >> 4]; s += h[b[i] & 15]; }
    return s;
}

// SHA-256 ozetinin imzasini dogrular (sunucu: crypto.sign('SHA256'), DER).
static bool verifySignature(const uint8_t hash[32], const String &sigB64, String &err) {
    if (strlen(OTA_PUBKEY_PEM) < 60) {
        err = "imza acik anahtari tanimli degil (include/ota_pubkey.h); imzasiz guncelleme kabul edilmez";
        return false;
    }
    uint8_t sig[160];
    size_t sigLen = 0;
    if (mbedtls_base64_decode(sig, sizeof(sig), &sigLen, (const unsigned char *)sigB64.c_str(), sigB64.length()) != 0) {
        err = "imza cozulemedi";
        return false;
    }
#ifdef OTA_PSA
    psa_crypto_init();
#endif
    mbedtls_pk_context pk;
    mbedtls_pk_init(&pk);
    int rc = mbedtls_pk_parse_public_key(&pk, (const unsigned char *)OTA_PUBKEY_PEM, strlen(OTA_PUBKEY_PEM) + 1);
    if (rc == 0) rc = mbedtls_pk_verify(&pk, MBEDTLS_MD_SHA256, hash, 32, sig, sigLen);
    mbedtls_pk_free(&pk);
    if (rc != 0) {
        err = "imza dogrulanamadi (kod " + String(rc) + ")";
        return false;
    }
    return true;
}

struct Stream_ {
    HTTPClient http;
    WiFiClient *client = nullptr;
    ~Stream_() { http.end(); delete client; }
};

static bool openUrl(Stream_ &st, const String &url, int &len, String &err) {
    if (url.startsWith("https://")) {
        WiFiClientSecure *c = new WiFiClientSecure();
        // Sertifika dogrulanmaz; butunluk SHA-256 + ECDSA imzasiyla saglanir.
        c->setInsecure();
        st.client = c;
    } else {
        st.client = new WiFiClient();
    }
    if (!st.http.begin(*st.client, url)) {
        err = "indirme adresi acilamadi";
        return false;
    }
    st.http.setTimeout(20000);
    int code = st.http.GET();
    if (code != 200) {
        err = "indirme hatasi (HTTP " + String(code) + ")";
        return false;
    }
    len = st.http.getSize();
    return true;
}

bool Ota_RunGateway(const OtaJob &job, OtaReport report, OtaPoll poll) {
    GwLog.printf("[ota] gateway guncellemesi %s (%u byte)\n", job.version.c_str(), (unsigned)job.size);
    report(job, "downloading", 0, "");
    Stream_ st;
    int len = 0;
    String err;
    if (!openUrl(st, job.url, len, err)) { report(job, "failed", 0, err); return false; }
    if (len > 0 && (size_t)len != job.size) { report(job, "failed", 0, "dosya boyutu beklenenden farkli"); return false; }
    if (!Update.begin(job.size)) { report(job, "failed", 0, String("OTA bolumu acilamadi: ") + Update.errorString()); return false; }

    Sha256 sha;
    sha.begin();
    uint8_t *buf = (uint8_t *)malloc(BUF_LEN);
    WiFiClient *s = st.http.getStreamPtr();
    size_t done = 0;
    int lastPct = -1;
    unsigned long lastData = millis();
    while (done < job.size) {
        size_t avail = s->available();
        if (!avail) {
            if (!s->connected() || millis() - lastData > 20000) break;
            delay(5);
            if (poll) poll();
            continue;
        }
        size_t n = s->readBytes(buf, min(avail, min(BUF_LEN, job.size - done)));
        if (n == 0) continue;
        lastData = millis();
        sha.add(buf, n);
        if (Update.write(buf, n) != n) {
            err = String("yazma hatasi: ") + Update.errorString();
            break;
        }
        done += n;
        int pct = (int)(done * 100 / job.size);
        if (pct / 10 != lastPct / 10) { lastPct = pct; report(job, "downloading", pct, ""); }
        if (poll) poll();
    }
    free(buf);
    uint8_t hash[32];
    sha.finish(hash);
    if (err.length() || done != job.size) {
        Update.abort();
        report(job, "failed", lastPct, err.length() ? err : String("indirme yarim kaldi"));
        return false;
    }
    report(job, "verifying", 100, "");
    if (!toHex(hash, 32).equalsIgnoreCase(job.sha256)) {
        Update.abort();
        report(job, "failed", 100, "SHA-256 tutmadi (dosya bozuk)");
        return false;
    }
    if (!verifySignature(hash, job.signature, err)) {
        Update.abort();
        report(job, "failed", 100, err);
        return false;
    }
    if (!Update.end(true)) {
        report(job, "failed", 100, String("etkinlestirilemedi: ") + Update.errorString());
        return false;
    }
    report(job, "success", 100, "dogrulandi, yeniden baslatiliyor");
    GwLog.println("[ota] basarili, yeniden baslatiliyor");
    return true;
}

// ---- Etikete aktarim ----
static uint32_t crcUpdate(uint32_t crc, const uint8_t *p, size_t n) {
    crc = ~crc;
    while (n--) {
        crc ^= *p++;
        for (int k = 0; k < 8; k++) crc = (crc >> 1) ^ (0xEDB88320u & (0 - (crc & 1)));
    }
    return ~crc;
}

static bool sendPkt(const uint8_t *pkt, uint8_t len) {
    for (uint8_t t = 0; t < PKT_TRIES; t++) {
        if (NrfGateway_Write(pkt, len, nullptr, nullptr)) return true;
        delay(3 + t * 5);
    }
    return false;
}

static void putU32(uint8_t *p, uint32_t v) { p[0] = v; p[1] = v >> 8; p[2] = v >> 16; p[3] = v >> 24; }

bool Ota_RunEsl(const OtaJob &job, const uint8_t addr[NRF_ADDR_LEN], OtaReport report, OtaPoll poll) {
    GwLog.printf("[ota] etiket %s guncellemesi %s (%u byte)\n", job.serial.c_str(), job.version.c_str(), (unsigned)job.size);
    report(job, "downloading", 0, "");
    Stream_ st;
    int len = 0;
    String err;
    if (!openUrl(st, job.url, len, err)) { report(job, "failed", 0, err); return false; }
    uint32_t packets = (job.size + OTA_DATA_PER_PACKET - 1) / OTA_DATA_PER_PACKET;
    if (packets > 0xFFFF) { report(job, "failed", 0, "dosya etiket icin cok buyuk"); return false; }

    NrfGateway_OpenTarget(addr);
    NrfGateway_FlushRx();
    NrfGateway_ResetStats();

    // START: [B1][boyut u32][surum maj][min][yama][sha256 ilk 8 bayt]
    uint8_t pkt[32];
    pkt[0] = OTA_PKT_START;
    putU32(pkt + 1, job.size);
    int vmaj = 0, vmin = 0, vpat = 0;
    sscanf(job.version.c_str(), "%d.%d.%d", &vmaj, &vmin, &vpat);
    pkt[5] = vmaj; pkt[6] = vmin; pkt[7] = vpat;
    for (int i = 0; i < 8; i++) pkt[8 + i] = (uint8_t)strtoul(job.sha256.substring(i * 2, i * 2 + 2).c_str(), nullptr, 16);
    if (!sendPkt(pkt, 16)) { report(job, "failed", 0, "etikete ulasilamadi (MAX_RT)"); return false; }

    Sha256 sha;
    sha.begin();
    uint32_t crc = 0;
    WiFiClient *s = st.http.getStreamPtr();
    uint8_t chunk[OTA_DATA_PER_PACKET];
    size_t done = 0;
    int lastPct = -1;
    unsigned long lastData = millis();
    uint32_t seq = 0;
    while (done < job.size) {
        size_t want = min((size_t)OTA_DATA_PER_PACKET, job.size - done);
        size_t got = 0;
        while (got < want) {
            if (s->available()) { got += s->readBytes(chunk + got, want - got); lastData = millis(); }
            else if (!s->connected() || millis() - lastData > 20000) break;
            else delay(2);
        }
        if (got < want) { err = "indirme yarim kaldi"; break; }
        sha.add(chunk, want);
        crc = crcUpdate(crc, chunk, want);
        pkt[0] = OTA_PKT_DATA;
        pkt[1] = seq & 0xFF;
        pkt[2] = (seq >> 8) & 0xFF;
        memcpy(pkt + 3, chunk, want);
        if (!sendPkt(pkt, 3 + want)) { err = "paket #" + String(seq) + " gonderilemedi (MAX_RT)"; break; }
        seq++;
        done += want;
        int pct = (int)(done * 100 / job.size);
        if (pct / 10 != lastPct / 10) { lastPct = pct; report(job, "flashing", pct, ""); }
        if (poll && (seq % 64) == 0) poll();
    }
    uint8_t hash[32];
    sha.finish(hash);
    uint8_t abortPkt[1] = {OTA_PKT_ABORT};
    if (err.length()) {
        sendPkt(abortPkt, 1);
        report(job, "failed", lastPct, err);
        return false;
    }
    // END: [B3][paket sayisi u16][CRC32]
    pkt[0] = OTA_PKT_END;
    pkt[1] = packets & 0xFF;
    pkt[2] = (packets >> 8) & 0xFF;
    putU32(pkt + 3, crc);
    if (!sendPkt(pkt, 7)) { report(job, "failed", 100, "bitis paketi gonderilemedi"); return false; }

    report(job, "verifying", 100, "");
    if (!toHex(hash, 32).equalsIgnoreCase(job.sha256) || !verifySignature(hash, job.signature, err)) {
        sendPkt(abortPkt, 1);
        report(job, "failed", 100, err.length() ? err : String("SHA-256 tutmadi"));
        return false;
    }
    // COMMIT: [B6][CRC32] -> etiket CRC'yi kontrol edip yeni yazilimi etkinlestirir
    pkt[0] = OTA_PKT_COMMIT;
    putU32(pkt + 1, crc);
    if (!sendPkt(pkt, 5)) { report(job, "failed", 100, "onay paketi gonderilemedi"); return false; }
    // STATUS: [B4] -> ACK payload [B4][durum][CRC32]
    for (int t = 0; t < 10; t++) {
        delay(100);
        uint8_t ack[32];
        uint8_t ackLen = 0;
        uint8_t st1[1] = {OTA_PKT_STATUS};
        if (NrfGateway_Write(st1, 1, ack, &ackLen) && ackLen >= 2 && ack[0] == OTA_PKT_STATUS) {
            if (ack[1] == 0) { report(job, "success", 100, "etiket yeni yazilimi kabul etti"); return true; }
            if (ack[1] != 6) { report(job, "failed", 100, "etiket reddetti (durum " + String(ack[1]) + ")"); return false; }
        }
        if (poll) poll();
    }
    report(job, "failed", 100, "etiket durum bildirmedi");
    return false;
}
