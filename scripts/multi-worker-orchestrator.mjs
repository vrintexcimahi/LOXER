// ==============================================================================
// LOXER Multi-Worker Parallel Orchestrator
// Dynamic Work-Stealing Queue with Centralized SQLite & Atomic Checkpoint
// Powered by 9Router Gemini 3.8
// ==============================================================================

import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
try { process.loadEnvFile(path.resolve(PROJECT_ROOT, '.env')); } catch {}

// ============ KONFIGURASI ============
const TOTAL_WORKERS = parseInt(process.env.WORKERS || '50', 10);
const POSTERS_SRC_DIR = 'C:\\Users\\SERVER PC\\Pictures\\POSTER_IKLAN_LOKER';
const MULTI_POSISI_DIR = path.join(POSTERS_SRC_DIR, 'IKLAN_MULTI_POSISI');
const POSTERS_DEST_DIR = path.resolve(PROJECT_ROOT, 'public/uploads/posters');
const DB_PATH = path.resolve(PROJECT_ROOT, 'data/loxer.db');
const CHECKPOINT_PATH = path.resolve(PROJECT_ROOT, 'data/smart_add_checkpoint.json');
const STATUS_PATH = path.resolve(PROJECT_ROOT, 'data/multiworker_status.json');
const LOG_DIR = path.resolve(PROJECT_ROOT, 'data/worker_logs');

// ============ WORKER THREAD ============
if (!isMainThread) {
  const { workerId, postersDestDir, logPath } = workerData;

  const log = (...args) => {
    const msg = `[Worker-${String(workerId).padStart(2, '0')}] ${args.join(' ')}`;
    process.stdout.write(msg + '\n');
    try { fs.appendFileSync(logPath, msg + '\n'); } catch {}
  };

  let extractSmartJobAd;
  try {
    const svc = await import(new URL('../services/smartJobExtractorService.js', import.meta.url));
    extractSmartJobAd = svc.extractSmartJobAd;
  } catch (err) {
    parentPort.postMessage({ type: 'fatal_error', workerId, error: 'Cannot import smartJobExtractorService: ' + err.message });
    process.exit(1);
  }

  // Process a single task item
  async function processItem(item) {
    try {
      let srcPath = '';
      let cleanCaption = '';

      if (item.isFolder) {
        const folderFiles = fs.readdirSync(item.path);
        const slide1 =
          folderFiles.find(f => /_01\.(jpg|jpeg|png)$/i.test(f)) ||
          folderFiles.find(f => /\.(jpg|jpeg|png)$/i.test(f));
        if (!slide1) throw new Error(`No image in folder: ${item.path}`);
        srcPath = path.join(item.path, slide1);

        const infoJsonPath = path.join(item.path, 'iklan_info.json');
        let adInfo = null;
        if (fs.existsSync(infoJsonPath)) {
          try { adInfo = JSON.parse(fs.readFileSync(infoJsonPath, 'utf8')); } catch {}
        }
        cleanCaption = adInfo
          ? `${adInfo.judul_atau_perusahaan} (Paket Iklan ${adInfo.jumlah_posisi_slide} Slide Multi-Posisi)`
          : item.name;
      } else {
        srcPath = item.path;
        cleanCaption = item.name
          .replace(/\.(jpg|jpeg|png)$/i, '')
          .replace(/_[0-9]{4}-[0-9]{2}-[0-9]{2}_.*/, '')
          .replace(/^[^_]+_/, '')
          .replace(/_/g, ' ');
      }

      if (!fs.existsSync(srcPath)) {
        throw new Error(`Source file not found: ${srcPath}`);
      }

      const imgBuf = fs.readFileSync(srcPath);
      const imageBase64 = imgBuf.toString('base64');

      const jobData = await extractSmartJobAd({ imageBase64, postText: cleanCaption });

      if (!jobData || !jobData.title || !jobData.company_name) {
        throw new Error(`Incomplete AI data: ${JSON.stringify(jobData)}`);
      }

      const ext = path.extname(srcPath) || '.jpg';
      const destPosterName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
      const destPosterPath = path.join(postersDestDir, destPosterName);
      fs.copyFileSync(srcPath, destPosterPath);

      // Censor sensitive contact details & QR code, and extract company logo
      const cleanCompName = String(jobData.company_name).trim();
      const slug = cleanCompName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `comp-${Date.now()}`;
      const companiesDestDir = path.resolve(PROJECT_ROOT, 'public/uploads/companies');
      if (!fs.existsSync(companiesDestDir)) fs.mkdirSync(companiesDestDir, { recursive: true });
      const logoFileName = `${slug}.png`;
      const destLogoPath = path.join(companiesDestDir, logoFileName);
      let logoPublicUrl = null;

      try {
        const censScript = path.resolve(PROJECT_ROOT, 'scripts/censor_single_poster.py');
        const boxes = Array.isArray(jobData.contact_boxes) ? jobData.contact_boxes : [];
        const boxesJson = JSON.stringify(boxes).replace(/"/g, '\\"');
        let cmd = `python "${censScript}" "${destPosterPath}" --save-logo "${destLogoPath}"`;
        if (boxes.length > 0) cmd += ` --boxes "${boxesJson}"`;
        if (Array.isArray(jobData.logo_box) && jobData.logo_box.length === 4) {
          const logoBoxJson = JSON.stringify(jobData.logo_box).replace(/"/g, '\\"');
          cmd += ` --logo-box "${logoBoxJson}"`;
        }
        execSync(cmd, { stdio: 'pipe', timeout: 35000 });
        if (fs.existsSync(destLogoPath)) {
          logoPublicUrl = `/uploads/companies/${logoFileName}`;
        }
      } catch (e) {
        log(`  Censor/logo warning: ${e.message.slice(0, 80)}`);
      }

      const posterPublicUrl = `/uploads/posters/${destPosterName}`;

      parentPort.postMessage({
        type: 'task_done',
        status: 'success',
        workerId,
        item,
        jobData,
        posterPublicUrl,
        destPosterName,
        logoPublicUrl
      });
    } catch (err) {
      log(`  FAIL: ${err.message.slice(0, 100)}`);
      parentPort.postMessage({
        type: 'task_done',
        status: 'fail',
        workerId,
        item,
        error: err.message.slice(0, 120)
      });
    }
  }

  // Listen for tasks from main thread
  parentPort.on('message', async (msg) => {
    if (msg.type === 'task') {
      await processItem(msg.item);
    } else if (msg.type === 'stop') {
      process.exit(0);
    }
  });

  // Signal ready for first task
  parentPort.postMessage({ type: 'ready', workerId });
}

// ============ MAIN THREAD ============
if (isMainThread) {
  console.log('');
  console.log('==============================================================');
  console.log('  LOXER Multi-Worker Poster Upload Orchestrator');
  console.log(`  Dynamic Queue Mode | Target: ${TOTAL_WORKERS} Parallel Workers`);
  console.log('==============================================================');
  console.log('');

  if (!fs.existsSync(POSTERS_DEST_DIR)) fs.mkdirSync(POSTERS_DEST_DIR, { recursive: true });
  if (!fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true });

  const lockFile = path.resolve(PROJECT_ROOT, 'data/batch_poster_worker.lock');
  try { if (fs.existsSync(lockFile)) fs.unlinkSync(lockFile); } catch {}

  // Initialize SQLite single connection in WAL mode
  let db;
  try {
    db = new DatabaseSync(DB_PATH);
    db.exec('PRAGMA busy_timeout = 60000;');
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
  } catch (err) {
    console.error('Failed to open database:', err.message);
    process.exit(1);
  }

  const adminRow = db.prepare("SELECT id FROM users WHERE id = 'admin-vrintex-root' OR email LIKE '%admin%' LIMIT 1").get();
  const defaultAdminId = adminRow ? adminRow.id : 'admin-vrintex-root';

  // Load Queue
  console.log('Scanning poster source directory...');
  const allQueueItems = [];

  if (fs.existsSync(MULTI_POSISI_DIR)) {
    const multiEntries = fs.readdirSync(MULTI_POSISI_DIR, { withFileTypes: true });
    for (const entry of multiEntries) {
      if (entry.isDirectory()) {
        allQueueItems.push({ id: `[FOLDER] ${entry.name}`, name: entry.name, path: path.join(MULTI_POSISI_DIR, entry.name), isFolder: true });
      }
    }
  }

  const rootEntries = fs.readdirSync(POSTERS_SRC_DIR, { withFileTypes: true });
  for (const entry of rootEntries) {
    if (entry.isFile() && /\.(jpg|jpeg|png)$/i.test(entry.name)) {
      allQueueItems.push({ id: entry.name, name: entry.name, path: path.join(POSTERS_SRC_DIR, entry.name), isFolder: false });
    }
  }

  console.log(`Total queue found: ${allQueueItems.length} items`);

  let checkpointMap = {};
  if (fs.existsSync(CHECKPOINT_PATH)) {
    try { checkpointMap = JSON.parse(fs.readFileSync(CHECKPOINT_PATH, 'utf8')); } catch {}
  }
  const processedCount = Object.keys(checkpointMap).length;
  console.log(`Already processed (checkpoint): ${processedCount} items`);

  // Filter unprocessed
  const pendingQueue = allQueueItems.filter(i => !checkpointMap[i.id] && !checkpointMap[i.name]);
  console.log(`Remaining items to process: ${pendingQueue.length}`);
  console.log('');

  if (pendingQueue.length === 0) {
    console.log('All posters have already been processed! Nothing to do.');
    process.exit(0);
  }

  // Atomic checkpoint saver
  let checkpointDirty = false;
  function saveCheckpointImmediate(itemId, data) {
    checkpointMap[itemId] = data;
    checkpointDirty = true;
  }

  function flushCheckpoint() {
    if (!checkpointDirty) return;
    try {
      const tmp = `${CHECKPOINT_PATH}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify(checkpointMap, null, 2), 'utf8');
      fs.renameSync(tmp, CHECKPOINT_PATH);
      checkpointDirty = false;
    } catch (e) {
      // Will retry in next flush interval
    }
  }

  // Flush checkpoint every 3 seconds
  const checkpointInterval = setInterval(flushCheckpoint, 3000);

  const actualWorkers = Math.min(TOTAL_WORKERS, pendingQueue.length);
  console.log(`Launching ${actualWorkers} worker threads...`);

  const startTime = Date.now();
  let completedCount = 0;
  let totalSuccess = 0;
  let totalFail = 0;
  let totalSkip = 0;
  let activeWorkers = actualWorkers;

  const workerStates = {};
  for (let i = 1; i <= actualWorkers; i++) {
    workerStates[i] = { done: 0, success: 0, fail: 0, skip: 0, current: null, status: 'starting' };
  }

  function updateStatusFile() {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
    const statusData = {
      started_at: new Date(startTime).toISOString(),
      updated_at: new Date().toISOString(),
      elapsed_s: parseInt(elapsed, 10),
      total_items: allQueueItems.length,
      already_processed: processedCount,
      remaining_in_queue: pendingQueue.length,
      active_workers: activeWorkers,
      total_workers: actualWorkers,
      batch_success: totalSuccess,
      batch_fail: totalFail,
      batch_skip: totalSkip,
      total_processed: Object.keys(checkpointMap).length,
      workers_state: workerStates
    };
    try {
      fs.writeFileSync(STATUS_PATH, JSON.stringify(statusData, null, 2), 'utf8');
    } catch {}
  }

  // Dispatch next item to a worker
  function dispatchNext(worker, workerId) {
    if (pendingQueue.length > 0) {
      const item = pendingQueue.shift();
      workerStates[workerId].current = item.name;
      workerStates[workerId].status = 'busy';
      worker.postMessage({ type: 'task', item });
    } else {
      workerStates[workerId].current = null;
      workerStates[workerId].status = 'idle';
      worker.postMessage({ type: 'stop' });
    }
  }

  // Spawning worker threads
  const workers = [];

  for (let i = 1; i <= actualWorkers; i++) {
    const workerId = i;
    const logPath = path.join(LOG_DIR, `worker-${String(workerId).padStart(2, '0')}.log`);

    const worker = new Worker(fileURLToPath(import.meta.url), {
      workerData: { workerId, postersDestDir: POSTERS_DEST_DIR, logPath },
      env: process.env,
    });

    worker.on('message', (msg) => {
      if (msg.type === 'ready') {
        workerStates[workerId].status = 'ready';
        dispatchNext(worker, workerId);
      } else if (msg.type === 'task_done') {
        completedCount++;
        workerStates[workerId].done++;

        if (msg.status === 'success') {
          const { item, jobData, posterPublicUrl, logoPublicUrl } = msg;
          const cleanCompName = String(jobData.company_name).trim();
          const cleanJobTitle = String(jobData.title).trim();
          const now = new Date().toISOString();

          // Check duplicate in DB
          const existingJob = db.prepare(`
            SELECT j.id FROM job_listings j
            JOIN companies c ON j.company_id = c.id
            WHERE LOWER(j.title) = LOWER(?) AND LOWER(c.name) = LOWER(?)
          `).get(cleanJobTitle, cleanCompName);

          if (existingJob) {
            totalSkip++;
            workerStates[workerId].skip++;
            saveCheckpointImmediate(item.id, {
              job_id: existingJob.id,
              title: cleanJobTitle,
              company: cleanCompName,
              status: 'duplicate_skipped',
              processed_at: now,
              worker: workerId
            });
            process.stdout.write(`[W${String(workerId).padStart(2)}] DUP: ${cleanCompName} - ${cleanJobTitle}\n`);
          } else {
            // Find or create company
            let company = db.prepare('SELECT id, name, logo_url FROM companies WHERE LOWER(name) = LOWER(?)').get(cleanCompName);
            if (!company) {
              const companyId = crypto.randomUUID();
              db.prepare(`
                INSERT INTO companies (id, user_id, name, industry, city, description, website, logo_url, verified, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
              `).run(
                companyId,
                defaultAdminId,
                cleanCompName,
                jobData.category || 'Teknik & Rekayasa',
                jobData.location_city || 'Bandung / Cimahi',
                `Perusahaan terverifikasi resmi: ${cleanCompName}`,
                jobData.application_url?.startsWith('http') ? jobData.application_url : '',
                logoPublicUrl || '',
                now,
                now
              );
              company = { id: companyId, name: cleanCompName, logo_url: logoPublicUrl || '' };
            } else if (logoPublicUrl) {
              // Global logic: Authentic logo extracted from poster always updates company profile photo
              db.prepare('UPDATE companies SET logo_url = ?, updated_at = ? WHERE id = ?').run(logoPublicUrl, now, company.id);
              company.logo_url = logoPublicUrl;
            }

            // Expiry date
            const expiryDate = new Date();
            expiryDate.setDate(expiryDate.getDate() + 30);
            const expiresAt = expiryDate.toISOString();

            // Format requirements
            let finalRequirements = (jobData.requirements || '').trim();
            if (jobData.benefits && !finalRequirements.toLowerCase().includes('benefit')) {
              finalRequirements += `\n\nBenefit & Fasilitas:\n${jobData.benefits}`;
            }
            if (jobData.contact_phone && !finalRequirements.includes(jobData.contact_phone)) {
              finalRequirements += `\n\nKontak Rekruter: ${jobData.contact_phone}`;
            }
            if (jobData.application_url && !finalRequirements.includes(jobData.application_url)) {
              finalRequirements += `\n\nLink Pendaftaran: ${jobData.application_url}`;
            }

            const jobId = crypto.randomUUID();
            db.prepare(`
              INSERT INTO job_listings (id, company_id, title, category, location_city, job_type, salary_min, salary_max, description, requirements, benefits, application_url, poster_url, quota, status, expires_at, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
            `).run(
              jobId,
              company.id,
              cleanJobTitle,
              jobData.category || 'Teknik & Rekayasa',
              jobData.location_city || 'Bandung / Cimahi',
              jobData.job_type || 'full-time',
              parseInt(jobData.salary_min || '0', 10) || 0,
              parseInt(jobData.salary_max || '0', 10) || 0,
              jobData.description || '',
              finalRequirements,
              jobData.benefits || '',
              jobData.application_url || '',
              posterPublicUrl,
              parseInt(jobData.quota || '1', 10) || 1,
              expiresAt,
              now,
              now
            );

            saveCheckpointImmediate(item.id, {
              job_id: jobId,
              title: cleanJobTitle,
              company: cleanCompName,
              isFolder: item.isFolder,
              processed_at: now,
              worker: workerId
            });

            totalSuccess++;
            workerStates[workerId].success++;
            process.stdout.write(`[W${String(workerId).padStart(2)}] OK: ${cleanCompName} - ${cleanJobTitle}\n`);
          }
        } else {
          // Failed
          totalFail++;
          workerStates[workerId].fail++;
          process.stdout.write(`[W${String(workerId).padStart(2)}] FAIL: ${msg.item?.name?.slice(0, 40)}: ${msg.error}\n`);
        }

        // Immediately dispatch the next task to this free worker
        dispatchNext(worker, workerId);
      } else if (msg.type === 'fatal_error') {
        console.error(`[W${workerId}] Fatal error:`, msg.error);
      }
    });

    worker.on('error', (err) => {
      console.error(`[W${workerId}] Worker crashed:`, err.message);
      activeWorkers--;
      workerStates[workerId].status = 'crashed';
      if (activeWorkers <= 0) onFinished();
    });

    worker.on('exit', (code) => {
      activeWorkers--;
      workerStates[workerId].status = 'exited';
      if (activeWorkers <= 0) onFinished();
    });

    workers.push(worker);
  }

  // Periodic console progress and status file update
  const progressInterval = setInterval(() => {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
    const totalProcessed = Object.keys(checkpointMap).length;
    const pct = ((totalProcessed / allQueueItems.length) * 100).toFixed(1);
    process.stdout.write(
      `\n[STATUS ${elapsed}s] DB Total: ${totalProcessed}/${allQueueItems.length} (${pct}%) | Active Queue: ${pendingQueue.length} | OK: ${totalSuccess} | Dupes: ${totalSkip} | Fail: ${totalFail} | Workers Active: ${activeWorkers}/${actualWorkers}\n`
    );
    flushCheckpoint();
    updateStatusFile();
  }, 20000);

  function onFinished() {
    clearInterval(progressInterval);
    clearInterval(checkpointInterval);
    flushCheckpoint();
    updateStatusFile();

    const elapsed = ((Date.now() - startTime) / 1000).toFixed(0);
    const totalProcessed = Object.keys(checkpointMap).length;

    console.log('\n==============================================================');
    console.log('  ALL WORKERS FINISHED!');
    console.log('==============================================================');
    console.log(`  Total Processed : ${totalProcessed}`);
    console.log(`  Batch Success   : ${totalSuccess}`);
    console.log(`  Duplicates      : ${totalSkip}`);
    console.log(`  Failed          : ${totalFail}`);
    console.log(`  Time Elapsed    : ${elapsed} seconds`);
    console.log('==============================================================\n');

    console.log('Syncing updated data to production server...');
    try {
      execSync('node scripts/sync-production-data.mjs', { stdio: 'inherit', cwd: PROJECT_ROOT });
      console.log('Sync to loxer.web.id complete!');
    } catch (err) {
      console.error('Production sync error:', err.message);
    }

    try { db.close(); } catch {}
    process.exit(0);
  }

  process.on('SIGINT', () => {
    console.log('\nReceived SIGINT. Flushing checkpoint and terminating workers...');
    clearInterval(progressInterval);
    clearInterval(checkpointInterval);
    flushCheckpoint();
    updateStatusFile();
    workers.forEach(w => { try { w.terminate(); } catch {} });
    try { db.close(); } catch {}
    process.exit(130);
  });

  process.on('SIGTERM', () => {
    flushCheckpoint();
    updateStatusFile();
    workers.forEach(w => { try { w.terminate(); } catch {} });
    try { db.close(); } catch {}
    process.exit(143);
  });
}
