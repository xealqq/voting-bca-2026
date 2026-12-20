(() => {
  const API_ENDPOINT = '/api/vote';
  const AUDIT_PIN_KEY = 'bca_2026_audit_pin_v1';
  const POSSIBLE_PIN_KEYS = [
    'bca_vote_2026_admin_pin',
    AUDIT_PIN_KEY,
    'bca_2026_admin_pin_v1',
    'admin_pin',
    'adminPin',
    'bca_admin_pin',
    'voting_admin_pin',
  ];

  let lastState = null;
  let lastTotalVotes = 0;
  let currentEntries = [];
  let videoMap = {};
  let modalEl = null;

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function csvCell(val) {
    let text = String(val ?? '');
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }

  function toEpoch(raw) {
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
      const t = Date.parse(trimmed);
      return Number.isFinite(t) ? t : 0;
    }
    return 0;
  }

  function formatTimestamp(raw) {
    const epoch = toEpoch(raw);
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

  function isVipVoter(role, unit) {
    const r = String(role || '').trim().toUpperCase();
    const u = String(unit || '').trim().toLowerCase();
    return r === 'VIP' || r.includes('VIP') || u.includes('vip') || u.includes('atasan') || u.includes('ceo');
  }

  function buildVoterIdKey(name, unit) {
    const n = String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const u = String(unit || '').trim().toLowerCase().replace(/\s+/g, ' ');
    return `${n}|${u}`;
  }

  function isSuspectName(name) {
    const clean = String(name || '').trim();
    if (!clean || clean === '-') return false;
    return clean.length < 3 || !/[aiueoAIUEO]/.test(clean) || /(.)\1{3,}/.test(clean);
  }

  function getSavedPin() {
    for (const key of POSSIBLE_PIN_KEYS) {
      try {
        const val = String(sessionStorage.getItem(key) || '').trim();
        if (val) return val;
      } catch {
        // abaikan
      }
    }
    if (typeof window.sessionAdminPin === 'string' && window.sessionAdminPin.trim()) {
      return window.sessionAdminPin.trim();
    }
    return '';
  }

  function savePin(pin) {
    try {
      const clean = String(pin || '').trim();
      sessionStorage.setItem(AUDIT_PIN_KEY, clean);
      sessionStorage.setItem('bca_vote_2026_admin_pin', clean);
    } catch {
      // abaikan
    }
  }

  function clearSavedAuditPin() {
    try {
      sessionStorage.removeItem(AUDIT_PIN_KEY);
    } catch {
      // abaikan
    }
  }

  function buildVideoMap(state) {
    const map = {};
    const addItems = (list) => {
      if (!Array.isArray(list)) return;
      list.forEach((v, idx) => {
        if (!v || typeof v !== 'object') return;
        const id = String(v.id || `vid-${idx + 1}`);
        const fallbackTitle = String(v.title || v.label || v.team || `Video ${idx + 1}`).trim();
        const num = String(idx + 1).padStart(2, '0');
        if (!map[id]) {
          map[id] = { id, label: `#${num} ${fallbackTitle}`, rawTitle: fallbackTitle };
        }
      });
    };
    addItems(state?.videos);
    addItems(state?.candidates);
    return map;
  }

  function computeTotalVotes(state, apiTotal) {
    const num = Number(apiTotal);
    if (Number.isFinite(num) && num > 0) return num;
    const list = Array.isArray(state?.videos) && state.videos.length > 0
      ? state.videos
      : (Array.isArray(state?.candidates) ? state.candidates : []);
    return list.reduce((sum, v) => sum + Number(v?.votes || 0), 0);
  }

  function extractEntries(state) {
    const vMap = buildVideoMap(state);
    const votersObj =
      state?.voters && typeof state.voters === 'object' && !Array.isArray(state.voters)
        ? state.voters
        : {};
    const resetCounts =
      state?.resetCounts && typeof state.resetCounts === 'object' && !Array.isArray(state.resetCounts)
        ? state.resetCounts
        : {};
    const voterEntries = Object.entries(votersObj).filter(
      ([, v]) => v && typeof v === 'object'
    );
    const auditLog = Array.isArray(state?.auditLog) ? state.auditLog : [];
    const results = [];
    const matchedVoterKeys = new Set();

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
          const vEpoch = toEpoch(info.at ?? info.timestamp ?? info.ts);
          const sameDev = devId && vDev === devId;
          const sameVid = !videoId || !vVid || vVid === videoId;
          const closeTime = !epoch || !vEpoch || Math.abs(epoch - vEpoch) < 15000;
          return sameDev && sameVid && closeTime;
        }) || null
      );
    };

    // 1. Prioritaskan state.auditLog bila terisi
    auditLog.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return;
      const devId = String(entry.devId || entry.deviceId || '').trim();
      const videoId = String(entry.videoId || entry.candidateId || '').trim();
      const epoch = toEpoch(entry.at ?? entry.timestamp ?? entry.time ?? entry.ts);
      const matched = findMatchingVoter(devId, videoId, entry.voterKey, epoch);
      if (matched) matchedVoterKeys.add(matched[0]);
      const fb = matched ? matched[1] : {};

      const finalVideoId = videoId || String(fb.videoId || fb.candidateId || '').trim();
      const finalName = String(entry.name || entry.nama || fb.name || '-').trim();
      const finalUnit = String(entry.unit || entry.divisi || fb.unit || '-').trim();
      const rawRole = String(entry.role || fb.role || '').trim();
      const vip = isVipVoter(rawRole, finalUnit);
      const role = rawRole || (vip ? 'VIP' : 'Peserta');
      const maxReset = vip ? 3 : 1;
      const usedReset = Number(resetCounts[buildVoterIdKey(finalName, finalUnit)] || 0);
      const rawTime = entry.at ?? entry.timestamp ?? entry.time ?? entry.ts ?? fb.at ?? fb.timestamp ?? fb.ts ?? 0;

      results.push({
        source: 'auditLog',
        voteId: String(entry.id || ''),
        voterKey: matched ? matched[0] : '',
        key: String(entry.id || `log-${idx}`),
        timeRaw: rawTime,
        epoch: toEpoch(rawTime),
        name: finalName,
        role,
        isVip: vip,
        maxReset,
        resetLeft: Math.max(0, maxReset - usedReset),
        unit: finalUnit,
        videoId: finalVideoId,
        videoLabel:
          (finalVideoId && vMap[finalVideoId]?.label) ||
          entry.videoTitle ||
          fb.videoTitle ||
          finalVideoId ||
          '-',
        deviceInfo: String(entry.deviceInfo || entry.device || fb.deviceInfo || '-').trim(),
        devId: devId || String(fb.devId || '-').trim(),
        ip: String(entry.ip || fb.ip || '-').trim(),
      });
    });

    // 2. SELALU tambahkan dari state.voters yang belum tercatat di auditLog
    voterEntries.forEach(([key, info]) => {
      if (matchedVoterKeys.has(key)) return;
      const devId = String(info.devId || key.split('#')[0] || key).trim();
      const videoId = String(info.videoId || info.candidateId || '').trim();
      const name = String(info.name || info.nama || '-').trim();
      const unit = String(info.unit || info.divisi || '-').trim();
      const rawRole = String(info.role || '').trim();
      const vip = isVipVoter(rawRole, unit);
      const role = rawRole || (vip ? 'VIP' : 'Peserta');
      const maxReset = vip ? 3 : 1;
      const usedReset = Number(resetCounts[buildVoterIdKey(name, unit)] || 0);
      const rawTime = info.at ?? info.timestamp ?? info.time ?? info.ts ?? 0;

      results.push({
        source: 'voters',
        voteId: '',
        voterKey: key,
        key,
        timeRaw: rawTime,
        epoch: toEpoch(rawTime),
        name,
        role,
        isVip: vip,
        maxReset,
        resetLeft: Math.max(0, maxReset - usedReset),
        unit,
        videoId,
        videoLabel:
          (videoId && vMap[videoId]?.label) ||
          info.videoTitle ||
          videoId ||
          '-',
        deviceInfo: String(info.deviceInfo || info.device || '-').trim(),
        devId: devId || '-',
        ip: String(info.ip || '-').trim(),
      });
    });

    results.sort((a, b) => b.epoch - a.epoch);
    return { entries: results, vMap };
  }

  function ensureModal() {
    if (modalEl) return modalEl;

    modalEl = document.createElement('div');
    modalEl.id = 'audit-log-modal-view';
    modalEl.className = 'audit-panel-overlay';
    modalEl.innerHTML = `
      <div class="audit-panel-container">
        <div class="audit-panel-header">
          <div class="audit-panel-title-group">
            <button type="button" class="audit-btn audit-btn-back" id="audit-btn-back-admin">← Kembali ke Admin</button>
            <h2 class="audit-panel-title">📋 Menu Log Pemilih</h2>
            <span class="audit-panel-count-badge" id="audit-panel-count">0 Suara</span>
          </div>
          <div class="audit-panel-actions">
            <button type="button" class="audit-btn audit-btn-cyan" id="audit-panel-refresh">🔄 Refresh</button>
            <button type="button" class="audit-btn audit-btn-gold" id="audit-panel-export">📥 Export CSV</button>
          </div>
        </div>

        <div class="audit-pin-box" id="audit-panel-pin-box">
          <strong style="color:#fcd34d;font-size:13px;">🔐 Masukkan PIN Admin untuk membuka Log:</strong>
          <input type="password" id="audit-panel-pin-input" placeholder="Ketik PIN Admin..." autocomplete="off" />
          <button type="button" class="audit-btn audit-btn-cyan" id="audit-panel-pin-submit">Buka Log</button>
          <div class="audit-pin-error" id="audit-panel-pin-error"></div>
        </div>

        <div class="audit-panel-banner" id="audit-panel-banner"></div>

        <div class="audit-panel-filters">
          <input type="search" id="audit-panel-search" placeholder="Cari nama, VIP, unit, video, perangkat/OS, ID perangkat, atau IP..." />
          <select id="audit-panel-video-filter">
            <option value="ALL">Semua Video Kandidat</option>
          </select>
        </div>

        <div class="audit-panel-table-wrap">
          <table class="audit-panel-table">
            <thead>
              <tr>
                <th>No</th>
                <th>Waktu / Jam (WIB)</th>
                <th>Nama Lengkap Pemilih</th>
                <th>Role</th>
                <th>Divisi / Unit</th>
                <th>Video yang Dipilih</th>
                <th>Perangkat / OS</th>
                <th>ID Perangkat</th>
                <th>IP Address</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody id="audit-panel-tbody">
              <tr><td colspan="10" class="audit-empty-cell">Tekan Refresh untuk memuat data log...</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.body.appendChild(modalEl);

    modalEl.querySelector('#audit-btn-back-admin').addEventListener('click', closeAuditPanel);
    modalEl.querySelector('#audit-panel-refresh').addEventListener('click', () => loadAuditData(false));
    modalEl.querySelector('#audit-panel-export').addEventListener('click', exportCsv);
    modalEl.querySelector('#audit-panel-search').addEventListener('input', renderTable);
    modalEl.querySelector('#audit-panel-video-filter').addEventListener('change', renderTable);

    modalEl.querySelector('#audit-panel-tbody').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-panel-action]');
      if (!btn) return;
      const pin = getSavedPin();
      if (!pin) {
        alert('PIN Admin belum tersedia. Silakan login ulang.');
        return;
      }

      const act = btn.dataset.panelAction;
      const payload = {
        voteId: btn.dataset.voteId || '',
        voterKey: btn.dataset.voterKey || '',
        videoId: btn.dataset.videoId || '',
        devId: btn.dataset.devId || '',
        name: btn.dataset.name || '',
        unit: btn.dataset.unit || '',
        role: btn.dataset.role || '',
      };
      const label = `${payload.name} (${payload.unit})`;

      if (act === 'void') {
        if (!confirm(`ANULIR suara milik "${label}"?\n\nSkor video terkait berkurang 1 dan entri dihapus.`)) return;
      } else if (act === 'reset') {
        if (!confirm(`RESET 1 suara milik "${label}"?\n\nSkor video terkait berkurang 1, pemilih bisa vote ulang, dan jatah reset terpakai 1.`)) return;
      }

      btn.disabled = true;
      try {
        const res = await fetch(API_ENDPOINT, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-admin-pin': pin,
          },
          body: JSON.stringify({
            action: 'admin_mutate',
            subAction: act === 'void' ? 'void_vote' : 'reset_voter_votes',
            payload,
          }),
          cache: 'no-store',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.ok) {
          throw new Error(data.error || `HTTP ${res.status}`);
        }
        lastState = data.state;
        lastTotalVotes = computeTotalVotes(lastState, data.totalVotes);
        const parsed = extractEntries(lastState);
        currentEntries = parsed.entries;
        videoMap = parsed.vMap;
        renderFilterOptions();
        renderTable();
        window.dispatchEvent(new CustomEvent('bca-audit-updated', { detail: { state: data.state } }));
      } catch (err) {
        alert(`Gagal: ${err.message}`);
        btn.disabled = false;
      }
    });

    const submitPin = () => {
      const val = modalEl.querySelector('#audit-panel-pin-input').value.trim();
      if (!val) {
        modalEl.querySelector('#audit-panel-pin-error').textContent = 'PIN Admin wajib diisi.';
        return;
      }
      savePin(val);
      modalEl.querySelector('#audit-panel-pin-error').textContent = '';
      loadAuditData(false, val);
    };
    modalEl.querySelector('#audit-panel-pin-submit').addEventListener('click', submitPin);
    modalEl.querySelector('#audit-panel-pin-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submitPin();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modalEl.classList.contains('is-open')) closeAuditPanel();
    });

    return modalEl;
  }

  function renderFilterOptions() {
    const select = modalEl.querySelector('#audit-panel-video-filter');
    const prev = select.value || 'ALL';
    const opts = ['<option value="ALL">Semua Video Kandidat</option>'];
    Object.values(videoMap).forEach((v) => {
      opts.push(`<option value="${esc(v.id)}">${esc(v.label)}</option>`);
    });
    select.innerHTML = opts.join('');
    select.value = Object.prototype.hasOwnProperty.call(videoMap, prev) ? prev : 'ALL';
  }

  function renderTable() {
    if (!modalEl) return;
    const tbody = modalEl.querySelector('#audit-panel-tbody');
    const countBadge = modalEl.querySelector('#audit-panel-count');
    const banner = modalEl.querySelector('#audit-panel-banner');
    const query = modalEl.querySelector('#audit-panel-search').value.trim().toLowerCase();
    const filterVideo = modalEl.querySelector('#audit-panel-video-filter').value || 'ALL';

    if (lastTotalVotes > currentEntries.length) {
      const diff = lastTotalVotes - currentEntries.length;
      banner.classList.add('is-visible');
      banner.innerHTML = `ℹ️ Total suara di database saat ini <strong>${lastTotalVotes} suara</strong>, sedangkan detail log yang tersimpan <strong>${currentEntries.length} baris</strong>. Sebanyak <strong>${diff} suara</strong> berasal dari pencatatan lama sebelum detail log/IP aktif.`;
    } else {
      banner.classList.remove('is-visible');
      banner.innerHTML = '';
    }

    const filtered = currentEntries.filter((row) => {
      const okVideo = filterVideo === 'ALL' || row.videoId === filterVideo || row.videoLabel === filterVideo;
      const okQuery =
        !query ||
        row.name.toLowerCase().includes(query) ||
        row.role.toLowerCase().includes(query) ||
        row.unit.toLowerCase().includes(query) ||
        row.videoLabel.toLowerCase().includes(query) ||
        row.deviceInfo.toLowerCase().includes(query) ||
        row.devId.toLowerCase().includes(query) ||
        row.ip.toLowerCase().includes(query);
      return okVideo && okQuery;
    });

    countBadge.textContent = `Menampilkan ${filtered.length} dari ${currentEntries.length} Log (Total: ${lastTotalVotes} Suara)`;

    if (filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="10" class="audit-empty-cell">${currentEntries.length === 0 ? 'Belum ada baris detail log tersimpan di voting_state.' : 'Tidak ada data yang cocok dengan filter / pencarian.'}</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((row, idx) => {
        const suspect = !row.isVip && isSuspectName(row.name);
        const shortDev = row.devId.length > 14 ? `${row.devId.slice(0, 14)}…` : row.devId;
        const roleBadge = row.isVip
          ? '<span class="audit-video-badge" style="background:rgba(245,184,65,0.2);color:#fcd34d;border-color:rgba(245,184,65,0.45);">👑 VIP</span>'
          : esc(row.role || 'Peserta');
        const attrs =
          `data-vote-id="${esc(row.voteId)}" ` +
          `data-voter-key="${esc(row.voterKey)}" ` +
          `data-video-id="${esc(row.videoId)}" ` +
          `data-dev-id="${esc(row.devId)}" ` +
          `data-name="${esc(row.name)}" ` +
          `data-unit="${esc(row.unit)}" ` +
          `data-role="${esc(row.role)}"`;

        return `
          <tr class="${suspect ? 'is-suspect' : ''}">
            <td>${idx + 1}</td>
            <td class="audit-mono">${esc(formatTimestamp(row.timeRaw))}</td>
            <td><strong style="color:#fff;">${esc(row.name)}</strong>${suspect ? '<span class="audit-suspect-pill">Cek</span>' : ''}</td>
            <td>${roleBadge}</td>
            <td>${esc(row.unit)}</td>
            <td><span class="audit-video-badge">${esc(row.videoLabel)}</span></td>
            <td class="audit-mono">${esc(row.deviceInfo)}</td>
            <td class="audit-mono" title="${esc(row.devId)}">${esc(shortDev)}</td>
            <td class="audit-mono">${esc(row.ip)}</td>
            <td>
              <div style="display:flex;flex-direction:column;gap:5px;min-width:105px;">
                <button type="button" class="audit-btn" style="padding:5px 8px;font-size:11px;background:rgba(239,68,68,0.88);border-color:rgba(248,113,113,0.6);color:#fff;" data-panel-action="void" ${attrs}>Anulir</button>
                <button type="button" class="audit-btn audit-btn-gold" style="padding:5px 8px;font-size:11px;" data-panel-action="reset" ${attrs} ${row.resetLeft <= 0 ? 'disabled' : ''}>Reset (${row.resetLeft}/${row.maxReset}x)</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  async function loadAuditData(silentWhenNoPin, explicitPin) {
    ensureModal();
    const pinBox = modalEl.querySelector('#audit-panel-pin-box');
    const pinErr = modalEl.querySelector('#audit-panel-pin-error');
    const tbody = modalEl.querySelector('#audit-panel-tbody');
    const refreshBtn = modalEl.querySelector('#audit-panel-refresh');

    const pin = String(explicitPin || getSavedPin()).trim();
    if (!pin) {
      pinBox.classList.add('is-visible');
      if (!silentWhenNoPin) {
        pinErr.textContent = 'Silakan masukkan PIN Admin dulu untuk memuat data log.';
      }
      tbody.innerHTML = '<tr><td colspan="10" class="audit-empty-cell">Menunggu verifikasi PIN Admin...</td></tr>';
      return;
    }

    refreshBtn.disabled = true;
    refreshBtn.textContent = '⏳ Memuat...';
    tbody.innerHTML = '<tr><td colspan="10" class="audit-empty-cell">Memuat data log dari server...</td></tr>';

    try {
      const res = await fetch(`${API_ENDPOINT}?admin=1&t=${Date.now()}`, {
        method: 'GET',
        headers: { 'x-admin-pin': pin },
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));

      if (res.status === 401) {
        clearSavedAuditPin();
        pinBox.classList.add('is-visible');
        pinErr.textContent = data.error || 'PIN Admin salah. Periksa sesuai ADMIN_PIN di Vercel.';
        tbody.innerHTML = '<tr><td colspan="10" class="audit-empty-cell">Akses ditolak — masukkan PIN Admin yang benar.</td></tr>';
        return;
      }

      if (!res.ok || !data.ok || !data.state) {
        tbody.innerHTML = `<tr><td colspan="10" class="audit-empty-cell">Gagal memuat log: ${esc(data.error || `HTTP ${res.status}`)}</td></tr>`;
        return;
      }

      pinBox.classList.remove('is-visible');
      pinErr.textContent = '';
      lastState = data.state;
      lastTotalVotes = computeTotalVotes(lastState, data.totalVotes);
      const parsed = extractEntries(lastState);
      currentEntries = parsed.entries;
      videoMap = parsed.vMap;
      renderFilterOptions();
      renderTable();
    } catch (err) {
      tbody.innerHTML = `<tr><td colspan="10" class="audit-empty-cell">Koneksi error: ${esc(err.message || err)}</td></tr>`;
    } finally {
      refreshBtn.disabled = false;
      refreshBtn.textContent = '🔄 Refresh';
    }
  }

  function exportCsv() {
    if (!currentEntries.length) {
      alert('Belum ada data log untuk di-export.');
      return;
    }
    const header = [
      'No',
      'Waktu Vote (WIB)',
      'Nama Lengkap Pemilih',
      'Role',
      'Divisi / Unit',
      'Video yang Dipilih',
      'Perangkat / OS',
      'ID Perangkat',
      'IP Address',
      'Sumber Data',
    ];
    const rows = [header.map(csvCell).join(',')];
    currentEntries.forEach((r, idx) => {
      rows.push(
        [idx + 1, formatTimestamp(r.timeRaw), r.name, r.role, r.unit, r.videoLabel, r.deviceInfo, r.devId, r.ip, r.source]
          .map(csvCell)
          .join(',')
      );
    });

    const blob = new Blob([`\uFEFF${rows.join('\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Audit_Log_Pemilih_BCA_2026.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function openAuditPanel() {
    ensureModal();
    modalEl.classList.add('is-open');
    document.body.style.overflow = 'hidden';
    loadAuditData(true);
  }

  function closeAuditPanel() {
    if (!modalEl) return;
    modalEl.classList.remove('is-open');
    document.body.style.overflow = '';
  }

  function injectLogButton() {
    if (document.getElementById('btn-open-audit-menu')) return;
    const buttons = Array.from(document.querySelectorAll('button'));
    const logoutBtn = buttons.find((b) => /keluar\s*admin/i.test(b.textContent || ''));
    if (!logoutBtn) return;

    const logBtn = document.createElement('button');
    logBtn.type = 'button';
    logBtn.id = 'btn-open-audit-menu';
    logBtn.className = 'btn-open-audit-log';
    logBtn.textContent = '📋 Log';
    logBtn.addEventListener('click', openAuditPanel);

    logoutBtn.insertAdjacentElement('afterend', logBtn);

    if (!logoutBtn.dataset.auditBound) {
      logoutBtn.dataset.auditBound = '1';
      logoutBtn.addEventListener('click', () => {
        clearSavedAuditPin();
        closeAuditPanel();
      });
    }
  }

  function startObserver() {
    injectLogButton();
    const obs = new MutationObserver(() => injectLogButton());
    obs.observe(document.body, { childList: true, subtree: true });
  }

  window.openAuditLogMenu = openAuditPanel;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startObserver);
  } else {
    startObserver();
  }
})();
