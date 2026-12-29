(() => {
  const API_URL = './api/backups';
  let backupsCache = [];
  let activePreviewData = null;

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function getPin() {
    if (window.VotingApp?.getAdminPin) {
      return String(window.VotingApp.getAdminPin() || '').trim();
    }
    return String(sessionStorage.getItem('bca_voting_admin_pin_2026') || '').trim();
  }

  function formatWib(isoStr) {
    if (!isoStr) return '-';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return String(isoStr);
    return d.toLocaleString('id-ID', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  }

  function showBackupError(msg) {
    const el = $('backupErrorBanner');
    if (!el) return;
    if (!msg) {
      el.hidden = true;
      el.textContent = '';
    } else {
      el.hidden = false;
      el.textContent = msg;
    }
  }

  function toast(msg) {
    const container = $('toastContainer');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3800);
  }

  async function apiGet(query = '') {
    const pin = getPin();
    if (!pin) throw new Error('PIN Admin belum tersedia.');
    const res = await fetch(`${API_URL}${query}`, {
      headers: { 'x-admin-pin': pin },
      cache: 'no-store',
    });
    const data = await res.json();
    if (!res.ok || !data?.ok) {
      throw new Error(data?.error || 'Gagal memuat data backup.');
    }
    return data;
  }

  async function apiPost(body) {
    const pin = getPin();
    if (!pin) throw new Error('PIN Admin belum tersedia.');
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-pin': pin,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok || !data?.ok) {
      throw new Error(data?.error || 'Operasi backup gagal.');
    }
    return data;
  }

  function getSnapshotVideos(snapshot) {
    if (!snapshot || typeof snapshot !== 'object') return [];
    if (Array.isArray(snapshot.videos) && snapshot.videos.length > 0) return snapshot.videos;
    if (Array.isArray(snapshot.candidates) && snapshot.candidates.length > 0) return snapshot.candidates;
    return Array.isArray(snapshot.videos) ? snapshot.videos : [];
  }

  function buildAuditRowsFromSnapshot(snapshot) {
    const videos = getSnapshotVideos(snapshot);
    const byId = new Map(videos.map((v, i) => [String(v.id || `V${i + 1}`), v]));
    const logs = Array.isArray(snapshot?.auditLog) ? snapshot.auditLog : [];

    return logs.map((entry, idx) => {
      const vidId = String(entry.videoId || entry.candidateId || '').trim();
      const vObj = byId.get(vidId);
      return {
        no: idx + 1,
        name: entry.name || entry.nama || '-',
        role: entry.role || 'REG',
        unit: entry.unit || entry.divisi || '-',
        videoId: vidId || '-',
        videoTitle: vObj ? vObj.title || vObj.label || vidId : entry.videoTitle || vidId || '-',
        at: entry.at || entry.timestamp || '',
        deviceInfo: entry.deviceInfo || '-',
        devId: entry.devId || entry.deviceId || '-',
        ip: entry.ip || '-',
      };
    });
  }

  function downloadCsv(filename, rows) {
    const csv = rows
      .map((r) =>
        r
          .map((cell) => {
            const s = String(cell ?? '');
            return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
          })
          .join(',')
      )
      .join('\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function renderBackupsTable() {
    const body = $('backupListBody');
    const select = $('backupSourceSelect');
    if (!body) return;

    if (!backupsCache.length) {
      body.innerHTML = `<tr><td colspan="5" class="text-center muted-text">Belum ada arsip di tabel <code>voting_backups</code>.</td></tr>`;
    } else {
      body.innerHTML = backupsCache
        .map((bk) => {
          const badge = bk.is_auto_safety
            ? '<span class="bk-badge bk-badge-auto">AUTO</span>'
            : '<span class="bk-badge bk-badge-main">ARSIP</span>';
          return `
            <tr>
              <td>
                <strong>${escapeHtml(bk.session_label || bk.session_key)}</strong>${badge}
                <div class="muted-text"><code>${escapeHtml(bk.session_key)}</code></div>
              </td>
              <td>${Number(bk.candidate_count || 0)}</td>
              <td><strong>${Number(bk.voter_count || 0)}</strong></td>
              <td>${escapeHtml(formatWib(bk.archived_at))}</td>
              <td>
                <div class="bk-actions">
                  <button type="button" class="btn btn-primary btn-sm" data-bk-view="${escapeHtml(bk.id)}">Lihat</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-bk-csv="${escapeHtml(bk.id)}">CSV</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-bk-json="${escapeHtml(bk.id)}">JSON</button>
                  <button type="button" class="btn btn-danger btn-sm" data-bk-restore="${escapeHtml(bk.id)}" data-bk-label="${escapeHtml(bk.session_label || bk.session_key)}">Restore</button>
                </div>
              </td>
            </tr>
          `;
        })
        .join('');
    }

    if (select) {
      const prevVal = select.value;
      select.innerHTML =
        `<option value="">-- Pilih arsip sumber daftar video --</option>` +
        backupsCache
          .map(
            (bk) =>
              `<option value="${escapeHtml(bk.id)}">${escapeHtml(
                `${bk.session_label || bk.session_key} (${bk.candidate_count || 0} video, ${bk.voter_count || 0} suara)`
              )}</option>`
          )
          .join('');
      if (prevVal && backupsCache.some((b) => String(b.id) === prevVal)) {
        select.value = prevVal;
      }
    }

    body.querySelectorAll('[data-bk-view]').forEach((btn) => {
      btn.addEventListener('click', () => openBackupPreview(btn.getAttribute('data-bk-view')));
    });
    body.querySelectorAll('[data-bk-csv]').forEach((btn) => {
      btn.addEventListener('click', () => exportBackupCsv(btn.getAttribute('data-bk-csv')));
    });
    body.querySelectorAll('[data-bk-json]').forEach((btn) => {
      btn.addEventListener('click', () => exportBackupJson(btn.getAttribute('data-bk-json')));
    });
    body.querySelectorAll('[data-bk-restore]').forEach((btn) => {
      btn.addEventListener('click', () =>
        restoreBackup(btn.getAttribute('data-bk-restore'), btn.getAttribute('data-bk-label'))
      );
    });
  }

  async function loadBackups() {
    showBackupError('');
    try {
      const data = await apiGet('');
      backupsCache = Array.isArray(data.backups) ? data.backups : [];
      renderBackupsTable();
    } catch (err) {
      showBackupError(err.message);
    }
  }

  async function openBackupPreview(id) {
    try {
      const data = await apiGet(`?id=${encodeURIComponent(id)}`);
      const bk = data.backup;
      activePreviewData = bk;
      $('backupPreviewTitle').textContent = `Callback: ${bk.session_label || bk.session_key}`;
      $('backupPreviewMeta').textContent = `Kode: ${bk.session_key} • Diarsipkan: ${formatWib(bk.archived_at)} • ${
        bk.candidate_count || 0
      } video • ${bk.voter_count || 0} suara`;
      $('backupPreviewFilter').value = '';
      renderPreviewBody('');
      $('backupPreviewModal').hidden = false;
    } catch (err) {
      toast(err.message);
    }
  }

  function renderPreviewBody(filterText) {
    const bodyEl = $('backupPreviewBody');
    if (!bodyEl || !activePreviewData) return;
    const snap = activePreviewData.snapshot_state || {};
    const videos = getSnapshotVideos(snap);
    const auditRows = buildAuditRowsFromSnapshot(snap);
    const q = String(filterText || '').trim().toLowerCase();

    const filteredAudit = q
      ? auditRows.filter((r) =>
          `${r.name} ${r.role} ${r.unit} ${r.videoId} ${r.videoTitle} ${r.deviceInfo} ${r.ip}`
            .toLowerCase()
            .includes(q)
        )
      : auditRows;

    const videoTable = `
      <h4 class="sub-heading">Rekap Video &amp; Suara</h4>
      <div class="table-scroll" style="max-height:220px; margin-bottom:14px;">
        <table class="data-table">
          <thead><tr><th>ID Video</th><th>Video</th><th>Tim</th><th class="text-right">Suara</th></tr></thead>
          <tbody>
            ${videos
              .map(
                (v) => `
              <tr>
                <td><span class="pk-badge">${escapeHtml(v.id || '-')}</span></td>
                <td>${escapeHtml(v.title || v.label || '-')}</td>
                <td>${escapeHtml(v.team || '-')}</td>
                <td class="text-right"><strong>${Number(v.votes || 0)}</strong></td>
              </tr>`
              )
              .join('')}
          </tbody>
        </table>
      </div>
    `;

    const auditTable = `
      <h4 class="sub-heading">Audit Log Pemilih (${filteredAudit.length} entri)</h4>
      <div class="table-scroll" style="max-height:280px;">
        <table class="data-table">
          <thead>
            <tr><th>#</th><th>Nama</th><th>Role</th><th>Unit</th><th>ID Video</th><th>Video</th><th>Waktu (WIB)</th><th>Perangkat</th><th>IP</th></tr>
          </thead>
          <tbody>
            ${
              filteredAudit.length
                ? filteredAudit
                    .map(
                      (r) => `
                  <tr>
                    <td>${r.no}</td>
                    <td>${escapeHtml(r.name)}</td>
                    <td>${escapeHtml(r.role)}</td>
                    <td>${escapeHtml(r.unit)}</td>
                    <td><span class="pk-badge">${escapeHtml(r.videoId)}</span></td>
                    <td>${escapeHtml(r.videoTitle)}</td>
                    <td>${escapeHtml(formatWib(r.at))}</td>
                    <td>${escapeHtml(r.deviceInfo)}</td>
                    <td>${escapeHtml(r.ip)}</td>
                  </tr>`
                    )
                    .join('')
                : `<tr><td colspan="9" class="text-center muted-text">Tidak ada entri cocok.</td></tr>`
            }
          </tbody>
        </table>
      </div>
    `;

    bodyEl.innerHTML = videoTable + auditTable;
  }

  async function exportBackupCsv(id) {
    try {
      const data = await apiGet(`?id=${encodeURIComponent(id)}`);
      const bk = data.backup;
      const rows = [
        ['No', 'Nama', 'Role', 'Unit', 'ID Video', 'Pilihan Video', 'Waktu WIB', 'Perangkat', 'Device ID', 'IP'],
      ];
      buildAuditRowsFromSnapshot(bk.snapshot_state).forEach((r) => {
        rows.push([
          r.no,
          r.name,
          r.role,
          r.unit,
          r.videoId,
          r.videoTitle,
          formatWib(r.at),
          r.deviceInfo,
          r.devId,
          r.ip,
        ]);
      });
      downloadCsv(`${bk.session_key || 'backup'}_audit.csv`, rows);
      toast('CSV backup berhasil diunduh.');
    } catch (err) {
      toast(err.message);
    }
  }

  async function exportBackupJson(id) {
    try {
      const data = await apiGet(`?id=${encodeURIComponent(id)}`);
      const bk = data.backup;
      const blob = new Blob([JSON.stringify(bk, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${bk.session_key || 'backup'}_snapshot.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      toast('JSON backup berhasil diunduh.');
    } catch (err) {
      toast(err.message);
    }
  }

  async function restoreBackup(id, label) {
    if (!confirm(`Restore sesi aktif menjadi arsip "${label}"?`)) return;
    try {
      await apiPost({ action: 'restore', backupId: id });
      toast('Backup berhasil di-restore!');
      await loadBackups();
      await window.VotingApp?.refreshAll?.();
    } catch (err) {
      toast(err.message);
    }
  }

  async function archiveCurrent() {
    const key = String($('backupKeyInput')?.value || '').trim();
    const label = String($('backupLabelInput')?.value || '').trim();
    if (!key || !label) {
      toast('Isi Kode Arsip Unik dan Label Arsip terlebih dahulu.');
      return;
    }
    try {
      await apiPost({ action: 'archive', sessionKey: key, sessionLabel: label });
      toast('Sesi aktif berhasil di-backup!');
      $('backupKeyInput').value = '';
      $('backupLabelInput').value = '';
      await loadBackups();
    } catch (err) {
      toast(err.message);
    }
  }

  async function switchFromArchive(mode) {
    const sourceId = String($('backupSourceSelect')?.value || '').trim();
    if (!sourceId) {
      toast('Pilih arsip sumber daftar video terlebih dahulu.');
      return;
    }
    try {
      const data = await apiGet(`?id=${encodeURIComponent(sourceId)}`);
      const srcVideos = getSnapshotVideos(data.backup?.snapshot_state);
      if (!srcVideos.length) {
        toast('Arsip terpilih tidak memiliki daftar video.');
        return;
      }

      let nextVideos;
      let sessionKey;
      let sessionLabel;
      if (mode === 'top5') {
        nextVideos = [...srcVideos]
          .sort((a, b) => (Number(b.votes) || 0) - (Number(a.votes) || 0))
          .slice(0, 5)
          .map((v, i) => ({ ...v, order: i + 1, votes: 0 }));
        sessionKey = `final_top5_${Date.now()}`;
        sessionLabel = 'Sesi 2 — Final Top 5 (Juara 1, 2, 3)';
      } else {
        nextVideos = srcVideos.map((v, i) => ({ ...v, order: i + 1, votes: 0 }));
        sessionKey = `best_video_${Date.now()}`;
        sessionLabel = `Sesi 3 — Best Video (${nextVideos.length} Video)`;
      }

      const nextState = {
        activeSession: sessionKey,
        activeSessionLabel: sessionLabel,
        isOpen: false,
        status: 'closed',
        showQuickCount: false,
        showWinnerReveal: false,
        videosHidden: false,
        countdownStartedAt: null,
        closeCountdownStartedAt: null,
        tieRunoffActive: false,
        tieRunoffIds: [],
        openAt: null,
        videos: nextVideos,
        voters: {},
        auditLog: [],
        resetCounts: {},
        updatedAt: new Date().toISOString(),
      };

      const stamp = Date.now();
      await apiPost({
        action: 'archive_and_switch',
        sessionKey: `archive_before_switch_${stamp}`,
        sessionLabel: `Backup Otomatis Sebelum Pindah ke ${sessionLabel}`,
        nextState,
      });

      toast(`Berhasil pindah ke ${sessionLabel}!`);
      await loadBackups();
      await window.VotingApp?.refreshAll?.();
    } catch (err) {
      toast(err.message);
    }
  }

  function bindBackupEvents() {
    $('btnRefreshBackups')?.addEventListener('click', loadBackups);
    $('btnArchiveCurrent')?.addEventListener('click', archiveCurrent);
    $('btnLoadTop5FromArchive')?.addEventListener('click', () => switchFromArchive('top5'));
    $('btnSwitchBestVideo')?.addEventListener('click', () => switchFromArchive('all'));
    $('btnCloseBackupModal')?.addEventListener('click', () => ($('backupPreviewModal').hidden = true));
    $('backupPreviewFilter')?.addEventListener('input', (e) => renderPreviewBody(e.target.value));
    $('btnBackupModalCsv')?.addEventListener('click', () => {
      if (activePreviewData?.id) exportBackupCsv(activePreviewData.id);
    });
  }

  window.BackupAdmin = { loadBackups };
  bindBackupEvents();
})();
