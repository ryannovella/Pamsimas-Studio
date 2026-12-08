import os
import io
import json
import uuid
import re
import base64
import zipfile
import threading
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor
from bottle import Bottle, request, response, static_file, run, BaseRequest
from PIL import Image

BaseRequest.MEMFILE_MAX = 100 * 1024 * 1024

from app.backend.config import (
    WEB_DIR, DOCX_MEDIA_DIR, DOCX_UPLOADS_DIR,
    OUTPUT_DIR, SERVER_HOST, SERVER_PORT
)
from app.backend.stamper import stamp_to_bytes, apply_stamp
from app.backend.stamp_detector import detect_timestamp, crop_existing_stamp_from_corner
from app.backend.docx_service import KNOWN_LOCATIONS, run_periodic_cleanup
from app.backend.geocoding_service import reverse_geocode, search_location
from app.backend.logger import log_error, get_recent_logs, clear_logs, ERROR_LOG_PATH
from app.backend.date_utils import INDONESIAN_HOLIDAYS, get_village_kondisi_per_date
from app.backend.text_sanitizer import sanitize_pamsimas_text
from app.backend.ai_narrative import draft_village_narrative
from app.backend.report_generator import generate_monev_docx, normalize_image_aspect_ratio
from app.backend.docx_inspector import inspect_and_import_monev_docx, merge_inspected_monev_reports
from app.backend.updater import get_version_info, check_for_updates, apply_update, _is_cloud_environment
from app.backend.personel_service import (
    load_personel_list, add_personel_entry, edit_personel_entry, delete_personel_entry,
    refine_personel_name_kbbi, validate_personel_input
)

app = Bottle()


def _trigger_background_cleanup(force: bool = False):
    is_cloud = _is_cloud_environment()
    t = threading.Thread(
        target=run_periodic_cleanup,
        kwargs={"force": force, "prune_outputs": is_cloud},
        daemon=True
    )
    t.start()


_trigger_background_cleanup(force=True)


# =========================================================
# STATIC FILE SERVING (NO-CACHE FOR INSTANT UPDATES)
# =========================================================
def no_cache_static(filename, root):
    res = static_file(filename, root=root)
    res.set_header("Cache-Control", "no-cache, no-store, must-revalidate, max-age=0")
    res.set_header("Pragma", "no-cache")
    res.set_header("Expires", "0")
    return res


@app.route("/temp_media/<filepath:path>")
def serve_temp_media(filepath):
    return no_cache_static(filepath, root=DOCX_MEDIA_DIR)


@app.route("/")
def index():
    return no_cache_static("index.html", root=WEB_DIR)


@app.route("/favicon.ico")
def serve_favicon():
    return static_file("favicon.ico", root=WEB_DIR)


@app.route("/style.css")
def serve_css():
    return no_cache_static("style.css", root=WEB_DIR)


@app.route("/js/<filepath:path>")
def serve_js_modules(filepath):
    return no_cache_static(filepath, root=os.path.join(WEB_DIR, "js"))


# =========================================================
# GEOCODING & REVERSE GEOCODING APIS
# =========================================================
@app.route("/api/geocoding/reverse", method="GET")
def api_reverse_geocode():
    try:
        lat = float(request.query.get("lat", 0.0))
        lon = float(request.query.get("lon", 0.0))
        res = reverse_geocode(lat, lon)
        response.content_type = "application/json"
        return json.dumps(res)
    except Exception as e:
        log_error("api_reverse_geocode", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


@app.route("/api/geocoding/search", method="GET")
def api_search_location():
    try:
        q = request.query.get("q", "").strip()
        res = search_location(q)
        response.content_type = "application/json"
        return json.dumps(res)
    except Exception as e:
        log_error("api_search_location", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


# =========================================================
# PHOTO STAMP API
# =========================================================
@app.route("/api/photo/stamp", method="POST")
def stamp_single():
    try:
        upload = request.files.get("image")
        if not upload:
            response.status = 400
            response.content_type = "application/json"
            return json.dumps({"success": False, "error": "No image uploaded"})

        try:
            raw_scale = float(request.forms.get("font_scale") or request.forms.get("fontScale") or 1.0)
        except (TypeError, ValueError):
            raw_scale = 1.0
        font_scale_val = max(0.5, min(2.0, raw_scale))

        try:
            img = Image.open(upload.file)
            img.load()
        except Exception:
            response.status = 400
            response.content_type = "application/json"
            return json.dumps({"success": False, "error": "Berkas gambar tidak valid atau rusak"})

        result_bytes = stamp_to_bytes(
            img,
            request.forms.get("time_str", "Sabtu, 15 Agustus 2026 09:30:15 WIB"),
            request.forms.get("lat", "-7.391520"),
            request.forms.get("lon", "110.312050"),
            request.forms.get("dusun", "Dusun Bedoyo"),
            request.forms.get("desa", "Baleagung"),
            request.forms.get("kecamatan", "Grabag"),
            request.forms.get("kabupaten", "Kabupaten Magelang"),
            request.forms.get("provinsi", "Jawa Tengah"),
            font_scale=font_scale_val,
            custom_address=request.forms.get("custom_address")
        )

        response.content_type = "image/jpeg"
        return result_bytes
    except Exception as e:
        log_error("stamp_single", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


# =========================================================
# SYSTEM & CLIENT ERROR LOGGING APIS
# =========================================================
@app.route("/api/logs/errors", method="GET")
def api_get_error_logs():
    try:
        try:
            lines_req = int(request.query.get("lines", 200))
        except (TypeError, ValueError):
            lines_req = 200
        lines_req = max(10, min(1000, lines_req))
        logs = get_recent_logs(lines=lines_req)
        response.content_type = "application/json"
        log_path = "cloud-log" if _is_cloud_environment() else ERROR_LOG_PATH
        return json.dumps({"success": True, "logs": logs, "path": log_path, "log_file": log_path})
    except Exception as e:
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


@app.route("/api/logs/errors", method="DELETE")
def api_clear_error_logs():
    try:
        if _is_cloud_environment():
            response.status = 403
            response.content_type = "application/json"
            return json.dumps({"success": False, "error": "Penghapusan log dinonaktifkan pada mode publik."})
        clear_logs()
        response.content_type = "application/json"
        return json.dumps({"success": True, "message": "Log berhasil dibersihkan."})
    except Exception as e:
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


@app.route("/api/logs/client_error", method="POST")
def api_log_client_error():
    try:
        req = request.json or {}
        msg = req.get("message", "Unknown frontend error")
        details = req.get("details", "")
        stack = req.get("stack", "")
        log_error(f"FRONTEND: {msg}", details=f"{details}\nStack: {stack}")
        response.content_type = "application/json"
        return json.dumps({"success": True})
    except Exception as e:
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


# =========================================================
# SYSTEM VERSION & GITHUB UPDATE APIS
# =========================================================
@app.route("/api/system/version", method="GET")
def api_system_version():
    try:
        data = get_version_info()
        response.content_type = "application/json"
        return json.dumps(data)
    except Exception as e:
        log_error("api_system_version", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


@app.route("/api/system/check_update", method=["GET", "POST"])
def api_system_check_update():
    try:
        data = check_for_updates()
        response.content_type = "application/json"
        return json.dumps(data)
    except Exception as e:
        log_error("api_system_check_update", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


@app.route("/api/system/apply_update", method="POST")
def api_system_apply_update():
    try:
        data = apply_update()
        response.content_type = "application/json"
        return json.dumps(data)
    except Exception as e:
        log_error("api_system_apply_update", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


# =========================================================
# REPORT BUILDER REST APIS (MONEV WORD GENERATOR)
# =========================================================
@app.route("/api/locations", method="GET")
def api_get_locations():
    """Returns master location list (with coordinates) and official holidays SSOT."""
    try:
        response.content_type = "application/json"
        return json.dumps({
            "success": True,
            "locations": KNOWN_LOCATIONS,
            "holidays": sorted(INDONESIAN_HOLIDAYS),
        })
    except Exception as e:
        log_error("api_get_locations", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


@app.route("/api/config/holidays", method="GET")
def api_get_holidays():
    """Returns official Indonesian national holidays list from data/holidays.json."""
    response.content_type = "application/json"
    return json.dumps({"success": True, "holidays": sorted(INDONESIAN_HOLIDAYS)})


@app.route("/api/personel", method="GET")
def api_get_personel():
    """Returns master personnel list synced with GitHub data-store and local cache."""
    try:
        force_refresh = request.query.get("refresh", "").strip() in ("1", "true", "yes")
        names, storage_meta = load_personel_list(force_refresh=force_refresh)
        response.content_type = "application/json"
        return json.dumps({
            "success": True,
            "personel": names,
            "storage": storage_meta
        })
    except Exception as e:
        log_error("api_get_personel", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


@app.route("/api/personel/check_kbbi", method="POST")
def api_check_personel_kbbi():
    """Validates and formats a personnel name with hybrid KBBI/EYD V + conditional Gemini AI check."""
    try:
        req = request.json or {}
        raw_name = (req.get("name") or "").strip()
        err = validate_personel_input(raw_name)
        if err:
            response.status = 400
            response.content_type = "application/json"
            return json.dumps({"success": False, "error": err})
        use_ai = req.get("use_ai", True)
        result = refine_personel_name_kbbi(raw_name, use_ai=bool(use_ai))
        response.content_type = "application/json"
        return json.dumps({"success": True, **result})
    except Exception as e:
        log_error("api_check_personel_kbbi", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


@app.route("/api/personel", method="POST")
def api_add_personel():
    """Validates name via hybrid KBBI/EYD V and permanently saves locally + GitHub data-store."""
    try:
        req = request.json or {}
        raw_name = (req.get("name") or "").strip()
        force = bool(req.get("force", False))
        use_ai = bool(req.get("use_ai", True))
        status_code, payload = add_personel_entry(raw_name, force=force, use_ai=use_ai)
        response.status = status_code
        response.content_type = "application/json"
        return json.dumps(payload)
    except Exception as e:
        log_error("api_add_personel", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


@app.route("/api/personel", method="PUT")
def api_edit_personel():
    """Updates an existing personnel name via hybrid KBBI/EYD V and syncs locally + GitHub data-store."""
    try:
        req = request.json or {}
        old_name = (req.get("old_name") or "").strip()
        new_name = (req.get("new_name") or "").strip()
        force = bool(req.get("force", False))
        use_ai = bool(req.get("use_ai", True))
        pin = (req.get("pin") or "").strip()
        status_code, payload = edit_personel_entry(
            old_name, new_name, force=force, use_ai=use_ai, pin=pin
        )
        response.status = status_code
        response.content_type = "application/json"
        return json.dumps(payload)
    except Exception as e:
        log_error("api_edit_personel", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


@app.route("/api/personel", method="DELETE")
def api_delete_personel():
    """Removes a personnel name permanently from local cache & GitHub data-store."""
    try:
        req = request.json or {}
        target_name = (req.get("name") or "").strip()
        pin = (req.get("pin") or "").strip()
        status_code, payload = delete_personel_entry(target_name, pin=pin)
        response.status = status_code
        response.content_type = "application/json"
        return json.dumps(payload)
    except Exception as e:
        log_error("api_delete_personel", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


@app.route("/api/report/draft_narrative", method="POST")
def api_report_draft_narrative():
    """Drafts official Monev report narrative via Gemini API."""
    try:
        req = request.json or {}
        res = draft_village_narrative(
            notes=req.get("notes", ""),
            desa=req.get("desa", ""),
            kecamatan=req.get("kecamatan", ""),
            kabupaten=req.get("kabupaten", ""),
            tanggal=req.get("tanggal", ""),
            tahun=req.get("tahun", "2026"),
            extra_data=req.get("extra_data", {}),
            api_key=req.get("api_key")
        )
        if not res.get("success") or res.get("fallback"):
            response.status = 503
            response.content_type = "application/json"
            return json.dumps({
                "success": False,
                "offline": True,
                "error": res.get("error") or "Koneksi internet tidak terhubung atau layanan AI sedang tidak dapat dijangkau."
            })
        response.content_type = "application/json"
        return json.dumps(res)
    except Exception as e:
        log_error("api_report_draft_narrative", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


def _resolve_photo_bytes_list(photos_req):
    """Resolves uploaded dataUrl, temp_media URL, raw bytes, or safe server paths into photo dicts with bytes."""
    processed_photos = []
    media_root = os.path.abspath(DOCX_MEDIA_DIR)
    uploads_root = os.path.abspath(DOCX_UPLOADS_DIR)

    for p in photos_req or []:
        p_data = dict(p)
        url = p.get("dataUrl") or p.get("url") or ""
        target_bytes = None
        if "/temp_media/" in url:
            clean_rel = url.split("/temp_media/", 1)[1].split("?")[0].lstrip("/\\")
            exact_path = os.path.abspath(os.path.join(DOCX_MEDIA_DIR, os.path.normpath(clean_rel)))
            try:
                is_within_media = os.path.commonpath([media_root, exact_path]) == media_root
            except Exception:
                is_within_media = False

            if is_within_media and os.path.isfile(exact_path):
                with open(exact_path, "rb") as f:
                    target_bytes = f.read()
            else:
                fname = os.path.basename(clean_rel)
                for root_dir, _, fs in os.walk(DOCX_MEDIA_DIR):
                    if fname in fs:
                        cand_p = os.path.join(root_dir, fname)
                        try:
                            with open(cand_p, "rb") as f:
                                target_bytes = f.read()
                            break
                        except Exception:
                            pass
        elif url.startswith("data:"):
            try:
                b64_part = url.split(",", 1)[1] if "," in url else url
                target_bytes = base64.b64decode(b64_part)
            except Exception:
                pass
        elif p.get("bytes"):
            b_val = p.get("bytes")
            target_bytes = bytes(b_val) if isinstance(b_val, list) else b_val

        if target_bytes:
            p_data["bytes"] = target_bytes
            processed_photos.append(p_data)
        elif p.get("path"):
            cand_path = os.path.abspath(p["path"])
            is_safe = False
            for ar in (media_root, uploads_root):
                try:
                    if os.path.commonpath([ar, cand_path]) == ar:
                        is_safe = True
                        break
                except Exception:
                    pass
            if is_safe and os.path.isfile(cand_path):
                try:
                    with open(cand_path, "rb") as f:
                        p_data["bytes"] = f.read()
                    processed_photos.append(p_data)
                except Exception:
                    pass
    return processed_photos


def _render_stamped_photo_bytes(photo_item: dict, output_format: str = "JPEG") -> bytes:
    """Renders a single photo with normalized 4:3 RGB format and optional official Pamsimas watermark."""
    img_bytes = photo_item["bytes"]
    is_original = bool(
        photo_item.get("already_stamped")
        or photo_item.get("keep_original")
        or photo_item.get("is_original")
    )

    pil_img = Image.open(io.BytesIO(img_bytes))
    pil_img.load()
    pil_img = normalize_image_aspect_ratio(pil_img)

    if pil_img.mode in ("RGBA", "LA", "P"):
        bg = Image.new("RGB", pil_img.size, (255, 255, 255))
        if pil_img.mode == "P":
            pil_img = pil_img.convert("RGBA")
        alpha_mask = pil_img.split()[-1] if pil_img.mode in ("RGBA", "LA") else None
        bg.paste(pil_img, mask=alpha_mask)
        pil_img = bg
    elif pil_img.mode != "RGB":
        pil_img = pil_img.convert("RGB")

    t_str = (photo_item.get("time_str") or "").strip()
    if not is_original and t_str:
        lat_val = str(photo_item.get("lat") or "-7.500000")
        lon_val = str(photo_item.get("lon") or "110.500000")
        d_val = (photo_item.get("dusun") or "").strip()
        raw_ds = (photo_item.get("desa") or "").strip()
        ds_val = raw_ds if (not raw_ds or raw_ds.lower().startswith("desa")) else f"Desa {raw_ds}"
        kc_val = (photo_item.get("kecamatan") or "").strip()

        raw_kb = (photo_item.get("kabupaten") or "").strip()
        if raw_kb:
            clean_kb = re.sub(r"^(?:Kabupaten|Kota)\s*", "", raw_kb, flags=re.I).strip()
            kb_val = f"Kota {clean_kb}" if raw_kb.lower().startswith("kota") else f"Kabupaten {clean_kb}"
        else:
            kb_val = ""

        prov_val = (photo_item.get("provinsi") or "Jawa Tengah").strip()
        c_addr = photo_item.get("custom_address") or photo_item.get("address") or ""
        try:
            f_scale = max(0.5, min(2.0, float(photo_item.get("font_scale") or 1.0)))
        except (TypeError, ValueError):
            f_scale = 1.0

        stamped_img = apply_stamp(
            pil_img,
            time_str=t_str,
            lat=lat_val,
            lon=lon_val,
            dusun=d_val,
            desa=ds_val,
            kecamatan=kc_val,
            kabupaten=kb_val,
            provinsi=prov_val,
            font_scale=f_scale,
            custom_address=c_addr,
            address_mode=photo_item.get("address_mode", "natural")
        )
        out_img = stamped_img.convert("RGB")
        stamped_img.close()
    else:
        out_img = pil_img

    buf = io.BytesIO()
    fmt = (output_format or "JPEG").upper()
    if fmt == "PNG":
        out_img.save(buf, format="PNG", optimize=True)
    else:
        out_img.save(buf, format="JPEG", quality=92)
    out_img.close()
    return buf.getvalue()


def _build_stamped_filename(raw_name: str, idx: int, used_names: set) -> str:
    """Produces a unique `<base>_stamped.jpg` filename safe for HTTP headers and ZIP entries."""
    base = os.path.splitext(os.path.basename(raw_name or f"foto_{idx + 1}.jpg"))[0]
    base = re.sub(r"[^A-Za-z0-9_\-. ]+", "_", base).strip(" ._") or f"foto_{idx + 1}"
    if base.lower().endswith("_stamped"):
        base = base[:-8] or f"foto_{idx + 1}"
    candidate = f"{base}_stamped.jpg"
    counter = 2
    while candidate.lower() in used_names:
        candidate = f"{base}_{counter}_stamped.jpg"
        counter += 1
    used_names.add(candidate.lower())
    return candidate


@app.route("/api/photo/export", method="POST")
def api_photo_export():
    """Renders 1 or more photos with official timestamps/geotags and returns JPG (single) or ZIP (batch)."""
    try:
        req = request.json or {}
        photos_req = req.get("photos", [])
        if not photos_req:
            response.status = 400
            response.content_type = "application/json"
            return json.dumps({"success": False, "error": "Tidak ada foto yang dikirim untuk diekspor."})

        processed_photos = _resolve_photo_bytes_list(photos_req)
        if not processed_photos:
            response.status = 400
            response.content_type = "application/json"
            return json.dumps({"success": False, "error": "Data foto tidak valid atau gagal dibaca."})

        if len(processed_photos) == 1:
            rendered = [_render_stamped_photo_bytes(processed_photos[0])]
        else:
            with ThreadPoolExecutor(max_workers=min(4, len(processed_photos))) as executor:
                rendered = list(executor.map(_render_stamped_photo_bytes, processed_photos))

        used_names = set()
        out_names = [
            _build_stamped_filename(p.get("filename", ""), idx, used_names)
            for idx, p in enumerate(processed_photos)
        ]

        if len(rendered) == 1:
            dl_name = out_names[0]
            response.content_type = "image/jpeg"
            response.set_header("Content-Disposition", f'attachment; filename="{dl_name}"')
            return rendered[0]

        raw_archive = (req.get("archive_name") or "").strip()
        safe_archive = re.sub(r"[^A-Za-z0-9_\-.]+", "_", raw_archive).strip("._")
        if not safe_archive:
            safe_archive = f"Timestamp_Foto_{datetime.now().strftime('%Y-%m-%d')}"
        if not safe_archive.lower().endswith(".zip"):
            safe_archive += ".zip"

        zip_buf = io.BytesIO()
        with zipfile.ZipFile(zip_buf, mode="w", compression=zipfile.ZIP_DEFLATED) as zf:
            for fname, img_bytes in zip(out_names, rendered):
                zf.writestr(fname, img_bytes)

        zip_bytes = zip_buf.getvalue()
        response.content_type = "application/zip"
        response.set_header("Content-Disposition", f'attachment; filename="{safe_archive}"')
        return zip_bytes
    except Exception as e:
        log_error("api_photo_export", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


@app.route("/api/report/generate_docx", method="POST")
def api_report_generate_docx():
    """Builds and packages complete Word (.docx) Monev report with parallel AI drafting & photo stamping."""
    try:
        _trigger_background_cleanup(force=False)
        req = request.json or {}
        report_data = req.get("report_data", {})
        photos_req = req.get("photos", [])

        kab = report_data.get("kabupaten", "")
        thn = report_data.get("tahun", "2026")
        villages = report_data.get("villages", [])

        # Identify villages that need AI narrative drafting and run them in parallel
        draft_jobs = []
        for idx, v in enumerate(villages):
            notes = (v.get("notes") or "").strip()
            narrative = (v.get("narrative") or "").strip()
            v_kondisi_date = get_village_kondisi_per_date(v, report_data)
            if notes and (not narrative or narrative == notes or len(narrative) < 60):
                draft_jobs.append((idx, v, notes, (v.get("kabupaten") or kab).strip(), v_kondisi_date))

        if len(draft_jobs) == 1:
            idx, v, notes, v_kab, v_kondisi_date = draft_jobs[0]
            res_draft = draft_village_narrative(
                notes=notes,
                desa=v.get("desa", ""),
                kecamatan=v.get("kecamatan", ""),
                kabupaten=v_kab,
                tanggal=v_kondisi_date,
                tahun=thn
            )
            if res_draft.get("success") and res_draft.get("narrative"):
                v["narrative"] = res_draft["narrative"]
            else:
                err_msg = res_draft.get("error") or "Koneksi internet tidak terhubung atau layanan AI sedang tidak dapat dijangkau. Pembuatan laporan dihentikan."
                response.status = 503
                response.content_type = "application/json"
                return json.dumps({"success": False, "offline": True, "error": err_msg})
        elif len(draft_jobs) > 1:
            def _run_draft(job):
                idx, v, notes, v_kab, v_kondisi_date = job
                return idx, draft_village_narrative(
                    notes=notes,
                    desa=v.get("desa", ""),
                    kecamatan=v.get("kecamatan", ""),
                    kabupaten=v_kab,
                    tanggal=v_kondisi_date,
                    tahun=thn
                )

            with ThreadPoolExecutor(max_workers=min(4, len(draft_jobs))) as executor:
                draft_results = list(executor.map(_run_draft, draft_jobs))

            for idx, res_draft in draft_results:
                if res_draft.get("success") and res_draft.get("narrative"):
                    villages[idx]["narrative"] = res_draft["narrative"]
                else:
                    err_msg = res_draft.get("error") or "Koneksi internet tidak terhubung atau layanan AI sedang tidak dapat dijangkau. Pembuatan laporan dihentikan."
                    response.status = 503
                    response.content_type = "application/json"
                    return json.dumps({"success": False, "offline": True, "error": err_msg})

        for v in villages:
            if v.get("narrative"):
                v_kondisi_date = get_village_kondisi_per_date(v, report_data)
                v["narrative"] = sanitize_pamsimas_text(v["narrative"])
                v["narrative"] = re.sub(
                    r'(kondisi\s+per\s+)[A-Za-z0-9\s–\-]+?(\s+(?:adalah\s+sebagai\s+berikut|menunjukkan|sebagai\s+berikut|merupakan|yakni)|[.:])',
                    rf'\g<1>{v_kondisi_date}\g<2>',
                    v["narrative"],
                    flags=re.I
                )

        processed_photos = _resolve_photo_bytes_list(photos_req)

        output_file = generate_monev_docx(report_data, processed_photos)
        fn = os.path.basename(output_file)

        response.content_type = "application/json"
        return json.dumps({
            "success": True,
            "filename": fn,
            "download_url": f"/api/report/download/{fn}",
            "villages": report_data.get("villages", [])
        })
    except Exception as e:
        log_error("api_report_generate_docx", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


@app.route("/api/report/download/<filename:path>", method="GET")
def api_report_download(filename):
    """Serves generated Monev report docx for download."""
    safe_name = os.path.basename(filename or "")
    if not safe_name or safe_name != filename or not safe_name.lower().endswith(".docx"):
        response.status = 400
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": "Nama berkas unduhan tidak valid."})
    output_root = os.path.abspath(OUTPUT_DIR)
    target_path = os.path.abspath(os.path.join(output_root, safe_name))
    try:
        is_inside = os.path.commonpath([output_root, target_path]) == output_root
    except Exception:
        is_inside = False
    if not is_inside or not os.path.isfile(target_path):
        response.status = 404
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": "Berkas laporan tidak ditemukan."})
    return static_file(safe_name, root=OUTPUT_DIR, download=safe_name)


@app.route("/api/report/import_existing_docx", method="POST")
def api_report_import_existing_docx():
    """Uploads 1-3 existing Monev Word (.docx) documents, inspects & merges them, then immediately removes temp uploads."""
    saved_temp_paths = []
    try:
        _trigger_background_cleanup(force=False)
        uploads = []
        if hasattr(request.files, "getall"):
            uploads = request.files.getall("files") or request.files.getall("file")
        if not uploads:
            single = request.files.get("files") or request.files.get("file") or request.files.get("doc_file")
            if single:
                uploads = [single]

        if not uploads:
            response.status = 400
            response.content_type = "application/json"
            return json.dumps({"success": False, "error": "Harap pilih berkas Word (.docx) yang valid"})

        if len(uploads) > 3:
            response.status = 400
            response.content_type = "application/json"
            return json.dumps({"success": False, "error": "Maksimal 3 dokumen yang dapat digabungkan sekaligus"})

        os.makedirs(DOCX_UPLOADS_DIR, exist_ok=True)
        uploads_root = os.path.abspath(DOCX_UPLOADS_DIR)

        inspected_reports = []
        for upload in uploads:
            raw_filename = os.path.basename(getattr(upload, "filename", "") or "")
            if not upload or not raw_filename.lower().endswith(".docx"):
                response.status = 400
                response.content_type = "application/json"
                return json.dumps({"success": False, "error": f"Berkas '{raw_filename or 'unknown'}' bukan berkas Word (.docx) yang valid"})

            safe_filename = re.sub(r"[^A-Za-z0-9._\-\s()]", "_", raw_filename).strip() or "dokumen.docx"
            save_path = os.path.abspath(os.path.join(uploads_root, f"inspect_{uuid.uuid4().hex[:8]}_{safe_filename}"))
            if os.path.commonpath([uploads_root, save_path]) != uploads_root:
                response.status = 400
                response.content_type = "application/json"
                return json.dumps({"success": False, "error": "Nama berkas tidak valid."})
            upload.save(save_path)
            saved_temp_paths.append(save_path)

            res = inspect_and_import_monev_docx(save_path)
            if not res.get("success"):
                response.status = 400
                response.content_type = "application/json"
                return json.dumps({"success": False, "error": f"Gagal membaca '{safe_filename}': {res.get('error')}"})
            res["filename"] = safe_filename
            inspected_reports.append(res)

        if len(inspected_reports) == 1:
            final_res = inspected_reports[0]
        else:
            final_res = merge_inspected_monev_reports(inspected_reports)
            if not final_res.get("success"):
                response.status = 400
                response.content_type = "application/json"
                return json.dumps(final_res)

        response.content_type = "application/json"
        return json.dumps(final_res)
    except Exception as e:
        log_error("api_report_import_existing_docx", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})
    finally:
        for tmp_p in saved_temp_paths:
            try:
                if os.path.isfile(tmp_p):
                    os.remove(tmp_p)
            except Exception:
                pass


def _crop_existing_stamp_from_corner(raw_bytes: bytes) -> tuple:
    """Detects an existing embedded timestamp and crops from the opposite corner to remove it cleanly."""
    cropped_bytes, was_cropped, _, _ = crop_existing_stamp_from_corner(raw_bytes)
    return cropped_bytes, was_cropped


@app.route("/api/photo/auto_crop_stamp", method="POST")
def api_photo_auto_crop_stamp():
    """Detects an existing timestamp (Timemark / GPS Camera / Pamsimas) on an uploaded image and returns a cropped JPEG data URL if found."""
    try:
        upload = request.files.get("file")
        if upload:
            raw_bytes = upload.file.read()
        else:
            payload = request.json or {}
            data_url = (payload.get("dataUrl") or "").strip()
            if not data_url:
                response.status = 400
                response.content_type = "application/json"
                return json.dumps({"success": False, "error": "Data gambar kosong"})
            if "," in data_url:
                data_url = data_url.split(",", 1)[1]
            raw_bytes = base64.b64decode(data_url)

        cropped_bytes, was_cropped, det, (out_w, out_h) = crop_existing_stamp_from_corner(raw_bytes)
        res_obj = {
            "success": True,
            "has_timestamp": bool(det.get("has_timestamp", False)),
            "is_timemark": bool(det.get("is_timemark", False)),
            "stamp_corner": det.get("stamp_corner"),
            "cropped": bool(was_cropped),
            "width": out_w,
            "height": out_h,
        }
        if was_cropped:
            b64 = base64.b64encode(cropped_bytes).decode("ascii")
            res_obj["croppedDataUrl"] = f"data:image/jpeg;base64,{b64}"

        response.content_type = "application/json"
        return json.dumps(res_obj)
    except Exception as e:
        log_error("api_photo_auto_crop_stamp", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})


def stamp_docx_photos_in_place(src_docx_path: str, out_docx_path: str, photos_meta: list = None) -> dict:
    """Stamps field photos inside an existing .docx in-place while preserving all other document content."""
    auto_mode = photos_meta is None
    if auto_mode:
        inspected = inspect_and_import_monev_docx(src_docx_path)
        if not inspected.get("success"):
            return {"success": False, "error": inspected.get("error", "Gagal membaca berkas .docx")}
        photos_meta = inspected.get("photos", [])

    meta_by_media = {}
    for idx, p in enumerate(photos_meta):
        fname = os.path.basename((p.get("filename") or "").strip())
        if not fname:
            continue
        meta_by_media[f"word/media/{fname}"] = {
            "bytes": None,
            "time_str": p.get("time_str") or p.get("timeStr") or "",
            "lat": p.get("lat") or "",
            "lon": p.get("lon") or "",
            "dusun": p.get("dusun") or "",
            "desa": p.get("desa") or "",
            "kecamatan": p.get("kecamatan") or "",
            "kabupaten": p.get("kabupaten") or "",
            "provinsi": p.get("provinsi") or "Jawa Tengah",
            "custom_address": p.get("custom_address") or p.get("customAddress") or "",
            "address_mode": p.get("address_mode") or p.get("addressMode") or "natural",
            "font_scale": p.get("font_scale") or p.get("fontScale") or 1.0,
            "already_stamped": False if auto_mode else bool(p.get("skipStamp") or p.get("alreadyStamped")),
            "crop_existing_stamp": bool(p.get("crop_existing_stamp", True)),
        }

    stamped_count = 0
    cropped_count = 0
    os.makedirs(os.path.dirname(os.path.abspath(out_docx_path)), exist_ok=True)
    with zipfile.ZipFile(src_docx_path, "r") as zin, zipfile.ZipFile(out_docx_path, "w", compression=zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            raw_bytes = zin.read(item.filename)
            if item.filename in meta_by_media:
                p_item = dict(meta_by_media[item.filename])
                if not p_item["already_stamped"] and (p_item["time_str"] or "").strip():
                    img_bytes = raw_bytes
                    if p_item.get("crop_existing_stamp", True):
                        img_bytes, was_cropped = _crop_existing_stamp_from_corner(raw_bytes)
                        if was_cropped:
                            cropped_count += 1
                    p_item["bytes"] = img_bytes
                    out_fmt = "PNG" if item.filename.lower().endswith(".png") else "JPEG"
                    rendered = _render_stamped_photo_bytes(p_item, output_format=out_fmt)
                    zout.writestr(item.filename, rendered)
                    stamped_count += 1
                    continue
            zout.writestr(item.filename, raw_bytes)

    return {"success": True, "stamped_count": stamped_count, "cropped_count": cropped_count, "output_path": out_docx_path}


@app.route("/api/report/stamp_docx_photos", method="POST")
def api_report_stamp_docx_photos():
    """Uploads a .docx report, stamps its field photos in-place, and returns a download link."""
    save_path = None
    try:
        _trigger_background_cleanup(force=False)
        upload = request.files.get("file") or request.files.get("files")
        raw_filename = os.path.basename(getattr(upload, "filename", "") or "") if upload else ""
        if not upload or not raw_filename.lower().endswith(".docx"):
            response.status = 400
            response.content_type = "application/json"
            return json.dumps({"success": False, "error": "Harap unggah berkas Word (.docx) yang valid"})

        raw_photos_json = (request.forms.get("photos_json") or "").strip()
        photos_meta = None
        if raw_photos_json:
            photos_meta = json.loads(raw_photos_json)
            if not isinstance(photos_meta, list):
                response.status = 400
                response.content_type = "application/json"
                return json.dumps({"success": False, "error": "Format photos_json tidak valid"})

        os.makedirs(DOCX_UPLOADS_DIR, exist_ok=True)
        os.makedirs(OUTPUT_DIR, exist_ok=True)
        uploads_root = os.path.abspath(DOCX_UPLOADS_DIR)
        safe_filename = re.sub(r"[^A-Za-z0-9._\-\s()]", "_", raw_filename).strip() or "laporan.docx"
        save_path = os.path.abspath(os.path.join(uploads_root, f"stamp_{uuid.uuid4().hex[:8]}_{safe_filename}"))
        if os.path.commonpath([uploads_root, save_path]) != uploads_root:
            response.status = 400
            response.content_type = "application/json"
            return json.dumps({"success": False, "error": "Nama berkas tidak valid"})
        upload.save(save_path)

        base_name = os.path.splitext(safe_filename)[0]
        out_name = f"{base_name}_Stamped_{uuid.uuid4().hex[:6]}.docx"
        out_path = os.path.abspath(os.path.join(OUTPUT_DIR, out_name))

        res = stamp_docx_photos_in_place(save_path, out_path, photos_meta=photos_meta)
        if not res.get("success"):
            response.status = 400
            response.content_type = "application/json"
            return json.dumps(res)

        response.content_type = "application/json"
        return json.dumps({
            "success": True,
            "filename": out_name,
            "stamped_count": res["stamped_count"],
            "cropped_count": res.get("cropped_count", 0),
            "download_url": f"/api/report/download/{out_name}",
        })
    except Exception as e:
        log_error("api_report_stamp_docx_photos", e)
        response.status = 500
        response.content_type = "application/json"
        return json.dumps({"success": False, "error": str(e)})
    finally:
        if save_path and os.path.isfile(save_path):
            try:
                os.remove(save_path)
            except Exception:
                pass


from socketserver import ThreadingMixIn
from wsgiref.simple_server import WSGIServer


class ThreadingWSGIServer(ThreadingMixIn, WSGIServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == "__main__":
    print(f"Pamsimas Studio (Laporan Word Monev) running on http://{SERVER_HOST}:{SERVER_PORT} ...")
    import time
    while True:
        try:
            run(app, host=SERVER_HOST, port=SERVER_PORT, debug=False, server_class=ThreadingWSGIServer)
        except KeyboardInterrupt:
            print("Server dihentikan.")
            break
        except Exception as e:
            print(f"[Server Resilience] WSGI exception caught ({e}). Merestart socket...")
            time.sleep(1.0)
