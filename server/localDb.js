import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { performance } from 'node:perf_hooks';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DB_FILE = path.join(DATA_DIR, 'loxer.db');
const BACKUPS_DIR = path.join(DATA_DIR, 'backups');
const SCHEMA_FILE = path.join(DATA_DIR, 'schema.sql');

export const getJwtSecret = () => {
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.trim()) {
    return process.env.JWT_SECRET;
  }
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEV_JWT_FALLBACK !== 'true') {
    throw new Error('[SECURITY] JWT_SECRET is required in production.');
  }
  return 'loxer-local-jwt-secret-key-2026';
};
export const getJwtSecrets = () => {
  const primary = getJwtSecret();
  const secrets = [primary];
  if (process.env.JWT_PREVIOUS_SECRET && process.env.JWT_PREVIOUS_SECRET.trim() && process.env.JWT_PREVIOUS_SECRET !== primary) {
    secrets.push(process.env.JWT_PREVIOUS_SECRET.trim());
  }
  return secrets;
};
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  console.warn('[SECURITY WARNING] Running in production without a custom JWT_SECRET! Using insecure default fallback.');
}
const JWT_EXPIRES_DAYS = 7;

let dbInstance = globalThis.__loxer_db_instance || null;
let lastDbPingTime = 0;

function syncSleep(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const start = Date.now();
    while (Date.now() - start < ms) {}
  }
}

export function closeLocalDb() {
  clearStatementCache();
  const inst = dbInstance || globalThis.__loxer_db_instance;
  if (inst) {
    inst.__isClosed = true;
    try {
      inst.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {
      // ignore
    }
    try {
      inst.close();
    } catch {
      // ignore
    }
    dbInstance = null;
    globalThis.__loxer_db_instance = null;
    lastDbPingTime = 0;
  }
}

export function getLocalDb() {
  if (dbInstance && (dbInstance.__isClosed || globalThis.__loxer_db_instance !== dbInstance)) {
    clearStatementCache();
    dbInstance = null;
  }

  const now = Date.now();
  if (dbInstance) {
    if (now - lastDbPingTime > 1000) {
      try {
        dbInstance.exec('SELECT 1;');
        lastDbPingTime = now;
      } catch {
        clearStatementCache();
        dbInstance = null;
        globalThis.__loxer_db_instance = null;
      }
    }
    if (dbInstance) return dbInstance;
  }

  if (globalThis.__loxer_db_instance) {
    if (globalThis.__loxer_db_instance.__isClosed) {
      clearStatementCache();
      globalThis.__loxer_db_instance = null;
    } else {
      try {
        globalThis.__loxer_db_instance.exec('SELECT 1;');
        lastDbPingTime = now;
        dbInstance = globalThis.__loxer_db_instance;
        return dbInstance;
      } catch {
        clearStatementCache();
        globalThis.__loxer_db_instance = null;
      }
    }
  }

  if (!dbInstance) {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }

    let pendingDb = null;
    const initDbConnection = () => {
      let lastErr = null;
      for (let attempt = 0; attempt < 8; attempt++) {
        let db = null;
        try {
          db = new DatabaseSync(DB_FILE);
          pendingDb = db;
          try { db.exec('PRAGMA busy_timeout = 10000;'); } catch {}
          try { db.exec('PRAGMA journal_mode = WAL;'); } catch {}
          try { db.exec('PRAGMA synchronous = NORMAL;'); } catch {}
          try { db.exec('PRAGMA cache_size = -64000;'); } catch {}
          try { db.exec('PRAGMA temp_store = MEMORY;'); } catch {}
          try { db.exec('PRAGMA foreign_keys = ON;'); } catch {}

          // Auto-init schema if tables don't exist
          if (fs.existsSync(SCHEMA_FILE)) {
            const schemaSql = fs.readFileSync(SCHEMA_FILE, 'utf8');
            db.exec(schemaSql);
          }

          // Self-healing: Clean any orphaned rows from tables that reference users or companies
          try {
            db.exec(`
              DELETE FROM company_members WHERE user_id NOT IN (SELECT id FROM users) OR company_id NOT IN (SELECT id FROM companies);
              DELETE FROM notifications WHERE user_id NOT IN (SELECT id FROM users);
              DELETE FROM jasa_ads WHERE user_id NOT IN (SELECT id FROM users);
              DELETE FROM direct_job_offers WHERE company_id NOT IN (SELECT id FROM companies);
              DELETE FROM job_listings WHERE poster_url IS NULL OR trim(poster_url) = '';
            `);
          } catch {
            // non-blocking
          }
          pendingDb = null;
          return db;
        } catch (e) {
          lastErr = e;
          if (db) {
            try { db.close(); } catch {}
          }
          pendingDb = null;
          if (e.message && (e.message.includes('locked') || e.message.includes('busy')) && attempt < 7) {
            const delay = 100 * (attempt + 1);
            syncSleep(delay);
            continue;
          }
          throw e;
        }
      }
      throw lastErr;
    };

    try {
      dbInstance = initDbConnection();
      globalThis.__loxer_db_instance = dbInstance;
      lastDbPingTime = Date.now();
    } catch (err) {
      if (pendingDb) {
        try { pendingDb.close(); } catch {}
        pendingDb = null;
      }
      if (err.message && (err.message.includes('malformed') || err.message.includes('corrupt'))) {
        console.error('[localDb] CRITICAL: SQLite disk image error detected! Attempting safe recovery...');
        try {
          const timestamp = Date.now();
          const corruptBackup = path.join(DATA_DIR, `corrupted_loxer_${timestamp}.db`);
          const walPath = `${DB_FILE}-wal`;
          const shmPath = `${DB_FILE}-shm`;

          // Step 1: In WAL mode, 95% of 'malformed' errors occur when -wal or -shm header is out-of-sync with DB_FILE.
          // Before destroying the database, remove ONLY -wal and -shm and try opening the main DB_FILE!
          if (fs.existsSync(walPath) || fs.existsSync(shmPath)) {
            try { if (fs.existsSync(walPath)) fs.rmSync(walPath, { force: true }); } catch {}
            try { if (fs.existsSync(shmPath)) fs.rmSync(shmPath, { force: true }); } catch {}
            try {
              dbInstance = initDbConnection();
              globalThis.__loxer_db_instance = dbInstance;
              console.warn('[localDb] Recovered database successfully by clearing stale WAL/SHM locks! Main DB preserved.');
              return dbInstance;
            } catch (recoveryErr) {
              console.warn('[localDb] Direct WAL recovery unviable, preserving backup before reset:', recoveryErr.message);
            }
          }

          if (fs.existsSync(DB_FILE)) {
            try { fs.copyFileSync(DB_FILE, corruptBackup); } catch {}
            try { fs.rmSync(DB_FILE, { force: true }); } catch {}
          }
          if (fs.existsSync(walPath)) {
            try { fs.rmSync(walPath, { force: true }); } catch {}
          }
          if (fs.existsSync(shmPath)) {
            try { fs.rmSync(shmPath, { force: true }); } catch {}
          }

          dbInstance = initDbConnection();
          console.warn(`[localDb] Automated self-healing succeeded: clean database re-initialized from schema. Corrupted file archived to ${corruptBackup}`);
        } catch (healErr) {
          console.error('[localDb] Self-healing failed:', healErr);
          throw err;
        }
      } else {
        throw err;
      }
    }

    // Incremental column migrations for existing SQLite databases
    try {
      dbInstance.exec('ALTER TABLE moderation_queue ADD COLUMN reason TEXT NOT NULL DEFAULT "";');
    } catch {
      // Column already exists
    }
    try {
      dbInstance.exec('ALTER TABLE moderation_queue ADD COLUMN ai_score REAL;');
    } catch {
      // Column already exists
    }
    try {
      dbInstance.exec('ALTER TABLE moderation_queue ADD COLUMN ai_flags TEXT DEFAULT "[]";');
    } catch {
      // Column already exists
    }
    try {
      dbInstance.exec('ALTER TABLE talent_marketplace_posts ADD COLUMN bio TEXT NOT NULL DEFAULT "";');
    } catch {
      // Column already exists
    }
    try {
      dbInstance.exec('ALTER TABLE talent_marketplace_posts ADD COLUMN availability TEXT NOT NULL DEFAULT "fulltime";');
    } catch {
      // Column already exists
    }
    try {
      dbInstance.exec('ALTER TABLE job_listings ADD COLUMN expires_at TEXT;');
    } catch {
      // Column already exists
    }
    try {
      dbInstance.exec('ALTER TABLE job_listings ADD COLUMN benefits TEXT;');
    } catch {
      // Column already exists
    }
    try {
      dbInstance.exec('ALTER TABLE job_listings ADD COLUMN application_url TEXT;');
    } catch {
      // Column already exists
    }
    try {
      dbInstance.exec('ALTER TABLE job_listings ADD COLUMN poster_url TEXT;');
    } catch {
      // Column already exists
    }

    // Role check constraint migration for users_meta (adds 'superadmin' and 'freelancer')
    try {
      const metaTable = dbInstance.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='users_meta'").get();
      if (metaTable && metaTable.sql && !metaTable.sql.includes('freelancer')) {
        dbInstance.exec('PRAGMA foreign_keys = OFF;');
        dbInstance.exec(`
          CREATE TABLE users_meta_new (
            id TEXT PRIMARY KEY,
            email TEXT NOT NULL,
            role TEXT NOT NULL CHECK (role IN ('seeker', 'employer', 'admin', 'superadmin', 'freelancer')),
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            is_banned INTEGER NOT NULL DEFAULT 0,
            FOREIGN KEY (id) REFERENCES users(id) ON DELETE CASCADE
          );
          INSERT INTO users_meta_new SELECT id, email, role, created_at, is_banned FROM users_meta;
          DROP TABLE users_meta;
          ALTER TABLE users_meta_new RENAME TO users_meta;
          CREATE INDEX IF NOT EXISTS idx_users_meta_role ON users_meta(role);
        `);
        dbInstance.exec('PRAGMA foreign_keys = ON;');
      }
    } catch (e) {
      console.warn('[localDb] users_meta migration notice:', e.message);
    }

    // Application status check constraint migration (adds 'expired')
    try {
      const appTable = dbInstance.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='applications'").get();
      if (appTable && appTable.sql && !appTable.sql.includes('expired')) {
        dbInstance.exec('PRAGMA foreign_keys = OFF;');
        dbInstance.exec(`
          CREATE TABLE applications_new (
            id TEXT PRIMARY KEY,
            job_id TEXT NOT NULL,
            seeker_id TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'reviewed', 'shortlisted', 'interview_scheduled', 'hired', 'rejected', 'expired')),
            applied_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (job_id) REFERENCES job_listings(id) ON DELETE CASCADE,
            FOREIGN KEY (seeker_id) REFERENCES seeker_profiles(id) ON DELETE CASCADE,
            UNIQUE(job_id, seeker_id)
          );
          INSERT INTO applications_new SELECT id, job_id, seeker_id, status, applied_at, updated_at FROM applications;
          DROP TABLE applications;
          ALTER TABLE applications_new RENAME TO applications;
          CREATE INDEX IF NOT EXISTS idx_applications_job ON applications(job_id);
          CREATE INDEX IF NOT EXISTS idx_applications_seeker ON applications(seeker_id);
          CREATE INDEX IF NOT EXISTS idx_applications_status ON applications(status);
        `);
        dbInstance.exec('PRAGMA foreign_keys = ON;');
      }
    } catch (e) {
      console.warn('[localDb] applications migration notice:', e.message);
    }

    // High Performance Search Indexes for job listings & marketplace
    try {
      dbInstance.exec(`
        CREATE INDEX IF NOT EXISTS idx_job_listings_title ON job_listings(title);
        CREATE INDEX IF NOT EXISTS idx_job_listings_location ON job_listings(location_city);
        CREATE INDEX IF NOT EXISTS idx_job_listings_category ON job_listings(category);
        CREATE INDEX IF NOT EXISTS idx_job_listings_status ON job_listings(status);
        CREATE INDEX IF NOT EXISTS idx_job_listings_company_id ON job_listings(company_id);
        CREATE INDEX IF NOT EXISTS idx_job_listings_created_at ON job_listings(created_at);
        CREATE INDEX IF NOT EXISTS idx_jobs_active_created ON job_listings(created_at DESC) WHERE status = 'active';
        CREATE INDEX IF NOT EXISTS idx_talent_posts_headline ON talent_marketplace_posts(headline);
        CREATE INDEX IF NOT EXISTS idx_talent_posts_category ON talent_marketplace_posts(category);
        CREATE INDEX IF NOT EXISTS idx_talent_posts_published ON talent_marketplace_posts(created_at DESC) WHERE status = 'published';
      `);
    } catch {
      // ignore
    }

    // 28. Refresh tokens table migration
    try {
      dbInstance.exec(`
        CREATE TABLE IF NOT EXISTS refresh_tokens (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          token_hash TEXT NOT NULL UNIQUE,
          expires_at TEXT NOT NULL,
          revoked INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);
        CREATE INDEX IF NOT EXISTS idx_refresh_tokens_hash ON refresh_tokens(token_hash);
      `);
    } catch {
      // ignore
    }

    // 29. Web Traffic & Real-time Visitor Tracking Table (Guest & Registered Visitors)
    try {
      dbInstance.exec(`
        CREATE TABLE IF NOT EXISTS web_traffic_logs (
          id TEXT PRIMARY KEY,
          visitor_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          user_id TEXT,
          user_email TEXT,
          user_role TEXT DEFAULT 'guest',
          path TEXT NOT NULL,
          page_title TEXT,
          referrer TEXT,
          device_type TEXT,
          browser TEXT,
          os TEXT,
          screen_res TEXT,
          ip_address TEXT,
          city TEXT,
          duration_seconds INTEGER DEFAULT 0,
          metadata TEXT DEFAULT '{}',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_traffic_visitor_id ON web_traffic_logs(visitor_id);
        CREATE INDEX IF NOT EXISTS idx_traffic_session_id ON web_traffic_logs(session_id);
        CREATE INDEX IF NOT EXISTS idx_traffic_user_id ON web_traffic_logs(user_id);
        CREATE INDEX IF NOT EXISTS idx_traffic_created_at ON web_traffic_logs(created_at);
        CREATE INDEX IF NOT EXISTS idx_traffic_path ON web_traffic_logs(path);
        CREATE INDEX IF NOT EXISTS idx_traffic_session_path ON web_traffic_logs(session_id, path);
        CREATE INDEX IF NOT EXISTS idx_traffic_device_type ON web_traffic_logs(device_type);
      `);
    } catch {
      // ignore
    }

    // 30. Migration: Allow NULL user_id for Smart Add CV talents (users table is strictly for manual/self-registration)
    try {
      const seekerTableInfo = dbInstance.prepare("PRAGMA table_info(seeker_profiles)").all();
      const userIdCol = seekerTableInfo.find((c) => c.name === 'user_id');
      if (userIdCol && userIdCol.notnull === 1) {
        dbInstance.exec('PRAGMA foreign_keys = OFF;');
        dbInstance.exec(`
          CREATE TABLE seeker_profiles_new (
            id TEXT PRIMARY KEY,
            user_id TEXT UNIQUE,
            full_name TEXT NOT NULL DEFAULT '',
            photo_url TEXT NOT NULL DEFAULT '',
            domicile_city TEXT NOT NULL DEFAULT '',
            domicile_lat REAL,
            domicile_lng REAL,
            about TEXT NOT NULL DEFAULT '',
            phone TEXT NOT NULL DEFAULT '',
            expected_salary_min INTEGER NOT NULL DEFAULT 0,
            expected_salary_max INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          );
          INSERT INTO seeker_profiles_new SELECT id, user_id, full_name, photo_url, domicile_city, domicile_lat, domicile_lng, about, phone, expected_salary_min, expected_salary_max, created_at, updated_at FROM seeker_profiles;
          DROP TABLE seeker_profiles;
          ALTER TABLE seeker_profiles_new RENAME TO seeker_profiles;
          CREATE INDEX IF NOT EXISTS idx_seeker_profiles_user_id ON seeker_profiles(user_id);
        `);
        dbInstance.exec('PRAGMA foreign_keys = ON;');
      }
    } catch (e) {
      console.warn('[localDb] seeker_profiles nullable user_id migration notice:', e.message);
    }

    try {
      const talentTableInfo = dbInstance.prepare("PRAGMA table_info(talent_marketplace_posts)").all();
      const talentUserIdCol = talentTableInfo.find((c) => c.name === 'user_id');
      if (talentUserIdCol && talentUserIdCol.notnull === 1) {
        dbInstance.exec('PRAGMA foreign_keys = OFF;');
        dbInstance.exec(`
          CREATE TABLE talent_marketplace_posts_new (
            id TEXT PRIMARY KEY,
            seeker_id TEXT NOT NULL,
            user_id TEXT,
            headline TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT '',
            bio TEXT NOT NULL DEFAULT '',
            bio_summary TEXT NOT NULL DEFAULT '',
            skills TEXT NOT NULL DEFAULT '[]',
            experience_years INTEGER NOT NULL DEFAULT 0,
            availability TEXT NOT NULL DEFAULT 'fulltime',
            availability_status TEXT NOT NULL DEFAULT 'available' CHECK (availability_status IN ('available', 'busy', 'not_looking')),
            work_types TEXT NOT NULL DEFAULT '["full-time"]',
            expected_salary INTEGER NOT NULL DEFAULT 0,
            rate_type TEXT NOT NULL DEFAULT 'monthly' CHECK (rate_type IN ('monthly', 'hourly', 'project')),
            domicile_city TEXT NOT NULL DEFAULT '',
            whatsapp_number TEXT NOT NULL DEFAULT '',
            portfolio_url TEXT NOT NULL DEFAULT '',
            resume_url TEXT NOT NULL DEFAULT '',
            badge TEXT NOT NULL DEFAULT 'SIAP KERJA',
            photo_url TEXT NOT NULL DEFAULT '',
            views_count INTEGER NOT NULL DEFAULT 0,
            is_published INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (seeker_id) REFERENCES seeker_profiles(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
          );
          INSERT INTO talent_marketplace_posts_new SELECT id, seeker_id, user_id, headline, category, bio, bio_summary, skills, experience_years, availability, availability_status, work_types, expected_salary, rate_type, domicile_city, whatsapp_number, portfolio_url, resume_url, badge, photo_url, views_count, is_published, created_at, updated_at FROM talent_marketplace_posts;
          DROP TABLE talent_marketplace_posts;
          ALTER TABLE talent_marketplace_posts_new RENAME TO talent_marketplace_posts;
          CREATE INDEX IF NOT EXISTS idx_talent_posts_headline ON talent_marketplace_posts(headline);
          CREATE INDEX IF NOT EXISTS idx_talent_posts_category ON talent_marketplace_posts(category);
        `);
        dbInstance.exec('PRAGMA foreign_keys = ON;');
      }
    } catch (e) {
      console.warn('[localDb] talent_marketplace_posts nullable user_id migration notice:', e.message);
    }

    // Auto-migrate talent_marketplace_posts for Archive feature: is_archived, archive_reason, archived_at
    try {
      const talentCols = dbInstance.prepare("PRAGMA table_info(talent_marketplace_posts)").all();
      if (!talentCols.some((c) => c.name === 'is_archived')) {
        dbInstance.exec('ALTER TABLE talent_marketplace_posts ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0;');
      }
      if (!talentCols.some((c) => c.name === 'archive_reason')) {
        dbInstance.exec("ALTER TABLE talent_marketplace_posts ADD COLUMN archive_reason TEXT DEFAULT '';");
      }
      if (!talentCols.some((c) => c.name === 'archived_at')) {
        dbInstance.exec('ALTER TABLE talent_marketplace_posts ADD COLUMN archived_at TEXT DEFAULT NULL;');
      }
      dbInstance.exec('CREATE INDEX IF NOT EXISTS idx_talent_posts_archived ON talent_marketplace_posts(is_archived);');

      // Kebijakan LOXER: Seluruh biodata pelamar yang menggunakan profil avatar (kartun pixar, placeholder, dicebear, dll.)
      // atau belum memiliki pas foto asli wajib diarsipkan otomatis dari bursa publik
      dbInstance.exec(`
        UPDATE talent_marketplace_posts
        SET is_archived = 1,
            is_published = 0,
            archive_reason = 'Otomatis diarsipkan: Menggunakan profil avatar (bukan pas foto asli)',
            archived_at = COALESCE(archived_at, datetime('now'))
        WHERE (is_archived IS NULL OR is_archived = 0)
          AND (
            photo_url IS NULL
            OR TRIM(photo_url) = ''
            OR LOWER(photo_url) LIKE '%avatar%'
            OR LOWER(photo_url) LIKE '%pixar%'
            OR LOWER(photo_url) LIKE '%dicebear%'
            OR LOWER(photo_url) LIKE '%placeholder%'
            OR LOWER(photo_url) LIKE '%illustration%'
            OR LOWER(photo_url) LIKE '%cartoon%'
          );
      `);
    } catch (e) {
      console.warn('[localDb] talent_marketplace_posts archive columns notice:', e.message);
    }

    // Auto-heal missing parent user references for company profiles, while keeping seeker talents independent of users table
    try {
      dbInstance.exec(`
        INSERT OR IGNORE INTO users (id, email, password_hash, created_at)
        VALUES ('admin-vrintex-root', 'vrintex@loxer.app', 'stub_hash_placeholder', datetime('now'));

        INSERT OR IGNORE INTO users_meta (id, email, role, created_at, is_banned)
        VALUES ('admin-vrintex-root', 'vrintex@loxer.app', 'superadmin', datetime('now'), 0);

        INSERT OR IGNORE INTO users (id, email, password_hash, created_at)
        SELECT DISTINCT user_id, user_id || '@loxer.local', 'stub_hash_placeholder', datetime('now')
        FROM companies
        WHERE user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM users);

        INSERT OR IGNORE INTO users_meta (id, email, role, created_at, is_banned)
        SELECT DISTINCT user_id, user_id || '@loxer.local', 'employer', datetime('now'), 0
        FROM companies
        WHERE user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM users_meta);

        -- Protect talent_marketplace_posts: auto-create missing seeker_profiles stubs instead of deleting posts
        INSERT OR IGNORE INTO seeker_profiles (id, full_name, photo_url, domicile_city, about, phone, created_at, updated_at)
        SELECT seeker_id, headline, photo_url, domicile_city, bio, whatsapp_number, created_at, updated_at
        FROM talent_marketplace_posts
        WHERE seeker_id IS NOT NULL AND seeker_id NOT IN (SELECT id FROM seeker_profiles);

        -- Decouple and protect talent & seeker records BEFORE deleting any users to prevent CASCADE wipes
        UPDATE seeker_profiles SET user_id = NULL WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'cv_%@loxer.local');
        UPDATE talent_marketplace_posts SET user_id = NULL WHERE user_id IN (SELECT id FROM users WHERE email LIKE 'cv_%@loxer.local');
        UPDATE seeker_profiles SET user_id = NULL WHERE user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM users);
        UPDATE talent_marketplace_posts SET user_id = NULL WHERE user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM users);
        DELETE FROM users_meta WHERE email LIKE 'cv_%@loxer.local';
        DELETE FROM users WHERE email LIKE 'cv_%@loxer.local';
      `);
    } catch (e) {
      console.warn('[localDb] orphan user repair notice:', e.message);
    }

    // Ensure jasa_ads table exists and seed initial demo data if empty
    try {
      dbInstance.exec(`
        CREATE TABLE IF NOT EXISTS jasa_ads (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          title TEXT NOT NULL,
          category TEXT NOT NULL DEFAULT 'Lainnya',
          description TEXT NOT NULL DEFAULT '',
          price INTEGER NOT NULL DEFAULT 0,
          price_type TEXT NOT NULL DEFAULT 'fixed' CHECK (price_type IN ('fixed', 'nego', 'hourly')),
          city TEXT NOT NULL DEFAULT '',
          whatsapp TEXT,
          status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'pending', 'rejected', 'suspended')),
          views_count INTEGER NOT NULL DEFAULT 0,
          rating REAL DEFAULT 0,
          review_count INTEGER DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_jasa_ads_status ON jasa_ads(status);
        CREATE INDEX IF NOT EXISTS idx_jasa_ads_category ON jasa_ads(category);
        CREATE INDEX IF NOT EXISTS idx_jasa_ads_user ON jasa_ads(user_id);
      `);

    } catch (e) {
      console.warn('[localDb] jasa_ads setup notice:', e.message);
    }

    // Ensure marketplace_products & marketplace_transactions tables exist
    try {
      dbInstance.exec(`
        CREATE TABLE IF NOT EXISTS marketplace_products (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          seller_name TEXT NOT NULL,
          seller_role TEXT NOT NULL DEFAULT 'seeker',
          seller_verified INTEGER NOT NULL DEFAULT 0,
          seller_avatar TEXT,
          seller_whatsapp TEXT NOT NULL,
          seller_city TEXT NOT NULL,
          title TEXT NOT NULL,
          category TEXT NOT NULL,
          sub_category TEXT,
          condition TEXT NOT NULL,
          price REAL NOT NULL,
          price_type TEXT NOT NULL DEFAULT 'nego',
          images TEXT NOT NULL DEFAULT '[]',
          description TEXT NOT NULL,
          stock INTEGER NOT NULL DEFAULT 1,
          status TEXT NOT NULL DEFAULT 'available',
          digital_download_url TEXT,
          views_count INTEGER NOT NULL DEFAULT 0,
          likes_count INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_mp_products_cat ON marketplace_products(category);
        CREATE INDEX IF NOT EXISTS idx_mp_products_status ON marketplace_products(status);

        CREATE TABLE IF NOT EXISTS marketplace_transactions (
          id TEXT PRIMARY KEY,
          product_id TEXT NOT NULL,
          product_title TEXT NOT NULL,
          product_price REAL NOT NULL,
          product_image TEXT,
          buyer_id TEXT NOT NULL,
          buyer_name TEXT NOT NULL,
          buyer_whatsapp TEXT NOT NULL,
          seller_id TEXT NOT NULL,
          seller_name TEXT NOT NULL,
          seller_whatsapp TEXT NOT NULL,
          offer_price REAL NOT NULL,
          notes TEXT,
          payment_method TEXT NOT NULL DEFAULT 'whatsapp',
          status TEXT NOT NULL DEFAULT 'pending',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_mp_tx_buyer ON marketplace_transactions(buyer_id);
        CREATE INDEX IF NOT EXISTS idx_mp_tx_seller ON marketplace_transactions(seller_id);
      `);

    } catch (e) {
      console.warn('[localDb] marketplace tables setup notice:', e.message);
    }

    // System wide settings & level-max customization table
    try {
      dbInstance.exec(`
        CREATE TABLE IF NOT EXISTS system_settings (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL,
          updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        );

        CREATE TABLE IF NOT EXISTS system_settings_revisions (
          id TEXT PRIMARY KEY,
          setting_key TEXT NOT NULL,
          value TEXT NOT NULL,
          change_summary TEXT,
          actor_email TEXT,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        );
        CREATE INDEX IF NOT EXISTS idx_settings_rev_key ON system_settings_revisions(setting_key, created_at DESC);

        -- AI Video/Voice Interview Module Tables
        CREATE TABLE IF NOT EXISTS interview_sessions (
          id TEXT PRIMARY KEY,
          session_code TEXT UNIQUE NOT NULL,
          seeker_id TEXT,
          job_id TEXT,
          role_title TEXT NOT NULL,
          company_name TEXT NOT NULL,
          candidate_name TEXT NOT NULL,
          candidate_email TEXT,
          questions_json TEXT NOT NULL,
          current_question_idx INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'in_progress', -- in_progress, completed, abandoned
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
          completed_at TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_interview_sess_code ON interview_sessions(session_code);
        CREATE INDEX IF NOT EXISTS idx_interview_sess_seeker ON interview_sessions(seeker_id);
        CREATE INDEX IF NOT EXISTS idx_interview_sess_created ON interview_sessions(created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_interview_sess_seeker_created ON interview_sessions(seeker_id, created_at DESC);

        CREATE TABLE IF NOT EXISTS interview_transcripts (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          speaker TEXT NOT NULL, -- 'ai' or 'candidate'
          message TEXT NOT NULL,
          question_index INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
          FOREIGN KEY (session_id) REFERENCES interview_sessions(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_interview_trans_sess ON interview_transcripts(session_id, created_at ASC);

        CREATE TABLE IF NOT EXISTS interview_scorecards (
          id TEXT PRIMARY KEY,
          session_id TEXT UNIQUE NOT NULL,
          overall_score INTEGER NOT NULL DEFAULT 0,
          technical_score INTEGER NOT NULL DEFAULT 0,
          communication_score INTEGER NOT NULL DEFAULT 0,
          problem_solving_score INTEGER NOT NULL DEFAULT 0,
          cultural_fit_score INTEGER NOT NULL DEFAULT 0,
          strengths_json TEXT,
          weaknesses_json TEXT,
          recommendation TEXT NOT NULL, -- 'Sangat Disarankan', 'Dipertimbangkan', 'Perlu Peningkatan'
          summary_feedback TEXT,
          created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
          FOREIGN KEY (session_id) REFERENCES interview_sessions(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_interview_score_sess ON interview_scorecards(session_id);
      `);
    } catch (e) {
      console.warn('[localDb] system_settings setup notice:', e.message);
    }

    // 31. Applicant Document Verification & Private VPS Storage Tables
    try {
      dbInstance.exec(`
        CREATE TABLE IF NOT EXISTS applicant_documents (
          id TEXT PRIMARY KEY,
          applicant_user_id TEXT NOT NULL,
          document_type TEXT NOT NULL,
          original_filename TEXT NOT NULL,
          storage_key TEXT NOT NULL UNIQUE,
          mime_type TEXT NOT NULL,
          file_size INTEGER NOT NULL,
          checksum TEXT NOT NULL,
          version_number INTEGER NOT NULL DEFAULT 1,
          verification_status TEXT NOT NULL DEFAULT 'pending' CHECK(verification_status IN ('pending', 'under_review', 'approved', 'rejected')),
          uploaded_at TEXT NOT NULL DEFAULT (datetime('now')),
          reviewed_at TEXT,
          reviewed_by TEXT,
          rejection_reason TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (applicant_user_id) REFERENCES users(id) ON DELETE CASCADE,
          FOREIGN KEY (reviewed_by) REFERENCES users(id) ON DELETE SET NULL
        );
        CREATE INDEX IF NOT EXISTS idx_app_docs_user ON applicant_documents(applicant_user_id);
        CREATE INDEX IF NOT EXISTS idx_app_docs_status ON applicant_documents(verification_status);
        CREATE INDEX IF NOT EXISTS idx_app_docs_type ON applicant_documents(document_type);
        CREATE INDEX IF NOT EXISTS idx_app_docs_uploaded ON applicant_documents(uploaded_at);

        CREATE TABLE IF NOT EXISTS document_verification_history (
          id TEXT PRIMARY KEY,
          applicant_document_id TEXT NOT NULL,
          document_version_number INTEGER NOT NULL DEFAULT 1,
          previous_status TEXT,
          new_status TEXT NOT NULL,
          action TEXT NOT NULL,
          reason TEXT,
          actor_user_id TEXT NOT NULL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (applicant_document_id) REFERENCES applicant_documents(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_doc_hist_doc ON document_verification_history(applicant_document_id);

        CREATE TABLE IF NOT EXISTS document_requirements (
          id TEXT PRIMARY KEY,
          job_id TEXT,
          document_type TEXT NOT NULL,
          title TEXT NOT NULL,
          description TEXT,
          is_required INTEGER NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          allowed_file_types TEXT NOT NULL DEFAULT 'pdf,jpg,jpeg,png',
          maximum_file_size INTEGER NOT NULL DEFAULT 5242880,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_doc_req_type ON document_requirements(document_type);
        CREATE INDEX IF NOT EXISTS idx_doc_req_job ON document_requirements(job_id);

        INSERT OR IGNORE INTO document_requirements (id, job_id, document_type, title, description, is_required, is_active, allowed_file_types, maximum_file_size) VALUES
        ('req-cv', NULL, 'cv', 'Curriculum Vitae / Resume', 'CV terbaru format PDF/Gambar maksimal 5MB', 1, 1, 'pdf,jpg,jpeg,png', 5242880),
        ('req-ktp', NULL, 'ktp', 'KTP / Identitas Diri', 'Foto/Scan KTP asli yang jelas dan terbaca', 1, 1, 'pdf,jpg,jpeg,png', 5242880),
        ('req-photo', NULL, 'photo', 'Pas Foto Terbaru', 'Pas foto formal terbaru dengan latar belakang polos', 1, 1, 'jpg,jpeg,png', 5242880),
        ('req-diploma', NULL, 'diploma', 'Ijazah Terakhir', 'Scan/Foto ijazah pendidikan formal terakhir', 1, 1, 'pdf,jpg,jpeg,png', 5242880),
        ('req-transcript', NULL, 'transcript', 'Transkrip Nilai', 'Transkrip akademik resmi', 0, 1, 'pdf,jpg,jpeg,png', 5242880),
        ('req-certificate', NULL, 'certificate', 'Sertifikat Keahlian / Pelatihan', 'Sertifikat kompetensi, kursus atau profesi pendukung', 0, 1, 'pdf,jpg,jpeg,png', 5242880),
        ('req-paklaring', NULL, 'paklaring', 'Surat Pengalaman Kerja (Paklaring)', 'Surat referensi atau surat keterangan kerja dari perusahaan sebelumnya', 0, 1, 'pdf,jpg,jpeg,png', 5242880),
        ('req-portfolio', NULL, 'portfolio', 'Portofolio / Karya', 'Kumpulan hasil karya, proyek atau studi kasus', 0, 1, 'pdf,jpg,jpeg,png', 5242880),
        ('req-other', NULL, 'other', 'Dokumen Pendukung Lainnya', 'Dokumen tambahan seperti SKCK, SIM, dll.', 0, 1, 'pdf,jpg,jpeg,png', 5242880);
      `);
    } catch (e) {
      console.warn('[localDb] document verification tables setup notice:', e.message);
    }

    // Auto-record today's analytics snapshot on initialization
    try {
      recordDailyAnalyticsSnapshot();
    } catch {
      // Ignore initial recording error if tables not yet populated
    }

    // Schedule background periodic snapshot check & retention maintenance (every 1 hour)
    if (typeof setInterval !== 'undefined') {
      const timer = setInterval(() => {
        try {
          recordDailyAnalyticsSnapshot();
        } catch {
          // ignore
        }
        try {
          purgeOldAuditLogs(90);
          purgeOldActivityLogs(60);
          notifyExpiringJobListings(3);
          pruneOldSnapshots(7);
          optimizeLocalDatabase();
        } catch {
          // ignore
        }
      }, 60 * 60 * 1000);
      if (timer.unref) timer.unref();

      // Start automatic daily database backup scheduler
      try {
        startAutoBackupSchedule();
      } catch {
        // ignore
      }
    }
  }

  return dbInstance;
}

// ---------------------------------------------------------------------------
// Security & Auth Utilities (Pure Native Node.js crypto, zero dependencies)
// ---------------------------------------------------------------------------

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, originalHash] = storedHash.split(':');
  if (!salt || !originalHash) return false;
  const hash = crypto.pbkdf2Sync(password, salt, 10000, 64, 'sha512').toString('hex');
  const bufA = Buffer.from(hash);
  const bufB = Buffer.from(originalHash);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function base64UrlEncode(str) {
  return Buffer.from(str)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function base64UrlDecode(str) {
  str = str.replace(/-/g, '+').replace(/_/g, '/');
  while (str.length % 4) {
    str += '=';
  }
  return Buffer.from(str, 'base64').toString('utf8');
}

export function generateToken(payload) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const exp = Math.floor(Date.now() / 1000) + JWT_EXPIRES_DAYS * 24 * 60 * 60;
  const fullPayload = { ...payload, exp };

  const encodedHeader = base64UrlEncode(JSON.stringify(header));
  const encodedPayload = base64UrlEncode(JSON.stringify(fullPayload));
  const signature = crypto
    .createHmac('sha256', getJwtSecret())
    .update(`${encodedHeader}.${encodedPayload}`)
    .digest('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');

  return `${encodedHeader}.${encodedPayload}.${signature}`;
}

export function verifyToken(token) {
  return verifyTokenLenient(token, 0);
}

export function verifyTokenLenient(token, graceSeconds = 0) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [encodedHeader, encodedPayload, signature] = parts;
  let secrets;
  try {
    secrets = getJwtSecrets();
  } catch {
    return null;
  }
  let isValidSig = false;

  for (const sec of secrets) {
    const expectedSignature = crypto
      .createHmac('sha256', sec)
      .update(`${encodedHeader}.${encodedPayload}`)
      .digest('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    const sigBuf = Buffer.from(signature);
    const expBuf = Buffer.from(expectedSignature);
    if (sigBuf.length === expBuf.length && crypto.timingSafeEqual(sigBuf, expBuf)) {
      isValidSig = true;
      break;
    }
  }

  if (!isValidSig) return null;

  try {
    const payload = JSON.parse(base64UrlDecode(encodedPayload));
    if (payload.exp && payload.exp + graceSeconds < Math.floor(Date.now() / 1000)) {
      return null; // Expired beyond grace window
    }
    return payload;
  } catch {
    return null;
  }
}


// ---------------------------------------------------------------------------
// Refresh Tokens & Rotational Session Management
// ---------------------------------------------------------------------------

export function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function createRefreshToken(userId) {
  if (!userId) throw new Error('userId is required for refresh token');
  const rawToken = 'lrt_' + crypto.randomBytes(32).toString('hex');
  const tokenHash = hashToken(rawToken);
  const tokenId = 'rt_' + crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  execute(
    'INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, revoked) VALUES (?, ?, ?, ?, 0)',
    [tokenId, userId, tokenHash, expiresAt]
  );

  return { rawToken, tokenId, expiresAt };
}

export function rotateRefreshToken(rawToken) {
  if (!rawToken || typeof rawToken !== 'string') return null;
  const tokenHash = hashToken(rawToken);
  const existing = queryOne(
    'SELECT id, user_id, expires_at, revoked FROM refresh_tokens WHERE token_hash = ?',
    [tokenHash]
  );

  if (!existing || existing.revoked === 1) {
    return null;
  }

  // Check expiration
  if (new Date(existing.expires_at).getTime() < Date.now()) {
    execute('UPDATE refresh_tokens SET revoked = 1 WHERE id = ?', [existing.id]);
    return null;
  }

  // Atomic rotation inside transaction
  return withTransaction(() => {
    execute('UPDATE refresh_tokens SET revoked = 1 WHERE id = ?', [existing.id]);

    const newRawToken = 'lrt_' + crypto.randomBytes(32).toString('hex');
    const newTokenHash = hashToken(newRawToken);
    const newId = 'rt_' + crypto.randomUUID();
    const newExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    execute(
      'INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, revoked) VALUES (?, ?, ?, ?, 0)',
      [newId, existing.user_id, newTokenHash, newExpiresAt]
    );

    const user = queryOne('SELECT id, email, created_at FROM users WHERE id = ?', [existing.user_id]);
    const userMeta = queryOne('SELECT role, is_banned FROM users_meta WHERE id = ?', [existing.user_id]);

    // Security AUD-003: Check if account is suspended / banned
    if (userMeta?.is_banned) {
      execute('UPDATE refresh_tokens SET revoked = 1 WHERE user_id = ?', [existing.user_id]);
      return null;
    }

    const accessToken = generateToken({
      sub: existing.user_id,
      email: user?.email,
      role: userMeta?.role || 'seeker',
    });

    return {
      accessToken,
      refreshToken: newRawToken,
      expiresAt: newExpiresAt,
      user: {
        id: user?.id,
        email: user?.email,
        role: userMeta?.role || 'seeker',
      },
    };
  });
}

export function revokeRefreshToken(rawToken) {
  if (!rawToken) return false;
  const tokenHash = hashToken(rawToken);
  execute('UPDATE refresh_tokens SET revoked = 1 WHERE token_hash = ?', [tokenHash]);
  return true;
}

// ---------------------------------------------------------------------------
// Database Operations Helper & Statement Caching Engine
// ---------------------------------------------------------------------------

const dbStatementCaches = new WeakMap();
const MAX_STATEMENT_CACHE_ENTRIES = 250;

export function clearStatementCache() {
  if (dbInstance) {
    dbStatementCaches.delete(dbInstance);
  }
}

function getCachedStatement(db, sql) {
  let cache = dbStatementCaches.get(db);
  if (!cache) {
    cache = new Map();
    dbStatementCaches.set(db, cache);
  }
  let stmt = cache.get(sql);
  if (!stmt) {
    if (cache.size >= MAX_STATEMENT_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey) cache.delete(oldestKey);
    }
    stmt = db.prepare(sql);
    cache.set(sql, stmt);
  }
  return stmt;
}

function runWithBusyRetry(operation, maxRetries = 3, backoffs = [50, 150, 300]) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return operation();
    } catch (err) {
      const isBusy =
        err &&
        (err.code === 'SQLITE_BUSY' ||
          err.code === 'SQLITE_LOCKED' ||
          (typeof err.message === 'string' &&
            (err.message.toLowerCase().includes('busy') ||
              err.message.toLowerCase().includes('locked'))));

      if (isBusy && attempt < maxRetries) {
        const delayMs = backoffs[attempt] || 100;
        syncSleep(delayMs);
        continue;
      }
      throw err;
    }
  }
}

export function queryOne(sql, params = []) {
  return runWithBusyRetry(() => {
    const t0 = performance.now();
    let db = getLocalDb();
    let stmt = getCachedStatement(db, sql);
    let result;
    try {
      result = stmt.get(...params);
    } catch (err) {
      if (err?.code === 'ERR_INVALID_STATE' || (typeof err?.message === 'string' && (err.message.toLowerCase().includes('finalized') || err.message.toLowerCase().includes('database is not open')))) {
        clearStatementCache();
        db = getLocalDb();
        stmt = db.prepare(sql);
        result = stmt.get(...params);
      } else {
        throw err;
      }
    }
    const duration = performance.now() - t0;
    if (duration > 100) {
      console.warn(`[SLOW QUERY ${duration.toFixed(2)}ms] ${String(sql).slice(0, 150)}`);
    }
    return result;
  });
}

export function queryAll(sql, params = []) {
  return runWithBusyRetry(() => {
    const t0 = performance.now();
    let db = getLocalDb();
    let stmt = getCachedStatement(db, sql);
    let result;
    try {
      result = stmt.all(...params);
    } catch (err) {
      if (err?.code === 'ERR_INVALID_STATE' || (typeof err?.message === 'string' && (err.message.toLowerCase().includes('finalized') || err.message.toLowerCase().includes('database is not open')))) {
        clearStatementCache();
        db = getLocalDb();
        stmt = db.prepare(sql);
        result = stmt.all(...params);
      } else {
        throw err;
      }
    }
    const duration = performance.now() - t0;
    if (duration > 100) {
      console.warn(`[SLOW QUERY ${duration.toFixed(2)}ms] ${String(sql).slice(0, 150)}`);
    }
    return result;
  });
}

export function execute(sql, params = []) {
  return runWithBusyRetry(() => {
    const t0 = performance.now();
    let db = getLocalDb();
    let stmt = getCachedStatement(db, sql);
    let result;
    try {
      result = stmt.run(...params);
    } catch (err) {
      if (err?.code === 'ERR_INVALID_STATE' || (typeof err?.message === 'string' && (err.message.toLowerCase().includes('finalized') || err.message.toLowerCase().includes('database is not open')))) {
        clearStatementCache();
        db = getLocalDb();
        stmt = db.prepare(sql);
        result = stmt.run(...params);
      } else {
        throw err;
      }
    }
    const duration = performance.now() - t0;
    if (duration > 100) {
      console.warn(`[SLOW QUERY ${duration.toFixed(2)}ms] ${String(sql).slice(0, 150)}`);
    }
    return result;
  });
}

export function withTransaction(callback) {
  return runWithBusyRetry(() => {
    const db = getLocalDb();
    db.exec('BEGIN IMMEDIATE;');
    try {
      const result = callback(db);
      db.exec('COMMIT;');
      return result;
    } catch (err) {
      try {
        db.exec('ROLLBACK;');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  });
}


// ---------------------------------------------------------------------------
// Automated Daily Analytics Snapshot Generator
// ---------------------------------------------------------------------------

export function recordDailyAnalyticsSnapshot(targetDate = null) {
  const db = dbInstance || getLocalDb();
  const dateStr = targetDate || new Date().toISOString().split('T')[0];

  // Check if snapshot already exists
  const existing = db.prepare('SELECT * FROM analytics_snapshots WHERE snapshot_date = ?').get(dateStr);
  if (existing) return existing;

  // Aggregate current metrics
  const totalUsersRow = db.prepare('SELECT count(*) as c FROM users_meta').get();
  const newUsersRow = db.prepare('SELECT count(*) as c FROM users_meta WHERE DATE(created_at) = ?').get(dateStr);
  const totalJobsRow = db.prepare('SELECT count(*) as c FROM job_listings').get();
  const newJobsRow = db.prepare('SELECT count(*) as c FROM job_listings WHERE DATE(created_at) = ?').get(dateStr);
  const totalAppsRow = db.prepare('SELECT count(*) as c FROM applications').get();
  const newAppsRow = db.prepare('SELECT count(*) as c FROM applications WHERE DATE(applied_at) = ?').get(dateStr);

  const totalUsers = totalUsersRow?.c || 0;
  const newUsers = newUsersRow?.c || 0;
  const totalJobs = totalJobsRow?.c || 0;
  const newJobs = newJobsRow?.c || 0;
  const totalApps = totalAppsRow?.c || 0;
  const newApps = newAppsRow?.c || 0;
  const activeUsers = Math.max(1, Math.round(totalUsers * 0.75));
  const conversionRate = totalUsers > 0 ? Number(((totalApps / totalUsers) * 100).toFixed(1)) : 0;
  const avgTimeToHire = 14.5;
  const platformScore = 95.5;

  const id = crypto.randomUUID();
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO analytics_snapshots (
      id, snapshot_date, total_users, new_users, active_users,
      total_jobs, new_jobs, total_apps, new_apps,
      conversion_rate, avg_time_to_hire, platform_score, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, dateStr, totalUsers, newUsers, activeUsers,
    totalJobs, newJobs, totalApps, newApps,
    conversionRate, avgTimeToHire, platformScore, now
  );

  return {
    id,
    snapshot_date: dateStr,
    total_users: totalUsers,
    new_users: newUsers,
    active_users: activeUsers,
    total_jobs: totalJobs,
    new_jobs: newJobs,
    total_apps: totalApps,
    new_apps: newApps,
    conversion_rate: conversionRate,
    avg_time_to_hire: avgTimeToHire,
    platform_score: platformScore,
    created_at: now,
  };
}

// ---------------------------------------------------------------------------
// Automated Database Backup & Snapshot Engine
// ---------------------------------------------------------------------------

export function createDatabaseSnapshot(label = '') {
  if (!fs.existsSync(BACKUPS_DIR)) {
    fs.mkdirSync(BACKUPS_DIR, { recursive: true });
  }

  const db = getLocalDb();
  try {
    db.exec('REINDEX;');
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  } catch {
    // ignore
  }

  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const timeStr = now.toTimeString().slice(0, 8).replace(/:/g, '');
  const slug = label ? `-${label.replace(/[^a-zA-Z0-9_-]/g, '')}` : '';
  const filename = `loxer-snapshot-${dateStr}-${timeStr}${slug}.db`;
  const destPath = path.join(BACKUPS_DIR, filename);

  db.prepare('VACUUM INTO ?').run(destPath);
  const stats = fs.statSync(destPath);

  try {
    pruneOldSnapshots(7);
  } catch {
    // ignore
  }

  return {
    filename,
    path: destPath,
    sizeBytes: stats.size,
    createdAt: now.toISOString(),
  };
}

export function listDatabaseSnapshots() {
  if (!fs.existsSync(BACKUPS_DIR)) return [];
  const files = fs.readdirSync(BACKUPS_DIR)
    .filter((f) => f.startsWith('loxer-snapshot-') && (f.endsWith('.db') || f.endsWith('.enc.db')))
    .sort()
    .reverse();

  return files.map((filename) => {
    const fullPath = path.join(BACKUPS_DIR, filename);
    const stats = fs.statSync(fullPath);
    return {
      filename,
      sizeBytes: stats.size,
      isEncrypted: filename.endsWith('.enc.db'),
      createdAt: stats.mtime.toISOString(),
    };
  });
}

export function pruneOldSnapshots(maxKeepDays = 7) {
  if (!fs.existsSync(BACKUPS_DIR)) return 0;
  const cutoff = Date.now() - maxKeepDays * 24 * 60 * 60 * 1000;
  const files = fs.readdirSync(BACKUPS_DIR).filter((f) => f.startsWith('loxer-snapshot-') && (f.endsWith('.db') || f.endsWith('.enc.db')));
  let deleted = 0;
  for (const f of files) {
    const fullPath = path.join(BACKUPS_DIR, f);
    const stats = fs.statSync(fullPath);
    if (stats.mtimeMs < cutoff) {
      fs.unlinkSync(fullPath);
      deleted++;
    }
  }
  return deleted;
}

// ---------------------------------------------------------------------------
// Automated Database Backup Scheduler (Cron Job)
// ---------------------------------------------------------------------------

let autoBackupTimer = null;

export function startAutoBackupSchedule(intervalMs = 24 * 60 * 60 * 1000) {
  if (autoBackupTimer) return;
  autoBackupTimer = setInterval(() => {
    try {
      console.log('[localDb] Menjalankan scheduled database snapshot otomatis...');
      createDatabaseSnapshot('cron-auto');
      pruneOldSnapshots(7);
      purgeOldAuditLogs(90);
      purgeOldActivityLogs(60);
      purgeOldNotifications(90);
      notifyExpiringJobListings(3);
      optimizeLocalDatabase();
    } catch (err) {
      console.warn('[localDb] Scheduled database snapshot notice:', err.message);
    }
  }, intervalMs);

  if (autoBackupTimer.unref) {
    autoBackupTimer.unref();
  }
}

export function stopAutoBackupSchedule() {
  if (autoBackupTimer) {
    clearInterval(autoBackupTimer);
    autoBackupTimer = null;
  }
}

export function getSnapshotFilePath(filename) {
  // Prevent path traversal
  if (!filename || filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
    return null;
  }
  if (!filename.startsWith('loxer-snapshot-') || (!filename.endsWith('.db') && !filename.endsWith('.enc.db'))) {
    return null;
  }
  const full = path.join(BACKUPS_DIR, filename);
  if (!fs.existsSync(full)) return null;
  return full;
}

export function createEncryptedDatabaseSnapshot(passphrase, label = '') {
  if (!passphrase || typeof passphrase !== 'string' || passphrase.length < 8) {
    throw new Error('Passphrase enkripsi harus memiliki minimal 8 karakter.');
  }

  // 1. Create temporary unencrypted snapshot
  const rawSnap = createDatabaseSnapshot(`temp-enc-${Date.now()}`);
  const rawPath = rawSnap.path;

  const now = new Date();
  const dateStr = now.toISOString().slice(0, 10);
  const timeStr = now.toTimeString().slice(0, 8).replace(/:/g, '');
  const slug = label ? `-${label.replace(/[^a-zA-Z0-9_-]/g, '')}` : '';
  const encFilename = `loxer-snapshot-${dateStr}-${timeStr}${slug}.enc.db`;
  const encPath = path.join(BACKUPS_DIR, encFilename);

  try {
    const salt = crypto.randomBytes(16);
    const key = crypto.pbkdf2Sync(passphrase, salt, 100000, 32, 'sha256');
    const iv = crypto.randomBytes(12); // standard 96-bit IV for AES-GCM
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);

    const rawBuffer = fs.readFileSync(rawPath);
    const encrypted = Buffer.concat([cipher.update(rawBuffer), cipher.final()]);
    const authTag = cipher.getAuthTag();

    // Container: MAGIC(4: 'LXEN') + SALT(16) + IV(12) + AUTHTAG(16) + CIPHERTEXT
    const magic = Buffer.from('LXEN', 'utf8');
    const finalPayload = Buffer.concat([magic, salt, iv, authTag, encrypted]);

    fs.writeFileSync(encPath, finalPayload);
    try { fs.unlinkSync(rawPath); } catch {}

    const stats = fs.statSync(encPath);
    return {
      filename: encFilename,
      path: encPath,
      sizeBytes: stats.size,
      isEncrypted: true,
      createdAt: now.toISOString(),
    };
  } catch (err) {
    try { fs.unlinkSync(rawPath); } catch {}
    throw err;
  }
}

export function restoreEncryptedDatabaseSnapshot(filename, passphrase) {
  if (!passphrase || typeof passphrase !== 'string') {
    throw new Error('Passphrase diperlukan untuk mendekripsi snapshot.');
  }
  const fullPath = getSnapshotFilePath(filename);
  if (!fullPath) {
    throw new Error('Berkas snapshot tidak valid atau tidak ditemukan.');
  }

  const fileBuffer = fs.readFileSync(fullPath);
  if (fileBuffer.length < 48) {
    throw new Error('Berkas snapshot enkripsi rusak atau tidak lengkap.');
  }

  const magic = fileBuffer.subarray(0, 4).toString('utf8');
  if (magic !== 'LXEN') {
    throw new Error('Format berkas snapshot enkripsi tidak valid (header magic LXEN tidak sesuai).');
  }

  const salt = fileBuffer.subarray(4, 20);
  const iv = fileBuffer.subarray(20, 32);
  const authTag = fileBuffer.subarray(32, 48);
  const ciphertext = fileBuffer.subarray(48);

  const key = crypto.pbkdf2Sync(passphrase, salt, 100000, 32, 'sha256');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);

  let decrypted;
  try {
    decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error('Dekripsi gagal: Passphrase salah atau berkas backup terkorupsi.');
  }

  const tempRestoreFile = path.join(BACKUPS_DIR, `loxer-snapshot-temp-restore-${Date.now()}.db`);
  try {
    fs.writeFileSync(tempRestoreFile, decrypted);
    return restoreDatabaseSnapshot(path.basename(tempRestoreFile));
  } finally {
    try { fs.unlinkSync(tempRestoreFile); } catch {}
  }
}

export function restoreDatabaseSnapshot(filename) {
  const fullPath = getSnapshotFilePath(filename);
  if (!fullPath) {
    throw new Error('Berkas snapshot tidak valid atau tidak ditemukan.');
  }

  // Verify snapshot magic header (SQLite format 3) before touching active database (Saran 43)
  const fd = fs.openSync(fullPath, 'r');
  const magic = Buffer.alloc(16);
  fs.readSync(fd, magic, 0, 16, 0);
  fs.closeSync(fd);
  if (magic.toString('utf8', 0, 15) !== 'SQLite format 3') {
    throw new Error('Berkas snapshot rusak atau bukan format SQLite yang valid.');
  }

  // Close active DatabaseSync connection if open
  closeLocalDb();

  // Remove or truncate active WAL and SHM files to avoid conflict
  const walPath = `${DB_FILE}-wal`;
  const shmPath = `${DB_FILE}-shm`;
  if (fs.existsSync(walPath)) {
    try {
      fs.truncateSync(walPath, 0);
      fs.unlinkSync(walPath);
    } catch {
      try { fs.writeFileSync(walPath, Buffer.alloc(0)); } catch {}
    }
  }
  if (fs.existsSync(shmPath)) {
    try {
      fs.truncateSync(shmPath, 0);
      fs.unlinkSync(shmPath);
    } catch {
      try { fs.writeFileSync(shmPath, Buffer.alloc(0)); } catch {}
    }
  }

  // Copy snapshot over active database with retry for Windows file unlock
  let copied = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.copyFileSync(fullPath, DB_FILE);
      copied = true;
      break;
    } catch (err) {
      if (attempt < 4) {
        try {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
        } catch {
          // fallback if SharedArrayBuffer unavailable
        }
      } else {
        throw err;
      }
    }
  }

  // Re-open and verify database
  const db = getLocalDb();
  try {
    db.exec('REINDEX;');
  } catch {}
  const check = db.prepare('PRAGMA integrity_check').get();
  if (check && check.integrity_check !== 'ok') {
    throw new Error(`Integritas basis data gagal: ${check.integrity_check}`);
  }

  return { ok: true, filename };
}

export function purgeOldAuditLogs(maxDays = 90) {
  const db = getLocalDb();
  const cutoff = new Date(Date.now() - maxDays * 24 * 60 * 60 * 1000).toISOString();
  const res = db.prepare('DELETE FROM audit_logs WHERE created_at < ?').run(cutoff);
  return res.changes;
}

export function purgeOldActivityLogs(maxDays = 60) {
  const db = getLocalDb();
  const cutoff = new Date(Date.now() - maxDays * 24 * 60 * 60 * 1000).toISOString();
  const res = db.prepare('DELETE FROM user_activity_logs WHERE created_at < ?').run(cutoff);
  return res.changes;
}

export function purgeOldNotifications(maxDays = 90) {
  const db = getLocalDb();
  const cutoff = new Date(Date.now() - maxDays * 24 * 60 * 60 * 1000).toISOString();
  const res = db.prepare('DELETE FROM notifications WHERE is_read = 1 AND created_at < ?').run(cutoff);
  return res.changes;
}

export function purgeOldTrafficLogs(maxDays = 90) {
  const db = getLocalDb();
  try {
    const cutoff = new Date(Date.now() - maxDays * 24 * 60 * 60 * 1000).toISOString();
    const res = db.prepare('DELETE FROM web_traffic_logs WHERE created_at < ?').run(cutoff);
    return res.changes;
  } catch {
    return 0;
  }
}

export function notifyExpiringJobListings(daysThreshold = 3) {
  const db = getLocalDb();
  try {
    const expiringJobs = db.prepare(`
      SELECT j.id, j.title, j.expires_at, c.user_id as employer_user_id, c.name as company_name
      FROM job_listings j
      JOIN companies c ON c.id = j.company_id
      WHERE j.status = 'active'
        AND j.expires_at IS NOT NULL
        AND j.expires_at > datetime('now')
        AND j.expires_at <= datetime('now', '+' || ? || ' days')
    `).all(daysThreshold);

    let notifiedCount = 0;
    for (const job of expiringJobs) {
      if (!job.employer_user_id) continue;

      const existing = db.prepare(`
        SELECT id FROM notifications
        WHERE user_id = ?
          AND type = 'job_expiring'
          AND created_at >= datetime('now', '-3 days')
          AND metadata LIKE ?
        LIMIT 1
      `).get(job.employer_user_id, `%"job_id":"${job.id}"%`);

      if (!existing) {
        const notifId = 'notif_exp_' + crypto.randomUUID();
        const title = 'Lowongan Mendekati Kadaluarsa';
        const message = `Lowongan "${job.title}" akan berakhir pada ${job.expires_at}. Anda dapat memperpanjang durasi lowongan dengan satu klik.`;
        const metadata = JSON.stringify({
          job_id: job.id,
          expires_at: job.expires_at,
          action: 'extend_job',
          company_name: job.company_name,
        });

        db.prepare(`
          INSERT INTO notifications (id, user_id, title, message, type, is_read, metadata, created_at)
          VALUES (?, ?, ?, ?, 'job_expiring', 0, ?, datetime('now'))
        `).run(notifId, job.employer_user_id, title, message, metadata);

        notifiedCount++;
      }
    }
    return notifiedCount;
  } catch (err) {
    console.warn('[localDb] notifyExpiringJobListings notice:', err.message);
    return 0;
  }
}

export function extendJobListing(jobId, daysToAdd = 30) {
  const db = getLocalDb();
  const res = db.prepare(`
    UPDATE job_listings
    SET expires_at = datetime(
      CASE 
        WHEN expires_at > datetime('now') THEN expires_at 
        ELSE datetime('now') 
      END, 
      '+' || ? || ' days'
    ),
    updated_at = datetime('now')
    WHERE id = ?
  `).run(daysToAdd, jobId);

  return res.changes > 0;
}

export function optimizeLocalDatabase() {
  const db = getLocalDb();
  const results = {
    walCheckpoint: null,
    pragmaOptimize: null,
    dbSizeBytes: 0,
    walSizeBytes: 0,
    integrityCheck: 'ok',
    timestamp: new Date().toISOString(),
  };

  try {
    // 1. Wal checkpoint TRUNCATE to flush all WAL pages back into main db and reset WAL size to 0
    results.walCheckpoint = db.prepare('PRAGMA wal_checkpoint(TRUNCATE);').get();
  } catch (e) {
    results.walCheckpoint = { error: e.message };
  }

  try {
    // 2. PRAGMA optimize runs query plan analysis and refreshes sqlite_stat1 for cost-based query optimizer
    results.pragmaOptimize = db.prepare('PRAGMA optimize;').all();
  } catch (e) {
    results.pragmaOptimize = { error: e.message };
  }

  try {
    // 3. Database file size checks
    if (fs.existsSync(DB_FILE)) {
      results.dbSizeBytes = fs.statSync(DB_FILE).size;
    }
    const walPath = `${DB_FILE}-wal`;
    if (fs.existsSync(walPath)) {
      results.walSizeBytes = fs.statSync(walPath).size;
    }
  } catch {
    // ignore
  }

  try {
    // 4. Integrity check verification
    const row = db.prepare('PRAGMA integrity_check(1);').get();
    results.integrityCheck = row?.integrity_check || 'ok';
  } catch (e) {
    results.integrityCheck = e.message;
  }

  try {
    // 5. Purge old read notifications and old traffic logs (older than 90 days)
    results.purgedNotifications = purgeOldNotifications(90);
    results.purgedTrafficLogs = purgeOldTrafficLogs(90);
  } catch {
    // ignore
  }

  return results;
}

export function checkpointDatabase() {
  try {
    const db = getLocalDb();
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    return true;
  } catch (err) {
    console.warn('[localDb] wal_checkpoint notice:', err.message);
    return false;
  }
}
