const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const app = express();
const PORT = Number(process.env.PORT || 10000);
const DATA_FILE = process.env.LICENSE_DATA_FILE || '/var/data/licenses.json';
const ADMIN_SECRET = process.env.ADMIN_SECRET || '';
const SIGNING_SECRET = process.env.SIGNING_SECRET || '';
const SERVICE_VERSION = '1.0.0';

if (!SIGNING_SECRET) console.warn('[license] SIGNING_SECRET is not set; set it in Render before production use.');
app.disable('x-powered-by');
app.use(express.json({ limit: '256kb' }));
app.use(express.urlencoded({ extended: false, limit: '256kb' }));

function readStore() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    return { licenses: parsed.licenses || {} };
  } catch { return { licenses: {} }; }
}
function writeStore(store) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, DATA_FILE);
}
function initialStore() {
  const store = readStore();
  const seed = process.env.LICENSE_KEYS_JSON;
  if (seed && Object.keys(store.licenses).length === 0) {
    try {
      const keys = JSON.parse(seed);
      for (const item of keys) {
        if (item.key) store.licenses[item.key] = normalizeLicense(item);
      }
      writeStore(store);
    } catch (e) { console.error('[license] invalid LICENSE_KEYS_JSON'); }
  }
  return store;
}
let store = initialStore();

function normalizeLicense(item) {
  return {
    key: String(item.key),
    plan: String(item.plan || 'standard'),
    expiresAt: item.expiresAt ? new Date(item.expiresAt).toISOString() : null,
    maxDevices: Math.max(1, Number(item.maxDevices || 1)),
    devices: Array.isArray(item.devices) ? [...new Set(item.devices.map(String))] : [],
    revoked: Boolean(item.revoked),
    createdAt: item.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString()
  };
}
function bodyValue(body, ...names) {
  for (const name of names) if (body && body[name] !== undefined && body[name] !== null) return String(body[name]).trim();
  return '';
}
function digest(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function sign(payload) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', SIGNING_SECRET || 'unset').update(encoded).digest('base64url');
  return `${encoded}.${mac}`;
}
function result(status, code, extra = {}) {
  const active = status === 'active';
  return {
    ok: active,
    authorized: active,
    // The current APK accepts success only when status is exactly "ok".
    status: active ? 'ok' : status,
    code,
    ...extra
  };
}
function verifyLicense(req) {
  let key = bodyValue(req.body, 'license_key', 'licenseKey', 'key');
  let deviceId = bodyValue(req.body, 'device_id', 'deviceId', 'device', 'installation_id', 'installationId');
  // The APK uses GET /status with the activation token in Authorization and the device in X-Device-ID.
  const bearer = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if ((!key || !deviceId) && bearer) {
    try {
      const [encoded, mac] = bearer.split('.');
      const expected = crypto.createHmac('sha256', SIGNING_SECRET || 'unset').update(encoded).digest('base64url');
      if (encoded && mac && crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) {
        const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
        deviceId = deviceId || String(req.get('x-device-id') || payload.device || '');
        key = Object.keys(store.licenses).find((candidate) => digest(candidate).slice(0, 16) === payload.key_id) || '';
      }
    } catch { /* invalid token is handled below */ }
  }
  if (!key || !deviceId) return { response: result('invalid', 'LICENSE_KEY_OR_DEVICE_MISSING') };
  const license = store.licenses[key];
  if (!license) return { response: result('invalid', 'LICENSE_NOT_FOUND') };
  if (license.revoked) return { response: result('revoked', 'LICENSE_REVOKED') };
  if (license.expiresAt && Date.parse(license.expiresAt) <= Date.now()) return { response: result('expired', 'LICENSE_EXPIRED', { expires_at: license.expiresAt }) };
  const device = digest(deviceId).slice(0, 32);
  if (!license.devices.includes(device) && license.devices.length >= license.maxDevices) {
    return { response: result('invalid', 'DEVICE_LIMIT_REACHED') };
  }
  if (!license.devices.includes(device)) { license.devices.push(device); license.updatedAt = new Date().toISOString(); writeStore(store); }
  const now = Date.now();
  const expiresAtMs = license.expiresAt ? Date.parse(license.expiresAt) : 0;
  const payload = { key_id: digest(key).slice(0, 16), device, plan: license.plan, expires_at: expiresAtMs };
  return {
    license,
    response: result('active', 'LICENSE_OK', {
      token: sign(payload),
      license_id: digest(key).slice(0, 16),
      // The APK compares this field literally with the uppercase value ACTIVE.
      license_status: 'ACTIVE',
      duration: license.expiresAt ? Math.max(0, expiresAtMs - now) : 0,
      regatta_plan: license.plan,
      activated_at: now,
      expires_at: expiresAtMs,
      seconds_left: license.expiresAt ? Math.max(0, Math.floor((expiresAtMs - now) / 1000)) : 0,
      device_id: device
    })
  };
}

app.get('/', (_req, res) => res.json({ service: 'regtools-license-server', version: SERVICE_VERSION, status: 'online' }));
app.get('/health', (_req, res) => res.json({ ok: true, service: 'regtools-license-server' }));
app.post('/v1/license/activate', (req, res) => res.status(200).json(verifyLicense(req).response));
app.post('/v1/license/status', (req, res) => res.status(200).json(verifyLicense(req).response));
app.get('/v1/license/status', (req, res) => res.status(200).json(verifyLicense(req).response));

function admin(req, res, next) {
  if (!ADMIN_SECRET || req.get('authorization') !== `Bearer ${ADMIN_SECRET}`) return res.status(401).json({ error: 'admin_unauthorized' });
  next();
}
app.post('/admin/licenses', admin, (req, res) => {
  const item = req.body || {};
  if (!item.key) return res.status(400).json({ error: 'key_required' });
  store.licenses[String(item.key)] = normalizeLicense(item);
  writeStore(store);
  res.status(201).json({ ok: true, license: { ...store.licenses[String(item.key)], devices: undefined } });
});
app.patch('/admin/licenses/:key', admin, (req, res) => {
  const key = req.params.key;
  if (!store.licenses[key]) return res.status(404).json({ error: 'license_not_found' });
  store.licenses[key] = normalizeLicense({ ...store.licenses[key], ...req.body, key });
  writeStore(store);
  res.json({ ok: true });
});
app.get('/admin/licenses', admin, (_req, res) => res.json({ licenses: Object.values(store.licenses).map(({ devices, ...x }) => x) }));
app.use((_req, res) => res.status(404).json({ error: 'route_not_found' }));

app.listen(PORT, '0.0.0.0', () => console.log(`[license] listening on ${PORT}`));
