import os
import re
import uuid
import hashlib
import docx
from datetime import datetime, timedelta
from typing import Dict, Any, List, Optional
from app.backend.docx_service import parse_document, lookup_location, fuzzy_match_village, is_indonesian_word
from app.backend.logger import log_error
from app.backend.date_utils import (
    INDO_MONTH_MAP, INDO_MONTH_NAMES, parse_date_range_str, get_next_working_day_iso
)
from app.backend.text_sanitizer import normalize_personel_title


def parse_indo_date_to_iso(text: str) -> str:
    """Mengonversi teks tanggal Indonesia (e.g. '18 September 2026') ke ISO '2026-09-18'."""
    if not text:
        return ""
    m_range = re.search(r"(\d{1,2})\s*[-–—]\s*(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})", text)
    if m_range:
        day = int(m_range.group(1))
        m_str = m_range.group(3).lower()
        year = int(m_range.group(4))
    else:
        m = re.search(r"(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})", text)
        if not m:
            return ""
        day = int(m.group(1))
        m_str = m.group(2).lower()
        year = int(m.group(3))

    if m_str in INDO_MONTH_MAP:
        month = INDO_MONTH_MAP[m_str]
        return f"{year:04d}-{month:02d}-{day:02d}"
    return ""


def get_hplus1_iso(iso_date: str) -> str:
    """Menghitung H+1 hari kerja berikutnya (melewati akhir pekan & hari libur nasional Indonesia)."""
    if not iso_date:
        return ""
    try:
        return get_next_working_day_iso(iso_date)
    except Exception:
        try:
            parts = [int(p) for p in iso_date.split("-")]
            d = datetime(parts[0], parts[1], parts[2]) + timedelta(days=1)
            while d.weekday() >= 5:
                d += timedelta(days=1)
            return d.strftime("%Y-%m-%d")
        except Exception:
            return ""


def format_indo_date_from_iso(iso_str: str) -> str:
    """Mengonversi tanggal ISO (YYYY-MM-DD) ke teks format resmi Indonesia."""
    if not iso_str or len(iso_str) < 10:
        return ""
    try:
        parts = iso_str[:10].split("-")
        y, m, d = parts[0], int(parts[1]), int(parts[2])
        return f"{d:02d} {INDO_MONTH_NAMES[m]} {y}"
    except Exception:
        return iso_str


def is_para_or_run_highlighted(p) -> bool:
    """
    Memeriksa apakah sebuah Paragraph atau Run memiliki highlighter pen atau warna latar shading.
    Digunakan untuk mendeteksi placeholder teks template (misal SPT bertanggal lama yang perlu diganti).
    """
    try:
        p_pr = p._p.pPr
        if p_pr is not None:
            shd = p_pr.find('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}shd')
            if shd is not None:
                fill = shd.get('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}fill')
                if fill and fill.lower() not in ['auto', 'none', 'ffffff', '000000']:
                    return True

        for r in p.runs:
            if r.font.highlight_color is not None:
                return True
            r_pr = r._r.rPr
            if r_pr is not None:
                hl = r_pr.find('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}highlight')
                if hl is not None:
                    val = hl.get('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val')
                    if val and val.lower() not in ['none']:
                        return True
                shd = r_pr.find('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}shd')
                if shd is not None:
                    fill = shd.get('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}fill')
                    if fill and fill.lower() not in ['auto', 'none', 'ffffff', '000000']:
                        return True
    except Exception:
        pass
    return False


def inspect_and_import_monev_docx(docx_path: str) -> Dict[str, Any]:
    """
    Menganalisis dokumen Monev Word eksisting (.docx), mengekstrak data administrasi,
    jadwal dinas, tabel pelaksana, daftar desa beserta narasi capaian, dan galeri foto,
    serta menghasilkan laporan audit kelengkapan dokumen.
    """
    if not os.path.exists(docx_path):
        return {"success": False, "error": f"File tidak ditemukan: {docx_path}"}

    doc = docx.Document(docx_path)
    filename = os.path.basename(docx_path)
    clean_fn = re.sub(r"^inspect_[a-f0-9]+_", "", filename, flags=re.I)

    from app.backend.docx_service import KNOWN_LOCATIONS

    # 1. Judul, Kabupaten, dan Tahun
    kabupaten = ""
    tahun = "2026"
    for p in doc.paragraphs[:15]:
        t = p.text.strip()
        m_title = re.search(r"Monitoring dan Evaluasi Kegiatan Pamsimas\s+(?:Kabupaten|Kota)?\s*([A-Za-z\s]+?)\s+TA\s*(\d{4})", t, re.I)
        if m_title:
            kabupaten = m_title.group(1).strip()
            tahun = m_title.group(2).strip()
            break

    # Jika kabupaten belum ketemu di judul, cari pola "Kabupaten X" di seluruh teks dokumen
    if not kabupaten:
        for p in doc.paragraphs:
            m_kab_doc = re.search(r"\b(?:Kabupaten|Kab\.?)\s+([A-Za-z]+)", p.text, re.I)
            if m_kab_doc:
                kab_candidate = m_kab_doc.group(1).strip()
                if kab_candidate.lower() not in ["ini", "tersebut", "terkait", "pamsimas"]:
                    kabupaten = kab_candidate
                    break

    # Jika masih belum ketemu, cari di nama file (baik pola "Kabupaten X" maupun nama kabupaten langsung)
    if not kabupaten:
        m_fn = re.search(r"Kabupaten\s+([A-Za-z]+)", clean_fn, re.I)
        if m_fn:
            kabupaten = m_fn.group(1).strip()
        else:
            # Cocokkan token nama file dengan master kabupaten
            fn_tokens = re.split(r"[-_\s\.]+", os.path.splitext(clean_fn)[0])
            for loc in KNOWN_LOCATIONS:
                k_clean = re.sub(r"^(?:Kabupaten|Kota)\s*", "", loc.get("kabupaten", ""), flags=re.I).strip()
                if any(t.lower() == k_clean.lower() for t in fn_tokens if len(t) > 2):
                    kabupaten = k_clean
                    break

    # Deteksi tahun dari teks atau nama file jika belum ada
    if not tahun or tahun == "2026":
        m_th = re.search(r"\b(202\d)\b", clean_fn) or re.search(r"\b(202\d)\b", " ".join(p.text for p in doc.paragraphs[:20]))
        if m_th:
            tahun = m_th.group(1)

    # 2. Nomor & Tanggal SPT
    nomor_spt = ""
    tanggal_spt_raw = ""
    spt_is_highlighted = False

    for p in doc.paragraphs[:50]:
        t = p.text.strip()
        m_spt = re.search(r"\b(CK\d+[A-Za-z0-9\/\-\.]+202\d[A-Za-z0-9\/\-\.]*)\b", t)
        if m_spt and not nomor_spt:
            nomor_spt = m_spt.group(1).strip()
        m_tspt = re.search(
            r"tanggal\s+([0-9]{1,2}\s+[A-Za-z]+(?:\s+[0-9]{4})?\s*[-–—]\s*[0-9]{1,2}\s+[A-Za-z]+\s+[0-9]{4}|"
            r"[0-9]{1,2}\s*[-–—]\s*[0-9]{1,2}\s+[A-Za-z]+\s+[0-9]{4}|"
            r"[0-9]{1,2}\s+[A-Za-z]+\s+[0-9]{4})",
            t, re.I
        )
        if m_tspt:
            is_hl = is_para_or_run_highlighted(p)
            if is_hl:
                spt_is_highlighted = True
            elif not tanggal_spt_raw:
                tanggal_spt_raw = m_tspt.group(1).strip()

    # 3. Tanggal Laporan & Dibuat di
    tempat_pembuatan = "Semarang"
    tanggal_laporan_raw = ""
    for p in doc.paragraphs[-35:]:
        t = p.text.strip()
        m_tempat = re.search(r"Dibuat di\s+([A-Za-z]+)", t, re.I)
        if m_tempat:
            tempat_pembuatan = m_tempat.group(1).strip()
        m_tlap = re.search(r"pada tanggal\s+([0-9]{1,2}\s+[A-Za-z]+\s+[0-9]{4})", t, re.I)
        if m_tlap and not is_para_or_run_highlighted(p):
            tanggal_laporan_raw = m_tlap.group(1).strip()

    tanggal_laporan_iso = parse_indo_date_to_iso(tanggal_laporan_raw)

    # 4. Tanggal Dinas & SPT Berdasarkan Aturan Prioritas:
    # Prioritas 1: Judul File (Filename)
    # Prioritas 2: Catatan Lapangan (Section B) jika SPT ber-highlight
    # Fallback: Jika SPT ber-highlight & tidak ada tanggal di judul/catatan -> Default KOSONG (foto tidak ditimestamp)
    trip_start_iso = ""
    trip_end_iso = ""

    # Prioritas 1: Cek Judul File
    p_start, p_end = parse_date_range_str(clean_fn)
    if not p_start:
        s_iso = parse_indo_date_to_iso(clean_fn)
        if s_iso:
            parts = [int(x) for x in s_iso.split("-")]
            p_start = (parts[0], parts[1], parts[2])
            p_end = p_start

    if p_start:
        trip_start_iso = f"{p_start[0]:04d}-{p_start[1]:02d}-{p_start[2]:02d}"
        trip_end_iso = f"{p_end[0]:04d}-{p_end[1]:02d}-{p_end[2]:02d}" if p_end else trip_start_iso
    else:
        # Prioritas 2: Cek Catatan Lapangan / Section B jika ada
        in_b_sec = False
        for p in doc.paragraphs:
            txt_p = p.text.strip()
            if "B. HASIL YANG DICAPAI" in txt_p.upper():
                in_b_sec = True
                continue
            if in_b_sec and any(k in txt_p.upper() for k in ["C. KESIMPULAN", "PENUTUP", "DOKUMENTASI KEGIATAN"]):
                break
            if in_b_sec and txt_p and len(txt_p) > 20 and not is_para_or_run_highlighted(p):
                m_nd = re.search(r"\b([0-9]{1,2}(?:\s*[-–—]\s*[0-9]{1,2})?\s+[A-Za-z]+\s+202\d)\b", txt_p, re.I)
                if m_nd:
                    ns, ne = parse_date_range_str(m_nd.group(1))
                    if ns:
                        trip_start_iso = f"{ns[0]:04d}-{ns[1]:02d}-{ns[2]:02d}"
                        trip_end_iso = f"{ne[0]:04d}-{ne[1]:02d}-{ne[2]:02d}" if ne else trip_start_iso
                        break

        # Prioritas 3: Tanggal SPT dari tubuh dokumen HANYA jika TIDAK ber-highlight
        if not trip_start_iso and tanggal_spt_raw and not spt_is_highlighted:
            p_start, p_end = parse_date_range_str(tanggal_spt_raw)
            if p_start:
                trip_start_iso = f"{p_start[0]:04d}-{p_start[1]:02d}-{p_start[2]:02d}"
                trip_end_iso = f"{p_end[0]:04d}-{p_end[1]:02d}-{p_end[2]:02d}" if p_end else trip_start_iso

    # Sinkronisasi tanggal_spt_iso & tanggal_spt_raw
    if trip_start_iso:
        tanggal_spt_iso = trip_start_iso
        if not tanggal_spt_raw or spt_is_highlighted:
            if trip_end_iso and trip_end_iso != trip_start_iso:
                ps = [int(x) for x in trip_start_iso.split("-")]
                pe = [int(x) for x in trip_end_iso.split("-")]
                m_names = ["Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"]
                tanggal_spt_raw = f"{ps[2]:02d} – {pe[2]:02d} {m_names[pe[1] - 1]} {pe[0]}"
            else:
                tanggal_spt_raw = format_indo_date_from_iso(trip_start_iso)
    else:
        # Teks SPT ber-highlight dan tidak ada tanggal di judul/catatan -> Default KOSONG
        tanggal_spt_iso = ""
        tanggal_spt_raw = ""
        trip_start_iso = ""
        trip_end_iso = ""

    # Otomatisasi Tanggal Laporan: Jika pertanggalan kosong, tanggal laporan juga kosong
    auto_hplus1 = False
    if trip_start_iso:
        if not tanggal_laporan_iso:
            target_trip_end = trip_end_iso or trip_start_iso
            tanggal_laporan_iso = get_hplus1_iso(target_trip_end)
            auto_hplus1 = True
    else:
        tanggal_laporan_iso = ""

    # 5. Tabel Pelaksana
    pelaksana = []
    has_pelaksana_table = False

    # Load master personel for clean matching
    master_personel = []
    personel_file = os.path.join(os.path.dirname(__file__), "..", "..", "data", "Nama Personel.txt")
    if os.path.exists(personel_file):
        with open(personel_file, "r", encoding="utf-8") as f:
            for line in f:
                cl = re.sub(r"^\d+\.\s*", "", line).strip()
                cl = normalize_personel_title(cl)
                if cl and cl not in master_personel:
                    master_personel.append(cl)

    for t in doc.tables:
        header_text = " ".join([c.text.lower() for c in t.rows[0].cells])
        if any(k in header_text for k in ["nama", "pelaksana", "tanda tangan", "ttd", "jabatan"]):
            has_pelaksana_table = True
            for r in t.rows[1:]:
                c_texts = [c.text.strip() for c in r.cells if c.text.strip()]
                for val in c_texts:
                    if not re.match(r"^\d+\.?$", val) and len(val) > 3 and not re.search(r"^\d+\.\s*$", val):
                        if val not in pelaksana and not any(k in val.lower() for k in ["tanda tangan", "jabatan", "nip"]):
                            # Cocokkan dengan master personel agar gelar/ejaan rapi
                            matched = None
                            for mp in master_personel:
                                if val.lower() in mp.lower() or mp.lower() in val.lower():
                                    matched = mp
                                    break
                            pelaksana.append(matched or normalize_personel_title(val))
                        break
        elif len(t.columns) == 4 and len(t.rows) >= 1:
            first_row = [c.text.strip() for c in t.rows[0].cells]
            if re.match(r"^\d+\.", first_row[0]) and len(first_row[1]) > 3:
                has_pelaksana_table = True
                for r in t.rows:
                    name_val = r.cells[1].text.strip()
                    if name_val and name_val not in pelaksana:
                        matched = None
                        for mp in master_personel:
                            if name_val.lower() in mp.lower() or mp.lower() in name_val.lower():
                                matched = mp
                                break
                        pelaksana.append(matched or normalize_personel_title(name_val))

    # 6. Parse Photos & Locations using docx_service
    parsed_photos = []
    detected_villages = []
    has_dates = bool(trip_start_iso or tanggal_spt_iso)
    try:
        photos_raw, def_kab, def_prov, detected_villages, doc_date_info = parse_document(docx_path)
        for p in photos_raw:
            has_ts = bool(p.get("has_timestamp", False))
            # Jika tanggal laporan/dinas belum lengkap di dokumen eksisting, jangan langsung mentimestamp foto
            photo_time_str = p.get("time_str", "") if (has_dates or has_ts) else ""
            parsed_photos.append({
                "id": str(p.get("id", uuid.uuid4().hex[:8])),
                "filename": p.get("filename", ""),
                "url": p.get("url", ""),
                "cropped_url": p.get("cropped_url", ""),
                "cropped_width": p.get("cropped_width", p.get("width", 0)),
                "cropped_height": p.get("cropped_height", p.get("height", 0)),
                "width": p.get("width", 0),
                "height": p.get("height", 0),
                "desa": p.get("desa", ""),
                "kecamatan": p.get("kecamatan", ""),
                "dusun": p.get("dusun", ""),
                "timeStr": photo_time_str,
                "lat": p.get("lat", "-7.391520"),
                "lon": p.get("lon", "110.312050"),
                "kabupaten": p.get("kabupaten") or kabupaten,
                "provinsi": p.get("provinsi", "Jawa Tengah"),
                "has_timestamp": has_ts,
                "is_timemark": bool(p.get("is_timemark", False)),
                "stamp_corner": p.get("stamp_corner"),
                "alreadyStamped": has_ts,
                "is_cropped": bool(p.get("cropped_url")),
                "suggestedCrop": p.get("suggested_crop_bottom", 0.18),
                "suggestedCropKeepRatio": p.get("suggested_crop_keep_ratio", 1.0)
            })
    except Exception as e:
        log_error("inspect_parse_document", e)

    # 7. Section B. Hasil yang Dicapai (Desa & Narasi)
    villages = []
    current_desa = None
    current_narrative_paras = []
    in_hasil_section = False

    for p in doc.paragraphs:
        txt = p.text.strip()
        if "B. HASIL YANG DICAPAI" in txt.upper():
            in_hasil_section = True
            continue
        if any(k in txt.upper() for k in ["C. KESIMPULAN", "PENUTUP", "DOKUMENTASI KEGIATAN"]):
            if current_desa:
                current_desa["narrative"] = "\n".join(current_narrative_paras).strip()
                current_desa["notes"] = current_desa["narrative"]
                villages.append(current_desa)
                current_desa = None
                current_narrative_paras = []
            break

        if in_hasil_section and txt:
            # Heading desa harus diawali pola 'Desa <Nama>' (bukan kalimat narasi seperti 'Desa X berada di...')
            m_des = re.match(
                r"^(?:\d+[\.\)]\s*)?Desa\s+([A-Za-z0-9]+(?:\s+(?!(?:Kecamatan|Kec\.?|Kabupaten|Kab\.?|Kota)\b)[A-Za-z0-9]+)?)"
                r"(?:[\s,]+(?:Kecamatan|Kec\.?)\s+([A-Za-z0-9]+(?:\s+(?!(?:Kabupaten|Kab\.?|Kota)\b)[A-Za-z0-9]+)?))?"
                r"(?:[\s,]+(?:Kabupaten|Kab\.?|Kota)\s+([A-Za-z0-9]+(?:\s+[A-Za-z0-9]+)?))?",
                txt,
                re.I,
            )
            is_intro_sentence = bool(re.match(r"^(?:Hasil|Berdasarkan|Progres|Pelaksanaan|Kegiatan|Pekerjaan|Adapun|Catatan)\b", txt, re.I))
            has_admin_suffix = bool(m_des and (m_des.group(2) or m_des.group(3)))
            desa_words = m_des.group(1).strip().split() if m_des else []
            has_narrative_verb = len(desa_words) >= 2 and is_indonesian_word(desa_words[1])
            is_heading = (
                bool(m_des)
                and not is_intro_sentence
                and not has_narrative_verb
                and (has_admin_suffix or (len(txt.split()) <= 4 and not txt.endswith(".")))
                and len(txt.split()) <= 10
            )

            if is_heading and m_des:
                desa_name = fuzzy_match_village(m_des.group(1).strip())
                # Jika judul desa sama dengan desa yang sedang aktif, anggap sebagai baris judul ganda, jangan buat entri baru
                if current_desa and current_desa["desa"].lower() == desa_name.lower():
                    continue

                if current_desa:
                    current_desa["narrative"] = "\n".join(current_narrative_paras).strip()
                    current_desa["notes"] = current_desa["narrative"]
                    villages.append(current_desa)
                    current_narrative_paras = []

                kec_name = m_des.group(2).strip() if m_des.group(2) else ""
                v_kab_cand = m_des.group(3).strip() if len(m_des.groups()) >= 3 and m_des.group(3) else ""
                if not kec_name or not v_kab_cand:
                    _, _, looked_kec, looked_kab = lookup_location(desa_name, "", kabupaten)
                    if not kec_name:
                        kec_name = looked_kec
                    if not v_kab_cand and looked_kab:
                        v_kab_cand = re.sub(r"^(?:Kabupaten|Kota)\s*", "", looked_kab, flags=re.I).strip()

                current_desa = {
                    "id": f"v_{desa_name.lower()}",
                    "desa": desa_name,
                    "kecamatan": kec_name,
                    "kabupaten": v_kab_cand or kabupaten,
                    "notes": "",
                    "narrative": ""
                }
            elif current_desa:
                current_narrative_paras.append(txt)

    if current_desa:
        current_desa["narrative"] = "\n".join(current_narrative_paras).strip()
        current_desa["notes"] = current_desa["narrative"]
        villages.append(current_desa)

    # Dedup & merge villages by name jika ada entri berulang atau sebagian kosong
    if villages:
        merged_villages = []
        v_map = {}
        for v in villages:
            d_name = v.get("desa", "").strip()
            if not d_name:
                continue
            d_key = d_name.lower()
            if d_key in v_map:
                existing = v_map[d_key]
                v_narr = v.get("narrative", "").strip()
                if v_narr:
                    if existing.get("narrative"):
                        existing["narrative"] += "\n\n" + v_narr
                    else:
                        existing["narrative"] = v_narr
                    existing["notes"] = existing["narrative"]
                if not existing.get("kecamatan") and v.get("kecamatan"):
                    existing["kecamatan"] = v.get("kecamatan")
                if not existing.get("kabupaten") and v.get("kabupaten"):
                    existing["kabupaten"] = v.get("kabupaten")
            else:
                v_map[d_key] = v
                merged_villages.append(v)
        villages = merged_villages

    # Fallback desa jika belum ditemukan di Section B
    # 1. Dari token nama file yang cocok dengan master desa
    if not villages:
        fn_tokens = re.split(r"[-_\s\.]+", os.path.splitext(clean_fn)[0])
        for loc in KNOWN_LOCATIONS:
            d_name = loc.get("desa", "").strip()
            if d_name and any(t.lower() == d_name.lower() for t in fn_tokens if len(t) > 2):
                k_name = loc.get("kecamatan", "").strip()
                kb_name = re.sub(r"^(?:Kabupaten|Kota)\s*", "", loc.get("kabupaten", ""), flags=re.I).strip()
                villages.append({
                    "id": f"v_{d_name.lower()}",
                    "desa": d_name,
                    "kecamatan": k_name,
                    "notes": "",
                    "narrative": ""
                })
                if not kabupaten and kb_name:
                    kabupaten = kb_name
                break

    # 2. Dari detected_villages (hasil scan tabel stempel foto / parse_document)
    if not villages and detected_villages:
        for v_name in detected_villages:
            _, _, k_hint, kb_hint = lookup_location(v_name, "", kabupaten)
            villages.append({
                "id": f"v_{v_name.lower()}",
                "desa": v_name,
                "kecamatan": k_hint,
                "notes": "",
                "narrative": ""
            })
            if not kabupaten and kb_hint:
                kabupaten = re.sub(r"^(?:Kabupaten|Kota)\s*", "", kb_hint, flags=re.I).strip()

    # 3. Dari pencarian nama desa di seluruh paragraf dokumen
    if not villages:
        for p in doc.paragraphs:
            m_des_any = re.search(r"\bDesa\s+([A-Za-z0-9]+)", p.text, re.I)
            if m_des_any:
                cand_desa = fuzzy_match_village(m_des_any.group(1).strip())
                if cand_desa:
                    _, _, k_hint, kb_hint = lookup_location(cand_desa, "", kabupaten)
                    villages.append({
                        "id": f"v_{cand_desa.lower()}",
                        "desa": cand_desa,
                        "kecamatan": k_hint,
                        "notes": "",
                        "narrative": ""
                    })
                    if not kabupaten and kb_hint:
                        kabupaten = re.sub(r"^(?:Kabupaten|Kota)\s*", "", kb_hint, flags=re.I).strip()
                    break

    # Jika masih belum ada desa sama sekali, inisialisasi minimal 1 desa kosong
    if not villages:
        villages.append({
            "id": "v_init",
            "desa": "",
            "kecamatan": "",
            "notes": "",
            "narrative": ""
        })

    # Kumpulkan seluruh kabupaten terdeteksi (Multi-Kabupaten detection)
    all_kabs = []
    seen_kabs = set()
    if kabupaten:
        for p_k in re.split(r'[,;/]|\s+dan\s+', kabupaten, flags=re.I):
            c_k = re.sub(r"^(?:Kabupaten|Kota)\s*", "", p_k, flags=re.I).strip()
            if c_k and c_k.lower() not in seen_kabs:
                seen_kabs.add(c_k.lower())
                all_kabs.append(c_k)
    for v in villages:
        vk = (v.get("kabupaten") or "").strip()
        if vk:
            c_k = re.sub(r"^(?:Kabupaten|Kota)\s*", "", vk, flags=re.I).strip()
            if c_k and c_k.lower() not in seen_kabs:
                seen_kabs.add(c_k.lower())
                all_kabs.append(c_k)

    kabupatens = all_kabs
    if kabupatens:
        kabupaten = ", ".join(kabupatens)

    # 8. Checklist Audit Kelengkapan Dokumen
    audit_items = []

    # Item 1: Kabupaten
    if len(kabupatens) > 1:
        audit_items.append({"field": "kabupaten", "status": "complete", "label": "Kabupaten", "message": f"Terdeteksi: Multi-Kabupaten ({', '.join(kabupatens)})"})
    elif kabupatens:
        audit_items.append({"field": "kabupaten", "status": "complete", "label": "Kabupaten", "message": f"Terdeteksi: Kabupaten {kabupatens[0]}"})
    else:
        audit_items.append({"field": "kabupaten", "status": "incomplete", "label": "Kabupaten", "message": "Belum terdeteksi di dokumen"})

    # Item 2: Nomor SPT
    if nomor_spt:
        audit_items.append({"field": "nomor_spt", "status": "complete", "label": "Nomor SPT", "message": f"Terdeteksi: {nomor_spt}"})
    else:
        audit_items.append({"field": "nomor_spt", "status": "incomplete", "label": "Nomor SPT", "message": "Belum tercantum di dokumen"})

    # Item 3: Tanggal SPT
    if tanggal_spt_iso:
        audit_items.append({"field": "tanggal_spt", "status": "complete", "label": "Tanggal SPT", "message": f"Terdeteksi: {tanggal_spt_raw}"})
    else:
        audit_items.append({"field": "tanggal_spt", "status": "incomplete", "label": "Tanggal SPT", "message": "Belum tercantum di dokumen"})

    # Item 4: Jadwal Perjalanan Dinas
    if trip_start_iso:
        trip_txt = f"{trip_start_iso} s/d {trip_end_iso}" if trip_end_iso and trip_end_iso != trip_start_iso else f"{trip_start_iso} (1 Hari)"
        audit_items.append({"field": "trip_dates", "status": "complete", "label": "Jadwal Dinas", "message": f"Terdeteksi: {trip_txt}"})
    else:
        audit_items.append({"field": "trip_dates", "status": "incomplete", "label": "Jadwal Dinas", "message": "Belum tercantum di dokumen"})

    # Item 5: Tanggal Laporan
    if auto_hplus1:
        audit_items.append({"field": "tanggal_laporan", "status": "incomplete", "label": "Tanggal Laporan", "message": f"Belum ada di dokumen (Otomatis diset default H+1 Dinas: {tanggal_laporan_iso})"})
    elif tanggal_laporan_iso:
        audit_items.append({"field": "tanggal_laporan", "status": "complete", "label": "Tanggal Laporan", "message": f"Terdeteksi: {tanggal_laporan_raw}"})
    else:
        audit_items.append({"field": "tanggal_laporan", "status": "incomplete", "label": "Tanggal Laporan", "message": "Belum tercantum di dokumen"})

    # Item 6: Tabel Personil Monev
    if has_pelaksana_table and len(pelaksana) > 0:
        audit_items.append({"field": "pelaksana", "status": "complete", "label": "Tabel Pelaksana", "message": f"Ditemukan tabel dengan {len(pelaksana)} personil pelaksana dinas"})
    else:
        audit_items.append({"field": "pelaksana", "status": "incomplete", "label": "Tabel Pelaksana", "message": "Belum ada tabel personil / tanda tangan pelaksana dinas"})

    # Item 7: Desa & Narasi Hasil yang Dicapai
    valid_villages = [v for v in villages if v.get("desa")]
    if len(valid_villages) > 0:
        has_narrative = any(len(v.get("narrative", "")) > 30 for v in valid_villages)
        v_names = ", ".join([v["desa"] for v in valid_villages[:3]]) + ("..." if len(valid_villages) > 3 else "")
        if has_narrative:
            audit_items.append({"field": "villages", "status": "complete", "label": "Desa & Narasi", "message": f"Ditemukan {len(valid_villages)} desa ({v_names}) beserta catatan capaian"})
        else:
            audit_items.append({"field": "villages", "status": "incomplete", "label": "Desa & Narasi", "message": f"Ditemukan {len(valid_villages)} desa ({v_names}), namun uraian narasi masih kosong"})
    else:
        audit_items.append({"field": "villages", "status": "incomplete", "label": "Desa & Narasi", "message": "Belum ada desa yang teridentifikasi"})

    # Item 8: Foto Dokumentasi Lapangan
    if len(parsed_photos) > 0:
        physical_stamped_cnt = sum(1 for p in parsed_photos if p.get("has_timestamp"))
        scheduled_ready_cnt = sum(
            1 for p in parsed_photos
            if (not p.get("has_timestamp")) and (has_dates and p.get("timeStr") and p.get("desa"))
        )
        if physical_stamped_cnt == len(parsed_photos):
            audit_items.append({"field": "photos", "status": "complete", "label": "Foto Dokumentasi", "message": f"Ditemukan {len(parsed_photos)} foto (seluruh foto telah memiliki stempel timestamp fisik)"})
        elif physical_stamped_cnt + scheduled_ready_cnt == len(parsed_photos):
            audit_items.append({"field": "photos", "status": "complete", "label": "Foto Dokumentasi", "message": f"Ditemukan {len(parsed_photos)} foto ({scheduled_ready_cnt} foto terkelompok per desa & siap dicetak stempel timestamp/geotag)"})
        elif physical_stamped_cnt > 0 or scheduled_ready_cnt > 0:
            audit_items.append({"field": "photos", "status": "incomplete", "label": "Foto Dokumentasi", "message": f"Ditemukan {len(parsed_photos)} foto ({physical_stamped_cnt} bertimestamp, {scheduled_ready_cnt} siap stempel, {len(parsed_photos) - physical_stamped_cnt - scheduled_ready_cnt} belum terjadwal)"})
        else:
            audit_items.append({"field": "photos", "status": "incomplete", "label": "Foto Dokumentasi", "message": f"Ditemukan {len(parsed_photos)} foto di dokumen (BELUM memiliki timestamp GPS, lengkapi tanggal dinas terlebih dahulu)"})
    else:
        audit_items.append({"field": "photos", "status": "incomplete", "label": "Foto Dokumentasi", "message": "Belum ada foto dokumentasi lapangan di dalam dokumen"})

    completed_cnt = sum(1 for a in audit_items if a["status"] == "complete")
    total_cnt = len(audit_items)
    score_pct = int((completed_cnt / total_cnt) * 100)
    summary_text = f"Dokumen berhasil dibuka ({score_pct}% Terisi). {completed_cnt} data terisi lengkap, {total_cnt - completed_cnt} data belum lengkap dan siap dilengkapi."

    return {
        "success": True,
        "filename": filename,
        "report_data": {
            "kabupaten": kabupaten,
            "kabupatens": kabupatens,
            "tahun": tahun,
            "nomor_spt": nomor_spt,
            "tanggal_spt": tanggal_spt_iso,
            "tanggal_laporan": tanggal_laporan_iso,
            "tempat_pembuatan": tempat_pembuatan,
            "trip_start_date": trip_start_iso,
            "trip_end_date": trip_end_iso,
            "include_pelaksana": has_pelaksana_table and len(pelaksana) > 0,
            "pelaksana": pelaksana,
            "villages": villages
        },
        "photos": parsed_photos,
        "audit_report": {
            "score_percent": score_pct,
            "completed_count": completed_cnt,
            "incomplete_count": total_cnt - completed_cnt,
            "summary": summary_text,
            "items": audit_items
        }
    }


def normalize_kabupaten_name(name: str) -> str:
    """Menormalisasi nama kabupaten untuk perbandingan (menghapus awalan 'kabupaten'/'kab'/'kota' dan lowercase)."""
    if not name:
        return ""
    s = re.sub(r"^(?:kabupaten|kab\.?|kota)\s+", "", name.strip(), flags=re.I)
    s = re.sub(r"[^a-zA-Z0-9\s]", "", s).strip().lower()
    return s


def merge_inspected_monev_reports(reports: List[Dict[str, Any]]) -> Dict[str, Any]:
    """
    Menggabungkan 2 hingga 3 laporan monev yang telah diinspeksi.
    Aturan:
    1. Validasi kabupaten: Jika kabupaten antar dokumen berbeda, tolak.
    2. Urutkan dokumen secara kronologis berdasarkan tanggal dinas (trip_start_date).
    3. Nomor SPT & Tanggal SPT dikosongkan untuk diisi manual oleh user.
    4. Rentang dinas digabung menjadi rentang dinas penuh (min start s/d max end).
    5. Tanggal laporan otomatis diset ke H+1 hari kerja setelah tanggal dinas berakhir.
    6. Daftar pelaksana kedinasan digabung tanpa duplikasi.
    7. Desa yang sama digabungkan menjadi 1 entri (narasi digabung jika beda, dideduplikasi jika identik).
    8. Foto-foto diurutkan rapi per desa secara kronologis (foto hari ke-1 disusul foto hari berikutnya).
    """
    if not reports:
        return {"success": False, "error": "Tidak ada dokumen untuk digabungkan"}

    if len(reports) == 1:
        return reports[0]

    if len(reports) > 3:
        return {"success": False, "error": "Maksimal 3 dokumen yang dapat digabungkan sekaligus"}

    # 1. Konsolidasi Kabupaten (Mendukung Multi-Kabupaten dalam satu Laporan / SPT)
    all_kabs = []
    seen_kabs = set()
    for rep in reports:
        rd = rep.get("report_data", {})
        k_list = rd.get("kabupatens") or []
        if not k_list:
            raw_k = (rd.get("kabupaten") or "").strip()
            if raw_k:
                k_list = [p.strip() for p in re.split(r'[,;/]|\s+dan\s+', raw_k, flags=re.I) if p.strip()]
        for k in k_list:
            c = re.sub(r"^(?:Kabupaten|Kota)\s*", "", k, flags=re.I).strip()
            if c and c.lower() not in seen_kabs:
                seen_kabs.add(c.lower())
                all_kabs.append(c)

    canonical_kabupatens = all_kabs
    canonical_kabupaten = ", ".join(all_kabs) if all_kabs else "Magelang"

    # 2. Urutkan Dokumen Secara Kronologis (sesuai trip_start_date)
    def _get_sort_key(r):
        rd = r.get("report_data", {})
        return rd.get("trip_start_date") or rd.get("trip_end_date") or rd.get("tanggal_spt") or "9999-99-99"

    sorted_reports = sorted(reports, key=_get_sort_key)

    # 3. Rentang Dinas Penuh & Tanggal Laporan
    all_start_dates = []
    all_end_dates = []
    for rep in sorted_reports:
        rd = rep.get("report_data", {})
        s = (rd.get("trip_start_date") or "").strip()
        e = (rd.get("trip_end_date") or "").strip()
        if s:
            all_start_dates.append(s)
        if e:
            all_end_dates.append(e)

    all_dates = sorted(list(set(all_start_dates + all_end_dates)))
    if all_dates:
        merged_trip_start = all_dates[0]
        merged_trip_end = all_dates[-1]
    else:
        merged_trip_start = ""
        merged_trip_end = ""

    # Tanggal Laporan: H+1 hari kerja setelah akhir dinas
    if merged_trip_end:
        tanggal_laporan_iso = get_hplus1_iso(merged_trip_end)
    elif merged_trip_start:
        tanggal_laporan_iso = get_hplus1_iso(merged_trip_start)
    else:
        tanggal_laporan_iso = ""

    # Nomor & Tanggal SPT dikosongkan agar user mengisi sendiri
    nomor_spt = ""
    tanggal_spt_iso = ""

    # Tahun & Tempat Pembuatan
    tahun = merged_trip_start[:4] if (merged_trip_start and len(merged_trip_start) >= 4) else (sorted_reports[0].get("report_data", {}).get("tahun") or "2026")
    tempat_pembuatan = sorted_reports[0].get("report_data", {}).get("tempat_pembuatan") or "Semarang"

    # 4. Gabungkan Daftar Pelaksana Kedinasan (Deduplikasi nama)
    merged_pelaksana = []
    seen_pelaksana = set()
    for rep in sorted_reports:
        for p in rep.get("report_data", {}).get("pelaksana", []):
            if not p:
                continue
            p_clean = normalize_personel_title(str(p).strip())
            if not p_clean:
                continue
            p_key = re.sub(r"[^a-zA-Z0-9]", "", p_clean.lower())
            if p_key not in seen_pelaksana:
                seen_pelaksana.add(p_key)
                merged_pelaksana.append(p_clean)

    include_pelaksana = any(rep.get("report_data", {}).get("include_pelaksana", False) for rep in sorted_reports) or len(merged_pelaksana) > 0

    # 5. Gabungkan Desa & Narasi / Catatan Lapangan
    def _merge_narratives(t1: str, t2: str) -> str:
        s1 = (t1 or "").strip()
        s2 = (t2 or "").strip()
        if not s1:
            return s2
        if not s2:
            return s1
        if s1 == s2 or s2 in s1:
            return s1
        if s1 in s2:
            return s2
        return f"{s1}\n\n{s2}"

    def _norm_village_key(name: str) -> str:
        s = re.sub(r"^(?:desa|kelurahan)\s+", "", (name or "").strip(), flags=re.I)
        return re.sub(r"[^a-zA-Z0-9]", "", s.lower())

    merged_villages = []
    village_map = {}  # key: norm_desa -> village dict
    for rep in sorted_reports:
        for v in rep.get("report_data", {}).get("villages", []):
            d_name = (v.get("desa") or "").strip()
            if not d_name:
                continue
            d_key = _norm_village_key(d_name)
            if d_key in village_map:
                target_v = village_map[d_key]
                if not target_v.get("kecamatan") and v.get("kecamatan"):
                    target_v["kecamatan"] = v.get("kecamatan")
                target_v["narrative"] = _merge_narratives(target_v.get("narrative", ""), v.get("narrative", ""))
                target_v["notes"] = target_v["narrative"]
            else:
                new_v = {
                    "id": v.get("id") or f"v_{d_key}",
                    "desa": d_name,
                    "kecamatan": v.get("kecamatan") or "",
                    "narrative": (v.get("narrative") or "").strip(),
                    "notes": (v.get("notes") or v.get("narrative") or "").strip()
                }
                village_map[d_key] = new_v
                merged_villages.append(new_v)

    if not merged_villages:
        merged_villages = [{
            "id": "v_init",
            "desa": "",
            "kecamatan": "",
            "notes": "",
            "narrative": ""
        }]

    # 6. Susun Foto Berdasarkan Desa & Kronologis Dokumen
    # Foto dikelompokkan sesuai urutan desa, dan di dalam desa diurutkan dari dokumen hari ke-1, ke-2, dst.
    merged_photos = []
    seen_photo_keys = set()

    for v in merged_villages:
        v_desa_norm = _norm_village_key(v.get("desa", ""))
        if not v_desa_norm:
            continue
        for rep in sorted_reports:
            for p in rep.get("photos", []):
                p_desa = (p.get("desa") or "").strip()
                p_desa_norm = _norm_village_key(p_desa)
                if p_desa_norm == v_desa_norm:
                    # Deduplikasi foto jika persis sama
                    raw_u = (p.get("url") or p.get("dataUrl") or "").split("?")[0]
                    u_key = hashlib.md5(raw_u.encode()).hexdigest() if raw_u.startswith("data:") else raw_u
                    p_key = u_key or (p.get("id"), p.get("filename"), p.get("width"), p.get("height"), p_desa_norm)
                    if p_key in seen_photo_keys:
                        continue
                    seen_photo_keys.add(p_key)
                    # Pastikan info kabupaten konsisten
                    p_copy = dict(p)
                    if not p_copy.get("kabupaten") and canonical_kabupaten:
                        p_copy["kabupaten"] = canonical_kabupaten
                    merged_photos.append(p_copy)

    # Tambahkan sisa foto yang belum terpetakan ke desa manapun
    for rep in sorted_reports:
        for p in rep.get("photos", []):
            p_desa = (p.get("desa") or "").strip()
            p_desa_norm = _norm_village_key(p_desa)
            raw_u = (p.get("url") or p.get("dataUrl") or "").split("?")[0]
            u_key = hashlib.md5(raw_u.encode()).hexdigest() if raw_u.startswith("data:") else raw_u
            p_key = u_key or (p.get("id"), p.get("filename"), p.get("width"), p.get("height"), p_desa_norm)
            if p_key not in seen_photo_keys:
                seen_photo_keys.add(p_key)
                p_copy = dict(p)
                if not p_copy.get("kabupaten") and canonical_kabupaten:
                    p_copy["kabupaten"] = canonical_kabupaten
                merged_photos.append(p_copy)

    # 7. Susun Audit Report Hasil Merge
    audit_items = []
    # Item 1: Kabupaten
    if len(canonical_kabupatens) > 1:
        audit_items.append({"field": "kabupaten", "status": "complete", "label": "Kabupaten", "message": f"Terdeteksi: Multi-Kabupaten ({canonical_kabupaten})"})
    elif canonical_kabupaten:
        audit_items.append({"field": "kabupaten", "status": "complete", "label": "Kabupaten", "message": f"Terdeteksi: Kabupaten {canonical_kabupaten}"})
    else:
        audit_items.append({"field": "kabupaten", "status": "incomplete", "label": "Kabupaten", "message": "Belum terdeteksi di dokumen"})

    # Item 2: Nomor SPT
    audit_items.append({"field": "nomor_spt", "status": "incomplete", "label": "Nomor SPT", "message": "Dikosongkan otomatis saat merge (silakan diisi manual)"})

    # Item 3: Tanggal SPT
    audit_items.append({"field": "tanggal_spt", "status": "incomplete", "label": "Tanggal SPT", "message": "Dikosongkan otomatis saat merge (silakan diisi manual)"})

    # Item 4: Jadwal Perjalanan Dinas
    if merged_trip_start:
        trip_txt = f"{merged_trip_start} s/d {merged_trip_end}" if merged_trip_end and merged_trip_end != merged_trip_start else f"{merged_trip_start} (1 Hari)"
        audit_items.append({"field": "trip_dates", "status": "complete", "label": "Jadwal Dinas", "message": f"Rentang dinas gabungan: {trip_txt}"})
    else:
        audit_items.append({"field": "trip_dates", "status": "incomplete", "label": "Jadwal Dinas", "message": "Belum tercantum di dokumen"})

    # Item 5: Tanggal Laporan
    if tanggal_laporan_iso:
        audit_items.append({"field": "tanggal_laporan", "status": "complete", "label": "Tanggal Laporan", "message": f"Otomatis H+1 hari kerja setelah dinas berakhir: {tanggal_laporan_iso}"})
    else:
        audit_items.append({"field": "tanggal_laporan", "status": "incomplete", "label": "Tanggal Laporan", "message": "Belum tercantum di dokumen"})

    # Item 6: Tabel Pelaksana
    if merged_pelaksana:
        audit_items.append({"field": "pelaksana", "status": "complete", "label": "Tabel Pelaksana", "message": f"Ditemukan {len(merged_pelaksana)} personil gabungan tanpa duplikasi"})
    else:
        audit_items.append({"field": "pelaksana", "status": "incomplete", "label": "Tabel Pelaksana", "message": "Belum ada personil pelaksana dinas"})

    # Item 7: Desa & Narasi
    valid_villages = [v for v in merged_villages if v.get("desa")]
    if valid_villages:
        v_names = ", ".join([v["desa"] for v in valid_villages[:3]]) + ("..." if len(valid_villages) > 3 else "")
        audit_items.append({"field": "villages", "status": "complete", "label": "Desa & Narasi", "message": f"Ditemukan {len(valid_villages)} desa gabungan ({v_names})"})
    else:
        audit_items.append({"field": "villages", "status": "incomplete", "label": "Desa & Narasi", "message": "Belum ada desa yang teridentifikasi"})

    # Item 8: Foto Dokumentasi
    if merged_photos:
        audit_items.append({"field": "photos", "status": "complete", "label": "Foto Dokumentasi", "message": f"Ditemukan {len(merged_photos)} foto dokumentasi tersusun berurutan"})
    else:
        audit_items.append({"field": "photos", "status": "incomplete", "label": "Foto Dokumentasi", "message": "Belum ada foto dokumentasi lapangan"})

    completed_cnt = sum(1 for a in audit_items if a["status"] == "complete")
    total_cnt = len(audit_items)
    score_pct = int((completed_cnt / total_cnt) * 100)
    summary_text = f"{len(sorted_reports)} Dokumen berhasil digabungkan ({score_pct}% Terisi). Rentang dinas {merged_trip_start} s/d {merged_trip_end}, {len(valid_villages)} desa, dan {len(merged_photos)} foto berhasil disatukan."

    filenames = [r.get("filename", "") for r in sorted_reports if r.get("filename")]
    combined_filename = " + ".join(filenames) if filenames else "Dokumen-Gabungan.docx"

    return {
        "success": True,
        "is_merged": True,
        "merged_count": len(sorted_reports),
        "filename": combined_filename,
        "report_data": {
            "kabupaten": canonical_kabupaten,
            "kabupatens": canonical_kabupatens,
            "tahun": tahun,
            "nomor_spt": nomor_spt,
            "tanggal_spt": tanggal_spt_iso,
            "tanggal_laporan": tanggal_laporan_iso,
            "tempat_pembuatan": tempat_pembuatan,
            "trip_start_date": merged_trip_start,
            "trip_end_date": merged_trip_end,
            "include_pelaksana": include_pelaksana,
            "pelaksana": merged_pelaksana,
            "villages": merged_villages
        },
        "photos": merged_photos,
        "audit_report": {
            "score_percent": score_pct,
            "completed_count": completed_cnt,
            "incomplete_count": total_cnt - completed_cnt,
            "summary": summary_text,
            "items": audit_items
        }
    }
