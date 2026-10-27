import sys, os, json, base64, re, argparse
from PIL import Image, ImageFilter

ROUTER_BASE_URL = os.environ.get('VITE_9ROUTER_URL') or os.environ.get('ROUTER_BASE_URL') or 'http://192.168.1.14:20128/v1'
ROUTER_API_KEY = os.environ.get('VITE_9ROUTER_KEY') or os.environ.get('ROUTER_API_KEY') or 'sk-vrintex-2026-fixed'
PRIMARY_MODEL = os.environ.get('ROUTER_VISION_MODEL') or 'ag/gemini-3.8-flash-high'
FALLBACK_MODEL = 'gemini/gemini-3.8-flash'

def detect_contact_boxes_ai(image_path):
    """
    Use 9Router Gemini Vision to detect precise bounding boxes for sensitive contact text.
    Returns list of [ymin, xmin, ymax, xmax] in 0-1000 scale.
    """
    try:
        import requests
    except ImportError:
        return []

    try:
        with open(image_path, 'rb') as f:
            b64 = base64.b64encode(f.read()).decode('utf-8')
    except Exception as e:
        print(f"[detect_contact_boxes_ai] Failed to read image {image_path}: {e}")
        return []

    prompt = """Analyze this job poster image and detect all sensitive contact information text that must be censored for privacy.
This includes:
- Email addresses (e.g. hrddillcoofficial@gmail.com, name@domain.com)
- Phone numbers or WhatsApp numbers (e.g. 08..., +62...)
- External application URLs/links or websites (e.g. bit.ly/..., https://..., bit.ly, forms.gle, etc.)
- Specific contact values/application subject codes (e.g. Content Creator_Nama)
- Social media contact accounts/handles (e.g. @dillco.group)

CRITICAL INSTRUCTION:
Return ONLY the bounding boxes around the SENSITIVE TEXT VALUE itself.
Do NOT include labels such as 'Email :', 'Subject :', 'Atau melalui link :', 'APPLY NOW!', 'Follow Instagram:', 'Office:'.
The bounding box must be tight around the sensitive text only.

Return a JSON array of objects:
[
  {
    "text": "the extracted text",
    "type": "email | phone | url | contact_subject | social",
    "box_2d": [ymin, xmin, ymax, xmax]
  }
]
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
            resp = requests.post(endpoint, headers=headers, json=payload, timeout=45)
            if resp.status_code != 200:
                continue

            text = resp.text
            # Extract content from SSE stream or JSON
            full_content = ''
            if 'data:' in text:
                chunks = re.findall(r'data: (\{.*\})', text)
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

            # Clean JSON fences
            cleaned = full_content.strip()
            if cleaned.startswith('```json'):
                cleaned = cleaned[7:]
            elif cleaned.startswith('```'):
                cleaned = cleaned[3:]
            if cleaned.endswith('```'):
                cleaned = cleaned[:-3]
            cleaned = cleaned.strip()

            start_idx = cleaned.find('[')
            end_idx = cleaned.rfind(']')
            if start_idx != -1 and end_idx != -1 and end_idx > start_idx:
                cleaned = cleaned[start_idx:end_idx + 1]

            parsed = json.loads(cleaned)
            boxes = []
            if isinstance(parsed, list):
                for item in parsed:
                    if isinstance(item, dict) and 'box_2d' in item:
                        b = item['box_2d']
                        if isinstance(b, list) and len(b) == 4:
                            boxes.append(b)
                    elif isinstance(item, list) and len(item) == 4:
                        boxes.append(item)
            if boxes:
                return boxes
        except Exception as e:
            continue

    return []

def censor_poster(image_path, contact_boxes=None, radius=None):
    """
    LOXER Smart Contact Privacy Protection - Precision Text-Only Sensor
    Blurs ONLY the contact text elements (email, phone, WA, application links, subject codes, handles)
    while preserving the surrounding layout, graphics, qualifications, and labels.
    """
    if not os.path.exists(image_path):
        return False

    try:
        img = Image.open(image_path).convert('RGB')
    except Exception as e:
        print(f"Failed to open image {image_path}: {e}")
        return False

    w, h = img.size
    if w <= 0 or h <= 0:
        return False

    # Standardize contact boxes
    boxes = []
    if contact_boxes:
        if isinstance(contact_boxes, str):
            try:
                parsed = json.loads(contact_boxes)
                if isinstance(parsed, list):
                    for item in parsed:
                        if isinstance(item, dict) and 'box_2d' in item:
                            boxes.append(item['box_2d'])
                        elif isinstance(item, list) and len(item) == 4:
                            boxes.append(item)
            except Exception as e:
                print(f"Failed to parse contact_boxes string: {e}")
        elif isinstance(contact_boxes, list):
            for item in contact_boxes:
                if isinstance(item, dict) and 'box_2d' in item:
                    boxes.append(item['box_2d'])
                elif isinstance(item, list) and len(item) == 4:
                    boxes.append(item)

    # If no boxes provided, call AI Vision to detect them
    if not boxes:
        boxes = detect_contact_boxes_ai(image_path)

    if not boxes:
        # No contact boxes detected; preserve original image without blind blur
        return True

    # Adaptive blur radius based on image dimensions
    blur_radius = radius or max(6, int(min(w, h) * 0.008))
    pad_x = max(2, int(w * 0.003))
    pad_y = max(1, int(h * 0.002))

    for box in boxes:
        try:
            ymin, xmin, ymax, xmax = [float(coord) for coord in box]
        except Exception:
            continue

        # Scale 0-1000 to pixel coordinates
        x1 = int(xmin * w / 1000.0)
        y1 = int(ymin * h / 1000.0)
        x2 = int(xmax * w / 1000.0)
        y2 = int(ymax * h / 1000.0)

        # Enforce ordering
        if x1 > x2: x1, x2 = x2, x1
        if y1 > y2: y1, y2 = y2, y1

        px1 = max(0, x1 - pad_x)
        py1 = max(0, y1 - pad_y)
        px2 = min(w, x2 + pad_x)
        py2 = min(h, y2 + pad_y)

        box_w = px2 - px1
        box_h = py2 - py1

        # Skip degenerate boxes
        if box_w < 4 or box_h < 4:
            continue

        crop_box = (px1, py1, px2, py2)
        crop_area = img.crop(crop_box)

        # High-privacy Gaussian blur
        blurred = crop_area.filter(ImageFilter.GaussianBlur(radius=blur_radius))
        img.paste(blurred, crop_box)

    img.save(image_path, 'JPEG', quality=95)
    return True

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description="LOXER Precision Text-Only Contact Censor")
    parser.add_argument("image_path", help="Path to poster image file")
    parser.add_argument("--boxes", help="JSON array of normalized contact bounding boxes", default=None)
    parser.add_argument("--radius", type=int, help="Blur radius override", default=None)

    args = parser.parse_args()
    success = censor_poster(args.image_path, contact_boxes=args.boxes, radius=args.radius)
    sys.exit(0 if success else 1)
