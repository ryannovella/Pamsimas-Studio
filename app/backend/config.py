import os

_THIS_DIR = os.path.dirname(os.path.abspath(__file__))   # .../app/backend
_APP_DIR  = os.path.dirname(_THIS_DIR)                   # .../app
BASE_DIR  = os.path.dirname(_APP_DIR)                    # project root

_env_path = os.path.join(BASE_DIR, ".env")
_env_last_mtime = None

def reload_env_vars():
    """Memuat variabel environment dari .env hanya jika file berubah (cached by mtime)."""
    global _env_last_mtime
    if not os.path.exists(_env_path):
        return
    try:
        mtime = os.path.getmtime(_env_path)
        if _env_last_mtime is not None and mtime == _env_last_mtime:
            return
        with open(_env_path, "r", encoding="utf-8") as _f:
            for _line in _f:
                _line = _line.strip()
                if _line and not _line.startswith("#") and "=" in _line:
                    _k, _v = _line.split("=", 1)
                    os.environ[_k.strip()] = _v.strip().strip('"').strip("'")
        _env_last_mtime = mtime
    except Exception:
        pass

reload_env_vars()

WEB_DIR          = os.path.join(BASE_DIR, "app", "frontend")
DATA_DIR         = os.path.join(BASE_DIR, "data")
DOCX_MEDIA_DIR   = os.path.join(DATA_DIR, "temp_media")
DOCX_UPLOADS_DIR = os.path.join(DATA_DIR, "uploads")
OUTPUT_DIR       = os.path.join(BASE_DIR, "output")
LOGS_DIR         = os.path.join(DATA_DIR, "logs")

for _d in [DATA_DIR, DOCX_MEDIA_DIR, DOCX_UPLOADS_DIR, WEB_DIR, OUTPUT_DIR, LOGS_DIR]:
    os.makedirs(_d, exist_ok=True)

SERVER_HOST = os.environ.get("SERVER_HOST", "0.0.0.0" if (os.environ.get("PORT") or os.environ.get("SPACE_ID")) else "127.0.0.1")
SERVER_PORT = int(os.environ.get("PORT", 7860 if os.environ.get("SPACE_ID") else 8501))

_BUNDLED_FONT = os.path.join(BASE_DIR, "app", "templates", "arial.ttf")
if os.path.exists(_BUNDLED_FONT):
    STAMP_FONT_PATH = _BUNDLED_FONT
elif os.path.exists("C:\\Windows\\Fonts\\arial.ttf"):
    STAMP_FONT_PATH = "C:\\Windows\\Fonts\\arial.ttf"
elif os.path.exists("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"):
    STAMP_FONT_PATH = "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
else:
    STAMP_FONT_PATH = "arial.ttf"
FALLBACK_FONT_PATH = STAMP_FONT_PATH

FONT_SIZE_RATIO     = 0.04237
LINE_HEIGHT_RATIO   = 1.15
MARGIN_RIGHT_RATIO  = 0.0222
MARGIN_BOTTOM_RATIO = 0.0254

SHADOW_DX_SCALE   = 1.2
SHADOW_DY_SCALE   = 1.2
SHADOW_BLUR_SCALE = 0.8
SHADOW_OPACITY    = 235
TEXT_COLOR        = (255, 255, 255, 255)
