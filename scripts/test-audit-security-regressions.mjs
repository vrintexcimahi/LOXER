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

  closeLocalDb();
  console.log('All security regression checks passed.');
}

runTests().catch((err) => {
  console.error('Regression test failed:', err);
  process.exit(1);
});
