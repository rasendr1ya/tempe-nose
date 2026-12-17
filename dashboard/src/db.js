'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { classifyWithSvm } = require('./svm');

const DEFAULT_DATA_DIR = path.join(__dirname, '..', 'data');
const DB_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(DEFAULT_DATA_DIR, 'enose.db');
const DATA_DIR = path.dirname(DB_PATH);

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

function formatWIB(date = new Date()) {
  const wib = new Date(date.getTime() + 7 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${wib.getUTCFullYear()}-${pad(wib.getUTCMonth() + 1)}-${pad(wib.getUTCDate())} ${pad(wib.getUTCHours())}:${pad(wib.getUTCMinutes())}:${pad(wib.getUTCSeconds())}`;
}

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sensors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sensor_key TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      gas_target TEXT DEFAULT '',
      pcb_slot TEXT DEFAULT '',
      payload_field TEXT NOT NULL,
      rl_kohm REAL DEFAULT 10.0,
      unit TEXT DEFAULT 'V',
      baseline_v REAL DEFAULT NULL,
      alert_delta REAL DEFAULT 0.12,
      color TEXT NOT NULL DEFAULT '#16a34a',
      is_mandatory INTEGER DEFAULT 0,
      is_active INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 100,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      sample_label TEXT NOT NULL,
      fermentation_phase TEXT NOT NULL,
      condition_group TEXT NOT NULL,
      trial_number INTEGER DEFAULT 1,
      sample_duration_sec INTEGER DEFAULT 60,
      purge_duration_sec INTEGER DEFAULT 60,
      auto_purge_relay INTEGER DEFAULT 1,
      stage TEXT DEFAULT 'sampling',
      stage_started_ms INTEGER NOT NULL,
      status TEXT DEFAULT 'active',
      notes TEXT DEFAULT '',
      started_at TEXT NOT NULL,
      ended_at TEXT
    );

    CREATE TABLE IF NOT EXISTS readings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      timestamp_iso TEXT NOT NULL,
      timestamp_wib TEXT NOT NULL,
      epoch_ms INTEGER NOT NULL,
      device_id TEXT NOT NULL,
      session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL,
      stage TEXT DEFAULT 'monitoring',
      rssi INTEGER,
      ads1_ok INTEGER DEFAULT 1,
      ads2_ok INTEGER DEFAULT 1,
      relay_on INTEGER DEFAULT 0,
      temp_c REAL,
      humidity_rh REAL,
      raw_json TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS reading_values (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      reading_id INTEGER NOT NULL REFERENCES readings(id) ON DELETE CASCADE,
      sensor_key TEXT NOT NULL,
      value REAL NOT NULL,
      raw_adc INTEGER,
      rs_kohm REAL,
      delta_v REAL
    );

    CREATE TABLE IF NOT EXISTS device_state (
      device_id TEXT PRIMARY KEY,
      last_seen_ms INTEGER DEFAULT 0,
      ip_address TEXT DEFAULT '',
      rssi INTEGER,
      ads1_ok INTEGER DEFAULT 0,
      ads2_ok INTEGER DEFAULT 0,
      relay_desired INTEGER DEFAULT 0,
      relay_actual INTEGER DEFAULT 0,
      sample_interval_ms INTEGER DEFAULT 1000,
      uptime_sec INTEGER DEFAULT 0,
      firmware_version TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_readings_epoch ON readings(epoch_ms DESC);
    CREATE INDEX IF NOT EXISTS idx_readings_session ON readings(session_id, epoch_ms ASC);
    CREATE INDEX IF NOT EXISTS idx_reading_values_rid ON reading_values(reading_id);
    CREATE INDEX IF NOT EXISTS idx_reading_values_key ON reading_values(sensor_key);
  `);

  seedDefaultSensors();
}

function seedDefaultSensors() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM sensors').get().c;
  if (count > 0) return;

  const now = new Date().toISOString();
  const defaults = [
    {
      sensor_key: 'mq3',
      name: 'MQ-3',
      gas_target: 'Alkohol / Etanol',
      pcb_slot: 'S1 · ADS1 A0 (0x48)',
      payload_field: 's1',
      rl_kohm: 10.0,
      unit: 'V',
      alert_delta: 0.12,
      color: '#16a34a',
      is_mandatory: 1,
      is_active: 1,
      sort_order: 1
    },
    {
      sensor_key: 'mq135',
      name: 'MQ-135',
      gas_target: 'Amonia / Benzena / VOC',
      pcb_slot: 'S2 · ADS1 A1 (0x48)',
      payload_field: 's2',
      rl_kohm: 200.0,
      unit: 'V',
      alert_delta: 0.12,
      color: '#2563eb',
      is_mandatory: 1,
      is_active: 1,
      sort_order: 2
    },
    {
      sensor_key: 'mq2',
      name: 'MQ-2',
      gas_target: 'Gas Mudah Terbakar / Alkohol',
      pcb_slot: 'S4 · ADS1 A3 (0x48)',
      payload_field: 's4',
      rl_kohm: 10.0,
      unit: 'V',
      alert_delta: 0.12,
      color: '#ea580c',
      is_mandatory: 1,
      is_active: 1,
      sort_order: 3
    },
    {
      sensor_key: 'mq137',
      name: 'MQ-137',
      gas_target: 'Amonia (NH₃)',
      pcb_slot: 'S5 · ADS2 A0 (0x49)',
      payload_field: 's5',
      rl_kohm: 10.0,
      unit: 'V',
      alert_delta: 0.12,
      color: '#9333ea',
      is_mandatory: 1,
      is_active: 1,
      sort_order: 4
    },
    {
      sensor_key: 'slot_s3',
      name: 'Cadangan 1 (S3)',
      gas_target: 'Slot Ekspansi MQ',
      pcb_slot: 'S3 · ADS1 A2 (0x48)',
      payload_field: 's3',
      rl_kohm: 20.0,
      unit: 'V',
      alert_delta: 0.12,
      color: '#0891b2',
      is_mandatory: 0,
      is_active: 0,
      sort_order: 5
    },
    {
      sensor_key: 'slot_s6',
      name: 'Cadangan 2 (S6)',
      gas_target: 'Slot Ekspansi MQ',
      pcb_slot: 'S6 · ADS2 A1 (0x49)',
      payload_field: 's6',
      rl_kohm: 10.0,
      unit: 'V',
      alert_delta: 0.12,
      color: '#dc2626',
      is_mandatory: 0,
      is_active: 0,
      sort_order: 6
    },
    {
      sensor_key: 'spare_a2',
      name: 'Analog J4 Pin 1',
      gas_target: 'Sensor Analog 0–5V',
      pcb_slot: 'J4 · ADS2 A2 (0x49)',
      payload_field: 'a2',
      rl_kohm: 10.0,
      unit: 'V',
      alert_delta: 0.15,
      color: '#ca8a04',
      is_mandatory: 0,
      is_active: 0,
      sort_order: 7
    },
    {
      sensor_key: 'spare_a3',
      name: 'Analog J4 Pin 2',
      gas_target: 'Sensor Analog 0–5V',
      pcb_slot: 'J4 · ADS2 A3 (0x49)',
      payload_field: 'a3',
      rl_kohm: 10.0,
      unit: 'V',
      alert_delta: 0.15,
      color: '#db2777',
      is_mandatory: 0,
      is_active: 0,
      sort_order: 8
    }
  ];

  const stmt = db.prepare(`
    INSERT INTO sensors (
      sensor_key, name, gas_target, pcb_slot, payload_field, rl_kohm,
      unit, alert_delta, color, is_mandatory, is_active, sort_order, created_at
    ) VALUES (
      @sensor_key, @name, @gas_target, @pcb_slot, @payload_field, @rl_kohm,
      @unit, @alert_delta, @color, @is_mandatory, @is_active, @sort_order, @created_at
    )
  `);

  for (const s of defaults) {
    stmt.run({ ...s, created_at: now });
  }
}

initSchema();

function listSensors(onlyActive = false) {
  const sql = onlyActive
    ? 'SELECT * FROM sensors WHERE is_active = 1 ORDER BY sort_order ASC, id ASC'
    : 'SELECT * FROM sensors ORDER BY sort_order ASC, id ASC';
  return db.prepare(sql).all();
}

function getSensorById(id) {
  return db.prepare('SELECT * FROM sensors WHERE id = ?').get(id);
}

function createSensor(data) {
  const now = new Date().toISOString();
  const cleanKey = String(data.sensor_key || data.name || '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (!cleanKey) throw new Error('Kunci sensor tidak valid');

  const payloadField = String(data.payload_field || cleanKey).trim();
  const maxOrder = db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM sensors').get().m;

  const stmt = db.prepare(`
    INSERT INTO sensors (
      sensor_key, name, gas_target, pcb_slot, payload_field, rl_kohm,
      unit, baseline_v, alert_delta, color, is_mandatory, is_active, sort_order, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
  `);

  const res = stmt.run(
    cleanKey,
    String(data.name || cleanKey).trim(),
    String(data.gas_target || '').trim(),
    String(data.pcb_slot || 'Custom / Eksternal').trim(),
    payloadField,
    Number.isFinite(Number(data.rl_kohm)) ? Number(data.rl_kohm) : 10.0,
    String(data.unit || 'V').trim(),
    data.baseline_v === '' || data.baseline_v == null ? null : Number(data.baseline_v),
    Number.isFinite(Number(data.alert_delta)) ? Number(data.alert_delta) : 0.12,
    String(data.color || '#0d9488').trim(),
    data.is_active === false || data.is_active === 0 ? 0 : 1,
    maxOrder + 1,
    now
  );
  return getSensorById(Number(res.lastInsertRowid));
}

function updateSensor(id, data) {
  const existing = getSensorById(id);
  if (!existing) throw new Error('Sensor tidak ditemukan');

  const updated = {
    name: data.name !== undefined ? String(data.name).trim() : existing.name,
    gas_target: data.gas_target !== undefined ? String(data.gas_target).trim() : existing.gas_target,
    pcb_slot: data.pcb_slot !== undefined ? String(data.pcb_slot).trim() : existing.pcb_slot,
    payload_field: data.payload_field !== undefined ? String(data.payload_field).trim() : existing.payload_field,
    rl_kohm: data.rl_kohm !== undefined && Number.isFinite(Number(data.rl_kohm)) ? Number(data.rl_kohm) : existing.rl_kohm,
    unit: data.unit !== undefined ? String(data.unit).trim() : existing.unit,
    baseline_v: data.baseline_v === undefined ? existing.baseline_v : (data.baseline_v === null || data.baseline_v === '' ? null : Number(data.baseline_v)),
    alert_delta: data.alert_delta !== undefined && Number.isFinite(Number(data.alert_delta)) ? Number(data.alert_delta) : existing.alert_delta,
    color: data.color !== undefined ? String(data.color).trim() : existing.color,
    is_active: data.is_active !== undefined ? (data.is_active ? 1 : 0) : existing.is_active
  };

  // Mandatory 4 MQ sensors must remain active unless explicitly allowed? Keep active guard gentle:
  if (existing.is_mandatory && updated.is_active === 0) {
    throw new Error('Sensor wajib MQ (minimal 4 jenis) tidak dapat dinonaktifkan');
  }

  db.prepare(`
    UPDATE sensors
    SET name = ?, gas_target = ?, pcb_slot = ?, payload_field = ?, rl_kohm = ?,
        unit = ?, baseline_v = ?, alert_delta = ?, color = ?, is_active = ?
    WHERE id = ?
  `).run(
    updated.name, updated.gas_target, updated.pcb_slot, updated.payload_field, updated.rl_kohm,
    updated.unit, updated.baseline_v, updated.alert_delta, updated.color, updated.is_active, id
  );

  return getSensorById(id);
}

function deleteSensor(id) {
  const existing = getSensorById(id);
  if (!existing) throw new Error('Sensor tidak ditemukan');
  if (existing.is_mandatory) {
    throw new Error('Sensor MQ wajib (minimal 4 jenis) tidak dapat dihapus');
  }
  db.prepare('DELETE FROM sensors WHERE id = ?').run(id);
  return { deleted: true, id };
}

function getActiveSession() {
  return db.prepare(`
    SELECT * FROM sessions WHERE status IN ('active', 'purging') ORDER BY id DESC LIMIT 1
  `).get() || null;
}

function listSessions() {
  return db.prepare(`
    SELECT
      s.*,
      COUNT(r.id) AS reading_count,
      SUM(CASE WHEN r.stage = 'sampling' THEN 1 ELSE 0 END) AS sampling_count,
      SUM(CASE WHEN r.stage = 'purge' THEN 1 ELSE 0 END) AS purge_count
    FROM sessions s
    LEFT JOIN readings r ON r.session_id = s.id
    GROUP BY s.id
    ORDER BY s.id DESC
  `).all();
}

function createSession(data) {
  // Complete any existing active session first
  const active = getActiveSession();
  if (active) {
    db.prepare(`UPDATE sessions SET status = 'completed', ended_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), active.id);
  }

  const now = new Date();
  const phase = String(data.fermentation_phase || 'Fase Awal').trim();
  const cond = String(data.condition_group || 'Batch 1').trim();
  const sampleLabel = String(data.sample_label || 'Sampel Tempe').trim();
  const trialNum = Number.isFinite(Number(data.trial_number)) ? Number(data.trial_number) : 1;
  const title = String(data.title || `${sampleLabel} · ${phase} (#${trialNum})`).trim();
  const sampleDur = Math.max(5, Number(data.sample_duration_sec) || 60);
  const purgeDur = Math.max(5, Number(data.purge_duration_sec) || 60);
  const autoPurge = data.auto_purge_relay === false || data.auto_purge_relay === 0 ? 0 : 1;
  const notes = String(data.notes || '').trim();

  const res = db.prepare(`
    INSERT INTO sessions (
      title, sample_label, fermentation_phase, condition_group, trial_number,
      sample_duration_sec, purge_duration_sec, auto_purge_relay,
      stage, stage_started_ms, status, notes, started_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'sampling', ?, 'active', ?, ?)
  `).run(
    title, sampleLabel, phase, cond, trialNum,
    sampleDur, purgeDur, autoPurge,
    now.getTime(), notes, now.toISOString()
  );

  // Turn off purge relay during sampling if auto_purge_relay is on
  if (autoPurge) {
    setGlobalRelayDesired(0);
  }

  return db.prepare('SELECT * FROM sessions WHERE id = ?').get(Number(res.lastInsertRowid));
}

function updateSessionStage(id, action, notes) {
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
  if (!session) throw new Error('Sesi tidak ditemukan');

  const now = new Date();
  if (action === 'start_purge') {
    db.prepare(`UPDATE sessions SET stage = 'purge', status = 'purging', stage_started_ms = ? WHERE id = ?`)
      .run(now.getTime(), id);
    if (session.auto_purge_relay) {
      setGlobalRelayDesired(1);
    }
  } else if (action === 'complete') {
    db.prepare(`UPDATE sessions SET stage = 'completed', status = 'completed', ended_at = ? WHERE id = ?`)
      .run(now.toISOString(), id);
    if (session.auto_purge_relay) {
      setGlobalRelayDesired(0);
    }
  } else if (action === 'update_notes' && notes !== undefined) {
    db.prepare(`UPDATE sessions SET notes = ? WHERE id = ?`).run(String(notes), id);
  }

  return db.prepare('SELECT * FROM sessions WHERE id = ?').get(id);
}

function deleteSession(id) {
  db.prepare('DELETE FROM readings WHERE session_id = ?').run(id);
  db.prepare('DELETE FROM sessions WHERE id = ?').run(id);
  return { deleted: true, id };
}

function checkSessionAutoTransition() {
  const active = getActiveSession();
  if (!active) return null;

  const nowMs = Date.now();
  const elapsedSec = Math.floor((nowMs - active.stage_started_ms) / 1000);

  if (active.status === 'active' && active.stage === 'sampling' && elapsedSec >= active.sample_duration_sec) {
    return updateSessionStage(active.id, 'start_purge');
  }
  if (active.status === 'purging' && active.stage === 'purge' && elapsedSec >= active.purge_duration_sec) {
    return updateSessionStage(active.id, 'complete');
  }
  return active;
}

function ensurePrimaryDevice(deviceId = 'enose-esp32c3-01') {
  const existing = db.prepare('SELECT * FROM device_state WHERE device_id = ?').get(deviceId);
  if (existing) return existing;
  db.prepare(`
    INSERT INTO device_state (device_id, last_seen_ms, relay_desired, sample_interval_ms)
    VALUES (?, 0, 0, 1000)
  `).run(deviceId);
  return db.prepare('SELECT * FROM device_state WHERE device_id = ?').get(deviceId);
}

function getLatestDeviceState() {
  const row = db.prepare('SELECT * FROM device_state ORDER BY last_seen_ms DESC LIMIT 1').get();
  return row || ensurePrimaryDevice();
}

function setGlobalRelayDesired(desired) {
  const val = desired ? 1 : 0;
  const count = db.prepare('SELECT COUNT(*) AS c FROM device_state').get().c;
  if (count === 0) ensurePrimaryDevice();
  db.prepare('UPDATE device_state SET relay_desired = ?').run(val);
  return getLatestDeviceState();
}

function setSampleInterval(intervalMs) {
  const clamped = Math.max(500, Math.min(60000, Number(intervalMs) || 1000));
  const count = db.prepare('SELECT COUNT(*) AS c FROM device_state').get().c;
  if (count === 0) ensurePrimaryDevice();
  db.prepare('UPDATE device_state SET sample_interval_ms = ?').run(clamped);
  return getLatestDeviceState();
}

function computeRsKohm(voltage, rlKohm) {
  if (!Number.isFinite(voltage) || voltage <= 0.005 || voltage >= 4.995) return null;
  const vcc = 5.0;
  return Number((((vcc - voltage) / voltage) * (rlKohm || 10.0)).toFixed(3));
}

function ingestReading(payload, clientIp = '') {
  const activeSession = checkSessionAutoTransition();
  const now = new Date();
  const epochMs = now.getTime();
  const timestampIso = now.toISOString();
  const timestampWib = formatWIB(now);

  const deviceId = String(payload.device_id || 'enose-esp32c3-01').trim();
  const rssi = Number.isFinite(Number(payload.rssi)) ? Number(payload.rssi) : null;
  const ads1Ok = payload.ads1_ok === undefined ? 1 : (payload.ads1_ok ? 1 : 0);
  const ads2Ok = payload.ads2_ok === undefined ? 1 : (payload.ads2_ok ? 1 : 0);
  const relayOn = payload.relay_on ? 1 : 0;
  const uptimeSec = Number.isFinite(Number(payload.uptime_sec)) ? Number(payload.uptime_sec) : 0;
  const fwVersion = String(payload.firmware_version || '').trim();
  const tempC = Number.isFinite(Number(payload.temp_c)) ? Number(payload.temp_c) : null;
  const humidityRh = Number.isFinite(Number(payload.humidity_rh)) ? Number(payload.humidity_rh) : null;

  const sessionId = activeSession && (activeSession.status === 'active' || activeSession.status === 'purging')
    ? activeSession.id
    : null;
  const stage = activeSession && (activeSession.status === 'active' || activeSession.status === 'purging')
    ? activeSession.stage
    : String(payload.stage || 'monitoring');

  const sensorMap = (payload.sensors && typeof payload.sensors === 'object') ? payload.sensors : {};
  const rawAdcMap = (payload.raw_adc && typeof payload.raw_adc === 'object') ? payload.raw_adc : {};

  // Allow flat fields as fallback (e.g., payload.s1, payload.mq3)
  const mergedValues = { ...sensorMap };
  for (const [k, v] of Object.entries(payload)) {
    if (typeof v === 'number' && !['rssi', 'uptime_sec', 'epoch_ms'].includes(k)) {
      if (mergedValues[k] === undefined) mergedValues[k] = v;
    }
  }
  if (tempC !== null && mergedValues.temp_c === undefined) mergedValues.temp_c = tempC;
  if (humidityRh !== null && mergedValues.humidity_rh === undefined) mergedValues.humidity_rh = humidityRh;

  const activeSensors = listSensors(true);

  db.exec('BEGIN');
  let readingId;
  const savedValues = {};
  try {
    const dev = ensurePrimaryDevice(deviceId);
    db.prepare(`
      UPDATE device_state
      SET last_seen_ms = ?, ip_address = ?, rssi = ?, ads1_ok = ?, ads2_ok = ?,
          relay_actual = ?, uptime_sec = ?, firmware_version = ?
      WHERE device_id = ?
    `).run(epochMs, clientIp || dev.ip_address, rssi, ads1Ok, ads2Ok, relayOn, uptimeSec, fwVersion, deviceId);

    const res = db.prepare(`
      INSERT INTO readings (
        timestamp_iso, timestamp_wib, epoch_ms, device_id, session_id, stage,
        rssi, ads1_ok, ads2_ok, relay_on, temp_c, humidity_rh, raw_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      timestampIso, timestampWib, epochMs, deviceId, sessionId, stage,
      rssi, ads1Ok, ads2Ok, relayOn, tempC, humidityRh, JSON.stringify(payload)
    );
    readingId = Number(res.lastInsertRowid);

    const valStmt = db.prepare(`
      INSERT INTO reading_values (reading_id, sensor_key, value, raw_adc, rs_kohm, delta_v)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    for (const sensor of activeSensors) {
      let rawVal = mergedValues[sensor.payload_field];
      if (rawVal === undefined) rawVal = mergedValues[sensor.sensor_key];
      const numVal = Number(rawVal);
      if (rawVal === undefined || rawVal === null || !Number.isFinite(numVal)) continue;

      const rawAdc = rawAdcMap[sensor.payload_field] ?? rawAdcMap[sensor.sensor_key] ?? null;
      const rsKohm = sensor.unit === 'V' ? computeRsKohm(numVal, sensor.rl_kohm) : null;
      const deltaV = sensor.baseline_v !== null && Number.isFinite(sensor.baseline_v)
        ? Number((numVal - sensor.baseline_v).toFixed(4))
        : null;

      valStmt.run(
        readingId,
        sensor.sensor_key,
        Number(numVal.toFixed(4)),
        Number.isFinite(Number(rawAdc)) ? Number(rawAdc) : null,
        rsKohm,
        deltaV
      );

      savedValues[sensor.sensor_key] = {
        value: Number(numVal.toFixed(4)),
        raw_adc: Number.isFinite(Number(rawAdc)) ? Number(rawAdc) : null,
        rs_kohm: rsKohm,
        delta_v: deltaV
      };
    }

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const totalReadings = db.prepare('SELECT COUNT(*) AS c FROM readings').get().c;
  const deviceState = getLatestDeviceState();
  const readingObj = {
    id: readingId,
    timestamp_iso: timestampIso,
    timestamp_wib: timestampWib,
    epoch_ms: epochMs,
    device_id: deviceId,
    session_id: sessionId,
    session_title: activeSession ? activeSession.title : null,
    fermentation_phase: activeSession ? activeSession.fermentation_phase : null,
    condition_group: activeSession ? activeSession.condition_group : null,
    stage,
    rssi,
    ads1_ok: ads1Ok,
    ads2_ok: ads2Ok,
    relay_on: relayOn,
    temp_c: tempC,
    humidity_rh: humidityRh,
    values: savedValues
  };
  const phaseRules = getPhaseRules();

  return {
    reading: readingObj,
    total_readings: totalReadings,
    device: deviceState,
    active_session: getActiveSession(),
    classification: classifyReading(readingObj, phaseRules)
  };
}

function hydrateReadings(rows) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const vals = db.prepare(`
    SELECT reading_id, sensor_key, value, raw_adc, rs_kohm, delta_v
    FROM reading_values
    WHERE reading_id IN (${placeholders})
  `).all(...ids);

  const byRid = new Map();
  for (const v of vals) {
    if (!byRid.has(v.reading_id)) byRid.set(v.reading_id, {});
    byRid.get(v.reading_id)[v.sensor_key] = {
      value: v.value,
      raw_adc: v.raw_adc,
      rs_kohm: v.rs_kohm,
      delta_v: v.delta_v
    };
  }

  return rows.map((r) => ({
    ...r,
    values: byRid.get(r.id) || {}
  }));
}

function queryReadings({ limit = 100, offset = 0, session_id, phase, stage, condition_group, since_ms, order = 'DESC' } = {}) {
  const where = [];
  const params = [];

  if (session_id) {
    where.push('r.session_id = ?');
    params.push(Number(session_id));
  }
  if (phase) {
    where.push('s.fermentation_phase = ?');
    params.push(String(phase));
  }
  if (condition_group) {
    where.push('s.condition_group = ?');
    params.push(String(condition_group));
  }
  if (stage) {
    where.push('r.stage = ?');
    params.push(String(stage));
  }
  if (since_ms) {
    where.push('r.epoch_ms >= ?');
    params.push(Number(since_ms));
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const dir = String(order).toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

  const total = db.prepare(`
    SELECT COUNT(*) AS c
    FROM readings r
    LEFT JOIN sessions s ON s.id = r.session_id
    ${whereSql}
  `).get(...params).c;

  const lim = Math.max(1, Math.min(5000, Number(limit) || 100));
  const off = Math.max(0, Number(offset) || 0);

  const rows = db.prepare(`
    SELECT
      r.id, r.timestamp_iso, r.timestamp_wib, r.epoch_ms, r.device_id,
      r.session_id, r.stage, r.rssi, r.ads1_ok, r.ads2_ok, r.relay_on,
      r.temp_c, r.humidity_rh,
      s.title AS session_title,
      s.sample_label,
      s.fermentation_phase,
      s.condition_group,
      s.trial_number,
      s.notes AS session_notes
    FROM readings r
    LEFT JOIN sessions s ON s.id = r.session_id
    ${whereSql}
    ORDER BY r.epoch_ms ${dir}, r.id ${dir}
    LIMIT ? OFFSET ?
  `).all(...params, lim, off);

  return {
    total,
    limit: lim,
    offset: off,
    rows: hydrateReadings(rows)
  };
}

function calibrateBaselineFromLatest() {
  const latest = queryReadings({ limit: 1, offset: 0, order: 'DESC' }).rows[0];
  if (!latest) {
    throw new Error('Belum ada data sensor di database untuk kalibrasi baseline');
  }
  const stmt = db.prepare('UPDATE sensors SET baseline_v = ? WHERE sensor_key = ?');
  const updated = {};
  for (const [key, obj] of Object.entries(latest.values)) {
    if (Number.isFinite(obj.value)) {
      stmt.run(obj.value, key);
      updated[key] = obj.value;
    }
  }
  return { reading_id: latest.id, timestamp_wib: latest.timestamp_wib, baselines: updated };
}

const DEFAULT_PHASE_RULES = {
  enabled: false,
  metric: 'delta_v',
  active_mq3: null,
  active_mq2: null,
  active_mq135: null,
  overripe_mq137: null,
  overripe_mq135: null,
  source: 'none',
  updated_at: null
};

function getPhaseRules() {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get('phase_rules');
  if (!row) return { ...DEFAULT_PHASE_RULES };
  try {
    return { ...DEFAULT_PHASE_RULES, ...JSON.parse(row.value) };
  } catch {
    return { ...DEFAULT_PHASE_RULES };
  }
}

function parseOptionalNum(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? Number(n.toFixed(4)) : null;
}

function savePhaseRules(input) {
  const prev = getPhaseRules();
  const next = {
    enabled: input.enabled !== undefined ? Boolean(input.enabled) : prev.enabled,
    metric: input.metric === 'value' ? 'value' : 'delta_v',
    active_mq3: input.active_mq3 !== undefined ? parseOptionalNum(input.active_mq3) : prev.active_mq3,
    active_mq2: input.active_mq2 !== undefined ? parseOptionalNum(input.active_mq2) : prev.active_mq2,
    active_mq135: input.active_mq135 !== undefined ? parseOptionalNum(input.active_mq135) : prev.active_mq135,
    overripe_mq137: input.overripe_mq137 !== undefined ? parseOptionalNum(input.overripe_mq137) : prev.overripe_mq137,
    overripe_mq135: input.overripe_mq135 !== undefined ? parseOptionalNum(input.overripe_mq135) : prev.overripe_mq135,
    source: input.source || 'manual',
    updated_at: new Date().toISOString()
  };

  db.prepare(`
    INSERT INTO app_settings (key, value) VALUES ('phase_rules', ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(JSON.stringify(next));

  return next;
}

function autoComputePhaseRulesFromDb() {
  const rows = db.prepare(`
    SELECT s.fermentation_phase, rv.sensor_key, rv.value, rv.delta_v
    FROM readings r
    JOIN sessions s ON s.id = r.session_id
    JOIN reading_values rv ON rv.reading_id = r.id
    WHERE r.stage IN ('sampling', 'monitoring')
      AND rv.sensor_key IN ('mq3', 'mq2', 'mq135', 'mq137')
  `).all();

  const buckets = {
    awal: { mq3: [], mq2: [], mq135: [], mq137: [] },
    aktif: { mq3: [], mq2: [], mq135: [], mq137: [] },
    lewat: { mq3: [], mq2: [], mq135: [], mq137: [] }
  };

  let hasDelta = 0;
  let totalRows = 0;

  for (const r of rows) {
    const p = String(r.fermentation_phase || '').toLowerCase();
    let bucket = null;
    if (p.includes('lewat') || p.includes('over')) bucket = 'lewat';
    else if (p.includes('aktif') || p.includes('matang')) bucket = 'aktif';
    else if (p.includes('awal')) bucket = 'awal';
    if (!bucket || !buckets[bucket][r.sensor_key]) continue;

    totalRows++;
    if (Number.isFinite(r.delta_v)) hasDelta++;
    buckets[bucket][r.sensor_key].push({ value: r.value, delta_v: r.delta_v });
  }

  const missing = [];
  if (!buckets.awal.mq3.length) missing.push('Fase Awal');
  if (!buckets.aktif.mq3.length) missing.push('Fase Aktif');
  if (!buckets.lewat.mq137.length && !buckets.lewat.mq135.length) missing.push('Fase Lewat Matang');

  if (missing.length) {
    throw new Error(`Data sesi belum lengkap untuk hitung otomatis. Belum ada data untuk: ${missing.join(', ')}.`);
  }

  const metric = hasDelta >= totalRows * 0.5 ? 'delta_v' : 'value';
  const avgOf = (arr) => {
    const nums = arr.map((x) => x[metric]).filter(Number.isFinite);
    if (!nums.length) return null;
    return nums.reduce((a, b) => a + b, 0) / nums.length;
  };
  const mid = (a, b) => (a !== null && b !== null ? Number(((a + b) / 2).toFixed(3)) : null);

  const means = {
    awal: {
      mq3: avgOf(buckets.awal.mq3),
      mq2: avgOf(buckets.awal.mq2),
      mq135: avgOf(buckets.awal.mq135),
      mq137: avgOf(buckets.awal.mq137)
    },
    aktif: {
      mq3: avgOf(buckets.aktif.mq3),
      mq2: avgOf(buckets.aktif.mq2),
      mq135: avgOf(buckets.aktif.mq135),
      mq137: avgOf(buckets.aktif.mq137)
    },
    lewat: {
      mq3: avgOf(buckets.lewat.mq3),
      mq2: avgOf(buckets.lewat.mq2),
      mq135: avgOf(buckets.lewat.mq135),
      mq137: avgOf(buckets.lewat.mq137)
    }
  };

  const rules = savePhaseRules({
    enabled: true,
    metric,
    active_mq3: mid(means.awal.mq3, means.aktif.mq3),
    active_mq2: mid(means.awal.mq2, means.aktif.mq2),
    active_mq135: mid(means.awal.mq135, means.aktif.mq135),
    overripe_mq137: mid(means.aktif.mq137, means.lewat.mq137),
    overripe_mq135: mid(means.aktif.mq135, means.lewat.mq135),
    source: 'auto_db'
  });

  return { rules, means };
}

function classifyReading(reading, rules) {
  const svmResult = classifyWithSvm(reading);
  if (svmResult) return svmResult;

  if (!rules || !rules.enabled) {
    return {
      phase: 'Belum Diatur',
      level: 'idle',
      reason: 'Kumpulkan data 3 fase dulu, lalu klik "Atur Batas" untuk mengaktifkan klasifikasi otomatis.'
    };
  }
  if (!reading || !reading.values) {
    return {
      phase: 'Menunggu Data',
      level: 'idle',
      reason: 'Belum ada pembacaan sensor dari ESP32-C3.'
    };
  }

  const metric = rules.metric === 'value' ? 'value' : 'delta_v';
  const metricLabel = metric === 'delta_v' ? 'ΔV' : 'V';
  const valOf = (key) => {
    const entry = reading.values[key];
    if (!entry) return null;
    return Number.isFinite(entry[metric]) ? entry[metric] : null;
  };

  const mq3 = valOf('mq3');
  const mq2 = valOf('mq2');
  const mq135 = valOf('mq135');
  const mq137 = valOf('mq137');

  if (metric === 'delta_v' && mq3 === null && mq2 === null && mq135 === null && mq137 === null) {
    return {
      phase: 'Perlu Baseline',
      level: 'idle',
      reason: 'Aturan memakai ΔV — klik "Kalibrasi Baseline" di udara bersih dulu.'
    };
  }

  const overHits = [];
  if (rules.overripe_mq137 !== null && mq137 !== null && mq137 >= rules.overripe_mq137) {
    overHits.push(`MQ-137 ${metricLabel} ${mq137.toFixed(3)}V ≥ ${rules.overripe_mq137}V`);
  }
  if (rules.overripe_mq135 !== null && mq135 !== null && mq135 >= rules.overripe_mq135) {
    overHits.push(`MQ-135 ${metricLabel} ${mq135.toFixed(3)}V ≥ ${rules.overripe_mq135}V`);
  }
  if (overHits.length) {
    return {
      phase: 'Fase Lewat Matang',
      level: 'overripe',
      reason: `Amonia/VOC tinggi (${overHits.join(', ')})`
    };
  }

  const activeHits = [];
  if (rules.active_mq3 !== null && mq3 !== null && mq3 >= rules.active_mq3) {
    activeHits.push(`MQ-3 ${metricLabel} ${mq3.toFixed(3)}V ≥ ${rules.active_mq3}V`);
  }
  if (rules.active_mq2 !== null && mq2 !== null && mq2 >= rules.active_mq2) {
    activeHits.push(`MQ-2 ${metricLabel} ${mq2.toFixed(3)}V ≥ ${rules.active_mq2}V`);
  }
  if (rules.active_mq135 !== null && mq135 !== null && mq135 >= rules.active_mq135) {
    activeHits.push(`MQ-135 ${metricLabel} ${mq135.toFixed(3)}V ≥ ${rules.active_mq135}V`);
  }
  if (activeHits.length) {
    return {
      phase: 'Fase Aktif',
      level: 'active',
      reason: `Fermentasi optimal (${activeHits.join(', ')})`
    };
  }

  return {
    phase: 'Fase Awal',
    level: 'early',
    reason: `Semua sensor masih di bawah ambang batas Fase Aktif (${metricLabel}).`
  };
}

function getSummary() {
  checkSessionAutoTransition();
  const totalReadings = db.prepare('SELECT COUNT(*) AS c FROM readings').get().c;
  const totalSessions = db.prepare('SELECT COUNT(*) AS c FROM sessions').get().c;
  const sensors = listSensors(false);
  const activeSensors = sensors.filter((s) => s.is_active === 1);
  const device = getLatestDeviceState();
  const activeSession = getActiveSession();
  const latestReading = queryReadings({ limit: 1, offset: 0, order: 'DESC' }).rows[0] || null;
  const phaseRules = getPhaseRules();
  const classification = classifyReading(latestReading, phaseRules);

  // Target matrix: group sessions by fermentation_phase + condition_group
  const targetMatrix = db.prepare(`
    SELECT
      s.fermentation_phase,
      s.condition_group,
      COUNT(DISTINCT s.id) AS trial_count,
      COUNT(r.id) AS total_points,
      SUM(CASE WHEN r.stage = 'sampling' THEN 1 ELSE 0 END) AS sampling_points,
      SUM(CASE WHEN r.stage = 'purge' THEN 1 ELSE 0 END) AS purge_points
    FROM sessions s
    LEFT JOIN readings r ON r.session_id = s.id
    GROUP BY s.fermentation_phase, s.condition_group
    ORDER BY s.fermentation_phase ASC, s.condition_group ASC
  `).all();

  const isOnline = device.last_seen_ms > 0 && (Date.now() - device.last_seen_ms) < Math.max(8000, (device.sample_interval_ms || 1000) * 5);

  return {
    total_readings: totalReadings,
    total_sessions: totalSessions,
    active_sensor_count: activeSensors.length,
    mandatory_mq_count: activeSensors.filter((s) => s.is_mandatory === 1).length,
    sensors,
    device: {
      ...device,
      is_online: isOnline
    },
    active_session: activeSession,
    latest_reading: latestReading,
    phase_rules: phaseRules,
    classification,
    target_progress: {
      min_total_data: 200,
      current_total_data: totalReadings,
      min_trials_per_condition: 5,
      matrix: targetMatrix
    }
  };
}

function deleteReading(id) {
  db.prepare('DELETE FROM readings WHERE id = ?').run(id);
  return { deleted: true, id };
}

function clearDatabase() {
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM reading_values;');
    db.exec('DELETE FROM readings;');
    db.exec('DELETE FROM sessions;');
    db.exec("DELETE FROM sqlite_sequence WHERE name IN ('readings', 'reading_values', 'sessions');");
    db.prepare('UPDATE device_state SET relay_desired = 0').run();
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { cleared: true };
}

function escapeCsv(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function buildRawCsv(filters = {}) {
  const { rows } = queryReadings({ ...filters, limit: 50000, offset: 0, order: 'ASC' });
  // Collect all active sensors plus any sensor_keys that exist in these rows
  const allSensors = listSensors(false);
  const activeKeys = allSensors.filter((s) => s.is_active === 1).map((s) => s.sensor_key);
  const rowKeys = new Set(activeKeys);
  for (const r of rows) {
    for (const k of Object.keys(r.values)) rowKeys.add(k);
  }
  const sensorCols = Array.from(rowKeys).map((k) => {
    const s = allSensors.find((x) => x.sensor_key === k);
    return { key: k, unit: s ? s.unit : 'V', name: s ? s.name : k };
  });

  const headers = [
    'reading_id',
    'timestamp_iso',
    'timestamp_wib',
    'device_id',
    'session_id',
    'sample_label',
    'fermentation_phase',
    'condition_group',
    'trial_number',
    'stage',
    'relay_purge_on',
    'rssi_dbm',
    'temp_c',
    'humidity_rh'
  ];

  for (const col of sensorCols) {
    const unitTag = col.unit.toLowerCase().replace(/[^a-z0-9]/g, '') || 'val';
    headers.push(`${col.key}_${unitTag}`);
    if (col.unit === 'V') {
      headers.push(`${col.key}_rs_kohm`);
      headers.push(`${col.key}_delta_v`);
    }
  }
  headers.push('notes');

  const lines = [headers.map(escapeCsv).join(',')];

  for (const r of rows) {
    const line = [
      r.id,
      r.timestamp_iso,
      r.timestamp_wib,
      r.device_id,
      r.session_id ?? '',
      r.sample_label ?? '',
      r.fermentation_phase ?? '',
      r.condition_group ?? '',
      r.trial_number ?? '',
      r.stage ?? '',
      r.relay_on ? 1 : 0,
      r.rssi ?? '',
      r.temp_c ?? '',
      r.humidity_rh ?? ''
    ];

    for (const col of sensorCols) {
      const v = r.values[col.key];
      line.push(v ? v.value : '');
      if (col.unit === 'V') {
        line.push(v && v.rs_kohm !== null ? v.rs_kohm : '');
        line.push(v && v.delta_v !== null ? v.delta_v : '');
      }
    }
    line.push(r.session_notes ?? '');
    lines.push(line.map(escapeCsv).join(','));
  }

  return '\uFEFF' + lines.join('\r\n');
}

function buildRecapCsv() {
  const sessions = listSessions();
  const activeSensors = listSensors(true);

  const headers = [
    'session_id',
    'title',
    'sample_label',
    'fermentation_phase',
    'condition_group',
    'trial_number',
    'status',
    'started_at',
    'ended_at',
    'target_sample_sec',
    'target_purge_sec',
    'total_readings',
    'sampling_readings',
    'purge_readings'
  ];

  for (const s of activeSensors) {
    headers.push(`${s.sensor_key}_mean`, `${s.sensor_key}_min`, `${s.sensor_key}_max`, `${s.sensor_key}_std`);
  }
  headers.push('notes');

  const lines = [headers.map(escapeCsv).join(',')];

  for (const sess of sessions) {
    const { rows } = queryReadings({ session_id: sess.id, limit: 50000, order: 'ASC' });
    // Compute stats primarily on sampling rows if present, else all rows in session
    const samplingRows = rows.filter((r) => r.stage === 'sampling');
    const targetRows = samplingRows.length ? samplingRows : rows;

    const line = [
      sess.id,
      sess.title,
      sess.sample_label,
      sess.fermentation_phase,
      sess.condition_group,
      sess.trial_number,
      sess.status,
      sess.started_at,
      sess.ended_at || '',
      sess.sample_duration_sec,
      sess.purge_duration_sec,
      sess.reading_count,
      sess.sampling_count || 0,
      sess.purge_count || 0
    ];

    for (const s of activeSensors) {
      const vals = targetRows
        .map((r) => r.values[s.sensor_key]?.value)
        .filter((v) => Number.isFinite(v));

      if (!vals.length) {
        line.push('', '', '', '');
      } else {
        const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
        const min = Math.min(...vals);
        const max = Math.max(...vals);
        const variance = vals.reduce((acc, x) => acc + (x - mean) ** 2, 0) / vals.length;
        const std = Math.sqrt(variance);
        line.push(mean.toFixed(4), min.toFixed(4), max.toFixed(4), std.toFixed(4));
      }
    }
    line.push(sess.notes || '');
    lines.push(line.map(escapeCsv).join(','));
  }

  return '\uFEFF' + lines.join('\r\n');
}

module.exports = {
  DB_PATH,
  formatWIB,
  listSensors,
  createSensor,
  updateSensor,
  deleteSensor,
  listSessions,
  getActiveSession,
  createSession,
  updateSessionStage,
  deleteSession,
  checkSessionAutoTransition,
  getLatestDeviceState,
  setGlobalRelayDesired,
  setSampleInterval,
  ingestReading,
  queryReadings,
  calibrateBaselineFromLatest,
  getPhaseRules,
  savePhaseRules,
  autoComputePhaseRulesFromDb,
  classifyReading,
  getSummary,
  deleteReading,
  clearDatabase,
  buildRawCsv,
  buildRecapCsv
};
