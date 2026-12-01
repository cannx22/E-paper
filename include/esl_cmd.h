#pragma once
#include <Arduino.h>
#include "nrf_gateway.h"

// Etiket komutlari (firmware 2.5+). Ayrinti: docs/esl-komutlari.md
//
// Gateway -> etiket:  [0xA5][kod][veri ... (en fazla 30 byte)]
// Etiket ACK payload: [0xA5][kod][durum][pil mV lo][pil mV hi][sicaklik (int8, C)]
//                     [fw major][fw minor][ekrandaki sayfa]          = 9 byte
// durum: 0 = tamam, 1 = desteklenmiyor, 2 = gecersiz parametre, 3 = mesgul
//
// Etiket komutu hemen isleyip ACK payload'unu bir SONRAKI paket icin hazirlar
// (nRF24'te ACK payload onceden yuklenir). Bu yuzden gateway komutu gonderir,
// kisa bekler ve tek baytlik [0xA5][0x00] "durum oku" paketi gonderip cevabi
// okur.
#define ESL_PKT_CMD 0xA5

#define ESL_CMD_LED           0x01
#define ESL_CMD_PAGE          0x02
#define ESL_CMD_REFRESH       0x03
#define ESL_CMD_SLEEP         0x04
#define ESL_CMD_WAKE          0x05
#define ESL_CMD_INTERVAL      0x06
#define ESL_CMD_CLEAR         0x07
#define ESL_CMD_FACTORY_RESET 0x08
#define ESL_CMD_FIND          0x09
#define ESL_CMD_REMOVE        0x0A
#define ESL_CMD_PING          0x0B
#define ESL_CMD_READ_STATUS   0x00

struct EslCmdResult {
    bool ok = false;          // komut etikete ulasti (donanim ACK) ve etiket onayladi
    bool hasInfo = false;     // etiket durum baytini dondu
    bool hasTelemetry = false; // pil, sicaklik, fw, sayfa da geldi
    uint8_t status = 0xFF;
    uint16_t batteryMv = 0;
    int8_t temp = 0;
    uint8_t fwMajor = 0, fwMinor = 0;
    uint8_t page = 0;
    int quality = -1;         // baglanti kalitesi %0-100 (ARC'den), -1 bilinmiyor
    String message;
};

EslCmdResult EslCmd_Send(const uint8_t addr[NRF_ADDR_LEN], uint8_t code, const uint8_t *data, uint8_t len);
const char *EslCmd_StatusText(uint8_t status);
