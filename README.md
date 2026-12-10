# E-Nose Tempe IoT Dashboard (ESP32-C3 + Dual ADS1115 + SQLite)

Software Web Dashboard & Database lokal untuk Final Project IoT **Rancang Bangun Electronic Nose Berbasis ESP32 dan IoT untuk Klasifikasi Fase Fermentasi Tempe** (ITS).

## Fitur Utama (Sesuai Brief FP IoT & Checklist Progres)
1. **4 Sensor MQ Wajib Aktif**: MQ-3 (`S1 · ADS1 A0`), MQ-135 (`S2 · ADS1 A1`), MQ-2 (`S4 · ADS1 A3`), dan MQ-137 (`S5 · ADS2 A0`) sesuai PCB `E-Nose 6 Sensor ESP32-C3`.
2. **Bisa Menambah Sensor Baru Sendiri**: Aktifkan slot cadangan PCB (`S3`, `S6`, `J4 A2/A3`) atau tambah sensor baru apa pun (mis. `MQ-136`, `DHT22`, `BME280`) langsung dari menu **Manajer Sensor & PCB** — otomatis disimpan di SQLite, digambar di grafik, dan masuk kolom CSV.
3. **Monitoring Realtime & Deteksi Respons**: Angka tegangan (`V`), resistansi sensor (`Rs kΩ`), ADC 16-bit, perubahan `ΔV` dari baseline udara bersih (untuk uji tiup / gas korek), sparkline per sensor, dan status hardware (`ADS1 0x48`, `ADS2 0x49`, Wi-Fi RSSI, Relay K1).
4. **Database SQLite Asli (`data/enose.db`)**: 100% data hasil pengukuran asli ESP32 dengan penanda waktu ISO & WIB — tanpa data buatan/manual.
5. **Grafik Interaktif Tanpa Internet (Offline-Ready)**: Grafik garis multi-sensor (Tegangan, ΔV, Rs, ADC Raw) + Grafik Radar Pola Aroma yang langsung membaca data dari SQLite & live streaming SSE.
6. **Protokol Akuisisi Data (60s Sampel + 60s Purge)**: Timer otomatis, kontrol **Kipas Purge (Relay K1 · GPIO10)**, label fase fermentasi (`Fase Awal`, `Fase Aktif`, `Fase Lewat Matang`), kelompok kondisi, nomor pengulangan, dan matriks progres menuju target final (≥200 data & ≥5 pengulangan per kondisi).
7. **Ekspor CSV Mentah & CSV Rekap Sesi**: Siap untuk Progres 1 maupun Presentasi Akhir Minggu 16.

## Cara Menjalankan Dashboard
Tidak perlu `npm install` (menggunakan Node.js v24 bawaan + SQLite native):

```powershell
cd D:\ITS\KULIAH\IoT\tempe-nose
npm start
```

Lalu buka browser ke `http://localhost:3000`.

## Cara Menghubungkan ESP32-C3
1. Pastikan laptop dan ESP32-C3 terhubung ke Wi-Fi / hotspot yang sama.
2. Buka `firmware/enose_esp32c3/enose_esp32c3.ino` di Arduino IDE.
3. Ganti `DASHBOARD_URL` dengan alamat LAN IP laptop yang tercetak di terminal saat menjalankan `npm start` (atau klik tombol **Koneksi ESP32** di pojok kanan atas dashboard).
4. Upload ke board **ESP32C3 Dev Module** (pastikan USB CDC On Boot: Enabled jika ingin melihat Serial Monitor).
5. Pastikan adaptor daya **5V DC** terpasang pada konektor **J1** (karena dioda `D1` mencegah USB menyalakan sensor MQ & ADS1115).
