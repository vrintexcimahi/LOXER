import os, sys, sqlite3, json, re, time, argparse
from PIL import Image, ImageFilter

if sys.platform == 'win32':
    try:
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stderr.reconfigure(encoding='utf-8')
    except Exception:
        pass

# Add scripts directory to sys.path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from censor_single_poster import detect_ai_features, crop_and_save_logo, censor_poster

def slugify(text):
    text = text.lower()
    text = re.sub(r'[^a-z0-9]+', '-', text).strip('-')
    return text or f"comp-{int(time.time())}"

def process_retroactive(db_path='data/loxer.db', root_dir='.', limit=50, force=False):
    db = sqlite3.connect(db_path)
    cur = db.cursor()

    cur.execute("""
        SELECT j.id, j.title, j.poster_url, c.id, c.name, c.logo_url
        FROM job_listings j
        JOIN companies c ON j.company_id = c.id
        WHERE j.poster_url IS NOT NULL AND j.poster_url != ''
        ORDER BY j.created_at DESC
        LIMIT ?
    """, (limit,))

    jobs = cur.fetchall()
    print(f"Loaded {len(jobs)} jobs to inspect for barcode sensor & company logo extraction...")

    updated_logos = 0
    updated_censors = 0

    for idx, (job_id, title, poster_url, comp_id, comp_name, logo_url) in enumerate(jobs):
        rel_poster = poster_url.lstrip('/')
        poster_full_path = os.path.join(root_dir, 'public', rel_poster)

        if not os.path.exists(poster_full_path):
            # Try without 'public' prefix
            poster_full_path = os.path.join(root_dir, rel_poster)

        if not os.path.exists(poster_full_path):
            continue

        slug = slugify(comp_name)
        comp_logo_rel = f"/uploads/companies/{slug}.png"
        comp_logo_full = os.path.join(root_dir, 'public', 'uploads', 'companies', f"{slug}.png")

        has_logo = bool(logo_url and logo_url.strip() and os.path.exists(os.path.join(root_dir, 'public', logo_url.lstrip('/'))))

        print(f"[{idx+1}/{len(jobs)}] Checking: {title} | {comp_name}...")

        # Detect features via Gemini 3.8 Flash High
        ai_res = detect_ai_features(poster_full_path)
        censor_boxes = ai_res.get("censor_boxes", [])
        logo_box = ai_res.get("logo_box")

        qr_count = sum(1 for b in censor_boxes if isinstance(b, dict) and b.get('type') in ['qr_code', 'barcode'])
        print(f"    AI Detected: {len(censor_boxes)} censor boxes ({qr_count} QR/Barcodes), Logo box: {logo_box}")

        # GLOBAL LOGIC: Authentic logo detected on poster ALWAYS updates company logo
        saved_new_logo = False
        if logo_box:
            try:
                img = Image.open(poster_full_path).convert('RGB')
                if crop_and_save_logo(img, logo_box, comp_logo_full):
                    cur.execute("UPDATE companies SET logo_url = ?, updated_at = datetime('now') WHERE id = ?", (comp_logo_rel, comp_id))
                    db.commit()
                    updated_logos += 1
                    saved_new_logo = True
                    print(f"    ✅ Ekstrak & pasang logo resmi perusahaan: {comp_logo_rel}")
            except Exception as e:
                print(f"    ⚠️ Gagal ekstrak logo: {e}")

        # Apply strong sensor to QR code and contact boxes
        if censor_boxes:
            res_censor = censor_poster(poster_full_path, contact_boxes=censor_boxes)
            if res_censor.get('success'):
                updated_censors += 1
                print(f"    🔒 Berhasil sensor {res_censor.get('censored_count')} area kontak/barcode pada poster.")

    db.commit()
    cur.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    db.close()

    print(f"\n==========================================")
    print(f"SELESAI RETROFIT:")
    print(f"- Logo perusahaan berhasil dipasang: {updated_logos}")
    print(f"- Poster berhasil diperkuat sensor: {updated_censors}")
    print(f"==========================================")

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description="Retroactive contact censor & company logo extraction")
    parser.add_argument("--db", default="data/loxer.db", help="Path to loxer.db")
    parser.add_argument("--root", default=".", help="Root directory of LOXER project")
    parser.add_argument("--limit", type=int, default=30, help="Number of recent jobs to inspect")
    parser.add_argument("--force", action="store_true", help="Force re-extract even if logo exists")

    args = parser.parse_args()
    process_retroactive(db_path=args.db, root_dir=args.root, limit=args.limit, force=args.force)
