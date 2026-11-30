import os
import re
import json
from datetime import date, datetime, timedelta
from typing import Dict, Any, Optional, Set, Tuple
from app.backend.config import DATA_DIR

INDO_MONTH_MAP = {
    'januari': 1, 'jan': 1, 'january': 1,
    'februari': 2, 'feb': 2, 'february': 2,
    'maret': 3, 'mar': 3, 'march': 3,
    'april': 4, 'apr': 4,
    'mei': 5, 'may': 5,
    'juni': 6, 'jun': 6, 'june': 6,
    'juli': 7, 'jul': 7, 'july': 7,
    'agustus': 8, 'agu': 8, 'ags': 8, 'agt': 8, 'agust': 8, 'aug': 8, 'august': 8,
    'september': 9, 'sep': 9, 'sept': 9,
    'oktober': 10, 'okt': 10, 'oct': 10, 'october': 10,
    'november': 11, 'nov': 11,
    'desember': 12, 'des': 12, 'dec': 12, 'december': 12,
}

INDO_MONTH_NAMES = [
    '', 'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
    'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'
]

INDO_DAYS = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu']

_FALLBACK_HOLIDAYS = {
    "2026-01-01", "2026-01-16", "2026-02-16", "2026-02-17", "2026-03-18",
    "2026-03-19", "2026-03-20", "2026-03-21", "2026-03-22", "2026-03-23",
    "2026-03-24", "2026-04-03", "2026-04-05", "2026-05-01", "2026-05-14",
    "2026-05-15", "2026-05-27", "2026-05-28", "2026-05-31", "2026-06-01",
    "2026-06-16", "2026-08-17", "2026-08-25", "2026-12-24", "2026-12-25",
}


def _load_indonesian_holidays() -> Set[str]:
    holidays_path = os.path.join(DATA_DIR, "holidays.json")
    if os.path.exists(holidays_path):
        try:
            with open(holidays_path, "r", encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and isinstance(data.get("holidays"), list):
                return set(str(x).strip() for x in data["holidays"] if x)
            if isinstance(data, list):
                return set(str(x).strip() for x in data if x)
        except Exception:
            pass
    return set(_FALLBACK_HOLIDAYS)


INDONESIAN_HOLIDAYS: Set[str] = _load_indonesian_holidays()


def is_indonesian_holiday(dt: Any) -> bool:
    if not dt:
        return False
    iso = dt.strftime("%Y-%m-%d") if hasattr(dt, "strftime") else str(dt)[:10]
    return iso in INDONESIAN_HOLIDAYS


def format_to_indonesian_date(val: str) -> str:
    if not val:
        return ""
    val_clean = str(val).strip()
    m = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})", val_clean)
    if m:
        year = int(m.group(1))
        month = int(m.group(2))
        day = int(m.group(3))
        if 1 <= month <= 12:
            return f"{day} {INDO_MONTH_NAMES[month]} {year}"
    return val_clean


def parse_date_parts(date_val: str) -> Optional[Tuple[int, int, int]]:
    if not date_val:
        return None
    val = str(date_val).strip()
    m_iso = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})", val)
    if m_iso:
        return int(m_iso.group(1)), int(m_iso.group(2)), int(m_iso.group(3))

    m_txt = re.search(r"(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})", val)
    if m_txt:
        d = int(m_txt.group(1))
        m_str = m_txt.group(2).lower()
        y = int(m_txt.group(3))
        if m_str in INDO_MONTH_MAP:
            return y, INDO_MONTH_MAP[m_str], d
    return None


def parse_date_range_str(val: str):
    if not val:
        return None, None
    val_clean = str(val).strip()

    m_cross = re.search(r"(\d{1,2})\s+([A-Za-z]+)(?:\s+(\d{4}))?\s*[-–—s/d]+\s*(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})", val_clean, re.I)
    if m_cross:
        y2 = int(m_cross.group(6))
        m2_str = m_cross.group(5).lower()
        d2 = int(m_cross.group(4))
        y1 = int(m_cross.group(3)) if m_cross.group(3) else y2
        m1_str = m_cross.group(2).lower()
        d1 = int(m_cross.group(1))
        if m1_str in INDO_MONTH_MAP and m2_str in INDO_MONTH_MAP:
            return (y1, INDO_MONTH_MAP[m1_str], d1), (y2, INDO_MONTH_MAP[m2_str], d2)

    m_same = re.search(r"(\d{1,2})\s*[-–—s/d]+\s*(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})", val_clean, re.I)
    if m_same:
        d1 = int(m_same.group(1))
        d2 = int(m_same.group(2))
        m_str = m_same.group(3).lower()
        y = int(m_same.group(4))
        if m_str in INDO_MONTH_MAP:
            return (y, INDO_MONTH_MAP[m_str], d1), (y, INDO_MONTH_MAP[m_str], d2)

    p_single = parse_date_parts(val_clean)
    return p_single, None


def extract_date_range(text: str, only_range: bool = False, default_year: int = 2026) -> Optional[Dict[str, Any]]:
    if not text:
        return None
    clean_text = text.replace('%20', ' ').replace('_', ' ')
    sep_word = r'[\s\-_–—\u2013\u2014]+'
    sep_day = r'(?:[\s\-_–—\u2013\u2014]+|(?:\s*[-–—\u2013\u2014]\s*)|(?:\s*(?:sampai|s\.?\s*d\.?|s\/d|sd)\s*))'

    m_yr_search = re.search(r'\b(202[0-9]|203[0-9])\b', clean_text)
    year_found = int(m_yr_search.group(1)) if m_yr_search else default_year

    m1 = re.search(
        r'(?:\b|[^\d])(\d{1,2})' + sep_word + r'([A-Za-z]+)' + sep_day + r'(\d{1,2})' + sep_word + r'([A-Za-z]+)(?:' + sep_word + r'(\d{4}))?',
        clean_text, re.I
    )
    if m1 and m1.group(2).lower() in INDO_MONTH_MAP and m1.group(4).lower() in INDO_MONTH_MAP:
        d1_day = int(m1.group(1))
        d1_m = INDO_MONTH_MAP[m1.group(2).lower()]
        d2_day = int(m1.group(3))
        d2_m = INDO_MONTH_MAP[m1.group(4).lower()]
        yr = int(m1.group(5)) if m1.group(5) else year_found
        if 1 <= d1_day <= 31 and 1 <= d2_day <= 31:
            try:
                dt1 = date(yr, d1_m, d1_day)
                dt2 = date(yr, d2_m, d2_day)
                if dt1 > dt2:
                    dt1, dt2 = dt2, dt1
                total_days = max(1, (dt2 - dt1).days + 1)
                return {
                    'is_range': True,
                    'start_date': (dt1.year, dt1.month, dt1.day),
                    'end_date': (dt2.year, dt2.month, dt2.day),
                    'start_iso': dt1.isoformat(),
                    'end_iso': dt2.isoformat(),
                    'total_days': total_days,
                    'range_str': f'{dt1.day} {INDO_MONTH_NAMES[dt1.month]} - {dt2.day} {INDO_MONTH_NAMES[dt2.month]} {yr}',
                    'start_day_name': INDO_DAYS[(dt1.weekday() + 1) % 7],
                    'end_day_name': INDO_DAYS[(dt2.weekday() + 1) % 7]
                }
            except ValueError:
                pass

    m2 = re.search(
        r'(?:\b|[^\d])(\d{1,2})' + sep_day + r'(\d{1,2})' + sep_word + r'([A-Za-z]+)(?:' + sep_word + r'(\d{4}))?',
        clean_text, re.I
    )
    if m2 and m2.group(3).lower() in INDO_MONTH_MAP:
        d1_day = int(m2.group(1))
        d2_day = int(m2.group(2))
        m_idx = INDO_MONTH_MAP[m2.group(3).lower()]
        yr = int(m2.group(4)) if m2.group(4) else year_found
        if 1 <= d1_day <= 31 and 1 <= d2_day <= 31:
            try:
                d_start = min(d1_day, d2_day)
                d_end = max(d1_day, d2_day)
                dt1 = date(yr, m_idx, d_start)
                dt2 = date(yr, m_idx, d_end)
                total_days = max(1, (dt2 - dt1).days + 1)
                return {
                    'is_range': True,
                    'start_date': (yr, m_idx, d_start),
                    'end_date': (yr, m_idx, d_end),
                    'start_iso': dt1.isoformat(),
                    'end_iso': dt2.isoformat(),
                    'total_days': total_days,
                    'range_str': f'{d_start} - {d_end} {INDO_MONTH_NAMES[m_idx]} {yr}',
                    'start_day_name': INDO_DAYS[(dt1.weekday() + 1) % 7],
                    'end_day_name': INDO_DAYS[(dt2.weekday() + 1) % 7]
                }
            except ValueError:
                pass

    if only_range:
        return None

    m3 = re.search(
        r'(?:tanggal' + sep_word + r')?(\d{1,2})' + sep_word + r'([A-Za-z]+)(?:' + sep_word + r'(\d{4}))?',
        clean_text, re.I
    )
    if m3 and m3.group(2).lower() in INDO_MONTH_MAP:
        d_day = int(m3.group(1))
        m_idx = INDO_MONTH_MAP[m3.group(2).lower()]
        yr = int(m3.group(3)) if m3.group(3) else year_found
        if 1 <= d_day <= 31:
            try:
                dt = date(yr, m_idx, d_day)
                return {
                    'is_range': False,
                    'start_date': (yr, m_idx, d_day),
                    'end_date': (yr, m_idx, d_day),
                    'start_iso': dt.isoformat(),
                    'end_iso': dt.isoformat(),
                    'total_days': 1,
                    'range_str': f'{d_day} {INDO_MONTH_NAMES[m_idx]} {yr}',
                    'start_day_name': INDO_DAYS[(dt.weekday() + 1) % 7],
                    'end_day_name': INDO_DAYS[(dt.weekday() + 1) % 7]
                }
            except ValueError:
                pass

    return None


def _to_date_obj(date_input: Any) -> Optional[date]:
    if isinstance(date_input, datetime):
        return date_input.date()
    if isinstance(date_input, date):
        return date_input
    parts = parse_date_parts(str(date_input).strip())
    if parts:
        try:
            return date(parts[0], parts[1], parts[2])
        except ValueError:
            return None
    return None


def get_next_working_day(date_input: Any) -> str:
    if not date_input:
        return ""
    d_obj = _to_date_obj(date_input)
    if not d_obj:
        return str(date_input)
    cur = d_obj + timedelta(days=1)
    while cur.weekday() >= 5 or cur.strftime("%Y-%m-%d") in INDONESIAN_HOLIDAYS:
        cur += timedelta(days=1)
    return f"{cur.day} {INDO_MONTH_NAMES[cur.month]} {cur.year}"


def get_next_working_day_iso(date_input: Any) -> str:
    if not date_input:
        return ""
    d_obj = _to_date_obj(date_input)
    if not d_obj:
        return str(date_input)
    cur = d_obj + timedelta(days=1)
    while cur.weekday() >= 5 or cur.strftime("%Y-%m-%d") in INDONESIAN_HOLIDAYS:
        cur += timedelta(days=1)
    return cur.strftime("%Y-%m-%d")


def ensure_working_day(date_input: Any) -> str:
    if not date_input:
        return ""
    d_obj = _to_date_obj(date_input)
    if not d_obj:
        return str(date_input)
    cur = d_obj
    while cur.weekday() >= 5 or cur.strftime("%Y-%m-%d") in INDONESIAN_HOLIDAYS:
        cur += timedelta(days=1)
    return f"{cur.day} {INDO_MONTH_NAMES[cur.month]} {cur.year}"


def extract_monev_date_from_notes(notes: str, default_year: str = "2026") -> Optional[str]:
    if not notes:
        return None
    raw_notes = str(notes).strip()

    patterns = [
        r'(?:melakukan|melaksanakan|mengadakan|kegiatan|kunjungan|agenda|tim)?\s*(?:monev|monitoring|pemantauan|peninjauan)(?:\s+lapangan|\s+dan\s+evaluasi)?\s*(?:pada\s+tanggal|tanggal|tgl\.?|pada)?\s*(\d{1,2}(?:\s*[-–]\s*\d{1,2})?\s+[A-Za-z]+(?:\s+\d{4})?)',
        r'(?:hasil|kondisi|capaian|progres|data|catatan)\s+(?:monev\s+|lapangan\s+)?per\s*(?:tanggal|tgl\.?|hari)?\s*(\d{1,2}(?:\s*[-–]\s*\d{1,2})?\s+[A-Za-z]+(?:\s+\d{4})?)',
        r'(?:^|[.;\n])\s*(?:catatan\s+)?per\s+(?:tanggal|tgl\.?)\s*(\d{1,2}(?:\s*[-–]\s*\d{1,2})?\s+[A-Za-z]+(?:\s+\d{4})?)',
        r'\bmonev\s+(?:tgl\.?|tanggal\s+)?(\d{1,2}(?:\s*[-–]\s*\d{1,2})?\s+[A-Za-z]+(?:\s+\d{4})?)'
    ]

    for pat in patterns:
        m = re.search(pat, raw_notes, re.I)
        if m:
            matched_text = m.group(1).strip()
            m_range = re.search(r'(\d{1,2})\s*[-–]\s*(\d{1,2})\s+([A-Za-z]+)(?:\s+(\d{4}))?', matched_text)
            if m_range:
                d = int(m_range.group(2))
                m_str = m_range.group(3).lower()
                y = m_range.group(4) or default_year
                if m_str in INDO_MONTH_MAP:
                    return f"{d} {INDO_MONTH_NAMES[INDO_MONTH_MAP[m_str]]} {y}"
            m_single = re.search(r'(\d{1,2})\s+([A-Za-z]+)(?:\s+(\d{4}))?', matched_text)
            if m_single:
                d = int(m_single.group(1))
                m_str = m_single.group(2).lower()
                y = m_single.group(3) or default_year
                if m_str in INDO_MONTH_MAP:
                    return f"{d} {INDO_MONTH_NAMES[INDO_MONTH_MAP[m_str]]} {y}"

    return None


def get_village_kondisi_per_date(village: Dict[str, Any], report_data: Dict[str, Any]) -> str:
    thn = str(report_data.get("tahun") or "2026").strip()
    notes = village.get("notes") or village.get("catatan") or village.get("narrative") or ""
    explicit_date = extract_monev_date_from_notes(notes, default_year=thn)
    if explicit_date:
        return explicit_date

    v_end = village.get("trip_end_date") or village.get("tanggal_akhir") or village.get("tanggal") or village.get("survey_date")
    if v_end:
        p_v_end = parse_date_parts(str(v_end))
        if p_v_end:
            y, m, d = p_v_end
            m_name = INDO_MONTH_NAMES[m] if 1 <= m <= 12 else str(m)
            return f"{d} {m_name} {y}"

    r_end = (report_data.get("trip_end_date") or "").strip()
    if r_end:
        p_r_end = parse_date_parts(r_end)
        if p_r_end:
            y, m, d = p_r_end
            m_name = INDO_MONTH_NAMES[m] if 1 <= m <= 12 else str(m)
            return f"{d} {m_name} {y}"

    tgl_spt_raw = (report_data.get("tanggal_spt") or "").strip()
    if tgl_spt_raw:
        p_s_range, p_e_range = parse_date_range_str(tgl_spt_raw)
        target_p = p_e_range or p_s_range
        if target_p:
            y, m, d = target_p
            m_name = INDO_MONTH_NAMES[m] if 1 <= m <= 12 else str(m)
            return f"{d} {m_name} {y}"

    r_start = (report_data.get("trip_start_date") or "").strip()
    if r_start:
        p_r_start = parse_date_parts(r_start)
        if p_r_start:
            y, m, d = p_r_start
            m_name = INDO_MONTH_NAMES[m] if 1 <= m <= 12 else str(m)
            return f"{d} {m_name} {y}"

    tgl_lap = (report_data.get("tanggal_laporan") or "").strip()
    return format_to_indonesian_date(tgl_lap) or f"21 September {thn}"
