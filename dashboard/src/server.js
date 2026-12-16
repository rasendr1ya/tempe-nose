'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { URL } = require('node:url');
const store = require('./db');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.ino': 'text/plain; charset=utf-8'
};

const sseClients = new Set();

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const list = [];
  for (const [name, infos] of Object.entries(nets)) {
    for (const info of infos || []) {
      if (info.family === 'IPv4' && !info.internal) {
        const isWifi = /wi-?fi|wlan|wireless/i.test(name);
        const isVirtual = /vmware|virtual|vbox|hyper-v|wsl|vethernet/i.test(name);
        list.push({
          interface: name,
          address: info.address,
          priority: isWifi ? 0 : (isVirtual ? 2 : 1)
        });
      }
    }
  }
  list.sort((a, b) => a.priority - b.priority);
  return list.map(({ interface: iface, address }) => ({ interface: iface, address }));
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { ok: false, error: message });
}

function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 1_000_000) {
        reject(new Error('Payload terlalu besar'));
        req.destroy();
        return;
      }
      raw += chunk;
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Format JSON tidak valid'));
      }
    });
    req.on('error', reject);
  });
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  const raw = typeof fwd === 'string' ? fwd.split(',')[0].trim() : (req.socket?.remoteAddress || '');
  return raw.replace(/^::ffff:/, '');
}

function fileStamp() {
  const now = new Date(Date.now() + 7 * 60 * 60 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}_${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}`;
}

function serveStatic(req, res, pathname) {
  const clean = pathname === '/' ? '/index.html' : pathname;
  const target = path.normalize(path.join(PUBLIC_DIR, clean));
  if (!target.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(target, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=60'
    });
    fs.createReadStream(target).pipe(res);
  });
}

// Background timer to handle automatic 60s sampling -> 60s purge -> completed transitions
let lastSessionSignature = '';
setInterval(() => {
  try {
    const sess = store.checkSessionAutoTransition();
    const sig = sess ? `${sess.id}:${sess.status}:${sess.stage}` : 'none';
    if (sig !== lastSessionSignature) {
      lastSessionSignature = sig;
      broadcast('state_changed', { summary: store.getSummary() });
    }
  } catch (err) {
    console.error('Session transition tick error:', err.message);
  }
}, 1000);

// SSE heartbeat every 15s
setInterval(() => {
  for (const res of sseClients) {
    try {
      res.write(': keepalive\n\n');
    } catch {
      sseClients.delete(res);
    }
  }
}, 15000);

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;
  const method = req.method || 'GET';

  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end();
    return;
  }

  try {
    // --- SSE Realtime Stream ---
    if (method === 'GET' && pathname === '/api/stream') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*'
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, server_time_ms: Date.now() })}\n\n`);
      sseClients.add(res);
      req.on('close', () => sseClients.delete(res));
      return;
    }

    // --- ESP32 Telemetry Ingest ---
    if (method === 'POST' && pathname === '/api/ingest') {
      const body = await parseJsonBody(req);
      const clientIp = getClientIp(req);
      const result = store.ingestReading(body, clientIp);
      console.log(`[INGEST] #${result.reading.id} dari ${clientIp} (${result.reading.device_id}) | Total DB: ${result.total_readings}`);

      broadcast('reading', {
        reading: result.reading,
        total_readings: result.total_readings,
        device: {
          ...result.device,
          is_online: true
        },
        active_session: result.active_session,
        classification: result.classification
      });

      return sendJson(res, 201, {
        ok: true,
        reading_id: result.reading.id,
        total_readings: result.total_readings,
        relay_desired: Boolean(result.device.relay_desired),
        sample_interval_ms: result.device.sample_interval_ms,
        active_session_id: result.active_session ? result.active_session.id : null,
        stage: result.reading.stage
      });
    }

    // --- Dashboard Summary & Network Info ---
    if (method === 'GET' && pathname === '/api/summary') {
      return sendJson(res, 200, {
        ok: true,
        ...store.getSummary(),
        network: {
          port: PORT,
          addresses: getLanAddresses()
        }
      });
    }

    // --- Phase Classification Rules (Rule-Based / Thresholding) ---
    if (method === 'GET' && pathname === '/api/phase-rules') {
      return sendJson(res, 200, { ok: true, rules: store.getPhaseRules() });
    }

    if (method === 'POST' && pathname === '/api/phase-rules') {
      const body = await parseJsonBody(req);
      const rules = store.savePhaseRules(body);
      broadcast('state_changed', { summary: store.getSummary() });
      return sendJson(res, 200, { ok: true, rules });
    }

    if (method === 'POST' && pathname === '/api/phase-rules/auto') {
      const result = store.autoComputePhaseRulesFromDb();
      broadcast('state_changed', { summary: store.getSummary() });
      return sendJson(res, 200, { ok: true, ...result });
    }

    // --- Sensors CRUD ---
    if (method === 'GET' && pathname === '/api/sensors') {
      return sendJson(res, 200, { ok: true, sensors: store.listSensors(false) });
    }

    if (method === 'POST' && pathname === '/api/sensors') {
      const body = await parseJsonBody(req);
      const created = store.createSensor(body);
      broadcast('state_changed', { summary: store.getSummary() });
      return sendJson(res, 201, { ok: true, sensor: created });
    }

    if (method === 'POST' && pathname === '/api/sensors/calibrate-baseline') {
      const cal = store.calibrateBaselineFromLatest();
      broadcast('state_changed', { summary: store.getSummary() });
      return sendJson(res, 200, { ok: true, calibration: cal });
    }

    const sensorMatch = pathname.match(/^\/api\/sensors\/(\d+)$/);
    if (sensorMatch) {
      const id = Number(sensorMatch[1]);
      if (method === 'PATCH') {
        const body = await parseJsonBody(req);
        const updated = store.updateSensor(id, body);
        broadcast('state_changed', { summary: store.getSummary() });
        return sendJson(res, 200, { ok: true, sensor: updated });
      }
      if (method === 'DELETE') {
        const del = store.deleteSensor(id);
        broadcast('state_changed', { summary: store.getSummary() });
        return sendJson(res, 200, { ok: true, ...del });
      }
    }

    // --- Readings Query & Delete ---
    if (method === 'GET' && pathname === '/api/readings') {
      const q = parsedUrl.searchParams;
      const data = store.queryReadings({
        limit: q.get('limit') ? Number(q.get('limit')) : 100,
        offset: q.get('offset') ? Number(q.get('offset')) : 0,
        session_id: q.get('session_id') || undefined,
        phase: q.get('phase') || undefined,
        condition_group: q.get('condition_group') || undefined,
        stage: q.get('stage') || undefined,
        since_ms: q.get('since_ms') ? Number(q.get('since_ms')) : undefined,
        order: q.get('order') || 'DESC'
      });
      return sendJson(res, 200, { ok: true, ...data });
    }

    const readingMatch = pathname.match(/^\/api\/readings\/(\d+)$/);
    if (readingMatch && method === 'DELETE') {
      const del = store.deleteReading(Number(readingMatch[1]));
      broadcast('state_changed', { summary: store.getSummary() });
      return sendJson(res, 200, { ok: true, ...del });
    }

    // --- Clear Entire Database (readings + sessions, keeps sensor config) ---
    if (method === 'POST' && pathname === '/api/database/clear') {
      const resClear = store.clearDatabase();
      broadcast('state_changed', { summary: store.getSummary() });
      return sendJson(res, 200, { ok: true, ...resClear });
    }

    // --- Sessions CRUD ---
    if (method === 'GET' && pathname === '/api/sessions') {
      return sendJson(res, 200, { ok: true, sessions: store.listSessions(), active_session: store.getActiveSession() });
    }

    if (method === 'POST' && pathname === '/api/sessions') {
      const body = await parseJsonBody(req);
      const session = store.createSession(body);
      broadcast('state_changed', { summary: store.getSummary() });
      return sendJson(res, 201, { ok: true, session });
    }

    const sessionMatch = pathname.match(/^\/api\/sessions\/(\d+)$/);
    if (sessionMatch) {
      const id = Number(sessionMatch[1]);
      if (method === 'PATCH') {
        const body = await parseJsonBody(req);
        const updated = store.updateSessionStage(id, body.action, body.notes);
        broadcast('state_changed', { summary: store.getSummary() });
        return sendJson(res, 200, { ok: true, session: updated });
      }
      if (method === 'DELETE') {
        const del = store.deleteSession(id);
        broadcast('state_changed', { summary: store.getSummary() });
        return sendJson(res, 200, { ok: true, ...del });
      }
    }

    // --- Device Controls (Purge Relay K1 / GPIO10 & Sampling Interval) ---
    if (method === 'POST' && pathname === '/api/device/relay') {
      const body = await parseJsonBody(req);
      const dev = store.setGlobalRelayDesired(Boolean(body.relay_desired));
      broadcast('state_changed', { summary: store.getSummary() });
      return sendJson(res, 200, { ok: true, device: dev });
    }

    if (method === 'POST' && pathname === '/api/device/config') {
      const body = await parseJsonBody(req);
      const dev = store.setSampleInterval(body.sample_interval_ms);
      broadcast('state_changed', { summary: store.getSummary() });
      return sendJson(res, 200, { ok: true, device: dev });
    }

    // --- CSV Exports ---
    if (method === 'GET' && pathname === '/api/export/csv') {
      const q = parsedUrl.searchParams;
      const filters = {
        session_id: q.get('session_id') || undefined,
        phase: q.get('phase') || undefined,
        condition_group: q.get('condition_group') || undefined,
        stage: q.get('stage') || undefined
      };
      const csv = store.buildRawCsv(filters);
      const tag = filters.session_id ? `sesi${filters.session_id}_` : '';
      const filename = `enose_tempe_${tag}${fileStamp()}.csv`;
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store'
      });
      res.end(csv);
      return;
    }

    if (method === 'GET' && pathname === '/api/export/recap-csv') {
      const csv = store.buildRecapCsv();
      const filename = `enose_tempe_rekap_sesi_${fileStamp()}.csv`;
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store'
      });
      res.end(csv);
      return;
    }

    // --- Download Arduino Firmware directly from Dashboard ---
    if (method === 'GET' && pathname === '/api/firmware/ino') {
      const inoPath = path.join(__dirname, '..', '..', 'firmware', 'enose_esp32c3', 'enose_esp32c3.ino');
      if (!fs.existsSync(inoPath)) {
        return sendError(res, 404, 'File firmware tidak ditemukan');
      }
      const content = fs.readFileSync(inoPath, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': 'attachment; filename="enose_esp32c3.ino"'
      });
      res.end(content);
      return;
    }

    // --- Static Files ---
    if (method === 'GET') {
      return serveStatic(req, res, pathname);
    }

    return sendError(res, 404, 'Endpoint tidak ditemukan');
  } catch (err) {
    console.error('[API Error]', err);
    return sendError(res, 400, err.message || 'Terjadi kesalahan pada server');
  }
});

server.listen(PORT, HOST, () => {
  const addrs = getLanAddresses();
  console.log('======================================================');
  console.log('  E-Nose Tempe IoT Dashboard & Database Server');
  console.log('======================================================');
  console.log(`  Database : ${store.DB_PATH}`);
  console.log(`  Local    : http://localhost:${PORT}`);
  for (const a of addrs) {
    console.log(`  LAN (${a.interface}) : http://${a.address}:${PORT}`);
    console.log(`  ESP32 Ingest URL : http://${a.address}:${PORT}/api/ingest`);
  }
  console.log('======================================================');
});
