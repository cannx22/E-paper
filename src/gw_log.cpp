#include "gw_log.h"

GwLogClass GwLog;

void GwLogClass::commit() {
    if (curLen == 0) return;
    char line[GW_LOG_LINE_LEN];
    int prefix = snprintf(line, sizeof(line), "[%04lu] ", (unsigned long)(millis() / 1000));
    size_t room = sizeof(line) - prefix - 1;
    size_t n = curLen < room ? curLen : room;
    memcpy(line + prefix, cur, n);
    line[prefix + n] = 0;
    memcpy(ring[head], line, sizeof(line));
    head = (head + 1) % GW_LOG_LINES;
    if (count < GW_LOG_LINES) count++;
    curLen = 0;
}

size_t GwLogClass::write(uint8_t c) {
    Serial.write(c);
    if (c == '\r') return 1;
    if (c == '\n') {
        commit();
        return 1;
    }
    if (curLen < sizeof(cur) - 1) cur[curLen++] = (char)c;
    return 1;
}

size_t GwLogClass::write(const uint8_t *buf, size_t size) {
    for (size_t i = 0; i < size; i++) write(buf[i]);
    return size;
}

void GwLogClass::lines(JsonArray out, size_t n) {
    if (n > count) n = count;
    size_t start = (head + GW_LOG_LINES - n) % GW_LOG_LINES;
    for (size_t i = 0; i < n; i++) out.add(ring[(start + i) % GW_LOG_LINES]);
}
