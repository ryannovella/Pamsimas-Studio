// =========================================================
// PAMSIMAS STUDIO - PHOTO GALLERY, SELECTION & CANVAS MANAGER
// =========================================================
import {
  applyGpsJitter,
  applyTimeJitter,
  parseIndonesianTimestamp,
  formatIndonesianTimestamp
} from './dateUtils.js';
import { PHOTO_UPLOAD_CONFIG } from './config.js';
import { renderStampedPhoto } from './canvasRenderer.js';

function _computeDownscaledSize(w, h, maxDim) {
  const longest = Math.max(w, h);
  if (!maxDim || longest <= maxDim) {
    return { outW: w, outH: h };
  }
  const scale = maxDim / longest;
  return {
    outW: Math.max(1, Math.round(w * scale)),
    outH: Math.max(1, Math.round(h * scale))
  };
}

export const photoGalleryMethods = {
  getSurveyIsoDate() {
    if (this.tripStartDate) return this.tripStartDate;
    if (this.tanggalSpt) return this.tanggalSpt;
    if (this.tanggalLaporan) {
      const parsed = parseIndonesianTimestamp(this.tanggalLaporan);
      if (parsed && parsed.isoDate) return parsed.isoDate;
    }
    return '';
  },

  async getImage(photoItem) {
    if (this.imageCache.has(photoItem.id)) {
      return this.imageCache.get(photoItem.id);
    }
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        photoItem.imgObj = img;
        this.imageCache.set(photoItem.id, img);
        resolve(img);
      };
      img.onerror = (e) => reject(e);
      img.src = photoItem.dataUrl;
    });
  },

  async handlePhotoFiles(fileList, targetBoxId = null) {
    if (!fileList || fileList.length === 0) return;

    if (!this.areAllDatesFilled()) {
      this.promptDatesRequired();
      return;
    }

    const validFiles = fileList.filter(f => {
      if (f.type && f.type.startsWith('image/')) return true;
      if (/\.(jpe?g|png|webp|bmp|gif|tiff?|heic|jfif)$/i.test(f.name || '')) return true;
      if (!f.type || f.type === 'application/octet-stream') return true;
      return false;
    });
    if (validFiles.length === 0) {
      this.showToast('Berkas yang dipilih bukan berkas foto/gambar yang didukung (JPG, PNG, WEBP).', 'warning');
      return;
    }

    const maxDim = PHOTO_UPLOAD_CONFIG.maxDimension || 1600;
    const jpegQuality = PHOTO_UPLOAD_CONFIG.jpegQuality || 0.88;
    const isStampMode = (this.studioMode === 'stamp');
    const resolvedBox = isStampMode
      ? ((this.stampBoxes || []).find(b => b.id === targetBoxId) || (this.stampBoxes && this.stampBoxes[0]) || { id: 'sbox_1' })
      : null;

    for (const file of validFiles) {
      const dataUrl = await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => resolve(e.target.result);
        reader.onerror = () => resolve(null);
        reader.readAsDataURL(file);
      });
      if (!dataUrl) continue;

      const imgInfo = await new Promise((resolve) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => resolve({ img, width: img.naturalWidth, height: img.naturalHeight });
        img.onerror = () => resolve({ img: null, width: 0, height: 0 });
        img.src = dataUrl;
      });

      if (!imgInfo.img || imgInfo.width <= 0 || imgInfo.height <= 0) {
        continue;
      }

      const targetRatio = 4 / 3;
      const w = imgInfo.width;
      const h = imgInfo.height;
      const srcRatio = w / h;
      const isMismatched = Math.abs(srcRatio - targetRatio) > 0.035;

      let cropW = w;
      let cropH = h;
      let cropX = 0;
      let cropY = 0;

      if (isMismatched) {
        if (srcRatio < targetRatio) {
          cropW = w;
          cropH = Math.round(w / targetRatio);
          cropY = Math.max(0, Math.round((h - cropH) / 2));
        } else {
          cropH = h;
          cropW = Math.round(h * targetRatio);
          cropX = Math.max(0, Math.round((w - cropW) / 2));
        }
      }

      const { outW, outH } = _computeDownscaledSize(cropW, cropH, maxDim);

      const normCanvas = document.createElement('canvas');
      normCanvas.width = outW;
      normCanvas.height = outH;
      const normCtx = normCanvas.getContext('2d');
      normCtx.imageSmoothingEnabled = true;
      normCtx.imageSmoothingQuality = 'high';
      normCtx.fillStyle = '#ffffff';
      normCtx.fillRect(0, 0, outW, outH);
      normCtx.drawImage(imgInfo.img, cropX, cropY, cropW, cropH, 0, 0, outW, outH);

      const cleanJpegUrl = normCanvas.toDataURL('image/jpeg', jpegQuality);

      const photoId = 'p_' + Math.random().toString(36).slice(2, 11);
      const quickLoc = (isStampMode && typeof this.getEffectiveQuickLocation === 'function')
        ? this.getEffectiveQuickLocation()
        : null;
      const firstVillage = this.villages[0] || {};
      const initDesa = (resolvedBox && resolvedBox.desa) || (quickLoc && quickLoc.desa) || firstVillage.desa || '';
      const initKec = (resolvedBox && resolvedBox.kecamatan) || (quickLoc && quickLoc.kecamatan) || firstVillage.kecamatan || '';
      const initKab = (resolvedBox && resolvedBox.kabupaten) || (quickLoc && quickLoc.kabupaten) || (isStampMode ? '' : this.getVillageKabupaten(firstVillage));
      const baseCoords = (resolvedBox && resolvedBox.lat && resolvedBox.lon)
        ? { lat: resolvedBox.lat, lon: resolvedBox.lon }
        : ((quickLoc && quickLoc.lat && quickLoc.lon)
          ? { lat: quickLoc.lat, lon: quickLoc.lon }
          : this.getVillageCoordinates(initDesa, initKab));
      const doJitter = quickLoc ? quickLoc.doGpsJitter : true;
      const initJittered = doJitter
        ? applyGpsJitter(baseCoords.lat, baseCoords.lon, 5, 2000)
        : baseCoords;

      let cleanName = (file.name || 'foto_lapangan').replace(/\.[^.]+$/, '');
      if (!cleanName) cleanName = 'foto_lapangan';
      cleanName += '.jpg';

      let finalDataUrl = cleanJpegUrl;
      let finalW = outW;
      let finalH = outH;
      let wasAutoCropped = isMismatched;
      let hasExistingTs = false;
      try {
        const cropRes = await fetch('/api/photo/auto_crop_stamp', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dataUrl: cleanJpegUrl })
        });
        if (cropRes.ok) {
          const cropData = await cropRes.json();
          if (cropData && cropData.success && cropData.cropped && cropData.croppedDataUrl) {
            finalDataUrl = cropData.croppedDataUrl;
            finalW = cropData.width || outW;
            finalH = cropData.height || outH;
            wasAutoCropped = true;
            hasExistingTs = true;
          }
        }
      } catch (_) {}

      this.photos.push({
        id: photoId,
        stampBoxId: resolvedBox ? resolvedBox.id : (this.stampBoxes?.[0]?.id || 'sbox_1'),
        filename: cleanName,
        dataUrl: finalDataUrl,
        originalDataUrl: cleanJpegUrl,
        naturalWidth: finalW,
        naturalHeight: finalH,
        is_portrait: false,
        is_mismatched: false,
        timeStr: '',
        lat: initJittered.lat,
        lon: initJittered.lon,
        desa: initDesa,
        kecamatan: initKec,
        kabupaten: initKab,
        provinsi: (quickLoc && quickLoc.provinsi) || 'Jawa Tengah',
        dusun: (resolvedBox && resolvedBox.dusun) || (quickLoc && quickLoc.dusun) || '',
        customAddress: (resolvedBox && resolvedBox.customAddress) || (quickLoc && quickLoc.customAddress) || '',
        address_mode: (quickLoc && quickLoc.addressMode) || 'natural',
        font_scale: (quickLoc && quickLoc.fontScale) || 1.0,
        alreadyStamped: false,
        has_timestamp: hasExistingTs,
        is_original: false,
        is_cropped: wasAutoCropped
      });
    }

    const validVillages = this.villages.filter(v => v.desa && v.desa.trim());
    if (isStampMode || (this.areAllDatesFilled() && validVillages.length > 0)) {
      this.autoGenerateAllTimestamps(true);
    } else {
      this.renderPhotos();
      this.updateSummaryBadge();
      this.updateBatchBar();
    }
    this.updateSummaryBadge();
    this.evaluateRealtimeAudit();
  },

  async normalizePhotoAspect(photoItem, targetRatio = 4 / 3) {
    if (!photoItem) return;
    try {
      const baseImg = new Image();
      baseImg.src = photoItem.dataUrl;
      await new Promise((res, rej) => {
        baseImg.onload = res;
        baseImg.onerror = rej;
      });

      const w = baseImg.naturalWidth;
      const h = baseImg.naturalHeight;
      if (!w || !h) return;

      const maxDim = PHOTO_UPLOAD_CONFIG.maxDimension || 1600;
      const jpegQuality = PHOTO_UPLOAD_CONFIG.jpegQuality || 0.88;
      const srcRatio = w / h;
      const ratioOk = Math.abs(srcRatio - targetRatio) < 0.02;

      if (ratioOk && Math.max(w, h) <= maxDim) {
        photoItem.is_portrait = false;
        photoItem.is_mismatched = false;
        return;
      }

      let cropW = w;
      let cropH = h;
      let cropX = 0;
      let cropY = 0;
      if (!ratioOk) {
        if (srcRatio < targetRatio) {
          cropW = w;
          cropH = Math.round(w / targetRatio);
          cropY = Math.max(0, Math.round((h - cropH) / 2));
        } else {
          cropH = h;
          cropW = Math.round(h * targetRatio);
          cropX = Math.max(0, Math.round((w - cropW) / 2));
        }
      }

      const { outW, outH } = _computeDownscaledSize(cropW, cropH, maxDim);

      const canvas = document.createElement('canvas');
      canvas.width = outW;
      canvas.height = outH;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(baseImg, cropX, cropY, cropW, cropH, 0, 0, outW, outH);

      if (!photoItem.originalDataUrl) {
        photoItem.originalDataUrl = photoItem.dataUrl;
      }
      photoItem.dataUrl = canvas.toDataURL('image/jpeg', jpegQuality);
      photoItem.naturalWidth = outW;
      photoItem.naturalHeight = outH;
      if (!ratioOk) photoItem.is_cropped = true;
      photoItem.is_portrait = false;
      photoItem.is_mismatched = false;
      this.imageCache.delete(photoItem.id);
    } catch (e) {
      console.warn('Gagal menormalkan aspek rasio:', e);
    }
  },

  toggleSelectAll(checked) {
    if (checked) {
      this.photos.forEach(p => this.selectedPhotoIds.add(p.id));
    } else {
      this.selectedPhotoIds.clear();
      this.lastSelectedPhotoIndex = null;
    }
    this.renderPhotosSelectionState();
    this.updateBatchBar();
  },

  clearPhotoSelection() {
    this.selectedPhotoIds.clear();
    this.lastSelectedPhotoIndex = null;
    this.renderPhotosSelectionState();
    this.updateBatchBar();
  },

  toggleSelectPhoto(photoId, idx) {
    if (this.selectedPhotoIds.has(photoId)) {
      this.selectedPhotoIds.delete(photoId);
    } else {
      this.selectedPhotoIds.add(photoId);
      this.lastSelectedPhotoIndex = idx;
    }
    this.renderPhotosSelectionState();
    this.updateBatchBar();
  },

  selectRange(targetIndex, additive = false) {
    if (!this.photos || this.photos.length === 0) return;
    const lastIdx = (this.lastSelectedPhotoIndex !== null && this.lastSelectedPhotoIndex >= 0 && this.lastSelectedPhotoIndex < this.photos.length)
      ? this.lastSelectedPhotoIndex
      : 0;

    const start = Math.min(lastIdx, targetIndex);
    const end = Math.max(lastIdx, targetIndex);

    if (!additive) {
      this.selectedPhotoIds.clear();
    }

    for (let i = start; i <= end; i++) {
      if (this.photos[i]) {
        this.selectedPhotoIds.add(this.photos[i].id);
      }
    }

    this.lastSelectedPhotoIndex = targetIndex;
    this.renderPhotosSelectionState();
    this.updateBatchBar();
  },

  handleCheckboxClick(e, photoId, idx) {
    e.stopPropagation();
    if (e.shiftKey && this.lastSelectedPhotoIndex !== null) {
      e.preventDefault();
      this.selectRange(idx, true);
      return;
    }
    this.toggleSelectPhoto(photoId, idx);
  },

  handleCheckboxLabelClick(e, photoId, idx) {
    e.stopPropagation();
    if (e.target && e.target.tagName === 'INPUT') {
      return;
    }
    if (e.shiftKey && this.lastSelectedPhotoIndex !== null) {
      e.preventDefault();
      this.selectRange(idx, true);
      return;
    }
    this.toggleSelectPhoto(photoId, idx);
  },

  handleCardMediaClick(e, photoId, idx) {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      e.stopPropagation();
      this.toggleSelectPhoto(photoId, idx);
      return;
    }
    if (e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      this.selectRange(idx, false);
      return;
    }
    this.lastSelectedPhotoIndex = idx;
    this.openModal(photoId);
  },

  handleCardClick(e, photoId, idx) {
    if (e.target.closest('button') || e.target.closest('input') || e.target.closest('label') || e.target.closest('a')) {
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      this.toggleSelectPhoto(photoId, idx);
      return;
    }
    if (e.shiftKey) {
      e.preventDefault();
      this.selectRange(idx, false);
      return;
    }
    this.selectedPhotoIds.clear();
    this.selectedPhotoIds.add(photoId);
    this.lastSelectedPhotoIndex = idx;
    this.renderPhotosSelectionState();
    this.updateBatchBar();
  },

  handleCardContextMenu(e, photoId, idx) {
    e.preventDefault();
    e.stopPropagation();

    if (!this.selectedPhotoIds.has(photoId)) {
      this.selectedPhotoIds.clear();
      this.selectedPhotoIds.add(photoId);
      this.lastSelectedPhotoIndex = idx;
      this.renderPhotosSelectionState();
      this.updateBatchBar();
    }

    this.openPhotoContextMenu(e.clientX, e.clientY, photoId);
  },

  closeContextMenu() {
    const menu = document.getElementById('photoContextMenu');
    if (menu) {
      menu.style.display = 'none';
      menu.classList.remove('active');
    }
  },

  openPhotoContextMenu(clientX, clientY, photoId) {
    let menu = document.getElementById('photoContextMenu');
    if (!menu) {
      menu = document.createElement('div');
      menu.id = 'photoContextMenu';
      menu.className = 'photo-context-menu';
      document.body.appendChild(menu);
    }

    const selCount = this.selectedPhotoIds.size;
    const tStartRaw = (document.getElementById('reportTripStartTime')?.value || this.tripStartTime || '08:30').slice(0, 5);

    menu.innerHTML = `
      <div class="ctx-header">
        <span>Terapkan Waktu</span>
        <span class="badge badge-accent" style="font-size:0.65rem; padding:1px 5px;">${selCount} Foto</span>
      </div>
      <div class="ctx-item" onclick="window.reportBuilder.applyTimeCategoryToSelected('pagi')">
        <div class="ctx-item-left">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#facc15" stroke-width="2.2"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>
          <span>Pagi</span>
        </div>
        <span class="ctx-time-range">${tStartRaw} – 11:00</span>
      </div>
      <div class="ctx-item" onclick="window.reportBuilder.applyTimeCategoryToSelected('siang')">
        <div class="ctx-item-left">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#f59e0b" stroke-width="2.2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>
          <span>Siang</span>
        </div>
        <span class="ctx-time-range">11:00 – 14:00</span>
      </div>
      <div class="ctx-item" onclick="window.reportBuilder.applyTimeCategoryToSelected('sore')">
        <div class="ctx-item-left">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#f97316" stroke-width="2.2"><path d="M17 18a5 5 0 0 0-10 0"/><line x1="12" y1="2" x2="12" y2="9"/><line x1="4.22" y1="10.22" x2="5.64" y2="11.64"/><line x1="1" y1="18" x2="3" y2="18"/><line x1="21" y1="18" x2="23" y2="18"/><line x1="18.36" y1="11.64" x2="19.78" y2="10.22"/><line x1="23" y1="22" x2="1" y2="22"/></svg>
          <span>Sore</span>
        </div>
        <span class="ctx-time-range">14:00 – 18:00</span>
      </div>
      <div class="ctx-item" onclick="window.reportBuilder.applyTimeCategoryToSelected('malam')">
        <div class="ctx-item-left">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#818cf8" stroke-width="2.2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
          <span>Malam</span>
        </div>
        <span class="ctx-time-range">18:00 – 19:00</span>
      </div>
      <div class="ctx-divider"></div>
      <div class="ctx-item" onclick="window.reportBuilder.closeContextMenu(); window.reportBuilder.openModal('${photoId}')">
        <div class="ctx-item-left">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
          <span>Edit Foto Ini</span>
        </div>
      </div>
      <div class="ctx-item" onclick="window.reportBuilder.closeContextMenu(); window.openPhotoLightbox('${photoId}', 'report')">
        <div class="ctx-item-left">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <span>Pratinjau Layar Penuh</span>
        </div>
      </div>
      <div class="ctx-item" onclick="window.reportBuilder.closeContextMenu(); window.reportBuilder.clearPhotoSelection()">
        <div class="ctx-item-left">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          <span>Hapus Seleksi (Lepas Centang)</span>
        </div>
      </div>
      <div class="ctx-divider"></div>
      <div class="ctx-item text-danger" onclick="window.reportBuilder.closeContextMenu(); window.reportBuilder.deleteSelectedPhotos()">
        <div class="ctx-item-left" style="color:#f87171;">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#f87171" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
          <span>Hapus Foto Terpilih (${selCount} Foto)</span>
        </div>
      </div>
    `;

    menu.style.display = 'flex';
    menu.classList.add('active');

    const mWidth = menu.offsetWidth || 230;
    const mHeight = menu.offsetHeight || 320;
    let posX = clientX;
    let posY = clientY;

    if (posX + mWidth > window.innerWidth - 10) {
      posX = window.innerWidth - mWidth - 10;
    }
    if (posY + mHeight > window.innerHeight - 10) {
      posY = window.innerHeight - mHeight - 10;
    }
    if (posX < 10) posX = 10;
    if (posY < 10) posY = 10;

    menu.style.left = `${posX}px`;
    menu.style.top = `${posY}px`;
  },

  toggleBatchTimeDropdown(e) {
    e.stopPropagation();
    this.closeContextMenu();
    const dropdown = document.getElementById('reportBatchTimeDropdown');
    if (!dropdown) return;
    const isShowing = dropdown.style.display === 'flex';
    if (isShowing) {
      dropdown.style.display = 'none';
      return;
    }

    const selCount = this.selectedPhotoIds.size;
    const countBadge = document.getElementById('batchDropdownCountBadge');
    if (countBadge) countBadge.textContent = `${selCount} Foto`;

    const tStartRaw = (document.getElementById('reportTripStartTime')?.value || this.tripStartTime || '08:30').slice(0, 5);
    const pagiRange = document.getElementById('batchRangePagi');
    if (pagiRange) pagiRange.textContent = `${tStartRaw} – 11:00`;

    dropdown.style.position = 'fixed';
    dropdown.style.zIndex = '9990';
    dropdown.style.display = 'flex';

    const triggerBtn = document.getElementById('btnReportBatchTimeTrigger') || e.currentTarget;
    if (triggerBtn && typeof triggerBtn.getBoundingClientRect === 'function') {
      const rect = triggerBtn.getBoundingClientRect();
      const dWidth = dropdown.offsetWidth || 230;
      const dHeight = dropdown.offsetHeight || 195;

      let left = rect.left;
      if (left + dWidth > window.innerWidth - 10) {
        left = window.innerWidth - dWidth - 10;
      }
      if (left < 10) left = 10;

      let top = rect.bottom + 4;
      if (top + dHeight > window.innerHeight - 10 && rect.top - dHeight - 4 >= 10) {
        top = rect.top - dHeight - 4;
      }

      dropdown.style.left = `${left}px`;
      dropdown.style.top = `${top}px`;
    }
  },

  applyTimeCategoryToSelected(category) {
    this.closeContextMenu();
    const batchDropdown = document.getElementById('reportBatchTimeDropdown');
    if (batchDropdown) batchDropdown.style.display = 'none';

    if (this.selectedPhotoIds.size === 0) {
      this.showToast('Pilih minimal satu foto terlebih dahulu untuk menerapkan waktu.', 'warning');
      return;
    }

    const targetPhotos = this.photos.filter(p => this.selectedPhotoIds.has(p.id));
    if (targetPhotos.length === 0) return;

    const N = targetPhotos.length;
    let startSec, endSec, categoryName;

    const tStartInput = (document.getElementById('reportTripStartTime')?.value || this.tripStartTime || '08:30:00').trim();
    let userStartSec = 8 * 3600 + 30 * 60;
    if (tStartInput) {
      const parts = tStartInput.split(':').map(Number);
      if (!isNaN(parts[0])) {
        userStartSec = parts[0] * 3600 + (parts[1] || 0) * 60 + (parts[2] || 0);
      }
    }

    const SEC_11_AM = 11 * 3600;
    const SEC_14_PM = 14 * 3600;
    const SEC_18_PM = 18 * 3600;
    const SEC_19_PM = 19 * 3600;

    switch (category) {
      case 'pagi':
        categoryName = 'Pagi';
        startSec = (userStartSec >= SEC_11_AM - 120) ? (8 * 3600 + 30 * 60) : Math.max(6 * 3600, userStartSec);
        endSec = SEC_11_AM - 15;
        break;
      case 'siang':
        categoryName = 'Siang';
        startSec = SEC_11_AM + 15;
        endSec = SEC_14_PM - 15;
        break;
      case 'sore':
        categoryName = 'Sore';
        startSec = SEC_14_PM + 15;
        endSec = SEC_18_PM - 15;
        break;
      case 'malam':
        categoryName = 'Malam';
        startSec = SEC_18_PM + 15;
        endSec = SEC_19_PM;
        break;
      default:
        return;
    }

    const assignedTimes = this.generateNonCollidingTimes(startSec, endSec, N);

    targetPhotos.forEach((photo, idx) => {
      const time24 = assignedTimes[idx];
      const currentTs = photo.timeStr || photo.time_str || '';
      const parsed = parseIndonesianTimestamp(currentTs);
      const isoDate = parsed.isoDate || this.getSurveyIsoDate() || new Date().toISOString().slice(0, 10);
      const tz = parsed.timezone || 'WIB';

      const formatted = formatIndonesianTimestamp(isoDate, time24, tz);
      photo.timeStr = formatted;
      photo.time_str = formatted;
    });

    this.renderPhotos();
    if (typeof this.evaluateRealtimeAudit === 'function') {
      this.evaluateRealtimeAudit();
    }

    const firstTimeHms = assignedTimes[0].slice(0, 5);
    const lastTimeHms = assignedTimes[N - 1].slice(0, 5);
    const rangeSummary = N > 1 ? ` (${firstTimeHms} – ${lastTimeHms} WIB)` : ` (${firstTimeHms} WIB)`;
    this.showToast(`Berhasil menerapkan waktu ${categoryName}${rangeSummary} untuk ${N} foto terpilih.`, 'success');
  },

  generateNonCollidingTimes(startSec, endSec, N) {
    if (N <= 0) return [];
    const span = Math.max(30, endSec - startSec);

    if (N === 1) {
      const midSec = startSec + Math.round(span * (0.28 + Math.random() * 0.44));
      return [this.secondsToHms(midSec)];
    }

    const weights = [];
    for (let i = 0; i < N; i++) {
      weights.push(0.6 + Math.random() * 1.4);
    }
    const sumWeights = weights.reduce((a, b) => a + b, 0);

    const marginStart = Math.min(60, Math.floor(span * 0.04));
    const marginEnd = Math.min(60, Math.floor(span * 0.04));
    const usableSpan = span - marginStart - marginEnd;

    let currentSec = startSec + marginStart;
    const times = [];

    for (let i = 0; i < N; i++) {
      const step = Math.max(15, Math.round((weights[i] / sumWeights) * usableSpan));
      currentSec += step;
      if (i > 0 && currentSec <= times[i - 1].rawSec) {
        currentSec = times[i - 1].rawSec + Math.floor(15 + Math.random() * 25);
      }
      const maxAllowed = endSec - (N - 1 - i) * 10;
      const finalSec = Math.min(maxAllowed, currentSec);
      times.push({ rawSec: finalSec, hms: this.secondsToHms(finalSec) });
    }

    return times.map(t => t.hms);
  },

  secondsToHms(totalSec) {
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = Math.floor(totalSec % 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  },

  renderPhotosSelectionState() {
    this.photos.forEach(p => {
      const card = document.getElementById(`reportPhotoCard_${p.id}`);
      const chk = document.getElementById(`reportChk_${p.id}`);
      const tableCell = document.getElementById(`reportTableCell_${p.id}`);
      const tableChk = document.getElementById(`tableChk_${p.id}`);
      const isSel = this.selectedPhotoIds.has(p.id);
      if (card) card.classList.toggle('selected', isSel);
      if (chk) chk.checked = isSel;
      if (tableCell) tableCell.classList.toggle('selected', isSel);
      if (tableChk) tableChk.checked = isSel;
    });
  },

  updateBatchBar() {
    const selCount = this.selectedPhotoIds.size;
    const totalCount = this.photos.length;

    const badge = document.getElementById('reportSelectedCountBadge');
    if (badge) badge.textContent = `${selCount} Dipilih`;

    const allChk = document.getElementById('reportSelectAllCheckbox');
    if (allChk) {
      allChk.checked = (totalCount > 0 && selCount === totalCount);
      allChk.indeterminate = (selCount > 0 && selCount < totalCount);
    }

    const clearSelBtn = document.getElementById('btnReportClearSelection');
    if (clearSelBtn) clearSelBtn.style.display = selCount > 0 ? 'inline-flex' : 'none';

    const delBtn = document.getElementById('btnReportDeleteSelected');
    const delCount = document.getElementById('reportDeleteSelectedCount');
    if (delBtn) delBtn.style.display = selCount > 0 ? 'inline-flex' : 'none';
    if (delCount) delCount.textContent = selCount;

    const dlSelBtn = document.getElementById('btnBatchDownloadPhotos');
    const dlSelCount = document.getElementById('reportDownloadSelectedCount');
    if (dlSelBtn) dlSelBtn.style.display = selCount > 0 ? 'inline-flex' : 'none';
    if (dlSelCount) dlSelCount.textContent = selCount;

    const stampCtaText = document.getElementById('btnDownloadStampedPhotosText');
    if (stampCtaText && !this.isExportingPhotos) {
      if (totalCount === 1) {
        stampCtaText.textContent = 'Download Foto Stempel (.jpg)';
      } else if (totalCount > 1) {
        stampCtaText.textContent = `Download ${totalCount} Foto Stempel (.zip)`;
      } else {
        stampCtaText.textContent = 'Download Foto Stempel';
      }
    }

    const applyAllCount = document.getElementById('reportQuickApplyAllCount');
    if (applyAllCount) applyAllCount.textContent = totalCount;

    const applySelCount = document.getElementById('reportQuickSelectedCount');
    if (applySelCount) applySelCount.textContent = selCount;

    const floatingBar = document.getElementById('floatingSelectionBar');
    if (floatingBar) {
      floatingBar.classList.toggle('visible', selCount > 0);
      const floatingBadge = document.getElementById('floatingSelectedCountBadge');
      if (floatingBadge) floatingBadge.textContent = `${selCount} Dipilih`;
    }
  },

  deleteSelectedPhotos() {
    if (this.selectedPhotoIds.size === 0) return;
    const count = this.selectedPhotoIds.size;
    if (!confirm(`Hapus ${count} foto yang dipilih dari laporan?`)) return;

    this.selectedPhotoIds.forEach(id => this.imageCache.delete(id));
    this.photos = this.photos.filter(p => !this.selectedPhotoIds.has(p.id));
    this.selectedPhotoIds.clear();
    this.lastSelectedPhotoIndex = null;
    if (this.studioMode === 'stamp' && this.photos.length > 0 && !this.lockedSegments.photos) {
      this.autoGenerateAllTimestamps(true);
    } else {
      this.renderPhotos();
      this.updateSummaryBadge();
    }
    this.showToast(`${count} foto berhasil dihapus.`, 'info');
  },

  batchSetKeepOriginal(keep) {
    const targets = this.selectedPhotoIds.size > 0
      ? this.photos.filter(p => this.selectedPhotoIds.has(p.id))
      : this.photos;

    if (targets.length === 0) return;
    targets.forEach(p => {
      p.alreadyStamped = keep;
      p.is_original = keep;
      p.keep_original = keep;
      if (keep && p.originalDataUrl) {
        p.dataUrl = p.originalDataUrl;
        p.is_cropped = false;
        this.imageCache.delete(p.id);
      }
    });
    this.renderPhotos();
    this.updateSummaryBadge();
  },

  toggleSingleKeepOriginal(photoId) {
    const p = this.photos.find(item => item.id === photoId);
    if (!p) return;
    const newState = !p.is_original;
    p.alreadyStamped = newState;
    p.is_original = newState;
    p.keep_original = newState;
    if (newState && p.originalDataUrl) {
      p.dataUrl = p.originalDataUrl;
      p.is_cropped = false;
      this.imageCache.delete(p.id);
    }
    this.renderPhotos();
    this.updateSummaryBadge();
  },

  jitterPhotosTime() {
    if (this.photos.length === 0) return;
    const targets = this.selectedPhotoIds.size > 0
      ? this.photos.filter(p => this.selectedPhotoIds.has(p.id))
      : this.photos;

    targets.forEach((p) => {
      if (p.timeStr) {
        p.timeStr = applyTimeJitter(p.timeStr, -35, 45);
      }
    });
    this.renderPhotos();
    this.updateSummaryBadge();
  },

  jitterPhotosGps() {
    if (this.photos.length === 0) return;
    const targets = this.selectedPhotoIds.size > 0
      ? this.photos.filter(p => this.selectedPhotoIds.has(p.id))
      : this.photos;

    targets.forEach((p) => {
      const baseCoords = this.getVillageCoordinates(p.desa, p.kabupaten);
      const jittered = applyGpsJitter(baseCoords.lat, baseCoords.lon, 5, 2000);
      p.lat = jittered.lat;
      p.lon = jittered.lon;
    });
    this.renderPhotos();
    this.updateSummaryBadge();
  },

  removePhoto(photoId) {
    this.imageCache.delete(photoId);
    this.photos = this.photos.filter(p => p.id !== photoId);
    this.selectedPhotoIds.delete(photoId);
    if (this.studioMode === 'stamp' && this.photos.length > 0 && !this.lockedSegments.photos) {
      this.autoGenerateAllTimestamps(true);
    } else {
      this.renderPhotos();
      this.updateSummaryBadge();
    }
  },

  setPhotoViewMode(mode) {
    this.photoViewMode = (mode === 'grid') ? 'grid' : 'table';
    const btnTable = document.getElementById('btnViewModeTable');
    const btnGrid = document.getElementById('btnViewModeGrid');
    const tableWrap = document.getElementById('reportPhotosTableView');
    const gridWrap = document.getElementById('reportPhotosGrid');

    if (btnTable) {
      btnTable.className = (this.photoViewMode === 'table') ? 'btn btn-xs btn-active' : 'btn btn-xs btn-ghost';
    }
    if (btnGrid) {
      btnGrid.className = (this.photoViewMode === 'grid') ? 'btn btn-xs btn-active' : 'btn btn-xs btn-ghost';
    }
    if (tableWrap) {
      tableWrap.style.display = (this.photoViewMode === 'table') ? 'block' : 'none';
    }
    if (gridWrap) {
      gridWrap.style.display = (this.photoViewMode === 'grid') ? 'grid' : 'none';
    }
    this.renderPhotos();
  },

  handlePhotoDragStart(event, photoId, index, boxId = null) {
    this.draggedPhotoIndex = index;
    this.draggedPhotoId = photoId;
    this.draggedFromBoxId = boxId || null;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', String(index));
      event.dataTransfer.setData('application/x-pamsimas-photo-id', String(photoId));
    }
    const target = event.currentTarget;
    if (target) {
      setTimeout(() => target.classList.add('dragging-photo'), 0);
    }
  },

  handlePhotoDragOver(event) {
    event.preventDefault();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = 'move';
    }
  },

  handlePhotoDragEnter(event, index) {
    event.preventDefault();
    const cell = event.currentTarget;
    if (cell && this.draggedPhotoIndex !== null && this.draggedPhotoIndex !== index) {
      cell.classList.add('drag-target-over');
    }
  },

  handlePhotoDragLeave(event) {
    const cell = event.currentTarget;
    if (cell) {
      cell.classList.remove('drag-target-over');
    }
  },

  handlePhotoDrop(event, targetIndex, targetBoxId = null) {
    event.preventDefault();
    if (targetBoxId) event.stopPropagation();

    const files = event.dataTransfer?.files;
    if (files && files.length > 0 && targetBoxId) {
      this.cleanupDragClasses();
      this.handlePhotoFiles(Array.from(files), targetBoxId);
      this.draggedPhotoIndex = null;
      this.draggedPhotoId = null;
      this.draggedFromBoxId = null;
      return;
    }

    const fromIndex = (this.draggedPhotoIndex !== null)
      ? this.draggedPhotoIndex
      : parseInt(event.dataTransfer.getData('text/plain'), 10);

    const draggedId = this.draggedPhotoId || event.dataTransfer?.getData('application/x-pamsimas-photo-id');
    this.cleanupDragClasses();

    let didMoveOrReorder = false;
    if (targetBoxId && draggedId && this.draggedFromBoxId && this.draggedFromBoxId !== targetBoxId) {
      const moveIds = this.selectedPhotoIds.has(draggedId) ? Array.from(this.selectedPhotoIds) : [draggedId];
      this.movePhotosToStampBox(moveIds, targetBoxId);
      didMoveOrReorder = true;
    } else if (!isNaN(fromIndex) && fromIndex !== null && fromIndex !== targetIndex) {
      this.reorderPhotos(fromIndex, targetIndex);
      didMoveOrReorder = true;
    }
    if ((didMoveOrReorder || (draggedId && this.selectedPhotoIds.has(draggedId))) && this.selectedPhotoIds.size > 0) {
      this.clearPhotoSelection();
    }
    this.draggedPhotoIndex = null;
    this.draggedPhotoId = null;
    this.draggedFromBoxId = null;
  },

  handlePhotoDragEnd() {
    this.cleanupDragClasses();
    this.draggedPhotoIndex = null;
    this.draggedPhotoId = null;
    this.draggedFromBoxId = null;
  },

  cleanupDragClasses() {
    document.querySelectorAll('.dragging-photo').forEach(el => el.classList.remove('dragging-photo'));
    document.querySelectorAll('.drag-target-over').forEach(el => el.classList.remove('drag-target-over'));
    document.querySelectorAll('.stamp-box-drag-over').forEach(el => el.classList.remove('stamp-box-drag-over'));
  },

  triggerStampBoxUpload(boxId) {
    const inp = document.getElementById(`sboxFileInput_${boxId}`);
    if (inp) inp.click();
  },

  handleStampBoxFileInput(boxId, event) {
    const files = event.target?.files ? Array.from(event.target.files) : [];
    if (files.length > 0) {
      this.handlePhotoFiles(files, boxId);
    }
    if (event.target) event.target.value = '';
  },

  handleStampBoxDragOver(event, boxId) {
    event.preventDefault();
    event.stopPropagation();
    const boxEl = document.getElementById(`stampBox_${boxId}`);
    if (boxEl) boxEl.classList.add('stamp-box-drag-over');
  },

  handleStampBoxDragLeave(event, boxId) {
    const boxEl = document.getElementById(`stampBox_${boxId}`);
    if (boxEl && !boxEl.contains(event.relatedTarget)) {
      boxEl.classList.remove('stamp-box-drag-over');
    }
  },

  handleStampBoxDrop(event, targetBoxId) {
    event.preventDefault();
    event.stopPropagation();
    this.cleanupDragClasses();

    const files = event.dataTransfer?.files;
    if (files && files.length > 0) {
      this.handlePhotoFiles(Array.from(files), targetBoxId);
      return;
    }

    const draggedId = this.draggedPhotoId || event.dataTransfer?.getData('application/x-pamsimas-photo-id');
    if (draggedId) {
      const moveIds = this.selectedPhotoIds.has(draggedId) ? Array.from(this.selectedPhotoIds) : [draggedId];
      this.movePhotosToStampBox(moveIds, targetBoxId);
      if (this.selectedPhotoIds.size > 0) {
        this.clearPhotoSelection();
      }
    }
    this.draggedPhotoIndex = null;
    this.draggedPhotoId = null;
    this.draggedFromBoxId = null;
  },

  selectAllInStampBox(boxId) {
    const boxPhotos = this.photos.filter(p => p.stampBoxId === boxId);
    if (boxPhotos.length === 0) return;
    const allSelected = boxPhotos.every(p => this.selectedPhotoIds.has(p.id));
    boxPhotos.forEach(p => {
      if (allSelected) {
        this.selectedPhotoIds.delete(p.id);
      } else {
        this.selectedPhotoIds.add(p.id);
      }
    });
    this.renderPhotosSelectionState();
    this.updateBatchBar();
  },

  reorderPhotos(fromIndex, toIndex) {
    if (fromIndex < 0 || fromIndex >= this.photos.length || toIndex < 0 || toIndex >= this.photos.length) return;
    const targetPhoto = this.photos[toIndex];
    const [movedItem] = this.photos.splice(fromIndex, 1);
    if (targetPhoto && targetPhoto.desa && targetPhoto.desa.trim()) {
      const targetDesaLower = targetPhoto.desa.trim().toLowerCase();
      const movedDesaLower = (movedItem.desa || '').trim().toLowerCase();
      if (targetDesaLower !== movedDesaLower) {
        movedItem.desa = targetPhoto.desa;
        if (targetPhoto.kecamatan) movedItem.kecamatan = targetPhoto.kecamatan;
        if (targetPhoto.kabupaten) movedItem.kabupaten = targetPhoto.kabupaten;
      }
    }
    this.photos.splice(toIndex, 0, movedItem);

    const validVillages = this.villages.filter(v => v.desa && v.desa.trim());
    if ((this.studioMode === 'stamp' || (this.areAllDatesFilled() && validVillages.length > 0)) && !this.lockedSegments.photos) {
      this.autoGenerateAllTimestamps(true);
    } else {
      this.renderPhotos();
    }
    this.showToast(`Foto #${fromIndex + 1} berhasil dipindahkan ke posisi #${toIndex + 1} tabel dokumen.`, 'info');
  },

  movePhotoStep(index, direction) {
    const target = index + direction;
    if (target >= 0 && target < this.photos.length) {
      this.reorderPhotos(index, target);
    }
  },

  renderTableCellHtml(p, idx, colLabel) {
    const isSelected = this.selectedPhotoIds.has(p.id);
    const isOriginal = !!(p.is_original || p.alreadyStamped);
    const latFormatted = String(p.lat || '').replace('.', ',');
    const lonFormatted = String(p.lon || '').replace('.', ',');

    return `
      <div class="doc-table-cell photo-draggable ${isSelected ? 'selected' : ''}" 
           id="reportTableCell_${p.id}" 
           data-photo-id="${p.id}" 
           data-photo-index="${idx}"
           draggable="true"
           ondragstart="window.reportBuilder.handlePhotoDragStart(event, '${p.id}', ${idx})"
           ondragover="window.reportBuilder.handlePhotoDragOver(event, ${idx})"
           ondragenter="window.reportBuilder.handlePhotoDragEnter(event, ${idx})"
           ondragleave="window.reportBuilder.handlePhotoDragLeave(event, ${idx})"
           ondrop="window.reportBuilder.handlePhotoDrop(event, ${idx})"
           ondragend="window.reportBuilder.handlePhotoDragEnd(event)"
           onclick="window.reportBuilder.handleCardClick(event, '${p.id}', ${idx})"
           oncontextmenu="window.reportBuilder.handleCardContextMenu(event, '${p.id}', ${idx})">
        
        <div class="doc-cell-grip-bar" title="Tarik & seret untuk memindahkan urutan foto di dokumen • Klik kanan untuk opsi waktu">
          <div class="doc-cell-grip-left">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="cursor:grab;"><circle cx="9" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="19" r="1"/></svg>
            <span>Foto #${idx + 1}</span>
            <span class="badge" style="font-size:0.62rem; padding:1px 5px; background:rgba(255,255,255,0.06); color:var(--text-muted);">${colLabel}</span>
          </div>
          <div class="doc-cell-grip-right">
            <button type="button" class="btn btn-ghost btn-xs btn-move-step" onclick="event.stopPropagation(); window.reportBuilder.movePhotoStep(${idx}, -1)" ${idx === 0 ? 'disabled' : ''} title="Geser Maju (posisi #${idx})">
              ▲
            </button>
            <button type="button" class="btn btn-ghost btn-xs btn-move-step" onclick="event.stopPropagation(); window.reportBuilder.movePhotoStep(${idx}, 1)" ${idx === this.photos.length - 1 ? 'disabled' : ''} title="Geser Mundur (posisi #${idx + 2})">
              ▼
            </button>
            <label class="doc-card-checkbox" onclick="window.reportBuilder.handleCheckboxLabelClick(event, '${p.id}', ${idx})" style="display:inline-flex; align-items:center; margin:0 0 0 4px; cursor:pointer;">
              <input type="checkbox" id="tableChk_${p.id}" ${isSelected ? 'checked' : ''} onclick="window.reportBuilder.handleCheckboxClick(event, '${p.id}', ${idx})">
            </label>
          </div>
        </div>

        <div class="doc-cell-media" onclick="window.reportBuilder.handleCardMediaClick(event, '${p.id}', ${idx})">
          <canvas id="reportTableCanvas_${p.id}"></canvas>
          ${isOriginal ? `
            <span class="doc-live-badge badge-raw" style="display:inline-flex; align-items:center; gap:3px; position:absolute; top:6px; right:6px; font-size:0.62rem;">
              Foto Asli
            </span>
          ` : ''}
        </div>

        <div class="doc-cell-caption">
          <div class="doc-cell-caption-title" title="Desa ${this.escapeHtml(p.desa || '-')}, Kec. ${this.escapeHtml(p.kecamatan || '-')}, Kab. ${this.escapeHtml(p.kabupaten || '-')}">
            <span>Desa ${this.escapeHtml(p.desa || 'Belum Diatur')}</span> 
            ${p.kecamatan ? `<span style="color:var(--text-muted); font-size:0.68rem;">(Kec. ${this.escapeHtml(p.kecamatan)})</span>` : ''}
            ${p.kabupaten ? `<span class="badge" style="font-size:0.6rem; padding:1px 4px; margin-left:4px;">Kab. ${this.escapeHtml(p.kabupaten)}</span>` : ''}
          </div>
          <div class="doc-cell-caption-sub" title="${this.escapeHtml(p.timeStr || '-')} • Lat: ${latFormatted}, Lon: ${lonFormatted}">
            <span class="font-mono">${this.escapeHtml(p.timeStr || 'Belum di-generate')}</span>
            ${p.lat ? ` • <span class="font-mono">${latFormatted}, ${lonFormatted}</span>` : ''}
          </div>
          <div class="report-card-footer">
            <div class="report-card-footer-group">
              <button type="button" class="btn btn-secondary btn-xs btn-card-icon" onclick="event.stopPropagation(); window.openPhotoLightbox('${p.id}', 'report')" title="Perbesar Layar Penuh (Lightbox)" aria-label="Preview">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              </button>
              <button type="button" class="btn btn-secondary btn-xs btn-card-icon" onclick="event.stopPropagation(); window.reportBuilder.openModal('${p.id}')" title="Edit Stempel & Waktu" aria-label="Edit">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              </button>
              <button type="button" class="btn ${isOriginal ? 'btn-active' : 'btn-secondary'} btn-xs btn-card-icon" onclick="event.stopPropagation(); window.reportBuilder.toggleSingleKeepOriginal('${p.id}')" title="Ganti Watermark / Asli" aria-label="${isOriginal ? 'Foto Asli' : 'Stempel'}">
                ${isOriginal
                  ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>'
                  : '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 22h14"/><path d="M19.27 13.73A2.5 2.5 0 0 0 17.5 13h-11A2.5 2.5 0 0 0 4 15.5V17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1.5c0-.66-.26-1.3-.73-1.77Z"/><path d="M14 13V8.5C14 7 15 7 15 5a3 3 0 0 0-3-3c-1.66 0-3 1-3 3s1 2 1 3.5V13"/></svg>'}
              </button>
              <button type="button" class="btn btn-secondary btn-xs btn-card-icon" onclick="event.stopPropagation(); window.reportBuilder.downloadStampedPhotos('single', '${p.id}')" title="Unduh foto ini (.jpg)" aria-label="Unduh foto ini">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              </button>
            </div>
            <button type="button" class="btn btn-ghost btn-xs btn-card-icon text-danger" onclick="event.stopPropagation(); window.reportBuilder.removePhoto('${p.id}')" title="Hapus foto ini" aria-label="Hapus foto ini">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          </div>
        </div>
      </div>
    `;
  },

  _getGroupedPhotosForTable() {
    const villageMetaMap = new Map();
    const orderedKeys = [];

    (this.villages || []).forEach(v => {
      const d = (v.desa || '').trim();
      if (!d) return;
      const key = d.toLowerCase();
      if (!villageMetaMap.has(key)) {
        villageMetaMap.set(key, {
          desa: d,
          kecamatan: (v.kecamatan || '').trim(),
          kabupaten: (v.kabupaten || '').trim()
        });
        orderedKeys.push(key);
      }
    });

    const fallbackSingleKey = orderedKeys.length === 1 ? orderedKeys[0] : '';
    const groupsMap = new Map();

    this.photos.forEach((p, idx) => {
      let pDesa = (p.desa || '').trim();
      if (!pDesa && fallbackSingleKey) {
        pDesa = villageMetaMap.get(fallbackSingleKey).desa;
      }
      const key = pDesa ? pDesa.toLowerCase() : '__umum__';
      if (!groupsMap.has(key)) {
        groupsMap.set(key, []);
        if (!orderedKeys.includes(key)) {
          orderedKeys.push(key);
        }
        if (key !== '__umum__' && !villageMetaMap.has(key)) {
          villageMetaMap.set(key, {
            desa: pDesa,
            kecamatan: (p.kecamatan || '').trim(),
            kabupaten: (p.kabupaten || '').trim()
          });
        }
      }
      groupsMap.get(key).push({ p, idx });
    });

    return orderedKeys
      .filter(k => groupsMap.has(k) && groupsMap.get(k).length > 0)
      .map(k => ({
        key: k,
        meta: villageMetaMap.get(k) || { desa: '', kecamatan: '', kabupaten: '' },
        items: groupsMap.get(k)
      }));
  },

  _renderGridCardHtml(p, idx, { boxId = null } = {}) {
    const isSelected = this.selectedPhotoIds.has(p.id);
    const isOriginal = !!(p.is_original || p.alreadyStamped);
    const isCropped = !!p.is_cropped;
    const latFormatted = String(p.lat || '').replace('.', ',');
    const lonFormatted = String(p.lon || '').replace('.', ',');
    const boxArg = boxId ? `'${boxId}'` : 'null';

    return `
      <div class="report-photo-card photo-draggable ${isSelected ? 'selected' : ''} ${isOriginal ? 'keep-original' : ''}" 
           id="reportPhotoCard_${p.id}" 
           data-photo-id="${p.id}" 
           data-photo-index="${idx}" 
           data-box-id="${boxId || ''}"
           draggable="true"
           ondragstart="window.reportBuilder.handlePhotoDragStart(event, '${p.id}', ${idx}, ${boxArg})"
           ondragover="window.reportBuilder.handlePhotoDragOver(event, ${idx})"
           ondragenter="window.reportBuilder.handlePhotoDragEnter(event, ${idx})"
           ondragleave="window.reportBuilder.handlePhotoDragLeave(event, ${idx})"
           ondrop="window.reportBuilder.handlePhotoDrop(event, ${idx}, ${boxArg})"
           ondragend="window.reportBuilder.handlePhotoDragEnd(event)"
           onclick="window.reportBuilder.handleCardClick(event, '${p.id}', ${idx})" 
           oncontextmenu="window.reportBuilder.handleCardContextMenu(event, '${p.id}', ${idx})">
        <div class="report-card-media" onclick="window.reportBuilder.handleCardMediaClick(event, '${p.id}', ${idx})">
          <label class="doc-card-checkbox" onclick="window.reportBuilder.handleCheckboxLabelClick(event, '${p.id}', ${idx})" style="position:absolute; top:8px; left:8px; z-index:5; background:rgba(15,23,42,0.85); backdrop-filter:blur(4px); padding:2px 7px; border-radius:4px; display:flex; align-items:center; gap:5px; cursor:pointer;">
            <input type="checkbox" id="reportChk_${p.id}" ${isSelected ? 'checked' : ''} onclick="window.reportBuilder.handleCheckboxClick(event, '${p.id}', ${idx})">
            <span class="font-mono" style="font-size:0.68rem; color:#38bdf8; font-weight:700;">#${idx + 1}</span>
          </label>

          <button type="button" class="report-card-zoom-btn" onclick="event.stopPropagation(); window.openPhotoLightbox('${p.id}', 'report')" title="Perbesar Layar Penuh (Lightbox)">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          </button>

          <canvas id="reportCardCanvas_${p.id}" style="width:100%; height:100%; object-fit:cover;"></canvas>

          <span class="doc-live-badge ${isOriginal ? 'badge-raw' : ''}" style="display:inline-flex; align-items:center; gap:4px;">
            ${isOriginal ? '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg> Foto Asli' : (isCropped ? '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg> Disesuaikan' : 'Watermark')}
          </span>
        </div>

        <div class="report-card-body">
          <div class="report-card-meta">
            <div class="text-truncate report-card-filename" title="${this.escapeHtml(p.filename)}">
              ${this.escapeHtml(p.filename)}
            </div>
            <div class="text-truncate report-card-location" title="${p.desa || 'Desa'}, ${p.kecamatan || 'Kecamatan'}">
              <span>${p.desa ? 'Desa ' + this.escapeHtml(p.desa) : 'Desa Belum Diatur'} ${p.kecamatan ? '(' + this.escapeHtml(p.kecamatan) + ')' : ''}</span>
            </div>
            <div class="font-mono text-truncate report-card-time" title="${this.escapeHtml(p.timeStr || '-')}">
              <span>${this.escapeHtml(p.timeStr || 'Belum di-generate')}</span>
            </div>
            <div class="font-mono text-truncate report-card-coords" title="Lat: ${latFormatted}, Lon: ${lonFormatted}">
              <span>${p.lat ? latFormatted + ', ' + lonFormatted : 'Koordinat menyusul'}</span>
            </div>
          </div>

          <div class="report-card-footer">
            <div class="report-card-footer-group">
              <button type="button" class="btn btn-secondary btn-xs btn-card-icon" onclick="event.stopPropagation(); window.openPhotoLightbox('${p.id}', 'report')" title="Pratinjau Foto Layar Penuh" aria-label="Preview">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>
              </button>
              <button type="button" class="btn btn-secondary btn-xs btn-card-icon" onclick="event.stopPropagation(); window.reportBuilder.openModal('${p.id}')" title="Edit Stempel & Potong Manual" aria-label="Edit">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
              </button>
              <button type="button" class="btn btn-ghost btn-xs btn-card-icon btn-move-step" onclick="event.stopPropagation(); window.reportBuilder.movePhotoStep(${idx}, -1)" ${idx === 0 ? 'disabled' : ''} title="Geser Maju" aria-label="Geser Maju">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>
              </button>
              <button type="button" class="btn btn-ghost btn-xs btn-card-icon btn-move-step" onclick="event.stopPropagation(); window.reportBuilder.movePhotoStep(${idx}, 1)" ${idx === this.photos.length - 1 ? 'disabled' : ''} title="Geser Mundur" aria-label="Geser Mundur">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>
              </button>
            </div>
            <div class="report-card-footer-group">
              <button type="button" class="btn ${isOriginal ? 'btn-active' : 'btn-secondary'} btn-xs btn-card-icon" onclick="event.stopPropagation(); window.reportBuilder.toggleSingleKeepOriginal('${p.id}')" title="${isOriginal ? 'Klik untuk memasang stempel' : 'Gunakan foto asli unedited'}" aria-label="${isOriginal ? 'Foto Asli' : 'Stempel'}">
                ${isOriginal
                  ? '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>'
                  : '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 22h14"/><path d="M19.27 13.73A2.5 2.5 0 0 0 17.5 13h-11A2.5 2.5 0 0 0 4 15.5V17a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1.5c0-.66-.26-1.3-.73-1.77Z"/><path d="M14 13V8.5C14 7 15 7 15 5a3 3 0 0 0-3-3c-1.66 0-3 1-3 3s1 2 1 3.5V13"/></svg>'}
              </button>
              <button type="button" class="btn btn-secondary btn-xs btn-card-icon" onclick="event.stopPropagation(); window.reportBuilder.downloadStampedPhotos('single', '${p.id}')" title="Unduh foto ini (.jpg)" aria-label="Unduh foto ini">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
              </button>
              <button type="button" class="btn btn-ghost btn-xs btn-card-icon text-danger" onclick="event.stopPropagation(); window.reportBuilder.removePhoto('${p.id}')" title="Hapus foto ini" aria-label="Hapus foto ini">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            </div>
          </div>
        </div>
      </div>
    `;
  },

  renderStampBoxes() {
    const container = document.getElementById('stampBoxesContainer');
    if (!container) return;

    if (!this.stampBoxes || this.stampBoxes.length === 0) {
      this.stampBoxes = [{ id: 'sbox_1', desa: '', kecamatan: '', kabupaten: '', dusun: '', lat: '', lon: '', customAddress: '' }];
    }

    if (this.photos.length === 0 || !this.stampBoxScheduleSummary || this.stampBoxScheduleSummary.size === 0) {
      if (typeof this.computeStampBoxScheduleSummary === 'function') {
        this.computeStampBoxScheduleSummary();
      }
    }

    container.classList.toggle('single-box', this.stampBoxes.length === 1);

    const fallbackBoxId = this.stampBoxes[0].id;
    const validBoxIds = new Set(this.stampBoxes.map(b => b.id));

    container.innerHTML = this.stampBoxes.map((box, bIdx) => {
      const boxItems = [];
      this.photos.forEach((p, idx) => {
        const pBoxId = (p.stampBoxId && validBoxIds.has(p.stampBoxId)) ? p.stampBoxId : fallbackBoxId;
        if (pBoxId === box.id) {
          boxItems.push({ p, idx });
        }
      });

      const badgeText = typeof this.formatStampBoxBadgeText === 'function'
        ? this.formatStampBoxBadgeText(box.id)
        : `${boxItems.length} Foto`;

      return `
        <div class="stamp-location-box"
             id="stampBox_${box.id}"
             ondragover="window.reportBuilder.handleStampBoxDragOver(event, '${box.id}')"
             ondragleave="window.reportBuilder.handleStampBoxDragLeave(event, '${box.id}')"
             ondrop="window.reportBuilder.handleStampBoxDrop(event, '${box.id}')">
          <div class="stamp-box-header">
            <div class="stamp-box-header-left">
              <span class="stamp-box-index">Kotak #${bIdx + 1}</span>
              <span class="stamp-box-schedule-badge" id="stampBoxBadge_${box.id}">${this.escapeHtml(badgeText)}</span>
            </div>
            <div class="stamp-box-header-actions">
              <button type="button" class="btn btn-secondary btn-xs" onclick="window.reportBuilder.openStampBoxMapPicker('${box.id}')" title="Pilih titik lokasi di peta untuk kotak ini">
                <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
                Peta
              </button>
              ${boxItems.length > 0 ? `
                <button type="button" class="btn btn-ghost btn-xs" onclick="window.reportBuilder.selectAllInStampBox('${box.id}')" title="Pilih / lepas centang semua foto di kotak ini">
                  Pilih Kotak
                </button>
              ` : ''}
              ${this.stampBoxes.length > 1 ? `
                <button type="button" class="btn btn-ghost btn-xs text-danger" onclick="window.reportBuilder.removeStampBox('${box.id}')" title="Hapus kotak lokasi ini">
                  &times;
                </button>
              ` : ''}
            </div>
          </div>

          <div class="stamp-box-fields">
            <div class="stamp-box-field">
              <label>Desa / Kelurahan</label>
              <input type="text" id="sboxDesa_${box.id}" class="form-input form-input-sm" value="${this.escapeHtml(box.desa)}" placeholder="Pilih atau ketik desa..." autocomplete="off" oninput="window.reportBuilder.onStampBoxFieldInput('${box.id}', 'desa', this.value)">
            </div>
            <div class="stamp-box-field">
              <label>Kecamatan</label>
              <input type="text" id="sboxKec_${box.id}" class="form-input form-input-sm" value="${this.escapeHtml(box.kecamatan)}" placeholder="Kecamatan..." autocomplete="off" oninput="window.reportBuilder.onStampBoxFieldInput('${box.id}', 'kecamatan', this.value)">
            </div>
            <div class="stamp-box-field">
              <label>Kabupaten / Kota</label>
              <input type="text" id="sboxKab_${box.id}" class="form-input form-input-sm" value="${this.escapeHtml(box.kabupaten)}" placeholder="Kabupaten..." autocomplete="off" oninput="window.reportBuilder.onStampBoxFieldInput('${box.id}', 'kabupaten', this.value)">
            </div>
          </div>

          <input type="file" id="sboxFileInput_${box.id}" accept="image/*" multiple style="display:none;" onchange="window.reportBuilder.handleStampBoxFileInput('${box.id}', event)">
          <div class="stamp-box-dropzone" onclick="window.reportBuilder.triggerStampBoxUpload('${box.id}')" title="Klik atau seret foto ke kotak ini">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
            <span>${boxItems.length > 0 ? 'Tambah / seret foto lain ke kotak ini' : 'Pilih atau seret foto ke kotak ini'}</span>
          </div>

          ${boxItems.length > 0 ? `
            <div class="stamp-box-photos-grid">
              ${boxItems.map(item => this._renderGridCardHtml(item.p, item.idx, { boxId: box.id })).join('')}
            </div>
          ` : `
            <div class="stamp-box-empty-hint">Belum ada foto di kotak ini — seret file gambar atau kartu foto dari kotak lain ke sini</div>
          `}
        </div>
      `;
    }).join('');

    if (typeof this.initStampBoxAutocompletes === 'function') {
      this.initStampBoxAutocompletes();
    }
    this.photos.forEach(p => {
      this.renderCardStamp(p.id);
    });
  },

  renderPhotos() {
    const gridEl = document.getElementById('reportPhotosGrid');
    const tableWrap = document.getElementById('reportPhotosTableView');
    const tableContainer = document.getElementById('reportPhotosTableContainer');
    const badgeEl = document.getElementById('reportPhotosCountBadge');
    if (badgeEl) badgeEl.textContent = `${this.photos.length} Foto`;

    const docTitleEl = document.getElementById('simulatedDocPhotoTitle');
    if (docTitleEl) {
      docTitleEl.textContent = `Monitoring Kegiatan Pamsimas TA ${this.tahun || '2026'}`;
    }

    if (this.studioMode === 'stamp') {
      if (gridEl) {
        gridEl.innerHTML = '';
        gridEl.style.display = 'none';
      }
      if (tableWrap) tableWrap.style.display = 'none';
      if (tableContainer) tableContainer.innerHTML = '';
      const batchBar = document.getElementById('reportBatchBar');
      if (batchBar) batchBar.style.display = this.photos.length > 0 ? 'flex' : 'none';
      this.renderStampBoxes();
      this.updateBatchBar();
      return;
    }

    if (!gridEl && !tableWrap) return;

    if (this.photos.length === 0) {
      if (gridEl) {
        gridEl.innerHTML = '';
        gridEl.style.display = 'none';
      }
      if (tableWrap) tableWrap.style.display = 'none';
      if (tableContainer) tableContainer.innerHTML = '';
      const batchBar = document.getElementById('reportBatchBar');
      if (batchBar) batchBar.style.display = 'none';
      this.updateBatchBar();
      return;
    }

    const batchBar = document.getElementById('reportBatchBar');
    if (batchBar) batchBar.style.display = 'flex';

    const isTable = (this.photoViewMode === 'table');
    if (tableWrap) tableWrap.style.display = isTable ? 'block' : 'none';
    if (gridEl) gridEl.style.display = isTable ? 'none' : 'grid';

    if (isTable) {
      if (gridEl) gridEl.innerHTML = '';
      if (tableContainer) {
        const groups = this._getGroupedPhotosForTable();
        const tahunLabel = this.tahun || '2026';
        const defaultKab = (this.kabupatens && this.kabupatens.length > 0)
          ? this.kabupatens[0]
          : (this.kabupaten ? this.kabupaten.split(',')[0].trim() : 'Magelang');

        let tableHtml = '';
        for (const group of groups) {
          const items = group.items;
          const numRows = Math.ceil(items.length / 2);
          let rowsHtml = '';

          for (let r = 0; r < numRows; r++) {
            const item1 = items[r * 2];
            const item2 = items[r * 2 + 1];
            rowsHtml += `
              <div class="doc-table-row">
                ${this.renderTableCellHtml(item1.p, item1.idx, 'Kolom Kiri')}
                ${item2 ? this.renderTableCellHtml(item2.p, item2.idx, 'Kolom Kanan') : `
                  <div class="doc-table-cell-empty">
                    <span>(Akhir Baris Tabel Desa)</span>
                  </div>
                `}
              </div>
            `;
          }

          if (group.key !== '__umum__') {
            const capDesa = group.meta.desa || items[0].p.desa || '';
            const capKec = group.meta.kecamatan || (items.find(it => it.p.kecamatan)?.p.kecamatan) || '';
            const rawKab = group.meta.kabupaten || (items.find(it => it.p.kabupaten)?.p.kabupaten) || defaultKab || 'Magelang';
            const cleanKab = rawKab.replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
            const capKabFull = /^kota\s+/i.test(rawKab) ? `Kota ${cleanKab}` : `Kabupaten ${cleanKab}`;
            const capProv = (items.find(it => it.p.provinsi)?.p.provinsi) || 'Jawa Tengah';

            const locParts = [`Desa ${capDesa}`];
            if (capKec) locParts.push(`Kecamatan ${capKec}`);
            locParts.push(capKabFull);
            locParts.push(`Provinsi ${capProv}`);

            const capText = `Kegiatan Monitoring dan Evaluasi pada Lokasi Pembangunan Pelaksanaan Pamsimas TA ${tahunLabel} di ${locParts.join(', ')}`;

            tableHtml += `
              <div class="doc-village-table-block" data-village-key="${this.escapeHtml(group.key)}">
                ${rowsHtml}
                <div class="doc-village-table-caption">
                  <span>${this.escapeHtml(capText)}</span>
                  <span class="doc-village-table-caption-meta">${items.length} Foto • Tabel Lampiran Desa ${this.escapeHtml(capDesa)}</span>
                </div>
              </div>
            `;
          } else {
            tableHtml += `
              <div class="doc-village-table-block">
                ${rowsHtml}
              </div>
            `;
          }
        }
        tableContainer.innerHTML = tableHtml;
      }
    } else {
      if (tableContainer) tableContainer.innerHTML = '';
      if (gridEl) {
        gridEl.innerHTML = this.photos.map((p, idx) => this._renderGridCardHtml(p, idx)).join('');
      }
    }

    this.photos.forEach(p => {
      this.renderCardStamp(p.id);
    });

    this.updateBatchBar();
  },

  async renderCardStamp(photoId) {
    const p = this.photos.find(item => item.id === photoId);
    if (!p) return;
    const activeCanvas = (this.photoViewMode === 'table')
      ? document.getElementById(`reportTableCanvas_${photoId}`)
      : document.getElementById(`reportCardCanvas_${photoId}`);
    if (!activeCanvas) return;

    try {
      const imgObj = await this.getImage(p);
      const isOriginal = !!(p.is_original || p.alreadyStamped);
      const meta = {
        time_str: p.timeStr,
        lat: p.lat,
        lon: p.lon,
        desa: p.desa,
        kecamatan: p.kecamatan,
        kabupaten: p.kabupaten || (this.kabupatens.length > 0 ? this.kabupatens[0] : (this.kabupaten ? this.kabupaten.split(',')[0].trim() : 'Magelang')),
        provinsi: p.provinsi || 'Jawa Tengah',
        dusun: p.dusun || '',
        custom_address: p.customAddress || '',
        address_mode: p.address_mode || 'natural',
        font_scale: p.font_scale || 1.0
      };
      renderStampedPhoto(activeCanvas, imgObj, meta, this.showRawGrid || isOriginal);
    } catch (e) {
      console.warn('Gagal merender stempel card laporan:', photoId, e);
    }
  }
};
