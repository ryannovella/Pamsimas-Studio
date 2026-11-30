import os
import io
import sys
import re
import math
import subprocess
import tempfile
import shutil
from concurrent.futures import ThreadPoolExecutor
from typing import List, Dict, Any, Optional
from datetime import datetime
from PIL import Image, ImageOps, ImageFile
ImageFile.LOAD_TRUNCATED_IMAGES = True

try:
    import pypdf  # type: ignore
except ImportError:
    pypdf = None
    _p310_site = os.path.expandvars(r"%LOCALAPPDATA%\Programs\Python\Python310\Lib\site-packages")
    if os.path.exists(_p310_site) and _p310_site not in sys.path:
        sys.path.insert(0, _p310_site)
        try:
            import pypdf  # type: ignore
        except Exception:
            pypdf = None

import docx
from docx.shared import Inches, Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

from app.backend.config import (
    BASE_DIR, OUTPUT_DIR, DOCX_MEDIA_DIR, DOCX_UPLOADS_DIR
)
from app.backend.stamper import apply_stamp
from app.backend.logger import log_error
from app.backend.date_utils import (
    INDO_MONTH_NAMES, INDONESIAN_HOLIDAYS, is_indonesian_holiday,
    format_to_indonesian_date, parse_date_parts, parse_date_range_str,
    get_next_working_day, get_next_working_day_iso, ensure_working_day,
    extract_monev_date_from_notes, get_village_kondisi_per_date
)
from app.backend.text_sanitizer import (
    is_ai_refusal_text, sanitize_pamsimas_text,
    KNOWN_FRONT_TITLES, KNOWN_BACK_TITLES_LIST, KNOWN_BACK_TITLES_SET,
    normalize_personel_title
)
from app.backend.ai_narrative import (
    DEFAULT_API_KEY, DEFAULT_FALLBACK_API_KEY, _BUILTIN_FALLBACK_KEY,
    SYSTEM_INSTRUCTION_ANTI_SLOP, draft_village_narrative
)


def set_cell_borders(cell, **kwargs):
    """Sets cell border elements in docx table."""
    tcPr = cell._tc.get_or_add_tcPr()
    tcBorders = tcPr.first_child_found_in("w:tcBorders")
    if tcBorders is None:
        tcBorders = OxmlElement('w:tcBorders')
        tcPr.append(tcBorders)

    for edge in ('top', 'left', 'bottom', 'right', 'insideH', 'insideV'):
        edge_data = kwargs.get(edge)
        if edge_data:
            tag = f'w:{edge}'
            element = tcBorders.find(qn(tag))
            if element is None:
                element = OxmlElement(tag)
                tcBorders.append(element)
            for key, attr in [('val', 'w:val'), ('color', 'w:color'), ('sz', 'w:sz'), ('space', 'w:space')]:
                if key in edge_data:
                    element.set(qn(attr), str(edge_data[key]))


TEMPLATE_DOCX = os.path.join(BASE_DIR, "app", "templates", "template_laporan_monev.docx")


def make_xml_paragraph(
    text: str = "",
    style_name: str = "Normal",
    bold: bool = False,
    italic: bool = False,
    font_name: str = "Arial",
    font_size_pt: float = 11.0,
    alignment: str = "both",
    line_spacing: float = 1.5,
    space_before_pt: float = 0,
    space_after_pt: float = 0,
    bold_prefix: str = "",
    indent_left_dxa: Optional[int] = None,
    indent_right_dxa: Optional[int] = None
):
    """Creates a native Word oxml paragraph with high precision official formatting and pure black text."""
    p = OxmlElement('w:p')
    pPr = OxmlElement('w:pPr')

    if style_name:
        pStyle = OxmlElement('w:pStyle')
        clean_style = style_name.replace(" ", "")
        pStyle.set(qn('w:val'), clean_style)
        pPr.append(pStyle)

    if indent_left_dxa is not None or indent_right_dxa is not None:
        ind = OxmlElement('w:ind')
        if indent_left_dxa is not None:
            ind.set(qn('w:left'), str(indent_left_dxa))
        if indent_right_dxa is not None:
            ind.set(qn('w:right'), str(indent_right_dxa))
        pPr.append(ind)

    spacing = OxmlElement('w:spacing')
    spacing.set(qn('w:line'), str(int(line_spacing * 240)))
    spacing.set(qn('w:lineRule'), 'auto')
    if space_before_pt:
        spacing.set(qn('w:before'), str(int(space_before_pt * 20)))
    if space_after_pt:
        spacing.set(qn('w:after'), str(int(space_after_pt * 20)))
    pPr.append(spacing)

    if alignment:
        jc = OxmlElement('w:jc')
        jc.set(qn('w:val'), alignment)
        pPr.append(jc)

    p.append(pPr)

    clean_pre = re.sub(r'[ \t]{2,}', ' ', (bold_prefix or "").strip())
    clean_body = re.sub(r'[ \t]{2,}', ' ', (text or "").strip())

    if clean_pre:
        r_pre = OxmlElement('w:r')
        rPr_pre = OxmlElement('w:rPr')
        rFonts_pre = OxmlElement('w:rFonts')
        rFonts_pre.set(qn('w:ascii'), font_name)
        rFonts_pre.set(qn('w:hAnsi'), font_name)
        rPr_pre.append(rFonts_pre)
        rPr_pre.append(OxmlElement('w:b'))
        sz_pre = OxmlElement('w:sz')
        sz_pre.set(qn('w:val'), str(int(font_size_pt * 2)))
        rPr_pre.append(sz_pre)
        col_pre = OxmlElement('w:color')
        col_pre.set(qn('w:val'), '000000')
        rPr_pre.append(col_pre)
        r_pre.append(rPr_pre)
        t_pre = OxmlElement('w:t')
        t_pre.set(qn('xml:space'), 'preserve')
        t_pre.text = clean_pre + (" " if clean_body else "")
        r_pre.append(t_pre)
        p.append(r_pre)

    if clean_body:
        r = OxmlElement('w:r')
        rPr = OxmlElement('w:rPr')
        rFonts = OxmlElement('w:rFonts')
        rFonts.set(qn('w:ascii'), font_name)
        rFonts.set(qn('w:hAnsi'), font_name)
        rPr.append(rFonts)
        if bold:
            rPr.append(OxmlElement('w:b'))
        if italic:
            rPr.append(OxmlElement('w:i'))
        sz = OxmlElement('w:sz')
        sz.set(qn('w:val'), str(int(font_size_pt * 2)))
        rPr.append(sz)
        col_r = OxmlElement('w:color')
        col_r.set(qn('w:val'), '000000')
        rPr.append(col_r)
        r.append(rPr)
        t = OxmlElement('w:t')
        t.text = clean_body
        r.append(t)
        p.append(r)

    return p


def make_xml_bullet(
    text: str = "",
    label: str = "",
    num_id: int = 15,
    ilvl: int = 0,
    font_name: str = "Arial",
    font_size_pt: float = 11.0,
    line_spacing: float = 1.5,
    left_indent_dxa: int = 500,
    hanging_indent_dxa: int = 250
):
    """Creates a native Word oxml bullet item with numPr, proportional indent, and bold label followed by a space."""
    p = OxmlElement('w:p')
    pPr = OxmlElement('w:pPr')

    pStyle = OxmlElement('w:pStyle')
    pStyle.set(qn('w:val'), 'ListParagraph')
    pPr.append(pStyle)

    numPr = OxmlElement('w:numPr')
    ilvl_elem = OxmlElement('w:ilvl')
    ilvl_elem.set(qn('w:val'), str(ilvl))
    numPr.append(ilvl_elem)
    numId_elem = OxmlElement('w:numId')
    numId_elem.set(qn('w:val'), str(num_id))
    numPr.append(numId_elem)
    pPr.append(numPr)

    # Indent yang rapi dan proporsional (tidak terlalu menjorok)
    ind = OxmlElement('w:ind')
    ind.set(qn('w:left'), str(left_indent_dxa))
    ind.set(qn('w:hanging'), str(hanging_indent_dxa))
    pPr.append(ind)

    spacing = OxmlElement('w:spacing')
    spacing.set(qn('w:line'), str(int(line_spacing * 240)))
    spacing.set(qn('w:lineRule'), 'auto')
    spacing.set(qn('w:after'), '0')
    pPr.append(spacing)

    jc = OxmlElement('w:jc')
    jc.set(qn('w:val'), 'both')
    pPr.append(jc)

    p.append(pPr)

    # Normalisasi label: pastikan diakhiri titik dua dan satu spasi, tanpa spasi ganda
    clean_lbl = re.sub(r'[ \t]{2,}', ' ', label.replace("**", "").replace("*", "").strip()) if label else ""
    if clean_lbl:
        clean_lbl = clean_lbl.rstrip(":").rstrip(".").strip() + ": "

    clean_txt = re.sub(r'[ \t]{2,}', ' ', text.replace("**", "").replace("*", "").strip()) if text else ""

    if clean_lbl:
        r_lbl = OxmlElement('w:r')
        rPr_lbl = OxmlElement('w:rPr')
        rFonts_lbl = OxmlElement('w:rFonts')
        rFonts_lbl.set(qn('w:ascii'), font_name)
        rFonts_lbl.set(qn('w:hAnsi'), font_name)
        rPr_lbl.append(rFonts_lbl)
        rPr_lbl.append(OxmlElement('w:b'))
        sz_lbl = OxmlElement('w:sz')
        sz_lbl.set(qn('w:val'), str(int(font_size_pt * 2)))
        rPr_lbl.append(sz_lbl)
        col_lbl = OxmlElement('w:color')
        col_lbl.set(qn('w:val'), '000000')
        rPr_lbl.append(col_lbl)
        r_lbl.append(rPr_lbl)
        t_lbl = OxmlElement('w:t')
        t_lbl.set(qn('xml:space'), 'preserve')
        t_lbl.text = clean_lbl
        r_lbl.append(t_lbl)
        p.append(r_lbl)

    if clean_txt:
        r_txt = OxmlElement('w:r')
        rPr_txt = OxmlElement('w:rPr')
        rFonts_txt = OxmlElement('w:rFonts')
        rFonts_txt.set(qn('w:ascii'), font_name)
        rFonts_txt.set(qn('w:hAnsi'), font_name)
        rPr_txt.append(rFonts_txt)
        sz_txt = OxmlElement('w:sz')
        sz_txt.set(qn('w:val'), str(int(font_size_pt * 2)))
        rPr_txt.append(sz_txt)
        col_txt = OxmlElement('w:color')
        col_txt.set(qn('w:val'), '000000')
        rPr_txt.append(col_txt)
        r_txt.append(rPr_txt)
        t_txt = OxmlElement('w:t')
        t_txt.text = clean_txt
        r_txt.append(t_txt)
        p.append(r_txt)

    return p


def normalize_image_aspect_ratio(img: Image.Image, target_ratio: float = 4 / 3) -> Image.Image:
    """
    Normalizes portrait, square, or ultra-wide landscape images to a balanced landscape aspect ratio (default 4:3)
    using high-quality centered cropping so that table grid rows remain perfectly aligned and symmetrical.
    Also handles EXIF orientation transposition if present.
    """
    try:
        img = ImageOps.exif_transpose(img)
    except Exception:
        pass

    w, h = img.size
    if w <= 0 or h <= 0:
        return img
    current_ratio = w / h

    # Margin toleransi ~2.5% agar foto yang sudah ~4:3 tidak terpotong ulang
    if abs(current_ratio - target_ratio) > 0.035:
        if current_ratio < target_ratio:
            # Foto lebih tegak / portrait / square: potong vertikal secara simetris
            target_h = int(round(w / target_ratio))
            top = max(0, (h - target_h) // 2)
            bottom = top + target_h
            return img.crop((0, top, w, bottom))
        else:
            # Foto lebih lebar / ultra-wide landscape: potong horizontal secara simetris
            target_w = int(round(h * target_ratio))
            left = max(0, (w - target_w) // 2)
            right = left + target_w
            return img.crop((left, 0, right, h))
    return img


def format_spt_full_date(report_data: Dict[str, Any]) -> str:
    """
    Menyusun teks tanggal atau rentang tanggal dinas untuk klausul Dasar Pelaksanaan SPT.
    Mengikuti durasi hari dinas:
    - 1 Hari: '28 September 2026'
    - Multi-Hari (Bulan Sama): '8 - 9 Oktober 2026'
    - Multi-Hari (Beda Bulan): '28 September 2026 - 2 Oktober 2026'
    - Multi-Hari (Beda Tahun): '30 Desember 2025 - 2 Januari 2026'
    """
    indo_months = ["", "Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"]

    s_raw = (report_data.get("trip_start_date") or "").strip()
    e_raw = (report_data.get("trip_end_date") or "").strip()
    tgl_spt_raw = (report_data.get("tanggal_spt") or "").strip()

    # Ekstraksi rentang
    p_start = parse_date_parts(s_raw) if s_raw else None
    p_end = parse_date_parts(e_raw) if e_raw else None

    # Fallback jika trip_start_date kosong atau jika tanggal_spt membawa rentang langsung
    if not p_start and tgl_spt_raw:
        p_s_range, p_e_range = parse_date_range_str(tgl_spt_raw)
        p_start = p_s_range
        if not p_end and p_e_range:
            p_end = p_e_range

    if p_start and p_end and p_start != p_end:
        y1, m1, d1 = p_start
        y2, m2, d2 = p_end
        m1_name = indo_months[m1] if 1 <= m1 <= 12 else str(m1)
        m2_name = indo_months[m2] if 1 <= m2 <= 12 else str(m2)
        if y1 == y2 and m1 == m2:
            return f"{d1} - {d2} {m1_name} {y1}"
        else:
            return f"{d1} {m1_name} {y1} - {d2} {m2_name} {y2}"
    elif p_start:
        y1, m1, d1 = p_start
        m1_name = indo_months[m1] if 1 <= m1 <= 12 else str(m1)
        return f"{d1} {m1_name} {y1}"

    if tgl_spt_raw:
        return format_to_indonesian_date(tgl_spt_raw)
    if s_raw:
        return format_to_indonesian_date(s_raw)
    return ""


def resolve_kabupatens(report_data: Dict[str, Any], villages: Optional[List[Dict[str, Any]]] = None) -> List[str]:
    """
    Mengambil dan menormalkan seluruh nama kabupaten/kota dari report_data dan villages.
    Menghilangkan duplikat serta menjaga urutan kemunculan.
    Contoh output: ['Magelang', 'Temanggung'] atau ['Kota Semarang', 'Kendal']
    """
    raw_list: List[str] = []

    # 1. Dari field kabupatens (jika berupa list)
    if isinstance(report_data.get("kabupatens"), list):
        for k in report_data["kabupatens"]:
            if isinstance(k, str) and k.strip():
                raw_list.append(k.strip())

    # 2. Dari field kabupaten (bisa string tunggal, comma-separated, atau konjungsi 'dan')
    kab_val = report_data.get("kabupaten")
    if isinstance(kab_val, list):
        for k in kab_val:
            if isinstance(k, str) and k.strip():
                raw_list.append(k.strip())
    elif isinstance(kab_val, str) and kab_val.strip():
        parts = re.split(r'[,;/]|\s+dan\s+', kab_val, flags=re.I)
        for p in parts:
            p_clean = p.strip()
            if p_clean:
                raw_list.append(p_clean)

    # 3. Dari setiap desa di villages
    target_villages = villages if villages is not None else report_data.get("villages", [])
    for v in (target_villages or []):
        v_kab = (v.get("kabupaten") or "").strip()
        if v_kab:
            raw_list.append(v_kab)

    # Normalisasi dan deduplikasi dengan mempertahankan urutan
    seen = set()
    cleaned_list = []
    for item in raw_list:
        is_kota = bool(re.match(r"^Kota\s+", item.strip(), re.I))
        c = re.sub(r"^(?:Kabupaten|Kota)\s*", "", item, flags=re.I).strip()
        final_name = f"Kota {c}" if is_kota else c
        if final_name and final_name.lower() not in seen:
            seen.add(final_name.lower())
            cleaned_list.append(final_name)

    if not cleaned_list:
        cleaned_list = ["Magelang"]

    return cleaned_list


def format_kabupaten_phrase(kab_list: List[str]) -> str:
    """
    Menghasilkan frasa resmi daftar kabupaten untuk dokumen kedinasan:
    - 1 kab: 'Kabupaten Magelang' (atau 'Kota Semarang')
    - 2 kab: 'Kabupaten Magelang dan Kabupaten Temanggung'
    - 3+ kab: 'Kabupaten Magelang, Kabupaten Temanggung, dan Kabupaten Boyolali'
    """
    if not kab_list:
        return "Kabupaten Magelang"

    full_names = []
    for k in kab_list:
        k_str = k.strip()
        if k_str.lower().startswith("kota"):
            full_names.append(k_str)
        else:
            clean = re.sub(r"^(?:Kabupaten)\s*", "", k_str, flags=re.I).strip()
            full_names.append(f"Kabupaten {clean}")

    if len(full_names) == 1:
        return full_names[0]
    elif len(full_names) == 2:
        return f"{full_names[0]} dan {full_names[1]}"
    else:
        return ", ".join(full_names[:-1]) + f", dan {full_names[-1]}"


def build_compact_report_filename(report_data: Dict[str, Any], villages: List[Dict[str, Any]]) -> str:
    """
    Menghasilkan nama berkas dokumen Monev yang ringkas dan padat sesuai standar kedinasan:
    Diawali tanggal mulai dinas sampai akhir dinas (jika lebih dari 1 hari),
    diikuti nama kabupaten, dan nama desa.
    Contoh:
    - 1 Hari: '15-Agustus-2026_Magelang_Baleagung.docx'
    - Multi-Hari (Bulan Sama): '13-15-Agustus-2026_Magelang_Jambewangi-dkk.docx'
    - Multi-Kabupaten: '13-15-Agustus-2026_Magelang-Temanggung_Baleagung-Mandisari.docx'
    """
    indo_months = ["", "Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"]

    s_raw = report_data.get("trip_start_date") or ""
    e_raw = report_data.get("trip_end_date") or ""
    tgl_spt_raw = report_data.get("tanggal_spt") or ""
    tgl_lap_raw = report_data.get("tanggal_laporan") or ""

    p_start = parse_date_parts(s_raw)
    p_end = parse_date_parts(e_raw) if e_raw else None

    # Jika trip_start_date tidak ada atau tanggal_spt membawa rentang langsung
    if not p_start and tgl_spt_raw:
        p_s_range, p_e_range = parse_date_range_str(tgl_spt_raw)
        p_start = p_s_range
        if not p_end and p_e_range:
            p_end = p_e_range

    # Jika trip_start_date tidak ada, fallback ke tanggal laporan
    if not p_start:
        p_start = parse_date_parts(tgl_lap_raw)

    if p_start:
        y1, m1, d1 = p_start
        m1_name = indo_months[m1] if 1 <= m1 <= 12 else str(m1)
        if p_end and p_end != p_start:
            y2, m2, d2 = p_end
            m2_name = indo_months[m2] if 1 <= m2 <= 12 else str(m2)
            if y1 == y2 and m1 == m2:
                # Format: 13-15-Agustus-2026
                date_tag = f"{d1:02d}-{d2:02d}-{m1_name}-{y1}"
            elif y1 == y2:
                # Format: 30-Agustus-02-September-2026
                date_tag = f"{d1:02d}-{m1_name}-{d2:02d}-{m2_name}-{y1}"
            else:
                # Format: 30-Desember-2025-02-Januari-2026
                date_tag = f"{d1:02d}-{m1_name}-{y1}-{d2:02d}-{m2_name}-{y2}"
        else:
            # 1 hari perjalanan dinas
            date_tag = f"{d1:02d}-{m1_name}-{y1}"
    else:
        clean_tgl = re.sub(r"[^\w\-]", "-", str(tgl_lap_raw).strip()) or "Monev"
        date_tag = clean_tgl

    # Kabupaten (ringkas tanpa prefiks 'Kabupaten' / 'Kota')
    kab_list = resolve_kabupatens(report_data, villages)
    clean_kabs = [k.replace(" ", "-") for k in kab_list if k.strip()]
    if not clean_kabs:
        clean_kab = "Jawa-Tengah"
    elif len(clean_kabs) == 1:
        clean_kab = clean_kabs[0]
    elif len(clean_kabs) == 2:
        clean_kab = f"{clean_kabs[0]}-{clean_kabs[1]}"
    else:
        clean_kab = f"{clean_kabs[0]}-dkk"

    # Desa (ringkas dan padat)
    desa_list = []
    for v in (villages or []):
        d = (v.get("desa") or "").strip()
        d_clean = re.sub(r"^(?:Desa|Kelurahan)\s*", "", d, flags=re.I).strip().replace(" ", "-")
        if d_clean and d_clean not in desa_list:
            desa_list.append(d_clean)

    if not desa_list:
        desa_tag = "Umum"
    elif len(desa_list) == 1:
        desa_tag = desa_list[0]
    elif len(desa_list) == 2:
        desa_tag = f"{desa_list[0]}-{desa_list[1]}"
    else:
        desa_tag = f"{desa_list[0]}-dkk"

    fn = f"{date_tag}_{clean_kab}_{desa_tag}.docx"
    fn = re.sub(r'[\\/*?:"<>|]', "", fn)
    return fn


def ensure_personel_table_pagination(docx_path: str, pelaksana_names: Optional[List[Any]] = None) -> bool:
    """
    Memeriksa apakah tabel personel pada dokumen Word terpotong/terpisah di dua halaman berbeda
    (atau teks penutup laporan terpisah dari tabel tanda tangan).
    Jika terpotong, secara otomatis menyisipkan page break (w:pageBreakBefore) tepat sebelum butir
    catatan lapangan 'Tindak lanjut dan rekomendasi' (atau kendala/poin paling cocok sebelumnya)
    pada desa terakhir sebelum penutup, sehingga seluruh tabel personel dan penutup tampil utuh,
    rapi, dan berada pada halaman yang sama.
    Menggunakan WordCraft CLI (ArtCraft) untuk deteksi pagination presisi instan (sub-detik).
    """
    global pypdf
    if not os.path.exists(docx_path):
        return False

    if pypdf is None:
        p310_site = os.path.expandvars(r"%LOCALAPPDATA%\Programs\Python\Python310\Lib\site-packages")
        if os.path.exists(p310_site) and p310_site not in sys.path:
            sys.path.insert(0, p310_site)
            try:
                import pypdf  # type: ignore
            except Exception:
                pass

    wc_cli = (os.environ.get("WORDCRAFT_CLI_PATH") or "").strip()
    if not wc_cli or not os.path.exists(wc_cli):
        for cand_wc in [
            r"C:\Program Files\WordCraft\wordcraft-cli.exe",
            shutil.which("wordcraft-cli") or "",
            os.path.expandvars(r"%LOCALAPPDATA%\Programs\WordCraft\wordcraft-cli.exe"),
            os.path.expandvars(r"%LOCALAPPDATA%\WordCraft\wordcraft-cli.exe"),
        ]:
            if cand_wc and os.path.exists(cand_wc):
                wc_cli = cand_wc
                break
        else:
            wc_cli = ""

    soffice_cli = ""
    if not wc_cli:
        soffice_cli = shutil.which("soffice") or shutil.which("libreoffice") or ""

    def _insert_page_break_before(p_elem_obj):
        pPr_el = p_elem_obj._element.get_or_add_pPr()
        if pPr_el.xpath('./w:pageBreakBefore'):
            return None
        pb_el = OxmlElement("w:pageBreakBefore")
        # Maintain valid OOXML CT_PPr schema order (after pStyle/keepNext/keepLines, before spacing/ind/jc)
        insert_idx = 0
        for child_el in list(pPr_el):
            local = child_el.tag.split('}')[-1]
            if local in ("pStyle", "keepNext", "keepLines"):
                insert_idx += 1
            else:
                break
        pPr_el.insert(insert_idx, pb_el)
        return pb_el

    try:
        doc = docx.Document(docx_path)
        clean_pelaksana = []
        if pelaksana_names:
            for p in pelaksana_names:
                p_str = (p.get("nama") or p.get("name") or "") if isinstance(p, dict) else str(p)
                p_str = p_str.strip()
                if p_str:
                    clean_pelaksana.append(p_str)

        if not clean_pelaksana:
            for t in doc.tables:
                if len(t.columns) == 4 and len(t.rows) >= 1:
                    first_cell = t.rows[0].cells[0].text.strip()
                    if re.match(r"^\d+\.", first_cell):
                        for r in t.rows:
                            txt = r.cells[1].text.strip()
                            if txt and txt not in clean_pelaksana:
                                clean_pelaksana.append(txt)
                        break

        if not clean_pelaksana:
            return False

        # Cari kandidat paragraf untuk penyisipan page break
        # Prioritas 1: Poin 'Tindak lanjut dan rekomendasi' desa terakhir
        # Prioritas 2: Poin 'Kendala / permasalahan' desa terakhir
        # Prioritas 3: Poin catatan lapangan terakhir sebelum penutup
        # Prioritas 4 (fallback terakhir): Paragraf 'Dibuat di ...' agar blok penutup tidak pernah orphan
        dibuat_idx = -1
        for idx, p in enumerate(doc.paragraphs):
            t_low = p.text.lower()
            if "dibuat di" in t_low:
                dibuat_idx = idx
                break

        if dibuat_idx == -1:
            for idx, p in enumerate(doc.paragraphs):
                if "pembuat laporan" in p.text.lower():
                    dibuat_idx = idx
                    break

        candidates_tindak = []
        candidates_kendala = []
        candidates_other = []

        start_scan = dibuat_idx if dibuat_idx != -1 else len(doc.paragraphs)
        for idx in range(start_scan - 1, -1, -1):
            p = doc.paragraphs[idx]
            txt = p.text.strip()
            if not txt:
                continue
            if re.match(r"^(?:[A-Z]\.|\d+\.\s*Dasar|\d+\.\s*Umum)", txt):
                break
            if re.search(r"(?:tindak\s*lanjut|rekomendasi)", txt, re.I):
                candidates_tindak.append((idx, p, txt))
            elif re.search(r"(?:kendala|permasalahan)", txt, re.I):
                candidates_kendala.append((idx, p, txt))
            elif not re.match(r"^\d+\.\s*Desa\b", txt):
                candidates_other.append((idx, p, txt))
            else:
                candidates_other.append((idx, p, txt))
                break

        ordered_candidates = candidates_tindak + candidates_kendala + candidates_other
        if dibuat_idx != -1:
            p_dibuat = doc.paragraphs[dibuat_idx]
            ordered_candidates.append((dibuat_idx, p_dibuat, p_dibuat.text.strip()))
        if not ordered_candidates:
            return False

        # Fallback estimasi kapasitas halaman jika WordCraft CLI / LibreOffice / pypdf tidak tersedia
        def estimate_space_sufficient(doc_obj):
            needed_lines = 5.0 + (len(clean_pelaksana) * 2.75)
            lines_per_page = 38.0
            # Kop surat + judul + tabel Bagian A pada halaman pertama (~11 baris)
            total_lines = 11.0
            for p in doc_obj.paragraphs:
                txt = p.text.strip()
                if "dibuat di" in txt.lower() or "pembuat laporan" in txt.lower():
                    break
                pPr = p._element.pPr
                if pPr is not None and pPr.xpath('./w:pageBreakBefore'):
                    total_lines = math.ceil(total_lines / lines_per_page) * lines_per_page
                if not txt:
                    total_lines += 0.5
                    continue
                is_bullet = bool(pPr is not None and pPr.xpath('./w:numPr'))
                wrap_chars = 82.0 if is_bullet else 90.0
                p_lines = max(1, math.ceil(len(txt) / wrap_chars))
                total_lines += p_lines * 1.0 + 0.25

            current_page_used = total_lines % lines_per_page
            remaining_lines = lines_per_page - current_page_used
            return remaining_lines >= needed_lines

        pdf_converter = wc_cli or soffice_cli
        if not pdf_converter or not pypdf:
            if estimate_space_sufficient(doc):
                return False
            primary_cand = ordered_candidates[0]
            if _insert_page_break_before(primary_cand[1]) is not None:
                doc.save(docx_path)
                return True
            return False

        def check_split_state(doc_obj):
            with tempfile.NamedTemporaryFile(suffix=".docx", delete=False) as f_d, \
                 tempfile.NamedTemporaryFile(suffix=".pdf", delete=False) as f_p:
                temp_docx = f_d.name
                temp_pdf = f_p.name
            try:
                doc_obj.save(temp_docx)
                if wc_cli:
                    subprocess.run([wc_cli, "convert", temp_docx, temp_pdf], check=True, capture_output=True)
                else:
                    out_dir = os.path.dirname(temp_pdf)
                    subprocess.run(
                        [soffice_cli, "--headless", "--convert-to", "pdf", "--outdir", out_dir, temp_docx],
                        check=True,
                        capture_output=True,
                    )
                    gen_pdf = os.path.join(out_dir, os.path.splitext(os.path.basename(temp_docx))[0] + ".pdf")
                    if os.path.exists(gen_pdf) and gen_pdf != temp_pdf:
                        os.replace(gen_pdf, temp_pdf)
                reader = pypdf.PdfReader(temp_pdf)  # type: ignore
                personel_pages = {}
                pembuat_page = None
                dibuat_page = None

                for p_idx, page in enumerate(reader.pages, 1):
                    txt = page.extract_text() or ""
                    if "Pembuat Laporan" in txt and pembuat_page is None:
                        pembuat_page = p_idx
                    if "Dibuat di" in txt and dibuat_page is None:
                        dibuat_page = p_idx
                    for name in clean_pelaksana:
                        parts = name.split()
                        prefix = " ".join(parts[:2]) if len(parts) >= 2 else name
                        if prefix in txt and name not in personel_pages:
                            personel_pages[name] = p_idx
                pages_seen = set(personel_pages.values())
                if not pages_seen:
                    return False, set()

                table_page = min(pages_seen)
                is_split = (len(pages_seen) > 1) or \
                           (pembuat_page is not None and pembuat_page != table_page) or \
                           (dibuat_page is not None and dibuat_page != table_page)
                return is_split, pages_seen
            finally:
                for f in [temp_docx, temp_pdf]:
                    if os.path.exists(f):
                        try:
                            os.remove(f)
                        except Exception:
                            pass

        is_split, pages_seen = check_split_state(doc)
        if not is_split:
            return False

        for c_idx, p_cand, txt in ordered_candidates:
            pPr = p_cand._element.get_or_add_pPr()
            br_elem = _insert_page_break_before(p_cand)
            if br_elem is None:
                continue

            split_after, _ = check_split_state(doc)
            if not split_after:
                doc.save(docx_path)
                return True
            else:
                pPr.remove(br_elem)

        return False
    except Exception as ex:
        log_error("ensure_personel_table_pagination", ex)
        return False


def generate_monev_docx(
    report_data: Dict[str, Any],
    photos: List[Dict[str, Any]] = None,
    output_path: Optional[str] = None
) -> str:
    """
    Generates official standard Word document (.docx) for Pamsimas Monev Report
    by loading master template (which preserves KemenPU kop surat header logo,
    native Word numbering, fonts, margins, and bullet styles).
    """
    # 1. Load Master Template
    doc = docx.Document(TEMPLATE_DOCX)

    # Force all document styles to pure black (w:color 000000)
    for s in doc.styles:
        try:
            if s.font:
                s.font.color.rgb = RGBColor(0, 0, 0)
            rpr = s.element.xpath('./w:rPr')
            if rpr:
                for c_elem in rpr[0].xpath('./w:color'):
                    c_elem.set(qn('w:val'), '000000')
                    if qn('w:themeColor') in c_elem.attrib:
                        del c_elem.attrib[qn('w:themeColor')]
        except Exception:
            pass

    # Metadata extraction
    villages = report_data.get("villages", [])
    kab_list = resolve_kabupatens(report_data, villages)
    kabupaten_phrase = format_kabupaten_phrase(kab_list)
    kabupaten_clean = kab_list[0] if kab_list else "Magelang"
    kabupaten_full = f"Kota {kabupaten_clean}" if (kab_list and kab_list[0].lower().startswith("kota")) else f"Kabupaten {kabupaten_clean}"

    tahun = str(report_data.get("tahun", "2026")).strip()
    nomor_spt = report_data.get("nomor_spt", "CK07/T/Bpbpk11/2026/1766").strip()
    tanggal_spt = format_to_indonesian_date(report_data.get("tanggal_spt", "").strip())
    
    # Resolusi Tanggal Laporan:
    # Wajib H+1 perjalanan dinas terakhir TAPI tidak boleh weekend (Sabtu & Minggu) dan bukan libur nasional Indonesia.
    raw_lap = (report_data.get("tanggal_laporan") or "").strip()
    if raw_lap:
        tanggal_laporan = ensure_working_day(raw_lap)
    else:
        # Hitung H+1 hari kerja dari trip_end_date / tanggal_spt / trip_start_date
        r_end = (report_data.get("trip_end_date") or "").strip()
        if not r_end and tanggal_spt:
            p_s, p_e = parse_date_range_str(tanggal_spt)
            target_p = p_e or p_s
            if target_p:
                indo_m = ["", "Januari", "Februari", "Maret", "April", "Mei", "Juni", "Juli", "Agustus", "September", "Oktober", "November", "Desember"]
                r_end = f"{target_p[2]} {indo_m[target_p[1]]} {target_p[0]}"
        if not r_end:
            r_end = (report_data.get("trip_start_date") or "").strip()
        if r_end:
            tanggal_laporan = get_next_working_day(r_end)
        else:
            tanggal_laporan = ensure_working_day(f"21 September {tahun}")
    
    tanggal_laporan = format_to_indonesian_date(tanggal_laporan)
    tempat_pembuatan = "Semarang"

    pelaksana_raw = report_data.get("pelaksana", [])
    pelaksana = []
    for p in pelaksana_raw:
        if isinstance(p, dict):
            p_name = (p.get("nama") or p.get("name") or "").strip()
            if p_name:
                pelaksana.append(normalize_personel_title(p_name))
        elif isinstance(p, str) and p.strip():
            pelaksana.append(normalize_personel_title(p.strip()))

    # 2. Update Title P01 (Centered, Arial 12pt Bold, Line Spacing 1.5, Pure Black)
    p_title = doc.paragraphs[1]
    p_title.text = f"Monitoring dan Evaluasi Kegiatan Pamsimas {kabupaten_phrase} TA {tahun}"
    p_title.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p_title.paragraph_format.line_spacing = 1.5
    for r in p_title.runs:
        r.font.name = "Arial"
        r.font.size = Pt(12)
        r.bold = True
        r.font.color.rgb = RGBColor(0, 0, 0)

    # 3. Update P07 (1. Umum point 3)
    p_umum3 = doc.paragraphs[7]
    if len(villages) == 1:
        v0 = villages[0]
        v_desa = v0.get("desa") or v0.get("nama_desa") or ""
        v_kec = v0.get("kecamatan") or ""
        loc_str = f" (Desa {v_desa}, Kecamatan {v_kec})" if v_desa else ""
        p_umum3.text = (
            f"Kegiatan Monitoring dan Evaluasi (Monev) Pamsimas Tahun Anggaran {tahun} di {kabupaten_phrase} "
            f"dilaksanakan untuk memperoleh gambaran kondisi dan kemajuan pelaksanaan kegiatan di tingkat desa{loc_str}, "
            f"mengidentifikasi permasalahan yang dihadapi, serta memastikan pelaksanaan kegiatan tetap sesuai dengan target dan ketentuan yang telah ditetapkan."
        )
    else:
        p_umum3.text = (
            f"Kegiatan Monitoring dan Evaluasi (Monev) Pamsimas Tahun Anggaran {tahun} di {kabupaten_phrase} "
            f"dilaksanakan untuk memperoleh gambaran kondisi dan kemajuan pelaksanaan kegiatan di tingkat desa, "
            f"mengidentifikasi permasalahan yang dihadapi, serta memastikan pelaksanaan kegiatan tetap sesuai dengan target dan ketentuan yang telah ditetapkan."
        )
    p_umum3.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
    p_umum3.paragraph_format.line_spacing = 1.5
    for r in p_umum3.runs:
        r.font.name = "Arial"
        r.font.size = Pt(11)
        r.font.color.rgb = RGBColor(0, 0, 0)

    # Update P09 (2. Maksud dan Tujuan)
    for p_chk in doc.paragraphs[:15]:
        if "dimaksudkan sebagai upaya pengendalian" in p_chk.text:
            p_chk.text = f"Kegiatan Monitoring dan Evaluasi dimaksudkan sebagai upaya pengendalian dan pengawasan terhadap pelaksanaan Kegiatan Pamsimas TA {tahun} di tingkat desa."
            p_chk.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
            p_chk.paragraph_format.line_spacing = 1.5
            for r in p_chk.runs:
                r.font.name = "Arial"
                r.font.size = Pt(11)
                r.font.color.rgb = RGBColor(0, 0, 0)
            break

    # 4. Update P18 (3. Ruang Lingkup point 1)
    p_lingkup1 = doc.paragraphs[18]
    p_lingkup1.text = f"Monitoring dan Evaluasi pelaksanaan Kegiatan Pamsimas Tahun Anggaran {tahun} di tingkat {kabupaten_phrase}."
    p_lingkup1.paragraph_format.line_spacing = 1.5
    for r in p_lingkup1.runs:
        r.font.name = "Arial"
        r.font.size = Pt(11)
        r.font.color.rgb = RGBColor(0, 0, 0)

    # 5. Update P23 (4. Dasar Pelaksanaan)
    p_spt = None
    for p_chk in doc.paragraphs[:35]:
        if "Surat Perintah Tugas" in p_chk.text or "dilaksanakan berdasarkan" in p_chk.text:
            p_spt = p_chk
            break
    if p_spt is None and len(doc.paragraphs) > 23:
        p_spt = doc.paragraphs[23]

    spt_date_text = format_spt_full_date(report_data)
    spt_line = f"Kegiatan Monitoring dan Evaluasi dilaksanakan berdasarkan Surat Perintah Tugas Nomor: {nomor_spt}"
    if spt_date_text:
        spt_line += f" tanggal {spt_date_text}"
    spt_line = re.sub(r'[ \t]{2,}', ' ', spt_line.strip())
    if not spt_line.endswith("."):
        spt_line += "."
    if p_spt is not None:
        p_spt.text = spt_line
        p_spt.paragraph_format.line_spacing = 1.5
        for r in p_spt.runs:
            r.font.name = "Arial"
            r.font.size = Pt(11)
            r.font.color.rgb = RGBColor(0, 0, 0)

    # 6. Update P28 (A. Kegiatan yang Dilaksanakan point 2)
    p_keg2 = doc.paragraphs[28]
    p_keg2.text = f"Monitoring dan Evaluasi progres pelaksanaan Kegiatan Pamsimas TA {tahun} di {kabupaten_phrase}."
    p_keg2.paragraph_format.line_spacing = 1.5
    for r in p_keg2.runs:
        r.font.name = "Arial"
        r.font.size = Pt(11)
        r.font.color.rgb = RGBColor(0, 0, 0)

    # Pastikan seluruh run di paragraf template awal berwarna hitam
    for p in doc.paragraphs:
        for r in p.runs:
            if r.font:
                r.font.color.rgb = RGBColor(0, 0, 0)

    # 6b. Pastikan judul bagian & subbagian berformat bold, murni hitam, Arial:
    # - PENDAHULUAN
    # - 1. Umum
    # - 2. Maksud dan Tujuan
    # - 3. Ruang Lingkup
    # - 4. Dasar Pelaksanaan
    # - A. KEGIATAN YANG DILAKSANAKAN
    # - B. HASIL YANG DICAPAI
    def _is_monev_section_heading(text: str) -> bool:
        t = re.sub(r'\s+', ' ', text.strip()).upper()
        if t == "PENDAHULUAN":
            return True
        if t in ("1. UMUM", "2. MAKSUD DAN TUJUAN", "3. RUANG LINGKUP", "4. DASAR PELAKSANAAN"):
            return True
        if re.match(r"^(?:[A-Z]\.\s*)?KEGIATAN\s+YANG\s+DILAKSANAKAN$", t):
            return True
        if re.match(r"^(?:[A-Z]\.\s*)?HASIL\s+YANG\s+DICAPAI$", t):
            return True
        return False

    for s_name in ("Heading 1", "Heading 2"):
        if s_name in doc.styles:
            doc.styles[s_name].font.bold = True

    for p in doc.paragraphs:
        if _is_monev_section_heading(p.text):
            for r in p.runs:
                r.bold = True
                if r.font:
                    r.font.name = "Arial"
                    r.font.size = Pt(11)
                    r.font.color.rgb = RGBColor(0, 0, 0)

    # 7. Identifikasi P32 ("B. HASIL YANG DICAPAI") dan P54 (pembatas Section 1)
    p32_idx = 32
    for idx, p in enumerate(doc.paragraphs):
        if "B. HASIL YANG DICAPAI" in p.text:
            p32_idx = idx
            break

    p54_elem = None
    for idx, p in enumerate(doc.paragraphs):
        if idx > p32_idx and p._element.xpath('./w:pPr/w:sectPr'):
            p54_elem = p._element
            break

    body_parent = doc._body._element

    # Hapus paragraf lama template antara P32 dan P54
    p32_elem = doc.paragraphs[p32_idx]._element
    start_remove = False
    to_remove = []
    for child in list(body_parent):
        if child == p32_elem:
            start_remove = True
            continue
        if start_remove:
            if child == p54_elem:
                break
            to_remove.append(child)

    for elem in to_remove:
        body_parent.remove(elem)

    # Helper penyisipan sebelum target p54
    def insert_before_target(elem):
        if p54_elem is not None:
            body_parent.insert(body_parent.index(p54_elem), elem)
        else:
            body_parent.append(elem)

    # 8. Tambahkan Narasi Desa (B. HASIL YANG DICAPAI)
    for v_idx, v in enumerate(villages):
        desa_name = (v.get("desa") or v.get("nama_desa") or "").strip()
        kec_name = (v.get("kecamatan") or "").strip()
        v_kab_raw = (v.get("kabupaten") or (kab_list[0] if kab_list else "")).strip()
        v_kab_clean = re.sub(r"^(?:Kabupaten|Kota)\s*", "", v_kab_raw, flags=re.I).strip()
        v_kab_full = f"Kota {v_kab_clean}" if v_kab_raw.lower().startswith("kota") else f"Kabupaten {v_kab_clean}"
        notes_raw = (v.get("notes") or "").strip()
        narrative = (v.get("narrative") or v.get("hasil") or "").strip()
        v_kondisi_date = get_village_kondisi_per_date(v, report_data)

        # Otomatis ubah catatan lapangan menjadi narasi profesional komprehensif jika belum disusun atau masih berupa raw notes
        if notes_raw and (not narrative or narrative == notes_raw or len(narrative) < 60):
            try:
                res_draft = draft_village_narrative(
                    notes=notes_raw,
                    desa=desa_name,
                    kecamatan=kec_name,
                    kabupaten=v_kab_full,
                    tanggal=v_kondisi_date,
                    tahun=tahun
                )
                if res_draft.get("success") and res_draft.get("narrative"):
                    narrative = res_draft["narrative"]
                else:
                    err_msg = res_draft.get("error") or "Koneksi internet tidak terhubung atau layanan AI sedang tidak dapat dijangkau. Pembuatan laporan dihentikan."
                    raise ConnectionError(err_msg)
            except ConnectionError:
                raise
            except Exception as ex:
                log_error("auto_draft_village_in_docx", ex)
                raise ConnectionError(str(ex))

        # Sanitasi ketat: eliminasi kata 'proyek'/'program'/'program pamsimas' & standarisasi KBBI
        narrative = sanitize_pamsimas_text(narrative)
        if narrative:
            narrative = re.sub(
                r'(kondisi\s+per\s+)[A-Za-z0-9\s–\-]+?(\s+(?:adalah\s+sebagai\s+berikut|menunjukkan|sebagai\s+berikut|merupakan|yakni)|[.:])',
                rf'\g<1>{v_kondisi_date}\g<2>',
                narrative,
                flags=re.I
            )

        if len(kab_list) > 1:
            heading_text = f"{v_idx + 1}. Desa {desa_name}, Kecamatan {kec_name}, {v_kab_full}"
        else:
            heading_text = f"{v_idx + 1}. Desa {desa_name}, Kecamatan {kec_name}" if len(villages) > 1 else f"1. Desa {desa_name}, Kecamatan {kec_name}"
        # Heading desa murni bold hitam Arial 11pt, spasi sebelum 6pt
        p_hdr = make_xml_paragraph(text=heading_text, bold=True, font_name="Arial", font_size_pt=11.0, alignment="both", line_spacing=1.5, space_before_pt=6, space_after_pt=2)
        insert_before_target(p_hdr)

        if narrative:
            lines = narrative.split("\n")
            for line in lines:
                line_clean = line.strip()
                if not line_clean:
                    continue
                if re.match(r"^(?:\*{0,2}B\.?\s*HASIL\s*YANG\s*DICAPAI\*{0,2})", line_clean, flags=re.I):
                    continue
                if re.match(r"^\d+\.\s*Desa\s+", line_clean, flags=re.I):
                    continue

                # Normalisasi tanda baca sesuai KBBI:
                # 1. Selalu berikan spasi setelah titik dua (kecuali waktu/jam HH:MM atau markdown :**)
                line_clean = re.sub(r':\*\*(?!\s)', ':** ', line_clean)
                line_clean = re.sub(r':([^\s\d/*])', r': \1', line_clean)
                # 2. Format desimal persen koma sesuai KBBI (misal 23.12% -> 23,12%)
                line_clean = re.sub(r'(\d+)\.(\d+)\s*%', r'\1,\2%', line_clean)
                # 3. Spasi setelah koma dan titik jika menempel ke huruf
                line_clean = re.sub(r',([a-zA-Z])', r', \1', line_clean)

                # Cek apakah sub-heading khusus tanpa isi di baris sama (Kendala / Tindak lanjut)
                if re.match(r"^(?:Kendala(?:\s+dan\s+permasalahan|\s+yang\s+dialami)?|Permasalahan|Rencana?\s+tindak\s+lanjut|Tindak\s+lanjut)\b", line_clean, flags=re.I) and (":" in line_clean or line_clean.endswith(".") or len(line_clean) < 45) and not re.search(r':\s*\S{20,}', line_clean):
                    clean_sub = re.sub(r'[ \t]{2,}', ' ', line_clean.replace("**", "").replace("*", "").strip())
                    p_sub = make_xml_paragraph(text=clean_sub, bold=True, font_name="Arial", font_size_pt=11.0, alignment="both", line_spacing=1.5, space_before_pt=6, space_after_pt=2)
                    insert_before_target(p_sub)
                    continue

                # Cek apakah pengantar umum (misal diakhiri "sebagai berikut:")
                if re.search(r"sebagai\s+berikut\s*[:\.]?$", line_clean, flags=re.I) and not line_clean.startswith(("*", "-", "•", "+")):
                    clean_intro = re.sub(r'[ \t]{2,}', ' ', line_clean.replace("**", "").replace("*", "").strip())
                    p_intro = make_xml_paragraph(text=clean_intro, font_name="Arial", font_size_pt=11.0, alignment="both", line_spacing=1.5, space_after_pt=2)
                    insert_before_target(p_intro)
                    continue

                # Ekstraksi butir teknis / bullets
                is_bullet_char = bool(re.match(r"^[\*\-\•\+\–]\s*", line_clean) or re.match(r"^\d+[\.\)]\s*", line_clean))
                clean_content = re.sub(r"^[\*\-\•\+\–]\s*", "", line_clean)
                clean_content = re.sub(r"^\d+[\.\)]\s*", "", clean_content).strip()

                label = ""
                val = ""

                # Pola 1: Markdown bold prefix (**Label:** Isi atau **Label**: Isi)
                m_markdown_bold = re.match(r"^\*\*(.+?)\*\*\s*[:\.]?\s*(.*)$", clean_content)
                if m_markdown_bold:
                    label = m_markdown_bold.group(1).strip().rstrip(":").rstrip(".")
                    val = m_markdown_bold.group(2).strip().replace("**", "").replace("*", "")
                elif ":" in clean_content:
                    parts = clean_content.split(":", 1)
                    cand_label = parts[0].strip().replace("**", "").replace("*", "")
                    if len(cand_label) <= 45 and not cand_label.lower().startswith("http") and not cand_label.isdigit():
                        label = cand_label
                        val = parts[1].strip().replace("**", "").replace("*", "")
                    elif is_bullet_char:
                        val = clean_content.replace("**", "").replace("*", "")
                    else:
                        clean_para = re.sub(r'[ \t]{2,}', ' ', line_clean.replace("**", "").replace("*", "").strip())
                        p_txt = make_xml_paragraph(text=clean_para, font_name="Arial", font_size_pt=11.0, alignment="both", line_spacing=1.5, space_after_pt=4)
                        insert_before_target(p_txt)
                        continue
                elif is_bullet_char:
                    val = clean_content.replace("**", "").replace("*", "")
                else:
                    clean_para = re.sub(r'[ \t]{2,}', ' ', line_clean.replace("**", "").replace("*", "").strip())
                    p_txt = make_xml_paragraph(text=clean_para, font_name="Arial", font_size_pt=11.0, alignment="both", line_spacing=1.5, space_after_pt=4)
                    insert_before_target(p_txt)
                    continue

                # Buat bullet item yang rapi, indent simetris tidak terlalu menjorok, subjudul tebal hitam
                p_blt = make_xml_bullet(
                    text=val,
                    label=label,
                    num_id=15,
                    line_spacing=1.5,
                    left_indent_dxa=500,
                    hanging_indent_dxa=250
                )
                insert_before_target(p_blt)
        else:
            p_default = make_xml_paragraph(
                text=f"Hasil monitoring dan evaluasi pelaksanaan Kegiatan Pamsimas TA {tahun} di Desa {desa_name}, Kecamatan {kec_name}, {v_kab_full}, kondisi per {v_kondisi_date} menunjukkan pekerjaan fisik dan administrasi berjalan sesuai rencana.",
                font_name="Arial", font_size_pt=11.0, alignment="both", line_spacing=1.5, space_after_pt=4
            )
            insert_before_target(p_default)

    # 9. Penutup Laporan Resmi
    # Bagian 'Dibuat di Semarang\npada tanggal [tanggal_laporan]\nPembuat Laporan,'
    # Wajib DIBOLD, warna HITAM, rata tengah pada ketiga baris tersebut (center aligned relative to each other),
    # dan tetap berada di sebelah kanan-atas daripada tabel personel (sejajar di atas kolom tanda tangan).
    p_penutup1 = make_xml_paragraph(text="Dibuat di Semarang", bold=True, font_name="Arial", font_size_pt=11.0, alignment="center", line_spacing=1.5, space_before_pt=12, space_after_pt=2, indent_left_dxa=5472, indent_right_dxa=0)
    p_penutup2 = make_xml_paragraph(text=f"pada tanggal {tanggal_laporan}", bold=True, font_name="Arial", font_size_pt=11.0, alignment="center", line_spacing=1.5, space_before_pt=2, space_after_pt=2, indent_left_dxa=5472, indent_right_dxa=0)
    p_penutup3 = make_xml_paragraph(text="Pembuat Laporan,", bold=True, font_name="Arial", font_size_pt=11.0, alignment="center", line_spacing=1.5, space_before_pt=2, space_after_pt=8, indent_left_dxa=5472, indent_right_dxa=0)
    for p_pen in [p_penutup1, p_penutup2, p_penutup3]:
        pPr_pen = p_pen.xpath('./w:pPr')
        if pPr_pen:
            # Sisipkan keepNext & keepLines tepat setelah pStyle sesuai urutan skema OOXML CT_PPr
            p_children = list(pPr_pen[0])
            ins_pos = 1 if (p_children and p_children[0].tag.endswith('}pStyle')) else 0
            pPr_pen[0].insert(ins_pos, OxmlElement('w:keepNext'))
            pPr_pen[0].insert(ins_pos + 1, OxmlElement('w:keepLines'))
    insert_before_target(p_penutup1)
    insert_before_target(p_penutup2)
    insert_before_target(p_penutup3)

    # 10. Tabel Pelaksana Monev (HANYA JIKA DIISI USER)
    # Kolom nomor kecil saja (0.32 in), kolom nama personel cukup leluasa (3.48 in),
    # dan kolom tanda tangan (1.25 in masing-masing)
    table_p = None
    if pelaksana:
        table_p = doc.add_table(rows=len(pelaksana), cols=4)
        table_p.alignment = WD_TABLE_ALIGNMENT.CENTER
        table_p.autofit = False
        col_widths = [Inches(0.32), Inches(3.48), Inches(1.25), Inches(1.25)]

        existing_grid = table_p._tbl.xpath('./w:tblGrid')
        if existing_grid:
            table_p._tbl.remove(existing_grid[0])
        tblGrid = OxmlElement('w:tblGrid')
        for w in col_widths:
            gc = OxmlElement('w:gridCol')
            gc.set(qn('w:w'), str(int(w.inches * 1440)))
            tblGrid.append(gc)
        table_p._tbl.insert(1, tblGrid)

        for p_idx, nama in enumerate(pelaksana):
            row = table_p.rows[p_idx]
            row.height = Pt(34) # Ruang tanda tangan vertikal nyaman dan simetris
            trPr = row._tr.get_or_add_trPr()
            trPr.append(OxmlElement('w:cantSplit'))

            row.cells[0].text = f"{p_idx + 1}."
            row.cells[1].text = nama

            if p_idx % 2 == 0:
                row.cells[2].text = f"{p_idx + 1}. …………"
                row.cells[3].text = ""
            else:
                row.cells[2].text = ""
                row.cells[3].text = f"{p_idx + 1}. …………"

            for c_i, c in enumerate(row.cells):
                c.width = col_widths[c_i]
                tcPr = c._tc.get_or_add_tcPr()
                tcW = OxmlElement('w:tcW')
                tcW.set(qn('w:w'), str(int(col_widths[c_i].inches * 1440)))
                tcW.set(qn('w:type'), 'dxa')
                tcPr.append(tcW)

                set_cell_borders(
                    c,
                    top={'val': 'single', 'sz': 4, 'color': 'auto'},
                    bottom={'val': 'single', 'sz': 4, 'color': 'auto'},
                    left={'val': 'single', 'sz': 4, 'color': 'auto'},
                    right={'val': 'single', 'sz': 4, 'color': 'auto'}
                )
                # Set vertical alignment center (align center secara vertikal)
                vAlign = OxmlElement('w:vAlign')
                vAlign.set(qn('w:val'), 'center')
                tcPr.append(vAlign)

                for para in c.paragraphs:
                    # Alignment teks horizontal sesuai arahan resmi:
                    # nomor: align center
                    # nama: align center left (vertikal center, teks kiri)
                    # space tanda tangan: align center
                    if c_i == 0:
                        para.alignment = WD_ALIGN_PARAGRAPH.CENTER
                    elif c_i == 1:
                        para.alignment = WD_ALIGN_PARAGRAPH.LEFT
                    else:
                        para.alignment = WD_ALIGN_PARAGRAPH.CENTER

                    para.paragraph_format.line_spacing = 1.0
                    if p_idx < len(pelaksana) - 1:
                        pPr_c = para._element.get_or_add_pPr()
                        pPr_c.append(OxmlElement('w:keepNext'))
                    for r_c in para.runs:
                        r_c.font.name = 'Arial'
                        r_c.font.size = Pt(10)
                        r_c.font.color.rgb = RGBColor(0, 0, 0)
                        rPr_c = r_c._r.get_or_add_rPr()
                        w_col = OxmlElement('w:color')
                        w_col.set(qn('w:val'), '000000')
                        rPr_c.append(w_col)

        tbl_p_elem = table_p._tbl
        body_parent.remove(tbl_p_elem)
        insert_before_target(tbl_p_elem)

    # 11. Hapus tabel bawaan template lama
    for t in list(doc.tables):
        if table_p is None or t._tbl != table_p._tbl:
            t._element.getparent().remove(t._element)

    # 12. Penanganan Section 2 (Dokumentasi Foto)
    has_photos = bool(photos and len(photos) > 0)
    body_sectpr = body_parent.xpath('./w:sectPr')
    body_sectpr_elem = body_sectpr[0] if body_sectpr else None

    if has_photos:
        # Pertahankan Section 2 dengan margin simetris 1.00in
        # Bersihkan semua elemen setelah p54_elem kecuali body_sectpr_elem
        if p54_elem is not None:
            p54_idx_in_parent = body_parent.index(p54_elem)
            to_remove_after = [el for el in list(body_parent)[p54_idx_in_parent + 1:] if el != body_sectpr_elem]
            for elem in to_remove_after:
                body_parent.remove(elem)

        # Judul Dokumentasi Foto (keepNext agar judul tidak terpisah dari tabel foto pertama)
        p_photo_title = doc.add_paragraph()
        p_photo_title.text = f"Monitoring Kegiatan Pamsimas TA {tahun}"
        p_photo_title.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p_photo_title.paragraph_format.line_spacing = 1.2
        p_photo_title.paragraph_format.space_before = Pt(6)
        p_photo_title.paragraph_format.space_after = Pt(12)
        p_photo_title.paragraph_format.keep_with_next = True
        for r in p_photo_title.runs:
            r.font.name = "Arial"
            r.font.size = Pt(12)
            r.bold = True
            r.font.color.rgb = RGBColor(0, 0, 0)

        p_title_elem = p_photo_title._p
        body_parent.remove(p_title_elem)
        if body_sectpr_elem is not None:
            body_parent.insert(body_parent.index(body_sectpr_elem), p_title_elem)
        else:
            body_parent.append(p_title_elem)

        def _insert_after_photo_title_area(elem_to_insert):
            if body_sectpr_elem is not None:
                body_parent.insert(body_parent.index(body_sectpr_elem), elem_to_insert)
            else:
                body_parent.append(elem_to_insert)

        def _decode_and_stamp_photo(photo_item):
            img_bytes = photo_item.get("bytes")
            if isinstance(img_bytes, list):
                img_bytes = bytes(img_bytes)
            if not img_bytes and photo_item.get("path"):
                cand_path = os.path.abspath(photo_item["path"])
                allowed_roots = [os.path.abspath(DOCX_MEDIA_DIR), os.path.abspath(DOCX_UPLOADS_DIR)]
                is_safe = False
                for ar in allowed_roots:
                    try:
                        if os.path.commonpath([ar, cand_path]) == ar:
                            is_safe = True
                            break
                    except Exception:
                        pass
                if is_safe and os.path.isfile(cand_path):
                    with open(cand_path, "rb") as f:
                        img_bytes = f.read()

            if not img_bytes:
                return None

            is_original = bool(photo_item.get("already_stamped") or photo_item.get("keep_original") or photo_item.get("is_original"))
            try:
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

                if not is_original:
                    t_str = photo_item.get("time_str") or datetime.now().strftime("%A, %d %B %Y %H:%M:%S WIB")
                    lat_val = str(photo_item.get("lat") or "-7.500000")
                    lon_val = str(photo_item.get("lon") or "110.500000")
                    d_val = photo_item.get("dusun", "")
                    ds_val = photo_item.get("desa", "")
                    kc_val = photo_item.get("kecamatan", "")
                    raw_photo_kb = photo_item.get("kabupaten")
                    if not raw_photo_kb and ds_val:
                        for vm in villages:
                            if (vm.get("desa") or "").strip().lower() == ds_val.strip().lower():
                                raw_photo_kb = vm.get("kabupaten")
                                break
                    if not raw_photo_kb:
                        raw_photo_kb = kabupaten_full
                    raw_clean_kb = re.sub(r"^(?:Kabupaten|Kota)\s*", "", str(raw_photo_kb), flags=re.I).strip()
                    kb_val = f"Kota {raw_clean_kb}" if str(raw_photo_kb).lower().startswith("kota") else f"Kabupaten {raw_clean_kb}"
                    c_addr = photo_item.get("custom_address") or photo_item.get("address")

                    stamped_img = apply_stamp(
                        pil_img,
                        time_str=t_str,
                        lat=lat_val,
                        lon=lon_val,
                        dusun=d_val,
                        desa=ds_val,
                        kecamatan=kc_val,
                        kabupaten=kb_val,
                        custom_address=c_addr,
                        address_mode=photo_item.get("address_mode", "auto")
                    )
                    buf = io.BytesIO()
                    stamped_img.convert("RGB").save(buf, format="JPEG", quality=92)
                    return buf.getvalue()

                buf = io.BytesIO()
                pil_img.convert("RGB").save(buf, format="JPEG", quality=92)
                return buf.getvalue()
            except Exception as e:
                log_error("photo_table_stamping", e)
                try:
                    pil_fb = Image.open(io.BytesIO(img_bytes))
                    pil_fb.load()
                    if pil_fb.mode in ("RGBA", "LA", "P"):
                        bg = Image.new("RGB", pil_fb.size, (255, 255, 255))
                        if pil_fb.mode == "P":
                            pil_fb = pil_fb.convert("RGBA")
                        bg.paste(pil_fb, mask=pil_fb.split()[-1] if pil_fb.mode in ("RGBA", "LA") else None)
                        pil_fb = bg
                    elif pil_fb.mode != "RGB":
                        pil_fb = pil_fb.convert("RGB")
                    buf_fb = io.BytesIO()
                    pil_fb.save(buf_fb, format="JPEG", quality=92)
                    return buf_fb.getvalue()
                except Exception as e_fb:
                    log_error("photo_table_fallback_jpeg", e_fb)
                    return None

        # Kelompokkan foto berdasarkan desa (retain kategori tabel foto per desa)
        # Urutan mengikuti daftar desa pada laporan terlebih dahulu, kemudian desa lain di foto
        village_meta_map = {}
        ordered_group_keys = []
        for vm in villages:
            vd = (vm.get("desa") or "").strip()
            if vd:
                vk = vd.lower()
                if vk not in village_meta_map:
                    village_meta_map[vk] = {
                        "desa": vd,
                        "kecamatan": (vm.get("kecamatan") or "").strip(),
                        "kabupaten": (vm.get("kabupaten") or "").strip(),
                    }
                    ordered_group_keys.append(vk)

        photo_groups = {}
        fallback_single_desa = ordered_group_keys[0] if len(ordered_group_keys) == 1 else ""
        for p_item in photos:
            p_desa = (p_item.get("desa") or "").strip()
            if not p_desa and fallback_single_desa:
                p_desa = village_meta_map[fallback_single_desa]["desa"]
            g_key = p_desa.lower() if p_desa else "__umum__"
            if g_key not in photo_groups:
                photo_groups[g_key] = []
                if g_key not in ordered_group_keys:
                    ordered_group_keys.append(g_key)
                if g_key != "__umum__" and g_key not in village_meta_map:
                    village_meta_map[g_key] = {
                        "desa": p_desa,
                        "kecamatan": (p_item.get("kecamatan") or "").strip(),
                        "kabupaten": (p_item.get("kabupaten") or "").strip(),
                    }
            photo_groups[g_key].append(p_item)

        active_group_keys = [gk for gk in ordered_group_keys if photo_groups.get(gk)]

        # Pre-process & stamp all photos in parallel (Pillow releases GIL on resize/blur/JPEG encode)
        all_ordered_photos = [p_item for gk in active_group_keys for p_item in photo_groups[gk]]
        stamped_bytes_by_id = {}
        if len(all_ordered_photos) > 1:
            max_workers = min(os.cpu_count() or 4, 6, len(all_ordered_photos))
            with ThreadPoolExecutor(max_workers=max_workers) as executor:
                results = list(executor.map(_decode_and_stamp_photo, all_ordered_photos))
            for p_obj, res_bytes in zip(all_ordered_photos, results):
                stamped_bytes_by_id[id(p_obj)] = res_bytes
        elif len(all_ordered_photos) == 1:
            stamped_bytes_by_id[id(all_ordered_photos[0])] = _decode_and_stamp_photo(all_ordered_photos[0])

        for g_idx, g_key in enumerate(active_group_keys):
            g_photos = photo_groups[g_key]
            num_photo_rows = (len(g_photos) + 1) // 2
            has_caption = (g_key != "__umum__")
            total_rows = num_photo_rows + (1 if has_caption else 0)

            v_table = doc.add_table(rows=total_rows, cols=2)
            v_table.alignment = WD_TABLE_ALIGNMENT.CENTER

            # Prevent individual rows from splitting mid-cell
            for r_obj in v_table.rows:
                r_obj._tr.get_or_add_trPr().append(OxmlElement('w:cantSplit'))

            for idx, photo_item in enumerate(g_photos):
                row_idx = idx // 2
                col_idx = idx % 2
                cell = v_table.rows[row_idx].cells[col_idx]
                cell.width = Inches(3.25)
                set_cell_borders(
                    cell,
                    top={'val': 'single', 'sz': 4, 'color': 'auto'},
                    bottom={'val': 'single', 'sz': 4, 'color': 'auto'},
                    left={'val': 'single', 'sz': 4, 'color': 'auto'},
                    right={'val': 'single', 'sz': 4, 'color': 'auto'}
                )

                sanitized_jpg_bytes = stamped_bytes_by_id.get(id(photo_item))
                if sanitized_jpg_bytes:
                    try:
                        para = cell.paragraphs[0]
                        para.alignment = WD_ALIGN_PARAGRAPH.CENTER
                        para.paragraph_format.space_before = Pt(4)
                        para.paragraph_format.space_after = Pt(4)
                        if has_caption and row_idx == num_photo_rows - 1:
                            para.paragraph_format.keep_with_next = True
                        run = para.add_run()
                        run.add_picture(io.BytesIO(sanitized_jpg_bytes), width=Inches(3.10))
                    except Exception as e:
                        log_error("photo_table_add_picture", e)

            # Jika jumlah foto ganjil di desa ini, pastikan sel kosong terakhir tetap berbingkai rapi
            if len(g_photos) % 2 == 1:
                empty_cell = v_table.rows[num_photo_rows - 1].cells[1]
                empty_cell.width = Inches(3.25)
                set_cell_borders(
                    empty_cell,
                    top={'val': 'single', 'sz': 4, 'color': 'auto'},
                    bottom={'val': 'single', 'sz': 4, 'color': 'auto'},
                    left={'val': 'single', 'sz': 4, 'color': 'auto'},
                    right={'val': 'single', 'sz': 4, 'color': 'auto'}
                )
                if has_caption:
                    empty_cell.paragraphs[0].paragraph_format.keep_with_next = True

            # Baris caption kategori desa di paling bawah tabel desa
            if has_caption:
                meta_v = village_meta_map.get(g_key, {})
                cap_desa = meta_v.get("desa") or (g_photos[0].get("desa") or "").strip()
                cap_kec = meta_v.get("kecamatan") or next(
                    ((gp.get("kecamatan") or "").strip() for gp in g_photos if (gp.get("kecamatan") or "").strip()),
                    ""
                )
                raw_cap_kab = meta_v.get("kabupaten") or next(
                    ((gp.get("kabupaten") or "").strip() for gp in g_photos if (gp.get("kabupaten") or "").strip()),
                    ""
                ) or kabupaten_full
                clean_cap_kab = re.sub(r"^(?:Kabupaten|Kota)\s*", "", raw_cap_kab, flags=re.I).strip()
                cap_kab_full = f"Kota {clean_cap_kab}" if raw_cap_kab.lower().startswith("kota") else f"Kabupaten {clean_cap_kab}"
                cap_prov = next(
                    ((gp.get("provinsi") or "").strip() for gp in g_photos if (gp.get("provinsi") or "").strip()),
                    "Jawa Tengah"
                )

                cap_row = v_table.rows[num_photo_rows]
                cap_cell = cap_row.cells[0].merge(cap_row.cells[1])
                cap_cell.width = Inches(6.50)
                set_cell_borders(
                    cap_cell,
                    top={'val': 'single', 'sz': 4, 'color': 'auto'},
                    bottom={'val': 'single', 'sz': 4, 'color': 'auto'},
                    left={'val': 'single', 'sz': 4, 'color': 'auto'},
                    right={'val': 'single', 'sz': 4, 'color': 'auto'}
                )
                cap_tcPr = cap_cell._tc.get_or_add_tcPr()
                cap_vAlign = OxmlElement('w:vAlign')
                cap_vAlign.set(qn('w:val'), 'center')
                cap_tcPr.append(cap_vAlign)

                loc_parts = [f"Desa {cap_desa}"]
                if cap_kec:
                    loc_parts.append(f"Kecamatan {cap_kec}")
                loc_parts.append(cap_kab_full)
                loc_parts.append(f"Provinsi {cap_prov}")
                cap_text = (
                    f"Kegiatan Monitoring dan Evaluasi pada Lokasi Pembangunan Pelaksanaan "
                    f"Pamsimas TA {tahun} di {', '.join(loc_parts)}"
                )

                cap_p = cap_cell.paragraphs[0]
                cap_p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                cap_p.paragraph_format.line_spacing = 1.15
                cap_p.paragraph_format.space_before = Pt(8)
                cap_p.paragraph_format.space_after = Pt(8)
                cap_run = cap_p.add_run(cap_text)
                cap_run.font.name = "Arial"
                cap_run.font.size = Pt(10.5)
                cap_run.bold = True
                cap_run.font.color.rgb = RGBColor(0, 0, 0)

            tbl_photo_elem = v_table._tbl
            body_parent.remove(tbl_photo_elem)
            _insert_after_photo_title_area(tbl_photo_elem)

            if g_idx < len(active_group_keys) - 1:
                p_gap = doc.add_paragraph()
                p_gap.paragraph_format.space_before = Pt(0)
                p_gap.paragraph_format.space_after = Pt(6)
                p_gap.paragraph_format.line_spacing = 1.0
                p_gap_elem = p_gap._p
                body_parent.remove(p_gap_elem)
                _insert_after_photo_title_area(p_gap_elem)
    else:
        # Jika TIDAK ADA foto:
        # Ambil sectPr dari p54, pindahkan ke akhir body sebagai sectPr dokumen,
        # dan hapus seluruh sisa elemen setelah teks penutup/tanda tangan
        if p54_elem is not None:
            sectpr_1_list = p54_elem.xpath('./w:pPr/w:sectPr')
            if sectpr_1_list:
                sectpr_1 = sectpr_1_list[0]
                if body_sectpr_elem is not None:
                    body_parent.remove(body_sectpr_elem)
                body_parent.append(sectpr_1)

            p54_idx_in_parent = body_parent.index(p54_elem)
            to_remove_after = [el for el in list(body_parent)[p54_idx_in_parent:] if el.tag != qn('w:sectPr')]
            for elem in to_remove_after:
                body_parent.remove(elem)

    # 13. SWEEP PURE BLACK 100% (Anti Non-Hitam) & NORMALISASI SPASI GANDA KBBI:
    # Pastikan setiap run teks (w:r) di seluruh dokumen (body, header, footer, tabel) berwarna hitam murni (000000)
    # serta bebas dari spasi ganda (double space) baik di dalam run maupun antar-run.
    targets_to_sweep = [doc._body._element]
    for s in doc.sections:
        targets_to_sweep.append(s.header._element)
        targets_to_sweep.append(s.footer._element)

    for target in targets_to_sweep:
        for p_elem in target.xpath('.//w:p'):
            prev_ended_with_space = False
            for t_elem in p_elem.xpath('.//w:t'):
                if t_elem.text:
                    cleaned_t = re.sub(r'[ \t]{2,}', ' ', t_elem.text)
                    if prev_ended_with_space and cleaned_t.startswith(' '):
                        cleaned_t = cleaned_t.lstrip(' ')
                    t_elem.text = cleaned_t
                    prev_ended_with_space = cleaned_t.endswith(' ')

        for r_elem in target.xpath('.//w:r'):
            # Abaikan run gambar/drawing murni tanpa teks jika tidak ada rPr
            rPr = r_elem.xpath('./w:rPr')
            if not rPr:
                rPr_elem = OxmlElement('w:rPr')
                r_elem.insert(0, rPr_elem)
            else:
                rPr_elem = rPr[0]

            c_nodes = rPr_elem.xpath('./w:color')
            if c_nodes:
                for c in c_nodes:
                    c.set(qn('w:val'), '000000')
                    if qn('w:themeColor') in c.attrib:
                        del c.attrib[qn('w:themeColor')]
            else:
                col = OxmlElement('w:color')
                col.set(qn('w:val'), '000000')
                rPr_elem.append(col)

    # 14. Simpan dokumen ke destination (penamaan ringkas dan padat diawali tanggal dinas)
    if not output_path:
        filename = build_compact_report_filename(report_data, villages)
        output_path = os.path.join(OUTPUT_DIR, filename)

    os.makedirs(os.path.dirname(output_path), exist_ok=True)
    doc.save(output_path)

    # 15. Verifikasi dan perbaiki pemisahan tabel personel (Pagination Guard via WordCraft)
    try:
        ensure_personel_table_pagination(output_path, pelaksana)
    except Exception as ex_pg:
        log_error("ensure_personel_table_pagination_guard", ex_pg)

    return output_path

