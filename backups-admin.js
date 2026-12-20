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

  function parseEpoch(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw > 1e8 && raw < 1e11 ? raw * 1000 : raw;
    }
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (!trimmed) return 0;
      if (/^\d+(\.\d+)?$/.test(trimmed)) {
        const num = Number(trimmed);
        return num > 1e8 && num < 1e11 ? num * 1000 : num;
      }
      const parsed = Date.parse(trimmed);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    return 0;
  }

  function formatDateTime(raw) {
    const epoch = parseEpoch(raw);
    if (!epoch) return typeof raw === 'string' && raw.trim() ? raw.trim() : '-';
    try {
      return `${new Intl.DateTimeFormat('id-ID', {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        timeZone: 'Asia/Jakarta',
      }).format(new Date(epoch))} WIB`;
    } catch {
      return String(raw || '-');
    }
  }

  function setBackupError(message) {
    const banner = document.getElementById('backupErrorBanner');
    if (banner) {
      banner.hidden = !message;
      banner.textContent = message ? `⚠️ ${message}` : '';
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
    const raw = Array.isArray(snapshot.videos) && snapshot.videos.length > 0
      ? snapshot.videos
      : Array.isArray(snapshot.candidates)
      ? snapshot.candidates
      : [];

    const scoreMap =
      snapshot.votes && typeof snapshot.votes === 'object' && !Array.isArray(snapshot.votes)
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
    const mediaMap = {};
    candidates.forEach((c, idx) => {
      const num = String(idx + 1).padStart(2, '0');
      mediaMap[c.id] = { title: c.title, label: `#${num} ${c.title}` };
    });

    const votersRaw = snapshot?.voters;
    const votersObj =
      votersRaw && typeof votersRaw === 'object' && !Array.isArray(votersRaw)
        ? votersRaw
        : {};
    const voterEntries = Object.entries(votersObj).filter(
      ([, v]) => v && typeof v === 'object'
    );
    const auditArr = Array.isArray(snapshot?.auditLog)
      ? snapshot.auditLog
      : Array.isArray(snapshot?.log)
      ? snapshot.log
      : [];

    const matchedVoterKeys = new Set();
    const logs = [];

    const inferRole = (rawRole, unit) => {
      const r = String(rawRole || '').trim();
      if (r) return r;
      const u = String(unit || '').toLowerCase();
      if (u.includes('vip') || u.includes('atasan') || u.includes('ceo')) return 'VIP';
      return 'Peserta';
    };

    const findMatchingVoter = (devId, videoId, keyHint, epoch) => {
      if (keyHint && votersObj[keyHint] && typeof votersObj[keyHint] === 'object') {
        return [keyHint, votersObj[keyHint]];
      }
      if (devId && votersObj[devId] && typeof votersObj[devId] === 'object') {
        return [devId, votersObj[devId]];
      }
      return (
        voterEntries.find(([vk, info]) => {
          if (matchedVoterKeys.has(vk)) return false;
          const vDev = String(info.devId || vk.split('#')[0] || '').trim();
          const vVid = String(info.videoId || info.candidateId || '').trim();
          const vEpoch = parseEpoch(info.at ?? info.timestamp ?? info.ts);
          const sameDev = devId && vDev === devId;
          const sameVid = !videoId || !vVid || vVid === videoId;
          const closeTime = !epoch || !vEpoch || Math.abs(epoch - vEpoch) < 15000;
          return sameDev && sameVid && closeTime;
        }) || null
      );
    };

    // 1. Ambil dari auditLog jika ada
    auditArr.forEach((entry) => {
      if (!entry || typeof entry !== 'object') return;
      const devId = String(entry.devId || entry.deviceId || '').trim();
      const videoId = String(entry.videoId || entry.candidateId || '').trim();
      const epoch = parseEpoch(entry.at ?? entry.timestamp ?? entry.time ?? entry.ts);
      const matched = findMatchingVoter(devId, videoId, entry.voterKey, epoch);
      if (matched) matchedVoterKeys.add(matched[0]);
      const fb = matched ? matched[1] : {};

      const finalVideoId = videoId || String(fb.videoId || fb.candidateId || '').trim();
      const finalUnit = String(entry.unit || entry.divisi || fb.unit || '-').trim();
      const rawTime = entry.at ?? entry.timestamp ?? entry.time ?? entry.ts ?? fb.at ?? fb.timestamp ?? fb.ts ?? 0;

      logs.push({
        source: 'auditLog',
        name: String(entry.name || entry.nama || fb.name || '-').trim(),
        role: inferRole(entry.role || fb.role, finalUnit),
        unit: finalUnit,
        videoId: finalVideoId,
        videoLabel:
          (finalVideoId && mediaMap[finalVideoId]?.label) ||
          String(entry.videoTitle || entry.choice || fb.videoTitle || finalVideoId || '-'),
        rawTime,
        epoch: parseEpoch(rawTime),
        deviceInfo: String(entry.deviceInfo || entry.device || fb.deviceInfo || '-').trim(),
        devId: devId || String(fb.devId || '-').trim(),
        ip: String(entry.ip || fb.ip || '-').trim(),
      });
    });

    // 2. SELALU lanjut baca voters (termasuk saat auditLog kosong [])
    if (Array.isArray(votersRaw)) {
      votersRaw.forEach((info, idx) => {
        if (!info || typeof info !== 'object') return;
        const videoId = String(info.videoId || info.candidateId || '').trim();
        const unit = String(info.unit || info.divisi || '-').trim();
        const rawTime = info.at ?? info.timestamp ?? info.time ?? info.ts ?? 0;
        logs.push({
          source: 'voters',
          name: String(info.name || info.nama || '-').trim(),
          role: inferRole(info.role, unit),
          unit,
          videoId,
          videoLabel:
            (videoId && mediaMap[videoId]?.label) ||
            String(info.videoTitle || info.choice || videoId || '-'),
          rawTime,
          epoch: parseEpoch(rawTime),
          deviceInfo: String(info.deviceInfo || info.device || '-').trim(),
          devId: String(info.devId || info.deviceId || `row-${idx + 1}`).trim(),
          ip: String(info.ip || '-').trim(),
        });
      });
    } else {
      voterEntries.forEach(([entryKey, info]) => {
        if (matchedVoterKeys.has(entryKey)) return;
        const devId = String(info.devId || entryKey.split('#')[0] || entryKey).trim();
        const videoId = String(info.videoId || info.candidateId || '').trim();
        const unit = String(info.unit || info.divisi || '-').trim();
        const rawTime = info.at ?? info.timestamp ?? info.time ?? info.ts ?? 0;

        logs.push({
          source: 'voters',
          name: String(info.name || info.nama || '-').trim(),
          role: inferRole(info.role, unit),
          unit,
          videoId,
          videoLabel:
            (videoId && mediaMap[videoId]?.label) ||
            String(info.videoTitle || info.choice || videoId || '-'),
          rawTime,
          epoch: parseEpoch(rawTime),
          deviceInfo: String(info.deviceInfo || info.device || '-').trim(),
          devId: devId || '-',
          ip: String(info.ip || '-').trim(),
        });
      });
    }

    logs.sort((a, b) => b.epoch - a.epoch);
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

    const next = {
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

    if (Array.isArray(currentState?.candidates)) {
      next.candidates = cleanVideos.map((v) => ({
        id: v.id,
        title: v.title,
        team: v.team,
        url: v.driveUrl,
        votes: 0,
      }));
    }

    return next;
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
      tbody.innerHTML =
        '<tr><td colspan="5" class="text-center muted-text">Belum ada arsip sesi tersimpan.</td></tr>';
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
          [l.name, l.role, l.unit, l.videoLabel, l.deviceInfo, l.devId, l.ip]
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
          .map((l, i) => {
            const isVip = String(l.role || '').toUpperCase().includes('VIP');
            const roleHtml = isVip
              ? '<span class="bk-badge bk-badge-auto" style="margin-left:0;">👑 VIP</span>'
              : `<span class="muted-text">${escapeHtml(l.role || 'Peserta')}</span>`;
            const shortDev = l.devId.length > 12 ? `${l.devId.slice(0, 12)}…` : l.devId;
            return `
              <tr>
                <td>${i + 1}</td>
                <td><strong>${escapeHtml(l.name)}</strong></td>
                <td>${roleHtml}</td>
                <td>${escapeHtml(l.unit)}</td>
                <td>${escapeHtml(l.videoLabel)}</td>
                <td><small>${escapeHtml(formatDateTime(l.rawTime))}</small></td>
                <td><small class="muted-text">${escapeHtml(l.deviceInfo)}</small></td>
                <td><small class="muted-text" title="${escapeHtml(l.devId)}">${escapeHtml(shortDev)}</small></td>
                <td><small><code>${escapeHtml(l.ip)}</code></small></td>
              </tr>`;
          })
          .join('')
      : '<tr><td colspan="9" class="text-center muted-text">Tidak ada entri audit log yang cocok.</td></tr>';

    bodyEl.innerHTML = `
      <h4 class="sub-heading">Rekap Skor Akhir (${results.length} video)</h4>
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th>Rank</th><th>Video</th><th>Tim / Unit</th><th class="text-right">Suara</th></tr></thead>
          <tbody>${resultRows}</tbody>
        </table>
      </div>
      <h4 class="sub-heading" style="margin-top: 18px;">Audit Log Pemilih Lengkap (${filteredLogs.length} / ${logs.length} entri)</h4>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Nama</th>
              <th>Role</th>
              <th>Unit</th>
              <th>Pilihan Video</th>
              <th>Waktu (WIB)</th>
              <th>Perangkat / OS</th>
              <th>Device ID</th>
              <th>IP Address</th>
            </tr>
          </thead>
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
      ['NO', 'WAKTU_WIB', 'NAMA', 'ROLE', 'UNIT', 'PILIHAN_VIDEO', 'PERANGKAT_OS', 'DEVICE_ID', 'IP_ADDRESS', 'SUMBER_DATA'].map(csvCell).join(','),
      ...logs.map((l, i) =>
        [
          i + 1,
          formatDateTime(l.rawTime),
          l.name,
          l.role,
          l.unit,
          l.videoLabel,
          l.deviceInfo,
          l.devId,
          l.ip,
          l.source,
        ]
          .map(csvCell)
          .join(',')
      ),
    ];
    downloadFile(`backup-${backup.session_key}.csv`, `\uFEFF${lines.join('\r\n')}`, 'text/csv;charset=utf-8;');
  }

  async function loadList() {
    try {
      const data = await apiFetch('/api/backups');
      cachedBackups = data.backups || [];
      setBackupError('');
      renderTable();
      renderSourceDropdown();
      return cachedBackups;
    } catch (err) {
      setBackupError(err.message);
      const tbody = document.getElementById('backupListBody');
      if (tbody) {
        tbody.innerHTML = `<tr><td colspan="5" class="text-center" style="color:#fca5a5;">Gagal memuat backup: ${escapeHtml(err.message)}</td></tr>`;
      }
      throw err;
    }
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
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');

    if (mode === 'top5') {
      pickedVideos = [...candidates].sort((a, b) => b.votes - a.votes).slice(0, 5);
      defaultArchiveKey = `${currentState.activeSession || 'before_final_top5'}_${stamp}`;
      defaultArchiveLabel = currentState.activeSessionLabel || 'Arsip Sebelum Final Top 5';
      targetSessionKey = 'final_top5_2026';
      targetSessionLabel = 'Sesi 2 — Final Top 5 (Juara 1, 2, 3)';
    } else {
      pickedVideos = candidates;
      defaultArchiveKey = `${currentState.activeSession || 'final_top5'}_${stamp}`;
      defaultArchiveLabel = currentState.activeSessionLabel || 'Sesi 2 — Final Top 5 (Juara 1, 2, 3)';
      targetSessionKey = 'best_video_2026';
      targetSessionLabel = `Sesi 3 — Best Video (${pickedVideos.length} Video)`;
    }

    const archiveKey = prompt(
      'Masukkan KODE ARSIP UNIK untuk membackup sesi aktif sekarang sebelum pindah:\n(Jangan samakan dengan arsip lama agar tidak tertimpa)',
      defaultArchiveKey
    );
    if (!archiveKey || !archiveKey.trim()) return;

    if (cachedBackups.some((b) => b.session_key === archiveKey.trim())) {
      const overwriteOk = confirm(
        `Kode "${archiveKey.trim()}" SUDAH ADA di tabel backup!\nDisarankan memakai kode unik baru agar arsip lama tidak tertimpa.\nTetap lanjut?`
      );
      if (!overwriteOk) return;
    }

    const archiveLabel = prompt(
      'Masukkan LABEL ARSIP untuk sesi yang sedang dibackup:',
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

    document.getElementById('btnBackupModalCsv')?.addEventListener('click', () => {
      if (activePreviewBackup) exportCsv(activePreviewBackup);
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
