#!/usr/bin/env python3
"""
Local PaddleOCR invoice parsing server for Vyapar Sathi.
Listens on http://127.0.0.1:8765 and parses uploaded images/PDFs locally
with zero cloud network calls.
"""

import base64
import csv
import io
import json
import math
import os
import re
import threading
import xml.etree.ElementTree as ET
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import numpy as np
from PIL import Image, ImageEnhance, ImageOps

try:
    import pypdfium2 as pdfium
except ImportError:
    pdfium = None

try:
    import fitz  # PyMuPDF fallback if installed
except ImportError:
    fitz = None

try:
    from paddleocr import PaddleOCR
except ImportError as exc:
    raise SystemExit(
        "paddleocr is not installed. Run: pip install -r ocr/requirements.txt"
    ) from exc

HOST = os.environ.get("PADDLE_OCR_HOST", "127.0.0.1")
PORT = int(os.environ.get("PADDLE_OCR_PORT", "8765"))

_OCR_LOCK = threading.Lock()
_OCR_ENGINE = None

GSTIN_RE = re.compile(r"\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b", re.I)
DATE_RE = re.compile(
    r"\b(\d{1,2}[-/.\s](?:\d{1,2}|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[-/.\s]\d{2,4}|\d{4}[-/]\d{1,2}[-/]\d{1,2})\b",
    re.I,
)
MONTH_MAP = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "sept": 9, "oct": 10, "nov": 11, "dec": 12,
}


def get_ocr():
    global _OCR_ENGINE
    if _OCR_ENGINE is None:
        try:
            _OCR_ENGINE = PaddleOCR(use_angle_cls=True, lang="en", show_log=False)
        except (TypeError, ValueError):
            # PaddleOCR 3.x removed show_log and renamed use_angle_cls -> use_textline_orientation
            try:
                _OCR_ENGINE = PaddleOCR(use_textline_orientation=True, lang="en")
            except (TypeError, ValueError):
                _OCR_ENGINE = PaddleOCR(lang="en")
    return _OCR_ENGINE


def _prepare_pil(img: Image.Image) -> Image.Image:
    img = ImageOps.exif_transpose(img)
    if img.mode in ("RGBA", "LA") or (img.mode == "P" and "transparency" in img.info):
        bg = Image.new("RGB", img.size, (255, 255, 255))
        rgba = img.convert("RGBA")
        bg.paste(rgba, mask=rgba.split()[3])
        img = bg
    else:
        img = img.convert("RGB")
    w, h = img.size
    if w < 1800:
        scale = min(3.2, 1800.0 / max(1, w))
        img = img.resize((int(w * scale), int(h * scale)), Image.Resampling.LANCZOS)
    elif max(w, h) > 2600:
        scale = 2600.0 / float(max(w, h))
        img = img.resize((int(w * scale), int(h * scale)), Image.Resampling.LANCZOS)
    img = ImageOps.autocontrast(img, cutoff=1)
    img = ImageEnhance.Contrast(img).enhance(1.18)
    img = ImageEnhance.Sharpness(img).enhance(1.25)
    # Pad edges so text touching borders/frames still triggers PaddleOCR text detection
    img = ImageOps.expand(img, border=40, fill=(255, 255, 255))
    return img


def preprocess_pil_for_ocr(img: Image.Image) -> np.ndarray:
    prepared = _prepare_pil(img)
    # Convert RGB -> BGR expected by OpenCV/PaddleOCR kernels
    return np.array(prepared)[:, :, ::-1].copy()


def _extract_xlsx_lines(raw: bytes):
    lines = []
    try:
        import openpyxl  # optional if user installed it for legacy/complex files
        wb = openpyxl.load_workbook(io.BytesIO(raw), data_only=True)
        for ws in wb.worksheets:
            for row in ws.iter_rows(values_only=True):
                vals = [str(v).strip() for v in row if v is not None and str(v).strip() != ""]
                if vals:
                    lines.append("  ".join(vals))
        if lines:
            return lines
    except Exception:
        pass

    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        shared = []
        if "xl/sharedStrings.xml" in zf.namelist():
            root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in root.iter():
                if si.tag.endswith("}si") or si.tag == "si":
                    txt = "".join(t.text or "" for t in si.iter() if t.tag.endswith("}t") or t.tag == "t")
                    shared.append(txt)
        sheets = sorted(n for n in zf.namelist() if re.match(r"xl/worksheets/sheet\d+\.xml$", n))
        for s_name in sheets:
            root = ET.fromstring(zf.read(s_name))
            for row_el in root.iter():
                if not (row_el.tag.endswith("}row") or row_el.tag == "row"):
                    continue
                row_vals = []
                for cell in row_el:
                    ctype = cell.attrib.get("t", "")
                    val_text = ""
                    for child in cell:
                        if child.tag.endswith("}v") or child.tag == "v":
                            val_text = child.text or ""
                        elif child.tag.endswith("}is") or child.tag == "is":
                            val_text = "".join(t.text or "" for t in child.iter() if t.tag.endswith("}t") or t.tag == "t")
                    if ctype == "s" and val_text.isdigit() and int(val_text) < len(shared):
                        val_text = shared[int(val_text)]
                    val_text = val_text.strip()
                    if val_text:
                        row_vals.append(val_text)
                if row_vals:
                    lines.append("  ".join(row_vals))
    return lines


def _extract_docx_lines(raw: bytes):
    lines = []
    with zipfile.ZipFile(io.BytesIO(raw)) as zf:
        if "word/document.xml" not in zf.namelist():
            return lines
        root = ET.fromstring(zf.read("word/document.xml"))
        for el in root.iter():
            tag = el.tag.split("}")[-1]
            if tag == "tr":
                cells = []
                for tc in el:
                    if tc.tag.split("}")[-1] == "tc":
                        txt = "".join(t.text or "" for t in tc.iter() if t.tag.split("}")[-1] == "t").strip()
                        if txt:
                            cells.append(txt)
                if cells:
                    lines.append("  ".join(cells))
            elif tag == "p":
                txt = "".join(t.text or "" for t in el.iter() if t.tag.split("}")[-1] == "t").strip()
                if txt and (not lines or txt not in lines[-1]):
                    lines.append(txt)
    return lines


def extract_document_lines(name: str, mime_type: str, data_b64: str):
    if "," in data_b64 and data_b64.startswith("data:"):
        data_b64 = data_b64.split(",", 1)[1]
    raw = base64.b64decode(data_b64)
    low_name = (name or "").lower()
    low_mime = (mime_type or "").lower()

    if low_name.endswith((".xlsx", ".xlsm")) or "spreadsheetml" in low_mime:
        return _extract_xlsx_lines(raw)

    if low_name.endswith((".csv", ".tsv")) or "csv" in low_mime or "tab-separated" in low_mime:
        text = raw.decode("utf-8-sig", errors="replace")
        delim = "\t" if low_name.endswith(".tsv") else ","
        out = []
        for row in csv.reader(io.StringIO(text), delimiter=delim):
            cells = [c.strip() for c in row if c and c.strip()]
            if cells:
                out.append("  ".join(cells))
        return out

    if low_name.endswith(".docx") or "wordprocessingml" in low_mime:
        return _extract_docx_lines(raw)

    if low_name.endswith((".txt", ".json", ".xml", ".html", ".htm", ".md")) or low_mime.startswith("text/") or "json" in low_mime:
        text = raw.decode("utf-8-sig", errors="replace")
        if low_name.endswith((".html", ".htm", ".xml")):
            text = re.sub(r"<[^>]+>", " ", text)
        return [ln.strip() for ln in text.splitlines() if ln.strip()]

    is_pdf = "pdf" in low_mime or low_name.endswith(".pdf")
    if not is_pdf:
        return run_paddle_best_orientation(Image.open(io.BytesIO(raw)))

    # PDF: try embedded text first; run PaddleOCR on rendered pages if scanned
    lines = []
    if fitz is not None:
        doc = fitz.open(stream=raw, filetype="pdf")
        for page in doc:
            txt = (page.get_text("text") or "").strip()
            if len(txt) >= 40:
                lines.extend(ln.strip() for ln in txt.splitlines() if ln.strip())
            else:
                pix = page.get_pixmap(dpi=240, alpha=False)
                lines.extend(run_paddle_best_orientation(Image.open(io.BytesIO(pix.tobytes("png")))))
        return lines

    if pdfium is not None:
        doc = pdfium.PdfDocument(raw)
        for idx in range(len(doc)):
            page = doc[idx]
            txt = ""
            try:
                txt = (page.get_textpage().get_text_range() or "").strip()
            except Exception:
                txt = ""
            if len(txt) >= 40:
                lines.extend(ln.strip() for ln in txt.splitlines() if ln.strip())
            else:
                bitmap = page.render(scale=2.5)
                lines.extend(run_paddle_best_orientation(bitmap.to_pil()))
        return lines

    raise RuntimeError(
        "PDF uploaded but neither pypdfium2 nor PyMuPDF is installed. Run: pip install pypdfium2"
    )


def _score_boxes_and_lines(boxes):
    lines = cluster_lines(boxes)
    if not lines:
        return -1, lines
    joined = "\n".join(lines)
    words = re.findall(r"[A-Za-z0-9]{2,}", joined)
    kw_hits = len(re.findall(r"\b(?:tax|invoice|gstin|total|amount|qty|rate|hsn|date|bill|buyer|seller|cgst|sgst|igst|irn)\b", joined, re.I))
    garbage = len(re.findall(r"[\\|{}\[\]]", joined))
    score = len(words) * 2 + kw_hits * 15 - garbage * 2
    return score, lines


def run_paddle_best_orientation(pil_img: Image.Image):
    prepared = _prepare_pil(pil_img)
    best_boxes = run_paddle_on_image(np.array(prepared)[:, :, ::-1].copy())
    best_score, best_lines = _score_boxes_and_lines(best_boxes)

    # Retry rotated versions only when 0-deg extraction looks incomplete/garbled (e.g., sideways phone photo)
    joined = "\n".join(best_lines)
    looks_incomplete = len(best_lines) < 10 or (not GSTIN_RE.search(joined) and best_score < 60)
    if looks_incomplete:
        for angle in (90, 270, 180):
            rot = prepared.rotate(angle, expand=True, fillcolor=(255, 255, 255))
            boxes = run_paddle_on_image(np.array(rot)[:, :, ::-1].copy())
            sc, lns = _score_boxes_and_lines(boxes)
            if sc > best_score:
                best_score, best_lines = sc, lns
    return best_lines


def _extract_poly_box(poly, text, conf=1.0):
    t = str(text or "").strip()
    if not t:
        return None
    # Drop ultra-low-confidence QR-code/border symbol hallucinations
    alnum = re.sub(r"[^A-Za-z0-9]", "", t)
    if conf < 0.35 and len(alnum) < 4:
        return None
    if len(alnum) == 0 and len(t) <= 3:
        return None
    ys = [float(p[1]) for p in poly]
    xs = [float(p[0]) for p in poly]
    dx = float(poly[1][0]) - float(poly[0][0]) if len(poly) >= 2 else 0.0
    dy = float(poly[1][1]) - float(poly[0][1]) if len(poly) >= 2 else 0.0
    h = max(10.0, max(ys) - min(ys))
    angle = math.atan2(dy, dx) if dx > max(40.0, h * 2.5) and abs(dy) < dx else None
    return (sum(ys) / len(ys), min(xs), h, t, angle)


def _deskew_boxes(raw_boxes):
    if not raw_boxes:
        return []
    angles = sorted(b[4] for b in raw_boxes if b[4] is not None)
    med = angles[len(angles) // 2] if angles else 0.0
    if not (0.008 < abs(med) < 0.35):
        return [(b[0], b[1], b[2], b[3]) for b in raw_boxes]
    c = math.cos(-med)
    s = math.sin(-med)
    out = []
    for yc, xl, h, t, _ in raw_boxes:
        xl_d = c * xl - s * yc
        yc_d = s * xl + c * yc
        out.append((yc_d, xl_d, h, t))
    return out


def run_paddle_on_image(img_np: np.ndarray):
    ocr = get_ocr()
    with _OCR_LOCK:
        if hasattr(ocr, "ocr"):
            try:
                raw = ocr.ocr(img_np, cls=True)
            except TypeError:
                raw = ocr.ocr(img_np)
        else:
            raw = ocr.predict(img_np)

    boxes = []
    # Normalize PaddleOCR 2.x vs 3.x output formats into (y_center, x_left, y_height, text)
    if not raw:
        return boxes

    first = raw[0] if isinstance(raw, list) and raw else raw
    # PaddleOCR 3.x OCRResult / dict / .json["res"]
    res_obj = None
    if isinstance(first, dict):
        res_obj = first.get("res") if "res" in first and isinstance(first.get("res"), dict) else first
    elif hasattr(first, "json") and isinstance(first.json, dict):
        res_obj = first.json.get("res") or first.json
    elif hasattr(first, "get") and "rec_texts" in first:
        res_obj = first

    if res_obj and ("rec_texts" in res_obj):
        rec_texts = res_obj.get("rec_texts") or []
        rec_scores = res_obj.get("rec_scores") or []
        rec_polys = res_obj.get("rec_polys") or res_obj.get("dt_polys") or []
        for idx, text in enumerate(rec_texts):
            conf = float(rec_scores[idx]) if idx < len(rec_scores) else 1.0
            poly = rec_polys[idx] if idx < len(rec_polys) else [[0, idx * 20], [100, idx * 20], [100, idx * 20 + 16], [0, idx * 20 + 16]]
            box = _extract_poly_box(poly, text, conf)
            if box:
                boxes.append(box)
        return _deskew_boxes(boxes)

    # PaddleOCR 2.x returns [[ [poly, (text, conf)], ... ]]
    entries = first if isinstance(first, list) else []
    for item in entries:
        if not item or len(item) < 2:
            continue
        poly, rec = item[0], item[1]
        if isinstance(rec, (list, tuple)):
            text = rec[0]
            conf = float(rec[1]) if len(rec) > 1 and rec[1] is not None else 1.0
        else:
            text, conf = str(rec), 1.0
        box = _extract_poly_box(poly, text, conf)
        if box:
            boxes.append(box)
    return _deskew_boxes(boxes)


def cluster_lines(boxes):
    if not boxes:
        return []
    boxes_sorted = sorted(boxes, key=lambda b: (b[0], b[1]))
    lines = []
    for yc, xl, h, text in boxes_sorted:
        tol = max(10.0, h * 0.65)
        if lines and abs(yc - lines[-1]["yc"]) <= tol:
            lines[-1]["tokens"].append((xl, text))
            lines[-1]["yc"] = (lines[-1]["yc"] + yc) / 2.0
        else:
            lines.append({"yc": yc, "tokens": [(xl, text)]})
    result = []
    for line in lines:
        line["tokens"].sort(key=lambda t: t[0])
        result.append("  ".join(t[1] for t in line["tokens"]))
    return result


def normalize_date(raw_date: str) -> str:
    if not raw_date:
        return ""
    s = raw_date.strip()
    m = re.match(r"^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$", s)
    if m:
        return f"{int(m.group(1)):04d}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"
    m = re.match(r"^(\d{1,2})[-/.\s](\d{1,2})[-/.\s](\d{2,4})$", s)
    if m:
        d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
        if y < 100:
            y += 2000
        if 1 <= mo <= 12 and 1 <= d <= 31:
            return f"{y:04d}-{mo:02d}-{d:02d}"
    m = re.match(r"^(\d{1,2})[-/.\s]([A-Za-z]+)[-/.\s](\d{2,4})$", s)
    if m:
        d, mo_str, y = int(m.group(1)), m.group(2).lower(), int(m.group(3))
        if y < 100:
            y += 2000
        mo = MONTH_MAP.get(mo_str[:4], MONTH_MAP.get(mo_str[:3]))
        if mo:
            return f"{y:04d}-{mo:02d}-{d:02d}"
    return ""


def parse_number(token: str):
    if not token:
        return None
    cleaned = re.sub(r"[₹,\s]", "", token)
    try:
        return float(cleaned)
    except ValueError:
        return None


def infer_unit(text: str) -> str:
    t = text.lower()
    if any(u in t for u in ("sqft", "sq.ft", "sq ft", "sqfeet", "sft")):
        return "sqfeet"
    if any(u in t for u in ("sqmt", "sq.mt", "sq m", "sqm", "sqmr")):
        return "sqmt"
    if "rft" in t:
        return "rft"
    if "cft" in t:
        return "cft"
    if any(u in t for u in ("pcs", "pc", "nos", "no.", "unit", "qty", "box", "kg")):
        return "pcs"
    return "pcs"


def parse_invoice_lines(lines, company_hint=None):
    company_hint = company_hint or {}
    my_name = (company_hint.get("name") or "").strip().lower()
    my_gstin = (company_hint.get("gstin") or "").strip().upper()
    full_text = "\n".join(lines)

    gstins = []
    def _push_gstin(cand: str):
        s = re.sub(r"[^A-Z0-9]", "", str(cand or "").upper())
        if len(s) == 16 and s[14] == s[15]:
            s = s[:15]
        if len(s) != 15:
            return
        to_digit = {"O": "0", "Q": "0", "D": "0", "I": "1", "L": "1", "Z": "2", "S": "5", "B": "8"}
        to_alpha = {"0": "O", "1": "I", "5": "S", "8": "B"}
        chars = list(s)
        for idx in (0, 1, 7, 8, 9, 10):
            chars[idx] = to_digit.get(chars[idx], chars[idx])
        for idx in (2, 3, 4, 5, 6, 11):
            chars[idx] = to_alpha.get(chars[idx], chars[idx])
        if chars[13] in ("2", "7"):
            chars[13] = "Z"
        fixed = "".join(chars)
        if GSTIN_RE.match(fixed) and fixed not in gstins:
            gstins.append(fixed)

    for match in GSTIN_RE.findall(full_text):
        _push_gstin(match)
    for match in re.findall(r"\bGST(?:IN)?\s*(?:\/UIN)?\s*[:#-]?\s*([A-Z0-9]{15,16})\b", full_text, re.I):
        _push_gstin(match)

    invoice_no = ""
    for ln in lines:
        m = re.search(
            r"(?:tax\s*invoice|invoice|bill|inv|doc(?:ument)?)\s*(?:no\.?|number|#|:)\s*[:#-]?\s*([A-Z0-9][A-Z0-9/_-]{1,28})",
            ln,
            re.I,
        )
        if m:
            candidate = m.group(1).strip()
            if not re.match(r"^(date|dt|to|gstin|no|number)$", candidate, re.I):
                invoice_no = candidate
                break

    inv_date = ""
    for ln in lines:
        if re.search(r"date|dated", ln, re.I):
            dm = DATE_RE.search(ln)
            if dm:
                inv_date = normalize_date(dm.group(1))
                if inv_date:
                    break
    if not inv_date:
        dm = DATE_RE.search(full_text)
        if dm:
            inv_date = normalize_date(dm.group(1))

    vehicle_no = ""
    vm = re.search(r"(?:vehicle|veh|lorry|truck)\s*(?:no\.?|number)?\s*[:#-]?\s*([A-Z]{2}[-\s]?\d{1,2}[-\s]?[A-Z]{0,3}[-\s]?\d{3,4})", full_text, re.I)
    if vm:
        vehicle_no = vm.group(1).strip().upper()

    place_of_supply = ""
    pm = re.search(r"place\s*of\s*supply\s*[:-]?\s*([^\n]+)", full_text, re.I)
    if pm:
        place_of_supply = pm.group(1).split("  ")[0].strip()[:80]

    # Seller & Buyer extraction
    seller_name = ""
    buyer_name = ""
    buyer_address = ""
    seller_address = ""

    for idx, ln in enumerate(lines):
        sm = re.search(r"^\s*(?:details\s*of\s*supplier|supplier(?:\s*name)?|seller(?:\s*name)?|vendor(?:\s*name)?|sold\s*by|billed?\s*by)\s*(?:[:\-]+\s*(.*)|$)", ln, re.I)
        if sm:
            rest = (sm.group(1) or "").split("  ")[0].strip()
            if rest and not re.search(r"^(details|name|address|gstin)$", rest, re.I):
                seller_name = rest
            elif idx + 1 < len(lines):
                seller_name = lines[idx + 1].split("  ")[0].strip()
            break

    if not seller_name:
        meta_skip_re = re.compile(r"tax\s*invoice|original|duplicate|triplicate|recipient|e-?invoice|irn\b|ack\.?\s*(?:no|date)|gstin|phone|mobile|email|date|invoice\s*no|doc(?:ument)?\s*no|bill\s*to|billed\s*to|sold\s*to|buyer|customer|party|consignee|description\s*of\s*goods|particulars|hsn|qty|rate|amount", re.I)
        for idx, ln in enumerate(lines[:12]):
            left = ln.split("  ")[0].strip()
            if not left or len(re.sub(r"[^A-Za-z0-9]", "", left)) < 3 or meta_skip_re.search(left):
                continue
            seller_name = left
            if idx + 1 < len(lines):
                nxt = lines[idx + 1].split("  ")[0].strip()
                if nxt and not GSTIN_RE.search(nxt) and not meta_skip_re.search(nxt):
                    seller_address = nxt
            break

    for idx, ln in enumerate(lines):
        left_col = ln.split("  ")[0].strip()
        m = re.search(r"(?:details\s*of\s*(?:receiver|buyer)|buyer\s*\(\s*bill\s*to\s*\)|consignee\s*\(\s*ship\s*to\s*\)|billed?\s*to|bill\s*to|sold\s*to|consignee|buyer|party|customer|m/s\.?)\s*[:\-]?\s*(.*)", left_col, re.I)
        if not m and left_col != ln:
            m = re.search(r"(?:details\s*of\s*(?:receiver|buyer)|buyer\s*\(\s*bill\s*to\s*\)|consignee\s*\(\s*ship\s*to\s*\)|billed?\s*to|bill\s*to|sold\s*to|consignee|buyer|party|customer|m/s\.?)\s*[:\-]?\s*(.*)", ln, re.I)
        if m:
            rest = m.group(1).split("  ")[0].strip(" :)-")
            if rest and re.search(r"^(?:doc(?:ument)?\s*no|invoice\s*no|bill\s*no|date|dated|irn|ack)\b", rest, re.I):
                rest = ""
            if rest and not re.search(r"^(details|name|address|gstin|bill\s*to|ship\s*to|recipient)$", rest, re.I):
                buyer_name = rest
            elif idx + 1 < len(lines):
                buyer_name = lines[idx + 1].split("  ")[0].strip()
            if idx + 1 < len(lines):
                cand_addr = lines[idx + 1].split("  ")[0].strip()
                if cand_addr and cand_addr != buyer_name and not GSTIN_RE.search(cand_addr):
                    buyer_address = cand_addr
                elif idx + 2 < len(lines):
                    cand2 = lines[idx + 2].split("  ")[0].strip()
                    if cand2 and not GSTIN_RE.search(cand2):
                        buyer_address = cand2
            break

    seller_gstin = gstins[0] if gstins else ""
    buyer_gstin = gstins[1] if len(gstins) > 1 else ""

    # Decide Sale vs Purchase using company hint
    invoice_type = "sale"
    if my_gstin and buyer_gstin == my_gstin and seller_gstin != my_gstin:
        invoice_type = "purchase"
    elif my_gstin and seller_gstin == my_gstin:
        invoice_type = "sale"
    elif my_name and buyer_name and my_name in buyer_name.lower() and (not seller_name or my_name not in seller_name.lower()):
        invoice_type = "purchase"

    # Parse item rows (detect header if present, otherwise scan body rows cleanly)
    items = []
    header_idx = -1
    for i, ln in enumerate(lines):
        low = ln.lower()
        if re.search(r"description|particulars|item|product|goods|material|service", low) and re.search(r"qty|quantity|rate|price|amount|total|hsn", low):
            header_idx = i
            break

    start_idx = header_idx + 1 if header_idx >= 0 else 0
    stop_re = re.compile(r"^(?:sub\s*-?\s*total|taxable\s*(?:value|amount)|grand\s*total|net\s*(?:total|payable|amount)|total\s*(?:amount|payable|tax|gst|invoice\s*value)?\b|amount\s*(?:due|payable|in\s*words)|balance\s*due|rupees\s*in\s*words|cgst|sgst|igst|bank\s*details|terms|for\s+)", re.I)
    skip_re = re.compile(r"(?:tax\s*invoice|original\s*for|e-?invoice|^\s*irn\b|ack\.?\s*(?:no|date)|invoice\s*(?:no|#|date)|doc(?:ument)?\s*no|bill\s*(?:no|date|to)|billed\s*to|sold\s*to|ship\s*to|gstin|pan\s*no|phone|mobile|email|ifsc|account\s*no|place\s*of\s*supply|vehicle\s*no|description|particulars|hsn\s*/\s*sac|\b(?:date|dated|status)\s*:)", re.I)

    for ln in lines[start_idx:]:
        if stop_re.match(ln):
            if header_idx >= 0:
                break
            continue
        if skip_re.search(ln):
            continue

        norm_ln = re.sub(r"[|,\t]+", "  ", ln)
        norm_ln = re.sub(r"[×x](?=\s*\d)", "  ", norm_ln, flags=re.I)
        norm_ln = re.sub(r"@(?=\s*\d)", "  ", norm_ln)
        parts = [t for t in norm_ln.split() if t]
        if len(parts) < 2:
            continue

        trailing_nums = []
        cut_idx = len(parts)
        for p in range(len(parts) - 1, -1, -1):
            tok = parts[p]
            clean_unit = re.sub(r"[.,]", "", tok).lower()
            if clean_unit in ("pcs", "pc", "nos", "no", "sqfeet", "sqft", "sft", "sqmt", "sqm", "rft", "cft", "kg", "kgs", "gm", "ltr", "box", "unit", "units", "set", "bag", "pkt", "inr", "rs"):
                cut_idx = p
                continue
            if re.match(r"^\d+(?:\.\d+)?%$", tok):
                cut_idx = p
                continue
            num = parse_number(tok)
            if num is not None and re.search(r"\d", tok) and not re.search(r"[A-Za-z]{3,}", tok):
                trailing_nums.insert(0, num)
                cut_idx = p
            else:
                break

        if not trailing_nums:
            continue

        desc_tokens = parts[:cut_idx]
        if desc_tokens and re.match(r"^\d{1,2}\.?$", desc_tokens[0]):
            desc_tokens.pop(0)
        hsn = ""
        if desc_tokens and re.match(r"^\d{4,8}$", desc_tokens[-1]):
            hsn = desc_tokens.pop()
        desc = " ".join(desc_tokens).strip(" -|:")
        if not desc or len(desc) < 2 or desc.isdigit():
            continue

        unit = infer_unit(ln)
        if len(trailing_nums) >= 3:
            qty, rate, amount = trailing_nums[-3] or 1.0, trailing_nums[-2], trailing_nums[-1]
        elif len(trailing_nums) == 2:
            a, b = trailing_nums[0], trailing_nums[1]
            if b >= a > 0 and a <= 1000 and header_idx >= 0:
                qty, amount, rate = a, b, round(b / a, 2)
            else:
                qty, rate, amount = 1.0, a, b
        else:
            qty, rate, amount = 1.0, trailing_nums[0], trailing_nums[0]

        if amount > 0 or rate > 0:
            items.append({
                "desc": desc,
                "hsn": hsn,
                "qty": qty,
                "rate": rate,
                "per": unit,
                "amount": amount,
            })

    # Totals & taxes
    def find_amount_near(pattern):
        for ln in reversed(lines):
            if re.search(pattern, ln, re.I):
                found_nums = [parse_number(m) for m in re.findall(r"[\d,]+\.\d{1,2}|\b\d[\d,]{1,}\b", ln)]
                found_nums = [n for n in found_nums if n is not None]
                if found_nums:
                    return found_nums[-1]
        return 0.0

    grand_total = find_amount_near(r"(?:grand\s*total|invoice\s*total|net\s*payable|total\s*amount)")
    sub_total = find_amount_near(r"(?:sub\s*total|taxable\s*(?:value|amount))")
    cgst_amt = find_amount_near(r"\bcgst\b")
    sgst_amt = find_amount_near(r"\bsgst\b")
    igst_amt = find_amount_near(r"\bigst\b")

    if not sub_total and items:
        sub_total = round(sum(i["amount"] for i in items), 2)
    if not grand_total:
        grand_total = round(sub_total + cgst_amt + sgst_amt + igst_amt, 2)

    tax_type = "none"
    if igst_amt > 0:
        tax_type = "igst18"
    elif (cgst_amt + sgst_amt) > 0 and sub_total > 0:
        pct = round(((cgst_amt + sgst_amt) / sub_total) * 100)
        if pct >= 24:
            tax_type = "gst28"
        elif pct >= 15:
            tax_type = "gst18"
        elif pct >= 9:
            tax_type = "gst12"
        elif pct >= 3:
            tax_type = "gst5"

    paid_flag = bool(re.search(r"\b(?:paid\s*in\s*full|status\s*[:\-]?\s*paid|received\s*cash|upi\s*paid)\b", full_text, re.I))

    return {
        "invoiceType": invoice_type,
        "sellerName": seller_name,
        "sellerGstin": seller_gstin,
        "sellerAddress": seller_address,
        "buyerName": buyer_name,
        "buyerGstin": buyer_gstin,
        "buyerAddress": buyer_address,
        "partyName": seller_name if invoice_type == "purchase" else buyer_name,
        "partyGstin": seller_gstin if invoice_type == "purchase" else buyer_gstin,
        "partyAddress": seller_address if invoice_type == "purchase" else buyer_address,
        "invoiceNo": invoice_no,
        "date": inv_date,
        "placeOfSupply": place_of_supply,
        "vehicleNo": vehicle_no,
        "transportMode": "",
        "taxType": tax_type,
        "subTotal": sub_total,
        "cgstAmount": cgst_amt,
        "sgstAmount": sgst_amt,
        "igstAmount": igst_amt,
        "grandTotal": grand_total,
        "paymentStatus": "Paid" if paid_flag else "Unpaid",
        "paidAmount": grand_total if paid_flag else 0,
        "items": items,
        "rawText": full_text,
    }


def parse_stock_lines(lines):
    parsed = parse_invoice_lines(lines)
    if parsed.get("items"):
        stock_items = []
        for it in parsed["items"]:
            stock_items.append({
                "desc": it.get("desc", ""),
                "size1": "",
                "size2": "",
                "pcs": "",
                "qty": it.get("qty", 1) or 1,
                "per": it.get("per", "pcs"),
                "rate": it.get("rate", 0) or 0,
            })
        return {"items": stock_items, "rawText": "\n".join(lines)}

    items = []
    for ln in lines:
        m = re.match(r"^(?:\d+\s*[.)]\s*)?(.+?)\s+(\d+(?:\.\d+)?)\s*(?:[x×*]\s*(\d+(?:\.\d+)?))?\s*(pcs|pc|nos|sqfeet|sqft|sqmt|sqm|rft|cft)?(?:\s+[@rs₹]*\s*(\d+(?:\.\d+)?))?$", ln.strip(), re.I)
        if m:
            s1 = m.group(2) if m.group(3) else ""
            s2 = m.group(3) or ""
            qty = (float(s1) * float(s2)) if m.group(3) else float(m.group(2))
            items.append({
                "desc": m.group(1).strip(" -|:"),
                "size1": s1,
                "size2": s2,
                "pcs": "1" if m.group(3) else "",
                "qty": qty or 1,
                "per": infer_unit(m.group(4) or ln),
                "rate": float(m.group(5)) if m.group(5) else 0,
            })
    return {"items": items, "rawText": "\n".join(lines)}


class OCRHandler(BaseHTTPRequestHandler):
    def _send_json(self, status: int, payload: dict):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        if self.path.rstrip("/") == "/health":
            self._send_json(200, {"ok": True, "engine": "paddleocr"})
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self):
        if self.path.rstrip("/") != "/ocr/parse":
            self._send_json(404, {"error": "Not found"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            data = json.loads(self.rfile.read(length).decode("utf-8"))
            files = data.get("files") or []
            company_hint = data.get("companyHint") or {}
            combine_pages = bool(data.get("combineAsSingle", False))
            mode = (data.get("mode") or "invoice").lower()
            parser = parse_stock_lines if mode == "stock" else (lambda lns: parse_invoice_lines(lns, company_hint))

            if combine_pages:
                all_lines = []
                for f in files:
                    all_lines.extend(extract_document_lines(f.get("name", ""), f.get("mimeType", ""), f.get("dataBase64", "")))
                parsed = parser(all_lines)
                parsed["sourceFiles"] = [f.get("name", "document") for f in files]
                self._send_json(200, {"engine": "paddleocr", "results": [parsed]})
                return

            results = []
            for f in files:
                file_lines = extract_document_lines(f.get("name", ""), f.get("mimeType", ""), f.get("dataBase64", ""))
                parsed = parser(file_lines)
                parsed["sourceFiles"] = [f.get("name", "document")]
                results.append(parsed)

            self._send_json(200, {"engine": "paddleocr", "results": results})
        except Exception as exc:
            self._send_json(500, {"error": str(exc)})

    def log_message(self, fmt, *args):
        print(f"[PaddleOCR] {fmt % args}")


if __name__ == "__main__":
    print(f"Starting Vyapar Sathi Local PaddleOCR server on http://{HOST}:{PORT}")
    print("First request will load the PaddleOCR model into memory.")
    server = ThreadingHTTPServer((HOST, PORT), OCRHandler)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping PaddleOCR server.")
        server.server_close()
