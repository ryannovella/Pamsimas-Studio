// =========================================================
// PAMSIMAS STUDIO - PHOTO EDITOR MODAL & CROP/TRANSFORM CONTROLLER
// =========================================================
import {
  applyGpsJitter,
  applyTimeJitter,
  parseIndonesianTimestamp,
  formatIndonesianTimestamp
} from './dateUtils.js';
import { PHOTO_UPLOAD_CONFIG } from './config.js';
import { renderStampedPhoto } from './canvasRenderer.js';

export const photoEditorModalMethods = {
  async openModal(photoId) {
    const p = this.photos.find(item => item.id === photoId);
    if (!p) return;
    this.activePhotoId = photoId;
    this.modalShowRaw = false;

    window.activePhotoContext = 'report';
    this.toggleCropDrawMode(false);

    if (this.modalTitle) {
      const pIdx = this.photos.findIndex(item => item.id === photoId);
      const totalPhotos = this.photos.length;
      const countLabel = totalPhotos > 1 ? ` (${pIdx + 1}/${totalPhotos})` : '';
      this.modalTitle.innerText = `Edit Stempel Foto — ${p.filename}${countLabel}`;
    }

    const rawTime = p.timeStr || p.time_str || '';
    let parsed;
    if (rawTime) {
      parsed = parseIndonesianTimestamp(rawTime);
    } else {
      const defDate = this.getSurveyIsoDate() || new Date().toISOString().slice(0, 10);
      parsed = parseIndonesianTimestamp(defDate);
    }
    const isoDate = parsed.isoDate || this.getSurveyIsoDate() || new Date().toISOString().slice(0, 10);
    const time24 = parsed.timeStr24 || '09:14:23';

    if (this.modalDatePicker) {
      this.modalDatePicker.value = isoDate;
      this.syncDateInputColor(this.modalDatePicker);
    }
    if (this.modalTimePicker) {
      this.modalTimePicker.value = time24;
      this.syncDateInputColor(this.modalTimePicker);
    }
    if (this.modalTimeStr) {
      this.modalTimeStr.value = rawTime || formatIndonesianTimestamp(isoDate, time24, parsed.timezone || 'WIB');
    }

    if (this.modalKeepOriginal) this.modalKeepOriginal.checked = !!(p.is_original || p.alreadyStamped);
    if (this.modalLat) this.modalLat.value = p.lat || '';
    if (this.modalLon) this.modalLon.value = p.lon || '';
    if (this.modalDusun) this.modalDusun.value = p.dusun || '';
    if (this.modalDesa) this.modalDesa.value = p.desa || '';
    if (this.modalKecamatan) this.modalKecamatan.value = p.kecamatan || '';
    if (this.modalKabupaten) this.modalKabupaten.value = p.kabupaten || this.kabupaten || '';
    if (this.modalProvinsi) this.modalProvinsi.value = p.provinsi || 'Jawa Tengah';
    if (this.modalFontScale) this.modalFontScale.value = String(p.font_scale || 1.0);
    if (this.modalAddressMode) this.modalAddressMode.value = p.address_mode || 'natural';
    if (this.modalCustomAddress) this.modalCustomAddress.value = p.customAddress || '';
    if (this.btnToggleModalRaw) this.btnToggleModalRaw.innerText = 'Foto Asli';

    const cropBar = document.getElementById('modalCropBar');
    if (cropBar) cropBar.style.display = 'flex';
    const btnResetCrop = document.getElementById('btnModalResetCrop');
    if (btnResetCrop) btnResetCrop.style.display = p.is_cropped ? 'inline-flex' : 'none';

    if (this.modal) this.modal.classList.add('active');
    await this.updateModalLivePreview();
  },

  closeModal() {
    this.toggleCropDrawMode(false);
    if (this.modal) this.modal.classList.remove('active');
    this.activePhotoId = null;
  },

  async navigateModalPhoto(direction, autoSave = true) {
    if (!this.activePhotoId || !this.photos || this.photos.length <= 1) return;
    const curIdx = this.photos.findIndex(p => p.id === this.activePhotoId);
    if (curIdx === -1) return;

    if (autoSave) {
      const curPhoto = this.photos[curIdx];
      if (curPhoto) {
        this.onModalDateTimeChange();
        const finalTime = this.modalTimeStr ? this.modalTimeStr.value : (curPhoto.timeStr || curPhoto.time_str || '');
        curPhoto.timeStr = finalTime;
        curPhoto.time_str = finalTime;
        if (this.modalLat) curPhoto.lat = this.modalLat.value;
        if (this.modalLon) curPhoto.lon = this.modalLon.value;
        if (this.modalDusun) curPhoto.dusun = this.modalDusun.value;
        if (this.modalDesa) curPhoto.desa = this.modalDesa.value;
        if (this.modalKecamatan) curPhoto.kecamatan = this.modalKecamatan.value;
        if (this.modalKabupaten) curPhoto.kabupaten = this.modalKabupaten.value;
        if (this.modalProvinsi) curPhoto.provinsi = this.modalProvinsi.value;
        if (this.modalCustomAddress) curPhoto.customAddress = this.modalCustomAddress.value;
        if (this.modalAddressMode) curPhoto.address_mode = this.modalAddressMode.value;
        if (this.modalFontScale) curPhoto.font_scale = parseFloat(this.modalFontScale.value) || 1.0;
        const isOrig = this.modalKeepOriginal ? this.modalKeepOriginal.checked : false;
        curPhoto.alreadyStamped = isOrig;
        curPhoto.is_original = isOrig;
        curPhoto.keep_original = isOrig;
        this.renderPhotos();
      }
    }

    const newIdx = (curIdx + direction + this.photos.length) % this.photos.length;
    await this.openModal(this.photos[newIdx].id);
  },

  onModalDateTimeChange() {
    if (!this.activePhotoId) return;
    const p = this.photos.find(item => item.id === this.activePhotoId);

    let dateVal = this.modalDatePicker ? this.modalDatePicker.value : '';
    if (!dateVal) {
      dateVal = this.getSurveyIsoDate() || new Date().toISOString().slice(0, 10);
      if (this.modalDatePicker) this.modalDatePicker.value = dateVal;
    }

    let timeVal = this.modalTimePicker ? this.modalTimePicker.value : '';
    const currentStr = this.modalTimeStr ? this.modalTimeStr.value : '';
    const parsed = parseIndonesianTimestamp(currentStr || (p ? (p.timeStr || p.time_str) : ''));

    if (timeVal) {
      const parts = timeVal.split(':');
      if (parts.length === 2) {
        const sec = (parsed && parsed.seconds !== undefined) ? String(parsed.seconds).padStart(2, '0') : '23';
        timeVal = `${parts[0]}:${parts[1]}:${sec}`;
      }
    } else {
      timeVal = parsed.timeStr24 || '09:14:23';
    }

    const tz = parsed.timezone || 'WIB';
    const formatted = formatIndonesianTimestamp(dateVal, timeVal, tz);
    if (this.modalTimeStr) this.modalTimeStr.value = formatted;

    if (this.modalDatePicker) this.syncDateInputColor(this.modalDatePicker);
    if (this.modalTimePicker) this.syncDateInputColor(this.modalTimePicker);

    this.updateModalLivePreview();
  },

  onModalTimeStrInput() {
    if (!this.activePhotoId || !this.modalTimeStr) return;
    const str = this.modalTimeStr.value;
    const parsed = parseIndonesianTimestamp(str);
    if (parsed) {
      if (parsed.isoDate && this.modalDatePicker) {
        this.modalDatePicker.value = parsed.isoDate;
        this.syncDateInputColor(this.modalDatePicker);
      }
      if (parsed.timeStr24 && this.modalTimePicker) {
        this.modalTimePicker.value = parsed.timeStr24;
        this.syncDateInputColor(this.modalTimePicker);
      }
    }
    this.updateModalLivePreview();
  },

  async saveModalChanges() {
    if (!this.activePhotoId) return;
    const p = this.photos.find(item => item.id === this.activePhotoId);
    if (!p) return;

    this.onModalDateTimeChange();

    const finalTime = this.modalTimeStr ? this.modalTimeStr.value : (p.timeStr || p.time_str || '');
    p.timeStr = finalTime;
    p.time_str = finalTime;
    p.lat = this.modalLat ? this.modalLat.value : p.lat;
    p.lon = this.modalLon ? this.modalLon.value : p.lon;
    p.dusun = this.modalDusun ? this.modalDusun.value : '';
    p.desa = this.modalDesa ? this.modalDesa.value : p.desa;
    p.kecamatan = this.modalKecamatan ? this.modalKecamatan.value : p.kecamatan;
    p.kabupaten = this.modalKabupaten ? this.modalKabupaten.value : p.kabupaten;
    p.provinsi = this.modalProvinsi ? this.modalProvinsi.value : p.provinsi;
    p.customAddress = this.modalCustomAddress ? this.modalCustomAddress.value : '';
    p.address_mode = this.modalAddressMode ? this.modalAddressMode.value : 'natural';
    p.font_scale = this.modalFontScale ? parseFloat(this.modalFontScale.value) || 1.0 : 1.0;

    const isOrig = this.modalKeepOriginal ? this.modalKeepOriginal.checked : false;
    p.alreadyStamped = isOrig;
    p.is_original = isOrig;
    p.keep_original = isOrig;

    this.closeModal();
    this.renderPhotos();
    if (typeof this.evaluateRealtimeAudit === 'function') {
      this.evaluateRealtimeAudit();
    }
    this.showToast('Perubahan foto & stempel waktu berhasil disimpan.', 'success');
  },

  async updateModalLivePreview() {
    if (!this.activePhotoId || !this.modalPreviewCanvas) return;
    const p = this.photos.find(item => item.id === this.activePhotoId);
    if (!p) return;

    const meta = {
      time_str: this.modalTimeStr ? this.modalTimeStr.value : (p.timeStr || p.time_str || ''),
      lat: this.modalLat ? this.modalLat.value : p.lat,
      lon: this.modalLon ? this.modalLon.value : p.lon,
      dusun: this.modalDusun ? this.modalDusun.value : '',
      desa: this.modalDesa ? this.modalDesa.value : p.desa,
      kecamatan: this.modalKecamatan ? this.modalKecamatan.value : p.kecamatan,
      kabupaten: this.modalKabupaten ? this.modalKabupaten.value : p.kabupaten,
      provinsi: this.modalProvinsi ? this.modalProvinsi.value : p.provinsi,
      custom_address: this.modalCustomAddress ? this.modalCustomAddress.value : '',
      address_mode: this.modalAddressMode ? this.modalAddressMode.value : 'natural',
      font_scale: this.modalFontScale ? parseFloat(this.modalFontScale.value) || 1.0 : 1.0
    };

    const isOrig = this.modalKeepOriginal ? this.modalKeepOriginal.checked : false;

    try {
      const imgObj = await this.getImage(p);
      renderStampedPhoto(this.modalPreviewCanvas, imgObj, meta, this.modalShowRaw || isOrig);
    } catch (e) {
      console.warn('Gagal merender preview modal report:', e);
    }
  },

  toggleModalRaw() {
    this.modalShowRaw = !this.modalShowRaw;
    if (this.btnToggleModalRaw) {
      this.btnToggleModalRaw.innerText = this.modalShowRaw ? 'Lihat Stempel' : 'Foto Asli';
    }
    this.updateModalLivePreview();
  },

  initCropDrawEvents() {
    if (this._cropEventsInitialized) return;
    this._cropEventsInitialized = true;

    const wrap = document.getElementById('modalPreviewCanvasWrap');
    if (!wrap) return;

    wrap.addEventListener('mousedown', (e) => {
      if (!this.isCropDrawMode) return;
      e.preventDefault();
      e.stopPropagation();

      const canvas = document.getElementById('modalPreviewCanvas');
      if (!canvas) return;
      const cRect = canvas.getBoundingClientRect();
      const wRect = wrap.getBoundingClientRect();

      if (e.clientX < cRect.left || e.clientX > cRect.right || e.clientY < cRect.top || e.clientY > cRect.bottom) {
        return;
      }

      this.isDrawingCrop = true;
      this.cropStart = {
        clientX: e.clientX,
        clientY: e.clientY,
        canvasLeft: cRect.left,
        canvasTop: cRect.top,
        canvasWidth: cRect.width,
        canvasHeight: cRect.height,
        wrapLeft: wRect.left,
        wrapTop: wRect.top
      };

      const box = document.getElementById('cropBoundingBox');
      if (box) {
        box.style.display = 'block';
        box.style.left = (cRect.left - wRect.left + (e.clientX - cRect.left)) + 'px';
        box.style.top = (cRect.top - wRect.top + (e.clientY - cRect.top)) + 'px';
        box.style.width = '0px';
        box.style.height = '0px';
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.isDrawingCrop || !this.cropStart) return;
      const s = this.cropStart;
      const curX = Math.max(s.canvasLeft, Math.min(e.clientX, s.canvasLeft + s.canvasWidth));
      const curY = Math.max(s.canvasTop, Math.min(e.clientY, s.canvasTop + s.canvasHeight));

      const x1 = Math.min(s.clientX, curX) - s.wrapLeft;
      const y1 = Math.min(s.clientY, curY) - s.wrapTop;
      const w = Math.abs(curX - s.clientX);
      const h = Math.abs(curY - s.clientY);

      const box = document.getElementById('cropBoundingBox');
      if (box) {
        box.style.left = x1 + 'px';
        box.style.top = y1 + 'px';
        box.style.width = w + 'px';
        box.style.height = h + 'px';
      }

      const canvas = document.getElementById('modalPreviewCanvas');
      if (canvas && s.canvasWidth > 0 && s.canvasHeight > 0) {
        const scaleX = canvas.width / s.canvasWidth;
        const scaleY = canvas.height / s.canvasHeight;
        const realW = Math.round(w * scaleX);
        const realH = Math.round(h * scaleY);
        const dimBadge = document.getElementById('cropDimBadge');
        if (dimBadge) dimBadge.textContent = `${realW} × ${realH} px`;
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (!this.isDrawingCrop || !this.cropStart) return;
      this.isDrawingCrop = false;
      const s = this.cropStart;
      const canvas = document.getElementById('modalPreviewCanvas');
      if (!canvas) return;

      const curX = Math.max(s.canvasLeft, Math.min(e.clientX, s.canvasLeft + s.canvasWidth));
      const curY = Math.max(s.canvasTop, Math.min(e.clientY, s.canvasTop + s.canvasHeight));
      const boxLeftCanvas = Math.min(s.clientX, curX) - s.canvasLeft;
      const boxTopCanvas = Math.min(s.clientY, curY) - s.canvasTop;
      const w = Math.abs(curX - s.clientX);
      const h = Math.abs(curY - s.clientY);

      if (w >= 15 && h >= 15) {
        const scaleX = canvas.width / s.canvasWidth;
        const scaleY = canvas.height / s.canvasHeight;
        this.activeCropPixels = {
          x: Math.max(0, Math.round(boxLeftCanvas * scaleX)),
          y: Math.max(0, Math.round(boxTopCanvas * scaleY)),
          w: Math.min(canvas.width, Math.round(w * scaleX)),
          h: Math.min(canvas.height, Math.round(h * scaleY))
        };
        const btnApply = document.getElementById('btnModalApplyCrop');
        if (btnApply) btnApply.style.display = 'inline-flex';
        const btnCancel = document.getElementById('btnModalCancelCropBox');
        if (btnCancel) btnCancel.style.display = 'inline-flex';
        const statusBadge = document.getElementById('modalCropStatusBadge');
        if (statusBadge) statusBadge.textContent = `Kotak Seleksi: ${this.activeCropPixels.w} × ${this.activeCropPixels.h} px`;
      } else {
        const box = document.getElementById('cropBoundingBox');
        if (box) box.style.display = 'none';
        this.activeCropPixels = null;
      }
    });
  },

  toggleCropDrawMode(force) {
    this.isCropDrawMode = typeof force === 'boolean' ? force : !this.isCropDrawMode;
    window.isCropDrawModeActive = this.isCropDrawMode;

    const wrap = document.getElementById('modalPreviewCanvasWrap');
    const btn = document.getElementById('btnToggleCropDraw');
    const statusBadge = document.getElementById('modalCropStatusBadge');
    const box = document.getElementById('cropBoundingBox');

    if (this.isCropDrawMode) {
      if (wrap) wrap.classList.add('crop-active');
      if (btn) {
        btn.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="vertical-align:middle; margin-right:3px;"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg> Batalkan Mode Tarik Kotak';
        btn.className = 'btn btn-danger btn-xs';
      }
      if (statusBadge) statusBadge.textContent = 'Tarik mouse di atas foto...';
    } else {
      if (wrap) wrap.classList.remove('crop-active');
      if (btn) {
        btn.innerHTML = '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="vertical-align:middle; margin-right:3px;"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg> Seleksi Potong';
        btn.className = 'btn btn-secondary btn-xs';
      }
      if (statusBadge) statusBadge.textContent = 'Siap';
      if (box) box.style.display = 'none';
      const btnApply = document.getElementById('btnModalApplyCrop');
      if (btnApply) btnApply.style.display = 'none';
      const btnCancel = document.getElementById('btnModalCancelCropBox');
      if (btnCancel) btnCancel.style.display = 'none';
      this.activeCropPixels = null;
    }
  },

  modalCancelCropBox() {
    const box = document.getElementById('cropBoundingBox');
    if (box) box.style.display = 'none';
    const btnApply = document.getElementById('btnModalApplyCrop');
    if (btnApply) btnApply.style.display = 'none';
    const btnCancel = document.getElementById('btnModalCancelCropBox');
    if (btnCancel) btnCancel.style.display = 'none';
    this.activeCropPixels = null;
    const statusBadge = document.getElementById('modalCropStatusBadge');
    if (statusBadge) statusBadge.textContent = 'Siap';
  },

  async modalApplyCrop() {
    if (!this.activePhotoId || !this.activeCropPixels) {
      this.showToast('Tentukan area potong pada foto terlebih dahulu.', 'warning');
      return;
    }
    const p = this.photos.find(item => item.id === this.activePhotoId);
    if (!p) return;

    try {
      if (!p.originalDataUrl) p.originalDataUrl = p.dataUrl;

      const baseImg = new Image();
      baseImg.src = p.originalDataUrl;
      await new Promise((res, rej) => {
        baseImg.onload = res;
        baseImg.onerror = rej;
      });

      const { x, y, w, h } = this.activeCropPixels;
      if (w < 10 || h < 10) return;

      const maxDim = PHOTO_UPLOAD_CONFIG.maxDimension;
      const scale = Math.min(1, maxDim / Math.max(w, h));
      const outW = Math.max(10, Math.round(w * scale));
      const outH = Math.max(10, Math.round(h * scale));

      const cCanvas = document.createElement('canvas');
      cCanvas.width = outW;
      cCanvas.height = outH;
      const ctx = cCanvas.getContext('2d');
      ctx.drawImage(baseImg, x, y, w, h, 0, 0, outW, outH);

      p.dataUrl = cCanvas.toDataURL('image/jpeg', PHOTO_UPLOAD_CONFIG.jpegQuality);
      p.is_cropped = true;
      p.is_original = false;
      p.alreadyStamped = false;

      this.imageCache.delete(p.id);
      this.toggleCropDrawMode(false);

      const btnResetCrop = document.getElementById('btnModalResetCrop');
      if (btnResetCrop) btnResetCrop.style.display = 'inline-flex';

      await this.updateModalLivePreview();
      await this.renderCardStamp(p.id);
      this.showToast('Foto berhasil dipotong.', 'success');
    } catch (err) {
      this.showToast('Gagal memotong foto: ' + err.message, 'error');
    }
  },

  async modalResetCrop() {
    if (!this.activePhotoId) return;
    const p = this.photos.find(item => item.id === this.activePhotoId);
    if (!p) return;

    if (p.originalDataUrl) {
      p.dataUrl = p.originalDataUrl;
      p.is_cropped = false;
      this.imageCache.delete(p.id);

      this.modalCancelCropBox();
      this.toggleCropDrawMode(false);

      const btnResetCrop = document.getElementById('btnModalResetCrop');
      if (btnResetCrop) btnResetCrop.style.display = 'none';

      await this.updateModalLivePreview();
      await this.renderCardStamp(p.id);
    }
  },

  async modalQuickCropAspect43() {
    if (!this.activePhotoId) return;
    const p = this.photos.find(item => item.id === this.activePhotoId);
    if (!p) return;
    await this.normalizePhotoAspect(p, 4 / 3);
    const btnResetCrop = document.getElementById('btnModalResetCrop');
    if (btnResetCrop) btnResetCrop.style.display = 'inline-flex';
    await this.updateModalLivePreview();
    await this.renderCardStamp(p.id);
  },

  async rotateActivePhoto(deg) {
    if (!this.activePhotoId) return;
    const p = this.photos.find(item => item.id === this.activePhotoId);
    if (!p) return;

    try {
      if (!p.originalDataUrl) p.originalDataUrl = p.dataUrl;
      const baseImg = new Image();
      baseImg.src = p.dataUrl;
      await new Promise((res, rej) => {
        baseImg.onload = res;
        baseImg.onerror = rej;
      });

      const w = baseImg.naturalWidth;
      const h = baseImg.naturalHeight;
      const rad = (deg * Math.PI) / 180;
      const is90 = Math.abs(deg % 180) === 90;

      const c = document.createElement('canvas');
      c.width = is90 ? h : w;
      c.height = is90 ? w : h;
      const ctx = c.getContext('2d');
      ctx.translate(c.width / 2, c.height / 2);
      ctx.rotate(rad);
      ctx.drawImage(baseImg, -w / 2, -h / 2);

      p.dataUrl = c.toDataURL('image/jpeg', PHOTO_UPLOAD_CONFIG.jpegQuality);
      p.is_cropped = true;
      p.naturalWidth = c.width;
      p.naturalHeight = c.height;
      p.is_portrait = c.height > c.width * 1.05;

      this.imageCache.delete(p.id);
      const btnResetCrop = document.getElementById('btnModalResetCrop');
      if (btnResetCrop) btnResetCrop.style.display = 'inline-flex';

      await this.updateModalLivePreview();
      await this.renderCardStamp(p.id);
    } catch (e) {
      console.error('Gagal merotasi foto:', e);
    }
  },

  async flipActivePhoto(dir = 'h') {
    if (!this.activePhotoId) return;
    const p = this.photos.find(item => item.id === this.activePhotoId);
    if (!p) return;

    try {
      if (!p.originalDataUrl) p.originalDataUrl = p.dataUrl;
      const baseImg = new Image();
      baseImg.src = p.dataUrl;
      await new Promise((res, rej) => {
        baseImg.onload = res;
        baseImg.onerror = rej;
      });

      const w = baseImg.naturalWidth;
      const h = baseImg.naturalHeight;

      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      ctx.translate(dir === 'h' ? w : 0, dir === 'v' ? h : 0);
      ctx.scale(dir === 'h' ? -1 : 1, dir === 'v' ? -1 : 1);
      ctx.drawImage(baseImg, 0, 0);

      p.dataUrl = c.toDataURL('image/jpeg', PHOTO_UPLOAD_CONFIG.jpegQuality);
      p.is_cropped = true;
      this.imageCache.delete(p.id);

      const btnResetCrop = document.getElementById('btnModalResetCrop');
      if (btnResetCrop) btnResetCrop.style.display = 'inline-flex';

      await this.updateModalLivePreview();
      await this.renderCardStamp(p.id);
    } catch (e) {
      console.error('Gagal membalik (flip) foto:', e);
    }
  },

  jitterModalTime() {
    if (!this.modalTimeStr) return;
    const current = this.modalTimeStr.value;
    const jittered = applyTimeJitter(current, -35, 45);
    this.modalTimeStr.value = jittered;

    const parsed = parseIndonesianTimestamp(jittered);
    if (this.modalDatePicker) {
      this.modalDatePicker.value = parsed.isoDate;
      this.syncDateInputColor(this.modalDatePicker);
    }
    if (this.modalTimePicker) {
      this.modalTimePicker.value = parsed.timeStr24;
      this.syncDateInputColor(this.modalTimePicker);
    }
    this.updateModalLivePreview();
  },

  jitterModalCoords() {
    if (!this.modalLat || !this.modalLon) return;
    const p = this.photos.find(item => item.id === this.activePhotoId);
    const baseCoords = this.getVillageCoordinates(
      this.modalDesa?.value || p?.desa,
      this.modalKabupaten?.value || p?.kabupaten
    );
    const jittered = applyGpsJitter(baseCoords.lat, baseCoords.lon, 5, 2000);
    this.modalLat.value = jittered.lat;
    this.modalLon.value = jittered.lon;
    this.updateModalLivePreview();
  }
};
