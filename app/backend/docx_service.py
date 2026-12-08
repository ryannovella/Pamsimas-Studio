import os
import io
import re
import csv
import zipfile
import xml.etree.ElementTree as ET
import shutil
import hashlib
import time
import random
import difflib
import threading
from datetime import date, timedelta
from typing import Dict, List, Tuple, Any, Optional
from PIL import Image, ImageOps

from app.backend.config import DOCX_MEDIA_DIR, DOCX_UPLOADS_DIR, OUTPUT_DIR, DATA_DIR
from app.backend.stamp_detector import detect_timestamp, crop_existing_stamp_from_corner
from app.backend.date_utils import (
    INDO_MONTH_MAP, INDO_MONTH_NAMES, INDO_DAYS, extract_date_range
)

KABUPATEN_COORDS: Dict[str, Tuple[str, str, str]] = {
    "banjarnegara": ("-7.398700", "109.697400", "Kabupaten Banjarnegara"),
    "banyumas": ("-7.424400", "109.230200", "Kabupaten Banyumas"),
    "batang": ("-6.992600", "109.832400", "Kabupaten Batang"),
    "blora": ("-6.969800", "111.418600", "Kabupaten Blora"),
    "boyolali": ("-7.536000", "110.596000", "Kabupaten Boyolali"),
    "brebes": ("-6.998400", "108.948200", "Kabupaten Brebes"),
    "cilacap": ("-7.516200", "108.924800", "Kabupaten Cilacap"),
    "demak": ("-6.894600", "110.638400", "Kabupaten Demak"),
    "grobogan": ("-7.086400", "110.916200", "Kabupaten Grobogan"),
    "jepara": ("-6.588800", "110.668400", "Kabupaten Jepara"),
    "karanganyar": ("-7.596200", "110.952100", "Kabupaten Karanganyar"),
    "kebumen": ("-7.669800", "109.652100", "Kabupaten Kebumen"),
    "kendal": ("-6.982400", "110.184600", "Kabupaten Kendal"),
    "klaten": ("-7.705800", "110.606200", "Kabupaten Klaten"),
    "kudus": ("-6.804800", "110.840600", "Kabupaten Kudus"),
    "magelang": ("-7.585500", "110.297400", "Kabupaten Magelang"),
    "pati": ("-6.755800", "111.038000", "Kabupaten Pati"),
    "pekalongan": ("-7.026800", "109.618400", "Kabupaten Pekalongan"),
    "pemalang": ("-6.986200", "109.382400", "Kabupaten Pemalang"),
    "purbalingga": ("-7.388500", "109.363800", "Kabupaten Purbalingga"),
    "purworejo": ("-7.714200", "110.008600", "Kabupaten Purworejo"),
    "rembang": ("-6.708600", "111.341600", "Kabupaten Rembang"),
    "semarang": ("-7.148600", "110.428400", "Kabupaten Semarang"),
    "kota semarang": ("-6.993200", "110.420300", "Kota Semarang"),
    "sragen": ("-7.426600", "111.022200", "Kabupaten Sragen"),
    "sukoharjo": ("-7.682400", "110.834200", "Kabupaten Sukoharjo"),
    "tegal": ("-7.018400", "109.142600", "Kabupaten Tegal"),
    "temanggung": ("-7.316400", "110.175800", "Kabupaten Temanggung"),
    "wonogiri": ("-7.813600", "110.925400", "Kabupaten Wonogiri"),
    "wonosobo": ("-7.361400", "109.902600", "Kabupaten Wonosobo"),
}
_KABUPATEN_NAME_KEYS = set(KABUPATEN_COORDS.keys())

KNOWN_LOCATIONS: List[Dict[str, str]] = []
KNOWN_COORDS: Dict[str, Tuple[str, str, str, str]] = {
    "karanganyar": ("-7.596200", "110.952100", "Karanganyar", "Kabupaten Karanganyar"),
    "sragen": ("-7.426600", "111.022200", "Sragen", "Kabupaten Sragen"),
}

_csv_path = os.path.join(DATA_DIR, "data_lokasi.csv")
if os.path.exists(_csv_path):
    try:
        _seen_locs = set()
        with open(_csv_path, "r", encoding="utf-8") as _f:
            _reader = csv.DictReader(_f)
            for _row in _reader:
                _desa = (_row.get("Desa") or "").strip()
                _kec = (_row.get("Kecamatan") or "").strip()
                _kab = (_row.get("Kabupaten") or "").strip()
                _lat = (_row.get("Lat") or "").strip()
                _lon = (_row.get("Lon") or "").strip()
                if _desa:
                    _dkey = _desa.lower()
                    _kckey = _kec.lower()
                    _kab_full = f"Kabupaten {_kab}" if not _kab.lower().startswith(("kabupaten", "kota")) else _kab
                    _uniq_key = f"{_dkey}|{_kckey}|{_kab_full.lower()}"
                    if _uniq_key in _seen_locs:
                        continue
                    _seen_locs.add(_uniq_key)
                    if not _lat or not _lon:
                        _lat, _lon = KNOWN_COORDS.get(_dkey, ("-7.500000", "110.500000", _kec, _kab_full))[:2]
                    KNOWN_COORDS[_dkey] = (_lat, _lon, _kec, _kab_full)
                    KNOWN_LOCATIONS.append({
                        "desa": _desa,
                        "desa_key": _dkey,
                        "kecamatan": _kec,
                        "kec_key": _kckey,
                        "kabupaten": _kab_full,
                        "lat": _lat,
                        "lon": _lon
                    })
    except Exception:
        pass


def levenshtein_dist(s1: str, s2: str) -> int:
    if len(s1) < len(s2):
        return levenshtein_dist(s2, s1)
    if len(s2) == 0:
        return len(s1)
    prev = range(len(s2) + 1)
    for i, c1 in enumerate(s1):
        curr = [i + 1]
        for j, c2 in enumerate(s2):
            ins = prev[j + 1] + 1
            dels = curr[j] + 1
            subs = prev[j] + (c1 != c2)
            curr.append(min(ins, dels, subs))
        prev = curr
    return prev[-1]


INDONESIAN_COMMON_WORDS = {
    'dan', 'atau', 'serta', 'tetapi', 'namun', 'melainkan', 'sedangkan', 'padahal',
    'karena', 'sebab', 'sehingga', 'sampai', 'hingga', 'jika', 'bila', 'apabila',
    'kalau', 'walaupun', 'meskipun', 'biarpun', 'kendati', 'supaya', 'agar', 'untuk',
    'bagi', 'guna', 'oleh', 'dengan', 'tanpa', 'tentang', 'mengenai', 'terhadap',
    'pada', 'dalam', 'atas', 'bawah', 'antara', 'luar', 'dari', 'ke', 'di',
    'ini', 'itu', 'tersebut', 'berikut', 'tadi', 'sana', 'sini', 'situ',
    'yang', 'apa', 'siapa', 'mana', 'kapan', 'bagaimana', 'mengapa', 'kenapa',
    'saya', 'kami', 'kita', 'anda', 'kamu', 'mereka', 'dia', 'beliau', 'ia',
    'sudah', 'telah', 'sedang', 'akan', 'belum', 'masih', 'pernah', 'sempat',
    'tidak', 'bukan', 'jangan', 'tiada', 'bisa', 'dapat', 'mampu', 'sanggup',
    'harus', 'wajib', 'mesti', 'perlu', 'kudu', 'boleh', 'hendak', 'mau', 'ingin',
    'sangat', 'amat', 'sekali', 'paling', 'lebih', 'kurang', 'cukup', 'hampir',
    'selalu', 'sering', 'kadang', 'jarang', 'pula', 'juga', 'pun', 'saja', 'hanya',
    'kembali', 'segera', 'langsung', 'terus', 'menerus', 'sekalian', 'bersama',
    'laporan', 'monev', 'monitoring', 'evaluasi', 'survei', 'peninjauan', 'kunjungan',
    'pemeriksaan', 'pengawasan', 'pengamatan', 'pengujian', 'verifikasi', 'validasi',
    'tanggal', 'waktu', 'hari', 'bulan', 'tahun', 'jam', 'menit', 'detik', 'minggu',
    'senin', 'selasa', 'rabu', 'kamis', 'jumat', 'sabtu',
    'januari', 'februari', 'maret', 'april', 'mei', 'juni',
    'juli', 'agustus', 'september', 'oktober', 'november', 'desember',
    'kegiatan', 'pekerjaan', 'pelaksanaan', 'pengerjaan', 'pengelolaan', 'penanganan',
    'penyusunan', 'perencanaan', 'pengembangan', 'peningkatan', 'pengadaan', 'pengaduan',
    'penggunaan', 'pengumpulan', 'pemanfaatan', 'pendampingan', 'pelaporan',
    'pembangunan', 'perbaikan', 'pemeliharaan', 'rehabilitasi', 'konstruksi',
    'masyarakat', 'warga', 'penduduk', 'keluarga', 'penerima', 'manfaat', 'sasaran',
    'dampingan', 'binaan', 'setempat', 'terkait', 'swakelola', 'swasembada',
    'anggaran', 'biaya', 'dana', 'bantuan', 'program', 'tahap', 'termin', 'progres',
    'target', 'capaian', 'realisasi', 'kinerja', 'hasil', 'output', 'outcome',
    'temuan', 'rekomendasi', 'kesimpulan', 'saran', 'tindak', 'lanjut', 'catatan',
    'kondisi', 'status', 'kriteria', 'standar', 'baku', 'mutu', 'kualitas', 'kuantitas',
    'air', 'minum', 'bersih', 'sumber', 'mata', 'debit', 'liter',
    'sarana', 'prasarana', 'infrastruktur', 'fasilitas', 'instalasi', 'jaringan',
    'perpipaan', 'pipa', 'transmisi', 'distribusi', 'sambungan', 'rumah',
    'reservoar', 'reservoir', 'tandon', 'tangki', 'bak', 'penampung', 'pelepas',
    'pompa', 'genset', 'panel', 'listrik', 'solar', 'tenaga', 'hidram',
    'meter', 'meteran', 'kran', 'valve', 'katup', 'gate', 'stop', 'udara', 'kuras',
    'galian', 'urugan', 'tanah', 'beton', 'semen', 'pasir', 'batu', 'pondasi',
    'bangunan', 'banguanan', 'gedung', 'posko', 'kantor', 'balai',
    'lapangan', 'lokasi', 'titik', 'koordinat', 'elevasi', 'ketinggian',
    'foto', 'gambar', 'citra', 'dokumentasi', 'geotagged', 'stempel', 'kamera',
    'lampiran', 'dokumen', 'berkas', 'arsip', 'data', 'informasi', 'keterangan',
    'ada', 'adalah', 'yaitu', 'yakni', 'merupakan', 'menjadi', 'terdiri', 'meliputi',
    'buat', 'membuat', 'dibuat', 'pembuatan',
    'laku', 'melakukan', 'dilakukan', 'pelaku',
    'laksana', 'melaksanakan', 'dilaksanakan', 'pelaksana',
    'bangun', 'membangun', 'dibangun', 'pembangun',
    'pasang', 'memasang', 'dipasang', 'pemasangan',
    'tambah', 'menambah', 'ditambah', 'penambahan',
    'mengurangi', 'dikurangi', 'pengurangan',
    'ambil', 'mengambil', 'diambil', 'pengambilan',
    'beri', 'memberi', 'diberikan', 'pemberian',
    'terima', 'menerima', 'diterima', 'penerimaan',
    'uji', 'menguji', 'diuji',
    'tinjau', 'meninjau', 'ditinjau',
    'temu', 'menemukan', 'ditemukan', 'pertemuan',
    'menggunakan', 'digunakan', 'pengguna',
    'kerja', 'bekerja', 'mengerjakan', 'dikerjakan', 'pekerja',
    'awasi', 'mengawasi', 'diawasi', 'pengawas',
    'kelola', 'mengelola', 'dikelola', 'pengelola',
    'kumpul', 'mengumpulkan', 'dikumpulkan', 'pengumpul',
    'susun', 'menyusun', 'disusun', 'penyusun',
    'bantu', 'membantu', 'dibantu', 'pembantu',
    'hubung', 'menghubungi', 'dihubungkan', 'hubungan',
    'alih', 'mengalihkan', 'dialihkan', 'pengalihan',
    'alir', 'mengalir', 'dialirkan', 'aliran',
    'hidup', 'mati', 'rusak', 'baik', 'buruk',
    'fungsional', 'berfungsi', 'beroperasi', 'macet', 'bocor', 'kebocoran'
}


def is_indonesian_word(w: str) -> bool:
    w_low = w.lower().strip()
    if not w_low or len(w_low) < 2:
        return True
    if w_low in INDONESIAN_COMMON_WORDS:
        return True
    for clitic in ('nya', 'lah', 'kah', 'pun', 'ku', 'mu'):
        if w_low.endswith(clitic) and len(w_low) > len(clitic) + 3:
            if w_low[:-len(clitic)] in INDONESIAN_COMMON_WORDS:
                return True
    if (w_low.startswith(('peng', 'peny', 'pemb', 'pend', 'pen', 'per')) and
            w_low.endswith(('an', 'kan', 'i')) and len(w_low) >= 7):
        return True
    if w_low.startswith(('meng', 'meny', 'mem', 'men', 'ber', 'ter', 'di')) and len(w_low) >= 6:
        return True
    return False


def fuzzy_match_village(desa_name: str, cutoff: float = 0.85) -> str:
    if not desa_name:
        return desa_name

    d_clean = re.sub(r'^(?:desa|dsa)\s+', '', desa_name.strip(), flags=re.I).lower().strip()
    if not d_clean or is_indonesian_word(d_clean):
        return desa_name.strip().title()

    all_village_keys = list(set([loc["desa_key"] for loc in KNOWN_LOCATIONS] + list(KNOWN_COORDS.keys())))
    if d_clean in all_village_keys:
        for loc in KNOWN_LOCATIONS:
            if loc["desa_key"] == d_clean:
                return loc["desa"]
        if d_clean in KNOWN_COORDS:
            return d_clean.capitalize()

    matches = difflib.get_close_matches(d_clean, all_village_keys, n=1, cutoff=cutoff)
    if matches:
        matched_key = matches[0]
        dist = levenshtein_dist(d_clean, matched_key)
        max_dist = 1 if len(matched_key) <= 8 else 2
        if dist <= max_dist:
            ratio = difflib.SequenceMatcher(None, d_clean, matched_key).ratio()
            if ratio >= cutoff:
                for loc in KNOWN_LOCATIONS:
                    if loc["desa_key"] == matched_key:
                        return loc["desa"]
                if matched_key in KNOWN_COORDS:
                    return matched_key.capitalize()

    return desa_name.strip().title()


def _fallback_kab_from_hint(doc_text_hint: str, kec_hint: str = "") -> Tuple[str, str, str, str]:
    """Resolves county coordinates from doc_text_hint before falling back to Kabupaten Magelang."""
    hint = (doc_text_hint or "").strip()
    if hint:
        if re.search(r"\bKota\s+Semarang\b", hint, re.I):
            lat_k, lon_k, full_k = KABUPATEN_COORDS["kota semarang"]
            return (lat_k, lon_k, kec_hint, full_k)

        kab_counts: Dict[str, int] = {}
        for k_key in KABUPATEN_COORDS:
            if k_key == "kota semarang":
                continue
            cnt = len(re.findall(rf"\b(?:Kabupaten|Kab\.?)\s+{re.escape(k_key)}\b", hint, re.I))
            if cnt > 0:
                kab_counts[k_key] = cnt
        if kab_counts:
            best_k = max(kab_counts.items(), key=lambda x: x[1])[0]
            lat_k, lon_k, full_k = KABUPATEN_COORDS[best_k]
            return (lat_k, lon_k, kec_hint, full_k)

        found_kabs = [
            k_key for k_key in KABUPATEN_COORDS
            if k_key != "kota semarang" and re.search(rf"\b{re.escape(k_key)}\b", hint, re.I)
        ]
        if found_kabs:
            non_semarang = [k for k in found_kabs if k != "semarang"]
            chosen = non_semarang[0] if non_semarang else found_kabs[0]
            lat_k, lon_k, full_k = KABUPATEN_COORDS[chosen]
            return (lat_k, lon_k, kec_hint, full_k)

    return ("-7.500000", "110.500000", kec_hint, "Kabupaten Magelang")


def lookup_location(desa_name: str, kec_hint: str = "", doc_text_hint: str = "") -> Tuple[str, str, str, str]:
    corrected_desa = fuzzy_match_village(desa_name)
    d_key = corrected_desa.lower().strip()
    if not d_key:
        return _fallback_kab_from_hint(doc_text_hint, kec_hint)

    matching = [loc for loc in KNOWN_LOCATIONS if loc["desa_key"] == d_key]

    if len(matching) == 1:
        loc = matching[0]
        return (loc["lat"], loc["lon"], loc["kecamatan"], loc["kabupaten"])

    if len(matching) > 1:
        if kec_hint:
            k_hint_key = kec_hint.lower().strip()
            for loc in matching:
                if loc["kec_key"] == k_hint_key or k_hint_key in loc["kec_key"]:
                    return (loc["lat"], loc["lon"], loc["kecamatan"], loc["kabupaten"])

        if doc_text_hint:
            for loc in matching:
                kab_raw = loc["kabupaten"].replace("Kabupaten", "").strip()
                if re.search(rf'\b{re.escape(loc["kecamatan"])}\b|\b{re.escape(kab_raw)}\b', doc_text_hint, re.I):
                    return (loc["lat"], loc["lon"], loc["kecamatan"], loc["kabupaten"])

        loc = matching[0]
        return (loc["lat"], loc["lon"], loc["kecamatan"], loc["kabupaten"])

    if d_key in KNOWN_COORDS:
        lat, lon, def_kec, def_kab = KNOWN_COORDS[d_key]
        return (lat, lon, kec_hint or def_kec, def_kab)

    return _fallback_kab_from_hint(doc_text_hint, kec_hint)


def clear_media_cache(keep_tokens: Optional[List[str]] = None, max_age_hours: float = 24.0):
    keep = set(keep_tokens or [])
    if not os.path.exists(DOCX_MEDIA_DIR):
        return
    now = time.time()
    for f in os.listdir(DOCX_MEDIA_DIR):
        if f in keep or f == ".gitkeep":
            continue
        p = os.path.join(DOCX_MEDIA_DIR, f)
        try:
            mtime = os.path.getmtime(p)
            if (now - mtime) > max_age_hours * 3600.0:
                if os.path.isdir(p):
                    shutil.rmtree(p, ignore_errors=True)
                else:
                    os.remove(p)
        except Exception:
            pass


def cleanup_uploads(max_age_hours: int = 12, max_keep: int = 5):
    if not os.path.exists(DOCX_UPLOADS_DIR):
        return
    try:
        now = time.time()
        files = []
        for f in os.listdir(DOCX_UPLOADS_DIR):
            if f == ".gitkeep":
                continue
            p = os.path.join(DOCX_UPLOADS_DIR, f)
            if os.path.isfile(p):
                files.append((p, os.path.getmtime(p)))

        files.sort(key=lambda x: x[1], reverse=True)
        for idx, (p, mtime) in enumerate(files):
            age_hours = (now - mtime) / 3600.0
            if idx >= max_keep or age_hours > max_age_hours:
                try:
                    os.remove(p)
                except Exception:
                    pass
    except Exception as e:
        print(f"cleanup_uploads warning: {e}")


def cleanup_temp_media(max_age_hours: int = 24):
    clear_media_cache(keep_tokens=None, max_age_hours=float(max_age_hours))


def cleanup_output_files(max_age_hours: int = 24, max_keep: int = 25):
    """Prunes old generated .docx files in cloud environments or when quota exceeded."""
    if not os.path.exists(OUTPUT_DIR):
        return
    try:
        now = time.time()
        files = []
        for f in os.listdir(OUTPUT_DIR):
            if f == ".gitkeep" or not f.lower().endswith(".docx"):
                continue
            p = os.path.join(OUTPUT_DIR, f)
            if os.path.isfile(p):
                files.append((p, os.path.getmtime(p)))
        files.sort(key=lambda x: x[1], reverse=True)
        for idx, (p, mtime) in enumerate(files):
            age_hours = (now - mtime) / 3600.0
            if idx >= max_keep or age_hours > max_age_hours:
                try:
                    os.remove(p)
                except Exception:
                    pass
    except Exception:
        pass


_CLEANUP_LOCK = threading.Lock()
_LAST_CLEANUP_TS = 0.0


def run_periodic_cleanup(force: bool = False, min_interval_sec: float = 1800.0, prune_outputs: bool = False):
    """Runs disk cleanup safely in a throttled manner (works under both server.py and run_server.py)."""
    global _LAST_CLEANUP_TS
    now = time.time()
    with _CLEANUP_LOCK:
        if not force and (now - _LAST_CLEANUP_TS) < min_interval_sec:
            return
        _LAST_CLEANUP_TS = now
    try:
        cleanup_uploads()
        cleanup_temp_media()
        if prune_outputs:
            cleanup_output_files()
    except Exception:
        pass


def is_survey_photo(data: bytes, filename: str) -> bool:
    if len(data) < 8000:
        return False
    try:
        with Image.open(io.BytesIO(data)) as img:
            w, h = img.size
            if min(w, h) < 180:
                return False
            aspect = max(w / h, h / w)
            if aspect > 2.8:
                return False

            if w * h > 10000:
                img_rgb = img.convert("RGB")
                sample = img_rgb.resize((50, 50))
                unique_colors = len(set(sample.getdata()))
                if unique_colors < 100:
                    return False

            if img.format not in ("JPEG", "PNG", "WEBP"):
                return False
            return True
    except Exception:
        return False


def safe_int(v: Any, default: int = 0) -> int:
    try:
        return int(v)
    except (ValueError, TypeError):
        return default


def parse_document(doc_path: str) -> Tuple[List[Dict[str, Any]], str, str, List[str], Any]:
    doc_stat = os.stat(doc_path)
    doc_token = hashlib.md5(f"{os.path.abspath(doc_path)}_{doc_stat.st_mtime}_{doc_stat.st_size}".encode()).hexdigest()[:12]
    doc_media_dir = os.path.join(DOCX_MEDIA_DIR, doc_token)
    os.makedirs(doc_media_dir, exist_ok=True)
    clear_media_cache(keep_tokens=[doc_token])
    photos = []

    raw_filename = os.path.basename(doc_path)
    clean_filename = re.sub(r'^[a-f0-9]{8,16}_', '', raw_filename)
    filename_text = clean_filename.replace('_', ' ').replace('%20', ' ')

    filename_normalized = re.sub(r'(\d{1,2})[-–—](\d{1,2})', r'\1 sampai \2', filename_text)
    filename_normalized = filename_normalized.replace('-', ' ').replace('_', ' ')
    filename_normalized = filename_normalized.replace(' sampai ', ' - ')

    with zipfile.ZipFile(doc_path, "r") as zin:
        namelist = zin.namelist()
        media_files = [n for n in namelist if n.startswith("word/media/")]

        def sort_key(name):
            m = re.search(r"image(\d+)", name)
            return int(m.group(1)) if m else 999
        media_files.sort(key=sort_key)

        root = None
        if "word/document.xml" in namelist:
            root = ET.fromstring(zin.read("word/document.xml"))

        rel_map = {}
        if "word/_rels/document.xml.rels" in namelist:
            rels_xml = zin.read("word/_rels/document.xml.rels").decode("utf-8", errors="ignore")
            for m in re.finditer(r'Id="(rId\d+)"[^>]*Target="([^"]+)"', rels_xml):
                rel_map[m.group(1)] = m.group(2)

        paragraphs = []
        unhighlighted_paragraphs = []
        if root is not None:
            for p in root.iter('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}p'):
                txt = ''.join([t.text for t in p.iter() if t.text]).strip()
                if txt:
                    paragraphs.append(txt)
                    is_hl = False
                    p_pr = p.find('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}pPr')
                    if p_pr is not None:
                        shd = p_pr.find('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}shd')
                        if shd is not None:
                            fill = shd.attrib.get('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}fill', '')
                            if fill and fill.lower() not in ['auto', 'none', 'ffffff', '000000']:
                                is_hl = True
                    if not is_hl:
                        for r in p.findall('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}r'):
                            r_pr = r.find('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}rPr')
                            if r_pr is not None:
                                hl = r_pr.find('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}highlight')
                                if hl is not None:
                                    val = hl.attrib.get('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}val', '')
                                    if val and val.lower() not in ['none']:
                                        is_hl = True
                                        break
                                shd = r_pr.find('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}shd')
                                if shd is not None:
                                    fill = shd.attrib.get('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}fill', '')
                                    if fill and fill.lower() not in ['auto', 'none', 'ffffff', '000000']:
                                        is_hl = True
                                        break
                    if not is_hl:
                        unhighlighted_paragraphs.append(txt)

        full_text = " \n ".join(paragraphs)
        unhighlighted_full_text = " \n ".join(unhighlighted_paragraphs)
        combined_text = f"{filename_text} \n {filename_normalized} \n {full_text}"

        img_crop_map = {}
        if root is not None:
            for elem in root.iter():
                if elem.tag.endswith('blipFill'):
                    blip = None
                    srcRect = None
                    for child in elem:
                        if child.tag.endswith('blip'):
                            blip = child
                        elif child.tag.endswith('srcRect'):
                            srcRect = child
                    if blip is not None and srcRect is not None and srcRect.attrib:
                        embed = blip.attrib.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed')
                        target = rel_map.get(embed, '')
                        bname = os.path.basename(target)
                        if bname:
                            img_crop_map[bname] = {
                                'l': safe_int(srcRect.attrib.get('l', 0)),
                                't': safe_int(srcRect.attrib.get('t', 0)),
                                'r': safe_int(srcRect.attrib.get('r', 0)),
                                'b': safe_int(srcRect.attrib.get('b', 0)),
                            }

        doc_year = 2026
        m_yr = re.search(r'\b(?:TA\.?|Tahun\s+Anggaran|Tahun)?\s*(202[4-9]|203[0-9])\b', combined_text, re.IGNORECASE)
        if m_yr:
            try:
                doc_year = int(m_yr.group(1))
            except Exception:
                pass

        date_info = None
        for candidate in [clean_filename, filename_text, filename_normalized, unhighlighted_full_text]:
            di = extract_date_range(candidate, only_range=True, default_year=doc_year)
            if di:
                date_info = di
                break

        if not date_info:
            for candidate in [clean_filename, filename_text, filename_normalized, unhighlighted_full_text]:
                di = extract_date_range(candidate, only_range=False, default_year=doc_year)
                if di:
                    date_info = di
                    break

        has_detected_date = (date_info is not None)
        if not date_info:
            date_info = {
                'is_range': False,
                'start_date': (2026, 8, 15),
                'end_date': (2026, 8, 15),
                'start_iso': '2026-08-15',
                'end_iso': '2026-08-15',
                'total_days': 1,
                'range_str': '15 Agustus 2026',
                'start_day_name': 'Sabtu',
                'end_day_name': 'Sabtu'
            }

        doc_date = date_info['range_str']

        detected_villages = []
        parts = re.split(r'\s+dan\s+', filename_text, flags=re.IGNORECASE)
        for part in parts:
            for m_v in re.finditer(r'\bdesa\s+([A-Za-z0-9]+)\b', part, re.IGNORECASE):
                v_name = fuzzy_match_village(m_v.group(1).strip())
                if v_name.lower() not in ('tersebut', 'ini', 'dan', 'pada', 'tingkat', 'wonogiri', 'karanganyar') and v_name not in detected_villages:
                    detected_villages.append(v_name)
            for k in KNOWN_COORDS.keys():
                if k not in _KABUPATEN_NAME_KEYS and re.search(rf'\b{re.escape(k)}\b', part, re.IGNORECASE):
                    v_matched = fuzzy_match_village(k)
                    if v_matched not in detected_villages:
                        detected_villages.append(v_matched)

        for m_h in re.finditer(r'\bDesa\s+([A-Z][a-z0-9]+(?:\s+(?!(?:Kab\.?|Kabupaten|Kec\.?|Kecamatan)\b)[A-Z][a-z0-9]+)?)\s*(?:,|\s+)\s*(?:(Kab\.?|Kabupaten)|(Kec\.?|Kecamatan))\b', full_text):
            v_name = fuzzy_match_village(m_h.group(1).strip())
            has_kec = bool(m_h.group(3))
            blocked_words = {'tersebut', 'ini', 'dan', 'pada', 'tingkat', 'penerima', 'sesuai', 'adalah', 'di', 'yang'}
            if not has_kec:
                blocked_words |= {'wonogiri', 'karanganyar', 'temanggung', 'magelang', 'sragen'}
            if v_name.lower() not in blocked_words and v_name not in detected_villages:
                detected_villages.append(v_name)

        if not detected_villages:
            for m_v in re.finditer(r'\bDesa\s+((?!(?:tingkat|penerima|sesuai|adalah|di|yang|ini|tersebut)\b)[A-Z][A-Za-z0-9\s]{1,25}?)(?:\s+Kecamatan|\s+Kec\.|\r|\n|,|\.|$)', full_text):
                v_raw = m_v.group(1).strip()
                if ' dan ' in v_raw.lower():
                    for sub_v in re.split(r'\s+dan\s+', v_raw, flags=re.IGNORECASE):
                        sub_v_clean = fuzzy_match_village(sub_v.strip())
                        if sub_v_clean.lower() not in ('wonogiri', 'karanganyar') and sub_v_clean not in detected_villages:
                            detected_villages.append(sub_v_clean)
                else:
                    v_name = fuzzy_match_village(v_raw)
                    if v_name.lower() not in ('wonogiri', 'karanganyar') and v_name not in detected_villages:
                        detected_villages.append(v_name)

        if not detected_villages:
            for k in KNOWN_COORDS.keys():
                if k not in _KABUPATEN_NAME_KEYS and not is_indonesian_word(k) and re.search(rf'\b{re.escape(k)}\b', full_text, re.IGNORECASE):
                    v_cap = fuzzy_match_village(k)
                    if v_cap not in detected_villages and not is_indonesian_word(v_cap):
                        detected_villages.append(v_cap)

        if not detected_villages:
            for k in KNOWN_COORDS.keys():
                if k not in _KABUPATEN_NAME_KEYS and not is_indonesian_word(k) and re.search(rf'\b{re.escape(k)}\b', combined_text, re.IGNORECASE):
                    v_matched = fuzzy_match_village(k)
                    if not is_indonesian_word(v_matched):
                        detected_villages.append(v_matched)

        global_desa = detected_villages[0] if detected_villages else ""

        m_g_kec = re.search(r'\bKec(?:amatan|\.)\s+((?!(?:di|yang|ini)\b)[A-Za-z0-9\s]{1,25}?)(?:\s+Kabupaten|\s+Kab\.|\r|\n|,|\.|$)', combined_text, re.IGNORECASE)
        global_kec = m_g_kec.group(1).strip().title() if m_g_kec else ""
        if not global_kec and global_desa.lower() in KNOWN_COORDS:
            global_kec = KNOWN_COORDS[global_desa.lower()][2]

        detected_kab = ""
        known_kabs_list = [
            "Banjarnegara", "Banyumas", "Batang", "Blora", "Boyolali", "Brebes",
            "Cilacap", "Demak", "Grobogan", "Jepara", "Karanganyar", "Kebumen",
            "Kendal", "Klaten", "Kudus", "Magelang", "Pati", "Pekalongan",
            "Pemalang", "Purbalingga", "Purworejo", "Rembang", "Semarang",
            "Sragen", "Sukoharjo", "Tegal", "Temanggung", "Wonogiri", "Wonosobo"
        ]

        for k_name in known_kabs_list:
            if re.search(rf'\b{k_name}\b', filename_text, re.IGNORECASE):
                detected_kab = f"Kabupaten {k_name}"
                break

        if not detected_kab:
            kab_counts = {}
            for k_name in known_kabs_list:
                matches = len(re.findall(rf'\b(?:Kabupaten|Kab\.?)\s+{k_name}\b', full_text, re.IGNORECASE))
                if matches > 0:
                    kab_counts[k_name] = matches
            if kab_counts:
                best_kab = max(kab_counts.items(), key=lambda x: x[1])[0]
                detected_kab = f"Kabupaten {best_kab}"

        if not detected_kab:
            found_kabs = [k_name for k_name in known_kabs_list if re.search(rf'\b{k_name}\b', combined_text, re.IGNORECASE)]
            if found_kabs:
                non_semarang = [k for k in found_kabs if k.lower() != 'semarang']
                chosen = non_semarang[0] if non_semarang else found_kabs[0]
                detected_kab = f"Kabupaten {chosen}"
            else:
                detected_kab = "Kabupaten Magelang"

        detected_prov = "Jawa Tengah"
        m_prov = re.search(r'(Jawa\s+Tengah|Jawa\s+Barat|Jawa\s+Timur|D\.?I\.?\s+Yogyakarta)', combined_text, re.IGNORECASE)
        if m_prov:
            detected_prov = m_prov.group(1).strip().title()

        img_section_map = {}
        referenced_blips_order = []
        village_kec_map = {}
        table_detected_villages = []
        current_desa = ""
        current_kec = ""
        current_kab = ""

        def _track_blip_order(bn: str):
            if bn and bn not in referenced_blips_order:
                referenced_blips_order.append(bn)

        _invalid_desa_words = {
            'wonogiri', 'karanganyar', 'tersebut', 'ini', 'dan', 'pada',
            'tingkat', 'penerima', 'sesuai', 'adalah', 'di', 'yang', 'atau',
            'pamsimas', 'sasaran', 'usulan', 'calon', 'pengganti'
        }

        def _extract_loc_from_text(txt_val: str):
            t_clean = re.sub(r'\s+', ' ', (txt_val or '')).strip()
            if not t_clean:
                return "", "", ""
            d_out, k_out, kb_out = "", "", ""
            m_full = re.search(
                r'\bDesa\s+([A-Za-z0-9\s\-]+?)(?:,\s*|\s+)(?:Kec(?:amatan|\.)?)\s+([A-Za-z0-9\s\-]+?)(?:(?:,\s*|\s+)(?:Kab(?:upaten|\.)?|Kota)\s+([A-Za-z0-9\s\-]+?))?(?:,|\.|Provinsi|\r|\n|$)',
                t_clean,
                re.IGNORECASE,
            )
            if m_full:
                d_raw = re.sub(r'\s+(?:ta|tahun)\s*\d{4}$', '', m_full.group(1).strip(), flags=re.I).strip()
                d_out = fuzzy_match_village(d_raw)
                k_out = m_full.group(2).strip().title()
                if m_full.group(3):
                    kb_out = m_full.group(3).strip().title()
            else:
                m_heading = re.search(
                    r'\bDesa\s+([A-Za-z0-9\s]+?)(?:,\s*|\s+)(Kec(?:amatan|\.)?|Kab(?:upaten|\.)?)\s+([A-Za-z0-9\s]+?)(?:\r|\n|,|\.|$)',
                    t_clean,
                    re.IGNORECASE,
                )
                if m_heading:
                    d_out = fuzzy_match_village(m_heading.group(1).strip())
                    w_type = m_heading.group(2).lower()
                    w_name = m_heading.group(3).strip().title()
                    if 'kec' in w_type:
                        k_out = w_name
                    else:
                        kb_out = w_name
                elif re.search(r'\bDesa\s+[A-Za-z0-9]+', t_clean, re.IGNORECASE):
                    m_v = re.search(r'\bDesa\s+([A-Za-z0-9]+)', t_clean, re.IGNORECASE)
                    if m_v:
                        v_cand = fuzzy_match_village(m_v.group(1).strip())
                        if v_cand and v_cand.lower() not in _invalid_desa_words:
                            d_out = v_cand
            if d_out and d_out.lower() in _invalid_desa_words:
                if not (k_out and d_out.lower() in ('wonogiri', 'karanganyar', 'temanggung', 'magelang', 'sragen')):
                    d_out = ""
            return d_out, k_out, kb_out

        def _register_table_village(d_val: str, k_val: str):
            if d_val:
                if d_val not in table_detected_villages:
                    table_detected_villages.append(d_val)
                if k_val:
                    village_kec_map[d_val] = k_val

        if root is not None:
            body_elem = None
            for child in root:
                if child.tag.split('}')[-1] == 'body':
                    body_elem = child
                    break

            body_children = list(body_elem) if body_elem is not None else list(root)
            for b_idx, child in enumerate(body_children):
                c_tag = child.tag.split('}')[-1]
                if c_tag == 'p':
                    p_text = ''.join([node.text for node in child.iter() if node.text]).strip()
                    if p_text:
                        d_p, k_p, kb_p = _extract_loc_from_text(p_text)
                        if d_p:
                            current_desa = d_p
                            if k_p:
                                current_kec = k_p
                                village_kec_map[current_desa] = current_kec
                            if kb_p:
                                current_kab = kb_p
                    for blip in child.iter():
                        if blip.tag.split('}')[-1] == 'blip':
                            embed = blip.attrib.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed')
                            bname = os.path.basename(rel_map.get(embed, ''))
                            if bname:
                                _track_blip_order(bname)
                                img_section_map[bname] = {
                                    "desa": current_desa,
                                    "kec": current_kec,
                                    "kab": current_kab,
                                    "from_table_caption": False,
                                }
                elif c_tag == 'tbl':
                    pending_blips = []
                    for tr in child:
                        if tr.tag.split('}')[-1] != 'tr':
                            continue
                        row_blips = []
                        for blip in tr.iter():
                            if blip.tag.split('}')[-1] == 'blip':
                                embed = blip.attrib.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed')
                                bname = os.path.basename(rel_map.get(embed, ''))
                                if bname:
                                    _track_blip_order(bname)
                                    row_blips.append(bname)
                        if row_blips:
                            pending_blips.extend(row_blips)
                            for bn in row_blips:
                                img_section_map[bn] = {
                                    "desa": current_desa,
                                    "kec": current_kec,
                                    "kab": current_kab,
                                    "from_table_caption": False,
                                }
                        else:
                            row_text = ' '.join(
                                ''.join([t.text for t in tc.iter() if t.text]).strip()
                                for tc in tr
                                if tc.tag.split('}')[-1] == 'tc'
                            ).strip()
                            d_row, k_row, kb_row = _extract_loc_from_text(row_text)
                            if d_row:
                                _register_table_village(d_row, k_row)
                                if pending_blips:
                                    for bn in pending_blips:
                                        img_section_map[bn] = {
                                            "desa": d_row,
                                            "kec": k_row,
                                            "kab": kb_row or current_kab,
                                            "from_table_caption": True,
                                        }
                                    pending_blips = []
                                current_desa = d_row
                                if k_row:
                                    current_kec = k_row
                                if kb_row:
                                    current_kab = kb_row

                    if pending_blips:
                        for look_idx in range(b_idx + 1, min(len(body_children), b_idx + 3)):
                            nxt = body_children[look_idx]
                            if nxt.tag.split('}')[-1] != 'p':
                                break
                            nxt_txt = ''.join([n.text for n in nxt.iter() if n.text]).strip()
                            if not nxt_txt:
                                continue
                            d_nxt, k_nxt, kb_nxt = _extract_loc_from_text(nxt_txt)
                            if d_nxt:
                                _register_table_village(d_nxt, k_nxt)
                                for bn in pending_blips:
                                    img_section_map[bn] = {
                                        "desa": d_nxt,
                                        "kec": k_nxt,
                                        "kab": kb_nxt or current_kab,
                                        "from_table_caption": True,
                                    }
                                current_desa = d_nxt
                                if k_nxt:
                                    current_kec = k_nxt
                                if kb_nxt:
                                    current_kab = kb_nxt
                            break

        if table_detected_villages:
            merged_det_villages = list(table_detected_villages)
            for dv in detected_villages:
                if dv not in merged_det_villages:
                    merged_det_villages.append(dv)
            detected_villages = merged_det_villages

        if referenced_blips_order:
            media_by_name = {os.path.basename(mf): mf for mf in media_files}
            ordered_media_files = [media_by_name[bn] for bn in referenced_blips_order if bn in media_by_name]
        else:
            ordered_media_files = media_files

        survey_candidates = []
        for mf in ordered_media_files:
            bname = os.path.basename(mf)
            raw_data = zin.read(mf)

            if bname in img_crop_map:
                crop_info = img_crop_map[bname]
                try:
                    with Image.open(io.BytesIO(raw_data)) as img:
                        w, h = img.size
                        l_pct = max(0, safe_int(crop_info.get('l', 0))) / 100000.0
                        t_pct = max(0, safe_int(crop_info.get('t', 0))) / 100000.0
                        r_pct = max(0, safe_int(crop_info.get('r', 0))) / 100000.0
                        b_pct = max(0, safe_int(crop_info.get('b', 0))) / 100000.0

                        left = int(w * l_pct)
                        top = int(h * t_pct)
                        right = w - int(w * r_pct)
                        bottom = h - int(h * b_pct)

                        if right > left + 30 and bottom > top + 30:
                            cropped = img.crop((left, top, right, bottom))
                            buf = io.BytesIO()
                            fmt = img.format if img.format in ("JPEG", "PNG", "WEBP") else "JPEG"
                            if fmt == "JPEG" and cropped.mode in ("RGBA", "P"):
                                cropped = cropped.convert("RGB")
                            cropped.save(buf, format=fmt, quality=95)
                            raw_data = buf.getvalue()
                except Exception:
                    pass

            if not is_survey_photo(raw_data, bname):
                continue

            survey_candidates.append((mf, bname, raw_data))

        total_candidates = len(survey_candidates)
        img_counter = 1
        pre_assigned_times = []

        yr1, m1, d1_num = date_info['start_date']
        yr2, m2, d2_num = date_info['end_date']
        dt_start = date(yr1, m1, d1_num)
        dt_end = date(yr2, m2, d2_num)
        total_days = max(1, (dt_end - dt_start).days + 1)

        candidate_desas = []
        village_order = []
        for mf_idx, (_, bname, _) in enumerate(survey_candidates):
            meta_c = img_section_map.get(bname, {})
            d_cand = meta_c.get("desa") or ""
            if not d_cand and detected_villages and total_candidates > 0:
                v_idx = min(len(detected_villages) - 1, (mf_idx * len(detected_villages)) // total_candidates)
                d_cand = detected_villages[v_idx]
            d_cand = re.sub(r'\s+(?:ta|tahun)\s*\d{4}', '', d_cand, flags=re.I).strip()
            candidate_desas.append(d_cand)
            if d_cand and d_cand not in village_order:
                village_order.append(d_cand)

        day_accum_minutes = {}
        for idx in range(total_candidates):
            if len(village_order) > 1 and candidate_desas[idx] in village_order:
                v_pos = village_order.index(candidate_desas[idx])
                day_step = min(total_days - 1, (v_pos * total_days) // len(village_order))
            else:
                day_step = min(total_days - 1, (idx * total_days) // total_candidates) if total_candidates > 0 else 0
            curr_day = dt_start + timedelta(days=day_step)
            day_key = curr_day.isoformat()

            if day_key not in day_accum_minutes:
                m_init = 552 + ((idx * 7 + 3) % 17)
                if (m_init % 60) % 5 == 0:
                    m_init += 2
                day_accum_minutes[day_key] = m_init
            else:
                step_m = 47 + ((idx * 13 + 7) % 29)
                if step_m % 5 == 0:
                    step_m += 2
                day_accum_minutes[day_key] += step_m

            mins = day_accum_minutes[day_key]
            if mins > 960:
                mins = 952 - ((idx * 3) % 11)
                if (mins % 60) % 5 == 0:
                    mins -= 2

            h = mins // 60
            m = mins % 60
            s = (idx * 19 + 23) % 60
            if s % 5 == 0:
                s = (s + 2) % 60
            if m % 5 == 0:
                m = (m + 1) % 60

            day_name = INDO_DAYS[(curr_day.weekday() + 1) % 7]
            month_name = INDO_MONTH_NAMES[curr_day.month]
            pre_assigned_times.append(f"{day_name}, {curr_day.day} {month_name} {curr_day.year} {h:02d}:{m:02d}:{s:02d} WIB")

        for mf_idx, (mf, bname, raw_data) in enumerate(survey_candidates):
            out_path = os.path.join(doc_media_dir, bname)
            with open(out_path, "wb") as f_out:
                f_out.write(raw_data)

            m_num = re.search(r"image(\d+)", bname)
            img_num = int(m_num.group(1)) if m_num else img_counter
            img_counter += 1

            meta = img_section_map.get(bname, {})
            time_str = (pre_assigned_times[mf_idx] if mf_idx < len(pre_assigned_times) else doc_date) if has_detected_date else ""

            desa = meta.get("desa") or ""
            if not desa and detected_villages and total_candidates > 0:
                v_idx = min(len(detected_villages) - 1, (mf_idx * len(detected_villages)) // total_candidates)
                desa = detected_villages[v_idx]
            if not desa:
                desa = global_desa or ""

            desa_clean = re.sub(r'\s+(?:ta|tahun)\s*\d{4}', '', desa, flags=re.I).strip()

            mapped_kec = (meta.get("kec") if meta.get("from_table_caption") else "") or village_kec_map.get(desa_clean) or meta.get("kec") or ""
            doc_kab_hint = meta.get("kab") or combined_text
            lat, lon, def_kec, def_kab = lookup_location(
                desa_name=desa_clean,
                kec_hint=mapped_kec or global_kec or "",
                doc_text_hint=doc_kab_hint
            )
            final_kec = mapped_kec or def_kec or global_kec or ""
            final_kab = def_kab

            try:
                base_lat = float(lat) if lat else -7.500000
                base_lon = float(lon) if lon else 110.500000
                jitter_lat = base_lat + ((mf_idx * 7) % 11 - 5) * 0.00009 + (random.random() - 0.5) * 0.00008
                jitter_lon = base_lon + ((mf_idx * 13) % 11 - 5) * 0.00009 + (random.random() - 0.5) * 0.00008
                final_lat = f"{jitter_lat:.6f}"
                final_lon = f"{jitter_lon:.6f}"
            except Exception:
                final_lat = lat
                final_lon = lon

            dusun_val = meta.get("dusun") or ""
            dusun_val = dusun_val if (dusun_val and dusun_val.lower() not in ["dusun", "lokasi pekerjaan", "mudal", "gopaan"]) else ""

            det_res = detect_timestamp(out_path)
            has_existing_stamp = det_res.get("has_timestamp", False)
            suggested_crop = det_res.get("suggested_crop_bottom", 0.18)

            img_w = 0
            img_h = 0
            try:
                with Image.open(out_path) as dim_img:
                    dim_img = ImageOps.exif_transpose(dim_img)
                    img_w, img_h = dim_img.size
            except Exception:
                pass

            cropped_url = ""
            cropped_w = img_w
            cropped_h = img_h
            if has_existing_stamp:
                try:
                    with open(out_path, "rb") as raw_f:
                        raw_bytes = raw_f.read()
                    cropped_bytes, was_cropped, _, (cw_out, ch_out) = crop_existing_stamp_from_corner(raw_bytes, det=det_res)
                    if was_cropped:
                        crop_bname = f"cropped_{os.path.splitext(bname)[0]}.jpg"
                        crop_out_path = os.path.join(os.path.dirname(out_path), crop_bname)
                        with open(crop_out_path, "wb") as cf:
                            cf.write(cropped_bytes)
                        cropped_url = f"/temp_media/{doc_token}/{crop_bname}?t={int(doc_stat.st_mtime)}"
                        cropped_w, cropped_h = cw_out, ch_out
                except Exception:
                    pass

            photos.append({
                "id": img_num,
                "filename": bname,
                "url": f"/temp_media/{doc_token}/{bname}?t={int(doc_stat.st_mtime)}",
                "cropped_url": cropped_url,
                "cropped_width": cropped_w,
                "cropped_height": cropped_h,
                "width": img_w,
                "height": img_h,
                "desa": desa_clean,
                "kecamatan": final_kec,
                "dusun": dusun_val,
                "time_str": time_str,
                "lat": final_lat,
                "lon": final_lon,
                "kabupaten": final_kab,
                "provinsi": detected_prov,
                "keep_original": has_existing_stamp,
                "skip_stamp": has_existing_stamp,
                "has_timestamp": has_existing_stamp,
                "is_timemark": bool(det_res.get("is_timemark", False)),
                "stamp_corner": det_res.get("stamp_corner"),
                "suggested_crop_keep_ratio": det_res.get("suggested_crop_keep_ratio", 1.0),
                "timestamp_confidence": det_res.get("confidence", 0.0),
                "suggested_crop_bottom": suggested_crop,
                "is_cropped": bool(cropped_url)
            })

    seen_v = set()
    villages = []
    for p in photos:
        v = p.get("desa")
        if v and v != "Desa" and v not in seen_v:
            seen_v.add(v)
            villages.append(v)
    if not villages and detected_villages:
        villages = detected_villages

    return photos, detected_kab, detected_prov, villages, date_info
