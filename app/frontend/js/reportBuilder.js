// =========================================================
// PAMSIMAS STUDIO - REPORT BUILDER CONTROLLER (MONEV WORD GENERATOR)
// =========================================================
import {
  generateSequentialTimestamps,
  generateMultiDayTimeline,
  generateTripSchedule,
  applyGpsJitter,
  applyTimeJitter,
  formatIndonesianTimestamp,
  formatIndonesianDateOnly,
  getNextDayIso,
  setIndonesianHolidays,
  toIndonesianDateText
} from './dateUtils.js';
import { KABUPATEN_COORDS_FRONTEND } from './config.js';
import { Autocomplete, highlightText } from './autocomplete.js';
import { personelManagerMethods } from './personelManager.js';
import { photoGalleryMethods } from './photoGallery.js?v=4.15';
import { photoEditorModalMethods } from './photoEditorModal.js';
import { auditManagerMethods } from './auditManager.js';

export class ReportBuilder {
  constructor() {
    this.kabupaten = '';
    this.kabupatens = [];
    this.tahun = '2026';
    this.sptPrefix = this.getStoredSptPrefix();
    this.sptSuffix = '';
    this.nomorSpt = '';
    this.tanggalSpt = '';
    this.tanggalLaporan = '';
    this.tempatPembuatan = 'Semarang';
    this.includePelaksana = true;
    this.pelaksanaList = [];
    this.personelMaster = [];
    this.personelStorageMeta = {};
    this.editingPersonelName = null;
    this._masterViewList = [];
    this.villageAutocompletes = new Map();
    this.quickAutocompletes = new Map();
    this.stampBoxAutocompletes = new Map();
    this.kabupatenAutocomplete = null;
    this.personelAutocomplete = null;
    this.stampBoxes = [
      {
        id: 'sbox_1',
        desa: '',
        kecamatan: '',
        kabupaten: '',
        dusun: '',
        lat: '',
        lon: '',
        customAddress: ''
      }
    ];
    this.stampBoxScheduleSummary = new Map();
    this.draggedPhotoId = null;
    this.draggedFromBoxId = null;
    this.villages = [
      {
        id: 'v_init',
        desa: '',
        kecamatan: '',
        kabupaten: '',
        notes: '',
        narrative: ''
      }
    ];
    this.photos = [];
    this.selectedPhotoIds = new Set();
    this.lastSelectedPhotoIndex = null;
    this.activePhotoId = null;
    this.showRawGrid = false;
    this.modalShowRaw = false;
    this.imageCache = new Map();
    this.locations = [];
    this.isGenerating = false;
    this.isExportingPhotos = false;
    this.studioMode = 'report';

    this.tripMode = 'single';
    this.tripStartDate = '';
    this.tripEndDate = '';
    this._lastMultiSpanDays = null;
    this.tripStartTime = '09:14:23';
    this.tripEndTime = '15:47:38';

    this.isCropDrawMode = false;
    this.isDrawingCrop = false;
    this.cropStart = null;
    this.activeCropPixels = null;
    this.currentLoadedDocxName = '';

    this.lockedSegments = {
      administrasi: false,
      pelaksana: false,
      villages: false,
      photos: false
    };

    this.photoViewMode = 'table';
    this.draggedPhotoIndex = null;
  }

  findBestMatch(query, candidates, keyExtractor = null) {
    if (!query || !candidates || candidates.length === 0) return null;
    const q = query.trim().toLowerCase();
    if (!q) return null;

    const getText = (item) => {
      if (typeof keyExtractor === 'function') return (keyExtractor(item) || '').trim();
      return (typeof item === 'string' ? item : (item?.name || item?.desa || '')).trim();
    };

    const exact = candidates.find(item => getText(item).toLowerCase() === q);
    if (exact) return exact;

    const starts = candidates.find(item => getText(item).toLowerCase().startsWith(q));
    if (starts) return starts;

    const wordStarts = candidates.find(item => {
      const words = getText(item).toLowerCase().split(/[\s,\.\-_]+/);
      return words.some(w => w.startsWith(q));
    });
    if (wordStarts) return wordStarts;

    const contains = candidates.find(item => getText(item).toLowerCase().includes(q));
    if (contains) return contains;

    return null;
  }

  async init() {
    const noticeEl = document.getElementById('reportSuccessNotice');
    if (noticeEl) noticeEl.style.display = 'none';

    this.initQuickSetupElements();
    this.initTripPanel();
    this.initCropDrawEvents();
    this.bindStaticEvents();
    this.initKabupatenAutocomplete();
    this.initQuickLocationAutocompletes();
    this.renderKabupatenChips();
    await this.fetchLocations();
    await this.fetchPersonel();
    this.renderPelaksanaList();
    this.renderVillages();
    this.renderPhotos();
    this.updateDocumentTitlePreview();
    this.updateSummaryBadge();

    ['administrasi', 'pelaksana', 'villages', 'photos'].forEach(key => {
      this.applySegmentLockUI(key);
    });
  }

  initQuickSetupElements() {
    this.quickPanel = document.getElementById('reportQuickSetupPanel');
    this.quickToggleBtn = document.getElementById('btnToggleReportQuickPanel');
    this.quickToggleText = document.getElementById('reportQuickToggleText');
    this.quickVillageTarget = document.getElementById('reportQuickVillageTarget');
    this.quickDesa = document.getElementById('reportQuickDesa');
    this.quickKec = document.getElementById('reportQuickKec');
    this.quickDusun = document.getElementById('reportQuickDusun');
    this.quickKab = document.getElementById('reportQuickKab');
    this.quickProv = document.getElementById('reportQuickProv');
    this.quickAddressMode = document.getElementById('reportQuickAddressMode');
    this.quickCustomAddress = document.getElementById('reportQuickCustomAddress');
    this.quickDate = document.getElementById('reportQuickDate');
    this.quickEndDate = document.getElementById('reportQuickEndDate');
    this.quickEndDateGroup = document.getElementById('reportQuickEndDateGroup');
    this.quickTime = document.getElementById('reportQuickTime');
    this.quickEndTime = document.getElementById('reportQuickEndTime');
    this.quickEndTimeGroup = document.getElementById('reportQuickEndTimeGroup');
    this.quickTimeMode = document.getElementById('reportQuickTimeMode');
    this.quickLat = document.getElementById('reportQuickLat');
    this.quickLon = document.getElementById('reportQuickLon');
    this.quickFontScale = document.getElementById('reportQuickFontScale');
    this.quickGpsJitter = document.getElementById('reportQuickGpsJitter');

    this.modal = document.getElementById('docEditModal');
    this.modalTitle = document.getElementById('modalPhotoTitle') || document.getElementById('modalTitle');
    this.modalDatePicker = document.getElementById('modalDatePicker');
    this.modalTimePicker = document.getElementById('modalTimePicker');
    this.modalTimeStr = document.getElementById('modalTimeStr');
    this.modalLat = document.getElementById('modalLat');
    this.modalLon = document.getElementById('modalLon');
    this.modalDusun = document.getElementById('modalDusun');
    this.modalDesa = document.getElementById('modalDesa');
    this.modalKecamatan = document.getElementById('modalKecamatan');
    this.modalKabupaten = document.getElementById('modalKabupaten');
    this.modalProvinsi = document.getElementById('modalProvinsi');
    this.modalCustomAddress = document.getElementById('modalCustomAddress');
    this.modalAddressMode = document.getElementById('modalAddressMode');
    this.modalFontScale = document.getElementById('modalFontScale');
    this.modalKeepOriginal = document.getElementById('modalKeepOriginal');
    this.modalPreviewCanvas = document.getElementById('modalPreviewCanvas');
    this.btnToggleModalRaw = document.getElementById('btnToggleModalRaw');

    this.updateQuickVillageTargetOptions();
  }

  showToast(msg, type = 'info', duration = null) {
    if (typeof window.showToast === 'function') {
      window.showToast(msg, type, duration);
    } else {
      alert(msg);
    }
  }

  initTripPanel() {
    const sInput = document.getElementById('reportTripStartDate');
    const eInput = document.getElementById('reportTripEndDate');

    if (sInput) {
      sInput.value = '';
      this.syncDateInputColor(sInput);
    }
    this.tripStartDate = '';

    if (eInput) {
      eInput.value = '';
      this.syncDateInputColor(eInput);
    }
    this.tripEndDate = '';

    this.randomizeWorkHours(false);

    this.setReportTanggalSpt(this.tanggalSpt || '');
    this.setReportTanggalLaporan(this.tanggalLaporan || '', false);

    this.setTripMode('single', false);
    this.onTripDatesChange();
    this.updatePhotoUploadState();
  }

  async fetchLocations() {
    try {
      const res = await fetch('/api/locations');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.holidays) && data.holidays.length > 0) {
          setIndonesianHolidays(data.holidays);
        }
        if (data.success && Array.isArray(data.locations)) {
          this.locations = data.locations;
          this.populateLocationDatalists();
        }
      }
    } catch (e) {
      console.warn('Gagal memuat master lokasi:', e);
    }
  }

  populateLocationDatalists() {
    this.initKabupatenAutocomplete();
    this.initQuickLocationAutocompletes();
    this.initVillageAutocompletes();
    if (this.studioMode === 'stamp') {
      this.initStampBoxAutocompletes();
    }
    if (this.villages && this.villages.length > 0) {
      this.renderVillages();
    }
  }

  setKabupatens(kabs) {
    if (!Array.isArray(kabs)) {
      if (typeof kabs === 'string' && kabs.trim()) {
        kabs = kabs.split(/[,;/]|\s+dan\s+/i).map(s => s.trim()).filter(Boolean);
      } else {
        kabs = [];
      }
    }
    const cleanList = [];
    kabs.forEach(k => {
      const c = (k || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
      if (c && !cleanList.some(item => item.toLowerCase() === c.toLowerCase())) {
        cleanList.push(c);
      }
    });
    this.kabupatens = cleanList;
    this.kabupaten = cleanList.join(', ');
    const hiddenInp = document.getElementById('reportKabupaten');
    if (hiddenInp) hiddenInp.value = this.kabupaten;
    if (this.quickKab && cleanList[0]) this.quickKab.value = cleanList[0];
    this.renderKabupatenChips();
    this.updateMultiKabIndicator();
    this.updateDocumentTitlePreview();
    this.evaluateRealtimeAudit();
    this.renderVillages();
    this.updateQuickVillageTargetOptions();
  }

  addKabupaten(kabName) {
    const c = (kabName || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
    if (!c) return false;
    if (this.kabupatens.some(k => k.toLowerCase() === c.toLowerCase())) return false;
    this.kabupatens.push(c);
    this.kabupaten = this.kabupatens.join(', ');
    const hiddenInp = document.getElementById('reportKabupaten');
    if (hiddenInp) hiddenInp.value = this.kabupaten;
    if (this.quickKab && !this.quickKab.value) this.quickKab.value = c;
    this.renderKabupatenChips();
    this.updateMultiKabIndicator();
    this.updateDocumentTitlePreview();
    this.evaluateRealtimeAudit();
    this.renderVillages();
    this.updateQuickVillageTargetOptions();
    return true;
  }

  removeKabupaten(kabName) {
    if (this.lockedSegments.administrasi) {
      this.showToast('Segmen Data Administrasi sedang terkunci.', 'warning');
      return;
    }
    const c = (kabName || '').trim().toLowerCase();
    this.kabupatens = this.kabupatens.filter(k => k.toLowerCase() !== c);
    this.kabupaten = this.kabupatens.join(', ');
    const hiddenInp = document.getElementById('reportKabupaten');
    if (hiddenInp) hiddenInp.value = this.kabupaten;
    this.renderKabupatenChips();
    this.updateMultiKabIndicator();
    this.updateDocumentTitlePreview();
    this.evaluateRealtimeAudit();
    this.renderVillages();
    this.updateQuickVillageTargetOptions();
  }

  updateMultiKabIndicator() {
    const ind = document.getElementById('multiKabIndicator');
    if (ind) {
      ind.style.display = this.kabupatens.length > 1 ? 'inline-block' : 'none';
      if (this.kabupatens.length > 1) {
        ind.textContent = `${this.kabupatens.length} Kab`;
      }
    }
  }

  renderKabupatenChips() {
    const chipsContainer = document.getElementById('reportKabupatenChips');
    const inputEl = document.getElementById('reportKabupatenInput');
    if (!chipsContainer) return;

    chipsContainer.innerHTML = this.kabupatens.map(k => `
      <span class="kab-chip">
        <span>Kab. ${this.escapeHtml(k)}</span>
        <button type="button" class="chip-remove" onclick="event.stopPropagation(); window.reportBuilder.removeKabupaten('${this.escapeHtml(k)}')" title="Hapus ${this.escapeHtml(k)}">&times;</button>
      </span>
    `).join('');

    if (inputEl) {
      inputEl.placeholder = this.kabupatens.length === 0 ? 'Pilih kabupaten...' : '+ Tambah...';
    }
  }

  renderVillageKabOptions(currentKab) {
    const defaultKab = (currentKab || this.kabupatens[0] || 'Magelang').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
    let kabs = [...this.kabupatens];
    if (defaultKab && !kabs.some(k => k.toLowerCase() === defaultKab.toLowerCase())) {
      kabs.push(defaultKab);
    }
    if (kabs.length === 0) {
      kabs = ['Magelang'];
    }
    return kabs.map(k => `
      <option value="${this.escapeHtml(k)}"${k.toLowerCase() === defaultKab.toLowerCase() ? ' selected' : ''}>Kab. ${this.escapeHtml(k)}</option>
    `).join('');
  }

  getVillageKabupaten(v) {
    if (v && v.kabupaten && v.kabupaten.trim()) {
      return v.kabupaten.replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
    }
    return this.kabupatens[0] || this.kabupaten || 'Magelang';
  }

  initKabupatenAutocomplete() {
    const inputEl = document.getElementById('reportKabupatenInput') || document.getElementById('reportKabupaten');
    if (!inputEl) return;
    if (this.kabupatenAutocomplete) {
      this.kabupatenAutocomplete.destroy();
    }

    this.kabupatenAutocomplete = new Autocomplete({
      input: inputEl,
      minChars: 0,
      maxResults: 15,
      getItems: (query) => this.searchKabupatens(query),
      renderItem: (kab, query) => {
        const qClean = (query || '').trim().replace(/^(?:kabupaten|kota)\s*/i, '');
        return `
          <div class="autocomplete-item-main">
            <span>Kabupaten <strong>${highlightText(kab, qClean)}</strong></span>
          </div>
        `;
      },
      onSelect: (kab) => {
        this.addKabupaten(kab);
        inputEl.value = '';
        setTimeout(() => inputEl.focus(), 50);
      }
    });

    if (!inputEl._kabListenerBound) {
      inputEl._kabListenerBound = true;
      inputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ',') {
          if (this.kabupatenAutocomplete && this.kabupatenAutocomplete.isOpen && this.kabupatenAutocomplete.items.length > 0) {
            return;
          }
          e.preventDefault();
          const val = inputEl.value.trim().replace(/^,+|,+$/g, '');
          if (val) {
            const match = this.locations?.find(l => (l.kabupaten || '').toLowerCase().replace(/^(?:kabupaten|kota)\s*/i, '').trim() === val.toLowerCase());
            const finalVal = match ? match.kabupaten.replace(/^(?:kabupaten|kota)\s*/i, '').trim() : val;
            this.addKabupaten(finalVal);
            inputEl.value = '';
          }
        } else if (e.key === 'Backspace' && !inputEl.value && this.kabupatens.length > 0) {
          this.removeKabupaten(this.kabupatens[this.kabupatens.length - 1]);
        }
      });
    }
  }

  searchKabupatens(query, { excludeSelected = true } = {}) {
    if (!this.locations || this.locations.length === 0) return [];
    const q = (query || '').trim().toLowerCase().replace(/^(?:kabupaten|kota)\s*/i, '');
    const uniqueKabs = [...new Set(this.locations.map(l => (l.kabupaten || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim()))].filter(Boolean);
    const availableKabs = excludeSelected
      ? uniqueKabs.filter(k => !this.kabupatens.some(sel => sel.toLowerCase() === k.toLowerCase()))
      : uniqueKabs;

    if (!q) {
      return availableKabs.sort((a, b) => a.localeCompare(b)).slice(0, 15);
    }

    const matches = [];
    let hasExact = false;
    for (const kab of availableKabs) {
      const kabLower = kab.toLowerCase();
      let score = 0;
      if (kabLower === q) {
        score = 100;
        hasExact = true;
      } else if (kabLower.startsWith(q)) {
        score = 80;
      } else {
        const words = kabLower.split(/[\s,\.\-_]+/);
        if (words.some(w => w.startsWith(q))) {
          score = 60;
        } else if (kabLower.includes(q)) {
          score = 40;
        }
      }
      if (score > 0) matches.push({ kab, score });
    }

    if (hasExact) {
      for (const kab of availableKabs) {
        if (!matches.some(m => m.kab.toLowerCase() === kab.toLowerCase())) {
          matches.push({ kab, score: 10 });
        }
      }
    }

    matches.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.kab.localeCompare(b.kab)));
    return matches.slice(0, 15).map(m => m.kab);
  }

  initVillageAutocompletes() {
    if (!this.villages || this.villages.length === 0) return;
    this.villages.forEach(v => {
      const inputDesa = document.getElementById(`desa_${v.id}`);
      if (inputDesa) {
        if (this.villageAutocompletes && this.villageAutocompletes.has(`desa_${v.id}`)) {
          this.villageAutocompletes.get(`desa_${v.id}`).destroy();
        }
        const acDesa = new Autocomplete({
          input: inputDesa,
          minChars: 0,
          maxResults: 15,
          getItems: (query) => this.searchVillages(query, v.kabupaten),
          renderItem: (item, query) => {
            const qClean = (query || '').trim().replace(/^desa\s+/i, '');
            const kabClean = (item.kabupaten || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
            return `
              <div class="autocomplete-item-main">
                <span>Desa <strong>${highlightText(item.desa, qClean)}</strong></span>
              </div>
              <div class="autocomplete-item-sub">
                <span>Kecamatan ${highlightText(item.kecamatan, qClean)}${kabClean ? ' • Kab. ' + kabClean : ''}</span>
              </div>
            `;
          },
          onSelect: (item) => {
            this.onSelectDesaPreset(v.id, `${item.desa}|${item.kecamatan}|${item.kabupaten}`);
          }
        });
        if (!this.villageAutocompletes) this.villageAutocompletes = new Map();
        this.villageAutocompletes.set(`desa_${v.id}`, acDesa);
      }

      const inputKec = document.getElementById(`kec_${v.id}`);
      if (inputKec) {
        if (this.villageAutocompletes && this.villageAutocompletes.has(`kec_${v.id}`)) {
          this.villageAutocompletes.get(`kec_${v.id}`).destroy();
        }
        const acKec = new Autocomplete({
          input: inputKec,
          minChars: 0,
          maxResults: 15,
          getItems: (query) => this.searchKecamatans(query, v.kabupaten),
          renderItem: (kec, query) => {
            const qClean = (query || '').trim().replace(/^kec(?:amatan)?\s+/i, '');
            return `
              <div class="autocomplete-item-main">
                <span>Kecamatan <strong>${highlightText(kec, qClean)}</strong></span>
              </div>
            `;
          },
          onSelect: (kec) => {
            inputKec.value = kec;
            this.onVillageFieldChange(v.id, 'kecamatan', kec);
          }
        });
        this.villageAutocompletes.set(`kec_${v.id}`, acKec);
      }
    });
  }

  initQuickLocationAutocompletes() {
    if (!this.quickAutocompletes) {
      this.quickAutocompletes = new Map();
    }

    const bindQuickAc = (key, inputEl, config) => {
      if (!inputEl) return;
      if (this.quickAutocompletes.has(key)) {
        this.quickAutocompletes.get(key).destroy();
        this.quickAutocompletes.delete(key);
      }
      const ac = new Autocomplete({
        input: inputEl,
        minChars: 0,
        maxResults: 15,
        ...config
      });
      this.quickAutocompletes.set(key, ac);
    };

    bindQuickAc('desa', this.quickDesa, {
      getItems: (query) => this.searchVillages(query, this.quickKab?.value || null),
      renderItem: (item, query) => {
        const qClean = (query || '').trim().replace(/^desa\s+/i, '');
        const kabClean = (item.kabupaten || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
        return `
          <div class="autocomplete-item-main">
            <span>Desa <strong>${highlightText(item.desa, qClean)}</strong></span>
          </div>
          <div class="autocomplete-item-sub">
            <span>Kecamatan ${highlightText(item.kecamatan, qClean)}${kabClean ? ' • Kab. ' + kabClean : ''}</span>
          </div>
        `;
      },
      onSelect: (item) => this.onSelectQuickDesa(item)
    });

    bindQuickAc('kec', this.quickKec, {
      getItems: (query) => this.searchKecamatans(query, this.quickKab?.value || null),
      renderItem: (kec, query) => {
        const qClean = (query || '').trim().replace(/^kec(?:amatan)?\s+/i, '');
        return `
          <div class="autocomplete-item-main">
            <span>Kecamatan <strong>${highlightText(kec, qClean)}</strong></span>
          </div>
        `;
      },
      onSelect: (kec) => this.onSelectQuickKec(kec)
    });

    bindQuickAc('kab', this.quickKab, {
      getItems: (query) => this.searchKabupatens(query, { excludeSelected: false }),
      renderItem: (kab, query) => {
        const qClean = (query || '').trim().replace(/^(?:kabupaten|kota)\s*/i, '');
        return `
          <div class="autocomplete-item-main">
            <span>Kabupaten <strong>${highlightText(kab, qClean)}</strong></span>
          </div>
        `;
      },
      onSelect: (kab) => this.onSelectQuickKab(kab)
    });
  }

  initStampBoxAutocompletes() {
    if (!this.stampBoxAutocompletes) {
      this.stampBoxAutocompletes = new Map();
    } else {
      this.stampBoxAutocompletes.forEach(ac => ac.destroy());
      this.stampBoxAutocompletes.clear();
    }
    if (!this.stampBoxes || this.stampBoxes.length === 0) return;

    const bindBoxAc = (key, inputEl, config) => {
      if (!inputEl) return;
      const ac = new Autocomplete({
        input: inputEl,
        minChars: 0,
        maxResults: 15,
        ...config
      });
      this.stampBoxAutocompletes.set(key, ac);
    };

    this.stampBoxes.forEach(box => {
      const desaEl = document.getElementById(`sboxDesa_${box.id}`);
      const kecEl = document.getElementById(`sboxKec_${box.id}`);
      const kabEl = document.getElementById(`sboxKab_${box.id}`);

      bindBoxAc(`desa_${box.id}`, desaEl, {
        getItems: (query) => {
          const filtered = this.searchVillages(query, box.kabupaten || null);
          return (filtered && filtered.length > 0) ? filtered : this.searchVillages(query, null);
        },
        renderItem: (item, query) => {
          const qClean = (query || '').trim().replace(/^desa\s+/i, '');
          const kabClean = (item.kabupaten || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
          return `
            <div class="autocomplete-item-main">
              <span>Desa <strong>${highlightText(item.desa, qClean)}</strong></span>
            </div>
            <div class="autocomplete-item-sub">
              <span>Kecamatan ${highlightText(item.kecamatan, qClean)}${kabClean ? ' • Kab. ' + kabClean : ''}</span>
            </div>
          `;
        },
        onSelect: (item) => this.onSelectStampBoxDesa(box.id, item)
      });

      bindBoxAc(`kec_${box.id}`, kecEl, {
        getItems: (query) => this.searchKecamatans(query, box.kabupaten || null),
        renderItem: (kec, query) => {
          const qClean = (query || '').trim().replace(/^kec(?:amatan)?\s+/i, '');
          return `
            <div class="autocomplete-item-main">
              <span>Kecamatan <strong>${highlightText(kec, qClean)}</strong></span>
            </div>
          `;
        },
        onSelect: (kec) => this.onSelectStampBoxKec(box.id, kec)
      });

      bindBoxAc(`kab_${box.id}`, kabEl, {
        getItems: (query) => this.searchKabupatens(query, { excludeSelected: false }),
        renderItem: (kab, query) => {
          const qClean = (query || '').trim().replace(/^(?:kabupaten|kota)\s*/i, '');
          return `
            <div class="autocomplete-item-main">
              <span>Kabupaten <strong>${highlightText(kab, qClean)}</strong></span>
            </div>
          `;
        },
        onSelect: (kab) => this.onSelectStampBoxKab(box.id, kab)
      });
    });
  }

  searchVillages(query, targetKab = null) {
    if (!this.locations || this.locations.length === 0) return [];
    const q = (query || '').trim().toLowerCase().replace(/^desa\s+/, '');

    const kabsToFilter = [];
    if (targetKab && targetKab.trim()) {
      kabsToFilter.push(targetKab.trim().toLowerCase().replace(/^(?:kabupaten|kota)\s*/i, ''));
    } else if (this.kabupatens.length > 0) {
      this.kabupatens.forEach(k => kabsToFilter.push(k.trim().toLowerCase().replace(/^(?:kabupaten|kota)\s*/i, '')));
    } else if (this.kabupaten && this.kabupaten.trim()) {
      kabsToFilter.push(this.kabupaten.trim().toLowerCase().replace(/^(?:kabupaten|kota)\s*/i, ''));
    }

    let pool = this.locations;
    if (kabsToFilter.length > 0) {
      const scopedPool = this.locations.filter(loc => {
        const kabClean = (loc.kabupaten || '').toLowerCase().replace(/^(?:kabupaten|kota)\s*/i, '').trim();
        return kabsToFilter.some(fk => kabClean === fk || kabClean.includes(fk) || fk.includes(kabClean));
      });
      if (!q || scopedPool.length > 0) pool = scopedPool;
    }

    if (!q) {
      return pool.map(loc => ({
        desa: (loc.desa || '').trim(),
        kecamatan: (loc.kecamatan || '').trim(),
        kabupaten: (loc.kabupaten || '').trim()
      })).sort((a, b) => a.desa.localeCompare(b.desa)).slice(0, 20);
    }

    const matches = [];
    let hasExactMatch = false;

    for (let i = 0; i < pool.length; i++) {
      const loc = pool[i];
      const desa = (loc.desa || '').trim();
      const desaLower = desa.toLowerCase();
      const kec = (loc.kecamatan || '').trim();
      const kecLower = kec.toLowerCase();

      let score = 0;
      if (desaLower === q) {
        score = 100;
        hasExactMatch = true;
      } else if (desaLower.startsWith(q)) {
        score = 80;
      } else {
        const words = desaLower.split(/[\s,\.\-_]+/);
        if (words.some(w => w.startsWith(q))) {
          score = 60;
        } else if (desaLower.includes(q)) {
          score = 40;
        } else if (kecLower.startsWith(q)) {
          score = 25;
        }
      }

      if (score > 0) {
        matches.push({ desa, kecamatan: kec, kabupaten: (loc.kabupaten || '').trim(), score });
      }
    }

    if (hasExactMatch) {
      for (const loc of pool) {
        const desa = (loc.desa || '').trim();
        if (desa.toLowerCase() !== q && !matches.some(m => m.desa.toLowerCase() === desa.toLowerCase())) {
          matches.push({
            desa,
            kecamatan: (loc.kecamatan || '').trim(),
            kabupaten: (loc.kabupaten || '').trim(),
            score: 10
          });
        }
      }
    }

    matches.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.desa.localeCompare(b.desa)));
    return matches.slice(0, 20);
  }

  searchKecamatans(query, targetKab = null) {
    if (!this.locations || this.locations.length === 0) return [];
    const q = (query || '').trim().toLowerCase().replace(/^kec(?:amatan)?\s+/, '');

    const kabsToFilter = [];
    if (targetKab && targetKab.trim()) {
      kabsToFilter.push(targetKab.trim().toLowerCase().replace(/^(?:kabupaten|kota)\s*/i, ''));
    } else if (this.kabupatens.length > 0) {
      this.kabupatens.forEach(k => kabsToFilter.push(k.trim().toLowerCase().replace(/^(?:kabupaten|kota)\s*/i, '')));
    } else if (this.kabupaten && this.kabupaten.trim()) {
      kabsToFilter.push(this.kabupaten.trim().toLowerCase().replace(/^(?:kabupaten|kota)\s*/i, ''));
    }

    let pool = this.locations;
    if (kabsToFilter.length > 0) {
      const scopedPool = this.locations.filter(loc => {
        const kabClean = (loc.kabupaten || '').toLowerCase().replace(/^(?:kabupaten|kota)\s*/i, '').trim();
        return kabsToFilter.some(fk => kabClean === fk || kabClean.includes(fk) || fk.includes(kabClean));
      });
      if (!q || scopedPool.length > 0) pool = scopedPool;
    }

    const uniqueKecs = [...new Set(pool.map(l => (l.kecamatan || '').trim()))].filter(Boolean);

    if (!q) {
      return uniqueKecs.sort((a, b) => a.localeCompare(b)).slice(0, 20);
    }

    const matches = [];
    let hasExact = false;

    for (const kec of uniqueKecs) {
      const kecLower = kec.toLowerCase();
      let score = 0;
      if (kecLower === q) {
        score = 100;
        hasExact = true;
      } else if (kecLower.startsWith(q)) {
        score = 80;
      } else {
        const words = kecLower.split(/[\s,\.\-_]+/);
        if (words.some(w => w.startsWith(q))) {
          score = 60;
        } else if (kecLower.includes(q)) {
          score = 40;
        }
      }
      if (score > 0) matches.push({ kec, score });
    }

    if (hasExact) {
      for (const kec of uniqueKecs) {
        if (!matches.some(m => m.kec.toLowerCase() === kec.toLowerCase())) {
          matches.push({ kec, score: 10 });
        }
      }
    }

    matches.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.kec.localeCompare(b.kec)));
    return matches.slice(0, 20).map(m => m.kec);
  }

  getLocationMatch(desaQuery, targetKab = null) {
    if (!desaQuery || !this.locations || this.locations.length === 0) return null;
    const clean = desaQuery.trim().toLowerCase().replace(/^desa\s+/, '');
    if (!clean) return null;

    const findInPool = (pool) => {
      let match = pool.find(l => (l.desa || '').trim().toLowerCase() === clean);
      if (match) return match;

      const mParen = desaQuery.match(/^([^(]+)\(([^)]+)\)/);
      if (mParen) {
        const dName = mParen[1].trim().toLowerCase().replace(/^desa\s+/, '');
        match = pool.find(l => (l.desa || '').trim().toLowerCase() === dName);
        if (match) return match;
      }

      if (clean.length >= 3) {
        match = pool.find(l => (l.desa || '').trim().toLowerCase().startsWith(clean));
        if (match) return match;
      }

      return null;
    };

    const kabClean = (targetKab || '').trim().toLowerCase().replace(/^(?:kabupaten|kota)\s*/i, '');
    if (kabClean) {
      const scopedPool = this.locations.filter(l => {
        const locKab = (l.kabupaten || '').toLowerCase().replace(/^(?:kabupaten|kota)\s*/i, '').trim();
        return locKab === kabClean || locKab.includes(kabClean) || kabClean.includes(locKab);
      });
      if (scopedPool.length > 0) {
        const scopedMatch = findInPool(scopedPool);
        if (scopedMatch) return scopedMatch;
      }
    }

    return findInPool(this.locations);
  }

  bindStaticEvents() {
    const personelInput = document.getElementById('reportPersonelInput');
    if (personelInput) {
      personelInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          if (this.personelAutocomplete && this.personelAutocomplete.isOpen && this.personelAutocomplete.items.length > 0) {
            return;
          }
          e.preventDefault();
          this.addPelaksanaFromInput();
        }
      });
    }

    const kabInput = document.getElementById('reportKabupaten');
    if (kabInput) {
      kabInput.addEventListener('change', (e) => {
        this.setKabupatens(e.target.value);
      });
    }

    const tahunInput = document.getElementById('reportTahun');
    if (tahunInput) {
      tahunInput.addEventListener('input', (e) => {
        this.tahun = e.target.value.trim() || '2026';
        if (this.sptPrefix && /\/(202\d)\//.test(this.sptPrefix)) {
          this.sptPrefix = this.sptPrefix.replace(/\/(202\d)\//, `/${this.tahun}/`);
          this.saveStoredSptPrefix(this.sptPrefix);
          this.nomorSpt = this.sptSuffix ? `${this.sptPrefix}${this.sptSuffix}` : '';
          this.syncSptInputs();
        }
        this.updateDocumentTitlePreview();
        this.evaluateRealtimeAudit();
      });
    }

    this.syncSptInputs();

    const sptSuffixInput = document.getElementById('reportNomorSptSuffix');
    if (sptSuffixInput) {
      sptSuffixInput.addEventListener('input', (e) => {
        const val = e.target.value.trim();
        if (val.includes('/')) {
          this.handleSptFullPaste(val);
          return;
        }
        this.sptSuffix = val;
        this.nomorSpt = this.sptSuffix ? `${this.sptPrefix}${this.sptSuffix}` : '';
        const hiddenInp = document.getElementById('reportNomorSpt');
        if (hiddenInp) hiddenInp.value = this.nomorSpt;
        this.evaluateRealtimeAudit();
      });

      sptSuffixInput.addEventListener('paste', (e) => {
        const text = (e.clipboardData || window.clipboardData)?.getData('text');
        if (text && text.includes('/')) {
          e.preventDefault();
          this.handleSptFullPaste(text);
        }
      });
    }

    const sptPrefixInput = document.getElementById('reportNomorSptPrefix');
    if (sptPrefixInput) {
      sptPrefixInput.addEventListener('input', (e) => {
        this.sptPrefix = e.target.value;
        this.saveStoredSptPrefix(this.sptPrefix);
        this.nomorSpt = this.sptSuffix ? `${this.sptPrefix}${this.sptSuffix}` : '';
        const hiddenInp = document.getElementById('reportNomorSpt');
        if (hiddenInp) hiddenInp.value = this.nomorSpt;
        this.evaluateRealtimeAudit();
      });

      sptPrefixInput.addEventListener('paste', (e) => {
        const text = (e.clipboardData || window.clipboardData)?.getData('text');
        if (text && text.includes('/')) {
          const lastSlash = text.trim().lastIndexOf('/');
          if (lastSlash !== -1 && lastSlash < text.trim().length - 1) {
            e.preventDefault();
            this.handleSptFullPaste(text);
          }
        }
      });
    }

    document.addEventListener('input', (e) => {
      if (e.target && ['date', 'time', 'datetime-local'].includes(e.target.type)) {
        this.syncDateInputColor(e.target);
      }
    }, true);
    document.addEventListener('change', (e) => {
      if (e.target && ['date', 'time', 'datetime-local'].includes(e.target.type)) {
        this.syncDateInputColor(e.target);
      }
    }, true);
    this.syncAllDateInputColors();

    const tglSptInput = document.getElementById('reportTanggalSpt');
    if (tglSptInput) {
      tglSptInput.addEventListener('change', (e) => {
        this.onTanggalSptChange(e.target.value);
      });
    }

    const tglLapInput = document.getElementById('reportTanggalLaporan');
    if (tglLapInput) {
      tglLapInput.addEventListener('change', (e) => {
        this.onTanggalLaporanChange(e.target.value);
      });
    }

    const chkPelaksana = document.getElementById('reportIncludePelaksana');
    if (chkPelaksana) {
      chkPelaksana.addEventListener('change', (e) => {
        this.includePelaksana = e.target.checked;
        const container = document.getElementById('reportPelaksanaContainer');
        if (container) container.style.display = this.includePelaksana ? 'block' : 'none';
        this.updateSummaryBadge();
      });
    }

    const photoFileInput = document.getElementById('reportPhotoFileInput');
    if (photoFileInput) {
      photoFileInput.addEventListener('change', (e) => {
        if (e.target.files && e.target.files.length > 0) {
          this.handlePhotoFiles(Array.from(e.target.files));
        }
        e.target.value = '';
      });
    }

    const dropZone = document.getElementById('reportPhotoDropZone');
    if (dropZone) {
      dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropZone.classList.add('drag-active');
      });
      dropZone.addEventListener('dragleave', () => {
        dropZone.classList.remove('drag-active');
      });
      dropZone.addEventListener('drop', async (e) => {
        e.preventDefault();
        dropZone.classList.remove('drag-active');
        if (!this.areAllDatesFilled()) {
          this.promptDatesRequired();
          return;
        }

        let files = [];
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
          files = Array.from(e.dataTransfer.files);
        }

        if (files.length === 0 && e.dataTransfer.items && e.dataTransfer.items.length > 0) {
          for (const item of e.dataTransfer.items) {
            if (item.kind === 'file') {
              const f = item.getAsFile();
              if (f) files.push(f);
            }
          }
        }

        if (files.length === 0 && e.dataTransfer.types && e.dataTransfer.types.includes('text/html')) {
          try {
            const htmlData = e.dataTransfer.getData('text/html');
            const doc = new DOMParser().parseFromString(htmlData, 'text/html');
            const imgEl = doc.querySelector('img');
            if (imgEl && imgEl.src) {
              const res = await fetch(imgEl.src);
              const blob = await res.blob();
              files.push(new File([blob], 'whatsapp_photo.jpg', { type: blob.type || 'image/jpeg' }));
            }
          } catch (err) {
            console.warn('Gagal membaca gambar dari HTML drag WhatsApp Web:', err);
          }
        }

        if (files.length > 0) {
          await this.handlePhotoFiles(files);
        }
      });
    }

    window.addEventListener('paste', async (e) => {
      const targetTag = e.target.tagName ? e.target.tagName.toLowerCase() : '';
      if (targetTag === 'input' || targetTag === 'textarea' || e.target.isContentEditable) {
        return;
      }
      if (!e.clipboardData || !e.clipboardData.items) return;
      const pasteFiles = [];
      for (const item of e.clipboardData.items) {
        if (item.type && item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) pasteFiles.push(f);
        }
      }
      if (pasteFiles.length > 0) {
        e.preventDefault();
        if (!this.areAllDatesFilled()) {
          this.promptDatesRequired();
          return;
        }
        await this.handlePhotoFiles(pasteFiles);
        this.showToast(`${pasteFiles.length} foto berhasil ditempel dari clipboard / WhatsApp.`, 'success');
      }
    });

    if (this.modalDatePicker) {
      this.modalDatePicker.addEventListener('change', () => this.onModalDateTimeChange());
      this.modalDatePicker.addEventListener('input', () => this.onModalDateTimeChange());
    }
    if (this.modalTimePicker) {
      this.modalTimePicker.addEventListener('change', () => this.onModalDateTimeChange());
      this.modalTimePicker.addEventListener('input', () => this.onModalDateTimeChange());
    }
    if (this.modalTimeStr) {
      this.modalTimeStr.addEventListener('input', () => this.onModalTimeStrInput());
      this.modalTimeStr.addEventListener('change', () => this.onModalTimeStrInput());
    }
    ['modalLat', 'modalLon', 'modalDusun', 'modalDesa', 'modalKecamatan', 'modalKabupaten', 'modalProvinsi'].forEach(id => {
      const el = document.getElementById(id);
      if (el) {
        el.addEventListener('input', () => this.updateModalLivePreview());
      }
    });

    document.addEventListener('pointerdown', (e) => {
      const ctxMenu = document.getElementById('photoContextMenu');
      if (ctxMenu && ctxMenu.style.display !== 'none' && !ctxMenu.contains(e.target)) {
        this.closeContextMenu();
      }
      const batchDropdown = document.getElementById('reportBatchTimeDropdown');
      const batchWrap = document.getElementById('reportBatchTimeDropdownWrap');
      if (batchDropdown && batchDropdown.style.display !== 'none' && batchWrap && !batchWrap.contains(e.target)) {
        batchDropdown.style.display = 'none';
      }
    });

    const dismissOverlaysOnScroll = () => {
      this.closeContextMenu();
      const batchDropdown = document.getElementById('reportBatchTimeDropdown');
      if (batchDropdown && batchDropdown.style.display !== 'none') {
        batchDropdown.style.display = 'none';
      }
    };
    window.addEventListener('scroll', dismissOverlaysOnScroll, { passive: true });
    ['reportPhotosTableView', 'reportPhotosGrid'].forEach(id => {
      const container = document.getElementById(id);
      if (container) {
        container.addEventListener('scroll', dismissOverlaysOnScroll, { passive: true });
      }
    });
  }

  syncDateInputColor(el) {
    if (!el) return;
    if (el.value && el.value.trim()) {
      el.classList.add('has-value');
    } else {
      el.classList.remove('has-value');
    }
  }

  syncAllDateInputColors() {
    document.querySelectorAll('input[type="date"], input[type="time"], input[type="datetime-local"]').forEach(el => {
      this.syncDateInputColor(el);
    });
  }

  setReportTanggalLaporan(isoDate) {
    this.tanggalLaporan = isoDate || '';
    const el = document.getElementById('reportTanggalLaporan');
    if (el && el.value !== this.tanggalLaporan) {
      el.value = this.tanggalLaporan;
    }
    this.syncDateInputColor(el);
    this.updateTanggalLaporanPreview();
    this.evaluateRealtimeAudit();
    this.updatePhotoUploadState();
  }

  updateTanggalLaporanPreview() {
    const previewEl = document.getElementById('reportTanggalLaporanPreview');
    if (previewEl) {
      previewEl.textContent = this.tanggalLaporan ? formatIndonesianDateOnly(this.tanggalLaporan) : '';
    }
  }

  onTanggalLaporanChange(val) {
    this.setReportTanggalLaporan(val, true);
  }

  getStoredSptPrefix() {
    let saved = '';
    try {
      saved = localStorage.getItem('pamsimas_spt_prefix') || '';
    } catch (_) {}
    if (saved && saved.trim()) {
      let pref = saved.trim();
      if (!pref.endsWith('/')) pref += '/';
      const yr = this.tahun || '2026';
      return pref.replace(/\/(202\d)\//, `/${yr}/`);
    }
    return `CK07/T/Bpbpk11/${this.tahun || '2026'}/`;
  }

  saveStoredSptPrefix(prefix) {
    if (!prefix || !prefix.trim()) return;
    try {
      localStorage.setItem('pamsimas_spt_prefix', prefix.trim());
    } catch (_) {}
  }

  setReportNomorSpt(fullVal) {
    const val = (fullVal || '').trim();
    if (!val) {
      this.sptSuffix = '';
      this.nomorSpt = '';
      this.syncSptInputs();
      this.evaluateRealtimeAudit();
      return;
    }

    const lastSlash = val.lastIndexOf('/');
    if (lastSlash !== -1) {
      this.sptPrefix = val.slice(0, lastSlash + 1);
      this.sptSuffix = val.slice(lastSlash + 1).trim();
      this.saveStoredSptPrefix(this.sptPrefix);
    } else if (/^\d+$/.test(val)) {
      this.sptSuffix = val;
    } else {
      this.sptPrefix = val.endsWith('/') ? val : `${val}/`;
      this.sptSuffix = '';
      this.saveStoredSptPrefix(this.sptPrefix);
    }

    this.nomorSpt = this.sptSuffix ? `${this.sptPrefix}${this.sptSuffix}` : '';
    this.syncSptInputs();
    this.evaluateRealtimeAudit();
  }

  syncSptInputs() {
    const prefInp = document.getElementById('reportNomorSptPrefix');
    if (prefInp && prefInp.value !== this.sptPrefix) prefInp.value = this.sptPrefix;
    const suffInp = document.getElementById('reportNomorSptSuffix');
    if (suffInp && suffInp.value !== this.sptSuffix) suffInp.value = this.sptSuffix;
    const hiddenInp = document.getElementById('reportNomorSpt');
    if (hiddenInp && hiddenInp.value !== this.nomorSpt) hiddenInp.value = this.nomorSpt;
  }

  handleSptFullPaste(pastedText) {
    const clean = (pastedText || '').trim();
    if (!clean) return;
    const lastSlash = clean.lastIndexOf('/');
    if (lastSlash !== -1) {
      this.sptPrefix = clean.slice(0, lastSlash + 1);
      this.sptSuffix = clean.slice(lastSlash + 1).trim();
      this.saveStoredSptPrefix(this.sptPrefix);
      this.nomorSpt = this.sptSuffix ? `${this.sptPrefix}${this.sptSuffix}` : '';
      this.syncSptInputs();
      this.evaluateRealtimeAudit();
      const suffInp = document.getElementById('reportNomorSptSuffix');
      if (suffInp) {
        suffInp.focus();
        suffInp.select();
      }
    }
  }

  _addCalendarDaysIso(isoDate, deltaDays) {
    if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return '';
    const [y, m, d] = isoDate.split('-').map(Number);
    const dt = new Date(y, m - 1, d + (deltaDays || 0));
    const yy = dt.getFullYear();
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const dd = String(dt.getDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
  }

  _diffCalendarDays(startIso, endIso) {
    if (!startIso || !endIso || !/^\d{4}-\d{2}-\d{2}$/.test(startIso) || !/^\d{4}-\d{2}-\d{2}$/.test(endIso)) {
      return 0;
    }
    const [y1, m1, d1] = startIso.split('-').map(Number);
    const [y2, m2, d2] = endIso.split('-').map(Number);
    const dt1 = new Date(y1, m1 - 1, d1);
    const dt2 = new Date(y2, m2 - 1, d2);
    return Math.round((dt2 - dt1) / (1000 * 60 * 60 * 24));
  }

  _getDefaultMultiSpanDays() {
    const validVillages = (this.villages || []).filter(v => v.desa && v.desa.trim());
    return validVillages.length > 1 ? validVillages.length - 1 : 1;
  }

  formatTanggalSptDisplay() {
    const sVal = (this.tripStartDate || this.tanggalSpt || '').trim();
    const eVal = (this.tripEndDate || '').trim();
    if (this.tripMode === 'multiple' && sVal && eVal && eVal > sVal) {
      const sFull = formatIndonesianDateOnly(sVal);
      const eFull = formatIndonesianDateOnly(eVal);
      const sParts = sFull.split(' ');
      const eParts = eFull.split(' ');
      if (sParts.length === 3 && eParts.length === 3) {
        if (sParts[2] === eParts[2] && sParts[1] === eParts[1]) {
          return `${sParts[0]} - ${eParts[0]} ${eParts[1]} ${eParts[2]}`;
        }
        if (sParts[2] === eParts[2]) {
          return `${sParts[0]} ${sParts[1]} - ${eParts[0]} ${eParts[1]} ${eParts[2]}`;
        }
      }
      return `${sFull} - ${eFull}`;
    }
    if (this.tanggalSpt) return formatIndonesianDateOnly(this.tanggalSpt);
    if (this.tripStartDate) return formatIndonesianDateOnly(this.tripStartDate);
    return '';
  }

  setReportTanggalSpt(isoDate) {
    this.tanggalSpt = isoDate || '';
    const el = document.getElementById('reportTanggalSpt');
    if (el && el.value !== this.tanggalSpt) {
      el.value = this.tanggalSpt;
    }
    this.syncDateInputColor(el);
    this.updateTanggalSptPreview();
    this.evaluateRealtimeAudit();
  }

  updateTanggalSptPreview() {
    const previewEl = document.getElementById('reportTanggalSptPreview');
    if (previewEl) {
      previewEl.textContent = this.formatTanggalSptDisplay();
    }
  }

  onTanggalSptChange(val) {
    const cleanVal = (val || '').trim();
    this.setReportTanggalSpt(cleanVal);

    if (!this.lockedSegments.administrasi) {
      const sInput = document.getElementById('reportTripStartDate');
      const eInput = document.getElementById('reportTripEndDate');

      if (cleanVal) {
        const prevSpan = (this.tripMode === 'multiple' && this.tripStartDate && this.tripEndDate && this.tripEndDate >= this.tripStartDate)
          ? Math.max(1, this._diffCalendarDays(this.tripStartDate, this.tripEndDate))
          : Math.max(1, this._lastMultiSpanDays || this._getDefaultMultiSpanDays());

        this.tripStartDate = cleanVal;
        if (sInput) sInput.value = cleanVal;

        if (this.tripMode === 'multiple') {
          const newEnd = this._addCalendarDaysIso(cleanVal, prevSpan);
          this.tripEndDate = newEnd;
          this._lastMultiSpanDays = prevSpan;
          if (eInput) eInput.value = newEnd;
        }
      } else {
        this.tripStartDate = '';
        this.tripEndDate = '';
        if (sInput) sInput.value = '';
        if (eInput) eInput.value = '';
        this.setReportTanggalLaporan('', false);
      }
    }

    this.onTripDatesChange('spt');
  }

  _getLocalTodayIso() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  getEffectiveQuickLocation() {
    return {
      desa: (this.quickDesa?.value || '').trim(),
      kecamatan: (this.quickKec?.value || '').trim(),
      dusun: (this.quickDusun?.value || '').trim(),
      kabupaten: (this.quickKab?.value || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim(),
      provinsi: (this.quickProv?.value || 'Jawa Tengah').trim() || 'Jawa Tengah',
      customAddress: (this.quickCustomAddress?.value || '').trim(),
      addressMode: this.quickAddressMode?.value || 'natural',
      lat: (this.quickLat?.value || '').trim(),
      lon: (this.quickLon?.value || '').trim(),
      isoDate: (this.quickDate?.value || '').trim(),
      endIsoDate: (this.quickEndDate?.value || '').trim(),
      fontScale: parseFloat(this.quickFontScale?.value || 1.0) || 1.0,
      doGpsJitter: this.quickGpsJitter ? this.quickGpsJitter.checked : true
    };
  }

  setStudioMode(mode) {
    const nextMode = (mode === 'stamp') ? 'stamp' : 'report';
    this.studioMode = nextMode;
    const isStamp = (nextMode === 'stamp');

    const btnReport = document.getElementById('btnModeReport');
    const btnStamp = document.getElementById('btnModeStamp');
    if (btnReport) btnReport.classList.toggle('active', !isStamp);
    if (btnStamp) btnStamp.classList.toggle('active', isStamp);

    const grid = document.getElementById('studioMainGrid');
    if (grid) grid.classList.toggle('stamp-only-mode', isStamp);

    const hideInStampIds = ['btnToggleAuditPanel', 'reportVillagesBadge', 'reportQuickVillageTargetWrap'];
    hideInStampIds.forEach(id => {
      const el = document.getElementById(id);
      if (el) el.style.display = isStamp ? 'none' : '';
    });

    if (isStamp) {
      const auditCard = document.getElementById('reportAuditCard');
      if (auditCard) auditCard.style.display = 'none';
      const incompleteWarn = document.getElementById('reportIncompleteWarning');
      if (incompleteWarn) incompleteWarn.style.display = 'none';
    }

    const btnDocx = document.getElementById('btnGenerateReportDocx');
    const btnStampDl = document.getElementById('btnDownloadStampedPhotos');
    const btnStampDocxDl = document.getElementById('btnDownloadStampedDocx');
    if (btnDocx) btnDocx.style.display = isStamp ? 'none' : 'flex';
    if (btnStampDl) btnStampDl.style.display = isStamp ? 'flex' : 'none';
    if (btnStampDocxDl) btnStampDocxDl.style.display = (isStamp && this.activeStampDocxFile) ? 'flex' : 'none';

    const stampMultiSection = document.getElementById('stampMultiLocationSection');
    const mainDropZone = document.getElementById('reportPhotoDropZone');
    const viewModeToggle = document.getElementById('reportViewModeToggle');
    const viewModeDivider = document.getElementById('reportViewModeDivider');
    if (stampMultiSection) stampMultiSection.style.display = isStamp ? 'block' : 'none';
    if (mainDropZone) mainDropZone.style.display = isStamp ? 'none' : 'flex';
    if (viewModeToggle) viewModeToggle.style.display = isStamp ? 'none' : 'inline-flex';
    if (viewModeDivider) viewModeDivider.style.display = isStamp ? 'none' : 'block';

    if (isStamp) {
      this.setQuickPanelOpen(false);

      const sInput = document.getElementById('reportTripStartDate');
      if (!this.tripStartDate && (!sInput || !sInput.value)) {
        const todayIso = this._getLocalTodayIso();
        this.tripStartDate = todayIso;
        if (sInput) {
          sInput.value = todayIso;
          this.syncDateInputColor(sInput);
        }
        if (this.quickDate && !this.quickDate.value) {
          this.quickDate.value = todayIso;
          this.syncDateInputColor(this.quickDate);
        }
        this.updateTripDurationBadge();
      } else if (this.tripStartDate && this.quickDate && !this.quickDate.value) {
        this.quickDate.value = this.tripStartDate;
        this.syncDateInputColor(this.quickDate);
      }

      if (!this.stampBoxes || this.stampBoxes.length === 0) {
        this.stampBoxes = [{ id: 'sbox_1', desa: '', kecamatan: '', kabupaten: '', dusun: '', lat: '', lon: '', customAddress: '' }];
      }
      const firstBox = this.stampBoxes[0];
      if (!firstBox.desa) {
        const seedVillage = this.villages.find(v => v.desa && v.desa.trim());
        const quickLoc = this.getEffectiveQuickLocation();
        if (quickLoc.desa || quickLoc.kecamatan || quickLoc.kabupaten) {
          firstBox.desa = quickLoc.desa;
          firstBox.kecamatan = quickLoc.kecamatan;
          firstBox.kabupaten = quickLoc.kabupaten;
          firstBox.lat = quickLoc.lat;
          firstBox.lon = quickLoc.lon;
        } else if (seedVillage) {
          firstBox.desa = seedVillage.desa || '';
          firstBox.kecamatan = seedVillage.kecamatan || '';
          firstBox.kabupaten = (seedVillage.kabupaten || this.getVillageKabupaten(seedVillage) || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
        }
      }

      const validBoxIds = new Set(this.stampBoxes.map(b => b.id));
      this.photos.forEach(p => {
        if (!p.stampBoxId || !validBoxIds.has(p.stampBoxId)) {
          p.stampBoxId = firstBox.id;
        }
      });

      this.setPhotoViewMode('grid');
      if (this.photos.length > 0 && !this.lockedSegments.photos) {
        this.autoGenerateAllTimestamps(true);
      }
    } else {
      const filledBoxes = (this.stampBoxes || []).filter(b => b.desa && b.desa.trim());
      const hasNamedVillages = this.villages.some(v => v.desa && v.desa.trim());
      if (!hasNamedVillages && filledBoxes.length > 0 && !this.lockedSegments.villages) {
        this.villages = filledBoxes.map((b, idx) => ({
          id: `v_sync_${idx + 1}`,
          desa: b.desa,
          kecamatan: b.kecamatan || '',
          kabupaten: b.kabupaten || this.kabupatens[0] || '',
          notes: '',
          narrative: ''
        }));
        filledBoxes.forEach(b => {
          if (b.kabupaten && !this.kabupatens.some(k => k.toLowerCase() === b.kabupaten.toLowerCase())) {
            this.addKabupaten(b.kabupaten);
          }
        });
        this.renderVillages();
        this.updateQuickVillageTargetOptions();
      }
      this.setQuickPanelOpen(false);
      this.setPhotoViewMode('table');
    }

    this.updatePhotoUploadState();
    this.updateDocumentTitlePreview();
    this.updateSummaryBadge();
    this.updateBatchBar();
  }

  updateDocumentTitlePreview() {
    const el = document.getElementById('reportTitlePreview');
    if (el) {
      if (this.studioMode === 'stamp') {
        const namedBoxes = (this.stampBoxes || []).filter(b => b.desa && b.desa.trim());
        if (namedBoxes.length === 1) {
          el.textContent = `Stempel Foto — Desa ${namedBoxes[0].desa}`;
        } else if (namedBoxes.length > 1) {
          el.textContent = `Stempel Foto — ${namedBoxes.length} Desa/Lokasi`;
        } else {
          const qDesa = (this.quickDesa?.value || '').trim();
          el.textContent = qDesa ? `Stempel Foto — Desa ${qDesa}` : 'Stempel Timestamp & Geotag Foto';
        }
        return;
      }
      if (this.kabupatens.length === 1) {
        el.textContent = `Monev Pamsimas Kab. ${this.kabupatens[0]} (TA ${this.tahun})`;
      } else if (this.kabupatens.length === 2) {
        el.textContent = `Monev Pamsimas Kab. ${this.kabupatens[0]} & ${this.kabupatens[1]} (TA ${this.tahun})`;
      } else if (this.kabupatens.length > 2) {
        el.textContent = `Monev Pamsimas Kab. ${this.kabupatens[0]} dkk (${this.kabupatens.length} Kab.) (TA ${this.tahun})`;
      } else if (this.kabupaten && this.kabupaten.trim()) {
        const clean = this.kabupaten.replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
        el.textContent = `Monev Pamsimas Kab. ${clean} (TA ${this.tahun})`;
      } else {
        el.textContent = `Laporan Monev Pamsimas (TA ${this.tahun})`;
      }
    }
  }

  setTripMode(mode, triggerChange = true) {
    const prevMode = this.tripMode;
    this.tripMode = (mode === 'multiple') ? 'multiple' : 'single';
    const singleRadio = document.getElementById('tripModeSingle');
    const multiRadio = document.getElementById('tripModeMultiple');
    if (singleRadio) singleRadio.checked = (this.tripMode === 'single');
    if (multiRadio) multiRadio.checked = (this.tripMode === 'multiple');

    const endGroup = document.getElementById('reportTripEndDateGroup');
    const startLabel = document.getElementById('reportTripStartDateLabel');
    const sInput = document.getElementById('reportTripStartDate');
    const eInput = document.getElementById('reportTripEndDate');

    if (this.tripMode === 'single') {
      if (prevMode === 'multiple' && this.tripStartDate && this.tripEndDate && this.tripEndDate > this.tripStartDate) {
        this._lastMultiSpanDays = Math.max(1, this._diffCalendarDays(this.tripStartDate, this.tripEndDate));
      }
      if (endGroup) endGroup.style.display = 'none';
      if (startLabel) startLabel.textContent = 'Tanggal Dinas';
      if (eInput) eInput.value = '';
      this.tripEndDate = '';
    } else {
      if (endGroup) endGroup.style.display = 'flex';
      if (startLabel) startLabel.textContent = 'Tgl Mulai Dinas';

      if (triggerChange && !this.lockedSegments.administrasi) {
        if (!this.tripStartDate && this.tanggalSpt) {
          this.tripStartDate = this.tanggalSpt;
          if (sInput) sInput.value = this.tripStartDate;
        }
        if (this.tripStartDate && (!this.tripEndDate || this.tripEndDate <= this.tripStartDate)) {
          const spanDays = Math.max(1, this._lastMultiSpanDays || this._getDefaultMultiSpanDays());
          this.tripEndDate = this._addCalendarDaysIso(this.tripStartDate, spanDays);
        }
      }

      if (eInput) {
        eInput.min = this.tripStartDate || '';
        eInput.value = this.tripEndDate || '';
      }
    }

    if (triggerChange) {
      this.onTripDatesChange('modeSwitch');
    } else {
      this.updateTanggalSptPreview();
      this.updateTripDurationBadge();
      this.updatePhotoUploadState();
    }
  }

  onTripModeChange(mode) {
    this.setTripMode(mode, true);
  }

  areAllDatesFilled() {
    if (this.studioMode === 'stamp') return true;

    const tglSpt = (this.tanggalSpt || document.getElementById('reportTanggalSpt')?.value || '').trim();
    const tglLap = (this.tanggalLaporan || document.getElementById('reportTanggalLaporan')?.value || '').trim();
    const sTrip = (this.tripStartDate || document.getElementById('reportTripStartDate')?.value || '').trim();

    if (!tglSpt || !tglLap || !sTrip) return false;

    if (this.tripMode === 'multiple') {
      const eTrip = (this.tripEndDate || document.getElementById('reportTripEndDate')?.value || '').trim();
      if (!eTrip) return false;
    }

    return true;
  }

  updatePhotoUploadState() {
    const dropZone = document.getElementById('reportPhotoDropZone');
    const fileInput = document.getElementById('reportPhotoFileInput');
    const noticeEl = document.getElementById('reportPhotoDisabledNotice');
    const noticeMsg = document.getElementById('reportPhotoDisabledMsg');
    const btnAuto = document.getElementById('btnAutoGenerateTimestamps');

    const isFilled = this.areAllDatesFilled();

    if (isFilled) {
      if (dropZone) {
        dropZone.classList.remove('dropzone-disabled');
        dropZone.title = this.studioMode === 'stamp'
          ? 'Pilih atau seret foto ke sini untuk otomatis diberi timestamp & geotag (Alt+U)'
          : 'Pilih atau seret berkas foto dokumentasi ke sini (Alt+U)';
      }
      if (fileInput) fileInput.disabled = false;
      if (btnAuto) {
        btnAuto.disabled = false;
        btnAuto.title = 'Terapkan Jadwal & Geotag ke Foto';
      }
      if (noticeEl) noticeEl.style.display = 'none';
    } else {
      if (dropZone) {
        dropZone.classList.add('dropzone-disabled');
        dropZone.title = 'Lengkapi semua tanggal dinas terlebih dahulu untuk membuka upload foto';
      }
      if (fileInput) fileInput.disabled = true;
      if (btnAuto) {
        btnAuto.disabled = true;
        btnAuto.title = 'Lengkapi tanggal dinas terlebih dahulu untuk menerapkan timestamp';
      }

      const missing = [];
      const tglSpt = (this.tanggalSpt || document.getElementById('reportTanggalSpt')?.value || '').trim();
      const sTrip = (this.tripStartDate || document.getElementById('reportTripStartDate')?.value || '').trim();
      const tglLap = (this.tanggalLaporan || document.getElementById('reportTanggalLaporan')?.value || '').trim();

      if (!tglSpt) missing.push('Tanggal SPT');
      if (!sTrip) missing.push(this.tripMode === 'multiple' ? 'Tgl Mulai' : 'Tanggal Dinas');
      if (this.tripMode === 'multiple') {
        const eTrip = (this.tripEndDate || document.getElementById('reportTripEndDate')?.value || '').trim();
        if (!eTrip) missing.push('Tgl Selesai');
      }
      if (!tglLap) missing.push('Tanggal Laporan');

      if (noticeMsg) {
        const mStr = missing.length > 0 ? missing.join(' & ') : 'Tanggal';
        noticeMsg.textContent = `Upload foto terkunci: Lengkapi ${mStr} terlebih dahulu`;
      }
      if (noticeEl) noticeEl.style.display = 'flex';
    }
  }

  triggerPhotoUpload() {
    if (!this.areAllDatesFilled()) {
      this.promptDatesRequired();
      return;
    }
    const input = document.getElementById('reportPhotoFileInput');
    if (input && !input.disabled) input.click();
  }

  promptDatesRequired() {
    const missing = [];
    const tglSpt = (this.tanggalSpt || document.getElementById('reportTanggalSpt')?.value || '').trim();
    const sTrip = (this.tripStartDate || document.getElementById('reportTripStartDate')?.value || '').trim();
    const tglLap = (this.tanggalLaporan || document.getElementById('reportTanggalLaporan')?.value || '').trim();

    if (!tglSpt) missing.push('Tanggal SPT');
    if (!sTrip) missing.push(this.tripMode === 'multiple' ? 'Tgl Mulai Dinas' : 'Tanggal Dinas');
    if (this.tripMode === 'multiple') {
      const eTrip = (this.tripEndDate || document.getElementById('reportTripEndDate')?.value || '').trim();
      if (!eTrip) missing.push('Tgl Selesai Dinas');
    }
    if (!tglLap) missing.push('Tanggal Laporan');

    this.showToast(`Penguploadan foto belum dapat dilakukan! Harap lengkapi ${missing.join(', ')} terlebih dahulu.`, 'warning');

    if (!tglSpt) {
      document.getElementById('reportTanggalSpt')?.focus();
    } else if (!sTrip) {
      document.getElementById('reportTripStartDate')?.focus();
    } else if (this.tripMode === 'multiple' && !this.tripEndDate) {
      document.getElementById('reportTripEndDate')?.focus();
    } else if (!tglLap) {
      document.getElementById('reportTanggalLaporan')?.focus();
    }
  }

  onTripDatesChange(source = 'tripDates') {
    const sInput = document.getElementById('reportTripStartDate');
    const eInput = document.getElementById('reportTripEndDate');

    let sVal = (sInput ? sInput.value : this.tripStartDate || '').trim();
    let eVal = (eInput ? eInput.value : this.tripEndDate || '').trim();

    if (this.tripMode === 'single') {
      eVal = '';
      if (eInput) eInput.value = '';
      this.tripEndDate = '';
    } else {
      if (source === 'tripStart' && sVal) {
        if (!eVal || eVal < sVal) {
          const spanDays = Math.max(1, this._lastMultiSpanDays || this._getDefaultMultiSpanDays());
          eVal = this._addCalendarDaysIso(sVal, spanDays);
          if (eInput) eInput.value = eVal;
        }
      } else if (source === 'tripEnd' && eVal && !sVal) {
        sVal = this.tanggalSpt || this._addCalendarDaysIso(eVal, -Math.max(1, this._lastMultiSpanDays || this._getDefaultMultiSpanDays()));
        if (sInput) sInput.value = sVal;
      }

      if (sVal && eVal && eVal >= sVal) {
        const diff = this._diffCalendarDays(sVal, eVal);
        if (diff >= 1) this._lastMultiSpanDays = diff;
      }
      if (eInput) eInput.min = sVal || '';
      this.tripEndDate = eVal;
    }

    this.tripStartDate = sVal;
    this.syncDateInputColor(sInput);
    if (eInput) this.syncDateInputColor(eInput);

    if (!this.lockedSegments.administrasi && source !== 'spt') {
      if (this.tanggalSpt !== sVal) {
        this.setReportTanggalSpt(sVal);
      }
    }

    if (!this.lockedSegments.administrasi) {
      if (!sVal && !this.tanggalSpt) {
        this.setReportTanggalLaporan('', false);
      } else if (this.tripMode === 'multiple' && eVal && sVal && eVal >= sVal) {
        const hPlus1End = getNextDayIso(eVal);
        if (hPlus1End) this.setReportTanggalLaporan(hPlus1End, false);
      } else if (sVal || this.tanggalSpt) {
        const baseDate = this.tanggalSpt || sVal;
        const hPlus1Spt = getNextDayIso(baseDate);
        if (hPlus1Spt) this.setReportTanggalLaporan(hPlus1Spt, false);
      }
    }

    this.updateTanggalSptPreview();

    if (sVal && this.quickDate && (!this.quickDate.value || this.studioMode === 'stamp')) {
      this.quickDate.value = sVal;
      this.syncDateInputColor(this.quickDate);
    }
    if (this.studioMode === 'stamp' && eVal && this.quickEndDate) {
      this.quickEndDate.value = eVal;
      this.syncDateInputColor(this.quickEndDate);
    }

    this.updateTripDurationBadge();
    this.updatePhotoUploadState();

    if (this.areAllDatesFilled() && !this.lockedSegments.photos) {
      if (this.photos.length > 0) {
        const validVillages = this.villages.filter(v => v.desa && v.desa.trim());
        if (this.studioMode === 'stamp' || validVillages.length > 0) {
          this.autoGenerateAllTimestamps(true, { preserveBoxInputs: this.studioMode === 'stamp' });
        }
      } else if (this.studioMode === 'stamp') {
        this.refreshStampBoxesHeaderOnly();
      }
    }

    this.evaluateRealtimeAudit();
  }

  updateTripDurationBadge() {
    const badge = document.getElementById('reportTripDurationBadge');
    if (!badge) return;

    const sVal = (this.tripStartDate || '').trim();
    const eVal = (this.tripEndDate || '').trim();

    if (!sVal) {
      badge.textContent = 'Belum Diatur';
      badge.style.background = 'rgba(203,213,225,0.12)';
      badge.style.color = '#cbd5e1';
      return;
    }

    if (this.tripMode === 'single' || !eVal || eVal === sVal) {
      badge.textContent = `1 Hari (${formatIndonesianDateOnly(sVal)})`;
      badge.style.background = 'rgba(56,189,248,0.15)';
      badge.style.color = '#38bdf8';
    } else {
      const sParts = sVal.split('-').map(Number);
      const eParts = eVal.split('-').map(Number);
      const sDate = new Date(sParts[0], sParts[1] - 1, sParts[2]);
      const eDate = new Date(eParts[0], eParts[1] - 1, eParts[2]);
      const diffDays = Math.round((eDate - sDate) / (1000 * 60 * 60 * 24)) + 1;

      if (diffDays < 1) {
        badge.textContent = 'Tgl Selesai Kurang dari Tgl Mulai';
        badge.style.background = 'rgba(239,68,68,0.18)';
        badge.style.color = '#f87171';
      } else {
        badge.textContent = `${diffDays} Hari (${formatIndonesianDateOnly(sVal)} s/d ${formatIndonesianDateOnly(eVal)})`;
        badge.style.background = 'rgba(16,185,129,0.18)';
        badge.style.color = '#34d399';
      }
    }
  }

  randomizeWorkHours(showToast = true) {
    const sH = 9;
    const sMPool = [];
    for (let m = 2; m <= 49; m++) {
      if (m % 5 !== 0) sMPool.push(m);
    }
    const sM = sMPool[Math.floor(Math.random() * sMPool.length)];
    const sSPool = [];
    for (let s = 11; s <= 58; s++) {
      if (s % 5 !== 0) sSPool.push(s);
    }
    const sS = sSPool[Math.floor(Math.random() * sSPool.length)];

    const endHourPool = [15, 16];
    const eH = endHourPool[Math.floor(Math.random() * endHourPool.length)];
    const eMPool = [];
    const minEndM = eH === 15 ? 4 : 1;
    const maxEndM = eH === 15 ? 58 : 48;
    for (let m = minEndM; m <= maxEndM; m++) {
      if (m % 5 !== 0) eMPool.push(m);
    }
    const eM = eMPool[Math.floor(Math.random() * eMPool.length)];
    const eSPool = [];
    for (let s = 11; s <= 58; s++) {
      if (s % 5 !== 0) eSPool.push(s);
    }
    const eS = eSPool[Math.floor(Math.random() * eSPool.length)];

    const tStartStr = `${String(sH).padStart(2, '0')}:${String(sM).padStart(2, '0')}:${String(sS).padStart(2, '0')}`;
    const tEndStr = `${String(eH).padStart(2, '0')}:${String(eM).padStart(2, '0')}:${String(eS).padStart(2, '0')}`;

    const tStart = document.getElementById('reportTripStartTime');
    const tEnd = document.getElementById('reportTripEndTime');
    if (tStart) tStart.value = tStartStr;
    if (tEnd) tEnd.value = tEndStr;

    if (this.quickTime) this.quickTime.value = tStartStr;
    if (this.quickEndTime) this.quickEndTime.value = tEndStr;

    this.tripStartTime = tStartStr;
    this.tripEndTime = tEndStr;

    if (showToast) {
      this.showToast(`Rentang jam kegiatan disesuaikan: ${tStartStr.slice(0, 5)} - ${tEndStr.slice(0, 5)} WIB.`, 'info');
    }

    if (this.studioMode === 'stamp' && !this.lockedSegments.photos) {
      if (this.photos.length > 0) {
        this.autoGenerateAllTimestamps(true, { preserveBoxInputs: true });
      } else {
        this.renderStampBoxes();
      }
    }
  }

  onTripTimesChange() {
    const tStart = document.getElementById('reportTripStartTime');
    const tEnd = document.getElementById('reportTripEndTime');
    if (tStart && tStart.value) {
      this.tripStartTime = tStart.value;
      if (this.quickTime) this.quickTime.value = tStart.value;
    }
    if (tEnd && tEnd.value) {
      this.tripEndTime = tEnd.value;
      if (this.quickEndTime) this.quickEndTime.value = tEnd.value;
    }
    if (this.studioMode === 'stamp' && !this.lockedSegments.photos) {
      if (this.photos.length > 0) {
        this.autoGenerateAllTimestamps(true, { preserveBoxInputs: true });
      } else {
        this.refreshStampBoxesHeaderOnly();
      }
    }
  }

  autoGenerateAllTimestamps(silent = false, options = {}) {
    if (this.lockedSegments.photos) {
      if (!silent) this.showToast('Segmen Foto sedang terkunci. Buka kunci segmen foto terlebih dahulu untuk memperbarui.', 'warning');
      return;
    }
    if (this.photos.length === 0) {
      if (!silent) this.showToast('Belum ada foto yang diunggah.', 'warning');
      return;
    }
    if (!this.areAllDatesFilled()) {
      if (!silent) this.promptDatesRequired();
      return;
    }

    const isStampMode = (this.studioMode === 'stamp');
    const quickLoc = this.getEffectiveQuickLocation();

    const sInput = document.getElementById('reportTripStartDate');
    const eInput = document.getElementById('reportTripEndDate');
    const tStart = document.getElementById('reportTripStartTime');
    const tEnd = document.getElementById('reportTripEndTime');

    const startIso = sInput?.value || this.tripStartDate || (isStampMode ? (quickLoc.isoDate || this._getLocalTodayIso()) : this.getSurveyIsoDate());
    const endIso = (this.tripMode === 'multiple')
      ? (eInput?.value || this.tripEndDate || (isStampMode ? quickLoc.endIsoDate : '') || startIso)
      : startIso;
    const startTimeStr = tStart?.value || this.tripStartTime || '09:14:23';
    const endTimeStr = tEnd?.value || this.tripEndTime || '15:47:38';

    if (isStampMode) {
      this._applyStampBoxesSchedule({
        startIso,
        endIso,
        startTimeStr,
        endTimeStr,
        quickLoc,
        silent,
        preserveBoxInputs: !!options.preserveBoxInputs
      });
      return;
    }

    const validVillages = this.villages.filter(v => v.desa && v.desa.trim());
    if (validVillages.length === 0) {
      if (!silent) this.showToast('Harap isi minimal satu nama desa terlebih dahulu.', 'warning');
      return;
    }

    validVillages.forEach(v => {
      if (!v.kabupaten || !v.kabupaten.trim()) {
        v.kabupaten = this.getVillageKabupaten(v);
      }
    });

    const villageIndexByKey = new Map();
    validVillages.forEach((v, vIdx) => {
      const k = (v.desa || '').trim().toLowerCase();
      if (k && !villageIndexByKey.has(k)) {
        villageIndexByKey.set(k, vIdx);
      }
    });

    let matchedCategorizedCount = 0;
    const mappedIndices = this.photos.map(photo => {
      const pKey = (photo.desa || '').trim().toLowerCase();
      if (pKey && villageIndexByKey.has(pKey)) {
        matchedCategorizedCount++;
        return villageIndexByKey.get(pKey);
      }
      return -1;
    });

    let photoVillageIndices = null;
    if (matchedCategorizedCount > 0 && matchedCategorizedCount >= Math.ceil(this.photos.length * 0.5)) {
      let lastKnownIdx = 0;
      photoVillageIndices = mappedIndices.map(idx => {
        if (idx >= 0) {
          lastKnownIdx = idx;
          return idx;
        }
        return lastKnownIdx;
      });
    }

    const schedule = generateTripSchedule({
      startIso,
      endIso,
      startTimeStr,
      endTimeStr,
      villages: validVillages,
      photoCount: this.photos.length,
      tz: 'WIB',
      forceReschedule: true,
      photoVillageIndices
    });

    if (!schedule || schedule.length === 0) {
      if (!silent) this.showToast('Gagal mengatur jadwal foto.', 'error');
      return;
    }

    this.photos.forEach((photo, idx) => {
      const item = schedule[idx] || schedule[0];
      const targetVillage = item.village || validVillages[0];

      photo.timeStr = item.timeStr;
      photo.time_str = item.timeStr;
      photo.desa = targetVillage.desa || photo.desa || '';
      photo.kecamatan = targetVillage.kecamatan || photo.kecamatan || '';
      const resolvedKab = (targetVillage.kabupaten || this.getVillageKabupaten(targetVillage) || this.kabupatens[0] || 'Magelang').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
      photo.kabupaten = resolvedKab;
      photo.provinsi = 'Jawa Tengah';

      if (item.isoDate) {
        targetVillage.survey_date = item.isoDate;
        targetVillage.tanggal = item.isoDate;
      }

      const baseCoords = this.getVillageCoordinates(photo.desa, photo.kabupaten);
      const jittered = applyGpsJitter(baseCoords.lat, baseCoords.lon, 5, 2000);
      photo.lat = jittered.lat;
      photo.lon = jittered.lon;

      photo.alreadyStamped = false;
      photo.is_original = false;
      photo.keep_original = false;
    });

    this.renderPhotos();
    this.updateBatchBar();
    this.updateSummaryBadge();
    this.evaluateRealtimeAudit();

    if (!silent) {
      this.showToast(`Waktu dan koordinat (radius 5m – 2km) berhasil diterapkan ke ${this.photos.length} foto.`, 'success');
    }
  }

  _applyStampBoxesSchedule({ startIso, endIso, startTimeStr, endTimeStr, quickLoc, silent = false, preserveBoxInputs = false }) {
    if (!this.stampBoxes || this.stampBoxes.length === 0) {
      this.stampBoxes = [{ id: 'sbox_1', desa: '', kecamatan: '', kabupaten: '', dusun: '', lat: '', lon: '', customAddress: '' }];
    }

    const boxVillages = this.stampBoxes.map(b => ({
      id: b.id,
      desa: (b.desa || '').trim(),
      kecamatan: (b.kecamatan || '').trim(),
      kabupaten: (b.kabupaten || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim()
    }));

    const fallbackBoxId = this.stampBoxes[0].id;
    const boxIndexById = new Map(this.stampBoxes.map((b, i) => [b.id, i]));

    const orderedRefs = [];
    this.stampBoxes.forEach((box, boxIdx) => {
      this.photos.forEach(photo => {
        const pBoxId = (photo.stampBoxId && boxIndexById.has(photo.stampBoxId)) ? photo.stampBoxId : fallbackBoxId;
        if (pBoxId === box.id) {
          photo.stampBoxId = box.id;
          orderedRefs.push({ photo, box, boxIdx });
        }
      });
    });

    if (orderedRefs.length === 0) return;

    const schedule = generateTripSchedule({
      startIso,
      endIso,
      startTimeStr,
      endTimeStr,
      villages: boxVillages,
      photoCount: orderedRefs.length,
      tz: 'WIB',
      forceReschedule: true,
      photoVillageIndices: orderedRefs.map(r => r.boxIdx)
    });

    if (!schedule || schedule.length === 0) {
      if (!silent) this.showToast('Gagal mengatur jadwal foto.', 'error');
      return;
    }

    this.stampBoxScheduleSummary = new Map();

    orderedRefs.forEach((ref, i) => {
      const { photo, box } = ref;
      const item = schedule[i] || schedule[0];

      photo.timeStr = item.timeStr;
      photo.time_str = item.timeStr;
      photo.desa = (box.desa || '').trim();
      photo.kecamatan = (box.kecamatan || '').trim();
      photo.kabupaten = (box.kabupaten || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
      photo.dusun = (box.dusun || quickLoc.dusun || '').trim();
      photo.provinsi = quickLoc.provinsi || 'Jawa Tengah';
      photo.customAddress = (box.customAddress || quickLoc.customAddress || '').trim();
      photo.address_mode = quickLoc.addressMode || 'natural';
      photo.font_scale = quickLoc.fontScale || 1.0;

      const boxLat = (box.lat || '').trim();
      const boxLon = (box.lon || '').trim();
      if (boxLat && boxLon) {
        if (quickLoc.doGpsJitter) {
          const jittered = applyGpsJitter(boxLat, boxLon, 5, 2000);
          photo.lat = jittered.lat;
          photo.lon = jittered.lon;
        } else {
          photo.lat = boxLat;
          photo.lon = boxLon;
        }
      } else {
        const baseCoords = this.getVillageCoordinates(photo.desa, photo.kabupaten);
        if (quickLoc.doGpsJitter) {
          const jittered = applyGpsJitter(baseCoords.lat, baseCoords.lon, 5, 2000);
          photo.lat = jittered.lat;
          photo.lon = jittered.lon;
        } else {
          photo.lat = baseCoords.lat;
          photo.lon = baseCoords.lon;
        }
      }

      photo.alreadyStamped = false;
      photo.is_original = false;
      photo.keep_original = false;

      const hm = `${String(item.hours).padStart(2, '0')}:${String(item.minutes).padStart(2, '0')}`;
      const existing = this.stampBoxScheduleSummary.get(box.id);
      if (!existing) {
        this.stampBoxScheduleSummary.set(box.id, {
          isoDate: item.isoDate,
          startHm: hm,
          endHm: hm,
          count: 1
        });
      } else {
        existing.endHm = hm;
        existing.count += 1;
      }
    });

    this._fillEmptyStampBoxProjections(startIso, endIso, boxVillages);

    if (preserveBoxInputs) {
      this.refreshStampBoxesLive();
    } else {
      this.renderPhotos();
    }
    this.updateBatchBar();
    this.updateSummaryBadge();
    this.evaluateRealtimeAudit();

    if (!silent) {
      this.showToast(`Waktu dan koordinat berhasil diterapkan merata ke ${orderedRefs.length} foto (${this.stampBoxes.length} kotak lokasi).`, 'success');
    }
  }

  _fillEmptyStampBoxProjections(startIso, endIso, boxVillages) {
    const emptyBoxes = this.stampBoxes.filter(b => !this.stampBoxScheduleSummary.has(b.id));
    if (emptyBoxes.length === 0) return;

    const projSchedule = generateTripSchedule({
      startIso,
      endIso,
      startTimeStr: document.getElementById('reportTripStartTime')?.value || this.tripStartTime || '09:14:23',
      endTimeStr: document.getElementById('reportTripEndTime')?.value || this.tripEndTime || '15:47:38',
      villages: boxVillages,
      photoCount: boxVillages.length,
      tz: 'WIB',
      forceReschedule: true,
      photoVillageIndices: boxVillages.map((_, idx) => idx)
    });

    this.stampBoxes.forEach((b, idx) => {
      if (!this.stampBoxScheduleSummary.has(b.id)) {
        const proj = projSchedule[idx];
        this.stampBoxScheduleSummary.set(b.id, {
          isoDate: proj?.isoDate || startIso,
          startHm: '',
          endHm: '',
          count: 0
        });
      }
    });
  }

  computeStampBoxScheduleSummary() {
    const sInput = document.getElementById('reportTripStartDate');
    const eInput = document.getElementById('reportTripEndDate');
    const startIso = sInput?.value || this.tripStartDate || this._getLocalTodayIso();
    const endIso = (this.tripMode === 'multiple') ? (eInput?.value || this.tripEndDate || startIso) : startIso;
    const boxVillages = (this.stampBoxes || []).map(b => ({
      id: b.id,
      desa: (b.desa || '').trim(),
      kecamatan: (b.kecamatan || '').trim(),
      kabupaten: (b.kabupaten || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim()
    }));
    this.stampBoxScheduleSummary = new Map();
    if (boxVillages.length > 0) {
      this._fillEmptyStampBoxProjections(startIso, endIso, boxVillages);
    }
  }

  formatStampBoxBadgeText(boxId) {
    const info = this.stampBoxScheduleSummary?.get(boxId);
    if (!info) return 'Siap Diisi';
    const dateShort = info.isoDate ? formatIndonesianDateOnly(info.isoDate) : '';
    if (info.count > 0 && info.startHm) {
      const range = info.startHm === info.endHm ? `${info.startHm} WIB` : `${info.startHm}–${info.endHm} WIB`;
      return `${dateShort} • ${range} • ${info.count} Foto`;
    }
    return `${dateShort} • 0 Foto`;
  }

  refreshStampBoxesHeaderOnly() {
    this.computeStampBoxScheduleSummary();
    (this.stampBoxes || []).forEach(box => {
      const badge = document.getElementById(`stampBoxBadge_${box.id}`);
      if (badge) badge.textContent = this.formatStampBoxBadgeText(box.id);
    });
  }

  refreshStampBoxesLive() {
    (this.stampBoxes || []).forEach(box => {
      const badge = document.getElementById(`stampBoxBadge_${box.id}`);
      if (badge) badge.textContent = this.formatStampBoxBadgeText(box.id);
    });
    this.photos.forEach(p => {
      this.renderCardStamp(p.id);
      const card = document.getElementById(`reportPhotoCard_${p.id}`);
      if (!card) return;
      const locEl = card.querySelector('.report-card-location span');
      const timeEl = card.querySelector('.report-card-time span');
      const coordsEl = card.querySelector('.report-card-coords span');
      const latF = String(p.lat || '').replace('.', ',');
      const lonF = String(p.lon || '').replace('.', ',');
      if (locEl) locEl.textContent = `${p.desa ? 'Desa ' + p.desa : 'Desa Belum Diatur'} ${p.kecamatan ? '(' + p.kecamatan + ')' : ''}`;
      if (timeEl) timeEl.textContent = p.timeStr || 'Belum di-generate';
      if (coordsEl) coordsEl.textContent = p.lat ? `${latF}, ${lonF}` : 'Koordinat menyusul';
    });
    this.updateDocumentTitlePreview();
  }

  addStampBox(initialData = null) {
    const bId = 'sbox_' + Math.random().toString(36).slice(2, 9);
    const box = {
      id: bId,
      desa: initialData?.desa || '',
      kecamatan: initialData?.kecamatan || '',
      kabupaten: initialData?.kabupaten || '',
      dusun: initialData?.dusun || '',
      lat: initialData?.lat || '',
      lon: initialData?.lon || '',
      customAddress: initialData?.customAddress || ''
    };
    this.stampBoxes.push(box);
    if (this.photos.length > 0 && !this.lockedSegments.photos) {
      this.autoGenerateAllTimestamps(true);
    } else {
      this.renderStampBoxes();
    }
    this.updateDocumentTitlePreview();
    setTimeout(() => document.getElementById(`sboxDesa_${bId}`)?.focus(), 40);
  }

  removeStampBox(boxId) {
    if (!this.stampBoxes || this.stampBoxes.length <= 1) {
      this.showToast('Minimal harus ada 1 kotak wilayah.', 'warning');
      return;
    }
    if (this.stampBoxAutocompletes) {
      ['desa_', 'kec_', 'kab_'].forEach(prefix => {
        const k = prefix + boxId;
        if (this.stampBoxAutocompletes.has(k)) {
          this.stampBoxAutocompletes.get(k).destroy();
          this.stampBoxAutocompletes.delete(k);
        }
      });
    }
    const remaining = this.stampBoxes.filter(b => b.id !== boxId);
    const fallbackId = remaining[0].id;
    let movedCount = 0;
    this.photos.forEach(p => {
      if (p.stampBoxId === boxId) {
        p.stampBoxId = fallbackId;
        movedCount++;
      }
    });
    this.stampBoxes = remaining;

    if (this.photos.length > 0 && !this.lockedSegments.photos) {
      this.autoGenerateAllTimestamps(true);
    } else {
      this.renderStampBoxes();
    }
    this.updateDocumentTitlePreview();
    if (movedCount > 0) {
      this.showToast(`${movedCount} foto dipindahkan ke Kotak #1 dan jadwal diperbarui otomatis.`, 'info');
    }
  }

  onStampBoxFieldInput(boxId, field, value) {
    const box = (this.stampBoxes || []).find(b => b.id === boxId);
    if (!box) return;
    box[field] = value;

    if (field === 'desa') {
      const match = this.getLocationMatch(value, box.kabupaten || null) || this.getLocationMatch(value, null);
      if (match) {
        if (match.kecamatan) {
          box.kecamatan = match.kecamatan;
          const kecEl = document.getElementById(`sboxKec_${boxId}`);
          if (kecEl) kecEl.value = match.kecamatan;
        }
        if (match.kabupaten) {
          const kabClean = match.kabupaten.replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
          box.kabupaten = kabClean;
          const kabEl = document.getElementById(`sboxKab_${boxId}`);
          if (kabEl) kabEl.value = kabClean;
        }
        if (match.lat && match.lon && match.lat !== '-7.500000') {
          box.lat = String(match.lat);
          box.lon = String(match.lon);
        } else {
          box.lat = '';
          box.lon = '';
        }
      }
    } else if (field === 'kecamatan') {
      const clean = (value || '').trim().toLowerCase().replace(/^kec(?:amatan)?\s+/, '');
      if (clean && this.locations?.length) {
        const match = this.locations.find(l => (l.kecamatan || '').trim().toLowerCase() === clean);
        if (match && match.kabupaten && !box.kabupaten.trim()) {
          const kabClean = match.kabupaten.replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
          box.kabupaten = kabClean;
          const kabEl = document.getElementById(`sboxKab_${boxId}`);
          if (kabEl) kabEl.value = kabClean;
        }
      }
    } else if (field === 'kabupaten') {
      box.kabupaten = (value || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
      box.lat = '';
      box.lon = '';
    }

    if (this.photos.length > 0 && !this.lockedSegments.photos) {
      this.autoGenerateAllTimestamps(true, { preserveBoxInputs: true });
    } else {
      this.refreshStampBoxesHeaderOnly();
      this.updateDocumentTitlePreview();
    }
  }

  onSelectStampBoxDesa(boxId, item) {
    const box = (this.stampBoxes || []).find(b => b.id === boxId);
    if (!box || !item) return;
    box.desa = item.desa || '';
    box.kecamatan = item.kecamatan || '';
    box.kabupaten = (item.kabupaten || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();

    const exactLoc = (this.locations || []).find(l =>
      (l.desa || '').trim().toLowerCase() === box.desa.trim().toLowerCase() &&
      (l.kecamatan || '').trim().toLowerCase() === box.kecamatan.trim().toLowerCase() &&
      (l.kabupaten || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim().toLowerCase() === box.kabupaten.toLowerCase()
    ) || this.getLocationMatch(box.desa, box.kabupaten);

    if (exactLoc && exactLoc.lat && exactLoc.lon && exactLoc.lat !== '-7.500000') {
      box.lat = String(exactLoc.lat);
      box.lon = String(exactLoc.lon);
    } else {
      box.lat = '';
      box.lon = '';
    }

    const dEl = document.getElementById(`sboxDesa_${boxId}`);
    const kEl = document.getElementById(`sboxKec_${boxId}`);
    const kbEl = document.getElementById(`sboxKab_${boxId}`);
    if (dEl) dEl.value = box.desa;
    if (kEl) kEl.value = box.kecamatan;
    if (kbEl) kbEl.value = box.kabupaten;

    if (this.photos.length > 0 && !this.lockedSegments.photos) {
      this.autoGenerateAllTimestamps(true, { preserveBoxInputs: true });
    } else {
      this.refreshStampBoxesHeaderOnly();
      this.updateDocumentTitlePreview();
    }
  }

  onSelectStampBoxKec(boxId, kec) {
    const box = (this.stampBoxes || []).find(b => b.id === boxId);
    if (!box) return;
    const kEl = document.getElementById(`sboxKec_${boxId}`);
    if (kEl) kEl.value = kec || '';
    this.onStampBoxFieldInput(boxId, 'kecamatan', kec || '');
  }

  onSelectStampBoxKab(boxId, kab) {
    const kabClean = (kab || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
    const kbEl = document.getElementById(`sboxKab_${boxId}`);
    if (kbEl) kbEl.value = kabClean;
    this.onStampBoxFieldInput(boxId, 'kabupaten', kabClean);
  }

  openStampBoxMapPicker(boxId) {
    if (typeof window.openMapPicker !== 'function') return;
    window.openMapPicker(null, null, (lat, lon, addr) => {
      this.applyMapToStampBox(boxId, lat, lon, addr);
    }, 'stampBox');
  }

  applyMapToStampBox(boxId, lat, lon, addr = {}) {
    const box = (this.stampBoxes || []).find(b => b.id === boxId);
    if (!box) return;
    if (addr.desa) box.desa = addr.desa;
    if (addr.kec) box.kecamatan = addr.kec;
    if (addr.kab) box.kabupaten = addr.kab.replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
    if (addr.dusun) box.dusun = addr.dusun;
    if (addr.full) box.customAddress = addr.full;
    box.lat = String(lat);
    box.lon = String(lon);

    if (this.photos.length > 0 && !this.lockedSegments.photos) {
      this.autoGenerateAllTimestamps(true);
    } else {
      this.renderStampBoxes();
    }
    this.updateDocumentTitlePreview();
    this.showToast(`Lokasi Kotak diperbarui dari peta (${box.desa || lat}).`, 'success');
  }

  movePhotosToStampBox(photoIds, targetBoxId) {
    if (!photoIds || photoIds.length === 0) return;
    const targetBox = (this.stampBoxes || []).find(b => b.id === targetBoxId);
    if (!targetBox) return;

    const idSet = new Set(photoIds);
    let changed = 0;
    this.photos.forEach(p => {
      if (idSet.has(p.id) && p.stampBoxId !== targetBoxId) {
        p.stampBoxId = targetBoxId;
        changed++;
      }
    });

    if (changed === 0) return;

    if (!this.lockedSegments.photos) {
      this.autoGenerateAllTimestamps(true);
    } else {
      this.renderStampBoxes();
    }
    const label = targetBox.desa ? `Desa ${targetBox.desa}` : `Kotak #${this.stampBoxes.findIndex(b => b.id === targetBoxId) + 1}`;
    this.showToast(`${changed} foto dipindahkan ke ${label}. Jadwal disesuaikan otomatis.`, 'success');
  }

  getVillageCoordinates(desaName, kabName) {
    const cleanDesa = (desaName || '').trim().toLowerCase().replace(/^(?:desa|kelurahan)\s+/i, '');
    const cleanKab = (kabName || this.kabupaten || '').trim().toLowerCase().replace(/^(?:kabupaten|kota)\s+/i, '');

    if (cleanDesa && this.locations && this.locations.length > 0) {
      const locMatch = this.locations.find(loc => {
        const dKey = (loc.desa || '').trim().toLowerCase();
        const kKey = (loc.kabupaten || '').trim().toLowerCase().replace(/^(?:kabupaten|kota)\s+/i, '');
        if (cleanKab) {
          return dKey === cleanDesa && (kKey === cleanKab || kKey.includes(cleanKab) || cleanKab.includes(kKey));
        }
        return dKey === cleanDesa;
      }) || this.locations.find(loc => (loc.desa || '').trim().toLowerCase() === cleanDesa);

      if (locMatch && locMatch.lat && locMatch.lon && locMatch.lat !== '-7.500000') {
        return { lat: String(locMatch.lat), lon: String(locMatch.lon) };
      }
    }

    if (cleanKab && KABUPATEN_COORDS_FRONTEND) {
      if (KABUPATEN_COORDS_FRONTEND[cleanKab]) {
        return {
          lat: KABUPATEN_COORDS_FRONTEND[cleanKab].lat,
          lon: KABUPATEN_COORDS_FRONTEND[cleanKab].lon
        };
      }
      for (const [k, coords] of Object.entries(KABUPATEN_COORDS_FRONTEND)) {
        if (cleanKab.includes(k) || k.includes(cleanKab)) {
          return { lat: coords.lat, lon: coords.lon };
        }
      }
    }

    return { lat: '-7.500000', lon: '110.500000' };
  }

  addVillage(data = null) {
    if (this.lockedSegments.villages) {
      this.showToast('Segmen Data Desa sedang terkunci.', 'warning');
      return;
    }
    const vId = 'v_' + Math.random().toString(36).slice(2, 11);
    const defKab = (this.kabupatens.length > 0)
      ? (this.kabupatens[this.villages.length % this.kabupatens.length] || this.kabupatens[0])
      : (this.kabupaten ? this.kabupaten.split(',')[0].trim() : 'Magelang');
    const v = data || {
      id: vId,
      desa: '',
      kecamatan: '',
      kabupaten: defKab,
      notes: '',
      narrative: ''
    };
    if (!v.id) v.id = vId;
    if (!v.kabupaten) v.kabupaten = defKab;
    this.villages.push(v);
    this.renderVillages();
    this.updateQuickVillageTargetOptions();
    this.updateSummaryBadge();
  }

  removeVillage(id) {
    if (this.lockedSegments.villages) {
      this.showToast('Segmen Data Desa sedang terkunci.', 'warning');
      return;
    }
    if (this.villages.length <= 1) {
      this.showToast('Dokumen minimal harus memuat satu desa.', 'warning');
      return;
    }
    if (this.villageAutocompletes) {
      ['desa_', 'kec_'].forEach(prefix => {
        const key = prefix + id;
        if (this.villageAutocompletes.has(key)) {
          this.villageAutocompletes.get(key).destroy();
          this.villageAutocompletes.delete(key);
        }
      });
    }
    this.villages = this.villages.filter(v => v.id !== id);
    this.renderVillages();
    this.updateQuickVillageTargetOptions();
    this.updateSummaryBadge();
  }

  renderVillages() {
    const container = document.getElementById('reportVillagesContainer');
    if (!container) return;

    if (this.villageAutocompletes) {
      this.villageAutocompletes.forEach(ac => ac.destroy());
      this.villageAutocompletes.clear();
    }

    const isMultiKab = this.kabupatens.length > 1;

    container.innerHTML = this.villages.map((v, idx) => {
      if (!v.kabupaten || !v.kabupaten.trim()) {
        v.kabupaten = this.getVillageKabupaten(v);
      }
      const vKab = this.getVillageKabupaten(v);
      return `
      <div class="village-card" id="card_${v.id}">
        <div class="village-card-header">
          <div class="village-header-left">
            <span class="village-index-badge">Desa #${idx + 1}</span>
            <span class="village-kab-badge" id="vKabBadge_${v.id}" style="${isMultiKab ? '' : 'display:none;'}">
              Kab. ${this.escapeHtml(vKab)}
            </span>
            <strong class="village-title" id="vTitle_${v.id}">
              ${v.desa ? 'Desa ' + this.escapeHtml(v.desa) : 'Desa Baru'}
              ${v.kecamatan ? ' (' + this.escapeHtml(v.kecamatan) + ')' : ''}
            </strong>
          </div>
          <div class="village-header-right">
            ${this.villages.length > 1 ? `
              <button type="button" class="btn btn-ghost btn-xs text-danger" onclick="window.reportBuilder.removeVillage('${v.id}')" title="Hapus desa ini">
                Hapus
              </button>
            ` : ''}
          </div>
        </div>

        ${isMultiKab ? `
        <div class="form-row village-loc-grid village-loc-grid-3" style="margin-bottom:8px;">
          <div class="form-group" style="margin-bottom:0; position:relative;">
            <label class="form-label">Kabupaten</label>
            <select id="kab_${v.id}" class="form-select form-input-sm" onchange="window.reportBuilder.onVillageFieldChange('${v.id}', 'kabupaten', this.value)">
              ${this.renderVillageKabOptions(v.kabupaten)}
            </select>
          </div>
          <div class="form-group" style="margin-bottom:0; position:relative;">
            <label class="form-label">Nama Desa</label>
            <input type="text" id="desa_${v.id}" class="form-input form-input-sm" value="${this.escapeHtml(v.desa)}" placeholder="Nama desa..." autocomplete="off" oninput="window.reportBuilder.onVillageFieldChange('${v.id}', 'desa', this.value)">
          </div>
          <div class="form-group" style="margin-bottom:0; position:relative;">
            <label class="form-label">Kecamatan</label>
            <input type="text" id="kec_${v.id}" class="form-input form-input-sm" value="${this.escapeHtml(v.kecamatan)}" placeholder="Kecamatan (autofill)..." autocomplete="off" oninput="window.reportBuilder.onVillageFieldChange('${v.id}', 'kecamatan', this.value)">
          </div>
        </div>
        ` : `
        <div class="form-row form-grid-2" style="margin-bottom:8px;">
          <div class="form-group" style="margin-bottom:0; position:relative;">
            <label class="form-label">Nama Desa</label>
            <input type="text" id="desa_${v.id}" class="form-input form-input-sm" value="${this.escapeHtml(v.desa)}" placeholder="Nama desa..." autocomplete="off" oninput="window.reportBuilder.onVillageFieldChange('${v.id}', 'desa', this.value)">
          </div>
          <div class="form-group" style="margin-bottom:0; position:relative;">
            <label class="form-label">Kecamatan</label>
            <input type="text" id="kec_${v.id}" class="form-input form-input-sm" value="${this.escapeHtml(v.kecamatan)}" placeholder="Kecamatan (autofill)..." autocomplete="off" oninput="window.reportBuilder.onVillageFieldChange('${v.id}', 'kecamatan', this.value)">
          </div>
        </div>
        `}

        <div class="form-group" style="margin-bottom:0;">
          <label class="form-label">Catatan Lapangan</label>
          <textarea class="form-textarea" rows="3" placeholder="Catatan lapangan..." oninput="window.reportBuilder.onVillageFieldChange('${v.id}', 'notes', this.value)">${this.escapeHtml(v.notes)}</textarea>
        </div>
      </div>
    `;
    }).join('');

    this.initVillageAutocompletes();
  }

  onSelectDesaPreset(villageId, selectedValue) {
    if (!selectedValue) return;
    const parts = selectedValue.split('|');
    const desaName = parts[0] || '';
    const kecName = parts[1] || '';
    const kabName = parts[2] || '';

    const v = this.villages.find(item => item.id === villageId);
    if (!v) return;

    v.desa = desaName;
    v.kecamatan = kecName;
    v.narrative = '';
    const kabClean = kabName.replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
    if (kabClean) {
      v.kabupaten = kabClean;
      if (!this.kabupatens.some(k => k.toLowerCase() === kabClean.toLowerCase())) {
        this.addKabupaten(kabClean);
      }
    }

    const inpDesa = document.getElementById(`desa_${v.id}`);
    const inpKec = document.getElementById(`kec_${v.id}`);
    const selKab = document.getElementById(`kab_${v.id}`);
    const vTitle = document.getElementById(`vTitle_${v.id}`);
    const vKabBadge = document.getElementById(`vKabBadge_${v.id}`);

    if (inpDesa) inpDesa.value = desaName;
    if (inpKec) inpKec.value = kecName;
    if (selKab && kabClean) selKab.value = kabClean;
    if (vKabBadge) {
      vKabBadge.textContent = `Kab. ${kabClean || this.getVillageKabupaten(v)}`;
      vKabBadge.style.display = this.kabupatens.length > 1 ? 'inline-block' : 'none';
    }
    if (vTitle) {
      vTitle.textContent = `Desa ${desaName}${kecName ? ' (' + kecName + ')' : ''}`;
    }

    this.updateQuickVillageTargetOptions();
    this.syncPhotosToVillages();
    this.updateSummaryBadge();
  }

  syncPhotosToVillages() {
    if (!this.photos || this.photos.length === 0) return;
    const validVillages = this.villages.filter(v => v.desa && v.desa.trim());
    if (validVillages.length === 0) return;

    if (this.areAllDatesFilled() && !this.lockedSegments.photos) {
      this.autoGenerateAllTimestamps(true);
      return;
    }

    const numVillages = validVillages.length;
    const basePerVillage = Math.floor(this.photos.length / numVillages);
    const remVillage = this.photos.length % numVillages;

    let pIdx = 0;
    for (let vIdx = 0; vIdx < numVillages; vIdx++) {
      const count = basePerVillage + (vIdx < remVillage ? 1 : 0);
      const targetV = validVillages[vIdx];
      for (let c = 0; c < count; c++) {
        if (pIdx < this.photos.length) {
          const p = this.photos[pIdx];
          p.desa = targetV.desa || p.desa || '';
          p.kecamatan = targetV.kecamatan || p.kecamatan || '';
          p.kabupaten = (targetV.kabupaten || this.getVillageKabupaten(targetV) || this.kabupatens[0] || 'Magelang').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
          const baseCoords = this.getVillageCoordinates(p.desa, p.kabupaten);
          const jittered = applyGpsJitter(baseCoords.lat, baseCoords.lon, 5, 2000);
          p.lat = jittered.lat;
          p.lon = jittered.lon;
          pIdx++;
        }
      }
    }
    this.renderPhotos();
  }

  onVillageFieldChange(id, field, value) {
    const v = this.villages.find(item => item.id === id);
    if (!v) return;

    v[field] = value;
    if (field === 'notes') {
      v.narrative = '';
    }

    if (field === 'kabupaten') {
      const kabClean = (value || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
      v.kabupaten = kabClean;
      const vKabBadge = document.getElementById(`vKabBadge_${id}`);
      if (vKabBadge) vKabBadge.textContent = `Kab. ${kabClean}`;
      if (kabClean && !this.kabupatens.some(k => k.toLowerCase() === kabClean.toLowerCase())) {
        this.addKabupaten(kabClean);
      }
      this.updateQuickVillageTargetOptions();
      this.syncPhotosToVillages();
    }

    if (field === 'desa') {
      const match = this.getLocationMatch(value);
      if (match && match.kecamatan) {
        v.kecamatan = match.kecamatan;
        const inpKec = document.getElementById(`kec_${id}`);
        if (inpKec) inpKec.value = match.kecamatan;

        if (match.kabupaten) {
          const kabClean = match.kabupaten.replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
          v.kabupaten = kabClean;
          const selKab = document.getElementById(`kab_${id}`);
          if (selKab) selKab.value = kabClean;
          const vKabBadge = document.getElementById(`vKabBadge_${id}`);
          if (vKabBadge) {
            vKabBadge.textContent = `Kab. ${kabClean}`;
            vKabBadge.style.display = this.kabupatens.length > 1 ? 'inline-block' : 'none';
          }
          if (!this.kabupatens.some(k => k.toLowerCase() === kabClean.toLowerCase())) {
            this.addKabupaten(kabClean);
          }
        }
      }
    }

    if (field === 'desa' || field === 'kecamatan') {
      const titleEl = document.getElementById(`vTitle_${id}`);
      if (titleEl) {
        titleEl.textContent = `${v.desa ? 'Desa ' + v.desa : 'Desa Baru'}${v.kecamatan ? ' (' + v.kecamatan + ')' : ''}`;
      }
      this.updateQuickVillageTargetOptions();
      if (field === 'desa' && v.desa) {
        this.syncPhotosToVillages();
      }
    }
    this.updateSummaryBadge();
  }

  setQuickPanelOpen(isOpen) {
    if (!this.quickPanel) return;
    this.quickPanel.classList.toggle('collapsed', !isOpen);
    this.quickPanel.style.display = isOpen ? 'block' : 'none';
    if (this.quickToggleText) {
      this.quickToggleText.textContent = isOpen ? 'Tutup Pengaturan' : 'Pengaturan Lanjutan';
    }
  }

  toggleQuickPanel() {
    if (!this.quickPanel) return;
    const shouldOpen = this.quickPanel.classList.contains('collapsed');
    this.setQuickPanelOpen(shouldOpen);
  }

  updateQuickVillageTargetOptions() {
    if (!this.quickVillageTarget) return;
    const currentVal = this.quickVillageTarget.value || 'preserve';
    const validVillages = this.villages.filter(v => v.desa && v.desa.trim());

    let html = `<option value="preserve"${currentVal === 'preserve' ? ' selected' : ''}>Pertahankan Wilayah Tiap Foto</option>`;
    validVillages.forEach(v => {
      const dName = v.desa.trim();
      const kName = (v.kecamatan || '').trim();
      const vKab = (v.kabupaten || this.kabupatens[0] || '').trim();
      let label = `Desa ${dName}`;
      if (this.kabupatens.length > 1 && vKab) {
        label += ` (${kName ? kName + ', ' : ''}Kab. ${vKab})`;
      } else if (kName) {
        label += ` (${kName})`;
      }
      const isSel = currentVal.toLowerCase() === dName.toLowerCase() ? ' selected' : '';
      html += `<option value="${this.escapeHtml(dName)}"${isSel}>${this.escapeHtml(label)}</option>`;
    });

    this.quickVillageTarget.innerHTML = html;
  }

  onVillageTargetChange(val) {
    if (!val || val === 'preserve') return;
    const matched = this.villages.find(v => (v.desa || '').trim().toLowerCase() === val.toLowerCase());
    if (matched) {
      if (this.quickDesa) this.quickDesa.value = matched.desa || '';
      if (this.quickKec) this.quickKec.value = matched.kecamatan || '';
      const resolvedKab = (matched.kabupaten || this.getVillageKabupaten(matched) || this.kabupatens[0] || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
      if (this.quickKab) this.quickKab.value = resolvedKab;
      this.onQuickDesaInput(matched.desa);
      if (matched.survey_date && this.quickDate) {
        this.quickDate.value = matched.survey_date;
        this.syncDateInputColor(this.quickDate);
      }
    }
  }

  onSelectQuickDesa(item) {
    if (!item) return;
    if (this.quickDesa) this.quickDesa.value = item.desa || '';
    if (this.quickKec) this.quickKec.value = item.kecamatan || '';
    const kabClean = (item.kabupaten || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
    if (this.quickKab) this.quickKab.value = kabClean;

    const exactLoc = (this.locations || []).find(l =>
      (l.desa || '').trim().toLowerCase() === (item.desa || '').trim().toLowerCase() &&
      (l.kecamatan || '').trim().toLowerCase() === (item.kecamatan || '').trim().toLowerCase() &&
      (l.kabupaten || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim().toLowerCase() === kabClean.toLowerCase()
    ) || this.getLocationMatch(item.desa, item.kabupaten);

    if (exactLoc && exactLoc.lat && exactLoc.lon && exactLoc.lat !== '-7.500000') {
      if (this.quickLat) this.quickLat.value = String(exactLoc.lat);
      if (this.quickLon) this.quickLon.value = String(exactLoc.lon);
    }
    if (this.studioMode === 'stamp') {
      this.updateDocumentTitlePreview();
    }
  }

  onSelectQuickKec(kec) {
    if (this.quickKec) this.quickKec.value = kec || '';
    this.onQuickKecInput(kec || '');
  }

  onSelectQuickKab(kab) {
    const kabClean = (kab || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
    if (this.quickKab) this.quickKab.value = kabClean;
  }

  onQuickDesaInput(val) {
    const match = this.getLocationMatch(val, this.quickKab?.value || null);
    if (match) {
      if (match.kecamatan && this.quickKec) {
        this.quickKec.value = match.kecamatan;
      }
      if (match.kabupaten && this.quickKab) {
        this.quickKab.value = match.kabupaten.replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
      }
      if (match.lat && match.lon && match.lat !== '-7.500000') {
        if (this.quickLat) this.quickLat.value = String(match.lat);
        if (this.quickLon) this.quickLon.value = String(match.lon);
      }
    }
    if (this.studioMode === 'stamp') {
      this.updateDocumentTitlePreview();
    }
  }

  onQuickKecInput(val) {
    if (!val || !this.locations || this.locations.length === 0) return;
    const clean = val.trim().toLowerCase().replace(/^kec(?:amatan)?\s+/, '');
    if (!clean) return;
    const match = this.locations.find(l => (l.kecamatan || '').trim().toLowerCase() === clean);
    if (match && match.kabupaten && this.quickKab && !this.quickKab.value.trim()) {
      this.quickKab.value = match.kabupaten.replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
    }
  }

  onTimeModeChange(mode) {
    if (this.quickEndDateGroup) {
      this.quickEndDateGroup.style.display = (mode === 'multiday') ? 'flex' : 'none';
    }
    if (this.quickEndTimeGroup) {
      this.quickEndTimeGroup.style.display = (mode === 'multiday') ? 'flex' : 'none';
    }
    const labelDate = document.getElementById('reportQuickDateLabel');
    if (labelDate) {
      labelDate.textContent = (mode === 'multiday') ? 'Tanggal Mulai' : 'Tanggal';
    }
  }

  applyQuickSetup(target = 'all') {
    if (this.photos.length === 0) {
      this.showToast('Belum ada foto dokumentasi yang diunggah.', 'warning');
      return;
    }

    let targetPhotos = [];
    if (target === 'selected') {
      if (this.selectedPhotoIds.size === 0) {
        this.showToast('Pilih minimal satu foto terlebih dahulu.', 'warning');
        return;
      }
      targetPhotos = this.photos.filter(p => this.selectedPhotoIds.has(p.id));
    } else {
      targetPhotos = this.photos;
    }

    const villageTarget = this.quickVillageTarget?.value || 'preserve';
    const desa = (this.quickDesa?.value || '').trim();
    const kec = (this.quickKec?.value || '').trim();
    const dusun = (this.quickDusun?.value || '').trim();
    const kab = (this.quickKab?.value || this.kabupaten || '').trim();
    const prov = (this.quickProv?.value || 'Jawa Tengah').trim();

    const isoDate = this.quickDate?.value || this.getSurveyIsoDate() || this._getLocalTodayIso();
    const baseTime = this.quickTime?.value || '09:14:23';
    const timeMode = this.quickTimeMode?.value || 'sequential';

    const lat = (this.quickLat?.value || '').trim();
    const lon = (this.quickLon?.value || '').trim();
    const doGpsJitter = this.quickGpsJitter ? this.quickGpsJitter.checked : true;
    const fontScale = parseFloat(this.quickFontScale?.value || 1.0) || 1.0;
    const customAddr = (this.quickCustomAddress?.value || '').trim();
    const addrMode = this.quickAddressMode?.value || 'natural';

    let timestamps = [];
    if (timeMode === 'multiday') {
      const endIso = this.quickEndDate?.value || isoDate;
      const endTime = this.quickEndTime?.value || '15:00:00';
      timestamps = generateMultiDayTimeline(isoDate, endIso, targetPhotos.length, baseTime, endTime, 'WIB');
    } else if (timeMode === 'sequential') {
      timestamps = generateSequentialTimestamps(isoDate, baseTime, targetPhotos.length, 3, 7, 'WIB');
    } else if (timeMode === 'jitter') {
      const baseStr = formatIndonesianTimestamp(isoDate, baseTime, 'WIB');
      for (let i = 0; i < targetPhotos.length; i++) {
        timestamps.push(applyTimeJitter(baseStr, -45, 45));
      }
    } else {
      const exactStr = formatIndonesianTimestamp(isoDate, baseTime, 'WIB');
      for (let i = 0; i < targetPhotos.length; i++) {
        timestamps.push(exactStr);
      }
    }

    const hasNamedVillages = this.villages.some(v => v.desa && v.desa.trim());
    const shouldPreserveVillage = (this.studioMode !== 'stamp' && villageTarget === 'preserve' && hasNamedVillages);

    targetPhotos.forEach((p, idx) => {
      if (!shouldPreserveVillage) {
        if (desa) p.desa = desa;
        if (kec) p.kecamatan = kec;
      }
      if (dusun) p.dusun = dusun;
      if (kab) p.kabupaten = kab.replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
      if (prov) p.provinsi = prov;
      if (customAddr) p.customAddress = customAddr;
      p.address_mode = addrMode;

      if (timestamps[idx]) p.timeStr = timestamps[idx];
      p.font_scale = fontScale;
      p.alreadyStamped = false;
      p.is_original = false;

      if (lat && lon) {
        if (doGpsJitter) {
          const jittered = applyGpsJitter(lat, lon, 5, 2000);
          p.lat = jittered.lat;
          p.lon = jittered.lon;
        } else {
          p.lat = lat;
          p.lon = lon;
        }
      } else if (doGpsJitter) {
        const baseCoords = this.getVillageCoordinates(p.desa || desa, p.kabupaten || kab);
        const jittered = applyGpsJitter(baseCoords.lat, baseCoords.lon, 5, 2000);
        p.lat = jittered.lat;
        p.lon = jittered.lon;
      }
    });

    this.renderPhotos();
    this.updateBatchBar();
    this.updateDocumentTitlePreview();
    this.showToast(`Pengaturan berhasil diterapkan ke ${targetPhotos.length} foto.`, 'success');
  }

  async downloadStampedPhotos(scope = 'all', singlePhotoId = null) {
    if (this.isExportingPhotos) return;
    if (!this.photos || this.photos.length === 0) {
      this.showToast('Belum ada foto yang diunggah.', 'warning');
      return;
    }

    let targetPhotos = [];
    if (scope === 'single' && singlePhotoId) {
      const found = this.photos.find(p => p.id === singlePhotoId);
      if (found) targetPhotos = [found];
    } else if (scope === 'selected') {
      if (this.selectedPhotoIds.size === 0) {
        this.showToast('Pilih minimal satu foto terlebih dahulu.', 'warning');
        return;
      }
      targetPhotos = this.photos.filter(p => this.selectedPhotoIds.has(p.id));
    } else {
      targetPhotos = this.photos;
    }

    if (targetPhotos.length === 0) {
      this.showToast('Foto target tidak ditemukan.', 'warning');
      return;
    }

    const ctaBtn = (scope === 'all')
      ? document.getElementById('btnDownloadStampedPhotos')
      : (scope === 'selected' ? document.getElementById('btnBatchDownloadPhotos') : null);
    const origHtml = ctaBtn ? ctaBtn.innerHTML : '';
    if (ctaBtn) {
      ctaBtn.disabled = true;
      ctaBtn.innerHTML = `
        <span class="spinner-border spinner-border-sm" role="status" style="width:13px; height:13px; border-width:2px; display:inline-block; border-radius:50%; border-top-color:#fff; animation:spin 0.6s linear infinite; margin-right:6px;"></span>
        Menyiapkan ${targetPhotos.length > 1 ? 'ZIP...' : 'Foto...'}
      `;
    }
    this.isExportingPhotos = true;

    try {
      const quickLoc = this.getEffectiveQuickLocation();
      const firstPhoto = targetPhotos[0];
      const archiveDesaRaw = (firstPhoto.desa || quickLoc.desa || 'Foto').trim().replace(/^desa\s+/i, '');
      const archiveDesa = archiveDesaRaw.replace(/[^A-Za-z0-9_-]+/g, '_') || 'Foto';
      const archiveDate = (this.tripStartDate || quickLoc.isoDate || this._getLocalTodayIso()).replace(/[^0-9-]+/g, '');
      const archiveName = `Timestamp_${archiveDesa}_${archiveDate}`;

      const payload = {
        archive_name: archiveName,
        photos: targetPhotos.map(p => {
          let pKab = p.kabupaten || quickLoc.kabupaten || '';
          if (!pKab && p.desa) {
            const vMatch = this.villages.find(v => (v.desa || '').trim().toLowerCase() === (p.desa || '').trim().toLowerCase());
            if (vMatch && vMatch.kabupaten) pKab = vMatch.kabupaten;
          }
          if (!pKab && this.studioMode !== 'stamp') {
            pKab = this.kabupatens[0] || this.kabupaten || 'Magelang';
          }
          return {
            dataUrl: p.dataUrl,
            filename: p.filename,
            time_str: p.timeStr || p.time_str || '',
            lat: p.lat || '',
            lon: p.lon || '',
            dusun: p.dusun || '',
            desa: p.desa || '',
            kecamatan: p.kecamatan || '',
            kabupaten: pKab,
            provinsi: p.provinsi || 'Jawa Tengah',
            custom_address: p.customAddress || '',
            address_mode: p.address_mode || 'natural',
            font_scale: p.font_scale || 1.0,
            already_stamped: !!(p.is_original || p.alreadyStamped),
            is_original: !!(p.is_original || p.alreadyStamped),
            keep_original: !!(p.is_original || p.alreadyStamped)
          };
        })
      };

      const res = await fetch('/api/photo/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        this.showToast(errData?.error || `Gagal mengekspor foto (Status ${res.status}).`, 'error');
        return;
      }

      const blob = await res.blob();
      const disp = res.headers.get('Content-Disposition') || '';
      const fnMatch = disp.match(/filename\*?=(?:UTF-8'')?["']?([^"';\n]+)["']?/i);
      const fallbackName = targetPhotos.length === 1
        ? `${(firstPhoto.filename || 'foto').replace(/\.[^.]+$/, '')}_stamped.jpg`
        : `${archiveName}.zip`;
      const downloadName = fnMatch ? decodeURIComponent(fnMatch[1].trim()) : fallbackName;

      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = downloadName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);

      this.showToast(
        targetPhotos.length === 1
          ? `Foto "${downloadName}" berhasil diunduh.`
          : `${targetPhotos.length} foto berstempel berhasil diunduh (${downloadName}).`,
        'success'
      );
    } catch (e) {
      this.showToast('Gagal mengekspor foto: ' + (e.message || 'Periksa koneksi server.'), 'error');
    } finally {
      this.isExportingPhotos = false;
      if (ctaBtn) {
        ctaBtn.disabled = false;
        ctaBtn.innerHTML = origHtml;
      }
      this.updateBatchBar();
    }
  }

  async handleExistingDocxUpload(event) {
    const rawFiles = event.target.files ? Array.from(event.target.files) : [];
    if (rawFiles.length === 0) return;

    if (rawFiles.length > 3) {
      this.showToast('Maksimal 3 dokumen yang dapat digabungkan sekaligus.', 'warning');
      event.target.value = '';
      return;
    }

    for (const f of rawFiles) {
      if (!f.name.toLowerCase().endsWith('.docx')) {
        this.showToast(`Berkas "${f.name}" bukan berkas Word (.docx).`, 'warning');
        event.target.value = '';
        return;
      }
    }

    const isMultiple = rawFiles.length > 1;
    const btn = document.getElementById('btnUploadExistingDocx');
    const origBtnHtml = btn ? btn.innerHTML : '';
    if (btn) {
      btn.disabled = true;
      btn.innerHTML = `
        <span class="spinner-border spinner-border-sm" role="status" style="width:13px; height:13px; border-width:2px; display:inline-block; border-radius:50%; border:2px solid #38bdf8; border-top-color:transparent; animation:spin 0.6s linear infinite; margin-right:4px;"></span>
        <span>${isMultiple ? `Menggabungkan ${rawFiles.length} Dokumen...` : 'Membaca Dokumen...'}</span>
      `;
    }

    try {
      const formData = new FormData();
      for (const f of rawFiles) {
        formData.append('files', f);
      }
      formData.append('file', rawFiles[0]);

      const res = await fetch('/api/report/import_existing_docx', {
        method: 'POST',
        body: formData
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error((errJson && errJson.error) || `Server status ${res.status}`);
      }

      const data = await res.json();
      if (!data.success) {
        throw new Error(data.error || 'Gagal memproses dokumen eksisting');
      }

      const rep = data.report_data || {};

      if (!this.lockedSegments.administrasi) {
        if (Array.isArray(rep.kabupatens) && rep.kabupatens.length > 0) {
          this.setKabupatens(rep.kabupatens);
        } else if (rep.kabupaten) {
          this.setKabupatens(rep.kabupaten);
        } else {
          this.setKabupatens([]);
        }
        this.tahun = rep.tahun || '2026';
        this.tanggalSpt = rep.tanggal_spt || '';
        this.tanggalLaporan = rep.tanggal_laporan || '';
        this.tempatPembuatan = rep.tempat_pembuatan || 'Semarang';

        const thnInp = document.getElementById('reportTahun');
        if (thnInp) thnInp.value = this.tahun;
        this.setReportNomorSpt(rep.nomor_spt || '');
        this.setReportTanggalSpt(this.tanggalSpt);

        this.tripStartDate = rep.trip_start_date || this.tanggalSpt || '';
        this.tripEndDate = rep.trip_end_date || '';
        if (!this.tanggalSpt && this.tripStartDate) {
          this.setReportTanggalSpt(this.tripStartDate);
        }
        const sTrip = document.getElementById('reportTripStartDate');
        if (sTrip) sTrip.value = this.tripStartDate;
        const eTrip = document.getElementById('reportTripEndDate');
        if (eTrip) eTrip.value = this.tripEndDate;

        if (this.tripEndDate && this.tripStartDate && this.tripEndDate !== this.tripStartDate) {
          this._lastMultiSpanDays = Math.max(1, this._diffCalendarDays(this.tripStartDate, this.tripEndDate));
          this.setTripMode('multiple', false);
        } else {
          this.setTripMode('single', false);
        }

        if (this.tanggalLaporan) {
          this.setReportTanggalLaporan(this.tanggalLaporan, false);
          this.updateTanggalSptPreview();
        } else {
          this.onTripDatesChange();
        }
      }

      if (!this.lockedSegments.pelaksana) {
        this.includePelaksana = rep.include_pelaksana !== false;
        this.pelaksanaList = Array.isArray(rep.pelaksana) ? [...rep.pelaksana] : [];
        const chkPelaksana = document.getElementById('reportIncludePelaksana');
        if (chkPelaksana) chkPelaksana.checked = this.includePelaksana;
        const pContainer = document.getElementById('reportPelaksanaContainer');
        if (pContainer) pContainer.style.display = this.includePelaksana ? 'block' : 'none';
        this.renderPelaksanaList();
      }

      if (!this.lockedSegments.villages) {
        if (rep.villages && rep.villages.length > 0) {
          const merged = [];
          const seen = new Map();
          for (const v of rep.villages) {
            const dName = (v.desa || '').trim();
            if (!dName) continue;
            const key = dName.toLowerCase();
            if (seen.has(key)) {
              const existing = seen.get(key);
              const mergeText = (oldT, newT) => {
                const s1 = (oldT || '').trim();
                const s2 = (newT || '').trim();
                if (!s1) return s2;
                if (!s2) return s1;
                if (s1 === s2 || s1.includes(s2)) return s1;
                if (s2.includes(s1)) return s2;
                return s1 + '\n\n' + s2;
              };
              existing.notes = mergeText(existing.notes, v.notes);
              existing.narrative = mergeText(existing.narrative, v.narrative);
              if (!existing.kecamatan && v.kecamatan) existing.kecamatan = v.kecamatan;
              if (!existing.kabupaten && v.kabupaten) existing.kabupaten = v.kabupaten;
            } else {
              const item = {
                id: 'v_' + Math.random().toString(36).slice(2, 11),
                desa: dName,
                kecamatan: v.kecamatan || '',
                kabupaten: v.kabupaten || '',
                notes: v.notes || '',
                narrative: v.narrative || ''
              };
              seen.set(key, item);
              merged.push(item);
              if (item.kabupaten && !this.kabupatens.some(k => k.toLowerCase() === item.kabupaten.toLowerCase())) {
                this.addKabupaten(item.kabupaten);
              }
            }
          }
          this.villages = merged.length > 0 ? merged : [
            {
              id: 'v_init',
              desa: '',
              kecamatan: '',
              kabupaten: this.kabupatens[0] || '',
              notes: '',
              narrative: ''
            }
          ];
        } else {
          this.villages = [
            { id: 'v_init', desa: '', kecamatan: '', kabupaten: '', notes: '', narrative: '' }
          ];
        }
        this.renderVillages();
        this.updateQuickVillageTargetOptions();
      }

      if (!this.lockedSegments.photos) {
        this.photos = [];
        this.selectedPhotoIds.clear();
        this.imageCache.clear();

        const datesComplete = this.areAllDatesFilled();
        if (data.photos && data.photos.length > 0) {
          for (const p of data.photos) {
            const pId = 'p_' + Math.random().toString(36).slice(2, 11);
            const hasTs = !!p.has_timestamp;
            const autoCroppedUrl = (hasTs && p.cropped_url) ? p.cropped_url : '';
            const assignedTimeStr = (hasTs || datesComplete) ? (p.time_str || p.timeStr || '') : '';
            const pWidth = (autoCroppedUrl && p.cropped_width) ? p.cropped_width : (p.width || 0);
            const pHeight = (autoCroppedUrl && p.cropped_height) ? p.cropped_height : (p.height || 0);
            const curRatio = (pWidth && pHeight) ? (pWidth / pHeight) : (4 / 3);
            const isMismatched = Math.abs(curRatio - (4 / 3)) > 0.035;
            this.photos.push({
              id: pId,
              filename: p.filename || 'foto.jpg',
              dataUrl: autoCroppedUrl || p.dataUrl || p.url || '',
              originalDataUrl: p.dataUrl || p.url || '',
              naturalWidth: pWidth,
              naturalHeight: pHeight,
              is_portrait: !!(pHeight && pWidth && pHeight > pWidth * 1.05),
              is_mismatched: isMismatched,
              timeStr: assignedTimeStr,
              lat: p.lat || '',
              lon: p.lon || '',
              desa: p.desa || (this.villages[0]?.desa || ''),
              kecamatan: p.kecamatan || (this.villages[0]?.kecamatan || ''),
              kabupaten: p.kabupaten || this.getVillageKabupaten(this.villages[0]),
              provinsi: p.provinsi || 'Jawa Tengah',
              dusun: p.dusun || '',
              customAddress: p.custom_address || '',
              address_mode: p.address_mode || 'natural',
              font_scale: p.font_scale || 1.0,
              alreadyStamped: autoCroppedUrl ? false : hasTs,
              has_timestamp: hasTs,
              is_original: autoCroppedUrl ? false : hasTs,
              is_cropped: !!autoCroppedUrl
            });
          }
          this.renderPhotos();

          const mismatchedPhotos = this.photos.filter(p => p.is_mismatched);
          if (mismatchedPhotos.length > 0) {
            setTimeout(async () => {
              for (const p of mismatchedPhotos) {
                await this.normalizePhotoAspect(p, 4 / 3);
              }
              this.renderPhotos();
            }, 100);
          }
        } else {
          this.renderPhotos();
        }
      }

      this.updateDocumentTitlePreview();
      this.updateSummaryBadge();

      if (data.audit_report) {
        this.currentLoadedDocxName = data.filename || (rawFiles.length === 1 ? rawFiles[0].name : 'Dokumen-Gabungan.docx');
        this.renderAuditCard(data.audit_report, this.currentLoadedDocxName, true);
      }

      this.updatePhotoUploadState();
      if (data.is_merged || rawFiles.length > 1) {
        const vCount = (this.villages || []).filter(v => v.desa).length;
        const pCount = (this.photos || []).length;
        this.showToast(`Berhasil menggabungkan ${data.merged_count || rawFiles.length} dokumen (${vCount} Desa, ${pCount} Foto). Nomor & Tanggal SPT dikosongkan untuk diisi manual.`, 'success', 6000);
      } else {
        this.showToast(`Dokumen "${rawFiles[0].name}" berhasil dibuka dan dianalisis.`, 'success');
      }
    } catch (err) {
      this.showToast('Gagal membaca dokumen: ' + (err.message || 'Terjadi kesalahan'), 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = origBtnHtml;
      }
      event.target.value = '';
    }
  }

  async generateDocx() {
    if (this.isGenerating) return;

    const currentAudit = this.evaluateRealtimeAudit();
    if (currentAudit.score_percent < 100) {
      const incomplete = currentAudit.items
        .filter(it => it.status !== 'complete')
        .map(it => it.label)
        .join(', ');
      this.showWarningNotice(`Kelengkapan belum 100% (saat ini ${currentAudit.score_percent}%). Komponen belum lengkap: ${incomplete}. Lengkapi seluruh data sebelum mengunduh laporan.`);
      const warningContainer = document.getElementById('reportIncompleteWarning');
      if (warningContainer) {
        warningContainer.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      return;
    }

    if (this.villages.length === 0) {
      this.showToast('Tambahkan minimal satu desa.', 'warning');
      return;
    }

    const genBtn = document.getElementById('btnGenerateReportDocx');
    const origHtml = genBtn ? genBtn.innerHTML : '';
    if (genBtn) {
      genBtn.disabled = true;
      genBtn.innerHTML = `
        <span class="spinner-border spinner-border-sm" role="status" style="width:14px; height:14px; border-width:2px; display:inline-block; border-radius:50%; border-top-color:#fff; animation:spin 0.6s linear infinite; margin-right:6px;"></span>
        Membuat Dokumen Word...
      `;
    }

    this.isGenerating = true;

    try {
      const reportData = {
        kabupaten: this.kabupaten,
        kabupatens: this.kabupatens,
        tahun: this.tahun,
        nomor_spt: this.nomorSpt,
        tanggal_spt: toIndonesianDateText(this.tanggalSpt),
        tanggal_laporan: toIndonesianDateText(this.tanggalLaporan),
        tempat_pembuatan: this.tempatPembuatan,
        trip_start_date: this.tripStartDate,
        trip_end_date: (this.tripMode === 'multiple') ? this.tripEndDate : '',
        pelaksana: this.includePelaksana ? this.pelaksanaList.filter(Boolean) : [],
        villages: this.villages.map(v => ({
          desa: v.desa,
          kecamatan: v.kecamatan,
          kabupaten: v.kabupaten || this.kabupatens[0] || this.kabupaten,
          notes: v.notes,
          narrative: v.narrative || ''
        }))
      };

      const payload = {
        report_data: reportData,
        photos: this.photos.map(p => {
          let pKab = p.kabupaten;
          if (!pKab && p.desa) {
            const vMatch = this.villages.find(v => (v.desa || '').trim().toLowerCase() === (p.desa || '').trim().toLowerCase());
            if (vMatch && vMatch.kabupaten) pKab = vMatch.kabupaten;
          }
          if (!pKab) pKab = this.kabupatens[0] || this.kabupaten || 'Magelang';
          return {
            dataUrl: p.dataUrl,
            filename: p.filename,
            time_str: p.timeStr,
            lat: p.lat,
            lon: p.lon,
            desa: p.desa,
            kecamatan: p.kecamatan,
            kabupaten: pKab,
            provinsi: p.provinsi || 'Jawa Tengah',
            custom_address: p.customAddress || '',
            address_mode: p.address_mode || 'natural',
            font_scale: p.font_scale || 1.0,
            already_stamped: !!(p.is_original || p.alreadyStamped),
            is_original: !!(p.is_original || p.alreadyStamped),
            keep_original: !!(p.is_original || p.alreadyStamped)
          };
        })
      };

      const res = await fetch('/api/report/generate_docx', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      const data = await res.json().catch(() => null);

      if (!res.ok || !data || !data.success) {
        const errText = data?.error || (res.status === 503
          ? 'Koneksi internet tidak terhubung atau layanan AI sedang tidak dapat dijangkau. Pembuatan laporan dihentikan agar catatan lapangan dapat diolah secara lengkap.'
          : `Gagal membuat dokumen (Status ${res.status}).`);
        this.showWarningNotice(errText);
        return;
      }

      if (data.download_url) {
        if (data.villages && Array.isArray(data.villages)) {
          data.villages.forEach((retV, i) => {
            if (this.villages[i] && retV.narrative) {
              this.villages[i].narrative = retV.narrative;
            }
          });
        }

        const a = document.createElement('a');
        a.href = data.download_url;
        a.download = data.filename || 'Laporan_Monev_Pamsimas.docx';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);

        const warningEl = document.getElementById('reportWarningNotice');
        if (warningEl) warningEl.style.display = 'none';

        const noticeEl = document.getElementById('reportSuccessNotice');
        if (noticeEl) {
          noticeEl.style.display = 'flex';
          noticeEl.scrollIntoView({ behavior: 'smooth' });
          setTimeout(() => {
            noticeEl.style.display = 'none';
          }, 6000);
        }
        this.showToast('Dokumen Word (.docx) berhasil dibuat dan diunduh.', 'success');
      }
    } catch (e) {
      this.showWarningNotice('Gagal menghubungi server: ' + (e.message || 'Periksa koneksi internet Anda.'));
    } finally {
      this.isGenerating = false;
      if (genBtn) {
        genBtn.disabled = false;
        genBtn.innerHTML = origHtml;
      }
    }
  }

  showWarningNotice(msg) {
    const successNotice = document.getElementById('reportSuccessNotice');
    if (successNotice) successNotice.style.display = 'none';

    const warningEl = document.getElementById('reportWarningNotice');
    const warningText = document.getElementById('reportWarningText');
    const defaultMsg = 'Koneksi internet tidak terhubung atau layanan AI sedang tidak dapat dijangkau. Pembuatan laporan dihentikan agar catatan lapangan dapat diolah secara lengkap.';
    const finalMsg = msg || defaultMsg;

    if (warningText) warningText.textContent = finalMsg;
    if (warningEl) {
      warningEl.style.display = 'flex';
      warningEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
    if (window.errorCatcher && typeof window.errorCatcher.showToast === 'function') {
      window.errorCatcher.showToast(finalMsg, 'warning');
    }
  }

  triggerUploadDocx() {
    const inputId = (this.studioMode === 'stamp') ? 'stampDocxUploadInput' : 'reportExistingDocxInput';
    const el = document.getElementById(inputId);
    if (el) el.click();
  }

  async handleStampDocxUpload(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.docx')) {
      this.showToast('Harap pilih berkas laporan Word (.docx) yang valid.', 'warning');
      return;
    }

    const statusEl = document.getElementById('stampDocxUploadStatus');
    const btnUpload = document.getElementById('btnStampUploadDocx');
    if (btnUpload) btnUpload.disabled = true;
    if (statusEl) statusEl.textContent = `Membaca foto lapangan dari "${file.name}"...`;

    try {
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch('/api/report/import_existing_docx', { method: 'POST', body: formData });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Server status ${res.status}`);
      }

      const extracted = Array.isArray(data.photos) ? data.photos : [];
      if (extracted.length === 0) {
        throw new Error('Tidak ditemukan foto lapangan di dalam dokumen .docx ini.');
      }

      this.activeStampDocxFile = file;
      if (!this.stampBoxes || this.stampBoxes.length === 0) {
        this.stampBoxes = [{ id: 'sbox_1', desa: '', kecamatan: '', kabupaten: '', dusun: '', lat: '', lon: '', customAddress: '' }];
      }
      const box = this.stampBoxes[0];
      const firstPhoto = extracted[0] || {};
      box.desa = firstPhoto.desa || box.desa || '';
      box.kecamatan = firstPhoto.kecamatan || box.kecamatan || '';
      box.kabupaten = (firstPhoto.kabupaten || box.kabupaten || '').replace(/^(?:Kabupaten|Kota)\s*/i, '').trim();
      box.dusun = firstPhoto.dusun || box.dusun || '';
      box.lat = firstPhoto.lat || box.lat || '';
      box.lon = firstPhoto.lon || box.lon || '';

      let autoCroppedCount = 0;
      this.photos = extracted.map(p => {
        const hasTs = !!p.has_timestamp;
        const autoCroppedUrl = (hasTs && p.cropped_url) ? p.cropped_url : '';
        if (autoCroppedUrl) autoCroppedCount += 1;
        const finalW = (autoCroppedUrl && p.cropped_width) ? p.cropped_width : (p.width || 0);
        const finalH = (autoCroppedUrl && p.cropped_height) ? p.cropped_height : (p.height || 0);
        return {
          id: 'p_' + Math.random().toString(36).slice(2, 11),
          stampBoxId: box.id,
          filename: p.filename || 'foto.jpg',
          dataUrl: autoCroppedUrl || p.dataUrl || p.url || '',
          originalDataUrl: p.dataUrl || p.url || '',
          naturalWidth: finalW,
          naturalHeight: finalH,
          is_portrait: !!(finalH && finalW && finalH > finalW * 1.05),
          is_mismatched: false,
          timeStr: p.time_str || p.timeStr || '',
          lat: p.lat || '',
          lon: p.lon || '',
          desa: p.desa || box.desa || '',
          kecamatan: p.kecamatan || box.kecamatan || '',
          kabupaten: p.kabupaten || (box.kabupaten ? `Kabupaten ${box.kabupaten}` : ''),
          provinsi: p.provinsi || 'Jawa Tengah',
          dusun: p.dusun || '',
          customAddress: p.custom_address || '',
          address_mode: p.address_mode || 'natural',
          font_scale: p.font_scale || 1.0,
          alreadyStamped: false,
          has_timestamp: hasTs,
          is_original: false,
          is_cropped: !!autoCroppedUrl
        };
      });

      const cropNote = autoCroppedCount > 0
        ? ` (${autoCroppedCount} foto ber-timestamp eksisting otomatis di-crop)`
        : '';
      if (statusEl) {
        statusEl.innerHTML = `<strong>${this.escapeHtml(file.name)}</strong> • ${this.photos.length} foto lapangan terdeteksi${cropNote} siap diberi timestamp.`;
      }
      const btnClear = document.getElementById('btnStampClearDocx');
      if (btnClear) btnClear.style.display = 'inline-flex';
      const btnDlDocx = document.getElementById('btnDownloadStampedDocx');
      if (btnDlDocx) btnDlDocx.style.display = 'flex';

      this.renderStampBoxes();
      this.renderPhotos();
      this.showToast(`Berhasil membaca ${this.photos.length} foto lapangan dari "${file.name}"${cropNote}.`, 'success');
    } catch (err) {
      this.showToast(err.message || 'Gagal membaca laporan .docx', 'error');
      if (statusEl) statusEl.textContent = 'Gagal membaca file .docx. Coba unggah ulang.';
    } finally {
      if (btnUpload) btnUpload.disabled = false;
      if (event?.target) event.target.value = '';
    }
  }

  clearStampDocx() {
    this.activeStampDocxFile = null;
    const inp = document.getElementById('stampDocxUploadInput');
    if (inp) inp.value = '';
    const statusEl = document.getElementById('stampDocxUploadStatus');
    if (statusEl) statusEl.textContent = 'Unggah file laporan .docx untuk otomatis mendeteksi foto lapangan & memberi timestamp tanpa mengubah isi laporan.';
    const btnClear = document.getElementById('btnStampClearDocx');
    if (btnClear) btnClear.style.display = 'none';
    const btnDlDocx = document.getElementById('btnDownloadStampedDocx');
    if (btnDlDocx) btnDlDocx.style.display = 'none';
  }

  async downloadStampedDocx() {
    if (!this.activeStampDocxFile) {
      this.showToast('Unggah file laporan (.docx) terlebih dahulu.', 'warning');
      return;
    }
    const btn = document.getElementById('btnDownloadStampedDocx');
    const txt = document.getElementById('btnDownloadStampedDocxText');
    if (btn) btn.disabled = true;
    if (txt) txt.textContent = 'Menyematkan Timestamp ke .docx...';

    try {
      const photosMeta = this.photos.map(p => ({
        filename: p.filename,
        timeStr: p.timeStr || '',
        lat: p.lat || '',
        lon: p.lon || '',
        desa: p.desa || '',
        kecamatan: p.kecamatan || '',
        kabupaten: p.kabupaten || '',
        provinsi: p.provinsi || 'Jawa Tengah',
        dusun: p.dusun || '',
        customAddress: p.customAddress || '',
        address_mode: p.address_mode || 'natural',
        font_scale: p.font_scale || 1.0,
        alreadyStamped: !!(p.alreadyStamped || p.is_original),
        skipStamp: !!(p.alreadyStamped || p.is_original),
        crop_existing_stamp: true
      }));

      const formData = new FormData();
      formData.append('file', this.activeStampDocxFile);
      formData.append('photos_json', JSON.stringify(photosMeta));

      const res = await fetch('/api/report/stamp_docx_photos', { method: 'POST', body: formData });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Server status ${res.status}`);
      }

      const a = document.createElement('a');
      a.href = data.download_url;
      a.download = data.filename || 'Laporan_Stamped.docx';
      document.body.appendChild(a);
      a.click();
      a.remove();

      const croppedNote = data.cropped_count > 0 ? ` (${data.cropped_count} timestamp eksisting otomatis di-crop)` : '';
      this.showToast(`Berhasil memberi timestamp ke ${data.stamped_count} foto di dalam laporan .docx${croppedNote}!`, 'success');
    } catch (err) {
      this.showToast(err.message || 'Gagal menyematkan timestamp ke laporan .docx', 'error');
    } finally {
      if (btn) btn.disabled = false;
      if (txt) txt.textContent = 'Stempel & Download Laporan (.docx)';
    }
  }

  escapeHtml(str) {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }
}

Object.assign(
  ReportBuilder.prototype,
  personelManagerMethods,
  photoGalleryMethods,
  photoEditorModalMethods,
  auditManagerMethods
);
