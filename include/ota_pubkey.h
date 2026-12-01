#pragma once

// Firmware imza acik anahtari (ECDSA P-256, PEM).
// Sunucu her firmware surumunu kendi ozel anahtariyla imzalar; gateway
// indirdigi dosyanin SHA-256 ozetini bu anahtarla dogrulamadan yazmaz.
//
// Anahtari panelden alin: Firmware (OTA) -> "Imza Acik Anahtari" -> Kopyala,
// asagidaki metnin yerine yapistirip firmware'i derleyin. Anahtar bos
// birakilirsa OTA reddedilir (imzasiz guncelleme kabul edilmez).
//
// Sunucunun ozel anahtari DATA_DIR/fw-sign.pem dosyasinda (ya da FW_SIGN_KEY
// ortam degiskeninde) durur; kaybolursa sahadaki gateway'ler yeni surumu
// kabul etmez - yedekleyin.
static const char OTA_PUBKEY_PEM[] = "";
