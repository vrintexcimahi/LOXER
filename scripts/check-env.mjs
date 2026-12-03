import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.cwd();
const STRICT = process.argv.includes('--strict') || process.env.NODE_ENV === 'production';

function parseEnvFile(envPath) {
  const parsed = {};
  if (!fs.existsSync(envPath)) return parsed;
  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    parsed[key] = val;
  }
  return parsed;
}

const fileEnv = parseEnvFile(path.join(ROOT, '.env'));
const getEnv = (key) => process.env[key] ?? fileEnv[key] ?? '';

const errors = [];
const warnings = [];

const nodeEnv = getEnv('NODE_ENV') || 'development';
const jwtSecret = getEnv('JWT_SECRET');
const bypassEnv = getEnv('ALLOW_LOCAL_ADMIN_BYPASS');
const adminInitPw = getEnv('ADMIN_INITIAL_PASSWORD');
const routerKey = getEnv('ROUTER_API_KEY');

if (!jwtSecret || jwtSecret === 'loxer-local-jwt-secret-key-2026' || jwtSecret.length < 32) {
  const msg = !jwtSecret
    ? 'JWT_SECRET belum disetel.'
    : jwtSecret === 'loxer-local-jwt-secret-key-2026'
      ? 'JWT_SECRET masih memakai default lokal yang tidak aman.'
      : `JWT_SECRET terlalu pendek (${jwtSecret.length} karakter; disarankan >= 32).`;
  if (STRICT) errors.push(msg);
  else warnings.push(msg);
}

if (STRICT && bypassEnv === 'true') {
  errors.push('ALLOW_LOCAL_ADMIN_BYPASS=true tidak diizinkan pada mode produksi/strict.');
}

if (adminInitPw && (adminInitPw === 'kayaraya3+' || adminInitPw.length < 12)) {
  const msg = 'ADMIN_INITIAL_PASSWORD lemah atau menggunakan nilai legacy.';
  if (STRICT) errors.push(msg);
  else warnings.push(msg);
}

if (!routerKey) {
  warnings.push('ROUTER_API_KEY belum disetel (fitur AI Smart Extract / Live Interview non-mock tidak aktif).');
}

const dbPath = path.join(ROOT, 'data', 'loxer.db');
let dbSummary = 'not_initialized';
if (fs.existsSync(dbPath)) {
  try {
    const db = new DatabaseSync(dbPath, { open: true, readOnly: true });
    const wal = db.prepare('PRAGMA journal_mode').get();
    const fkRows = db.prepare('PRAGMA foreign_key_check').all();
    db.close();
    if (fkRows.length > 0) {
      errors.push(`PRAGMA foreign_key_check menemukan ${fkRows.length} pelanggaran integritas.`);
    }
    dbSummary = `ok (journal=${wal?.journal_mode || 'unknown'}, fk_violations=${fkRows.length})`;
  } catch (err) {
    errors.push(`Gagal memeriksa data/loxer.db: ${err.message}`);
  }
}

console.log('=== LOXER Environment & Preflight Check ===');
console.log(`Mode          : ${nodeEnv} (strict=${STRICT})`);
console.log(`JWT_SECRET    : ${jwtSecret ? `configured (len=${jwtSecret.length})` : 'unset'}`);
console.log(`Admin Bypass  : ${bypassEnv || 'unset (blocked in prod)'}`);
console.log(`SQLite DB     : ${dbSummary}`);
for (const w of warnings) console.log(`[WARN] ${w}`);
for (const e of errors) console.error(`[FAIL] ${e}`);

if (errors.length > 0) {
  console.error(`Preflight gagal dengan ${errors.length} error.`);
  process.exit(1);
}
console.log('Preflight PASS.');

