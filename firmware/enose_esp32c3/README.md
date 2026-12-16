# Firmware E-Nose Tempe (ESP32-C3 SuperMini)

## Setup Kredensial Sebelum Compile
1. Salin `secrets.example.h` menjadi `secrets.h` di folder yang sama (`firmware/enose_esp32c3/secrets.h`).
2. Isi `SECRET_WIFI_SSID`, `SECRET_WIFI_PASS`, dan `SECRET_DASHBOARD_URL` (IP LAN laptop tempat dashboard berjalan).
3. Jika mengaktifkan `#define ENABLE_BLYNK 1`, isi juga `SECRET_BLYNK_TEMPLATE_ID`, `SECRET_BLYNK_TEMPLATE_NAME`, dan `SECRET_BLYNK_AUTH_TOKEN`.
4. **Jangan pernah** meng-commit `secrets.h` (sudah masuk `.gitignore`).
