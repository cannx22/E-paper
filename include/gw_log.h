#pragma once
#include <Arduino.h>
#include <ArduinoJson.h>

// Gateway logu: Serial'e yazilan her sey ayni zamanda son GW_LOG_LINES
// satirlik bir halka tampona alinir. Sunucu "log_request" ile isteyince
// (panelde Gateway -> Log ve Teshis -> Loglari Al) bu satirlar gonderilir.
// Satir basina calisma suresi (sn) eklenir: "[0450] ...".
#define GW_LOG_LINES     80
#define GW_LOG_LINE_LEN  160

class GwLogClass : public Print {
public:
    size_t write(uint8_t c) override;
    size_t write(const uint8_t *buf, size_t size) override;
    // Son n satiri (eskiden yeniye) diziye ekler.
    void lines(JsonArray out, size_t n);
private:
    char ring[GW_LOG_LINES][GW_LOG_LINE_LEN];
    size_t head = 0;      // siradaki yazilacak satir
    size_t count = 0;     // dolu satir sayisi
    char cur[GW_LOG_LINE_LEN];
    size_t curLen = 0;
    void commit();
};

extern GwLogClass GwLog;
