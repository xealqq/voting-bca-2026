(() => {
  let config = {
    getPin: () => '',
    getCurrentState: () => null,
    onStateChanged: () => {},
  };

  let cachedBackups = [];
  let activePreviewBackup = null;

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function csvCell(value) {
    let text = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }

  function formatDateTime(isoString) {
    try {
      return new Intl.DateTimeFormat('id-ID', {
        dateStyle: 'medium',
        timeStyle: 'medium',
        timeZone: 'Asia/Jakarta',
      }).format(new Date(isoString));
    } catch {
      return isoString || '-';
    }
  }

  async function apiFetch(url, options = {}) {
    const pin = config.getPin();
    if (!pin) throw new Error('Masukkan PIN Admin terlebih dahulu.');

    const res = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        'x-admin-pin': pin,
        ...(options.headers || {}),
      },
      cache: 'no-store',
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `Gagal menghubungi server (${res.status}).`);
    }
    return data;
  }

  function normalizeCandidatesFromSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return [];
    const raw = Array.isArray(snapshot.videos)
      ? snapshot.videos
      : Array.isArray(snapshot.candidates)
      ? snapshot.candidates
      : [];

    const scoreMap = snapshot.votes && typeof snapshot.votes === 'object' && !Array.isArray(snapshot.votes)
      ? snapshot.votes
      : snapshot.scores && typeof snapshot.scores === 'object' && !Array.isArray(snapshot.scores)
      ? snapshot.scores
      : {};

    return raw.map((item, idx) => {
      const id = String(item.id || `vid-${idx + 1}`);
      const title = String(item.title || item.name || item.label || `Video ${idx + 1}`);
      const team = String(item.team || item.unit || '');
      const driveUrl = String(item.driveUrl || item.url || item.link || '');
      const driveId = String(item.driveId || window.VideoHelpers?.extractDriveId(driveUrl) || '');
      const votes = Number(item.votes ?? item.score ?? item.count ?? scoreMap[id] ?? 0);
      return { id, title, team, driveUrl, driveId, votes };
    });
  }

  function extractResultsAndLogs(snapshot) {
    const candidates = normalizeCandidatesFromSnapshot(snapshot);
    const results = [...candidates].sort((a, b) => b.votes - a.votes);

    let logs = [];
    if (Array.isArray(snapshot?.auditLog)) {
      logs = snapshot.auditLog;
    } else if (Array.isArray(snapshot?.log)) {
      logs = snapshot.log;
    } else if (Array.isArray(snapshot?.voters)) {
      logs = snapshot.voters;
    } else if (snapshot?.voters && typeof snapshot.voters === 'object') {
      logs = Object.entries(snapshot.voters).map(([key, val]) =>
        typeof val === 'object' && val !== null ? { devId: key, ...val } : { devId: key, videoId: val }
      );
    }

    return { results, logs };
  }

  function buildNextSessionState(currentState, candidateList, sessionKey, sessionLabel) {
    const cleanVideos = candidateList.map((v, idx) => ({
      id: v.id || `vid-${idx + 1}`,
      title: v.title || `Video ${idx + 1}`,
      team: v.team || '',
      driveUrl: v.driveUrl || '',
      driveId: v.driveId || '',
      votes: 0,
    }));

    return {
      ...(currentState || {}),
      activeSession: sessionKey,
      activeSessionLabel: sessionLabel,
      isOpen: false,
      status: 'closed',
      showQuickCount: false,
      showWinnerReveal: false,
      countdownStartedAt: null,
      openAt: null,
      mode: 'employee',
      maxVotes: 1,
      videos: cleanVideos,
      voters: {},
      auditLog: [],
      resetCounts: {},
    };
  }

  function renderSourceDropdown() {
    const select = document.getElementById('backupSourceSelect');
    if (!select) return;

    if (cachedBackups.length === 0) {
      select.innerHTML = '<option value="">Belum ada arsip tersimpan</option>';
      return;
    }

    const previous = select.value;
    select.innerHTML = cachedBackups
      .map((item) => {
        const text = `${item.session_label} (${item.candidate_count} video, ${item.voter_count} suara) — ${item.session_key}`;
        return `<option value="${escapeHtml(item.id)}">${escapeHtml(text)}</option>`;
      })
      .join('');

    if (previous && cachedBackups.some((b) => b.id === previous)) {
      select.value = previous;
    } else {
      const prelim = cachedBackups.find((b) => b.session_key === 'backup_preliminary_2026');
      const seventeen = cachedBackups.find((b) => Number(b.candidate_count) >= 17 && !b.is_auto_safety);
      if (prelim) select.value = prelim.id;
      else if (seventeen) select.value = seventeen.id;
    }
  }

  function renderTable() {
    const tbody = document.getElementById('backupListBody');
    if (!tbody) return;

    if (cachedBackups.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="text-center muted-text">Belum ada arsip sesi tersimpan.</td></tr>';
      return;
    }

    tbody.innerHTML = cachedBackups
      .map((item) => {
        const badge = item.is_auto_safety
          ? '<span class="bk-badge bk-badge-auto">AUTO</span>'
          : '<span class="bk-badge bk-badge-main">ARSIP</span>';
        return `
          <tr>
            <td>
              <div><strong>${escapeHtml(item.session_label)}</strong>${badge}</div>
              <small class="muted-text">${escapeHtml(item.session_key)}</small>
            </td>
            <td>${Number(item.candidate_count || 0)}</td>
            <td>${Number(item.voter_count || 0)}</td>
            <td><small>${escapeHtml(formatDateTime(item.archived_at))}</small></td>
            <td class="bk-actions">
              <button type="button" class="btn btn-ghost btn-sm" data-bk-action="view" data-id="${escapeHtml(item.id)}">Lihat</button>
              <button type="button" class="btn btn-ghost btn-sm" data-bk-action="csv" data-id="${escapeHtml(item.id)}">CSV</button>
              <button type="button" class="btn btn-ghost btn-sm" data-bk-action="json" data-id="${escapeHtml(item.id)}">JSON</button>
              <button type="button" class="btn btn-danger btn-sm" data-bk-action="restore" data-id="${escapeHtml(item.id)}" data-label="${escapeHtml(item.session_label)}">Restore</button>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function renderPreviewContent(backup, filterText = '') {
    const bodyEl = document.getElementById('backupPreviewBody');
    if (!bodyEl) return;

    const { results, logs } = extractResultsAndLogs(backup.snapshot_state);
    const q = String(filterText || '').trim().toLowerCase();

    const filteredLogs = q
      ? logs.filter((l) =>
          [l.name, l.nama, l.unit, l.divisi, l.videoTitle, l.choice, l.videoId]
            .join(' ')
            .toLowerCase()
            .includes(q)
        )
      : logs;

    const resultRows = results.length
      ? results
          .map(
            (r, i) => `
          <tr>
            <td>#${i + 1}</td>
            <td>${escapeHtml(r.title)}</td>
            <td>${escapeHtml(r.team || '-')}</td>
            <td class="text-right"><strong>${r.votes}</strong></td>
          </tr>`
          )
          .join('')
      : '<tr><td colspan="4" class="text-center muted-text">Tidak ada kandidat di arsip ini. Unduh JSON untuk cek isi mentah.</td></tr>';

    const logRows = filteredLogs.length
      ? filteredLogs
          .map(
            (l, i) => `
          <tr>
            <td>${i + 1}</td>
            <td>${escapeHtml(l.name || l.nama || '-')}</td>
            <td>${escapeHtml(l.unit || l.divisi || '-')}</td>
            <td>${escapeHtml(l.videoTitle || l.choice || l.videoId || '-')}</td>
            <td><small>${escapeHtml(l.at || l.time || l.timestamp ? formatDateTime(l.at || l.time || l.timestamp) : '-')}</small></td>
          </tr>`
          )
          .join('')
      : '<tr><td colspan="5" class="text-center muted-text">Tidak ada entri audit log yang cocok.</td></tr>';

    bodyEl.innerHTML = `
      <h4 class="sub-heading">Rekap Skor Akhir (${results.length} video)</h4>
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>Rank</th><th>Video</th><th>Tim / Unit</th><th class="text-right">Suara</th></tr></thead>
          <tbody>${resultRows}</tbody>
        </table>
      </div>
      <h4 class="sub-heading" style="margin-top: 18px;">Audit Log Pemilih (${filteredLogs.length} / ${logs.length} entri)</h4>
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>#</th><th>Nama</th><th>Unit</th><th>Pilihan Video</th><th>Waktu (WIB)</th></tr></thead>
          <tbody>${logRows}</tbody>
        </table>
      </div>
    `;
  }

  function openPreviewModal(backup) {
    activePreviewBackup = backup;
    const modal = document.getElementById('backupPreviewModal');
    const titleEl = document.getElementById('backupPreviewTitle');
    const metaEl = document.getElementById('backupPreviewMeta');
    const filterEl = document.getElementById('backupPreviewFilter');
    if (!modal) return;

    titleEl.textContent = `Callback Arsip: ${backup.session_label}`;
    metaEl.textContent = `Kode: ${backup.session_key} • Diarsipkan: ${formatDateTime(backup.archived_at)} • Mode Read-Only (voting aktif tidak berubah)`;
    if (filterEl) filterEl.value = '';
    renderPreviewContent(backup, '');
    modal.hidden = false;
  }

  function downloadFile(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportCsv(backup) {
    const { results, logs } = extractResultsAndLogs(backup.snapshot_state);
    const lines = [
      ['ARSIP SESI', backup.session_label, backup.session_key, formatDateTime(backup.archived_at)].map(csvCell).join(','),
      '',
      ['RANK', 'VIDEO', 'TIM / UNIT', 'TOTAL SUARA'].map(csvCell).join(','),
      ...results.map((r, i) => [i + 1, r.title, r.team || '-', r.votes].map(csvCell).join(',')),
      '',
      ['NO', 'NAMA', 'UNIT', 'PILIHAN VIDEO', 'WAKTU', 'DEVICE_ID'].map(csvCell).join(','),
      ...logs.map((l, i) =>
        [
          i + 1,
          l.name || l.nama || '-',
          l.unit || l.divisi || '-',
          l.videoTitle || l.choice || l.videoId || '-',
          l.at || l.time || l.timestamp || '-',
          l.devId || l.deviceId || '-',
        ]
          .map(csvCell)
          .join(',')
      ),
    ];
    downloadFile(`backup-${backup.session_key}.csv`, `\uFEFF${lines.join('\r\n')}`, 'text/csv;charset=utf-8;');
  }

  async function loadList() {
    const data = await apiFetch('/api/backups');
    cachedBackups = data.backups || [];
    renderTable();
    renderSourceDropdown();
    return cachedBackups;
  }

  async function archiveAndSwitchFromSource(mode) {
    const select = document.getElementById('backupSourceSelect');
    const sourceId = select?.value;
    if (!sourceId) {
      alert('Pilih dulu arsip sumber video di dropdown.');
      return;
    }

    const detail = await apiFetch(`/api/backups?id=${encodeURIComponent(sourceId)}`);
    const candidates = normalizeCandidatesFromSnapshot(detail.backup.snapshot_state);
    if (candidates.length === 0) {
      alert('Arsip yang dipilih tidak berisi daftar video.');
      return;
    }

    let pickedVideos;
    let defaultArchiveKey;
    let defaultArchiveLabel;
    let targetSessionKey;
    let targetSessionLabel;

    const currentState = config.getCurrentState() || {};

    if (mode === 'top5') {
      pickedVideos = [...candidates].sort((a, b) => b.votes - a.votes).slice(0, 5);
      defaultArchiveKey = currentState.activeSession || 'before_final_top5_2026';
      defaultArchiveLabel = currentState.activeSessionLabel || 'Arsip Sebelum Final Top 5';
      targetSessionKey = 'final_top5_2026';
      targetSessionLabel = 'Sesi 2 — Final Top 5 (Juara 1, 2, 3)';
    } else {
      pickedVideos = candidates; // SEMUA video utuh (17 video termasuk Juara 1–3)
      defaultArchiveKey = 'final_top5_2026';
      defaultArchiveLabel = 'Sesi 2 — Final Top 5 (Juara 1, 2, 3)';
      targetSessionKey = 'best_video_2026';
      targetSessionLabel = `Sesi 3 — Best Video (${pickedVideos.length} Video)`;
    }

    const archiveKey = prompt(
      `Masukkan KODE ARSIP untuk membackup sesi aktif sekarang sebelum pindah:\n(Harus unik agar tidak menimpa arsip lama)`,
      defaultArchiveKey
    );
    if (!archiveKey || !archiveKey.trim()) return;

    const archiveLabel = prompt(
      `Masukkan LABEL ARSIP untuk sesi yang sedang dibackup:`,
      defaultArchiveLabel
    );
    if (!archiveLabel || !archiveLabel.trim()) return;

    const ok = confirm(
      `Konfirmasi pindah sesi:\n\n` +
        `1. Sesi aktif sekarang dibackup permanen sebagai "${archiveKey.trim()}"\n` +
        `2. Sesi baru menjadi "${targetSessionLabel}" (${pickedVideos.length} video)\n` +
        `3. Semua skor direset ke 0, daftar pemilih dikosongkan, status DITUTUP.\n\nLanjutkan?`
    );
    if (!ok) return;

    const nextState = buildNextSessionState(currentState, pickedVideos, targetSessionKey, targetSessionLabel);

    const res = await apiFetch('/api/backups', {
      method: 'POST',
      body: JSON.stringify({
        action: 'archive_and_switch',
        sessionKey: archiveKey.trim(),
        sessionLabel: archiveLabel.trim(),
        nextState,
      }),
    });

    await loadList();
    config.onStateChanged();
    alert(`Berhasil! Sesi lama tersimpan di "${res.session_key}" (${res.voter_count} suara). Sesi "${targetSessionLabel}" sudah siap dalam status DITUTUP untuk kamu cek.`);
  }

  let eventsBound = false;

  function bindEvents() {
    if (eventsBound) return;
    eventsBound = true;

    document.getElementById('backupListBody')?.addEventListener('click', async (event) => {
      const btn = event.target.closest('button[data-bk-action]');
      if (!btn) return;
      const action = btn.dataset.bkAction;
      const id = btn.dataset.id;

      try {
        if (action === 'view' || action === 'csv' || action === 'json') {
          const detail = await apiFetch(`/api/backups?id=${encodeURIComponent(id)}`);
          if (action === 'view') openPreviewModal(detail.backup);
          if (action === 'csv') exportCsv(detail.backup);
          if (action === 'json') {
            downloadFile(
              `backup-${detail.backup.session_key}.json`,
              JSON.stringify(detail.backup, null, 2),
              'application/json;charset=utf-8;'
            );
          }
        } else if (action === 'restore') {
          const typed = prompt(
            `PERINGATAN RESTORE:\nData aktif sekarang akan di-auto-backup dulu, lalu digantikan oleh arsip "${btn.dataset.label}" dalam kondisi DITUTUP.\n\nKetik RESTORE untuk lanjut:`
          );
          if (typed !== 'RESTORE') return;
          await apiFetch('/api/backups', {
            method: 'POST',
            body: JSON.stringify({ action: 'restore', backupId: id }),
          });
          await loadList();
          config.onStateChanged();
          alert('Restore berhasil! Cek hasilnya sebelum membuka voting kembali.');
        }
      } catch (err) {
        alert(`Gagal: ${err.message}`);
      }
    });

    document.getElementById('btnRefreshBackups')?.addEventListener('click', () => {
      loadList().catch((err) => alert(err.message));
    });

    document.getElementById('btnArchiveCurrent')?.addEventListener('click', async () => {
      const keyEl = document.getElementById('backupKeyInput');
      const labelEl = document.getElementById('backupLabelInput');
      const key = keyEl?.value?.trim();
      const label = labelEl?.value?.trim();
      if (!key || !label) {
        alert('Isi Kode Arsip Unik dan Label Arsip terlebih dahulu.');
        return;
      }
      try {
        const res = await apiFetch('/api/backups', {
          method: 'POST',
          body: JSON.stringify({ action: 'archive', sessionKey: key, sessionLabel: label }),
        });
        if (keyEl) keyEl.value = '';
        if (labelEl) labelEl.value = '';
        await loadList();
        alert(`Arsip "${res.session_key}" berhasil disimpan permanen (${res.voter_count} suara).`);
      } catch (err) {
        alert(`Gagal backup: ${err.message}`);
      }
    });

    document.getElementById('btnLoadTop5FromArchive')?.addEventListener('click', () => {
      archiveAndSwitchFromSource('top5').catch((err) => alert(`Gagal pindah sesi: ${err.message}`));
    });

    document.getElementById('btnSwitchBestVideo')?.addEventListener('click', () => {
      archiveAndSwitchFromSource('all').catch((err) => alert(`Gagal pindah sesi: ${err.message}`));
    });

    document.getElementById('btnCloseBackupModal')?.addEventListener('click', () => {
      const modal = document.getElementById('backupPreviewModal');
      if (modal) modal.hidden = true;
      activePreviewBackup = null;
    });

    document.getElementById('backupPreviewFilter')?.addEventListener('input', (e) => {
      if (activePreviewBackup) {
        renderPreviewContent(activePreviewBackup, e.target.value);
      }
    });
  }

  function init(userConfig) {
    config = { ...config, ...userConfig };
    bindEvents();
  }

  window.BackupAdmin = { init, loadList };
})();
