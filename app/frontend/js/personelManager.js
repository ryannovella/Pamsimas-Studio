// =========================================================
// PAMSIMAS STUDIO - MASTER PERSONEL & PELAKSANA CONTROLLER
// =========================================================
import { Autocomplete, highlightText } from './autocomplete.js';
import { normalizePersonelTitle } from './personelNormalizer.js';

export const personelManagerMethods = {
  normalizePersonelTitle(name) {
    return normalizePersonelTitle(name);
  },

  async fetchPersonel(forceRefresh = false) {
    try {
      const url = forceRefresh ? '/api/personel?refresh=1' : '/api/personel';
      const res = await fetch(url);
      if (res.ok) {
        const data = await res.json();
        if (data.success && Array.isArray(data.personel)) {
          this.personelMaster = data.personel;
          if (data.storage) {
            this.personelStorageMeta = data.storage;
          }
          this.renderPersonelOptions();
        }
      }
    } catch (e) {
      console.warn('Gagal memuat master personel:', e);
    }
  },

  renderPersonelOptions() {
    if (!this.personelMaster || this.personelMaster.length === 0) return;
    this.initPersonelAutocomplete();
  },

  initPersonelAutocomplete() {
    const inputEl = document.getElementById('reportPersonelInput');
    if (!inputEl) return;
    if (this.personelAutocomplete) {
      this.personelAutocomplete.destroy();
    }

    this.personelAutocomplete = new Autocomplete({
      input: inputEl,
      minChars: 0,
      maxResults: 100,
      getItems: (query) => this.searchPersonel(query),
      renderItem: (name, query) => `
        <div class="autocomplete-item-main">
          <span><strong>${highlightText(name, query)}</strong></span>
        </div>
      `,
      onSelect: (name) => {
        this.addPelaksana(name);
        inputEl.value = '';
        setTimeout(() => inputEl.focus(), 50);
      }
    });
  },

  searchPersonel(query) {
    if (!this.personelMaster || this.personelMaster.length === 0) return [];
    const q = (query || '').trim().toLowerCase();
    if (!q) return [...this.personelMaster];

    const matches = [];
    for (const name of this.personelMaster) {
      const nameLower = name.toLowerCase();
      let score = 0;
      if (nameLower === q) score = 100;
      else if (nameLower.startsWith(q)) score = 80;
      else if (nameLower.split(/[\s,\.\-_]+/).some(w => w.startsWith(q))) score = 60;
      else if (nameLower.includes(q)) score = 40;
      if (score > 0) matches.push({ name, score });
    }

    matches.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.name.localeCompare(b.name)));
    return matches.map(m => m.name);
  },

  async _savePersonelToMaster(rawName, force = false) {
    const res = await fetch('/api/personel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: rawName, force })
    });
    const data = await res.json();

    if (res.status === 409 && data.duplicate_candidate && !force) {
      const candidate = data.duplicate_candidate;
      const normalized = data.normalized_name || rawName;
      const keepNew = confirm(
        `Nama mirip sudah terdaftar di master:\n"${candidate}"\n\n` +
        `Klik OK untuk tetap menyimpan "${normalized}" sebagai personel baru, ` +
        `atau Cancel untuk memakai "${candidate}".`
      );
      if (keepNew) return this._savePersonelToMaster(rawName, true);
      return { success: true, name: candidate, is_new: false, used_existing: true };
    }

    if (data.success) {
      if (Array.isArray(data.all_names)) {
        this.personelMaster = data.all_names;
        this.renderPersonelOptions();
      } else if (data.name && !this.personelMaster.includes(data.name)) {
        this.personelMaster.push(data.name);
      }
      if (data.storage) this.personelStorageMeta = data.storage;
    }
    return data;
  },

  async addPelaksanaFromInput() {
    if (this.lockedSegments.pelaksana) {
      this.showToast('Segmen Tim Pelaksana sedang terkunci. Buka kunci segmen terlebih dahulu.', 'warning');
      return;
    }
    const inp = document.getElementById('reportPersonelInput');
    if (!inp) return;
    const val = inp.value.trim();
    if (!val) return;

    const normLocal = this.normalizePersonelTitle(val);
    const exactMatch = (this.personelMaster || []).find(
      n => n.toLowerCase() === val.toLowerCase() || (normLocal && n.toLowerCase() === normLocal.toLowerCase())
    );
    if (exactMatch) {
      this.addPelaksana(exactMatch);
      inp.value = '';
      this.personelAutocomplete?.close();
      return;
    }

    const matched = this.findBestMatch(val, this.personelMaster || []);
    const isVeryClose = matched && (
      matched.toLowerCase() === val.toLowerCase() ||
      matched.toLowerCase().startsWith(val.toLowerCase() + ',')
    );
    if (isVeryClose) {
      this.addPelaksana(matched);
      inp.value = '';
      this.personelAutocomplete?.close();
      return;
    }

    try {
      const data = await this._savePersonelToMaster(val, false);
      if (data.success && data.name) {
        const finalName = data.name;
        this.addPelaksana(finalName);
        inp.value = '';
        this.personelAutocomplete?.close();
        if (data.is_new) {
          this.showToast(data.message || `Personel baru diselaraskan (KBBI/EYD V) & tersimpan permanen: "${finalName}"`, 'success');
        } else {
          this.showToast(`Personel "${finalName}" sudah terdaftar di master data.`, 'info');
        }
      } else {
        this.showToast(data.error || 'Gagal menyimpan nama personel baru.', 'error');
      }
    } catch (e) {
      console.warn('Gagal menyimpan personel via backend API, menggunakan normalisasi lokal:', e);
      const fallbackName = normLocal || val;
      this.addPelaksana(fallbackName);
      inp.value = '';
      this.personelAutocomplete?.close();
      this.showToast(`Personel ditambahkan ke dokumen: "${fallbackName}"`, 'warning');
    }
  },

  addPelaksana(name = '') {
    const cleanName = this.normalizePersonelTitle(name);
    if (cleanName && !this.pelaksanaList.includes(cleanName)) {
      this.pelaksanaList.push(cleanName);
    } else if (!cleanName) {
      this.pelaksanaList.push('');
    }
    this.renderPelaksanaList();
    this.updateSummaryBadge();
  },

  removePelaksana(index) {
    if (this.lockedSegments.pelaksana) {
      this.showToast('Segmen Tim Pelaksana sedang terkunci.', 'warning');
      return;
    }
    this.pelaksanaList.splice(index, 1);
    this.renderPelaksanaList();
    this.updateSummaryBadge();
  },

  clearPelaksana() {
    if (this.lockedSegments.pelaksana) {
      this.showToast('Segmen Tim Pelaksana sedang terkunci.', 'warning');
      return;
    }
    this.pelaksanaList = [];
    this.renderPelaksanaList();
    this.updateSummaryBadge();
  },

  renderPelaksanaList() {
    const listEl = document.getElementById('reportPelaksanaList');
    const countLabel = document.getElementById('reportPelaksanaCountLabel');
    if (countLabel) {
      const activeCount = this.pelaksanaList.filter(n => n && n.trim()).length;
      countLabel.textContent = `${activeCount} Pelaksana Terpilih`;
    }
    if (!listEl) return;

    if (this.pelaksanaList.length === 0) {
      listEl.innerHTML = '';
      return;
    }

    listEl.innerHTML = this.pelaksanaList.map((nama, idx) => `
      <div class="pelaksana-row" style="display:flex; align-items:center; gap:8px; margin-bottom:6px;">
        <span class="font-mono" style="font-size:0.72rem; color:var(--text-dim); min-width:20px;">${idx + 1}.</span>
        <input type="text" class="form-input form-input-sm" value="${this.escapeHtml(nama)}" placeholder="Nama personel..." style="flex:1;" oninput="window.reportBuilder.onPelaksanaChange(${idx}, this.value)">
        <span class="badge font-mono" style="font-size:0.65rem; color:var(--text-muted);">${idx % 2 === 0 ? 'Ttd Kiri' : 'Ttd Kanan'}</span>
        <button type="button" class="btn btn-ghost btn-xs text-danger" onclick="window.reportBuilder.removePelaksana(${idx})" title="Hapus pegawai ini" style="padding:4px 6px;">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
        </button>
      </div>
    `).join('');
  },

  onPelaksanaChange(index, value) {
    this.pelaksanaList[index] = value;
  },

  async openPersonelMasterModal() {
    const modal = document.getElementById('personelMasterModal');
    if (!modal) return;
    modal.classList.add('active');
    this.editingPersonelName = null;
    const searchInp = document.getElementById('masterPersonelSearchInput');
    if (searchInp) searchInp.value = '';
    const newInp = document.getElementById('masterPersonelNewInput');
    if (newInp) {
      newInp.value = '';
      this.previewPersonelKbbi('');
    }
    this.renderPersonelMasterList();
    await this.fetchPersonel(true);
    this.renderPersonelMasterList(searchInp ? searchInp.value : '');
    setTimeout(() => {
      if (searchInp) searchInp.focus();
    }, 100);
  },

  closePersonelMasterModal() {
    this.editingPersonelName = null;
    document.getElementById('personelMasterModal')?.classList.remove('active');
  },

  previewPersonelKbbi(val) {
    const previewEl = document.getElementById('masterPersonelKbbiPreview');
    if (!previewEl) return;
    const clean = (val || '').trim();
    if (!clean) {
      previewEl.textContent = 'Belum ada input';
      previewEl.style.opacity = '0.5';
      return;
    }
    previewEl.textContent = this.normalizePersonelTitle(clean) || clean;
    previewEl.style.opacity = '1';
  },

  async addNewMasterPersonel() {
    const inp = document.getElementById('masterPersonelNewInput');
    if (!inp) return;
    const val = inp.value.trim();
    if (!val) {
      this.showToast('Ketik nama personel terlebih dahulu.', 'warning');
      return;
    }

    try {
      const data = await this._savePersonelToMaster(val, false);
      if (data.success && data.name) {
        inp.value = '';
        this.previewPersonelKbbi('');
        const searchInp = document.getElementById('masterPersonelSearchInput');
        this.renderPersonelMasterList(searchInp ? searchInp.value : '');
        this.showToast(data.message || `Personel "${data.name}" tersimpan permanen.`, data.is_new ? 'success' : 'info');
      } else {
        this.showToast(data.error || 'Gagal menyimpan nama personel.', 'error');
      }
    } catch (e) {
      this.showToast('Gagal menghubungi server.', 'error');
    }
  },

  useMasterPersonelByIdx(idx) {
    const nama = (this._masterViewList || [])[idx];
    if (!nama) return;
    this.addPelaksana(nama);
    this.showToast(`Ditambahkan ke dokumen: ${nama}`, 'success');
    const searchInp = document.getElementById('masterPersonelSearchInput');
    this.renderPersonelMasterList(searchInp ? searchInp.value : '');
  },

  startEditMasterPersonel(idx) {
    const nama = (this._masterViewList || [])[idx];
    if (!nama) return;
    this.editingPersonelName = nama;
    const searchInp = document.getElementById('masterPersonelSearchInput');
    this.renderPersonelMasterList(searchInp ? searchInp.value : '');
    setTimeout(() => {
      const editInp = document.getElementById('masterPersonelEditInput');
      if (editInp) {
        editInp.focus();
        editInp.setSelectionRange(editInp.value.length, editInp.value.length);
      }
    }, 30);
  },

  cancelEditMasterPersonel() {
    this.editingPersonelName = null;
    const searchInp = document.getElementById('masterPersonelSearchInput');
    this.renderPersonelMasterList(searchInp ? searchInp.value : '');
  },

  previewEditPersonelKbbi(val) {
    const previewEl = document.getElementById('masterPersonelEditKbbiPreview');
    if (!previewEl) return;
    const clean = (val || '').trim();
    previewEl.textContent = clean ? (this.normalizePersonelTitle(clean) || clean) : '-';
  },

  async saveEditMasterPersonel(idx, force = false) {
    const oldName = (this._masterViewList || [])[idx] || this.editingPersonelName;
    const editInp = document.getElementById('masterPersonelEditInput');
    if (!oldName || !editInp) return;
    const newVal = editInp.value.trim();
    if (!newVal) {
      this.showToast('Nama personel tidak boleh kosong.', 'warning');
      return;
    }

    const meta = this.personelStorageMeta || {};
    let pin = '';
    if (meta.delete_requires_pin && !force) {
      const inputPin = prompt(`Masukkan PIN Admin untuk mengubah "${oldName}":`);
      if (inputPin === null) return;
      pin = inputPin.trim();
      if (!pin) {
        this.showToast('PIN Admin wajib diisi.', 'warning');
        return;
      }
    }

    try {
      const res = await fetch('/api/personel', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ old_name: oldName, new_name: newVal, force, pin })
      });
      const data = await res.json();

      if (res.status === 409 && data.duplicate_candidate && !force) {
        const keepEdit = confirm(
          `Nama baru mirip dengan entri lain:\n"${data.duplicate_candidate}"\n\n` +
          `Klik OK untuk tetap menyimpan perubahan menjadi "${data.normalized_name || newVal}".`
        );
        if (keepEdit) return this.saveEditMasterPersonel(idx, true);
        return;
      }

      if (data.success && data.name) {
        if (Array.isArray(data.all_names)) this.personelMaster = data.all_names;
        if (data.storage) this.personelStorageMeta = data.storage;
        let pelaksanaUpdated = false;
        this.pelaksanaList = this.pelaksanaList.map(p => {
          if (p.toLowerCase() === oldName.toLowerCase()) {
            pelaksanaUpdated = true;
            return data.name;
          }
          return p;
        });
        if (pelaksanaUpdated) this.renderPelaksanaList();
        this.editingPersonelName = null;
        this.renderPersonelOptions();
        const searchInp = document.getElementById('masterPersonelSearchInput');
        this.renderPersonelMasterList(searchInp ? searchInp.value : '');
        this.showToast(data.message || `Personel diperbarui ke "${data.name}".`, 'success');
      } else {
        this.showToast(data.error || 'Gagal memperbarui nama personel.', 'error');
      }
    } catch (e) {
      this.showToast('Gagal menghubungi server untuk memperbarui personel.', 'error');
    }
  },

  deleteMasterPersonelByIdx(idx) {
    const nama = (this._masterViewList || [])[idx];
    if (!nama) return;
    this.deleteMasterPersonel(nama);
  },

  async deleteMasterPersonel(name) {
    if (!name) return;
    const meta = this.personelStorageMeta || {};

    let pin = '';
    if (meta.delete_requires_pin) {
      const inputPin = prompt(`Masukkan PIN Admin untuk menghapus permanen "${name}":`);
      if (inputPin === null) return;
      pin = inputPin.trim();
      if (!pin) {
        this.showToast('PIN Admin wajib diisi.', 'warning');
        return;
      }
    } else if (!confirm(`Hapus personel "${name}" dari master data permanen?`)) {
      return;
    }

    try {
      const res = await fetch('/api/personel', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, pin })
      });
      const data = await res.json();
      if (data.success) {
        this.personelMaster = Array.isArray(data.all_names)
          ? data.all_names
          : this.personelMaster.filter(n => n !== name);
        if (data.storage) this.personelStorageMeta = data.storage;
        if (this.editingPersonelName === name) this.editingPersonelName = null;
        this.renderPersonelOptions();
        const searchInp = document.getElementById('masterPersonelSearchInput');
        this.renderPersonelMasterList(searchInp ? searchInp.value : '');
        this.showToast(data.message || `Personel "${name}" berhasil dihapus.`, 'info');
      } else {
        this.showToast(data.error || 'Gagal menghapus personel.', 'error');
      }
    } catch (e) {
      this.showToast('Gagal menghapus personel dari server.', 'error');
    }
  },

  renderPersonelMasterList(searchQuery = '') {
    const container = document.getElementById('masterPersonelTableBody');
    const countEl = document.getElementById('masterPersonelCountBadge');
    const syncBadgeEl = document.getElementById('masterPersonelSyncBadge');
    if (!container) return;

    const meta = this.personelStorageMeta || {};
    if (syncBadgeEl) {
      if (meta.remote_sync_enabled && meta.sync_mode === 'git') {
        syncBadgeEl.textContent = 'Sync: Git Lokal ↔ GitHub';
        syncBadgeEl.style.background = 'rgba(34,197,94,0.15)';
        syncBadgeEl.style.color = '#22c55e';
      } else if (meta.remote_sync_enabled && meta.source === 'github_data_store') {
        syncBadgeEl.textContent = 'Sync: GitHub Permanen';
        syncBadgeEl.style.background = 'rgba(34,197,94,0.15)';
        syncBadgeEl.style.color = '#22c55e';
      } else if (meta.remote_sync_enabled) {
        syncBadgeEl.textContent = 'Sync: GitHub Siap';
        syncBadgeEl.style.background = 'rgba(6,182,212,0.15)';
        syncBadgeEl.style.color = 'var(--accent-cyan)';
      } else if (meta.is_cloud) {
        syncBadgeEl.textContent = 'Sync: Read-Only GitHub';
        syncBadgeEl.style.background = 'rgba(245,158,11,0.15)';
        syncBadgeEl.style.color = '#f59e0b';
      } else {
        syncBadgeEl.textContent = 'Mode Lokal';
        syncBadgeEl.style.background = 'rgba(148,163,184,0.15)';
        syncBadgeEl.style.color = 'var(--text-dim)';
      }
    }

    const q = (searchQuery || '').trim().toLowerCase();
    const list = (this.personelMaster || []).filter(name => !q || name.toLowerCase().includes(q));
    this._masterViewList = list;

    if (countEl) countEl.textContent = `${this.personelMaster.length} Personel`;

    if (list.length === 0) {
      container.innerHTML = `
        <tr>
          <td colspan="3" style="text-align:center; padding:24px; color:var(--text-dim);">
            ${q ? 'Tidak ada personel yang sesuai dengan kata kunci pencarian.' : 'Belum ada data personel.'}
          </td>
        </tr>
      `;
      return;
    }

    const deleteTitle = meta.delete_requires_pin
      ? 'Hapus permanen (memerlukan PIN Admin)'
      : 'Hapus permanen dari master data';

    container.innerHTML = list.map((nama, idx) => {
      const isAlreadyInDoc = this.pelaksanaList.includes(nama);
      const isEditing = this.editingPersonelName === nama;

      if (isEditing) {
        const previewText = this.normalizePersonelTitle(nama) || nama;
        return `
          <tr style="border-bottom:1px solid rgba(6,182,212,0.25); background:rgba(6,182,212,0.06);">
            <td style="padding:8px 12px; font-size:0.75rem; color:var(--accent-cyan); width:40px; text-align:center; vertical-align:top; padding-top:12px;">${idx + 1}</td>
            <td style="padding:8px 12px;">
              <input type="text" id="masterPersonelEditInput" class="form-input form-input-sm" value="${this.escapeHtml(nama)}" style="width:100%;" oninput="window.reportBuilder.previewEditPersonelKbbi(this.value)" onkeydown="if(event.key==='Enter'){event.preventDefault(); window.reportBuilder.saveEditMasterPersonel(${idx});} else if(event.key==='Escape'){event.preventDefault(); window.reportBuilder.cancelEditMasterPersonel();}">
              <div style="font-size:0.68rem; color:var(--text-dim); margin-top:4px;">
                Pratinjau KBBI: <strong id="masterPersonelEditKbbiPreview" style="color:var(--accent-cyan); font-family:var(--font-mono, monospace);">${this.escapeHtml(previewText)}</strong>
              </div>
            </td>
            <td style="padding:8px 12px; text-align:right; white-space:nowrap; vertical-align:top; padding-top:9px;">
              <button type="button" class="btn btn-primary btn-xs" onclick="window.reportBuilder.saveEditMasterPersonel(${idx})" style="margin-right:4px;" title="Simpan perubahan (Enter)">Simpan</button>
              <button type="button" class="btn btn-ghost btn-xs" onclick="window.reportBuilder.cancelEditMasterPersonel()" title="Batal (Esc)">Batal</button>
            </td>
          </tr>
        `;
      }

      return `
        <tr style="border-bottom:1px solid rgba(255,255,255,0.05);">
          <td style="padding:8px 12px; font-size:0.75rem; color:var(--text-dim); width:40px; text-align:center;">${idx + 1}</td>
          <td style="padding:8px 12px; font-size:0.82rem; font-weight:500;">
            ${this.escapeHtml(nama)}
            ${isAlreadyInDoc ? '<span class="badge" style="font-size:0.65rem; margin-left:6px; background:rgba(34,197,94,0.15); color:#22c55e;">Di Dokumen</span>' : ''}
          </td>
          <td style="padding:8px 12px; text-align:right; white-space:nowrap;">
            <button type="button" class="btn btn-secondary btn-xs" onclick="window.reportBuilder.useMasterPersonelByIdx(${idx})" style="margin-right:4px;" title="Gunakan personel ini di dokumen">+ Pakai</button>
            <button type="button" class="btn btn-ghost btn-xs" onclick="window.reportBuilder.startEditMasterPersonel(${idx})" style="margin-right:2px; color:var(--accent-cyan);" title="Edit nama & gelar personel">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>
            </button>
            <button type="button" class="btn btn-ghost btn-xs text-danger" onclick="window.reportBuilder.deleteMasterPersonelByIdx(${idx})" title="${deleteTitle}">
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>
            </button>
          </td>
        </tr>
      `;
    }).join('');
  }
};
