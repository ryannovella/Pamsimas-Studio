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

def _detect_timemark_signature(img: np.ndarray) -> Dict[str, Any]:
    """
    Detects Timemark camera overlay signatures in the bottom-left region:
    - Gold/yellow vertical accent bar on the left edge (x < 5% of width, y in 55%..95%)
    - Gold/yellow rectangular badge (e.g. 'Absensi' / header pill) adjacent to a bright white time pill
    """
    h, w = img.shape[:2]
    if h < 80 or w < 100:
        return {"matched": False}

    y_start = int(h * 0.45)
    y_end = int(h * 0.96)
    x_end = int(w * 0.42)
    roi = img[y_start:y_end, :x_end]
    rh, rw = roi.shape[:2]
    if rh < 20 or rw < 20:
        return {"matched": False}

    b, g, r = roi[:, :, 0].astype(int), roi[:, :, 1].astype(int), roi[:, :, 2].astype(int)
    tm_yellow = ((r > 190) & (g > 135) & (b < 110) & ((r - b) > 95)).astype(np.uint8) * 255
    tm_white = ((r > 215) & (g > 215) & (b > 215) & (np.maximum.reduce([r, g, b]) - np.minimum.reduce([r, g, b]) < 30)).astype(np.uint8) * 255

    # 1. Check for thin vertical yellow bar near left edge (x < 5% of full width)
    bar_found = False
    bar_top_y = rh
    left_strip_w = max(12, int(w * 0.055))
    contours_bar, _ = cv2.findContours(tm_yellow[:, :min(rw, left_strip_w)], cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    for c in contours_bar:
        bx, by, bw, bh = cv2.boundingRect(c)
        if bh >= max(24, int(h * 0.12)) and bw <= max(10, int(w * 0.025)) and (bh / max(1, bw)) >= 5.0:
            fill = cv2.contourArea(c) / max(1, bw * bh)
            if fill >= 0.45:
                bar_found = True
                bar_top_y = min(bar_top_y, by)

    # 2. Check for rectangular yellow badge ('Absensi' pill) paired with adjacent bright white time box
    badge_found = False
    badge_top_y = rh
    badge_right_x = 0
    kernel_close = cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3))
    yellow_clean = cv2.morphologyEx(tm_yellow, cv2.MORPH_CLOSE, kernel_close)
    contours_y, _ = cv2.findContours(yellow_clean, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    for c in contours_y:
        bx, by, bw, bh = cv2.boundingRect(c)
        if bx > int(w * 0.12):
            continue
        if bw >= max(24, int(w * 0.06)) and bh >= max(14, int(h * 0.035)) and bh <= int(h * 0.15):
            aspect = bw / max(1, bh)
            fill = np.sum(tm_yellow[by:by+bh, bx:bx+bw] > 0) / max(1, bw * bh)
            if 1.1 <= aspect <= 5.5 and fill >= 0.42:
                # Look for bright white pill immediately to the right of the yellow badge
                adj_x0 = min(rw - 1, bx + bw)
                adj_x1 = min(rw, adj_x0 + max(24, int(w * 0.14)))
                if adj_x1 > adj_x0:
                    white_ratio = np.sum(tm_white[by:by+bh, adj_x0:adj_x1] > 0) / max(1, bh * (adj_x1 - adj_x0))
                    if white_ratio >= 0.35:
                        badge_found = True
                        badge_top_y = min(badge_top_y, by)
                        badge_right_x = max(badge_right_x, adj_x1)

    if not (bar_found or badge_found):
        return {"matched": False}

    # Confirm there is white text in the bottom-left below/around the badge or bar
    text_roi_white = int(np.sum(tm_white > 0))
    if text_roi_white < 400:
        return {"matched": False}

    top_y_full = y_start + min(bar_top_y if bar_found else rh, badge_top_y if badge_found else rh)
    return {
        "matched": True,
        "top_y_full": int(top_y_full),
        "badge_found": badge_found,
        "bar_found": bar_found,
        "badge_right_x": int(badge_right_x),
    }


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

    tm_sig = _detect_timemark_signature(img)
    is_timemark = bool(tm_sig.get("matched"))

    if shadowed_count < 650 and not is_timemark:
        return {
            "has_timestamp": False,
            "is_timemark": False,
            "confidence": 0.0,
            "detected_lines_count": 0,
            "shadowed_pixels": shadowed_count,
            "suggested_crop_bottom": 0.18,
            "stamp_corner": None,
            "suggested_crop_keep_ratio": 1.0,
        }

    # 3. Horizontal morphological structuring to join text characters on the same line
    # Remove thin vertical accent bars (e.g. Timemark left yellow bar) before horizontal closing
    # so stacked text lines do not merge into a single oversized contour.
    shadowed_for_lines = shadowed_text.astype(np.uint8) * 255
    vert_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (2, max(18, int(ch * 0.12))))
    vert_bars = cv2.morphologyEx(shadowed_for_lines, cv2.MORPH_OPEN, vert_kernel)
    if np.any(vert_bars):
        vert_bars_dil = cv2.dilate(vert_bars, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 3)))
        shadowed_for_lines = cv2.bitwise_and(shadowed_for_lines, cv2.bitwise_not(vert_bars_dil))

    kw = max(8, int(cw * 0.02))
    kernel_h = cv2.getStructuringElement(cv2.MORPH_RECT, (kw, 2))
    closed = cv2.morphologyEx(shadowed_for_lines, cv2.MORPH_CLOSE, kernel_h)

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

    if len(valid_lines) < 2 and not is_timemark:
        return {
            "has_timestamp": False,
            "is_timemark": False,
            "confidence": 0.0,
            "detected_lines_count": len(valid_lines),
            "shadowed_pixels": shadowed_count,
            "suggested_crop_bottom": 0.18,
            "stamp_corner": None,
            "suggested_crop_keep_ratio": 1.0,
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

    has_timestamp = (len(genuine_clusters) > 0 and shadowed_count >= 650) or is_timemark

    stamp_corner = None
    suggested_crop_keep_ratio = 1.0
    if has_timestamp and (topmost_line_y < ch or is_timemark):
        if genuine_clusters:
            # Determine bounding box of all genuine cluster lines in full-image coordinates
            all_items = [item for cl in genuine_clusters for item in cl]
            min_x = min(item["x"] for item in all_items)
            max_x = max(item["x_right"] for item in all_items)
            min_y_full = crop_y_offset + topmost_line_y
            avg_x_center = sum(item["x"] + item["w"] * 0.5 for item in all_items) / len(all_items)
            stamp_corner = "bottom_left" if (is_timemark or avg_x_center < (cw * 0.48)) else "bottom_right"
        else:
            min_x = 0
            max_x = max(int(w * 0.48), tm_sig.get("badge_right_x", int(w * 0.35)))
            min_y_full = tm_sig.get("top_y_full", int(h * 0.55))
            stamp_corner = "bottom_left"

        if is_timemark:
            min_y_full = min(min_y_full, tm_sig.get("top_y_full", min_y_full))

        # Distance from top of the highest text line to the bottom of the full image
        stamp_span_px = h - min_y_full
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

        base_lines = len(genuine_clusters[0]) if genuine_clusters else 4
        confidence = min(0.99, round(0.70 + (base_lines * 0.05) + (shadowed_count / 15000.0), 2))
        if is_timemark:
            confidence = max(confidence, 0.96)
    else:
        suggested_crop_bottom = 0.18
        confidence = 0.0

    return {
        "has_timestamp": bool(has_timestamp),
        "is_timemark": bool(is_timemark),
        "confidence": float(confidence),
        "detected_lines_count": len(valid_lines),
        "shadowed_pixels": shadowed_count,
        "suggested_crop_bottom": float(suggested_crop_bottom),
        "stamp_corner": stamp_corner,
        "suggested_crop_keep_ratio": float(suggested_crop_keep_ratio),
    }


def crop_existing_stamp_from_corner(raw_bytes: bytes, det: Dict[str, Any] = None) -> Tuple[bytes, bool, Dict[str, Any], Tuple[int, int]]:
    """
    Detects an existing embedded timestamp (including Timemark and GPS Camera overlays)
    and crops from the opposite safe region to remove it cleanly while preserving aspect ratio.
    Returns (image_bytes, was_cropped, det_dict, (out_w, out_h)).
    """
    if det is None:
        det = detect_timestamp(raw_bytes)
    if not det.get("has_timestamp"):
        with Image.open(io.BytesIO(raw_bytes)) as im:
            return raw_bytes, False, det, im.size

    keep_ratio = float(det.get("suggested_crop_keep_ratio") or 0.65)
    keep_ratio = max(0.42, min(0.90, keep_ratio))
    corner = det.get("stamp_corner") or "bottom_right"
    is_timemark = bool(det.get("is_timemark"))

    with Image.open(io.BytesIO(raw_bytes)) as im:
        im.load()
        w, h = im.size
        cw = max(16, int(round(w * keep_ratio)))
        ch = max(16, int(round(h * keep_ratio)))
        if corner == "bottom_left" or is_timemark:
            # Trim Timemark top-right logo (y < 11.5%) & right-edge vertical serial (x > 95.5%),
            # while anchoring from top-right so the bottom-left timestamp block is also cropped out.
            x1 = max(16, int(round(w * 0.955)))
            y0 = min(h - 16, int(round(h * 0.115)))
            eff_keep = min(keep_ratio, 0.56)
            cw = max(16, min(x1, int(round(w * eff_keep))))
            ch = max(16, min(h - y0, int(round(h * eff_keep))))
            cropped = im.crop((x1 - cw, y0, x1, y0 + ch))
        else:
            # Anchor top-left (0, 0) so bottom-right timestamp is cropped out
            cropped = im.crop((0, 0, cw, ch))
        out_size = cropped.size
        buf = io.BytesIO()
        cropped.convert("RGB").save(buf, format="JPEG", quality=95)
        return buf.getvalue(), True, det, out_size
