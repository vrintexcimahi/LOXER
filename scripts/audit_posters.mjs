import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const POSTERS_SRC_DIR = 'C:\\Users\\SERVER PC\\Pictures\\POSTER_IKLAN_LOKER';
const MULTI_POSISI_DIR = path.join(POSTERS_SRC_DIR, 'IKLAN_MULTI_POSISI');
const CHECKPOINT_PATH = 'data/smart_add_checkpoint.json';
const POSTERS_DEST_DIR = 'public/uploads/posters';
const DB_PATH = 'data/loxer.db';

// 1. Source items
const sourceItems = [];
if (fs.existsSync(MULTI_POSISI_DIR)) {
  const multiEntries = fs.readdirSync(MULTI_POSISI_DIR, { withFileTypes: true });
  for (const entry of multiEntries) {
    if (entry.isDirectory()) {
      sourceItems.push({ id: `[FOLDER] ${entry.name}`, name: entry.name, type: 'folder' });
    }
  }
}
const rootEntries = fs.readdirSync(POSTERS_SRC_DIR, { withFileTypes: true });
for (const entry of rootEntries) {
  if (entry.isFile() && /\.(jpg|jpeg|png)$/i.test(entry.name)) {
    sourceItems.push({ id: entry.name, name: entry.name, type: 'single' });
  }
}

// 2. Checkpoint
let chk = {};
if (fs.existsSync(CHECKPOINT_PATH)) {
  chk = JSON.parse(fs.readFileSync(CHECKPOINT_PATH, 'utf8'));
}

// 3. Unprocessed check
const unprocessed = sourceItems.filter(item => !chk[item.id] && !chk[item.name]);

// Categorize checkpoint
let chkSuccess = 0;
let chkDuplicates = 0;
let chkOther = 0;
for (const [k, v] of Object.entries(chk)) {
  if (v.status === 'duplicate_skipped') {
    chkDuplicates++;
  } else if (v.job_id) {
    chkSuccess++;
  } else {
    chkOther++;
  }
}

// 4. DB
const db = new DatabaseSync(DB_PATH);
const totalJobs = db.prepare('SELECT count(*) as c FROM job_listings').get().c;
const jobsWithPoster = db.prepare("SELECT count(*) as c FROM job_listings WHERE poster_url IS NOT NULL AND poster_url != ''").get().c;
const totalCompanies = db.prepare('SELECT count(*) as c FROM companies').get().c;

// 5. Dest poster files
const destFiles = fs.existsSync(POSTERS_DEST_DIR) ? fs.readdirSync(POSTERS_DEST_DIR).length : 0;

console.log('=== AUDIT POSTER SOURCE & CHECKPOINT ===');
console.log('Total Source Items       :', sourceItems.length);
console.log('  - Single Image Files   :', sourceItems.filter(i => i.type === 'single').length);
console.log('  - Multi-Posisi Folders :', sourceItems.filter(i => i.type === 'folder').length);
console.log('Total Items in Checkpoint:', Object.keys(chk).length);
console.log('  - Success published    :', chkSuccess);
console.log('  - Duplicates (skipped) :', chkDuplicates);
console.log('  - Other/Failed         :', chkOther);
console.log('Unprocessed / Remaining  :', unprocessed.length);

if (unprocessed.length > 0) {
  console.log('Sample unprocessed:', unprocessed.slice(0, 10));
}

console.log('');
console.log('=== LOCAL DATABASE & UPLOAD STORAGE ===');
console.log('Total Job Listings in DB :', totalJobs);
console.log('Jobs with Poster URL     :', jobsWithPoster);
console.log('Total Companies in DB    :', totalCompanies);
console.log('Poster Files in Uploads  :', destFiles);
