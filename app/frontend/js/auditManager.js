// =========================================================
// PAMSIMAS STUDIO - REAL-TIME AUDIT & SEGMENT LOCK MANAGER
// =========================================================
import { formatIndonesianDateOnly, getNextDayIso } from './dateUtils.js';

export const auditManagerMethods = {
  toggleSegmentLock(segmentKey) {
    if (this.lockedSegments[segmentKey] === undefined) return;
    this.lockedSegments[segmentKey] = !this.lockedSegments[segmentKey];
    this.applySegmentLockUI(segmentKey);
  },

  setSegmentLock(segmentKey, isLocked) {
    this.lockedSegments[segmentKey] = !!isLocked;
    this.applySegmentLockUI(segmentKey);
  },

  applySegmentLockUI(segmentKey) {
    const isLocked = !!this.lockedSegments[segmentKey];
    const map = {
      administrasi: ['panelAdministrasi', 'btnLockAdministrasi'],
      pelaksana: ['panelPelaksana', 'btnLockPelaksana'],
      villages: ['panelVillages', 'btnLockVillages'],
      photos: ['panelPhotos', 'btnLockPhotos']
    };
    const [panelId, btnId] = map[segmentKey] || ['', ''];
    const panel = document.getElementById(panelId);
    const btn = document.getElementById(btnId);

    if (btn) {
      btn.classList.toggle('is-locked', isLocked);
      const lbl = btn.querySelector('.lock-label');
      if (lbl) lbl.textContent = isLocked ? 'Terkunci' : 'Buka';
      btn.title = isLocked ? 'Segmen ini terkunci (klik untuk membuka)' : 'Kunci segmen ini agar tidak berubah';
    }

    if (panel) {
      panel.classList.toggle('is-locked', isLocked);
      panel.querySelectorAll('input, select, textarea').forEach(el => {
        if (!el.closest('.btn-segment-lock')) el.disabled = isLocked;
      });
      panel.querySelectorAll('button').forEach(b => {
        if (!b.classList.contains('btn-segment-lock')) b.disabled = isLocked;
      });
    }

    const card = document.getElementById('reportAuditCard');
    if (card && card.style.display !== 'none') {
      this.evaluateRealtimeAudit();
    }
  },

  lockAllCompleteSegments() {
    if ((this.kabupatens.length > 0 || this.kabupaten) && this.nomorSpt && this.tanggalSpt) {
      this.setSegmentLock('administrasi', true);
    }
    if (this.pelaksanaList && this.pelaksanaList.filter(Boolean).length > 0) {
      this.setSegmentLock('pelaksana', true);
    }
    if (this.villages.some(v => v.desa && (v.notes || v.narrative))) {
      this.setSegmentLock('villages', true);
    }
    if (this.photos && this.photos.length > 0) {
      this.setSegmentLock('photos', true);
    }
  },

  unlockAllSegments() {
    ['administrasi', 'pelaksana', 'villages', 'photos'].forEach(k => this.setSegmentLock(k, false));
  },

  renderAuditCard(auditReport, filename, shouldScroll = false) {
    const card = document.getElementById('reportAuditCard');
    if (!card) return;

    card.style.display = 'block';
    if (shouldScroll) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    const fnEl = document.getElementById('reportAuditFileName');
    if (fnEl && filename) fnEl.textContent = filename;

    const badge = document.getElementById('reportAuditBadge');
    const score = auditReport.score_percent || 0;
    if (badge) {
      badge.textContent = `${score}% Terisi (${auditReport.completed_count} Lengkap, ${auditReport.incomplete_count} Belum Lengkap)`;
      if (score >= 80) {
        badge.style.background = 'rgba(16, 185, 129, 0.2)';
        badge.style.color = '#34d399';
        badge.style.borderColor = 'rgba(16, 185, 129, 0.4)';
      } else if (score >= 50) {
        badge.style.background = 'rgba(245, 158, 11, 0.2)';
        badge.style.color = '#fbbf24';
        badge.style.borderColor = 'rgba(245, 158, 11, 0.4)';
      } else {
        badge.style.background = 'rgba(239, 68, 68, 0.2)';
        badge.style.color = '#f87171';
        badge.style.borderColor = 'rgba(239, 68, 68, 0.4)';
      }
    }

    const summaryEl = document.getElementById('reportAuditSummary');
    if (summaryEl) summaryEl.textContent = auditReport.summary || '';

    if (!card.querySelector('.report-audit-actions-bar') && summaryEl?.parentNode) {
      summaryEl.insertAdjacentHTML('afterend', `
        <div class="report-audit-actions-bar">
          <div style="font-size:0.75rem; color:var(--text-dim); display:flex; align-items:center; gap:6px;">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
            <span>Perlindungan Data: Kunci segmen yang sudah lengkap agar tidak terubah saat pengolahan lanjutan.</span>
          </div>
          <div class="report-audit-actions-group">
            <button type="button" class="btn btn-secondary btn-xs" onclick="window.reportBuilder.lockAllCompleteSegments()" title="Kunci semua segmen data yang sudah lengkap">
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
              Kunci Segmen Lengkap
            </button>
            <button type="button" class="btn btn-ghost btn-xs text-dim" onclick="window.reportBuilder.unlockAllSegments()" title="Buka seluruh kunci segmen">
              Buka Semua Kunci
            </button>
          </div>
        </div>
      `);
    }

    const grid = document.getElementById('reportAuditGrid');
    if (grid && Array.isArray(auditReport.items)) {
      grid.innerHTML = auditReport.items.map((it, idx) => {
        const isComplete = it.status === 'complete';
        const cardBg = isComplete ? 'rgba(16, 185, 129, 0.08)' : 'rgba(245, 158, 11, 0.08)';
        const cardBorder = isComplete ? 'rgba(16, 185, 129, 0.35)' : 'rgba(245, 158, 11, 0.35)';
        const statusBadge = isComplete
          ? `<span style="color:#34d399; display:inline-flex; align-items:center; justify-content:center; width:18px; height:18px; background:rgba(16, 185, 129, 0.15); border:1px solid rgba(16, 185, 129, 0.35); border-radius:4px;" title="Lengkap"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="20 6 9 17 4 12"/></svg></span>`
          : `<span style="color:#fca5a5; display:inline-flex; align-items:center; justify-content:center; width:18px; height:18px; background:rgba(239, 68, 68, 0.15); border:1px solid rgba(239, 68, 68, 0.35); border-radius:4px;" title="Belum Lengkap"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg></span>`;

        let targetSegKey = '';
        if (['kabupaten', 'tahun', 'nomor_spt', 'tanggal_spt', 'tanggal_laporan', 'trip_dates'].includes(it.field)) targetSegKey = 'administrasi';
        else if (it.field === 'pelaksana') targetSegKey = 'pelaksana';
        else if (['villages', 'notes'].includes(it.field)) targetSegKey = 'villages';
        else if (it.field === 'photos') targetSegKey = 'photos';

        const isSegLocked = targetSegKey ? !!this.lockedSegments[targetSegKey] : false;
        const lockActionBtn = (isComplete && targetSegKey) ? `
          <button type="button" class="btn btn-ghost btn-xs" onclick="window.reportBuilder.toggleSegmentLock('${targetSegKey}')" style="padding:2px 6px; font-size:0.65rem; color:${isSegLocked ? '#facc15' : 'var(--text-dim)'}; display:inline-flex; align-items:center; gap:3px;" title="${isSegLocked ? 'Buka kunci segmen ini' : 'Kunci segmen ini'}">
            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">${isSegLocked ? '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>' : '<rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>'}</svg>
            <span>${isSegLocked ? 'Terkunci' : 'Kunci'}</span>
          </button>
        ` : '';

        return `
          <div style="background:${cardBg}; border:1px solid ${cardBorder}; border-radius:8px; padding:10px 12px; display:flex; flex-direction:column; gap:4px; transition:all 0.2s ease;">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <strong style="font-size:0.8rem; color:var(--text-main);">${idx + 1}. ${this.escapeHtml(it.label)}</strong>
              <div style="display:flex; align-items:center; gap:6px;">
                ${lockActionBtn}
                ${statusBadge}
              </div>
            </div>
            <div style="font-size:0.75rem; color:#cbd5e1; line-height:1.35; margin-top:2px;">
              ${this.escapeHtml(it.message)}
            </div>
          </div>
        `;
      }).join('');
    }
  },

  evaluateRealtimeAudit() {
    const items = [];

    if (this.kabupatens.length > 1) {
      items.push({ field: 'kabupaten', status: 'complete', label: 'Kabupaten', message: `Terisi: Multi-Kabupaten (${this.kabupatens.map(k => 'Kab. ' + k).join(', ')})` });
    } else if (this.kabupatens.length === 1 || (this.kabupaten && this.kabupaten.trim())) {
      const kabDisp = this.kabupatens[0] || this.kabupaten.trim();
      items.push({ field: 'kabupaten', status: 'complete', label: 'Kabupaten', message: `Terisi: Kabupaten ${kabDisp}` });
    } else {
      items.push({ field: 'kabupaten', status: 'incomplete', label: 'Kabupaten', message: 'Nama kabupaten belum diisi' });
    }

    const sptClean = (this.nomorSpt || '').trim();
    if (sptClean && this.sptSuffix) {
      items.push({ field: 'nomor_spt', status: 'complete', label: 'Nomor SPT', message: `Terisi: ${sptClean}` });
    } else if (this.sptPrefix && !this.sptSuffix) {
      items.push({ field: 'nomor_spt', status: 'incomplete', label: 'Nomor SPT', message: 'Nomor urut SPT (angka belakang) belum diisi' });
    } else {
      items.push({ field: 'nomor_spt', status: 'incomplete', label: 'Nomor SPT', message: 'Nomor Surat Perintah Tugas (SPT) belum diisi' });
    }

    const tglSpt = (this.tanggalSpt || '').trim();
    if (tglSpt) {
      const sptDisplay = this.formatTanggalSptDisplay() || formatIndonesianDateOnly(tglSpt);
      items.push({ field: 'tanggal_spt', status: 'complete', label: 'Tanggal SPT', message: `Terisi: ${sptDisplay}` });
    } else {
      items.push({ field: 'tanggal_spt', status: 'incomplete', label: 'Tanggal SPT', message: 'Tanggal SPT kedinasan belum ditentukan' });
    }

    const sDate = (this.tripStartDate || '').trim();
    const eDate = (this.tripEndDate || '').trim();
    const isMultiDayMode = (this.tripMode === 'multiple');
    if (sDate) {
      if (isMultiDayMode) {
        if (eDate && eDate >= sDate) {
          items.push({ field: 'trip_dates', status: 'complete', label: 'Jadwal Perjalanan Dinas', message: `Terisi: ${formatIndonesianDateOnly(sDate)} s/d ${formatIndonesianDateOnly(eDate)}` });
        } else if (eDate && eDate < sDate) {
          items.push({ field: 'trip_dates', status: 'incomplete', label: 'Jadwal Perjalanan Dinas', message: 'Tanggal selesai dinas tidak boleh sebelum tanggal mulai' });
        } else {
          items.push({ field: 'trip_dates', status: 'incomplete', label: 'Jadwal Perjalanan Dinas', message: 'Tanggal selesai dinas belum diisi (pilihan multiple hari)' });
        }
      } else {
        items.push({ field: 'trip_dates', status: 'complete', label: 'Jadwal Perjalanan Dinas', message: `Terisi: ${formatIndonesianDateOnly(sDate)} (1 hari dinas)` });
      }
    } else {
      items.push({ field: 'trip_dates', status: 'incomplete', label: 'Jadwal Perjalanan Dinas', message: 'Tanggal kegiatan perjalanan dinas belum ditentukan' });
    }

    const tglLap = (this.tanggalLaporan || '').trim();
    const tglSptVal = (this.tanggalSpt || '').trim();
    const isMultiDay = isMultiDayMode && !!(sDate && eDate && sDate !== eDate);
    const lastTripDate = (isMultiDayMode ? eDate : sDate) || sDate || '';
    const hPlus1End = lastTripDate ? getNextDayIso(lastTripDate) : '';
    const hPlus1Spt = tglSptVal ? getNextDayIso(tglSptVal) : '';

    if (!tglLap) {
      items.push({ field: 'tanggal_laporan', status: 'incomplete', label: 'Tanggal Laporan', message: 'Tanggal laporan belum ditentukan' });
    } else if (isMultiDay && tglLap === hPlus1End) {
      items.push({ field: 'tanggal_laporan', status: 'complete', label: 'Tanggal Laporan', message: `Sesuai aturan: H+1 hari kerja akhir dinas (${formatIndonesianDateOnly(tglLap)})` });
    } else if (!isMultiDay && (tglLap === hPlus1Spt || tglLap === hPlus1End)) {
      items.push({ field: 'tanggal_laporan', status: 'complete', label: 'Tanggal Laporan', message: `Sesuai aturan: H+1 hari kerja Tanggal SPT (${formatIndonesianDateOnly(tglLap)})` });
    } else if (!tglSptVal && !lastTripDate) {
      items.push({ field: 'tanggal_laporan', status: 'complete', label: 'Tanggal Laporan', message: `Terisi: ${formatIndonesianDateOnly(tglLap)}` });
    } else {
      const saran = isMultiDay
        ? `H+1 hari kerja akhir dinas: ${formatIndonesianDateOnly(hPlus1End)}`
        : `H+1 hari kerja Tanggal SPT: ${formatIndonesianDateOnly(hPlus1Spt || hPlus1End)}`;
      items.push({
        field: 'tanggal_laporan',
        status: 'incomplete',
        label: 'Tanggal Laporan',
        message: `Perhatian: Tanggal laporan (${formatIndonesianDateOnly(tglLap)}) tidak sesuai ketentuan. Harusnya ${saran} (bukan akhir pekan/hari libur nasional).`
      });
    }

    const validPelaksana = this.pelaksanaList.filter(p => p && p.trim());
    if (this.includePelaksana) {
      if (validPelaksana.length > 0) {
        items.push({ field: 'pelaksana', status: 'complete', label: 'Tabel Pelaksana', message: `${validPelaksana.length} personel pelaksana terdaftar (tabel tanda tangan aktif)` });
      } else {
        items.push({ field: 'pelaksana', status: 'incomplete', label: 'Tabel Pelaksana', message: 'Tabel tanda tangan aktif namun belum ada personel yang ditambahkan' });
      }
    } else {
      items.push({ field: 'pelaksana', status: 'complete', label: 'Tabel Pelaksana', message: 'Format tanpa tabel tanda tangan pelaksana dipilih' });
    }

    const validVillages = this.villages.filter(v => v.desa && v.desa.trim());
    const withNotes = validVillages.filter(v => (v.notes && v.notes.trim()) || (v.narrative && v.narrative.trim()));
    if (validVillages.length > 0 && withNotes.length === validVillages.length) {
      items.push({ field: 'villages', status: 'complete', label: 'Desa & Narasi Capaian', message: `Lengkap: ${validVillages.length} desa (${validVillages.map(v => v.desa.trim()).join(', ')}) memiliki catatan/narasi lapangan` });
    } else if (validVillages.length > 0) {
      items.push({ field: 'villages', status: 'incomplete', label: 'Desa & Narasi Capaian', message: `${validVillages.length} desa terdaftar, namun ${validVillages.length - withNotes.length} desa belum memiliki catatan lapangan` });
    } else {
      items.push({ field: 'villages', status: 'incomplete', label: 'Desa & Narasi Capaian', message: 'Belum ada nama desa dan catatan lapangan yang diisi' });
    }

    if (this.photos.length > 0) {
      const stampedCount = this.photos.filter(p => p.has_timestamp || p.alreadyStamped || p.timeStr).length;
      if (stampedCount === this.photos.length) {
        items.push({ field: 'photos', status: 'complete', label: 'Foto Dokumentasi', message: `Lengkap: ${this.photos.length} foto tersedia (seluruh foto telah memiliki timestamp GPS)` });
      } else if (stampedCount > 0) {
        items.push({ field: 'photos', status: 'incomplete', label: 'Foto Dokumentasi', message: `${this.photos.length} foto tersedia (${stampedCount} bertimestamp, ${this.photos.length - stampedCount} belum). Klik 'Terapkan Jadwal & Geotag ke Foto'` });
      } else {
        items.push({ field: 'photos', status: 'incomplete', label: 'Foto Dokumentasi', message: `${this.photos.length} foto tersedia (BELUM bertimestamp GPS). Klik 'Terapkan Jadwal & Geotag ke Foto'` });
      }
    } else {
      items.push({ field: 'photos', status: 'incomplete', label: 'Foto Dokumentasi', message: 'Belum ada foto dokumentasi lapangan yang diunggah' });
    }

    const completedCount = items.filter(it => it.status === 'complete').length;
    const totalCount = items.length;
    const scorePct = Math.round((completedCount / totalCount) * 100);

    const auditReport = {
      score_percent: scorePct,
      completed_count: completedCount,
      incomplete_count: totalCount - completedCount,
      summary: `Progres kelengkapan dokumen terpantau ${scorePct}% secara real-time. ${completedCount} komponen lengkap, ${totalCount - completedCount} komponen siap dilengkapi sebelum unduh .docx.`,
      items
    };

    const toolbarScore = document.getElementById('reportAuditToolbarScore');
    if (toolbarScore) {
      toolbarScore.textContent = `${scorePct}%`;
      toolbarScore.style.color = scorePct >= 80 ? '#34d399' : (scorePct >= 50 ? '#fbbf24' : '#cbd5e1');
    }

    const statusText = document.getElementById('reportStatusSummary');
    if (statusText) {
      statusText.textContent = (this.studioMode === 'stamp')
        ? `Mode Stempel Foto • ${this.photos.length} Foto`
        : `${validVillages.length} Desa • ${this.photos.length} Foto Dokumentasi`;
    }

    const isComplete = (scorePct === 100);
    const btnDocx = document.getElementById('btnGenerateReportDocx');
    const warningContainer = document.getElementById('reportIncompleteWarning');
    const pctEl = document.getElementById('reportIncompletePercent');
    const itemsListEl = document.getElementById('reportIncompleteItemsList');

    if (btnDocx) {
      btnDocx.disabled = !isComplete;
      btnDocx.classList.toggle('disabled', !isComplete);
      if (!isComplete) {
        btnDocx.setAttribute('aria-disabled', 'true');
        btnDocx.title = `Kelengkapan dokumen belum 100% (${scorePct}%). Lengkapi seluruh data untuk mengunduh laporan.`;
      } else {
        btnDocx.removeAttribute('aria-disabled');
        btnDocx.title = 'Download & Susun Laporan Word (.docx) (Ctrl+S)';
      }
    }

    if (warningContainer) {
      if (this.studioMode === 'stamp' || isComplete) {
        warningContainer.style.display = 'none';
      } else {
        warningContainer.style.display = 'block';
        if (pctEl) pctEl.textContent = `${scorePct}%`;
        if (itemsListEl) {
          const labels = items.filter(it => it.status !== 'complete').map(it => it.label).join(', ');
          itemsListEl.textContent = `Komponen belum lengkap: ${labels || 'Data belum terisi'}. Lengkapi seluruh data dan foto bertimestamp sebelum mengunduh.`;
        }
      }
    }

    const card = document.getElementById('reportAuditCard');
    if (card && card.style.display !== 'none') {
      const currentFileName = document.getElementById('reportAuditFileName')?.textContent || (this.currentLoadedDocxName || 'Dokumen Monev Pamsimas');
      this.renderAuditCard(auditReport, currentFileName, false);
    }

    return auditReport;
  },

  toggleAuditCard() {
    const card = document.getElementById('reportAuditCard');
    if (!card) return;
    if (card.style.display === 'none' || !card.style.display) {
      card.style.display = 'block';
      const curAudit = this.evaluateRealtimeAudit();
      const fn = document.getElementById('reportAuditFileName')?.textContent || (this.currentLoadedDocxName || 'Dokumen Monev Pamsimas');
      this.renderAuditCard(curAudit, fn, true);
    } else {
      card.style.display = 'none';
    }
  },

  updateSummaryBadge() {
    const badgeVillage = document.getElementById('reportVillagesBadge');
    if (badgeVillage) badgeVillage.textContent = `${this.villages.length} Desa`;
    const statusText = document.getElementById('reportStatusSummary');
    if (statusText) {
      if (this.studioMode === 'stamp') {
        statusText.textContent = `Mode Stempel Foto • ${this.photos.length} Foto`;
      } else {
        const pelaksanaCount = this.includePelaksana ? this.pelaksanaList.filter(Boolean).length : 0;
        statusText.textContent = `${this.villages.length} Desa • ${pelaksanaCount > 0 ? pelaksanaCount + ' Pelaksana' : 'Tanpa Tabel Pelaksana'} • ${this.photos.length} Foto`;
      }
    }
    this.evaluateRealtimeAudit();
  }
};
