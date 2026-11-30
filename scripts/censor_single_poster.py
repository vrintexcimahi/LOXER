import sys, os, json, base64, re, argparse, io
from PIL import Image, ImageFilter

ROUTER_BASE_URL = (os.environ.get('VITE_9ROUTER_URL') or os.environ.get('ROUTER_BASE_URL') or '').strip()
ROUTER_API_KEY = (os.environ.get('VITE_9ROUTER_KEY') or os.environ.get('ROUTER_API_KEY') or '').strip()
PRIMARY_MODEL = os.environ.get('ROUTER_VISION_MODEL') or 'ag/gemini-3.8-flash-high'
FALLBACK_MODEL = 'gemini/gemini-3.8-flash'

def prepare_image_b64(image_path, max_dim=1024):
    """
    Open image, resize to max_dim to reduce payload size and prevent 9Router timeouts,
    and return base64 encoded JPEG.
    """
    with Image.open(image_path) as img:
        img = img.convert('RGB')
        w, h = img.size
        if max(w, h) > max_dim:
            if w > h:
                new_w = max_dim
                new_h = int(h * (max_dim / w))
            else:
                new_h = max_dim
                new_w = int(w * (max_dim / h))
            img = img.resize((new_w, new_h), Image.Resampling.LANCZOS)
        
        buf = io.BytesIO()
        img.save(buf, format='JPEG', quality=85)
        return base64.b64encode(buf.getvalue()).decode('utf-8')

def detect_ai_features(image_path):
    """
    Use 9Router Gemini Vision to detect:
    1. Sensitive contact information and QR/Barcodes that must be censored.
    2. Company brandmark / logo bounding box for company profile.
    Returns: { "censor_boxes": [...], "logo_box": [...] or None }
    """
    if not ROUTER_BASE_URL or not ROUTER_API_KEY:
        return {"censor_boxes": [], "logo_box": None}

    try:
        import requests
    except ImportError:
        return {"censor_boxes": [], "logo_box": None}

    try:
        b64 = prepare_image_b64(image_path, max_dim=1024)
    except Exception as e:
        print(f"[detect_ai_features] Failed to prepare image {image_path}: {e}", file=sys.stderr)
        return {"censor_boxes": [], "logo_box": None}

    prompt = """Analyze this job poster image and detect:
1. SENSITIVE CONTACT INFORMATION & APPLICATION BARCODES/QR CODES to be CENSORED:
   - Email addresses (e.g. name@domain.com)
   - Phone numbers or WhatsApp numbers (e.g. 08..., +62...)
   - External application URLs/links or websites (e.g. bit.ly/..., forms.gle/..., website link)
   - Application subject codes / specific contact values
   - Social media contact accounts/handles (e.g. @company, Instagram handle)
   - QR Codes and Barcodes (any 2D QR matrix, barcode, or scan box for job applications / registration)

2. COMPANY LOGO / BRANDMARK:
   - The bounding box [ymin, xmin, ymax, xmax] of the official company/store/brand logo or emblem (typically located in the header, top-left, top-right, or top-center of the poster).
   - If no company logo is present or cannot be determined, set logo_box to null.

CRITICAL INSTRUCTIONS:
- For text contacts, the bounding box must be tight around the sensitive text only. Do NOT include labels like 'Email:', 'WhatsApp:', 'Apply Now!'.
- For QR Codes / Barcodes, include the entire square barcode matrix.

Return a JSON object:
{
  "censor_boxes": [
    {
      "type": "email | phone | url | contact_subject | social | qr_code | barcode",
      "text_or_desc": "extracted text or description",
      "box_2d": [ymin, xmin, ymax, xmax]
    }
  ],
  "logo_box": [ymin, xmin, ymax, xmax]
}
Scale of box_2d: normalized coordinates 0-1000 where [0,0,1000,1000] is the whole image.
Return ONLY valid JSON.
"""

    endpoint = f"{ROUTER_BASE_URL.rstrip('/')}/chat/completions"
    headers = {
        'Content-Type': 'application/json',
        'Authorization': f'Bearer {ROUTER_API_KEY}'
    }

    candidate_models = [PRIMARY_MODEL, FALLBACK_MODEL]

    for model in candidate_models:
        payload = {
            'model': model,
            'messages': [
                {
                    'role': 'user',
                    'content': [
                        {'type': 'text', 'text': prompt},
                        {'type': 'image_url', 'image_url': {'url': f'data:image/jpeg;base64,{b64}'}}
                    ]
                }
            ],
            'temperature': 0.1
        }

        try:
            resp = requests.post(endpoint, headers=headers, json=payload, timeout=60)
            if resp.status_code != 200:
                continue

            text = resp.text
            full_content = ''
            if 'data:' in text:
                chunks = re.findall(r'data:\s*(\{.*\})', text)
                for c in chunks:
                    try:
                        j = json.loads(c)
                        full_content += j['choices'][0]['delta'].get('content', '')
                    except:
                        pass
            if not full_content:
                try:
                    data = resp.json()
                    full_content = data['choices'][0]['message']['content']
                except:
                    full_content = text

            cleaned = full_content.strip()
            if cleaned.startswith('```json'):
                cleaned = cleaned[7:]
            elif cleaned.startswith('```'):
                cleaned = cleaned[3:]
            if cleaned.endswith('```'):
                cleaned = cleaned[:-3]
            cleaned = cleaned.strip()

            start_idx = cleaned.find('{')
            end_idx = cleaned.rfind('}')
            if start_idx != -1 and end_idx != -1 and end_idx > start_idx:
                cleaned = cleaned[start_idx:end_idx + 1]

            parsed = json.loads(cleaned)
            censor_boxes = []
            if isinstance(parsed.get('censor_boxes'), list):
                censor_boxes = parsed['censor_boxes']
            elif isinstance(parsed, list):
                censor_boxes = parsed

            logo_box = parsed.get('logo_box')
            if not (isinstance(logo_box, list) and len(logo_box) == 4):
                logo_box = None

            return {"censor_boxes": censor_boxes, "logo_box": logo_box}
        except Exception as e:
            continue

    return {"censor_boxes": [], "logo_box": None}

def make_square_logo(crop_img, padding_ratio=0.08):
    w, h = crop_img.size
    max_side = max(w, h)
    pad = int(max_side * padding_ratio)
    new_size = max_side + (pad * 2)

    # Sample corners to get background color
    corners = [
        crop_img.getpixel((0, 0)),
        crop_img.getpixel((w - 1, 0)),
        crop_img.getpixel((0, h - 1)),
        crop_img.getpixel((w - 1, h - 1))
    ]
    r = int(sum(c[0] for c in corners) / 4)
    g = int(sum(c[1] for c in corners) / 4)
    b = int(sum(c[2] for c in corners) / 4)
    bg_color = (r, g, b)

    square_img = Image.new('RGB', (new_size, new_size), bg_color)
    paste_x = (new_size - w) // 2
    paste_y = (new_size - h) // 2
    square_img.paste(crop_img, (paste_x, paste_y))
    return square_img

def crop_and_save_logo(img, logo_box, output_path):
    w, h = img.size
    try:
        ymin, xmin, ymax, xmax = [float(c) for c in logo_box]
    except Exception:
        return False

    x1 = int(xmin * w / 1000.0)
    y1 = int(ymin * h / 1000.0)
    x2 = int(xmax * w / 1000.0)
    y2 = int(ymax * h / 1000.0)
    if x1 > x2: x1, x2 = x2, x1
    if y1 > y2: y1, y2 = y2, y1

    bw = x2 - x1
    bh = y2 - y1
    if bw < 10 or bh < 10:
        return False

    pad_x = int(bw * 0.05)
    pad_y = int(bh * 0.05)
    px1 = max(0, x1 - pad_x)
    py1 = max(0, y1 - pad_y)
    px2 = min(w, x2 + pad_x)
    py2 = min(h, y2 + pad_y)

    cropped = img.crop((px1, py1, px2, py2))
    square_logo = make_square_logo(cropped, padding_ratio=0.08)
    square_logo = square_logo.resize((256, 256), Image.Resampling.LANCZOS)
    
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    square_logo.save(output_path, 'PNG', quality=95)
    return True

def censor_poster(image_path, contact_boxes=None, logo_box=None, save_logo_path=None, radius=None):
    """
    LOXER Precision Privacy Protection:
    1. Blurs contact text elements (email, phone, WA, links, handles).
    2. Strongly censors QR codes & barcodes (pixelate + heavy Gaussian blur).
    3. Crops and saves company logo if logo_box and save_logo_path are specified.
    """
    if not os.path.exists(image_path):
        return {"success": False, "error": f"Image file not found: {image_path}"}

    try:
        img = Image.open(image_path).convert('RGB')
    except Exception as e:
        return {"success": False, "error": f"Failed to open image: {e}"}

    w, h = img.size
    if w <= 0 or h <= 0:
        return {"success": False, "error": "Invalid image dimensions"}

    raw_boxes = []
    provided_boxes = False

    if contact_boxes is not None:
        provided_boxes = True
        if isinstance(contact_boxes, str):
            try:
                parsed = json.loads(contact_boxes)
                if isinstance(parsed, list):
                    raw_boxes = parsed
            except Exception as e:
                print(f"[censor_poster] Failed to parse contact_boxes string: {e}", file=sys.stderr)
        elif isinstance(contact_boxes, list):
            raw_boxes = contact_boxes

    # Parse logo_box if passed as string
    parsed_logo_box = None
    if logo_box is not None:
        if isinstance(logo_box, str):
            try:
                parsed_logo_box = json.loads(logo_box)
            except Exception:
                parsed_logo_box = None
        elif isinstance(logo_box, list):
            parsed_logo_box = logo_box

    # If no contact boxes were provided, call AI Vision to detect both contacts & logo
    if not raw_boxes and not provided_boxes:
        ai_res = detect_ai_features(image_path)
        raw_boxes = ai_res.get("censor_boxes", [])
        if not parsed_logo_box and ai_res.get("logo_box"):
            parsed_logo_box = ai_res.get("logo_box")

    # Crop and save logo BEFORE blurring the poster
    logo_saved = False
    if save_logo_path and parsed_logo_box:
        logo_saved = crop_and_save_logo(img, parsed_logo_box, save_logo_path)

    # Standardize boxes for censoring
    censor_items = []
    for item in raw_boxes:
        if isinstance(item, dict) and 'box_2d' in item:
            b = item['box_2d']
            t = item.get('type', 'text').lower()
            if isinstance(b, list) and len(b) == 4:
                censor_items.append({'box': b, 'type': t})
        elif isinstance(item, list) and len(item) == 4:
            censor_items.append({'box': item, 'type': 'unknown'})

    if not censor_items:
        # If logo was saved, we still succeeded
        return {"success": True, "censored_count": 0, "logo_saved": save_logo_path if logo_saved else None}

    blur_radius = radius or max(6, int(min(w, h) * 0.008))
    pad_x = max(2, int(w * 0.003))
    pad_y = max(1, int(h * 0.002))

    for entry in censor_items:
        box = entry['box']
        box_type = entry['type']
        try:
            ymin, xmin, ymax, xmax = [float(coord) for coord in box]
        except Exception:
            continue

        x1 = int(xmin * w / 1000.0)
        y1 = int(ymin * h / 1000.0)
        x2 = int(xmax * w / 1000.0)
        y2 = int(ymax * h / 1000.0)

        if x1 > x2: x1, x2 = x2, x1
        if y1 > y2: y1, y2 = y2, y1

        bw = x2 - x1
        bh = y2 - y1

        # Determine if this is a QR Code / Barcode:
        # Either explicitly typed as 'qr_code'/'barcode', or aspect ratio between 0.75-1.33 with min size > 35px
        is_qr = (box_type in ['qr_code', 'barcode']) or (bw >= 35 and bh >= 35 and 0.75 <= (bw / max(1, bh)) <= 1.33 and ('qr' in box_type or bw > 60))

        if is_qr:
            # QR codes require a stronger sensor and larger margin padding to cover quiet zone
            qr_pad_x = max(4, int(bw * 0.05))
            qr_pad_y = max(4, int(bh * 0.05))
            px1 = max(0, x1 - qr_pad_x)
            py1 = max(0, y1 - qr_pad_y)
            px2 = min(w, x2 + qr_pad_x)
            py2 = min(h, y2 + qr_pad_y)

            crop_box = (px1, py1, px2, py2)
            crop_area = img.crop(crop_box)
            cw, ch = crop_area.size
            if cw < 4 or ch < 4:
                continue

            # Heavy pixelation + Gaussian Blur
            tiny = crop_area.resize((max(4, cw // 14), max(4, ch // 14)), Image.Resampling.BILINEAR)
            pixelated = tiny.resize((cw, ch), Image.Resampling.NEAREST)
            blurred = pixelated.filter(ImageFilter.GaussianBlur(radius=max(10, int(min(cw, ch) * 0.16))))
            img.paste(blurred, crop_box)
        else:
            # Standard high-privacy blur for sensitive text
            px1 = max(0, x1 - pad_x)
            py1 = max(0, y1 - pad_y)
            px2 = min(w, x2 + pad_x)
            py2 = min(h, y2 + pad_y)

            crop_box = (px1, py1, px2, py2)
            crop_area = img.crop(crop_box)
            cw, ch = crop_area.size
            if cw < 4 or ch < 4:
                continue

            blurred = crop_area.filter(ImageFilter.GaussianBlur(radius=blur_radius))
            img.paste(blurred, crop_box)

    img.save(image_path, 'JPEG', quality=95)
    return {
        "success": True,
        "censored_count": len(censor_items),
        "logo_saved": save_logo_path if logo_saved else None
    }

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description="LOXER Precision Text & Barcode Sensor with Logo Extraction")
    parser.add_argument("image_path", help="Path to poster image file")
    parser.add_argument("--boxes", help="JSON array of normalized contact bounding boxes", default=None)
    parser.add_argument("--logo-box", help="JSON array of logo bounding box [ymin, xmin, ymax, xmax]", default=None)
    parser.add_argument("--save-logo", help="Destination path for cropped company logo", default=None)
    parser.add_argument("--radius", type=int, help="Blur radius override", default=None)
    parser.add_argument("--json", action="store_true", help="Output JSON result", default=False)

    args = parser.parse_args()
    res = censor_poster(
        args.image_path,
        contact_boxes=args.boxes,
        logo_box=args.logo_box,
        save_logo_path=args.save_logo,
        radius=args.radius
    )
    if args.json:
        print(json.dumps(res))
    else:
        if res.get('success'):
            print(f"Censored {res.get('censored_count', 0)} boxes. Logo: {res.get('logo_saved')}")
        else:
            print(f"Error: {res.get('error')}", file=sys.stderr)
            sys.exit(1)
