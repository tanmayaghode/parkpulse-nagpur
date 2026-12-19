import io
import math
from typing import Dict, List, Optional, Tuple

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont


def _get_font(size: int = 14) -> ImageFont.ImageFont:
    candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf",
    ]
    for path in candidates:
        try:
            return ImageFont.truetype(path, size=size)
        except Exception:
            continue
    return ImageFont.load_default()


def resize_max_side(image: Image.Image, max_side: int = 1280) -> Image.Image:
    w, h = image.size
    longest = max(w, h)
    if longest <= max_side:
        return image
    scale = max_side / float(longest)
    return image.resize((int(round(w * scale)), int(round(h * scale))), Image.LANCZOS)


def encode_jpeg_bytes(image: Image.Image, quality: int = 86) -> bytes:
    buf = io.BytesIO()
    image.convert("RGB").save(buf, format="JPEG", quality=quality, optimize=True)
    return buf.getvalue()


def compute_frame_diff_pct(path_a: str, path_b: str) -> float:
    """Compute lightweight mean absolute normalized pixel diff (%) for motion/change gating."""
    a = cv2.imread(path_a, cv2.IMREAD_GRAYSCALE)
    b = cv2.imread(path_b, cv2.IMREAD_GRAYSCALE)
    if a is None or b is None:
        return 100.0
    a_s = cv2.resize(a, (320, 180))
    b_s = cv2.resize(b, (320, 180))
    # Gentle blur suppresses wind/JPEG shimmer so change-gating only triggers on vehicle changes
    a_s = cv2.GaussianBlur(a_s, (5, 5), 0)
    b_s = cv2.GaussianBlur(b_s, (5, 5), 0)
    diff = np.abs(a_s.astype(np.float32) - b_s.astype(np.float32))
    changed_ratio = float(np.mean(diff > 18.0)) * 100.0
    return round(changed_ratio, 2)


def build_som_overlay(image_path: str, bays: List[Dict], max_side: int = 1280) -> bytes:
    """Draw thin Set-of-Mark outlines + crisp corner ID pills without occluding vehicles."""
    im = Image.open(image_path).convert("RGB")
    im = resize_max_side(im, max_side=max_side)
    return _draw_som_on_image(im, bays, (0.0, 0.0, 1.0, 1.0))


def _draw_som_on_image(
    im: Image.Image,
    bays: List[Dict],
    crop_norm: Tuple[float, float, float, float],
) -> bytes:
    """Draw Set-of-Mark outlines on an image (full frame or normalized sub-crop)."""
    w, h = im.size
    cx0, cy0, cx1, cy1 = crop_norm
    cw = max(1e-6, cx1 - cx0)
    ch = max(1e-6, cy1 - cy0)
    draw = ImageDraw.Draw(im, "RGBA")
    font_size = 14 if len(bays) <= 32 else (13 if len(bays) <= 45 else 11)
    font = _get_font(font_size)

    for b in bays:
        pts = [((x - cx0) / cw * w, (y - cy0) / ch * h) for x, y in b["polygon"]]
        if len(pts) < 3:
            continue
        draw.line(pts + [pts[0]], fill=(56, 189, 248, 235), width=2)
        px = sum(p[0] for p in pts) / len(pts)
        py = sum(p[1] for p in pts) / len(pts)
        label = str(b["id"])
        tw, th = draw.textsize(label, font=font) if hasattr(draw, "textsize") else (len(label) * 8, font_size)
        pad = 2
        x0 = int(px - tw / 2 - pad)
        y0 = int(py - th / 2 - pad)
        x1 = int(px + tw / 2 + pad)
        y1 = int(py + th / 2 + pad)
        draw.rectangle([x0, y0, x1, y1], fill=(15, 23, 42, 220), outline=(249, 115, 22, 235), width=1)
        draw.text((x0 + pad, y0 + pad), label, fill=(255, 255, 255, 255), font=font)

    return encode_jpeg_bytes(im, quality=88)


def build_som_crop_for_bays(
    image_path: str,
    bays: List[Dict],
    pad_x: float = 0.04,
    pad_y: float = 0.08,
    max_side: int = 1280,
) -> bytes:
    """Crop tightly around a batch of bays (preserving full street context) and apply Set-of-Mark."""
    im = Image.open(image_path).convert("RGB")
    w, h = im.size
    xs = [p[0] for b in bays for p in b["polygon"]]
    ys = [p[1] for b in bays for p in b["polygon"]]
    nx0 = max(0.0, min(xs) - pad_x)
    nx1 = min(1.0, max(xs) + pad_x)
    ny0 = max(0.0, min(ys) - pad_y)
    ny1 = min(1.0, max(ys) + pad_y)

    crop = im.crop((int(nx0 * w), int(ny0 * h), int(nx1 * w), int(ny1 * h)))
    # Upscale small strips gently so VLM vision encoder gets sharp vehicle detail
    cw, ch = crop.size
    if cw < 960 and cw > 0:
        scale = min(1.8, 1100.0 / cw)
        crop = crop.resize((int(cw * scale), int(ch * scale)), Image.LANCZOS)
    crop = resize_max_side(crop, max_side=max_side)
    return _draw_som_on_image(crop, bays, (nx0, ny0, nx1, ny1))


def build_bay_contact_sheet(
    image_path: str,
    bays: List[Dict],
    tile_size: int = 128,
    pad_ratio: float = 0.22,
    max_cols: int = 10,
) -> bytes:
    """Create a labeled contact-sheet grid of cropped parking bays for high-accuracy VLM inspection."""
    im = Image.open(image_path).convert("RGB")
    w, h = im.size
    n = len(bays)
    if n <= 28:
        cols = 7
    elif n <= 40:
        cols = 8
    else:
        cols = max_cols
    rows = int(math.ceil(n / float(cols)))

    header_h = 22
    gap = 6
    canvas_w = cols * tile_size + (cols + 1) * gap
    canvas_h = rows * (tile_size + header_h) + (rows + 1) * gap
    canvas = Image.new("RGB", (canvas_w, canvas_h), (241, 245, 249))
    draw = ImageDraw.Draw(canvas)
    font = _get_font(14)

    for idx, b in enumerate(bays):
        r = idx // cols
        c = idx % cols
        pts = [(x * w, y * h) for x, y in b["polygon"]]
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        x0, x1 = min(xs), max(xs)
        y0, y1 = min(ys), max(ys)
        bw = max(12.0, x1 - x0)
        bh = max(12.0, y1 - y0)
        cx_box = (x0 + x1) / 2.0
        cy_box = (y0 + y1) / 2.0
        side = max(bw, bh) * (1.0 + pad_ratio * 2.0)

        crop_x0 = int(max(0, round(cx_box - side / 2.0)))
        crop_y0 = int(max(0, round(cy_box - side / 2.0)))
        crop_x1 = int(min(w, round(cx_box + side / 2.0)))
        crop_y1 = int(min(h, round(cy_box + side / 2.0)))

        crop = im.crop((crop_x0, crop_y0, crop_x1, crop_y1))
        # Draw thin cyan polygon outline inside the crop so model focuses strictly on the target bay!
        cw, ch = crop.size
        if cw > 0 and ch > 0:
            cdraw = ImageDraw.Draw(crop, "RGBA")
            rel_pts = [((px - crop_x0), (py - crop_y0)) for px, py in pts]
            cdraw.line(rel_pts + [rel_pts[0]], fill=(37, 99, 235, 235), width=2)
        crop = crop.resize((tile_size, tile_size), Image.LANCZOS)

        ox = gap + c * (tile_size + gap)
        oy = gap + r * (tile_size + header_h + gap)
        draw.rectangle([ox, oy, ox + tile_size, oy + header_h], fill=(15, 23, 42))
        draw.text((ox + 6, oy + 3), f"BAY #{b['id']}", fill=(255, 255, 255), font=font)
        canvas.paste(crop, (ox, oy + header_h))
        draw.rectangle([ox, oy, ox + tile_size, oy + header_h + tile_size], outline=(203, 213, 225), width=1)

    return encode_jpeg_bytes(canvas, quality=87)


def render_annotated_result(
    image_path: str,
    bays: List[Dict],
    detections: Dict[int, Dict],
    output_path: str,
) -> str:
    """Save an annotated CCTV frame with green/red/amber translucent overlays matching live AI output."""
    im = Image.open(image_path).convert("RGBA")
    w, h = im.size
    overlay = Image.new("RGBA", im.size, (0, 0, 0, 0))
    draw = ImageDraw.Draw(overlay)
    font = _get_font(12 if len(bays) <= 45 else 10)

    for b in bays:
        bid = int(b["id"])
        pts = [(x * w, y * h) for x, y in b["polygon"]]
        det = detections.get(bid, {})
        status = det.get("status", "unknown")
        if status == "available":
            fill = (16, 185, 129, 82)
            edge = (5, 150, 105, 235)
        elif status == "occupied":
            fill = (239, 68, 68, 86)
            edge = (185, 28, 28, 235)
        else:
            fill = (245, 158, 11, 86)
            edge = (180, 83, 9, 235)
        draw.polygon(pts, fill=fill, outline=edge)
        cx = sum(p[0] for p in pts) / len(pts)
        cy = sum(p[1] for p in pts) / len(pts)
        draw.text((cx - 6, cy - 6), str(bid), fill=(255, 255, 255, 255), font=font)

    comp = Image.alpha_composite(im, overlay).convert("RGB")
    comp.save(output_path, quality=88)
    return output_path


def load_image_jpeg_bytes(image_path: str, max_side: int = 1280) -> Tuple[bytes, int, int]:
    im = Image.open(image_path).convert("RGB")
    orig_w, orig_h = im.size
    im = resize_max_side(im, max_side=max_side)
    return encode_jpeg_bytes(im, quality=86), orig_w, orig_h
