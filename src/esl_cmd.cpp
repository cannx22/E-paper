#include "esl_cmd.h"

static const uint8_t CMD_TRIES = 3;
static const uint16_t STATUS_DELAY_MS = 15;
static const uint8_t STATUS_TRIES = 4;

const char *EslCmd_StatusText(uint8_t status) {
    switch (status) {
        case 0: return "tamam";
        case 1: return "etiket bu komutu desteklemiyor";
        case 2: return "gecersiz parametre";
        case 3: return "etiket mesgul";
        default: return "bilinmeyen durum";
    }
}

EslCmdResult EslCmd_Send(const uint8_t addr[NRF_ADDR_LEN], uint8_t code, const uint8_t *data, uint8_t len) {
    EslCmdResult r;
    if (len > 30) len = 30;
    uint8_t pkt[32];
    pkt[0] = ESL_PKT_CMD;
    pkt[1] = code;
    if (len) memcpy(pkt + 2, data, len);

    NrfGateway_OpenTarget(addr);
    NrfGateway_FlushRx();
    NrfGateway_ResetStats();

    bool sent = false;
    for (uint8_t t = 0; t < CMD_TRIES && !sent; t++) {
        sent = NrfGateway_Write(pkt, 2 + len, nullptr, nullptr);
        if (!sent) delay(3 + t * 5);
    }
    if (!sent) {
        r.quality = 0;
        r.message = "HATA: MAX_RT (etiket cevap vermedi)";
        return r;
    }

    // Durum oku: etiketin hazirladigi ACK payload'u
    uint8_t rd[2] = {ESL_PKT_CMD, ESL_CMD_READ_STATUS};
    for (uint8_t t = 0; t < STATUS_TRIES && !r.hasInfo; t++) {
        delay(STATUS_DELAY_MS);
        uint8_t ack[32];
        uint8_t ackLen = 0;
        if (NrfGateway_Write(rd, 2, ack, &ackLen) && ackLen >= 3 && ack[0] == ESL_PKT_CMD && ack[1] == code) {
            r.status = ack[2];
            r.hasInfo = true;
            if (ackLen >= 9) {
                r.hasTelemetry = true;
                r.batteryMv = (uint16_t)ack[3] | ((uint16_t)ack[4] << 8);
                r.temp = (int8_t)ack[5];
                r.fwMajor = ack[6];
                r.fwMinor = ack[7];
                r.page = ack[8];
            }
        }
    }
    r.quality = NrfGateway_LinkQuality();
    if (!r.hasInfo) {
        // Eski alici yazilimi komutu bilmiyor ama paketi donanim seviyesinde aldi.
        r.ok = true;
        r.message = "OK: komut iletildi (etiket durum bildirmedi; alici yazilimi komutlari desteklemiyor olabilir)";
        return r;
    }
    r.ok = r.status == 0;
    r.message = r.ok ? String("OK") : String("HATA: ") + EslCmd_StatusText(r.status);
    return r;
}
