#pragma once
#include <Arduino.h>
#include "nrf_gateway.h"

// Uzaktan firmware guncelleme (sunucudan "ota" mesaji, firmware 2.5+).
//
// Gateway: dosyayi url'den akisla indirir, OTA bolumune yazarken SHA-256
// ozetini hesaplar; sonunda ozeti ve ECDSA P-256 imzasini (include/ota_pubkey.h)
// dogrular. Dogrulama gecmezse yazilan bolum etkinlestirilmez (eski surum
// calismaya devam eder). Basariliysa yeniden baslar; sunucu basariyi gateway
// yeni surumle baglaninca kesinlestirir.
//
// Etiket (ESL): gateway dosyayi indirirken nRF ile etikete aktarir
// (B1 START, B2 DATA, B3 END), sonunda imzayi dogrular ve etikete B6 COMMIT
// (ya da B5 ABORT) gonderir. Etiket COMMIT almadan yeni yazilimi etkinlestirmez.
// Protokol: docs/esl-komutlari.md

#define OTA_PKT_START  0xB1
#define OTA_PKT_DATA   0xB2
#define OTA_PKT_END    0xB3
#define OTA_PKT_STATUS 0xB4
#define OTA_PKT_ABORT  0xB5
#define OTA_PKT_COMMIT 0xB6
#define OTA_DATA_PER_PACKET 29

struct OtaJob {
    String reqId;
    String target;     // "gateway" | "esl"
    String serial;     // esl icin
    String url;
    String sha256;     // hex
    String signature;  // base64 (DER)
    String version;
    size_t size = 0;
};

// status: "downloading" | "verifying" | "flashing" | "success" | "failed"
typedef void (*OtaReport)(const OtaJob &job, const char *status, int progress, const String &message);
typedef void (*OtaPoll)();

// Basariliysa true (gateway: yeniden baslatma cagirana kalir).
bool Ota_RunGateway(const OtaJob &job, OtaReport report, OtaPoll poll);
bool Ota_RunEsl(const OtaJob &job, const uint8_t addr[NRF_ADDR_LEN], OtaReport report, OtaPoll poll);
