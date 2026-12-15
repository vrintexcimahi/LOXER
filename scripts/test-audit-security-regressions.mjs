import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const CWD = process.cwd();

async function createMiddlewareServer(middleware) {
  const server = http.createServer((req, res) => {
    middleware(req, res, () => {
      res.statusCode = 404;
      res.end('Not found');
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${addr.port}`,
  };
}

async function runTests() {
  console.log('=== Audit Security & Integrity Regression Suite ===');

  const { createLocalDbMiddleware } = await import('../server/localApiHandler.js');
  const { getLocalDb, closeLocalDb } = await import('../server/localDb.js');
  getLocalDb();

  // BUG-002: Production bypass guard & ALLOW_LOCAL_ADMIN_BYPASS=false guard
  {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevBypass = process.env.ALLOW_LOCAL_ADMIN_BYPASS;
    const prevLocalDb = process.env.VITE_USE_LOCAL_DB;

    try {
      process.env.NODE_ENV = 'production';
      delete process.env.ALLOW_LOCAL_ADMIN_BYPASS;
      process.env.VITE_USE_LOCAL_DB = 'true';

      const mw = createLocalDbMiddleware({ VITE_USE_LOCAL_DB: 'true' });
      const { server, baseUrl } = await createMiddlewareServer(mw);
      try {
        const res = await fetch(`${baseUrl}/api/admin/audit-logs/stats`, {
          headers: { Authorization: 'Bearer local-admin-attacker-token' },
        });
        assert.strictEqual(
          res.status,
          401,
          `BUG-002a: local-admin-* bypass token must be rejected in production (got ${res.status})`
        );

        process.env.NODE_ENV = 'development';
        process.env.ALLOW_LOCAL_ADMIN_BYPASS = 'false';
        const mwDisabled = createLocalDbMiddleware({
          VITE_USE_LOCAL_DB: 'true',
          ALLOW_LOCAL_ADMIN_BYPASS: 'false',
        });
        const srv2 = await createMiddlewareServer(mwDisabled);
        try {
          const res2 = await fetch(`${srv2.baseUrl}/api/admin/audit-logs/stats`, {
            headers: { Authorization: 'Bearer local-admin-vrintex-test' },
          });
          assert.strictEqual(
            res2.status,
            401,
            `BUG-002b: local-admin-* token must be rejected when ALLOW_LOCAL_ADMIN_BYPASS=false (got ${res2.status})`
          );
        } finally {
          await new Promise((r) => srv2.server.close(r));
        }

        const smartCvExtractHandler = (await import('../api-legacy/admin/smart-cv-extract.js')).default;
        let capStatus = 0;
        let capBody = null;
        await smartCvExtractHandler(
          {
            method: 'POST',
            headers: {},
            body: { cvText: 'Nama: Test' },
          },
          {
            status(code) {
              capStatus = code;
              return this;
            },
            json(payload) {
              capBody = payload;
            },
          }
        );
        assert.ok(
          capStatus === 401 || capStatus === 500,
          `BUG-002c: smart-cv-extract must fail closed without auth (got ${capStatus} ${JSON.stringify(capBody)})`
        );

        const smartJobExtractHandler = (await import('../api-legacy/admin/smart-job-extract.js')).default;
        let capJobStatus = 0;
        await smartJobExtractHandler(
          { method: 'POST', headers: {}, body: { postText: 'Loker' } },
          {
            status(code) {
              capJobStatus = code;
              return this;
            },
            json() {},
          }
        );
        assert.ok(
          capJobStatus === 401 || capJobStatus === 500,
          `BUG-002d: smart-job-extract must fail closed without auth (got ${capJobStatus})`
        );

        const viteMwSrc = fs.readFileSync(path.join(CWD, 'server', 'viteMiddlewares.ts'), 'utf8');
        assert.ok(
          viteMwSrc.includes('verifySupabaseAdmin'),
          'BUG-002e: viteMiddlewares smart-extract routes enforce verifySupabaseAdmin in non-local mode'
        );
      } finally {
        await new Promise((r) => server.close(r));
      }
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevBypass === undefined) delete process.env.ALLOW_LOCAL_ADMIN_BYPASS;
      else process.env.ALLOW_LOCAL_ADMIN_BYPASS = prevBypass;
      if (prevLocalDb === undefined) delete process.env.VITE_USE_LOCAL_DB;
      else process.env.VITE_USE_LOCAL_DB = prevLocalDb;
    }
    console.log('OK: BUG-002 regression checks passed');
  }

  // BUG-003: handleDbQuery IDOR bypass & unguarded table mutations
  {
    const { createLocalDbMiddleware } = await import('../server/localApiHandler.js');
    const db = getLocalDb();
    const mw = createLocalDbMiddleware({ VITE_USE_LOCAL_DB: 'true' });
    const { server, baseUrl } = await createMiddlewareServer(mw);
    try {
      const targetComp = db.prepare('SELECT id, name FROM companies LIMIT 1').get();
      if (targetComp) {
        const res = await fetch(`${baseUrl}/api/local/db/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            table: 'companies',
            action: 'update',
            data: { name: 'Pwned Company' },
            filters: [{ column: 'id', op: 'eq', value: targetComp.id }],
          }),
        });
        assert.strictEqual(
          res.status,
          401,
          `BUG-003a: Unauthenticated update on companies must return 401 (got ${res.status})`
        );
      }

      const targetSeeker = db.prepare('SELECT id, full_name FROM seeker_profiles LIMIT 1').get();
      if (targetSeeker) {
        const res = await fetch(`${baseUrl}/api/local/db/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            table: 'seeker_profiles',
            action: 'update',
            data: { full_name: 'Pwned Seeker' },
            filters: [{ column: 'id', op: 'eq', value: targetSeeker.id }],
          }),
        });
        assert.strictEqual(
          res.status,
          401,
          `BUG-003b: Unauthenticated update on seeker_profiles must return 401 (got ${res.status})`
        );
      }

      // Sign up an employer user (no seeker_profile) and try inserting into another seeker's seeker_education
      const empEmail = `emp_idor_${Date.now()}@example.com`;
      const signupRes = await fetch(`${baseUrl}/api/local/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: empEmail, password: 'Password123!', role: 'employer' }),
      });
      const signupData = await signupRes.json();
      const empToken = signupData.data?.session?.access_token;
      assert.ok(empToken, 'BUG-003 setup: employer token created');

      if (targetSeeker) {
        const eduRes = await fetch(`${baseUrl}/api/local/db/query`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${empToken}`,
          },
          body: JSON.stringify({
            table: 'seeker_education',
            action: 'insert',
            data: {
              id: `edu_idor_${Date.now()}`,
              seeker_id: targetSeeker.id,
              school_name: 'Hacked University',
            },
          }),
        });
        assert.strictEqual(
          eduRes.status,
          403,
          `BUG-003c: Non-seeker modifying foreign seeker_education must return 403 (got ${eduRes.status})`
        );
      }

      // Admin-only tables must reject non-admin mutations
      for (const adminTable of ['pages', 'moderation_queue', 'broadcast_campaigns', 'analytics_snapshots', 'fb_scraped_posts']) {
        const modRes = await fetch(`${baseUrl}/api/local/db/query`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${empToken}`,
          },
          body: JSON.stringify({
            table: adminTable,
            action: 'insert',
            data: { id: `hack_${Date.now()}` },
          }),
        });
        assert.strictEqual(
          modRes.status,
          403,
          `BUG-003d: Non-admin mutation on ${adminTable} must return 403 (got ${modRes.status})`
        );
      }

      // Guard 6 delete, Guard 16 company_members/user_preferences/web_traffic_logs
      const targetApp = db.prepare('SELECT id FROM applications LIMIT 1').get();
      if (targetApp) {
        const delAppRes = await fetch(`${baseUrl}/api/local/db/query`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${empToken}`,
          },
          body: JSON.stringify({
            table: 'applications',
            action: 'delete',
            filters: [{ column: 'id', op: 'eq', value: targetApp.id }],
          }),
        });
        assert.strictEqual(
          delAppRes.status,
          403,
          `BUG-003e: Non-owner delete on applications must return 403 (got ${delAppRes.status})`
        );
      }

      const prefRes = await fetch(`${baseUrl}/api/local/db/query`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${empToken}`,
        },
        body: JSON.stringify({
          table: 'user_preferences',
          action: 'insert',
          data: { id: `pref_idor_${Date.now()}`, user_id: 'other-victim-id', theme: 'dark' },
        }),
      });
      assert.strictEqual(
        prefRes.status,
        403,
        `BUG-003f: Inserting foreign user_preferences must return 403 (got ${prefRes.status})`
      );
    } finally {
      await new Promise((r) => server.close(r));
    }
    console.log('OK: BUG-003 regression checks passed');
  }

  // BUG-004, BUG-006, BUG-007, BUG-008: Google OAuth forgery, System Settings auth & cache, execSync RCE, Void-Stale ReferenceError
  {
    const { createLocalDbMiddleware } = await import('../server/localApiHandler.js');
    const db = getLocalDb();
    const mw = createLocalDbMiddleware({ VITE_USE_LOCAL_DB: 'true' });
    const { server, baseUrl } = await createMiddlewareServer(mw);
    try {
      // BUG-004a: /api/local/auth/google without token must fail closed (400/401)
      const gNoTok = await fetch(`${baseUrl}/api/local/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@loxer.app', role: 'employer' }),
      });
      assert.ok(
        gNoTok.status === 400 || gNoTok.status === 401,
        `BUG-004a: Google auth without verified token must fail closed (got ${gNoTok.status})`
      );

      // BUG-004b: Forged Google id_token must fail closed
      const gFakeTok = await fetch(`${baseUrl}/api/local/auth/google`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'victim@example.com', id_token: 'invalid.fake.jwt' }),
      });
      assert.strictEqual(
        gFakeTok.status,
        401,
        `BUG-004b: Google auth with invalid id_token must return 401 (got ${gFakeTok.status})`
      );
    } finally {
      await new Promise((r) => server.close(r));
    }
    console.log('OK: BUG-004 regression checks passed');
  }

  // BUG-006: /api/system/settings admin auth & cache invalidation
  {
    const { createLocalDbMiddleware } = await import('../server/localApiHandler.js');
    const db = getLocalDb();
    const mw = createLocalDbMiddleware({ VITE_USE_LOCAL_DB: 'true' });
    const { server, baseUrl } = await createMiddlewareServer(mw);
    try {
      const unauthSetRes = await fetch(`${baseUrl}/api/system/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ maintenanceMode: true }),
      });
      assert.strictEqual(
        unauthSetRes.status,
        401,
        `BUG-006a: Unauthenticated POST /api/system/settings must return 401 (got ${unauthSetRes.status})`
      );

      const userEmail = `settings_nonadmin_${Date.now()}@example.com`;
      const sRes = await fetch(`${baseUrl}/api/local/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: userEmail, password: 'Password123!', role: 'seeker' }),
      });
      const sData = await sRes.json();
      const nonAdminTok = sData.data?.session?.access_token;
      const nonAdminSetRes = await fetch(`${baseUrl}/api/system/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${nonAdminTok}` },
        body: JSON.stringify({ maintenanceMode: true }),
      });
      assert.strictEqual(
        nonAdminSetRes.status,
        403,
        `BUG-006b: Non-admin POST /api/system/settings must return 403 (got ${nonAdminSetRes.status})`
      );

      const adminToken = 'local-admin-vrintex-regression';
      const origSettingsRow = db.prepare("SELECT value FROM system_settings WHERE key = 'global_config'").get();
      const markerKey = `auditMarker_${Date.now()}`;
      const baseSettings = origSettingsRow?.value ? JSON.parse(origSettingsRow.value) : {};
      const adminSaveRes = await fetch(`${baseUrl}/api/system/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ ...baseSettings, [markerKey]: 'fresh_val' }),
      });
      assert.strictEqual(adminSaveRes.status, 200, 'BUG-006c setup: admin save settings returned 200');
      const getAfterSave = await fetch(`${baseUrl}/api/system/settings`);
      const afterPayload = await getAfterSave.json();
      assert.strictEqual(
        afterPayload.settings?.[markerKey],
        'fresh_val',
        'BUG-006c: Admin POST /api/system/settings persists and is readable via GET /api/system/settings'
      );
      const settingsAudit = db
        .prepare("SELECT id, admin_id, admin_email FROM audit_logs WHERE action = 'update_system_settings' ORDER BY created_at DESC LIMIT 1")
        .get();
      assert.ok(
        settingsAudit && settingsAudit.admin_id && settingsAudit.admin_id !== 'admin',
        `BUG-006c: audit_logs records real callerId (got ${settingsAudit?.admin_id})`
      );
      if (origSettingsRow?.value) {
        db.prepare("UPDATE system_settings SET value = ? WHERE key = 'global_config'").run(origSettingsRow.value);
      }
      if (settingsAudit) {
        db.prepare('DELETE FROM audit_logs WHERE id = ?').run(settingsAudit.id);
      }
    } finally {
      await new Promise((r) => server.close(r));
    }
    console.log('OK: BUG-006 regression checks passed');
  }

  // BUG-008: handleVoidStaleApplications non-dry-run must write audit_logs entry (no ReferenceError on callerId)
  {
    const { createLocalDbMiddleware } = await import('../server/localApiHandler.js');
    const db = getLocalDb();
    const mw = createLocalDbMiddleware({ VITE_USE_LOCAL_DB: 'true' });
    const { server, baseUrl } = await createMiddlewareServer(mw);
    try {
      let staleJob = db.prepare('SELECT id FROM job_listings LIMIT 1').get();
      let createdTempJobId = null;
      let createdTempCompId = null;
      if (!staleJob) {
        const comp = db.prepare('SELECT id FROM companies LIMIT 1').get();
        let compId = comp?.id;
        if (!compId) {
          const anyUser = db.prepare('SELECT id FROM users LIMIT 1').get();
          createdTempCompId = `comp_stale_${Date.now()}`;
          db.prepare('INSERT INTO companies (id, user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(
            createdTempCompId,
            anyUser.id,
            'Stale Test Comp',
            new Date().toISOString(),
            new Date().toISOString()
          );
          compId = createdTempCompId;
        }
        createdTempJobId = `job_stale_${Date.now()}`;
        db.prepare(
          "INSERT INTO job_listings (id, company_id, title, category, location_city, status, created_at) VALUES (?, ?, 'Stale Pos', 'IT', 'Bandung', 'active', ?)"
        ).run(createdTempJobId, compId, new Date().toISOString());
        staleJob = { id: createdTempJobId };
      }
      const staleAppId = `stale_app_${Date.now()}`;
      const staleSeeker = db.prepare('SELECT id FROM seeker_profiles LIMIT 1').get();
      db.prepare(
        "INSERT INTO applications (id, job_id, seeker_id, status, applied_at) VALUES (?, ?, ?, 'applied', '2020-01-01T00:00:00.000Z')"
      ).run(staleAppId, staleJob.id, staleSeeker?.id || null);
      try {
        const voidRes = await fetch(`${baseUrl}/api/admin/applications/void-stale`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer local-admin-vrintex-regression',
          },
          body: JSON.stringify({ days_threshold: 30, dry_run: false }),
        });
        assert.strictEqual(voidRes.status, 200, 'BUG-008 setup: void-stale returns 200');
        const auditEntry = db
          .prepare("SELECT id, detail FROM audit_logs WHERE action = 'void_stale_applications' ORDER BY created_at DESC LIMIT 1")
          .get();
        assert.ok(
          auditEntry && auditEntry.detail.includes(staleAppId),
          'BUG-008: Non-dry-run void-stale must write audit_logs entry without ReferenceError'
        );
        if (auditEntry) {
          db.prepare('DELETE FROM audit_logs WHERE id = ?').run(auditEntry.id);
        }
      } finally {
        db.prepare('DELETE FROM applications WHERE id = ?').run(staleAppId);
        if (createdTempJobId) db.prepare('DELETE FROM job_listings WHERE id = ?').run(createdTempJobId);
        if (createdTempCompId) db.prepare('DELETE FROM companies WHERE id = ?').run(createdTempCompId);
      }
    } finally {
      await new Promise((r) => server.close(r));
    }
    console.log('OK: BUG-008 regression checks passed');
  }

  // BUG-007: No shell-interpolated execSync in publish-smart-job poster censoring
  {
    const smartExtractSrc = fs.readFileSync(path.join(CWD, 'server', 'handlers', 'smartExtractHandlers.js'), 'utf8');
    const localApiSrc = fs.readFileSync(path.join(CWD, 'server', 'localApiHandler.js'), 'utf8');
    const legacyPubSrc = fs.readFileSync(path.join(CWD, 'api-legacy', 'admin', 'publish-smart-job.js'), 'utf8');
    assert.ok(
      !smartExtractSrc.includes('execSync(') && !localApiSrc.includes('execSync(') && !legacyPubSrc.includes('execSync('),
      'BUG-007a: Shell-interpolated execSync must not exist in poster censoring handlers'
    );
    assert.ok(
      smartExtractSrc.includes('execFile') && legacyPubSrc.includes('execFile'),
      'BUG-007b: Poster censoring must use non-shell async execFile'
    );
    console.log('OK: BUG-007 regression checks passed');
  }

  // BUG-015 & BUG-016: Path traversal containment (path.sep) & document_type sanitization
  {
    const { deleteFile } = await import('../server/storageService.js');
    const siblingDir = path.resolve(CWD, 'public', 'uploads_evil_sibling');
    const siblingFile = path.join(siblingDir, 'keep-me.txt');
    fs.mkdirSync(siblingDir, { recursive: true });
    fs.writeFileSync(siblingFile, 'should not be deleted');
    try {
      const deleted = await deleteFile('/uploads/../uploads_evil_sibling/keep-me.txt');
      assert.strictEqual(deleted, false, 'BUG-015a: deleteFile must reject sibling directory traversal');
      assert.ok(fs.existsSync(siblingFile), 'BUG-015b: sibling directory file must remain intact');
    } finally {
      fs.rmSync(siblingDir, { recursive: true, force: true });
    }

    const { saveApplicantDocument, getAuthorizedDocumentFile } = await import('../server/documentVerificationService.js');
    const db = getLocalDb();
    const anyUser = db.prepare('SELECT id FROM users LIMIT 1').get();
    const tinyPngB64 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).toString('base64');
    assert.throws(
      () =>
        saveApplicantDocument(db, anyUser.id, {
          document_type: '../../../tmp/pwned',
          file_name: 'test.png',
          mime_type: 'image/png',
          base64: tinyPngB64,
        }),
      /tidak valid|karakter|document_type/i,
      'BUG-016a: saveApplicantDocument must reject path-traversal document_type'
    );

    const poisonedDocId = `doc_trav_${Date.now()}`;
    db.prepare(
      `INSERT INTO applicant_documents (id, applicant_user_id, document_type, original_filename, mime_type, file_size, storage_key, checksum, version_number, verification_status, uploaded_at)
       VALUES (?, ?, 'ktp', 'package.json', 'application/json', 10, '../../package.json', 'abc', 1, 'pending', ?)`
    ).run(poisonedDocId, anyUser.id, new Date().toISOString());
    try {
      assert.throws(
        () => getAuthorizedDocumentFile(db, poisonedDocId, { id: anyUser.id }, false),
        /Akses ditolak|traversal|tidak valid/i,
        'BUG-016b: getAuthorizedDocumentFile must block storage_key path traversal'
      );
    } finally {
      db.prepare('DELETE FROM applicant_documents WHERE id = ?').run(poisonedDocId);
    }
    console.log('OK: BUG-015 & BUG-016 regression checks passed');
  }

  // BUG-014: No hardcoded third-party API keys in source or client direct Imagen secret exposure
  {
    const serverHandlerFiles = fs.existsSync(path.join(CWD, 'server', 'handlers'))
      ? fs
          .readdirSync(path.join(CWD, 'server', 'handlers'))
          .filter((f) => f.endsWith('.js'))
          .map((f) => path.join(CWD, 'server', 'handlers', f))
      : [];
    const filesToScan = [
      path.join(CWD, 'src', 'lib', 'aiPhotoEnhancerService.ts'),
      path.join(CWD, 'server', 'localApiHandler.js'),
      ...serverHandlerFiles,
      path.join(CWD, 'server', 'interviewService.js'),
      path.join(CWD, 'server', 'documentVerificationService.js'),
      path.join(CWD, 'services', 'smartJobExtractorService.js'),
      path.join(CWD, 'services', 'smartCvExtractorService.js'),
      path.join(CWD, 'services', 'fbAiExtractor.js'),
      path.join(CWD, 'scripts', 'censor_single_poster.py'),
    ];
    const leakedLiterals = [
      'img_6e2911a86ad77d8b72ec040d95546c4392de4c8f250dda44',
      'sk-vrintex-2026-fixed',
      'sk-8a5519a24dcaa639-lak6mu-729b8007',
    ];
    for (const file of filesToScan) {
      const content = fs.readFileSync(file, 'utf8');
      for (const secret of leakedLiterals) {
        assert.ok(
          !content.includes(secret),
          `BUG-014a: Hardcoded API key must not remain in ${path.relative(CWD, file)}`
        );
      }
    }
    const clientEnhancerSrc = fs.readFileSync(path.join(CWD, 'src', 'lib', 'aiPhotoEnhancerService.ts'), 'utf8');
    assert.ok(
      !clientEnhancerSrc.includes("'x-api-key'"),
      'BUG-014b: Client aiPhotoEnhancerService must proxy via backend without x-api-key headers'
    );
    console.log('OK: BUG-014 regression checks passed');
  }

  // BUG-017: AI 9Router must not retry permanent 4xx errors and must block SSRF URL fetches
  {
    const requestCounts = new Map();
    let ssrfHit = false;
    const mockSrv = http.createServer((req, res) => {
      if (req.url === '/ssrf-probe') {
        ssrfHit = true;
        res.statusCode = 200;
        res.end('SECRET_LOCAL_DATA');
        return;
      }
      let raw = '';
      req.on('data', (c) => {
        raw += c;
      });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(raw || '{}');
          const m = parsed.model || 'unknown';
          requestCounts.set(m, (requestCounts.get(m) || 0) + 1);
        } catch {
          // ignore
        }
        res.statusCode = 404;
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ error: { message: 'model_not_found' } }));
      });
    });
    await new Promise((r) => mockSrv.listen(0, '127.0.0.1', r));
    const mockPort = mockSrv.address().port;

    const prevRouterUrl = process.env.ROUTER_BASE_URL;
    const prevRouterKey = process.env.ROUTER_API_KEY;
    try {
      process.env.ROUTER_BASE_URL = `http://127.0.0.1:${mockPort}/v1`;
      process.env.ROUTER_API_KEY = 'test-key-for-mock';

      const { sanitizeApplicationUrl, extractSmartJobAd, aiJobCircuitBreaker } = await import('../services/smartJobExtractorService.js');
      assert.strictEqual(
        sanitizeApplicationUrl('http://169.254.169.254/latest/meta-data/'),
        '',
        'BUG-017c: Metadata IP 169.254.x must be blocked'
      );
      assert.strictEqual(
        sanitizeApplicationUrl('http://172.16.0.10/internal'),
        '',
        'BUG-017d: Private 172.16-31 RFC1918 IP must be blocked'
      );

      const { extractSmartCv, aiCvCircuitBreaker } = await import('../services/smartCvExtractorService.js');
      aiCvCircuitBreaker.recordSuccess();
      await assert.rejects(
        () =>
          extractSmartCv({
            cvText: 'Nama: Budi',
            imageBase64: `http://127.0.0.1:${mockPort}/ssrf-probe`,
          }),
        /404|model|9Router|gagal|Gagal/i
      );

      assert.strictEqual(ssrfHit, false, 'BUG-017b: extractSmartCv must not fetch loopback SSRF image URLs');
      for (const [modelName, count] of requestCounts.entries()) {
        assert.strictEqual(
          count,
          1,
          `BUG-017a: Model ${modelName} retried ${count}x on HTTP 404 (expected 1)`
        );
      }

      requestCounts.clear();
      aiJobCircuitBreaker.recordSuccess();
      await assert.rejects(
        () =>
          extractSmartJobAd({
            postUrl: `http://127.0.0.1:${mockPort}/ssrf-probe`,
            postText: 'Lowongan Test',
          }),
        /404|model|9Router|gagal|Gagal/i
      );
      assert.strictEqual(ssrfHit, false, 'BUG-017e: extractSmartJobAd must not fetch loopback SSRF postUrl');
    } finally {
      if (prevRouterUrl === undefined) delete process.env.ROUTER_BASE_URL;
      else process.env.ROUTER_BASE_URL = prevRouterUrl;
      if (prevRouterKey === undefined) delete process.env.ROUTER_API_KEY;
      else process.env.ROUTER_API_KEY = prevRouterKey;
      await new Promise((r) => mockSrv.close(r));
    }
    console.log('OK: BUG-017 regression checks passed');
  }

  // BUG-010: AI Interview endpoints require authentication and enforce session ownership (IDOR guard)
  {
    const { createLocalDbMiddleware } = await import('../server/localApiHandler.js');
    const db = getLocalDb();
    const mw = createLocalDbMiddleware({ VITE_USE_LOCAL_DB: 'true' });
    const { server, baseUrl } = await createMiddlewareServer(mw);
    try {
      const emailA = `iv_owner_${Date.now()}@example.com`;
      const emailB = `iv_other_${Date.now()}@example.com`;
      const sA = await (await fetch(`${baseUrl}/api/local/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: emailA, password: 'Password123!', role: 'seeker' }),
      })).json();
      const sB = await (await fetch(`${baseUrl}/api/local/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: emailB, password: 'Password123!', role: 'seeker' }),
      })).json();
      const tokA = sA.data?.session?.access_token;
      const tokB = sB.data?.session?.access_token;
      assert.ok(tokA && tokB, 'BUG-010 setup: two seeker tokens created');

      const ivId = `iv_sess_${Date.now()}`;
      const ivCode = `LOX-IV-REG${Date.now().toString().slice(-4)}`;
      db.prepare(
        `INSERT INTO interview_sessions (id, session_code, seeker_id, role_title, company_name, candidate_name, questions_json, current_question_idx, status)
         VALUES (?, ?, ?, 'QA Engineer', 'PT Uji', 'Kandidat A', '[{"question":"Halo?"}]', 0, 'in_progress')`
      ).run(ivId, ivCode, sA.data.user.id);

      try {
        const unauthHist = await fetch(`${baseUrl}/api/local/interview/history`);
        assert.strictEqual(
          unauthHist.status,
          401,
          `BUG-010a: Unauthenticated /api/local/interview/history must return 401 (got ${unauthHist.status})`
        );

        const unauthSess = await fetch(`${baseUrl}/api/local/interview/session?code=${encodeURIComponent(ivCode)}`);
        assert.strictEqual(
          unauthSess.status,
          401,
          `BUG-010b: Unauthenticated GET /api/local/interview/session must return 401 (got ${unauthSess.status})`
        );

        const foreignTurn = await fetch(`${baseUrl}/api/local/interview/record-turn`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokB}` },
          body: JSON.stringify({ session_id: ivId, candidate_answer: 'Hijack turn', question_index: 0 }),
        });
        assert.strictEqual(
          foreignTurn.status,
          403,
          `BUG-010c: Foreign user calling record-turn must return 403 (got ${foreignTurn.status})`
        );

        const foreignEval = await fetch(`${baseUrl}/api/local/interview/evaluate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokB}` },
          body: JSON.stringify({ session_id: ivId }),
        });
        assert.strictEqual(
          foreignEval.status,
          403,
          `BUG-010d: Foreign user calling evaluate must return 403 (got ${foreignEval.status})`
        );

        const foreignHist = await fetch(`${baseUrl}/api/local/interview/history?seeker_id=${encodeURIComponent(sA.data.user.id)}`, {
          headers: { Authorization: `Bearer ${tokB}` },
        });
        const foreignHistData = await foreignHist.json();
        const leakedForeign = (foreignHistData.interviews || []).some((r) => r.id === ivId);
        assert.strictEqual(
          leakedForeign,
          false,
          'BUG-010e: User B querying history with seeker_id=UserA must not receive User A sessions'
        );

        const ownerSess = await fetch(`${baseUrl}/api/local/interview/session?code=${encodeURIComponent(ivCode)}`, {
          headers: { Authorization: `Bearer ${tokA}` },
        });
        assert.strictEqual(ownerSess.status, 200, 'BUG-010f: Session owner can read own interview session');
      } finally {
        db.prepare('DELETE FROM interview_transcripts WHERE session_id = ?').run(ivId);
        db.prepare('DELETE FROM interview_scorecards WHERE session_id = ?').run(ivId);
        db.prepare('DELETE FROM interview_sessions WHERE id = ?').run(ivId);
      }
    } finally {
      await new Promise((r) => server.close(r));
    }
    console.log('OK: BUG-010 regression checks passed');
  }

  // BUG-005: No hardcoded admin passwords or client-forged local-admin tokens in frontend bundle
  {
    const clientAuthFiles = [
      path.join(CWD, 'src', 'pages', 'admin', 'AdminInternalLogin.tsx'),
      path.join(CWD, 'src', 'pages', 'auth', 'AuthModal.tsx'),
      path.join(CWD, 'src', 'lib', 'localClient.ts'),
      path.join(CWD, 'src', 'lib', 'adminUtils.ts'),
      path.join(CWD, 'src', 'lib', 'appAccessService.ts'),
      path.join(CWD, 'src', 'lib', 'simSession.ts'),
      path.join(CWD, 'src', 'pages', 'admin', 'DeveloperWorkbench.tsx'),
    ];
    for (const f of clientAuthFiles) {
      const src = fs.readFileSync(f, 'utf8');
      assert.ok(
        !src.includes('kayaraya3+'),
        `BUG-005a: Plaintext admin password must not appear in ${path.relative(CWD, f)}`
      );
      assert.ok(
        !src.includes('local-admin-vrintex-token-'),
        `BUG-005b: Fake client-forged admin token must not appear in ${path.relative(CWD, f)}`
      );
    }
    const adminLoginSrc = fs.readFileSync(path.join(CWD, 'src', 'pages', 'admin', 'AdminInternalLogin.tsx'), 'utf8');
    assert.ok(
      !adminLoginSrc.includes('if (res.ok && data?.token)'),
      'BUG-005c: AdminInternalLogin must parse data?.data?.session?.access_token from /api/local/auth/login'
    );
    const authModalSrc = fs.readFileSync(path.join(CWD, 'src', 'pages', 'auth', 'AuthModal.tsx'), 'utf8');
    assert.ok(
      !authModalSrc.includes('if (error && !isSuperAdminAttempt)'),
      'BUG-005d: AuthModal must never swallow signIn errors'
    );
    console.log('OK: BUG-005 regression checks passed');
  }

  // BUG-011 & BUG-013: Traffic heartbeat visitor scoping, archive cache invalidation, mobile device JWT verification
  {
    const { createLocalDbMiddleware } = await import('../server/localApiHandler.js');
    const db = getLocalDb();
    const mw = createLocalDbMiddleware({ VITE_USE_LOCAL_DB: 'true' });
    const { server, baseUrl } = await createMiddlewareServer(mw);
    try {
      // BUG-011a: Traffic heartbeat with foreign visitor_id must not mutate original row duration
      const trackRes = await fetch(`${baseUrl}/api/traffic/track`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          visitor_id: 'real_visitor_1',
          session_id: 'real_sess_1',
          path: '/browse',
          duration_seconds: 12,
        }),
      });
      const trackJson = await trackRes.json();
      assert.ok(trackJson.ok && trackJson.log_id, 'BUG-011 setup: initial traffic log created');

      try {
        await fetch(`${baseUrl}/api/traffic/track`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            visitor_id: 'attacker_visitor_2',
            session_id: 'real_sess_1',
            log_id: trackJson.log_id,
            is_heartbeat: true,
            duration_seconds: 99999,
          }),
        });
        const logRow = db.prepare('SELECT duration_seconds FROM web_traffic_logs WHERE id = ?').get(trackJson.log_id);
        assert.strictEqual(
          logRow?.duration_seconds,
          12,
          `BUG-011a: Heartbeat with mismatched visitor_id must not overwrite duration (got ${logRow?.duration_seconds})`
        );
      } finally {
        db.prepare('DELETE FROM web_traffic_logs WHERE id = ?').run(trackJson.log_id);
      }

      // BUG-013: Talent archive toggle invalidates jobSearchCache
      const talentId = `tal_cache_${Date.now()}`;
      let seekerRow = db.prepare('SELECT id FROM seeker_profiles LIMIT 1').get();
      let tempSeekerId = null;
      if (!seekerRow) {
        tempSeekerId = `skr_cache_${Date.now()}`;
        db.prepare(
          "INSERT INTO seeker_profiles (id, user_id, full_name, created_at, updated_at) VALUES (?, NULL, 'Cache Seeker', ?, ?)"
        ).run(tempSeekerId, new Date().toISOString(), new Date().toISOString());
        seekerRow = { id: tempSeekerId };
      }
      db.prepare(
        `INSERT INTO talent_marketplace_posts (id, seeker_id, headline, category, bio, is_published, is_archived, created_at, updated_at)
         VALUES (?, ?, 'Teknisi Uji Cache', 'Teknik & Rekayasa', 'Bio', 1, 0, ?, ?)`
      ).run(talentId, seekerRow.id, new Date().toISOString(), new Date().toISOString());
      try {
        const beforeQuery = await (await fetch(`${baseUrl}/api/local/db/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            table: 'talent_marketplace_posts',
            action: 'select',
            filters: [{ column: 'id', op: 'eq', value: talentId }],
          }),
        })).json();
        assert.strictEqual(beforeQuery.data?.[0]?.is_archived, 0, 'BUG-013 setup: cached non-archived talent');

        const toggleRes = await fetch(`${baseUrl}/api/admin/talents/toggle-archive`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer local-admin-vrintex-regression',
          },
          body: JSON.stringify({ id: talentId, is_archived: true, reason: 'Uji Cache' }),
        });
        assert.strictEqual(toggleRes.status, 200, 'BUG-013 setup: archive toggle returned 200');

        const afterQuery = await (await fetch(`${baseUrl}/api/local/db/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            table: 'talent_marketplace_posts',
            action: 'select',
            filters: [{ column: 'id', op: 'eq', value: talentId }],
          }),
        })).json();
        assert.strictEqual(
          afterQuery.data?.[0]?.is_archived,
          1,
          'BUG-013: Archiving talent post must invalidate jobSearchCache immediately'
        );
      } finally {
        db.prepare('DELETE FROM talent_marketplace_posts WHERE id = ?').run(talentId);
        if (tempSeekerId) db.prepare('DELETE FROM seeker_profiles WHERE id = ?').run(tempSeekerId);
      }

      // BUG-011b: Bounded RTC_SESSIONS eviction in interviewService & bearer verification in api-legacy/mobile/device.js
      const mobileDevSrc = fs.readFileSync(path.join(CWD, 'api-legacy', 'mobile', 'device.js'), 'utf8');
      assert.ok(
        mobileDevSrc.includes('getUser(') && !mobileDevSrc.includes('const userId = body.user_id'),
        'BUG-011b: api-legacy/mobile/device.js must verify JWT and never trust raw body.user_id'
      );
      const ivSvcSrc = fs.readFileSync(path.join(CWD, 'server', 'interviewService.js'), 'utf8');
      assert.ok(
        ivSvcSrc.includes('MAX_RTC_SESSIONS'),
        'BUG-011c: server/interviewService.js must enforce bounded RTC_SESSIONS cache eviction'
      );
    } finally {
      await new Promise((r) => server.close(r));
    }
    console.log('OK: BUG-011 & BUG-013 regression checks passed');
  }

  // FORMATTER-UNIT: Consolidated salary, relative-date & byte formatters
  {
    const fmt = await import('../src/lib/formatters.ts');
    const usd = fmt.formatJobCardSalary({
      salary_min: 500,
      salary_max: 800,
      salary_currency_code: 'USD',
      salary_type: 'M',
    });
    assert.ok(usd.includes('8.000.000') && usd.includes('12.800.000') && usd.includes('/ bulan'), `Unexpected USD salary output: ${usd}`);
    for (const placeholder of ['0', 'US$0', '$0', 'gaji tidak dicantumkan', 'null', '-']) {
      assert.strictEqual(
        fmt.formatJobCardSalary({ salary: placeholder }),
        'Kompetitif / Sesuai Pengalaman',
        `Placeholder ${placeholder} must sanitize cleanly`
      );
    }
    assert.strictEqual(fmt.formatCompactSalaryRange(5000000, 8000000, null, 'employer_listings'), 'Rp 5jt - 8jt');
    assert.strictEqual(fmt.formatCompactSalaryRange(0, 0, null, 'employer_applicants'), 'Nego / Kompetitif');
    assert.strictEqual(fmt.formatCompactSalaryRange(4500000, null, '0', 'modal'), 'Mulai Rp 4.5 Juta / bulan');
    assert.strictEqual(fmt.formatFullSalaryRange(4500000, null), 'Mulai Rp 4.500.000');
    assert.strictEqual(fmt.formatPublishedRelative(null), 'Baru saja');
    assert.ok(fmt.formatPublishedRelative(new Date(Date.now() - 3 * 3600_000)).includes('jam'));
    assert.strictEqual(fmt.formatBytes(0), '0 B');
    assert.strictEqual(fmt.formatBytes(1536), '1.5 KB');
    assert.strictEqual(fmt.formatDateTimeId(''), '-');
    console.log('OK: Consolidated formatter unit checks passed');
  }

  // ADMIN-BUNDLE-SPLIT: AdminDashboard shell must keep tabs lazy-loaded and isolate Recharts
  {
    const adminDashSrc = fs.readFileSync(path.join(CWD, 'src', 'pages', 'admin', 'AdminDashboard.tsx'), 'utf8');
    assert.ok(!adminDashSrc.includes("from 'recharts'"), 'AdminDashboard shell must not statically import recharts');
    assert.ok(adminDashSrc.includes("import('./tabs/AdminOverviewTab')"), 'AdminDashboard must lazy-load AdminOverviewTab');
    assert.ok(adminDashSrc.includes("import('./tabs/AdminUsersTab')"), 'AdminDashboard must lazy-load AdminUsersTab');
    const overviewTabSrc = fs.readFileSync(path.join(CWD, 'src', 'pages', 'admin', 'tabs', 'AdminOverviewTab.tsx'), 'utf8');
    assert.ok(overviewTabSrc.includes("from 'recharts'"), 'AdminOverviewTab owns chart imports');
    console.log('OK: AdminDashboard modular lazy split verified');
  }

  // ASSET-INTEGRITY: Every referenced CV SVG, review avatar, banner, interview asset, and PWA icon exists in public/
  {
    const cvTemplatesSrc = fs.readFileSync(path.join(CWD, 'src', 'lib', 'cvTemplates.ts'), 'utf8');
    const svgUrls = [...cvTemplatesSrc.matchAll(/svgUrl:\s*'([^']+)'/g)].map((m) => m[1]);
    assert.ok(svgUrls.length >= 25, 'Expected CV template svgUrls in cvTemplates.ts');
    for (const url of svgUrls) {
      const diskPath = path.join(CWD, 'public', url.replace(/^\//, ''));
      assert.ok(fs.existsSync(diskPath), `Missing CV template SVG on disk: ${url}`);
    }

    const reviewsSrc = fs.readFileSync(path.join(CWD, 'src', 'lib', 'reviews.ts'), 'utf8');
    const staticAvatars = [...reviewsSrc.matchAll(/avatarPath:\s*'([^']+)'/g)].map((m) => m[1]);
    for (const url of staticAvatars) {
      const diskPath = path.join(CWD, 'public', url.replace(/^\//, ''));
      assert.ok(fs.existsSync(diskPath), `Missing curated review avatar on disk: ${url}`);
    }
    const { buildReviews } = await import('../src/lib/reviews.ts');
    for (const item of buildReviews(60)) {
      const diskPath = path.join(CWD, 'public', item.avatarPath.replace(/^\//, ''));
      assert.ok(fs.existsSync(diskPath), `Missing generated review avatar on disk: ${item.avatarPath}`);
    }

    const webmanifest = JSON.parse(fs.readFileSync(path.join(CWD, 'public', 'site.webmanifest'), 'utf8'));
    for (const icon of webmanifest.icons || []) {
      const diskPath = path.join(CWD, 'public', String(icon.src || '').replace(/^\//, ''));
      assert.ok(fs.existsSync(diskPath), `Missing PWA icon on disk: ${icon.src}`);
    }

    for (const requiredAsset of [
      '/banners/banner-1.jpg',
      '/banners/banner-2.jpg',
      '/banners/banner-3.jpg',
      '/interview/recruiter_female_zoom.jpg',
      '/interview/recruiter_male_zoom.jpg',
      '/downloads/loxer-app.apk',
      '/downloads/loxer-admin.apk',
    ]) {
      assert.ok(
        fs.existsSync(path.join(CWD, 'public', requiredAsset.replace(/^\//, ''))),
        `Missing required public asset: ${requiredAsset}`
      );
    }
    console.log('OK: All referenced public assets verified on disk');
  }

  // BUG-019: No hardcoded admin backdoor password fallback on server login or smart extractors
  {
    for (const rel of [
      'server/handlers/authHandlers.js',
      'server/handlers/smartExtractHandlers.js',
      'server/localApiHandler.js',
    ]) {
      const content = fs.readFileSync(path.join(CWD, rel), 'utf8');
      assert.ok(!content.includes('kayaraya3+'), `BUG-019a: Hardcoded admin password must not appear in ${rel}`);
    }
    const { createLocalDbMiddleware } = await import('../server/localApiHandler.js');
    const { hashPassword } = await import('../server/localDb.js');
    const db = getLocalDb();
    const mw = createLocalDbMiddleware({ VITE_USE_LOCAL_DB: 'true' });
    const { server, baseUrl } = await createMiddlewareServer(mw);
    const origRow = db.prepare("SELECT id, password_hash FROM users WHERE email = 'vrintex@loxer.app'").get();
    try {
      if (origRow) {
        const rotatedHash = hashPassword('RotatedUltraStrong!999');
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(rotatedHash, origRow.id);
        const loginRes = await fetch(`${baseUrl}/api/local/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'vrintex@loxer.app', password: 'kayaraya3+' }),
        });
        assert.strictEqual(
          loginRes.status,
          400,
          `BUG-019b: Rotated admin password must reject legacy default password (got ${loginRes.status})`
        );
      }
    } finally {
      if (origRow) {
        db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(origRow.password_hash, origRow.id);
      }
      await new Promise((r) => server.close(r));
    }
    console.log('OK: BUG-019 regression checks passed');
  }

  // BUG-020: Production JWT signing/verification must fail closed when JWT_SECRET is unset
  {
    const { generateToken, verifyTokenLenient } = await import('../server/localDb.js');
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSecret = process.env.JWT_SECRET;
    const prevFallback = process.env.ALLOW_DEV_JWT_FALLBACK;
    try {
      delete process.env.JWT_SECRET;
      delete process.env.ALLOW_DEV_JWT_FALLBACK;
      process.env.NODE_ENV = 'development';
      const devToken = generateToken({ sub: 'u_dev', role: 'admin' });

      process.env.NODE_ENV = 'production';
      assert.throws(
        () => generateToken({ sub: 'u_prod', role: 'admin' }),
        /JWT_SECRET is required/i,
        'BUG-020a: generateToken must throw in production when JWT_SECRET is unset'
      );
      assert.strictEqual(
        verifyTokenLenient(devToken),
        null,
        'BUG-020b: verifyTokenLenient must reject default-secret tokens in production'
      );
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevSecret;
      if (prevFallback === undefined) delete process.env.ALLOW_DEV_JWT_FALLBACK;
      else process.env.ALLOW_DEV_JWT_FALLBACK = prevFallback;
    }
    console.log('OK: BUG-020 regression checks passed');
  }

  // SVG-GZIP & CHECK-ENV: Verify compressed SVG streaming middleware & env preflight validator
  {
    const { execFileSync } = await import('node:child_process');
    const { createCompressedSvgMiddleware } = await import('../server/viteMiddlewares.ts');
    const svgMw = createCompressedSvgMiddleware();
    const { server, baseUrl } = await createMiddlewareServer(svgMw);
    try {
      const targetUrl = `${baseUrl}/templates/cv/${encodeURIComponent('pro.svg')}`;
      const res = await fetch(targetUrl, { headers: { 'Accept-Encoding': 'gzip' } });
      assert.strictEqual(res.status, 200, 'SVG gzip middleware must return 200 for pro.svg');
      const rawXml = await res.text();
      assert.ok(rawXml.includes('<svg'), 'Decompressed response must be valid SVG XML');
      const uncompLen = Number(res.headers.get('x-uncompressed-length') || '0');
      const contentLen = Number(res.headers.get('content-length') || '0');
      assert.ok(uncompLen > 0 && contentLen > 0 && contentLen < uncompLen, 'Gzip Content-Length must be smaller than raw SVG');

      // Block traversal attempt cleanly with 403 or 404
      const travRes = await fetch(`${baseUrl}/templates/cv/..%2f..%2fpackage.json.svg`, {
        headers: { 'Accept-Encoding': 'gzip' },
      });
      assert.ok(travRes.status === 403 || travRes.status === 404, `Traversal must be blocked (got ${travRes.status})`);
    } finally {
      await new Promise((r) => server.close(r));
    }

    // Verify check-env strict mode fails when JWT_SECRET missing and passes with >= 32 char secret
    let strictFailedAsExpected = false;
    try {
      execFileSync(process.execPath, [path.join(CWD, 'scripts', 'check-env.mjs'), '--strict'], {
        env: { ...process.env, NODE_ENV: 'production', JWT_SECRET: '', ALLOW_LOCAL_ADMIN_BYPASS: 'false' },
        stdio: 'pipe',
      });
    } catch {
      strictFailedAsExpected = true;
    }
    assert.ok(strictFailedAsExpected, 'check-env --strict must reject unset JWT_SECRET');

    const okOut = execFileSync(process.execPath, [path.join(CWD, 'scripts', 'check-env.mjs'), '--strict'], {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        JWT_SECRET: '0123456789abcdef0123456789abcdef',
        ALLOW_LOCAL_ADMIN_BYPASS: 'false',
        ROUTER_API_KEY: 'test-key-present',
      },
      encoding: 'utf8',
    });
    assert.ok(okOut.includes('Preflight PASS.'), 'check-env --strict must pass with valid production config');
    console.log('OK: SVG gzip middleware & check-env strict preflight checks passed');
  }

  // BUG-022..BUG-028: Comprehensive security & logic regression checks
  {
    const { createLocalDbMiddleware } = await import('../server/localApiHandler.js');
    const { isAllowedAdminEmail } = await import('../server/handlers/shared.js');
    const { validateMagicBytes } = await import('../server/storageService.js');
    const db = getLocalDb();
    const mw = createLocalDbMiddleware({ VITE_USE_LOCAL_DB: 'true' });
    const { server, baseUrl } = await createMiddlewareServer(mw);

    const evilEmail = `admin@evil-${Date.now()}.example.com`;
    const victimEmail = `victim-${Date.now()}@example.com`;
    const testDeviceId = `dev-revoke-test-${Date.now()}`;
    let evilUserId = null;
    let victimUserId = null;

    try {
      // BUG-022: isAllowedAdminEmail must NOT match arbitrary admin@* or vrintex@* domains
      assert.strictEqual(isAllowedAdminEmail('admin@evil.com'), false, 'BUG-022a: admin@evil.com must not be allowed');
      assert.strictEqual(isAllowedAdminEmail('vrintex@evil.com'), false, 'BUG-022b: vrintex@evil.com must not be allowed');
      assert.strictEqual(isAllowedAdminEmail('vrintex@loxer.app'), true, 'BUG-022c: vrintex@loxer.app must be allowed');

      // Public signup with reserved admin email must be blocked (403)
      const reservedSignup = await fetch(`${baseUrl}/api/local/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'admin@loxer.app', password: 'Password123!' }),
      });
      assert.strictEqual(reservedSignup.status, 403, `BUG-022d: Reserved admin signup must return 403 (got ${reservedSignup.status})`);

      // Signup with admin@evil.example.com succeeds as seeker, but MUST NOT get admin access!
      const evilSignup = await fetch(`${baseUrl}/api/local/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: evilEmail, password: 'Password123!' }),
      });
      assert.strictEqual(evilSignup.status, 200, `BUG-022e: Normal signup should succeed (got ${evilSignup.status})`);
      const evilJson = await evilSignup.json();
      const evilToken = evilJson?.data?.session?.access_token;
      evilUserId = evilJson?.data?.user?.id;
      assert.ok(evilToken && evilUserId, 'BUG-022e: Signup must return token and user id');

      const adminProbe = await fetch(`${baseUrl}/api/admin/users`, {
        headers: { Authorization: `Bearer ${evilToken}` },
      });
      assert.strictEqual(adminProbe.status, 403, `BUG-022f: admin@evil token must be rejected on /api/admin/users (got ${adminProbe.status})`);

      // BUG-023: Empty update must NOT bypass auth/RBAC guards to dump sensitive tables
      const emptyUpdateDump = await fetch(`${baseUrl}/api/local/db/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ table: 'admin_sessions', action: 'update', data: {}, filters: [] }),
      });
      assert.ok(
        emptyUpdateDump.status === 401 || emptyUpdateDump.status === 403,
        `BUG-023a: Unauth empty update on admin_sessions must be blocked (got ${emptyUpdateDump.status})`
      );

      const emptyUpdateUsers = await fetch(`${baseUrl}/api/local/db/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ table: 'users', action: 'update', data: {}, filters: [] }),
      });
      assert.strictEqual(emptyUpdateUsers.status, 403, `BUG-023b: Empty update on users must be blocked (got ${emptyUpdateUsers.status})`);

      // BUG-024: applications insert must require auth, forbid non-applied status, and forbid users_meta upsert/cross-user filter
      const unauthAppInsert = await fetch(`${baseUrl}/api/local/db/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          table: 'applications',
          action: 'insert',
          data: { id: 'forged-app-id', job_id: 'any', seeker_id: 'any', status: 'hired' },
        }),
      });
      assert.strictEqual(unauthAppInsert.status, 401, `BUG-024a: Unauth applications insert must return 401 (got ${unauthAppInsert.status})`);

      const victimSignup = await fetch(`${baseUrl}/api/local/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: victimEmail, password: 'Password123!' }),
      });
      const victimJson = await victimSignup.json();
      victimUserId = victimJson?.data?.user?.id;

      // Cross-user users_meta update via email filter must be blocked (403)
      const crossMetaUpdate = await fetch(`${baseUrl}/api/local/db/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${evilToken}` },
        body: JSON.stringify({
          table: 'users_meta',
          action: 'update',
          data: { email: 'hijacked@example.com' },
          filters: [{ column: 'email', op: 'eq', value: victimEmail }],
        }),
      });
      assert.strictEqual(crossMetaUpdate.status, 403, `BUG-024b: Cross-user users_meta update via email filter must return 403 (got ${crossMetaUpdate.status})`);

      // users_meta upsert by non-admin must be blocked (403)
      const upsertMeta = await fetch(`${baseUrl}/api/local/db/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${evilToken}` },
        body: JSON.stringify({
          table: 'users_meta',
          action: 'upsert',
          data: { id: evilUserId, role: 'superadmin' },
        }),
      });
      assert.strictEqual(upsertMeta.status, 403, `BUG-024c: Non-admin users_meta upsert must return 403 (got ${upsertMeta.status})`);

      // notifications select with neq filter must not leak other users' notifications
      const notifId = `notif-leak-test-${Date.now()}`;
      db.prepare(
        `INSERT INTO notifications (id, user_id, title, message, type, is_read, created_at)
         VALUES (?, ?, 'Private', 'Secret', 'info', 0, ?)`
      ).run(notifId, victimUserId, new Date().toISOString());
      try {
        const leakRes = await fetch(`${baseUrl}/api/local/db/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${evilToken}` },
          body: JSON.stringify({
            table: 'notifications',
            action: 'select',
            filters: [{ column: 'user_id', op: 'neq', value: evilUserId }],
          }),
        });
        const leakJson = await leakRes.json();
        assert.strictEqual((leakJson?.data || []).length, 0, 'BUG-024d: notifications neq filter must return 0 rows for non-admin');
      } finally {
        db.prepare('DELETE FROM notifications WHERE id = ?').run(notifId);
      }

      // BUG-025: Unauth upload (401), non-admin storage delete (403), malicious SVG rejection
      const unauthUpload = await fetch(`${baseUrl}/api/storage/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: 'data:image/png;base64,iVBORw0KGgo=' }),
      });
      assert.strictEqual(unauthUpload.status, 401, `BUG-025a: Unauth /api/storage/upload must return 401 (got ${unauthUpload.status})`);

      const nonAdminDelete = await fetch(`${baseUrl}/api/storage/file`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${evilToken}` },
        body: JSON.stringify({ url: '/uploads/companies/fake.png' }),
      });
      assert.strictEqual(nonAdminDelete.status, 403, `BUG-025b: Non-admin DELETE /api/storage/file must return 403 (got ${nonAdminDelete.status})`);

      const xssSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
      assert.strictEqual(validateMagicBytes(xssSvg, 'image/svg+xml'), false, 'BUG-025c: SVG with <script> must be rejected');

      // BUG-027: Unauthenticated /api/device/register must NOT un-revoke a revoked device
      db.prepare(
        `INSERT INTO user_devices (id, device_id, user_id, is_revoked, first_seen_at, last_seen_at, updated_at)
         VALUES (?, ?, ?, 1, ?, ?, ?)`
      ).run(`id-${testDeviceId}`, testDeviceId, victimUserId, new Date().toISOString(), new Date().toISOString(), new Date().toISOString());

      await fetch(`${baseUrl}/api/device/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ device_id: testDeviceId, device_type: 'desktop' }),
      });
      const devRow = db.prepare('SELECT is_revoked FROM user_devices WHERE device_id = ?').get(testDeviceId);
      assert.strictEqual(devRow?.is_revoked, 1, 'BUG-027a: Re-registering revoked device must preserve is_revoked = 1');

      // BUG-028: Malformed cf-ipcity header must not crash /api/traffic/track
      const malformedTraffic = await fetch(`${baseUrl}/api/traffic/track`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'cf-ipcity': '%E0%A4%A' },
        body: JSON.stringify({ path: '/', visitor_id: 'v-malformed-city' }),
      });
      assert.strictEqual(malformedTraffic.status, 200, `BUG-028a: Malformed cf-ipcity must not throw 500 (got ${malformedTraffic.status})`);
    } finally {
      db.prepare('DELETE FROM user_devices WHERE device_id = ?').run(testDeviceId);
      db.prepare("DELETE FROM web_traffic_logs WHERE visitor_id = 'v-malformed-city'").run();
      for (const uid of [evilUserId, victimUserId].filter(Boolean)) {
        db.prepare('DELETE FROM seeker_profiles WHERE user_id = ?').run(uid);
        db.prepare('DELETE FROM users_meta WHERE id = ?').run(uid);
        db.prepare('DELETE FROM users WHERE id = ?').run(uid);
      }
      await new Promise((r) => server.close(r));
    }
    console.log('OK: BUG-022..BUG-028 regression checks passed');
  }

  // BUG-029..BUG-035: Stage 2 Security & Logic Regressions
  {
    const { isLocalAdminBypassEnabled } = await import('../services/supabaseAdminAuth.js');

    // BUG-029: isLocalAdminBypassEnabled must fail closed when NODE_ENV is unset or production
    assert.strictEqual(
      isLocalAdminBypassEnabled({}),
      false,
      'BUG-029a: Local admin bypass must fail closed when NODE_ENV and ALLOW_LOCAL_ADMIN_BYPASS are unset'
    );
    assert.strictEqual(
      isLocalAdminBypassEnabled({ NODE_ENV: 'production', ALLOW_LOCAL_ADMIN_BYPASS: 'true' }),
      false,
      'BUG-029b: Local admin bypass must be disabled in production even if ALLOW_LOCAL_ADMIN_BYPASS=true'
    );
    assert.strictEqual(
      isLocalAdminBypassEnabled({ NODE_ENV: 'development', ALLOW_LOCAL_ADMIN_BYPASS: 'true' }),
      true,
      'BUG-029c: Local admin bypass may be enabled explicitly in non-production'
    );

    // BUG-030: publish-smart-cv defines talentPostId; publish-smart-job imports node:crypto
    const publishCvSrc = fs.readFileSync(path.join(CWD, 'api-legacy', 'admin', 'publish-smart-cv.js'), 'utf8');
    assert.ok(
      publishCvSrc.includes('const talentPostId ='),
      'BUG-030a: publish-smart-cv.js must declare talentPostId before constructing talentPayload'
    );
    const publishJobSrc = fs.readFileSync(path.join(CWD, 'api-legacy', 'admin', 'publish-smart-job.js'), 'utf8');
    assert.ok(
      publishJobSrc.includes("import crypto from 'node:crypto'"),
      'BUG-030b: publish-smart-job.js must import crypto from node:crypto for randomBytes'
    );

    // BUG-031: HTML escaping & CSV formula neutralization in employerFeatures & interviewCertificateService
    const empSrc = fs.readFileSync(path.join(CWD, 'src', 'lib', 'employerFeatures.ts'), 'utf8');
    assert.ok(empSrc.includes('function escapeHtml('), 'BUG-031a: employerFeatures.ts must escape HTML in interview letters');
    assert.ok(empSrc.includes('/^[=+\\-@\\t\\r]/'), 'BUG-031b: employerFeatures.ts must neutralize CSV formula injection');

    const certSrc = fs.readFileSync(path.join(CWD, 'src', 'lib', 'interviewCertificateService.ts'), 'utf8');
    assert.ok(certSrc.includes('function escapeHtml('), 'BUG-031c: interviewCertificateService.ts must escape HTML in certificates');
    assert.ok(!certSrc.includes('font-black;'), 'BUG-031d: interviewCertificateService.ts must not contain invalid CSS font-black;');

    const imgHelperSrc = fs.readFileSync(path.join(CWD, 'src', 'lib', 'imageViewerHelper.ts'), 'utf8');
    assert.ok(imgHelperSrc.includes('isSafeNavigationUrl'), 'BUG-031e: imageViewerHelper.ts must validate URL protocols');

    // BUG-032: jsearch rate limiting & bounded page parameter
    const jsearchSrc = fs.readFileSync(path.join(CWD, 'api-legacy', 'integrations', 'jsearch.js'), 'utf8');
    assert.ok(jsearchSrc.includes('apiRateLimiter'), 'BUG-032a: jsearch.js must enforce apiRateLimiter');
    assert.ok(jsearchSrc.includes('Math.min(20'), 'BUG-032b: jsearch.js must bound page parameter as integer');

    // BUG-034: unifiedJobService must not double-paginate page >= 2 when limit is provided
    const { searchUnifiedJobs } = await import('../services/unifiedJobService.js');
    const { jobSearchCache } = await import('../services/resilienceService.js');
    jobSearchCache.clear();
    const p1 = await searchUnifiedJobs({ provider: 'all', page: 1, limit: 1 });
    const p2 = await searchUnifiedJobs({ provider: 'all', page: 2, limit: 1 });
    if (p1.hits >= 2) {
      assert.strictEqual(p2.jobs.length, 1, 'BUG-034: Page 2 with limit=1 must return 1 job, not empty due to double slicing');
      assert.notStrictEqual(p1.jobs[0]?.job_id, p2.jobs[0]?.job_id, 'BUG-034b: Page 2 job must differ from Page 1 job');
    }

    // BUG-035: AuthContext must not downgrade superadmin default admin to admin
    const authCtxSrc = fs.readFileSync(path.join(CWD, 'src', 'contexts', 'AuthContext.tsx'), 'utf8');
    assert.ok(
      authCtxSrc.includes("nextMeta.role !== 'superadmin'"),
      'BUG-035: AuthContext.tsx must preserve superadmin role on default admin login'
    );

    console.log('OK: BUG-029..BUG-035 regression checks passed');
  }

  // BUG-036..BUG-039: Stage 3 Admin Login Fallback & Mobile WebView Security Regressions
  {
    const adminLoginSrc = fs.readFileSync(path.join(CWD, 'src', 'pages', 'admin', 'AdminInternalLogin.tsx'), 'utf8');
    assert.ok(
      adminLoginSrc.includes('verifiedAdmin') && adminLoginSrc.includes("from('users_meta')"),
      'BUG-036: AdminInternalLogin Supabase fallback must verify admin role and ban status before unlocking portal'
    );

    const androidOriginSrc = fs.readFileSync(
      path.join(CWD, 'mobile', 'android', 'app', 'src', 'main', 'java', 'id', 'web', 'loxer', 'app', 'network', 'OriginSecurityManager.kt'),
      'utf8'
    );
    assert.ok(
      androidOriginSrc.includes('scheme != "https"'),
      'BUG-037a: Android OriginSecurityManager.isAllowedUrl must enforce HTTPS scheme'
    );

    const androidBridgeSrc = fs.readFileSync(
      path.join(CWD, 'mobile', 'android', 'app', 'src', 'main', 'java', 'id', 'web', 'loxer', 'app', 'bridge', 'LoxerNativeBridge.kt'),
      'utf8'
    );
    assert.ok(
      androidBridgeSrc.includes('JSONObject.quote(response.callbackId)') &&
        androidBridgeSrc.includes('JSONObject.quote(eventName)'),
      'BUG-037b: Android LoxerNativeBridge must quote callbackId and eventName before evaluateJavascript'
    );

    const androidWebViewSrc = fs.readFileSync(
      path.join(CWD, 'mobile', 'android', 'app', 'src', 'main', 'java', 'id', 'web', 'loxer', 'app', 'webview', 'LoxerWebViewClient.kt'),
      'utf8'
    );
    assert.ok(
      androidWebViewSrc.includes('OriginSecurityManager.isAllowedUrl(url)') &&
        !androidWebViewSrc.includes('url.startsWith("intent:")'),
      'BUG-038a: Android LoxerWebViewClient must validate full URL origin and block raw intent: URIs'
    );

    const androidDlSrc = fs.readFileSync(
      path.join(CWD, 'mobile', 'android', 'app', 'src', 'main', 'java', 'id', 'web', 'loxer', 'app', 'download', 'NativeDownloadManager.kt'),
      'utf8'
    );
    assert.ok(
      androidDlSrc.includes('safeFileName') && androidDlSrc.includes('OriginSecurityManager.isAllowedUrl(url)'),
      'BUG-038b: Android NativeDownloadManager must sanitize fileName and scope cookies to allowed origins'
    );

    const androidManifestSrc = fs.readFileSync(
      path.join(CWD, 'mobile', 'android', 'app', 'src', 'main', 'AndroidManifest.xml'),
      'utf8'
    );
    assert.ok(
      androidManifestSrc.includes('android:allowBackup="false"'),
      'BUG-038c: AndroidManifest.xml must set android:allowBackup="false"'
    );

    const iosNavSrc = fs.readFileSync(
      path.join(CWD, 'mobile', 'ios', 'LoxerApp', 'WebViewNavigationDelegate.swift'),
      'utf8'
    );
    assert.ok(
      !iosNavSrc.includes('"https://wa.me/(url.path)"') &&
        iosNavSrc.includes('guard scheme == "http" || scheme == "https"'),
      'BUG-039a: iOS WebViewNavigationDelegate must fix WhatsApp URL interpolation and guard SFSafariViewController scheme'
    );

    const iosBridgeSrc = fs.readFileSync(
      path.join(CWD, 'mobile', 'ios', 'LoxerApp', 'LoxerScriptMessageHandler.swift'),
      'utf8'
    );
    assert.ok(
      iosBridgeSrc.includes('origin.protocol.lowercased()'),
      'BUG-039b: iOS LoxerScriptMessageHandler must enforce securityOrigin.protocol'
    );

    console.log('OK: BUG-036..BUG-039 regression checks passed');
  }

  closeLocalDb();
  console.log('All security regression checks passed.');
}

runTests().catch((err) => {
  console.error('Regression test failed:', err);
  process.exit(1);
});
