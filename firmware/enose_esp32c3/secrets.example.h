#pragma once

// Salin file ini menjadi "secrets.h" lalu isi dengan kredensial asli Anda.
// File "secrets.h" sudah di-gitignore dan tidak boleh di-commit.

#define SECRET_WIFI_SSID     "NAMA_WIFI_ANDA"
#define SECRET_WIFI_PASS     "PASSWORD_WIFI_ANDA"
#define SECRET_DASHBOARD_URL "http://192.168.1.100:3000/api/ingest"

// Opsional jika ENABLE_BLYNK = 1
#define SECRET_BLYNK_TEMPLATE_ID   "TMPL_PLACEHOLDER"
#define SECRET_BLYNK_TEMPLATE_NAME "E Nose Tempe"
#define SECRET_BLYNK_AUTH_TOKEN    "BLYNK_TOKEN_PLACEHOLDER"
