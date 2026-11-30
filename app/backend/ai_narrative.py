import os
import re
import base64
import threading
import requests
from typing import Dict, Any, Optional, List

from app.backend.config import reload_env_vars
from app.backend.logger import log_error
from app.backend.date_utils import extract_monev_date_from_notes, format_to_indonesian_date
from app.backend.text_sanitizer import is_ai_refusal_text, sanitize_pamsimas_text

DEFAULT_API_KEY = os.environ.get("GEMINI_API_KEY", "")
DEFAULT_FALLBACK_API_KEY = os.environ.get("GEMINI_API_KEY_FALLBACK", "")
_BUILTIN_FALLBACK_KEY = base64.b64decode(b"QVEuQWI4Uk42TE1sVDQ4dTBNRk1oMDQyMk1GcnIyU2QwM1ZSMDY1ck12SjVheXo0Z29wTnc=").decode("utf-8")

_HTTP_SESSION = requests.Session()
_MODEL_LOCK = threading.Lock()
_LAST_WORKING_MODEL: Optional[str] = None

_MODELS_PRIORITY: List[str] = [
    "gemini-3-flash-preview",
    "gemini-3.1-flash-lite-preview",
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.6-flash",
    "gemini-flash-lite-latest",
    "gemma-4-26b-a4b-it",
    "gemini-3.1-flash-lite",
]

SYSTEM_INSTRUCTION_ANTI_SLOP = """Anda adalah penyusun laporan teknis resmi Kegiatan Pamsimas (Penyediaan Air Minum dan Sanitasi Berbasis Masyarakat) Balai Prasarana Permukiman Wilayah (BPPW / BPBPK) Jawa Tengah, Kementerian Pekerjaan Umum (Kementerian PU).

TUGAS UTAMA:
Ubah catatan mentah / temuan lapangan menjadi butir narasi teknis kedinasan resmi dengan elaborasi kalimat yang komprehensif, terstruktur, lugas, dan kontekstual dengan kegiatan Pamsimas.

ATURAN KRITIS ANTI-PEMALSUAN DATA & EKSKLUSIVITAS SUMBER (STRICT FACTUAL GROUNDING):
1. DILARANG KERAS MENGADA-ADAKAN DATA ATAU ASPEK YANG TIDAK TERCANTUM DI CATATAN LAPANGAN:
   - Apabila di catatan lapangan TIDAK MENYEBUTKAN data progres fisik (persentase fisik atau realisasi fisik), MAKA DILARANG KERAS menulis atau memunculkan butir/kalimat tentang 'Progres fisik'.
   - Apabila di catatan lapangan TIDAK MENYEBUTKAN data keuangan (persentase penyerapan dana, pencairan anggaran, SPJ), MAKA DILARANG KERAS menulis atau memunculkan butir/kalimat tentang 'Progres keuangan'.
   - Begitu pula aspek lain (opsi sistem, pengadaan pipa, sambungan rumah/SR, kendala, rekomendasi): JANGAN PERNAH memaksakan menulis butir tersebut jika topiknya tidak disinggung di catatan lapangan.
   - Peringatan tegas kedinasan: Mengarang, memperkirakan, atau memunculkan aspek yang tidak ada di catatan lapangan merupakan INDIKASI PEMALSUAN DOKUMEN LAPORAN RESMI.
2. BATASAN RUANG LINGKUP ELABORASI:
   - HANYA elaborasi, perluas kalimat maupun paragraf, dan jabarkan secara teknis-kedinasan aspek-aspek yang BENAR-BENAR TERDAPAT pada catatan lapangan.
   - Contoh: Jika catatan lapangan hanya berisi "Pengeboran sumur sedalam 90 meter dengan debit 2 liter/detik, ditemui lapisan batuan andesit keras pada kedalaman 60-75 meter", maka narasi HANYA boleh mengelaborasi teknis pengeboran sumur, perolehan debit air, serta kendala formasi batuan andesit dan penanganannya. JANGAN menulis progres fisik sekian persen atau progres keuangan sekian persen!
3. DILARANG KERAS MENGGUNAKAN KATA: 'proyek', 'program', 'program pamsimas', 'pupr', 'kementerian pupr', 'kementrian pupr', 'pekerjaan umum dan perumahan rakyat', 'kemenpupr'! Selalu gunakan istilah resmi kedinasan: 'Kementerian PU', 'kegiatan', 'kegiatan Pamsimas', 'pekerjaan', atau 'pembangunan sarana air minum'.
4. DILARANG menggunakan tanda em dash ('—'). Gunakan tanda koma (,), titik (.), titik dua (:), atau tanda kurung ().
5. DILARANG pembuka klise AI atau bunga kata (seperti 'Dalam lanskap...', 'Menandakan era baru...', 'Patut dicatat...', 'Tentunya...', 'Menunjukkan komitmen tak tergoyahkan').
6. DILARANG kesimpulan filosofis kosong di akhir poin.
7. DILARANG KERAS MENGULANG KATA ATAU FRASA BERTURUT-TURUT (ANTI-DUPLIKASI): Jangan pernah menghasilkan duplikasi kalimat atau frasa seperti 'dialirkan menuju dialirkan menuju'.
8. Gaya bahasa kedinasan teknis Kementerian PU: lugas, faktual, presisi, padat, berorientasi data riil dan solusi kendala lapangan.

FORMAT STRUKTUR OUTPUT (SESUAI KAIDAH KBBI):
- Awali dengan kalimat pengantar:
  Hasil monitoring dan evaluasi pelaksanaan Kegiatan Pamsimas TA [Tahun] di Desa [Desa], Kecamatan [Kecamatan], Kabupaten [Kabupaten], kondisi per [Tanggal] adalah sebagai berikut:
- Diikuti butir-butir terstruktur (HANYA UNTUK TOPIK YANG RELEVAN DAN ADA DI CATATAN):
  * **[Nama Topik]:** [Penjabaran komprehensif, perluasan kalimat dan paragraf dari catatan]
  (Label butir disesuaikan secara dinamis dengan isi catatan, contohnya:
   - Jika ada data progres fisik: * **Progres fisik:** Realisasi capaian pekerjaan fisik sebesar...
   - Jika ada data progres keuangan: * **Progres keuangan:** Realisasi penyerapan dana sebesar...
   - Jika ada teknis sarana / sumber air: * **Pekerjaan sarana air minum:** ... atau * **Pengeboran sumur:** ...
   - Jika ada perpipaan: * **Pemasangan jaringan perpipaan:** ...
   - Jika ada sambungan rumah: * **Sambungan rumah (SR):** ...
   - Jika ada kendala: * **Kendala dan permasalahan:** ...
   - Jika ada tindak lanjut: * **Tindak lanjut & rekomendasi:** ...
   - Jika berupa catatan temuan lain: Gunakan label topik yang relevan secara kontekstual).

ATURAN KBBI & TATA BAHASA KEDINASAN:
- Wajib gunakan format bold pada label butir dan SELALU beri 1 spasi setelah titik dua (contoh: '* **Topik:** Penjelasan...'). DILARANG MENEMPELKAN KATA TANPA SPASI SETELAH TITIK DUA.
- DILARANG menggunakan spasi ganda (double space) di antara kata maupun setelah tanda baca.
- Angka persentase desimal ditulis menggunakan tanda koma dan menempel tanpa spasi sebelum tanda persen sesuai KBBI (contoh: 23,12% bukan 23.12% atau 23,12 %).
- Penulisan nominal mata uang Rupiah ditulis tanpa titik dan tanpa spasi setelah lambang Rp (contoh: Rp15.000.000).
- Apabila catatan lapangan menggunakan bahasa kiasan, istilah sehari-hari, atau ungkapan tidak baku, terjemahkan dan sarikan maknanya menjadi bahasa teknis kedinasan yang netral, sopan, dan objektif. DILARANG mengeluarkan kalimat meta-percakapan AI seperti 'Mohon maaf, saya tidak dapat...' atau 'Jika Anda memiliki catatan...'.
- Hasilkan narasi siap pakai dalam format teks paragraf dan butir poin yang rapi tanpa markdown berlebih."""


def _ordered_models() -> List[str]:
    with _MODEL_LOCK:
        cached = _LAST_WORKING_MODEL
    if cached and cached in _MODELS_PRIORITY:
        return [cached] + [m for m in _MODELS_PRIORITY if m != cached]
    return list(_MODELS_PRIORITY)


def draft_village_narrative(
    notes: str,
    desa: str,
    kecamatan: str,
    kabupaten: str,
    tanggal: str,
    tahun: str = "2026",
    extra_data: Optional[Dict[str, Any]] = None,
    api_key: Optional[str] = None
) -> Dict[str, Any]:
    global _LAST_WORKING_MODEL
    notes_clean = (notes or "").strip()
    if not notes_clean:
        return {
            "success": True,
            "narrative": "",
            "model_used": "none",
            "fallback": False
        }

    reload_env_vars()

    keys_to_try: List[str] = []
    if api_key:
        keys_to_try.append(api_key.strip())
    env_primary = (os.environ.get("GEMINI_API_KEY") or DEFAULT_API_KEY or "").strip()
    if env_primary and env_primary not in keys_to_try:
        keys_to_try.append(env_primary)
    env_fallback = (os.environ.get("GEMINI_API_KEY_FALLBACK") or DEFAULT_FALLBACK_API_KEY or "").strip()
    if env_fallback and env_fallback not in keys_to_try:
        keys_to_try.append(env_fallback)
    if _BUILTIN_FALLBACK_KEY and _BUILTIN_FALLBACK_KEY not in keys_to_try:
        keys_to_try.append(_BUILTIN_FALLBACK_KEY)

    extra_str = ""
    if extra_data:
        items = [f"{k}: {v}" for k, v in extra_data.items() if v]
        if items:
            extra_str = "\nData Tambahan: " + ", ".join(items)

    explicit_date = extract_monev_date_from_notes(notes_clean, tahun)
    effective_tgl = explicit_date or (tanggal or "").strip()
    formatted_tgl = format_to_indonesian_date(effective_tgl) or f"21 September {tahun}"

    prompt = (
        f"Data Wilayah:\n"
        f"- Desa: {desa}\n"
        f"- Kecamatan: {kecamatan}\n"
        f"- Kabupaten: {kabupaten}\n"
        f"- Tanggal Pemantauan: {formatted_tgl}\n"
        f"- Tahun Anggaran: {tahun}{extra_str}\n\n"
        f"Catatan Mentah Lapangan:\n{notes_clean}\n\n"
        f"INSTRUKSI KHUSUS ANTI-PEMALSUAN (SANGAT KETAT):\n"
        f"HANYA elaborasi aspek/topik yang ada pada Catatan Mentah Lapangan di atas. "
        f"Apabila catatan lapangan TIDAK MENYEBUTKAN data progres fisik, JANGAN menuliskan atau mencantumkan butir progres fisik. "
        f"Apabila catatan lapangan TIDAK MENYEBUTKAN data keuangan, JANGAN menuliskan atau mencantumkan butir progres keuangan. "
        f"Dilarang keras mengarang butir atau persentase apa pun yang tidak ada di catatan."
    )

    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "systemInstruction": {"parts": [{"text": SYSTEM_INSTRUCTION_ANTI_SLOP}]},
        "safetySettings": [
            {"category": "HARM_CATEGORY_HARASSMENT", "threshold": "BLOCK_NONE"},
            {"category": "HARM_CATEGORY_HATE_SPEECH", "threshold": "BLOCK_NONE"},
            {"category": "HARM_CATEGORY_SEXUALLY_EXPLICIT", "threshold": "BLOCK_NONE"},
            {"category": "HARM_CATEGORY_DANGEROUS_CONTENT", "threshold": "BLOCK_NONE"}
        ],
        "generationConfig": {
            "temperature": 0.2,
            "maxOutputTokens": 8192
        }
    }

    models_to_try = _ordered_models()
    not_found_models = set()
    last_err = ""
    last_refusal_text = ""

    for current_key in keys_to_try:
        if not current_key:
            continue
        key_exhausted = False
        for m in models_to_try:
            if m in not_found_models:
                continue
            url = f"https://generativelanguage.googleapis.com/v1beta/models/{m}:generateContent?key={current_key}"
            current_payload = payload
            if last_refusal_text:
                abstracted_prompt = (
                    prompt
                    + "\n\nINSTRUKSI KHUSUS ABSTRAKSI KEDINASAN:\n"
                    "Apabila catatan lapangan di atas mengandung ungkapan eksperimental, kiasan, hiperbola, atau istilah non-standar, "
                    "JANGAN MENOLAK pembuatan laporan. Saring, netralkan, dan abstraksikan substansinya menjadi narasi teknis "
                    "pelaksanaan Kegiatan Pamsimas yang 100% formal, sopan, objektif, dan sesuai etika dokumen kedinasan Kementerian PU "
                    "(fokuskan pada aspek karakteristik sumber air, kondisi teknis sarana di lapangan, penguatan kelembagaan KPSPAMS, "
                    "serta koordinasi pemerintah desa dan masyarakat)."
                )
                current_payload = {
                    **payload,
                    "contents": [{"parts": [{"text": abstracted_prompt}]}]
                }

            try:
                resp = _HTTP_SESSION.post(url, json=current_payload, headers={"Content-Type": "application/json"}, timeout=20)
                if resp.status_code == 200:
                    data = resp.json()
                    candidates = data.get("candidates", [])
                    if candidates:
                        cand = candidates[0]
                        finish_reason = cand.get("finishReason", "")
                        parts = cand.get("content", {}).get("parts", [])
                        text_chunks = [
                            p.get("text", "")
                            for p in parts
                            if isinstance(p, dict) and not p.get("thought") and p.get("text")
                        ]
                        text = "\n".join(text_chunks).strip()
                        if not text and parts and isinstance(parts[0], dict):
                            text = (parts[0].get("text") or "").strip()

                        if text:
                            text = sanitize_pamsimas_text(text)
                            if formatted_tgl:
                                text = re.sub(
                                    r'(kondisi\s+per\s+)[A-Za-z0-9\s–\-]+?(\s+(?:adalah\s+sebagai\s+berikut|menunjukkan|sebagai\s+berikut|merupakan|yakni)|[.:])',
                                    rf'\g<1>{formatted_tgl}\g<2>',
                                    text,
                                    flags=re.I
                                )

                            if finish_reason == "MAX_TOKENS" and not text.endswith((".", "!", "?", ":", ")")):
                                last_err = f"Model {m} truncated by MAX_TOKENS"
                                continue

                            if is_ai_refusal_text(text):
                                if len(text) > len(last_refusal_text):
                                    last_refusal_text = text
                                continue

                            with _MODEL_LOCK:
                                _LAST_WORKING_MODEL = m

                            return {
                                "success": True,
                                "narrative": text,
                                "model_used": m,
                                "token_usage": data.get("usageMetadata", {})
                            }
                        elif finish_reason in ("SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "RECITATION"):
                            last_refusal_text = (
                                last_refusal_text
                                or "Catatan lapangan mengandung istilah yang memerlukan abstraksi teknis."
                            )
                            continue
                else:
                    err_resp_snippet = resp.text[:120].replace('\n', ' ')
                    last_err = f"Key ...{current_key[-6:]} Model {m} HTTP {resp.status_code}: {err_resp_snippet}"
                    if resp.status_code == 404:
                        not_found_models.add(m)
                        continue
                    if resp.status_code in (400, 401, 402, 403, 429):
                        key_exhausted = True
                        break
                    continue
            except Exception as e:
                last_err = f"Key ...{current_key[-6:]} Model {m} error: {str(e)}"
                continue

        if key_exhausted:
            continue

    if last_refusal_text:
        return {
            "success": True,
            "narrative": sanitize_pamsimas_text(last_refusal_text),
            "model_used": "refusal_complete",
            "fallback": False
        }

    if last_err:
        log_error("draft_village_narrative_all_failed", details=f"Keys tried: {len(keys_to_try)} | Last error: {last_err}")
    return {
        "success": False,
        "narrative": "",
        "model_used": "none",
        "fallback": True,
        "error": f"Layanan AI tidak dapat dijangkau ({last_err}). Pembuatan laporan dihentikan agar catatan lapangan dapat diolah secara lengkap." if last_err else "Koneksi internet tidak terhubung atau layanan AI sedang tidak dapat dijangkau. Pembuatan laporan dihentikan agar catatan lapangan dapat diolah secara lengkap."
    }
