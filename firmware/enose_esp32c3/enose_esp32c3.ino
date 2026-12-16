/*
 * =========================================================================
 * E-Nose Fermentasi Tempe — Firmware ESP32-C3 SuperMini
 * Hardware : PCB E-Nose 6 Sensor ESP32-C3 (Dual ADS1115 0x48 & 0x49 + Relay K1)
 * Sensor   :
 *   - ADS1 A0 (S1, RL 10k)  -> MQ-3   (Alkohol)
 *   - ADS1 A1 (S2, RL 200k) -> MQ-135 (Amonia / Benzena / VOC)
 *   - ADS1 A2 (S3, RL 20k)  -> Cadangan 1 (bisa tambah sensor baru)
 *   - ADS1 A3 (S4, RL 10k)  -> MQ-2   (Gas Mudah Terbakar / Alkohol)
 *   - ADS2 A0 (S5, RL 10k)  -> MQ-137 (Amonia / NH3)
 *   - ADS2 A1 (S6, RL 10k)  -> Cadangan 2 (bisa tambah sensor baru)
 *   - ADS2 A2 (J4 Pin 1)    -> Analog Cadangan 0-5V (a2)
 *   - ADS2 A3 (J4 Pin 2)    -> Analog Cadangan 0-5V (a3)
 *   - GPIO10                -> Relay K1 (Q3 NPN aktif HIGH -> Kipas Purge J3)
 *
 * Library yang dibutuhkan (sudah standar di Arduino IDE Anda):
 *   1. Adafruit ADS1X15
 *   2. (Opsional) Blynk — jika ENABLE_BLYNK diubah menjadi 1
 * =========================================================================
 */

#include "secrets.h"

#define ENABLE_BLYNK 0  // Ubah ke 1 jika ingin tetap kirim ke Blynk bersamaan

#if ENABLE_BLYNK
  #define BLYNK_TEMPLATE_ID   SECRET_BLYNK_TEMPLATE_ID
  #define BLYNK_TEMPLATE_NAME SECRET_BLYNK_TEMPLATE_NAME
  #define BLYNK_AUTH_TOKEN    SECRET_BLYNK_AUTH_TOKEN
  #define BLYNK_PRINT         Serial
  #include <BlynkSimpleEsp32.h>
#endif

#include <WiFi.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <Adafruit_ADS1X15.h>

// ===================== KONFIGURASI WI-FI & SERVER =====================
// Nilai asli disimpan di secrets.h (lihat secrets.example.h)
const char* WIFI_SSID = SECRET_WIFI_SSID;
const char* WIFI_PASS = SECRET_WIFI_PASS;

// PENTING: Ganti IP di secrets.h dengan IP Laptop yang tampil di terminal server
// atau di tombol "Koneksi ESP32" pada Web Dashboard (contoh: 192.168.43.100)
const char* DASHBOARD_URL = SECRET_DASHBOARD_URL;
const char* DEVICE_ID     = "enose-esp32c3-01";
const char* FW_VERSION    = "2.0.0";

// ===================== PIN PCB ESP32-C3 SUPERMINI =====================
constexpr int PIN_SDA   = 6;   // GPIO6 -> SDA (level shifter 3.3V <-> 5V)
constexpr int PIN_SCL   = 7;   // GPIO7 -> SCL (level shifter 3.3V <-> 5V)
constexpr int PIN_RELAY = 10;  // GPIO10 -> Q3 NPN aktif HIGH -> Relay K1 (Kipas Purge)

// ===================== OBJEK & STATE =====================
Adafruit_ADS1115 ads1;
Adafruit_ADS1115 ads2;

bool ok1 = false;
bool ok2 = false;
bool relayState = false;

unsigned long sampleIntervalMs = 1000;  // Default 1 Hz (otomatis ikut setting dashboard)
unsigned long lastSampleMs     = 0;
unsigned long lastWiFiCheckMs  = 0;

// Rata-rata 4 pembacaan ADC agar grafik lebih halus & stabil
int16_t readAdcAveraged(Adafruit_ADS1115& ads, uint8_t channel, uint8_t samples = 4) {
  long sum = 0;
  for (uint8_t i = 0; i < samples; i++) {
    sum += ads.readADC_SingleEnded(channel);
  }
  return (int16_t)(sum / samples);
}

void setPurgeRelay(bool on) {
  relayState = on;
  digitalWrite(PIN_RELAY, on ? HIGH : LOW);
}

// Parse perintah kontrol sederhana dari respons JSON dashboard
void applyServerCommands(const String& resp) {
  if (resp.indexOf("\"relay_desired\":true") >= 0) {
    if (!relayState) {
      setPurgeRelay(true);
      Serial.println("[CMD] Kipas Purge (GPIO10) -> ON");
    }
  } else if (resp.indexOf("\"relay_desired\":false") >= 0) {
    if (relayState) {
      setPurgeRelay(false);
      Serial.println("[CMD] Kipas Purge (GPIO10) -> OFF");
    }
  }

  int idx = resp.indexOf("\"sample_interval_ms\":");
  if (idx >= 0) {
    unsigned long parsed = (unsigned long)resp.substring(idx + 21).toInt();
    if (parsed >= 500 && parsed <= 60000 && parsed != sampleIntervalMs) {
      sampleIntervalMs = parsed;
      Serial.printf("[CMD] Interval sampling diubah ke %lu ms\n", sampleIntervalMs);
    }
  }
}

void readAndSendSensorData() {
  int16_t raw[8] = {0, 0, 0, 0, 0, 0, 0, 0};
  float   vol[8] = {0, 0, 0, 0, 0, 0, 0, 0};

  if (ok1) {
    for (uint8_t ch = 0; ch < 4; ch++) {
      raw[ch] = readAdcAveraged(ads1, ch);
      vol[ch] = ads1.computeVolts(raw[ch]);
      if (vol[ch] < 0.0f) vol[ch] = 0.0f;
    }
  }

  if (ok2) {
    for (uint8_t ch = 0; ch < 4; ch++) {
      raw[4 + ch] = readAdcAveraged(ads2, ch);
      vol[4 + ch] = ads2.computeVolts(raw[4 + ch]);
      if (vol[4 + ch] < 0.0f) vol[4 + ch] = 0.0f;
    }
  }

  // Mapping sesuai kode & PCB Anda:
  // vol[0]=S1(MQ-3), vol[1]=S2(MQ-135), vol[2]=S3(Cadangan1), vol[3]=S4(MQ-2)
  // vol[4]=S5(MQ-137), vol[5]=S6(Cadangan2), vol[6]=J4_A2, vol[7]=J4_A3
  Serial.printf(
    "[DATA] MQ3(S1)=%.3fV | MQ135(S2)=%.3fV | MQ2(S4)=%.3fV | MQ137(S5)=%.3fV | S3=%.3fV | S6=%.3fV | Relay=%s\n",
    vol[0], vol[1], vol[3], vol[4], vol[2], vol[5], relayState ? "ON" : "OFF"
  );

  // Kirim ke Web Dashboard & Database SQLite lokal via HTTP POST JSON
  if (WiFi.status() == WL_CONNECTED) {
    WiFiClient client;
    HTTPClient http;
    http.setTimeout(3000);

    if (http.begin(client, DASHBOARD_URL)) {
      http.addHeader("Content-Type", "application/json");

      char payload[640];
      snprintf(
        payload, sizeof(payload),
        "{\"device_id\":\"%s\",\"firmware_version\":\"%s\",\"rssi\":%d,\"uptime_sec\":%lu,"
        "\"ads1_ok\":%s,\"ads2_ok\":%s,\"relay_on\":%s,"
        "\"sensors\":{\"s1\":%.4f,\"s2\":%.4f,\"s3\":%.4f,\"s4\":%.4f,\"s5\":%.4f,\"s6\":%.4f,\"a2\":%.4f,\"a3\":%.4f},"
        "\"raw_adc\":{\"s1\":%d,\"s2\":%d,\"s3\":%d,\"s4\":%d,\"s5\":%d,\"s6\":%d,\"a2\":%d,\"a3\":%d}}",
        DEVICE_ID, FW_VERSION, WiFi.RSSI(), millis() / 1000UL,
        ok1 ? "true" : "false", ok2 ? "true" : "false", relayState ? "true" : "false",
        vol[0], vol[1], vol[2], vol[3], vol[4], vol[5], vol[6], vol[7],
        raw[0], raw[1], raw[2], raw[3], raw[4], raw[5], raw[6], raw[7]
      );

      int code = http.POST(payload);
      if (code > 0) {
        String resp = http.getString();
        if (code == 200 || code == 201) {
          applyServerCommands(resp);
        } else {
          Serial.printf("[HTTP] Status %d: %s\n", code, resp.c_str());
        }
      } else {
        Serial.printf("[HTTP] Gagal kirim (%d): %s\n", code, http.errorToString(code).c_str());
      }
      http.end();
    }
  } else {
    Serial.println("[WiFi] Belum terhubung, data tidak terkirim.");
  }

  #if ENABLE_BLYNK
  if (Blynk.connected()) {
    Blynk.virtualWrite(V0, vol[0]); // S1 -> MQ-3
    Blynk.virtualWrite(V1, vol[1]); // S2 -> MQ-135
    Blynk.virtualWrite(V2, vol[3]); // S4 -> MQ-2
    Blynk.virtualWrite(V3, vol[4]); // S5 -> MQ-137
    Blynk.virtualWrite(V4, vol[2]); // S3 -> Cadangan 1
    Blynk.virtualWrite(V5, vol[5]); // S6 -> Cadangan 2
  }
  #endif
}

void setup() {
  Serial.begin(115200);
  delay(800);
  Serial.println("\n=== E-Nose Tempe ESP32-C3 SuperMini ===");

  // Inisialisasi Relay K1 Kipas Purge (default OFF)
  pinMode(PIN_RELAY, OUTPUT);
  setPurgeRelay(false);

  // Inisialisasi I2C & Dual ADS1115 (0x48 & 0x49)
  Wire.begin(PIN_SDA, PIN_SCL);
  ok1 = ads1.begin(0x48);
  ok2 = ads2.begin(0x49);

  if (ok1) ads1.setGain(GAIN_TWOTHIRDS); // ±6.144V (aman untuk output MQ 0-5V)
  if (ok2) ads2.setGain(GAIN_TWOTHIRDS);

  Serial.printf("[I2C] ADS1 (0x48): %s | ADS2 (0x49): %s\n",
                ok1 ? "OK" : "TIDAK TERDETEKSI (cek daya 5V J1!)",
                ok2 ? "OK" : "TIDAK TERDETEKSI (cek daya 5V J1!)");

  // Koneksi Wi-Fi (pertahankan TX Power 8.5 dBm agar ESP32-C3 SuperMini stabil)
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  WiFi.setTxPower(WIFI_POWER_8_5dBm);

  Serial.printf("[WiFi] Menghubungkan ke %s", WIFI_SSID);
  unsigned long t0 = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - t0 < 12000) {
    delay(400);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("[WiFi] Terhubung! IP ESP32: %s | RSSI: %d dBm\n",
                  WiFi.localIP().toString().c_str(), WiFi.RSSI());
    Serial.printf("[HTTP] Target Dashboard: %s\n", DASHBOARD_URL);
  } else {
    Serial.println("[WiFi] Belum tersambung, akan mencoba ulang otomatis di loop().");
  }

  #if ENABLE_BLYNK
  Blynk.config(BLYNK_AUTH_TOKEN, "blynk.cloud", 80);
  #endif
}

void loop() {
  unsigned long now = millis();

  if (WiFi.status() != WL_CONNECTED) {
    if (now - lastWiFiCheckMs >= 10000) {
      lastWiFiCheckMs = now;
      Serial.println("[WiFi] Reconnecting...");
      WiFi.disconnect();
      WiFi.begin(WIFI_SSID, WIFI_PASS);
      WiFi.setTxPower(WIFI_POWER_8_5dBm);
    }
  } else {
    #if ENABLE_BLYNK
    if (!Blynk.connected()) {
      Blynk.connect(3000);
    }
    Blynk.run();
    #endif
  }

  if (now - lastSampleMs >= sampleIntervalMs) {
    lastSampleMs = now;
    readAndSendSensorData();
  }
}
