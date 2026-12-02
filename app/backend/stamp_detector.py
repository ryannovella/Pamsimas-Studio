import os
import io
import cv2
import numpy as np
from PIL import Image
from typing import Union, Dict, Any, Tuple

def _to_cv2_image(source: Union[str, bytes, Image.Image, np.ndarray]) -> Tuple[np.ndarray, Tuple[int, int]]:
    """Converts various image inputs to an OpenCV BGR numpy array and returns (img, (w, h))."""
    if isinstance(source, str):
        if not os.path.exists(source):
            raise FileNotFoundError(f"Image not found at {source}")
        img = cv2.imread(source)
        if img is None:
            raise ValueError(f"OpenCV could not read image from {source}")
        h, w = img.shape[:2]
        return img, (w, h)
    elif isinstance(source, bytes):
        nparr = np.frombuffer(source, np.uint8)
        img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
        if img is None:
            raise ValueError("OpenCV could not decode image bytes")
        h, w = img.shape[:2]
        return img, (w, h)
    elif isinstance(source, Image.Image):
        pil_rgb = source.convert("RGB")
        w, h = pil_rgb.size
        img = cv2.cvtColor(np.array(pil_rgb), cv2.COLOR_RGB2BGR)
        return img, (w, h)
    elif isinstance(source, np.ndarray):
        h, w = source.shape[:2]
        return source, (w, h)
    else:
        raise TypeError(f"Unsupported image type: {type(source)}")

def detect_timestamp(source: Union[str, bytes, Image.Image, np.ndarray]) -> Dict[str, Any]:
    """
    Detects whether an image already contains an embedded GPS timestamp stamp:
    - Scans bottom 35% of the image (primary location for survey/Pamsimas/GPS Camera stamps).
    - Looks for stacked horizontal text strokes (white/yellow characters with adjacent drop shadows).
    - Validates paragraph-level vertical stacking and horizontal alignment of text lines.
    - Eliminates false positives from construction rebar, concrete, meetings, and clipboard boards.
    - Estimates optimal crop percentage from bottom to eliminate the existing stamp cleanly.
    """
    try:
        img, (w, h) = _to_cv2_image(source)
    except Exception as e:
        return {
            "has_timestamp": False,
            "confidence": 0.0,
            "detected_lines_count": 0,
            "shadowed_pixels": 0,
            "suggested_crop_bottom": 0.18,
            "error": str(e)
        }

    # Inspect the bottom 48% across full width (covers both bottom-right Pamsimas/GPS and bottom-left Timemark)
    bot_ratio = 0.48
    bot_h = int(h * bot_ratio)
    if bot_h <= 10 or w <= 20:
        return {
            "has_timestamp": False,
            "confidence": 0.0,
            "detected_lines_count": 0,
            "shadowed_pixels": 0,
            "suggested_crop_bottom": 0.18,
            "stamp_corner": None,
            "suggested_crop_keep_ratio": 1.0,
        }

    crop_y_offset = h - bot_h
    crop = img[crop_y_offset:, :]
    ch, cw = crop.shape[:2]

    b, g, r = crop[:, :, 0].astype(int), crop[:, :, 1].astype(int), crop[:, :, 2].astype(int)

    # 1. White and light-colored text detection:
    is_white = (r > 205) & (g > 205) & (b > 205) & (np.maximum.reduce([r, g, b]) - np.minimum.reduce([r, g, b]) < 40)
    is_yellow = (r > 195) & (g > 195) & (b < 145)
    stamp_colors = is_white | is_yellow

    # 2. Drop shadow detection:
    is_dark = (r < 115) & (g < 115) & (b < 115)

    # Dilate dark mask by 5x5 to detect dark shadows immediately bordering or under characters
    kernel_shadow = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
    dark_dilated = cv2.dilate(is_dark.astype(np.uint8), kernel_shadow)

    # Foreground text pixels that have a corresponding drop shadow
    shadowed_text = stamp_colors & (dark_dilated > 0)
    shadowed_count = int(np.sum(shadowed_text))

    if shadowed_count < 650:
        return {
            "has_timestamp": False,
            "confidence": 0.0,
            "detected_lines_count": 0,
            "shadowed_pixels": shadowed_count,
            "suggested_crop_bottom": 0.18
        }

    # 3. Horizontal morphological structuring to join text characters on the same line
    kw = max(8, int(cw * 0.02))
    kernel_h = cv2.getStructuringElement(cv2.MORPH_RECT, (kw, 2))
    closed = cv2.morphologyEx(shadowed_text.astype(np.uint8) * 255, cv2.MORPH_CLOSE, kernel_h)

    # 4. Find connected components (text lines)
    contours, _ = cv2.findContours(closed, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    min_line_width = max(35, int(cw * 0.08))
    max_line_height = max(28, int(ch * 0.22))

    valid_lines = []
    for c in contours:
        x, y, lw, lh = cv2.boundingRect(c)
        aspect = lw / max(1, lh)
        if lw >= min_line_width and 6 <= lh <= max_line_height and aspect >= 2.2:
            roi = shadowed_text[y:y+lh, x:x+lw]
            density = np.sum(roi) / max(1, lw * lh)
            # Text characters have distinct glyph stroke density between 0.07 and 0.48
            if 0.07 <= density <= 0.48:
                valid_lines.append({
                    "x": x, "y": y, "w": lw, "h": lh,
                    "density": density,
                    "x_right": x + lw,
                    "y_bottom": y + lh,
                    "dist_to_bot": ch - (y + lh)
                })

    if len(valid_lines) < 2:
        return {
            "has_timestamp": False,
            "confidence": 0.0,
            "detected_lines_count": len(valid_lines),
            "shadowed_pixels": shadowed_count,
            "suggested_crop_bottom": 0.18
        }

    valid_lines.sort(key=lambda item: item["y"])

    # 5. Form vertically stacked text paragraph clusters
    clusters = []
    for vl in valid_lines:
        placed = False
        for cl in clusters:
            for member in cl:
                v_gap = vl["y"] - member["y_bottom"]
                # Must be reasonably close vertically (inter-line gap <= 24px)
                if -6 <= v_gap <= max(24, int(ch * 0.16)):
                    # Check horizontal alignment / overlap
                    overlap_x = min(vl["x_right"], member["x_right"]) - max(vl["x"], member["x"])
                    min_w = min(vl["w"], member["w"])
                    if overlap_x >= min_w * 0.25 or abs(vl["x"] - member["x"]) <= 40 or abs(vl["x_right"] - member["x_right"]) <= 40:
                        cl.append(vl)
                        placed = True
                        break
            if placed: break
        if not placed:
            clusters.append([vl])

    # 6. Filter for genuine stamp paragraph clusters (must sit near bottom of photo)
    genuine_clusters = []
    topmost_line_y = ch
    for cl in clusters:
        cl.sort(key=lambda item: item["y"])
        min_dist_to_bot = min(item["dist_to_bot"] for item in cl)
        is_near_bottom = min_dist_to_bot <= max(35, int(ch * 0.22))

        if is_near_bottom:
            if len(cl) >= 3:
                genuine_clusters.append(cl)
                for item in cl: topmost_line_y = min(topmost_line_y, item["y"])
            elif len(cl) == 2:
                l1, l2 = cl[0], cl[1]
                h_ratio = max(l1["h"], l2["h"]) / max(1, min(l1["h"], l2["h"]))
                v_gap = l2["y"] - l1["y_bottom"]
                # Must have consistent font height, tight vertical spacing, and close to bottom
                if h_ratio <= 2.2 and v_gap <= 20 and min_dist_to_bot <= max(25, int(ch * 0.15)):
                    genuine_clusters.append(cl)
                    for item in cl: topmost_line_y = min(topmost_line_y, item["y"])

    has_timestamp = len(genuine_clusters) > 0 and shadowed_count >= 650

    stamp_corner = None
    suggested_crop_keep_ratio = 1.0
    if has_timestamp and topmost_line_y < ch:
        # Determine bounding box of all genuine cluster lines in full-image coordinates
        all_items = [item for cl in genuine_clusters for item in cl]
        min_x = min(item["x"] for item in all_items)
        max_x = max(item["x_right"] for item in all_items)
        min_y_full = crop_y_offset + topmost_line_y
        avg_x_center = sum(item["x"] + item["w"] * 0.5 for item in all_items) / len(all_items)
        stamp_corner = "bottom_left" if avg_x_center < (cw * 0.48) else "bottom_right"

        # Distance from top of the highest text line to the bottom of the full image
        stamp_span_px = ch - topmost_line_y
        safe_crop_px = min(int(h * 0.48), int(stamp_span_px * 1.15))
        suggested_crop_bottom = round(safe_crop_px / h, 3)

        if stamp_corner == "bottom_left":
            # Anchor top-right (w, 0): clearing either y > min_y_full OR x < max_x removes the stamp
            keep_y = max(0.45, (min_y_full / h) - 0.04)
            keep_x = max(0.45, ((w - max_x) / w) - 0.08)
            suggested_crop_keep_ratio = round(min(0.88, max(keep_y, keep_x)), 3)
        else:
            keep_y = max(0.55, (min_y_full / h) - 0.03)
            keep_x = max(0.55, (min_x / w) - 0.02)
            suggested_crop_keep_ratio = round(min(0.88, max(keep_y, keep_x)), 3)

        confidence = min(0.99, round(0.70 + (len(genuine_clusters[0]) * 0.05) + (shadowed_count / 15000.0), 2))
    else:
        suggested_crop_bottom = 0.18
        confidence = 0.0

    return {
        "has_timestamp": bool(has_timestamp),
        "confidence": float(confidence),
        "detected_lines_count": len(valid_lines),
        "shadowed_pixels": shadowed_count,
        "suggested_crop_bottom": float(suggested_crop_bottom),
        "stamp_corner": stamp_corner,
        "suggested_crop_keep_ratio": float(suggested_crop_keep_ratio),
    }
