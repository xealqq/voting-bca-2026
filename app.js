/* ==========================================================================
   LIVE VOTING 2026 — BCA KCU SERANG | Retro Vibes, Future Strides
   Frontend Controller (Public Voting, Quick Count, Tie-Aware Podium, Admin)
   ========================================================================== */

(() => {
  'use strict';

  const API_URL = '/api/vote';
  const DEVICE_ID_KEY = 'bca_vote_2026_device_id';
  const ADMIN_TOKEN_KEY = 'bca_vote_2026_admin_token';
  const ADMIN_PIN_KEY = 'bca_vote_2026_admin_pin';
  const LEGACY_ADMIN_PIN_KEY = 'bca_admin_pin';
  const THEME_KEY = 'bca_vote_2026_theme_v2';
  const VOTER_PROFILE_KEY = 'bca_vote_2026_voter_profile';

  // State Runtime
  let publicState = null;
  let adminState = null;
  let serverOffsetMs = 0;
  let activeTab = 'vote';
  let selectedVideoId = '';
  let searchKeyword = '';
  let drivePlayMode = 'poster'; // 'poster' (layar hitam aman) | 'embed' (khusus Admin)
  const activatedVideoIds = new Set();
  let lastVideoGridSignature = '';

  let currentTheme = localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light';
  let pollTimer = null;
  let isPolling = false;
  let lastKnownTotalVotes = null;

  // Global Synchronized Countdown & Reveal State
  let lastCountdownToken = null;
  let countdownTimer = null;
  let lastCloseCountdownToken = null;
  let closeCountdownTimer = null;
  let lastRevealToken = null;
  let revealCountdownTimer = null;

  let lastSessionForReveal = '';
  let lastRenderedRevealStep = 0;

  // Secret Admin Trigger
  let secretClickCount = 0;
  let secretClickTimer = null;

  // Drag & Drop Reorder State
  let draggedVideoId = '';

  // ==========================================================================
  // UTILITIES & AUTH HELPERS
  // ==========================================================================
  function getOrCreateDeviceId() {
    try {
      let id = localStorage.getItem(DEVICE_ID_KEY);
      if (!id || id.length < 8) {
        id =
          typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
        localStorage.setItem(DEVICE_ID_KEY, id);
      }
      return id;
    } catch {
      return `dev_mem_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
    }
  }

  const DEVICE_ID = getOrCreateDeviceId();

  function getAdminToken() {
    try {
      return sessionStorage.getItem(ADMIN_TOKEN_KEY) || '';
    } catch {
      return '';
    }
  }

  function getAdminPin() {
    try {
      return (
        sessionStorage.getItem(ADMIN_PIN_KEY) ||
        sessionStorage.getItem(LEGACY_ADMIN_PIN_KEY) ||
        window.adminPin ||
        ''
      );
    } catch {
      return window.adminPin || '';
    }
  }

  function syncAdminPinStorage(pin) {
    const cleanPin = String(pin || '').trim();
    const pinInp = document.getElementById('adminPinInput');
    try {
      if (cleanPin) {
        sessionStorage.setItem(ADMIN_PIN_KEY, cleanPin);
        sessionStorage.setItem(LEGACY_ADMIN_PIN_KEY, cleanPin);
        window.adminPin = cleanPin;
        // Biarkan nilai PIN tetap berada di input tersembunyi agar backups-admin.js dapat membacanya
        if (pinInp) pinInp.value = cleanPin;
      } else {
        sessionStorage.removeItem(ADMIN_PIN_KEY);
        sessionStorage.removeItem(LEGACY_ADMIN_PIN_KEY);
        window.adminPin = '';
        if (pinInp) pinInp.value = '';
      }
    } catch {
      window.adminPin = cleanPin;
      if (pinInp) pinInp.value = cleanPin;
    }
  }

  function setAdminSession(token, pin) {
    try {
      if (token) sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
    } catch {
      // Abaikan jika storage diblokir
    }
    if (pin !== undefined) {
      syncAdminPinStorage(pin);
    }
  }

  function clearAdminSession() {
    try {
      sessionStorage.removeItem(ADMIN_TOKEN_KEY);
    } catch {
      // Abaikan
    }
    syncAdminPinStorage('');
    adminState = null;
  }

  function isAdminLoggedIn() {
    return Boolean((getAdminToken() || getAdminPin()) && adminState);
  }

  function getAdminAuthHeaders(extra = {}) {
    const headers = { ...extra };
    const token = getAdminToken();
    const pin = getAdminPin();
    if (token) headers['Authorization'] = `Bearer ${token}`;
    if (pin) headers['x-admin-pin'] = pin;
    return headers;
  }

  function estimatedServerNowMs() {
    return Date.now() + serverOffsetMs;
  }

  function syncServerClock(serverTimeIso) {
    if (!serverTimeIso) return;
    const srv = Date.parse(serverTimeIso);
    if (Number.isFinite(srv)) {
      serverOffsetMs = srv - Date.now();
    }
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function sanitizeHttpUrl(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    try {
      const parsed = new URL(s, window.location.origin);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.href;
      }
      return '';
    } catch {
      return '';
    }
  }

  function formatWib(isoStr) {
    if (!isoStr) return '-';
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return String(isoStr);
    try {
      return (
        new Intl.DateTimeFormat('id-ID', {
          timeZone: 'Asia/Jakarta',
          day: '2-digit',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
          hour12: false,
        }).format(d) + ' WIB'
      );
    } catch {
      return d.toLocaleString('id-ID');
    }
  }

  function showToast(message, durationMs = 3600) {
    const container = document.getElementById('toastContainer');
    if (!container || !message) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = String(message);
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.25s ease';
      setTimeout(() => el.remove(), 260);
    }, durationMs);
  }

  async function fetchJson(url, options = {}) {
    const res = await fetch(url, {
      cache: 'no-store',
      ...options,
    });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      throw new Error(`Respons server tidak valid (HTTP ${res.status}).`);
    }
    if (!res.ok || data?.ok === false) {
      const err = new Error(data?.error || `Permintaan gagal (HTTP ${res.status}).`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function isCloseExpired(state) {
    if (!state?.closeAt) return false;
    const closeMs = Date.parse(state.closeAt);
    return Number.isFinite(closeMs) && estimatedServerNowMs() >= closeMs;
  }

  function isEffectivelyOpen(state) {
    if (!state?.isOpen) return false;
    if (isCloseExpired(state)) return false;
    return true;
  }

  function getVideosList(state) {
    if (Array.isArray(state?.videos)) return state.videos;
    if (Array.isArray(state?.candidates)) return state.candidates;
    return [];
  }

  function getTotalVotes(state) {
    return getVideosList(state).reduce(
      (acc, v) => acc + Math.max(0, Number(v?.votes || 0) || 0),
      0
    );
  }

  function getVideoPk(v, fallbackIdx = 0) {
    const pk = String(v?.video_id || v?.id || '').trim();
    return pk || `V${String(fallbackIdx + 1).padStart(2, '0')}`;
  }

  function getVideoDisplayName(v, idx = 0) {
    const title = String(v?.title || '').trim();
    const label = String(v?.label || '').trim();
    if (title) return title;
    if (label) return label;
    return `VIDEO #${idx + 1}`;
  }

  function isBestVideoSession(state) {
    return (
      /best[_\s-]*video/i.test(String(state?.activeSession || '')) ||
      /best[_\s-]*video/i.test(String(state?.activeSessionLabel || ''))
    );
  }

  function getViewState() {
    const isAdmin = isAdminLoggedIn();
    if (isAdmin && adminState) {
      const effOpen = isEffectivelyOpen(adminState);
      return {
        ...adminState,
        isOpen: effOpen,
        status: effOpen ? 'open' : 'closed',
        hasVoted: Boolean(publicState?.hasVoted),
        myVote: publicState?.myVote || null,
        closeCountdownStartedAt: adminState.closeCountdownStartedAt || null,
        closeAt: adminState.closeAt || null,
        revealCountdownStartedAt: adminState.revealCountdownStartedAt || null,
        revealAt: adminState.revealAt || null,
        revealTargetStep: Number(adminState.revealTargetStep || 0),
        revealLabel: adminState.revealLabel || '',
        revealStep: Number(adminState.revealStep || 0),
      };
    }
    const base = publicState || {
      activeSession: 'main_2026',
      activeSessionLabel: 'Memuat sesi voting...',
      isOpen: false,
      status: 'closed',
      videosHidden: false,
      showQuickCount: false,
      showWinnerReveal: false,
      revealStep: 0,
      revealTargetStep: 0,
      revealAt: null,
      revealCountdownStartedAt: null,
      revealLabel: '',
      videos: Array.isArray(window.DEFAULT_VIDEOS_2026) ? window.DEFAULT_VIDEOS_2026 : [],
      hasVoted: false,
      myVote: null,
    };
    const effOpen = isEffectivelyOpen(base);
    return {
      ...base,
      isOpen: effOpen,
      status: effOpen ? 'open' : 'closed',
    };
  }

  // ==========================================================================
  // MEDIA & GOOGLE DRIVE / YOUTUBE / MP4 PARSER
  // ==========================================================================
  function parseVideoEmbed(rawUrl) {
    const url = sanitizeHttpUrl(rawUrl);
    if (!url) {
      return { type: 'empty', src: '', openUrl: '' };
    }

    if (/\.(mp4|webm|ogg|mov)(\?.*)?$/i.test(url)) {
      return { type: 'mp4', src: url, openUrl: url };
    }

    const driveMatch =
      url.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i) ||
      url.match(/drive\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/i) ||
      url.match(/drive\.google\.com\/uc\?(?:export=\w+&)?id=([a-zA-Z0-9_-]+)/i) ||
      url.match(/docs\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i);

    if (driveMatch && driveMatch[1]) {
      const fileId = driveMatch[1];
      return {
        type: 'drive',
        fileId,
        src: `https://drive.google.com/file/d/${fileId}/preview`,
        openUrl: `https://drive.google.com/file/d/${fileId}/view`,
      };
    }

    const ytMatch = url.match(
      /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{6,})/i
    );
    if (ytMatch && ytMatch[1]) {
      const ytId = ytMatch[1];
      return {
        type: 'youtube',
        src: `https://www.youtube-nocookie.com/embed/${ytId}?rel=0&modestbranding=1&autoplay=1`,
        openUrl: url,
      };
    }

    return { type: 'iframe', src: url, openUrl: url };
  }

  function updateAdminDriveModeControls() {
    // Tombol toolbar publik selalu disembunyikan untuk peserta umum
    const publicBtn = document.getElementById('btnDriveModeToggle');
    if (publicBtn) publicBtn.hidden = true;

    const adminBtn = document.getElementById('adminDriveModeToggle');
    if (adminBtn) {
      adminBtn.textContent =
        drivePlayMode === 'embed'
          ? 'Mode Drive: Embed (Admin)'
          : 'Mode Drive: Hitam Aman';
      adminBtn.classList.toggle('btn-gold', drivePlayMode === 'embed');
      adminBtn.classList.toggle('btn-ghost', drivePlayMode !== 'embed');
    }
  }

  function ensureAdminDriveModeControl() {
    const dashboard = document.getElementById('adminDashboard');
    if (!dashboard || document.getElementById('adminDriveModeToggle')) return;

    const anchor =
      document.getElementById('btnToggleVideosHidden')?.parentElement ||
      dashboard.querySelector('.btn-group') ||
      dashboard;

    const wrap = document.createElement('span');
    wrap.className = 'admin-drive-mode-box';
    wrap.id = 'adminDriveModeBox';
    wrap.innerHTML = `<button type="button" class="btn btn-ghost btn-sm" id="adminDriveModeToggle" title="Hanya tampil untuk Admin Panitia">Mode Drive: Hitam Aman</button>`;
    anchor.appendChild(wrap);

    document.getElementById('adminDriveModeToggle')?.addEventListener('click', () => {
      if (!isAdminLoggedIn()) return;
      drivePlayMode = drivePlayMode === 'poster' ? 'embed' : 'poster';
      lastVideoGridSignature = '';
      updateAdminDriveModeControls();
      showToast(
        drivePlayMode === 'embed'
          ? 'Mode Drive: Embed aktif (khusus tampilan Admin).'
          : 'Mode Drive: Hitam Aman aktif.'
      );
      if (activeTab === 'vote') renderVoteTab(getViewState(), true);
    });
  }

  function ensureEditModalMetaFields() {
    const modal = document.getElementById('videoEditModal');
    const urlInput = document.getElementById('editVideoUrl');
    if (!modal || !urlInput || document.getElementById('editVideoMetaRow')) return;

    const host = urlInput.closest('.field')?.parentElement || modal.querySelector('.modal-card');
    if (!host) return;

    const metaRow = document.createElement('div');
    metaRow.id = 'editVideoMetaRow';
    metaRow.className = 'form-grid';
    metaRow.style.marginBottom = '10px';
    metaRow.innerHTML = `
      <div class="field">
        <label>ID Permanen (Primary Key — Terkunci)</label>
        <div class="admin-pk-badge" id="editVideoPkBadge" style="padding:10px 12px;font-size:0.9rem;">ID: -</div>
      </div>
      <div class="field">
        <label for="editVideoOrder">Urutan Tampil (order)</label>
        <input type="number" id="editVideoOrder" min="1" step="1" placeholder="mis. 1" />
      </div>
    `;
    host.insertBefore(metaRow, host.firstChild);
  }

  // ==========================================================================
  // THEME & HALFTONE CANVAS (LIGHT DEFAULT)
  // ==========================================================================
  let halftoneAnimId = null;

  function applyTheme(theme) {
    currentTheme = theme === 'dark' ? 'dark' : 'light';
    document.body.setAttribute('data-theme', currentTheme);
    try {
      localStorage.setItem(THEME_KEY, currentTheme);
    } catch {
      // Abaikan
    }

    const btn = document.getElementById('btnThemeToggle');
    if (btn) {
      if (currentTheme === 'light') {
        btn.textContent = '🌙 Gelap';
        btn.title = 'Ubah ke tema gelap';
      } else {
        btn.textContent = '☀️ Terang';
        btn.title = 'Ubah ke tema terang';
      }
    }

    if (currentTheme === 'light') {
      startHalftoneCanvas();
    } else {
      stopHalftoneCanvas();
    }
  }

  function stopHalftoneCanvas() {
    if (halftoneAnimId) {
      cancelAnimationFrame(halftoneAnimId);
      halftoneAnimId = null;
    }
  }

  function startHalftoneCanvas() {
    const canvas = document.getElementById('halftoneCanvas');
    if (!canvas || currentTheme !== 'light') return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    stopHalftoneCanvas();

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(window.innerWidth * dpr);
      canvas.height = Math.floor(window.innerHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    let t = 0;
    const draw = () => {
      if (currentTheme !== 'light') return;
      const w = window.innerWidth;
      const h = window.innerHeight;
      ctx.clearRect(0, 0, w, h);

      const spacing = 16;
      t += 0.025;

      for (let y = 80; y < h; y += spacing) {
        for (let x = 0; x < w; x += spacing) {
          const distLeft = Math.hypot(x - 0, y - h * 0.48);
          const distRight = Math.hypot(x - w, y - h * 0.78);
          const influenceLeft = Math.max(0, 1 - distLeft / 240);
          const influenceRight = Math.max(0, 1 - distRight / 230);
          const inf = Math.max(influenceLeft, influenceRight);
          if (inf <= 0.05) continue;

          const wave = 0.82 + 0.18 * Math.sin(t + x * 0.03 + y * 0.03);
          const radius = inf * 4.4 * wave;
          ctx.fillStyle = `rgba(0, 200, 240, ${(inf * 0.55).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(x, y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      halftoneAnimId = requestAnimationFrame(draw);
    };

    draw();
  }

  // ==========================================================================
  // API CALLS (PUBLIC & ADMIN)
  // ==========================================================================
  async function fetchPublicState(silent = false) {
    const url = `${API_URL}?deviceId=${encodeURIComponent(DEVICE_ID)}&_t=${Date.now()}`;
    const data = await fetchJson(url, {
      headers: { 'x-device-id': DEVICE_ID },
    });
    syncServerClock(data.serverTime);
    publicState = data.state;

    const total = Number(data.totalVotes ?? 0);
    if (lastKnownTotalVotes !== null && total > lastKnownTotalVotes && !silent) {
      const diff = total - lastKnownTotalVotes;
      showToast(`+${diff} suara baru masuk! Total sekarang: ${total} suara.`);
    }
    lastKnownTotalVotes = total;

    renderAll();
    return data;
  }

  async function fetchAdminState() {
    const token = getAdminToken();
    const pin = getAdminPin();
    if (!token && !pin) return null;

    const data = await fetchJson(API_URL, {
      method: 'POST',
      headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ action: 'admin_state', token, pin }),
    });
    syncServerClock(data.serverTime);
    adminState = data.state;
    if (pin) syncAdminPinStorage(pin);
    renderAll();
    return data;
  }

  function syncPublicMirrorFromAdmin(nextAdmin) {
    if (!nextAdmin || typeof nextAdmin !== 'object') return;
    const vids = getVideosList(nextAdmin);
    publicState = {
      ...(publicState || {}),
      activeSession: nextAdmin.activeSession,
      activeSessionLabel: nextAdmin.activeSessionLabel,
      isOpen: nextAdmin.isOpen,
      status: nextAdmin.status,
      videosHidden: nextAdmin.videosHidden,
      showQuickCount: nextAdmin.showQuickCount,
      showWinnerReveal: nextAdmin.showWinnerReveal,
      countdownStartedAt: nextAdmin.countdownStartedAt || null,
      openAt: nextAdmin.openAt || null,
      closeCountdownStartedAt: nextAdmin.closeCountdownStartedAt || null,
      closeAt: nextAdmin.closeAt || null,
      revealCountdownStartedAt: nextAdmin.revealCountdownStartedAt || null,
      revealAt: nextAdmin.revealAt || null,
      revealTargetStep: Number(nextAdmin.revealTargetStep || 0),
      revealLabel: nextAdmin.revealLabel || '',
      revealStep: Number(nextAdmin.revealStep || 0),
      videos: vids,
      candidates: vids,
      hasVoted: Boolean(nextAdmin.voters?.[DEVICE_ID]),
      myVote: nextAdmin.voters?.[DEVICE_ID] || null,
    };
  }

  async function adminMutate(subAction, payload = {}) {
    const token = getAdminToken();
    const pin = getAdminPin();
    if (!token && !pin) {
      throw new Error('Sesi Admin berakhir. Silakan login kembali.');
    }
    const data = await fetchJson(API_URL, {
      method: 'POST',
      headers: getAdminAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        action: 'admin_mutate',
        subAction,
        payload,
        token,
        pin,
      }),
    });
    syncServerClock(data.serverTime);
    if (data.state) {
      adminState = data.state;
      syncPublicMirrorFromAdmin(adminState);
      lastKnownTotalVotes = Number(data.totalVotes ?? getTotalVotes(adminState));
    }
    renderAll();
    return data;
  }

  function applyAdminStateFromExternal(nextAdminState) {
    if (!nextAdminState || typeof nextAdminState !== 'object') return;
    adminState = nextAdminState;
    syncPublicMirrorFromAdmin(adminState);
    lastVideoGridSignature = '';
    renderAll();
  }

  function refreshBackupListSafely() {
    try {
      const pin = getAdminPin();
      if (pin) syncAdminPinStorage(pin);
      if (typeof window.BackupAdmin?.loadList === 'function') {
        window.BackupAdmin.loadList().catch(() => {});
      }
    } catch {
      // Abaikan jika backups-admin.js belum selesai dimuat
    }
  }

  // Expose helper global untuk backups-admin.js dan audit-panel.js
  window.adminMutate = adminMutate;
  window.getAdminToken = getAdminToken;
  window.getAdminPin = getAdminPin;
  window.getAdminAuthHeaders = getAdminAuthHeaders;
  window.showToast = showToast;
  window.fetchAdminState = fetchAdminState;
  window.applyAdminStateFromExternal = applyAdminStateFromExternal;

  // ==========================================================================
  // NAVIGATION & TABS
  // ==========================================================================
  function switchTab(tabName) {
    activeTab = tabName;
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${tabName}`);
    });
    if (tabName === 'admin') {
      if (!isAdminLoggedIn()) {
        setTimeout(() => document.getElementById('adminPinInput')?.focus(), 60);
      } else {
        refreshBackupListSafely();
      }
    }
    renderAll();
  }

  // ==========================================================================
  // RENDERING: HEADER, VOTE TAB, QUICK COUNT, WINNERS (GLOBAL SYNC), ADMIN
  // ==========================================================================
  function renderHeader(state) {
    const isAdmin = isAdminLoggedIn();
    const navAdminBtn = document.getElementById('navAdminTabBtn');
    if (navAdminBtn) navAdminBtn.hidden = !isAdmin;

    const sessionBadge = document.getElementById('sessionBadge');
    if (sessionBadge) {
      sessionBadge.textContent =
        state.activeSessionLabel || state.activeSession || 'Voting Video 2026';
    }

    const statusBadge = document.getElementById('statusBadge');
    if (statusBadge) {
      if (state.videosHidden) {
        statusBadge.textContent = 'AKSES DITUTUP';
        statusBadge.className = 'status-pill status-closed';
      } else if (state.isOpen) {
        statusBadge.textContent = 'DIBUKA';
        statusBadge.className = 'status-pill status-open';
      } else {
        statusBadge.textContent = 'DITUTUP';
        statusBadge.className = 'status-pill status-closed';
      }
    }

    const total = getTotalVotes(state);
    const totalBadge = document.getElementById('totalVotesBadge');
    if (totalBadge) totalBadge.textContent = `${total} Suara`;

    updateAdminDriveModeControls();
  }

  function syncSelectionUiOnly(state) {
    const isAdmin = isAdminLoggedIn();
    const videos = getVideosList(state);
    const canPick = Boolean(state?.isOpen && !state?.videosHidden && !state?.hasVoted);

    document.querySelectorAll('.video-card').forEach((card) => {
      const vidId = card.dataset.videoId || '';
      const isSel = Boolean(selectedVideoId && vidId === selectedVideoId);
      card.classList.toggle('is-selected', isSel);

      const btn = card.querySelector('.btn-pick');
      if (btn) {
        btn.classList.toggle('is-selected', isSel);
        if (!state?.isOpen && !isAdmin) {
          btn.textContent = 'Voting Masih Ditutup Panitia';
        } else {
          btn.textContent = isSel ? 'Dipilih ✓' : 'Pilih Video Ini';
        }
        btn.disabled = !canPick;
      }
    });

    const pickedIdx = videos.findIndex((v) => String(v.id) === selectedVideoId);
    const picked = pickedIdx >= 0 ? videos[pickedIdx] : null;
    const banner = document.getElementById('selectedVideoBanner');
    if (banner) {
      if (state?.hasVoted && state?.myVote) {
        banner.innerHTML = `Kamu sudah memilih: <strong>${escapeHtml(
          state.myVote.videoTitle || state.myVote.videoLabel || 'Video Pilihan'
        )}</strong>`;
      } else if (picked) {
        banner.innerHTML = `Pilihanmu: <strong>${escapeHtml(
          getVideoDisplayName(picked, pickedIdx)
        )}</strong>`;
      } else {
        banner.textContent = 'Belum ada video dipilih';
      }
    }

    const submitBtn = document.getElementById('btnSubmitVote');
    if (submitBtn) {
      if (!state?.isOpen && !isAdmin) {
        submitBtn.textContent = 'Voting Masih Ditutup Panitia';
      } else {
        submitBtn.textContent = 'Kirim Suara';
      }
      submitBtn.disabled = !picked || !canPick;
    }
  }

  function renderVoteTab(state, forceRebuild = false) {
    const isAdmin = isAdminLoggedIn();
    const videos = getVideosList(state);

    // Pastikan tombol Mode Drive publik selalu tersembunyi
    updateAdminDriveModeControls();

    const previewNotice = document.getElementById('adminVotePreviewNotice');
    if (previewNotice) {
      if (isAdmin && (state.videosHidden || !state.isOpen)) {
        previewNotice.textContent = state.videosHidden
          ? 'Mode Pratinjau Admin — Akses video sedang DITUTUP untuk pengunjung reguler.'
          : 'Mode Pratinjau Admin — Voting sedang DITUTUP untuk pengunjung reguler.';
        previewNotice.hidden = false;
      } else {
        previewNotice.hidden = true;
      }
    }

    const hiddenNotice = document.getElementById('voterVideosHiddenNotice');
    const closedNotice = document.getElementById('voterClosedNotice');
    const countdownNotice = document.getElementById('voterCountdownNotice');
    const alreadyCard = document.getElementById('alreadyVotedCard');
    const alreadyInfo = document.getElementById('alreadyVotedInfo');
    const voterForm = document.getElementById('voterForm');
    const voteToolbar = document.getElementById('voteToolbar');
    const videoGrid = document.getElementById('videoGrid');
    const submitDock = document.getElementById('submitDock');

    if (state.videosHidden && !isAdmin) {
      if (hiddenNotice) hiddenNotice.hidden = false;
      if (closedNotice) closedNotice.hidden = true;
      if (countdownNotice) countdownNotice.hidden = true;
      if (alreadyCard) alreadyCard.hidden = true;
      if (voterForm) voterForm.hidden = true;
      if (voteToolbar) voteToolbar.hidden = true;
      if (videoGrid) videoGrid.hidden = true;
      if (submitDock) submitDock.hidden = true;
      return;
    }

    if (hiddenNotice) hiddenNotice.hidden = true;
    if (voteToolbar) voteToolbar.hidden = false;
    if (videoGrid) videoGrid.hidden = false;

    const openAtMs = state.openAt ? Date.parse(state.openAt) : NaN;
    const isWaitingOpenCountdown = Boolean(
      state.isOpen && Number.isFinite(openAtMs) && estimatedServerNowMs() < openAtMs
    );

    if (closedNotice) closedNotice.hidden = state.isOpen || isAdmin;
    if (countdownNotice) countdownNotice.hidden = !isWaitingOpenCountdown;

    if (state.hasVoted && state.myVote) {
      if (alreadyCard) alreadyCard.hidden = false;
      if (alreadyInfo) {
        alreadyInfo.innerHTML = `Atas nama <strong>${escapeHtml(
          state.myVote.name || '-'
        )}</strong> (${escapeHtml(state.myVote.unit || '-')}) memilih <strong>${escapeHtml(
          state.myVote.videoTitle || state.myVote.videoLabel || '-'
        )}</strong>.`;
      }
      if (voterForm) voterForm.hidden = true;
      if (submitDock) submitDock.hidden = true;
    } else {
      if (alreadyCard) alreadyCard.hidden = true;
      if (voterForm) voterForm.hidden = !state.isOpen && !isAdmin;
      if (submitDock) submitDock.hidden = false;
    }

    if (selectedVideoId && !videos.some((v) => String(v.id) === selectedVideoId)) {
      selectedVideoId = '';
    }

    const kw = searchKeyword.trim().toLowerCase();
    const indexed = videos.map((v, idx) => ({ v, idx }));
    const filtered = kw
      ? indexed.filter(({ v, idx }) => {
          const hay = `${getVideoPk(v, idx)} ${v.label || ''} ${v.title || ''} ${
            v.team || ''
          } ${v.desc || ''} video #${idx + 1}`.toLowerCase();
          return hay.includes(kw);
        })
      : indexed;

    if (!videoGrid) return;

    const effectiveDriveMode = isAdmin ? drivePlayMode : 'poster';
    const signature = JSON.stringify({
      sess: state.activeSession,
      open: Boolean(state.isOpen),
      hid: Boolean(state.videosHidden),
      voted: Boolean(state.hasVoted),
      adm: isAdmin,
      dm: effectiveDriveMode,
      kw,
      act: Array.from(activatedVideoIds).sort(),
      vids: filtered.map(({ v, idx }) => [
        getVideoPk(v, idx),
        v.order,
        v.label,
        v.title,
        v.team,
        v.desc,
        v.url,
      ]),
    });

    if (!forceRebuild && signature === lastVideoGridSignature) {
      syncSelectionUiOnly(state);
      return;
    }
    lastVideoGridSignature = signature;

    if (filtered.length === 0) {
      videoGrid.innerHTML = `<div class="card empty-state">Tidak ada video yang cocok dengan pencarian "<strong>${escapeHtml(
        searchKeyword
      )}</strong>".</div>`;
      syncSelectionUiOnly(state);
      return;
    }

    const canPick = Boolean(state.isOpen && !state.videosHidden && !state.hasVoted);

    videoGrid.innerHTML = filtered
      .map(({ v, idx }) => {
        const pk = getVideoPk(v, idx);
        const embed = parseVideoEmbed(v.url);
        const isSel = selectedVideoId === String(v.id);
        const isActivated = activatedVideoIds.has(String(v.id));
        const topLabel = String(v.label || '').trim() || `VIDEO #${idx + 1}`;
        const titleHtml = String(v.title || '').trim()
          ? `<h3 class="video-title">${escapeHtml(v.title)}</h3>`
          : '';
        const teamHtml = String(v.team || '').trim()
          ? `<div class="video-team">${escapeHtml(v.team)}</div>`
          : '';
        const descHtml = String(v.desc || '').trim()
          ? `<p class="video-desc">${escapeHtml(v.desc)}</p>`
          : '';

        let mediaHtml = '';
        if (embed.type === 'empty') {
          mediaHtml = `<div class="video-black-screen"><span class="video-black-note">Link video belum diatur</span></div>`;
        } else if (embed.type === 'drive') {
          if (isAdmin && effectiveDriveMode === 'embed') {
            // Mode Drive: Embed khusus Admin Panitia
            mediaHtml = `
              <button type="button" class="video-cover-close" data-close-video="${escapeHtml(
                v.id
              )}" title="Kembali ke layar hitam">■ Tutup</button>
              <iframe class="video-frame" src="${escapeHtml(
                embed.src
              )}" allow="autoplay; fullscreen" allowfullscreen loading="lazy" title="${escapeHtml(
              topLabel
            )}"></iframe>
            `;
          } else if (isActivated) {
            // Layar hitam rapi pengganti pesan error login Google Drive
            mediaHtml = `
              <div class="video-black-screen">
                <button type="button" class="video-cover-close" data-close-video="${escapeHtml(
                  v.id
                )}" title="Tutup kembali ke layar hitam">■ Tutup</button>
                <a class="video-black-btn" href="${escapeHtml(
                  embed.openUrl
                )}" target="_blank" rel="noopener noreferrer">▶ Putar Video Langsung ↗</a>
                <span class="video-black-note">Diputar langsung di Google Drive agar bebas batas login browser.</span>
              </div>
            `;
          } else {
            // Layar hitam pekat anti-spoiler (tanpa thumbnail!)
            mediaHtml = `
              <button type="button" class="video-poster" data-activate-video="${escapeHtml(
                v.id
              )}" title="Klik untuk membuka video">
                <span class="video-poster-play" aria-hidden="true">▶</span>
              </button>
            `;
          }
        } else if (!isActivated) {
          // Layar hitam pekat anti-spoiler untuk semua jenis video sebelum diklik
          mediaHtml = `
            <button type="button" class="video-poster" data-activate-video="${escapeHtml(
              v.id
            )}" title="Klik untuk memutar video">
              <span class="video-poster-play" aria-hidden="true">▶</span>
            </button>
          `;
        } else if (embed.type === 'mp4') {
          mediaHtml = `
            <button type="button" class="video-cover-close" data-close-video="${escapeHtml(
              v.id
            )}" title="Kembali ke layar hitam">■ Tutup</button>
            <video class="video-frame" src="${escapeHtml(
              embed.src
            )}" controls autoplay playsinline preload="metadata"></video>
          `;
        } else {
          mediaHtml = `
            <button type="button" class="video-cover-close" data-close-video="${escapeHtml(
              v.id
            )}" title="Kembali ke layar hitam">■ Tutup</button>
            <iframe class="video-frame" src="${escapeHtml(
              embed.src
            )}" allow="autoplay; encrypted-media; fullscreen" allowfullscreen loading="lazy" title="${escapeHtml(
            topLabel
          )}"></iframe>
          `;
        }

        // Pertahankan bar bantuan Google Drive di bawah kotak video
        const driveHelpHtml =
          embed.type === 'drive' && embed.openUrl
            ? `<div class="drive-help-bar">
                <span>Minta login Google?</span>
                <a href="${escapeHtml(
                  embed.openUrl
                )}" target="_blank" rel="noopener noreferrer">Buka di Tab / App Drive ↗</a>
              </div>`
            : '';

        const btnLabel =
          !state.isOpen && !isAdmin
            ? 'Voting Masih Ditutup Panitia'
            : isSel
            ? 'Dipilih ✓'
            : 'Pilih Video Ini';

        return `
          <article class="video-card ${isSel ? 'is-selected' : ''}" data-video-id="${escapeHtml(
          v.id
        )}" data-pk="${escapeHtml(pk)}">
            <div class="video-card-head">
              <span class="video-label">${escapeHtml(topLabel)}</span>
              ${
                embed.openUrl
                  ? `<a class="video-drive-link" href="${escapeHtml(
                      embed.openUrl
                    )}" target="_blank" rel="noopener noreferrer">${
                      embed.type === 'drive' ? 'Drive ↗' : 'Buka ↗'
                    }</a>`
                  : ''
              }
            </div>
            ${titleHtml}
            ${teamHtml}
            <div class="video-media">${mediaHtml}</div>
            ${driveHelpHtml}
            ${descHtml}
            <button type="button" class="btn-pick ${
              isSel ? 'is-selected' : ''
            }" data-pick-video="${escapeHtml(v.id)}" ${canPick ? '' : 'disabled'}>
              ${escapeHtml(btnLabel)}
            </button>
          </article>
        `;
      })
      .join('');

    syncSelectionUiOnly(state);
  }

  function renderQuickCountTab(state) {
    const isAdmin = isAdminLoggedIn();
    const hiddenNotice = document.getElementById('qcHiddenNotice');
    const content = document.getElementById('qcContent');
    const adminNotice = document.getElementById('qcAdminPreviewNotice');

    if (!state.showQuickCount && !isAdmin) {
      if (hiddenNotice) hiddenNotice.hidden = false;
      if (content) content.hidden = true;
      return;
    }

    if (hiddenNotice) hiddenNotice.hidden = true;
    if (content) content.hidden = false;
    if (adminNotice) adminNotice.hidden = Boolean(state.showQuickCount || !isAdmin);

    const sessionLabel = document.getElementById('qcSessionLabel');
    if (sessionLabel) {
      sessionLabel.textContent = `Live Quick Count — ${
        state.activeSessionLabel || state.activeSession || ''
      }`;
    }

    const videos = getVideosList(state);
    const total = getTotalVotes(state);
    const totalEl = document.getElementById('qcTotalVotes');
    if (totalEl) totalEl.textContent = `${total} Suara`;

    const listEl = document.getElementById('qcList');
    if (!listEl) return;

    if (videos.length === 0) {
      listEl.innerHTML = '<div class="card empty-state">Belum ada video kandidat.</div>';
      return;
    }

    const ranked = videos
      .map((v, origIdx) => ({ v, origIdx }))
      .sort(
        (a, b) =>
          Number(b.v.votes || 0) - Number(a.v.votes || 0) || a.origIdx - b.origIdx
      );

    listEl.innerHTML = ranked
      .map(({ v, origIdx }, rankIdx) => {
        const pk = getVideoPk(v, origIdx);
        const votes = Math.max(0, Number(v.votes || 0) || 0);
        const pct = total > 0 ? ((votes / total) * 100).toFixed(1) : '0.0';
        const dispTitle = getVideoDisplayName(v, origIdx);
        return `
          <div class="qc-row" data-video-id="${escapeHtml(pk)}">
            <div class="qc-rank">#${rankIdx + 1}</div>
            <div class="qc-main">
              <div class="qc-top">
                <div>
                  <span class="admin-pk-badge" style="margin-right:6px;">${escapeHtml(pk)}</span>
                  <span class="qc-title">${escapeHtml(dispTitle)}</span>
                  ${
                    v.team
                      ? `<span class="qc-team"> • ${escapeHtml(v.team)}</span>`
                      : ''
                  }
                </div>
                <span class="qc-count">${votes} suara (${pct}%)</span>
              </div>
              <div class="qc-bar-track">
                <div class="qc-bar-fill" style="width: ${pct}%;"></div>
              </div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // ==========================================================================
  // TIE DETECTION (SERI) & ZERO-VOTE DISQUALIFICATION FOR PODIUM
  // ==========================================================================
  function analyzeWinnersAndTies(rankedEntries, maxSlots) {
    const eligible = rankedEntries.filter((e) => Number(e.v.votes || 0) > 0);
    const slots = [];
    let tieInfo = null;

    let cursor = 0;
    for (let rank = 1; rank <= maxSlots; rank++) {
      if (cursor >= eligible.length) {
        slots.push({ rank, entry: null, status: 'zero' });
        continue;
      }

      const targetVotes = Number(eligible[cursor].v.votes || 0);
      const tiedGroup = eligible.filter((e) => Number(e.v.votes || 0) === targetVotes);

      if (tiedGroup.length > 1) {
        tieInfo = {
          rank,
          votes: targetVotes,
          entries: tiedGroup,
        };
        slots.push({
          rank,
          entry: null,
          status: 'tie',
          tiedCount: tiedGroup.length,
          votes: targetVotes,
        });
        break;
      }

      slots.push({ rank, entry: eligible[cursor], status: 'ok' });
      cursor += 1;
    }

    return { slots, tieInfo, eligibleCount: eligible.length };
  }

  function renderWinnersTab(state) {
    const isAdmin = isAdminLoggedIn();
    const hiddenNotice = document.getElementById('winnersHiddenNotice');
    const content = document.getElementById('winnersContent');
    const adminNotice = document.getElementById('winnersAdminPreviewNotice');

    const sessKey = `${state.activeSession || ''}|${state.activeSessionLabel || ''}`;
    const isBestVideo = isBestVideoSession(state);
    const topCount = isBestVideo ? 1 : 3;
    const total = getTotalVotes(state);
    const serverRevealStep =
      total > 0 ? Math.max(0, Math.min(topCount, Number(state.revealStep || 0))) : 0;

    let freshRank = 0;
    if (lastSessionForReveal !== sessKey) {
      lastSessionForReveal = sessKey;
      lastRenderedRevealStep = serverRevealStep;
    } else if (serverRevealStep > lastRenderedRevealStep) {
      freshRank = isBestVideo ? 1 : Math.max(1, topCount + 1 - serverRevealStep);
      lastRenderedRevealStep = serverRevealStep;
      if (freshRank === 1 && total > 0) {
        launchConfetti();
      }
    } else if (serverRevealStep < lastRenderedRevealStep) {
      lastRenderedRevealStep = serverRevealStep;
    }

    if (!state.showWinnerReveal && !isAdmin) {
      if (hiddenNotice) hiddenNotice.hidden = false;
      if (content) content.hidden = true;
      return;
    }

    if (hiddenNotice) hiddenNotice.hidden = true;
    if (content) content.hidden = false;
    if (adminNotice) adminNotice.hidden = Boolean(state.showWinnerReveal || !isAdmin);

    const sessionLabel = document.getElementById('winnersSessionLabel');
    if (sessionLabel) {
      sessionLabel.textContent = `Podium Pemenang — ${
        state.activeSessionLabel || state.activeSession || ''
      }`;
    }

    const videos = getVideosList(state);
    const ranked = videos
      .map((v, origIdx) => ({ v, origIdx }))
      .sort(
        (a, b) =>
          Number(b.v.votes || 0) - Number(a.v.votes || 0) || a.origIdx - b.origIdx
      );

    const { slots, tieInfo } = analyzeWinnersAndTies(ranked, topCount);

    const revealControls = document.getElementById('winnersRevealControls');
    if (revealControls) revealControls.hidden = !isAdmin;

    const btnNext = document.getElementById('btnRevealNext');
    const btnAll = document.getElementById('btnRevealAll');
    if (btnAll) {
      btnAll.disabled = total <= 0 || Boolean(tieInfo) || serverRevealStep >= topCount;
    }
    if (btnNext) {
      if (total <= 0) {
        btnNext.disabled = true;
        btnNext.textContent = 'Suara Masih 0 (Tidak Bisa Countdown)';
      } else if (tieInfo) {
        btnNext.disabled = true;
        btnNext.textContent = 'Tertahan (Ada Suara Seri)';
      } else if (isBestVideo) {
        btnNext.disabled = serverRevealStep >= 1;
        btnNext.textContent =
          serverRevealStep >= 1 ? 'Best Video Terbuka' : 'Buka Best Video (Countdown)';
      } else if (serverRevealStep === 0) {
        btnNext.disabled = false;
        btnNext.textContent = 'Buka Juara 3 (Countdown)';
      } else if (serverRevealStep === 1) {
        btnNext.disabled = false;
        btnNext.textContent = 'Buka Juara 2 (Countdown)';
      } else if (serverRevealStep === 2) {
        btnNext.disabled = false;
        btnNext.textContent = 'Buka Juara 1 (Countdown)';
      } else {
        btnNext.disabled = true;
        btnNext.textContent = 'Semua Juara Terbuka';
      }
    }

    const tieBanner = document.getElementById('tieBreakBanner');
    if (tieBanner) {
      if (tieInfo) {
        const names = tieInfo.entries
          .map(
            (e) =>
              `[${escapeHtml(getVideoPk(e.v, e.origIdx))}] ${escapeHtml(
                getVideoDisplayName(e.v, e.origIdx)
              )}`
          )
          .join(', ');
        const idsJson = escapeHtml(JSON.stringify(tieInfo.entries.map((e) => e.v.id)));
        const slotName = isBestVideo ? 'Best Video' : `Juara ${tieInfo.rank}`;
        const adminBtn = isAdmin
          ? `<button type="button" class="btn btn-danger btn-sm" id="btnStartTieRunoff" data-tie-ids="${idsJson}">Adu Ulang Video Seri (${tieInfo.entries.length} Video)</button>`
          : '';
        tieBanner.innerHTML = `
          <div>
            ⚠️ <strong>SUARA SERI TERDETEKSI pada ${slotName} (${tieInfo.votes} suara):</strong> ${names}.<br />
            <span>Pemenang belum sah ditetapkan sampai dilakukan <strong>adu ulang khusus video yang seri</strong>.</span>
          </div>
          ${adminBtn}
        `;
        tieBanner.hidden = false;
      } else {
        tieBanner.hidden = true;
        tieBanner.innerHTML = '';
      }
    }

    const podiumEl = document.getElementById('podiumContainer');
    if (podiumEl) {
      podiumEl.style.gridTemplateColumns =
        slots.length === 1 ? 'minmax(0, 480px)' : '';
      podiumEl.style.justifyContent = slots.length === 1 ? 'center' : '';

      podiumEl.innerHTML = slots
        .map((slot) => {
          const rankNum = slot.rank;
          const badgeLabel = isBestVideo
            ? '🏆 BEST VIDEO'
            : rankNum === 1
            ? '🥇 JUARA 1'
            : rankNum === 2
            ? '🥈 JUARA 2'
            : '🥉 JUARA 3';

          if (slot.status === 'tie') {
            return `
              <div class="podium-card podium-${rankNum} masked" data-podium-rank="${rankNum}">
                <div class="podium-badge">${badgeLabel}</div>
                <h3 class="video-title">SERI (${slot.tiedCount} Video)</h3>
                <div class="video-team">Wajib adu ulang khusus video seri</div>
                <div class="podium-score">${slot.votes}</div>
                <div class="muted-text">Suara sama — belum dapat juara</div>
              </div>
            `;
          }

          if (slot.status === 'zero' || !slot.entry) {
            return `
              <div class="podium-card podium-${rankNum} masked" data-podium-rank="${rankNum}">
                <div class="podium-badge">${badgeLabel}</div>
                <h3 class="video-title">Belum Ada Juara</h3>
                <div class="video-team">Suara 0 tidak dapat menjadi juara</div>
                <div class="podium-score">0</div>
                <div class="muted-text">Menunggu suara masuk</div>
              </div>
            `;
          }

          const { v: item, origIdx } = slot.entry;
          const pk = getVideoPk(item, origIdx);
          const isShown = isBestVideo
            ? serverRevealStep >= 1
            : serverRevealStep >= topCount + 1 - rankNum;
          const justNow = isShown && freshRank === rankNum;
          const score = Math.max(0, Number(item.votes || 0) || 0);
          const pct = total > 0 ? ((score / total) * 100).toFixed(1) : '0.0';
          const dispTitle = getVideoDisplayName(item, origIdx);

          return `
            <div class="podium-card podium-${rankNum} ${isShown ? 'revealed' : 'masked'} ${
            justNow ? 'just-revealed' : ''
          }" data-podium-rank="${rankNum}">
              <div class="podium-badge">${badgeLabel}</div>
              <h3 class="video-title">${
                isShown ? `[${escapeHtml(pk)}] ${escapeHtml(dispTitle)}` : '???'
              }</h3>
              <div class="video-team">${
                isShown ? escapeHtml(item.team || '-') : 'Menunggu dibuka...'
              }</div>
              <div class="podium-score">${isShown ? score : '—'}</div>
              <div class="muted-text">${isShown ? `${pct}% suara` : 'Terkunci'}</div>
            </div>
          `;
        })
        .join('');
    }

    const tbody = document.getElementById('winnersRankingBody');
    if (tbody) {
      if (ranked.length === 0) {
        tbody.innerHTML =
          '<tr><td colspan="5" class="text-center muted-text">Belum ada data video.</td></tr>';
      } else {
        tbody.innerHTML = ranked
          .map(({ v, origIdx }, idx) => {
            const pk = getVideoPk(v, origIdx);
            const votes = Math.max(0, Number(v.votes || 0) || 0);
            const pct = total > 0 ? ((votes / total) * 100).toFixed(1) : '0.0';
            const sameCount =
              votes > 0
                ? ranked.filter((x) => Number(x.v.votes || 0) === votes).length
                : 0;
            const statusTag =
              votes === 0
                ? ' <span class="muted-tag">(0 suara — tidak juara)</span>'
                : sameCount > 1
                ? ' <span class="error-text" style="margin:0;">(SERI)</span>'
                : '';
            return `
              <tr>
                <td><strong>#${idx + 1}</strong></td>
                <td><span class="admin-pk-badge" style="margin-right:6px;">${escapeHtml(pk)}</span>${escapeHtml(
              getVideoDisplayName(v, origIdx)
            )}${statusTag}</td>
                <td>${escapeHtml(v.team || '-')}</td>
                <td class="text-right"><strong>${votes}</strong></td>
                <td class="text-right">${pct}%</td>
              </tr>
            `;
          })
          .join('');
      }
    }
  }

  // ==========================================================================
  // RENDERING: ADMIN PANEL & LIVE AUDIT LOG
  // ==========================================================================
  function renderAdminTab() {
    const loginBox = document.getElementById('adminLoginBox');
    const dashboard = document.getElementById('adminDashboard');
    const isAdmin = isAdminLoggedIn();

    if (loginBox) loginBox.hidden = isAdmin;
    if (dashboard) dashboard.hidden = !isAdmin;
    if (!isAdmin || !adminState) return;

    ensureAdminDriveModeControl();
    updateAdminDriveModeControls();

    const videos = getVideosList(adminState);
    const totalVotes = getTotalVotes(adminState);
    const auditEntries = getMergedAuditEntries(adminState);
    const effOpen = isEffectivelyOpen(adminState);

    const summary = document.getElementById('adminStatusSummary');
    if (summary) {
      summary.textContent = `Sesi: ${adminState.activeSessionLabel || '-'} (${
        adminState.activeSession || '-'
      }) • Voting: ${effOpen ? 'DIBUKA' : 'DITUTUP'} • Akses Video: ${
        adminState.videosHidden ? 'DITUTUP' : 'DIBUKA'
      } • Quick Count: ${adminState.showQuickCount ? 'TAMPIL' : 'TERSEMBUNYI'} • Pemenang: ${
        adminState.showWinnerReveal ? 'TAMPIL' : 'TERSEMBUNYI'
      } • ${videos.length} video • ${totalVotes} suara • ${auditEntries.length} log`;
    }

    const btnOpen = document.getElementById('btnToggleOpen');
    if (btnOpen) btnOpen.textContent = effOpen ? 'Tutup Voting' : 'Buka Voting';

    const btnCloseCd = document.getElementById('btnCloseCountdown5');
    if (btnCloseCd) {
      btnCloseCd.disabled = !effOpen || totalVotes <= 0;
      btnCloseCd.title =
        totalVotes <= 0
          ? 'Jumlah suara masih 0 — countdown tutup terkunci.'
          : effOpen
          ? 'Hitung mundur 5 detik lalu tutup voting otomatis'
          : 'Voting saat ini sudah ditutup';
    }

    const btnVideosHidden = document.getElementById('btnToggleVideosHidden');
    if (btnVideosHidden) {
      btnVideosHidden.textContent = adminState.videosHidden
        ? 'Buka Akses Video untuk Peserta'
        : 'Tutup Akses Video oleh Admin';
    }

    const btnQc = document.getElementById('btnToggleQc');
    if (btnQc) {
      btnQc.textContent = adminState.showQuickCount
        ? 'Sembunyikan Quick Count'
        : 'Tampilkan Quick Count';
    }

    const btnWin = document.getElementById('btnToggleWinners');
    if (btnWin) {
      btnWin.textContent = adminState.showWinnerReveal
        ? 'Sembunyikan Pemenang'
        : 'Tampilkan Pemenang';
      btnWin.disabled = !adminState.showWinnerReveal && totalVotes <= 0;
      btnWin.title =
        !adminState.showWinnerReveal && totalVotes <= 0
          ? 'Suara masih 0 — tab Pemenang belum dapat ditampilkan.'
          : '';
    }

    const sessKeyInp = document.getElementById('adminSessionKeyInput');
    if (sessKeyInp && document.activeElement !== sessKeyInp) {
      sessKeyInp.value = adminState.activeSession || '';
    }
    const sessLblInp = document.getElementById('adminSessionLabelInput');
    if (sessLblInp && document.activeElement !== sessLblInp) {
      sessLblInp.value = adminState.activeSessionLabel || '';
    }

    const countEl = document.getElementById('adminVideoCount');
    if (countEl) countEl.textContent = String(videos.length);

    // Jangan timpa input urutan jika Admin sedang mengetik di dalamnya
    const activeInOrderInput =
      document.activeElement &&
      document.activeElement.classList?.contains('admin-order-input');
    if (!activeInOrderInput) {
      renderAdminVideoList(videos);
    }

    const activeInAuditFilter =
      document.activeElement &&
      (document.activeElement.id === 'auditSearchInput' ||
        document.activeElement.id === 'auditVideoFilter');
    if (!activeInAuditFilter) {
      renderLiveAuditTable(adminState, auditEntries);
    }
  }

  function renderAdminVideoList(videos) {
    const listEl = document.getElementById('adminVideoList');
    if (!listEl) return;

    if (videos.length === 0) {
      listEl.innerHTML = '<div class="empty-state">Belum ada video kandidat.</div>';
      return;
    }

    listEl.innerHTML = videos
      .map((v, idx) => {
        const pk = getVideoPk(v, idx);
        const orderVal = Number(v.order) > 0 ? Number(v.order) : idx + 1;
        const label = String(v.label || '').trim() || `VIDEO #${idx + 1}`;
        const title = String(v.title || '').trim();
        const team = String(v.team || '').trim();
        const votes = Math.max(0, Number(v.votes || 0) || 0);
        return `
          <div class="admin-video-row" draggable="true" data-video-id="${escapeHtml(v.id)}">
            <span class="admin-video-drag" title="Geser untuk ubah urutan">⋮⋮</span>
            <span class="admin-pk-badge" title="Primary Key permanen (terkunci ke Log Voting & Quick Count)">ID: ${escapeHtml(
              pk
            )}</span>
            <input type="number" class="admin-order-input" min="1" max="${
              videos.length
            }" value="${orderVal}" data-order-input="${escapeHtml(
          v.id
        )}" title="Ubah nomor urutan tampilan lalu tekan Enter" />
            <span class="admin-video-order">${escapeHtml(label)}</span>
            <div class="admin-video-info">
              <strong>${escapeHtml(title || '(Tanpa Judul)')}</strong>
              ${team ? `<span class="muted-text"> • ${escapeHtml(team)}</span>` : ''}
              <div class="muted-text" style="font-size:0.76rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(
                v.url || '-'
              )}</div>
            </div>
            <span class="stat-pill" style="height:28px;font-size:0.75rem;">${votes} suara</span>
            <div class="admin-video-actions">
              <button type="button" class="btn btn-ghost btn-sm" data-move-video="up" data-video-id="${escapeHtml(
                v.id
              )}" ${idx === 0 ? 'disabled' : ''} title="Naikkan urutan">▲</button>
              <button type="button" class="btn btn-ghost btn-sm" data-move-video="down" data-video-id="${escapeHtml(
                v.id
              )}" ${idx === videos.length - 1 ? 'disabled' : ''} title="Turunkan urutan">▼</button>
              <button type="button" class="btn btn-ghost btn-sm" data-edit-video="${escapeHtml(
                v.id
              )}">Edit</button>
              <button type="button" class="btn btn-danger btn-sm" data-delete-video="${escapeHtml(
                v.id
              )}">Hapus</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function getMergedAuditEntries(state) {
    const map = new Map();
    const logArr = Array.isArray(state?.auditLog) ? state.auditLog : [];
    for (const item of logArr) {
      if (!item || typeof item !== 'object') continue;
      const key = String(item.id || item.deviceId || `${item.name}_${item.votedAt}`);
      map.set(key, item);
    }
    const votersObj =
      state?.voters && typeof state.voters === 'object' ? Object.values(state.voters) : [];
    for (const v of votersObj) {
      if (!v || typeof v !== 'object') continue;
      const key = String(v.id || v.deviceId || `${v.name}_${v.votedAt}`);
      if (!map.has(key)) map.set(key, v);
    }
    return Array.from(map.values()).sort(
      (a, b) => Date.parse(b.votedAt || 0) - Date.parse(a.votedAt || 0)
    );
  }

  function renderLiveAuditTable(state, entries) {
    const videos = getVideosList(state);
    const filterSel = document.getElementById('auditVideoFilter');
    if (filterSel) {
      const prevVal = filterSel.value || 'ALL';
      filterSel.innerHTML =
        `<option value="ALL">Semua Video Kandidat (${videos.length})</option>` +
        videos
          .map(
            (v, i) =>
              `<option value="${escapeHtml(getVideoPk(v, i))}">[${escapeHtml(
                getVideoPk(v, i)
              )}] ${escapeHtml(getVideoDisplayName(v, i))}</option>`
          )
          .join('');
      filterSel.value = Array.from(filterSel.options).some((o) => o.value === prevVal)
        ? prevVal
        : 'ALL';
    }

    const q = (document.getElementById('auditSearchInput')?.value || '').trim().toLowerCase();
    const vidFilter = filterSel?.value || 'ALL';

    const filtered = entries.filter((item) => {
      const itemPk = String(item.video_id || item.videoId || '');
      if (vidFilter !== 'ALL' && itemPk !== vidFilter) return false;
      if (!q) return true;
      const hay = `${itemPk} ${item.name || ''} ${item.role || ''} ${item.unit || ''} ${
        item.videoTitle || ''
      } ${item.videoLabel || ''} ${item.deviceLabel || ''} ${item.deviceId || ''} ${
        item.ip || ''
      }`.toLowerCase();
      return hay.includes(q);
    });

    const countEl = document.getElementById('liveAuditCount');
    if (countEl) {
      countEl.textContent = `Menampilkan ${filtered.length} dari ${entries.length} log suara masuk pada sesi aktif.`;
    }

    const tbody = document.getElementById('liveAuditBody');
    if (!tbody) return;

    if (filtered.length === 0) {
      tbody.innerHTML =
        '<tr><td colspan="10" class="text-center muted-text">Belum ada data log pemilih yang cocok.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered
      .map((item, idx) => {
        const isVip = String(item.role || '').toUpperCase() === 'VIP';
        const pk = String(item.video_id || item.videoId || '-');
        return `
          <tr>
            <td>${idx + 1}</td>
            <td><strong>${escapeHtml(item.name || '-')}</strong></td>
            <td><span class="role-badge ${isVip ? 'role-vip' : 'role-regular'}">${
          isVip ? 'VIP' : 'REGULER'
        }</span></td>
            <td>${escapeHtml(item.unit || '-')}</td>
            <td><span class="admin-pk-badge" style="margin-right:4px;">${escapeHtml(pk)}</span> ${escapeHtml(
          item.videoTitle || item.videoLabel || '-'
        )}</td>
            <td style="white-space:nowrap;">${escapeHtml(formatWib(item.votedAt))}</td>
            <td>${escapeHtml(item.deviceLabel || '-')}</td>
            <td><code>${escapeHtml(String(item.deviceId || '-').slice(0, 14))}</code></td>
            <td><code>${escapeHtml(item.ip || '-')}</code></td>
            <td>
              <button type="button" class="btn btn-danger btn-sm"
                data-del-audit-id="${escapeHtml(item.id || '')}"
                data-del-device-id="${escapeHtml(item.deviceId || '')}"
                data-del-voter-name="${escapeHtml(item.name || '')}">
                Hapus
              </button>
            </td>
          </tr>
        `;
      })
      .join('');
  }

  function exportLiveAuditCsv() {
    if (!adminState) return;
    const entries = getMergedAuditEntries(adminState);
    const header = [
      'No',
      'Nama',
      'Role',
      'Unit',
      'Video ID (PK)',
      'Pilihan Video',
      'Waktu WIB',
      'Perangkat',
      'Device ID',
      'IP Address',
    ];
    const rows = entries.map((r, i) => [
      i + 1,
      r.name || '',
      r.role || 'REGULER',
      r.unit || '',
      r.video_id || r.videoId || '',
      r.videoTitle || r.videoLabel || '',
      formatWib(r.votedAt),
      r.deviceLabel || '',
      r.deviceId || '',
      r.ip || '',
    ]);
    const csv = [header, ...rows]
      .map((row) =>
        row.map((cell) => `"${String(cell ?? '').replace(/"/g, '""')}"`).join(',')
      )
      .join('\n');

    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `audit_${adminState.activeSession || 'voting'}_${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  // ==========================================================================
  // GLOBAL SYNCHRONIZED COUNTDOWNS (BUKA, TUTUP, & REVEAL PEMENANG)
  // ==========================================================================
  function checkCountdowns(state) {
    // 1. Countdown TUTUP & BUKA Voting
    const overlay = document.getElementById('countdownOverlay');
    const tagEl = document.getElementById('countdownTag');
    const numEl = document.getElementById('countdownNumber');
    const labelEl = document.getElementById('countdownLabel');

    if (overlay && numEl && labelEl) {
      const closeAtIso = state?.closeAt;
      const closeToken = state?.closeCountdownStartedAt;
      const closeAtMs = closeAtIso ? Date.parse(closeAtIso) : NaN;
      const remClose = Number.isFinite(closeAtMs) ? closeAtMs - estimatedServerNowMs() : -1;

      if (closeAtIso && closeToken && remClose > 0 && !state?.videosHidden) {
        if (lastCloseCountdownToken !== closeToken || !closeCountdownTimer) {
          lastCloseCountdownToken = closeToken;
          if (countdownTimer) {
            clearInterval(countdownTimer);
            countdownTimer = null;
          }
          if (closeCountdownTimer) clearInterval(closeCountdownTimer);

          overlay.hidden = false;
          overlay.classList.add('is-closing');
          if (tagEl) tagEl.textContent = 'VOTING AKAN DITUTUP';

          const tickClose = () => {
            const rem = closeAtMs - estimatedServerNowMs();
            if (rem <= 0) {
              clearInterval(closeCountdownTimer);
              closeCountdownTimer = null;
              numEl.textContent = 'STOP';
              labelEl.textContent = 'Voting Resmi Ditutup!';
              setTimeout(() => {
                overlay.hidden = true;
                overlay.classList.remove('is-closing');
                if (isAdminLoggedIn()) {
                  fetchAdminState().catch(() => {});
                } else {
                  fetchPublicState(true).catch(() => {});
                }
              }, 950);
              return;
            }
            numEl.textContent = String(Math.ceil(rem / 1000));
            labelEl.textContent = 'Segera kirim suara pilihanmu!';
          };

          tickClose();
          closeCountdownTimer = setInterval(tickClose, 180);
        }
      } else {
        const openAtIso = state?.openAt;
        const token = state?.countdownStartedAt;
        const openAtMs = openAtIso ? Date.parse(openAtIso) : NaN;
        const remOpen = Number.isFinite(openAtMs) ? openAtMs - estimatedServerNowMs() : -1;

        if (state?.isOpen && openAtIso && token && remOpen > 0 && !state?.videosHidden) {
          if (lastCountdownToken !== token || !countdownTimer) {
            lastCountdownToken = token;
            if (closeCountdownTimer) {
              clearInterval(closeCountdownTimer);
              closeCountdownTimer = null;
            }
            if (countdownTimer) clearInterval(countdownTimer);

            overlay.hidden = false;
            overlay.classList.remove('is-closing');
            if (tagEl) tagEl.textContent = 'VOTING AKAN DIBUKA';

            const tickOpen = () => {
              const rem = openAtMs - estimatedServerNowMs();
              if (rem <= 0) {
                clearInterval(countdownTimer);
                countdownTimer = null;
                numEl.textContent = 'GO!';
                labelEl.textContent = 'Voting Resmi Dibuka!';
                setTimeout(() => {
                  overlay.hidden = true;
                  if (isAdminLoggedIn()) {
                    fetchAdminState().catch(() => {});
                  } else {
                    fetchPublicState(true).catch(() => {});
                  }
                }, 900);
                return;
              }
              numEl.textContent = String(Math.ceil(rem / 1000));
              labelEl.textContent = 'Siapkan pilihan terbaikmu!';
            };

            tickOpen();
            countdownTimer = setInterval(tickOpen, 180);
          }
        } else {
          if (countdownTimer) {
            clearInterval(countdownTimer);
            countdownTimer = null;
          }
          if (closeCountdownTimer) {
            clearInterval(closeCountdownTimer);
            closeCountdownTimer = null;
          }
          if (numEl.textContent !== 'GO!' && numEl.textContent !== 'STOP') {
            overlay.hidden = true;
            overlay.classList.remove('is-closing');
          }
        }
      }
    }

    // 2. Countdown Suspense Podium Pemenang (Tersinkron Global dari Server)
    const revOverlay = document.getElementById('revealSuspenseOverlay');
    const revTag = document.getElementById('revealSuspenseTag');
    const revText = document.getElementById('revealSuspenseText');
    if (!revOverlay || !revText) return;

    const total = getTotalVotes(state);
    const revAtIso = state?.revealAt;
    const revToken = state?.revealCountdownStartedAt;
    const revAtMs = revAtIso ? Date.parse(revAtIso) : NaN;
    const remRev = Number.isFinite(revAtMs) ? revAtMs - estimatedServerNowMs() : -1;

    if (total > 0 && revAtIso && revToken && remRev > 0) {
      if (lastRevealToken !== revToken || !revealCountdownTimer) {
        lastRevealToken = revToken;
        if (revealCountdownTimer) clearInterval(revealCountdownTimer);
        revOverlay.hidden = false;
        if (revTag) revTag.textContent = state.revealLabel || 'MEMBUKA PEMENANG';

        const tickReveal = () => {
          const rem = revAtMs - estimatedServerNowMs();
          if (rem <= 0) {
            clearInterval(revealCountdownTimer);
            revealCountdownTimer = null;
            revOverlay.hidden = true;
            if (isAdminLoggedIn()) {
              fetchAdminState().catch(() => {});
            } else {
              fetchPublicState(true).catch(() => {});
            }
            return;
          }
          revText.textContent = String(Math.ceil(rem / 1000));
        };

        tickReveal();
        revealCountdownTimer = setInterval(tickReveal, 160);
      }
    } else if (revealCountdownTimer) {
      clearInterval(revealCountdownTimer);
      revealCountdownTimer = null;
      revOverlay.hidden = true;
    } else {
      revOverlay.hidden = true;
    }
  }

  function launchConfetti() {
    const canvas = document.getElementById('confettiCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const colors = ['#c8ff2e', '#7c84f8', '#2cf5e8', '#ff4fd8', '#ffd447', '#005baa'];
    const particles = Array.from({ length: 130 }, () => ({
      x: Math.random() * canvas.width,
      y: -20 - Math.random() * canvas.height * 0.4,
      w: 6 + Math.random() * 8,
      h: 8 + Math.random() * 10,
      vx: -3 + Math.random() * 6,
      vy: 3 + Math.random() * 5,
      rot: Math.random() * Math.PI * 2,
      vRot: -0.15 + Math.random() * 0.3,
      color: colors[Math.floor(Math.random() * colors.length)],
    }));

    const start = Date.now();
    const step = () => {
      const elapsed = Date.now() - start;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (elapsed > 3600) return;

      for (const p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vRot;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // ==========================================================================
  // MASTER RENDER
  // ==========================================================================
  function renderAll() {
    const state = getViewState();
    renderHeader(state);
    checkCountdowns(state);

    if (activeTab === 'vote') {
      renderVoteTab(state);
    } else if (activeTab === 'quickcount') {
      renderQuickCountTab(state);
    } else if (activeTab === 'winners') {
      renderWinnersTab(state);
    } else if (activeTab === 'admin') {
      renderAdminTab();
    }
  }

  // ==========================================================================
  // EVENT BINDINGS
  // ==========================================================================
  function bindEvents() {
    // 1. Klik 3x badge header untuk login Admin rahasia
    document.getElementById('adminSecretTrigger')?.addEventListener('click', () => {
      secretClickCount += 1;
      if (secretClickTimer) clearTimeout(secretClickTimer);
      if (secretClickCount >= 3) {
        secretClickCount = 0;
        switchTab('admin');
        return;
      }
      secretClickTimer = setTimeout(() => {
        secretClickCount = 0;
      }, 1400);
    });

    // 2. Navigasi Tab
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.tab;
        if (target) switchTab(target);
      });
    });

    // 3. Toggle Tema
    document.getElementById('btnThemeToggle')?.addEventListener('click', () => {
      applyTheme(currentTheme === 'light' ? 'dark' : 'light');
    });

    // 4. Mode Proyektor
    document.getElementById('btnProjector')?.addEventListener('click', () => {
      const on = document.body.classList.toggle('projector-mode');
      const btn = document.getElementById('btnProjector');
      if (btn) btn.textContent = on ? 'Keluar Proyektor' : 'Proyektor';
    });

    // 5. Modal QR Scan
    document.getElementById('btnOpenQr')?.addEventListener('click', () => {
      const modal = document.getElementById('qrModal');
      const img = document.getElementById('qrImage');
      const link = document.getElementById('qrFallbackUrl');
      const openBtn = document.getElementById('btnOpenQrUrl');
      const shareUrl = `${window.location.origin}${window.location.pathname}`;

      if (img) {
        img.src = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&data=${encodeURIComponent(
          shareUrl
        )}`;
      }
      if (link) {
        link.href = shareUrl;
        link.textContent = shareUrl;
      }
      if (openBtn) openBtn.href = shareUrl;
      if (modal) modal.hidden = false;
    });

    document.getElementById('btnCloseQrModal')?.addEventListener('click', () => {
      const modal = document.getElementById('qrModal');
      if (modal) modal.hidden = true;
    });

    document.getElementById('btnCopyQrUrl')?.addEventListener('click', async () => {
      const shareUrl = `${window.location.origin}${window.location.pathname}`;
      try {
        await navigator.clipboard.writeText(shareUrl);
        showToast('Link voting berhasil disalin!');
      } catch {
        showToast('Gagal menyalin otomatis. Silakan salin link yang tertera.');
      }
    });

    // 6. Pencarian Video
    document.getElementById('searchVideoInput')?.addEventListener('input', (e) => {
      searchKeyword = e.target.value || '';
      renderVoteTab(getViewState(), true);
    });

    // 7. Simpan profil pemilih di localStorage
    const nameInput = document.getElementById('voterName');
    const unitInput = document.getElementById('voterUnit');
    try {
      const savedProfile = JSON.parse(localStorage.getItem(VOTER_PROFILE_KEY) || '{}');
      if (nameInput && savedProfile.name) nameInput.value = savedProfile.name;
      if (unitInput && savedProfile.unit) unitInput.value = savedProfile.unit;
    } catch {
      // Abaikan
    }

    const persistProfile = () => {
      try {
        localStorage.setItem(
          VOTER_PROFILE_KEY,
          JSON.stringify({
            name: nameInput?.value || '',
            unit: unitInput?.value || '',
          })
        );
      } catch {
        // Abaikan
      }
    };
    nameInput?.addEventListener('input', persistProfile);
    unitInput?.addEventListener('input', persistProfile);

    // 8. Klik Kartu Video (Buka/Tutup layar hitam atau Pilih Video)
    document.getElementById('videoGrid')?.addEventListener('click', (e) => {
      const closeBtn = e.target.closest('[data-close-video]');
      if (closeBtn) {
        const vidId = closeBtn.dataset.closeVideo;
        if (vidId) {
          activatedVideoIds.delete(vidId);
          renderVoteTab(getViewState(), true);
        }
        return;
      }

      const playPoster = e.target.closest('[data-activate-video]');
      if (playPoster) {
        const vidId = playPoster.dataset.activateVideo;
        if (vidId) {
          activatedVideoIds.add(vidId);
          renderVoteTab(getViewState(), true);
        }
        return;
      }

      const pickBtn = e.target.closest('[data-pick-video]');
      if (pickBtn && !pickBtn.disabled) {
        const vidId = pickBtn.dataset.pickVideo;
        selectedVideoId = selectedVideoId === vidId ? '' : vidId;
        syncSelectionUiOnly(getViewState());
      }
    });

    // 9. Kirim Suara Peserta
    document.getElementById('btnSubmitVote')?.addEventListener('click', async () => {
      const state = getViewState();
      if (!state.isOpen) {
        showToast('Voting masih ditutup panitia.');
        return;
      }
      if (state.hasVoted) {
        showToast('Perangkat ini sudah memilih pada sesi ini.');
        return;
      }

      const name = String(nameInput?.value || '').trim();
      const unit = String(unitInput?.value || '').trim();
      if (name.length < 2) {
        showToast('Mohon isi Nama Lengkap terlebih dahulu.');
        nameInput?.focus();
        return;
      }
      if (unit.length < 2) {
        showToast('Mohon isi Unit / Bagian / Jabatan terlebih dahulu.');
        unitInput?.focus();
        return;
      }
      if (!selectedVideoId) {
        showToast('Silakan pilih 1 video favoritmu terlebih dahulu.');
        return;
      }

      const btn = document.getElementById('btnSubmitVote');
      if (btn) {
        btn.disabled = true;
        btn.textContent = 'Mengirim...';
      }

      try {
        const res = await fetchJson(API_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-device-id': DEVICE_ID,
          },
          body: JSON.stringify({
            action: 'vote',
            videoId: selectedVideoId,
            name,
            unit,
            deviceId: DEVICE_ID,
          }),
        });
        syncServerClock(res.serverTime);
        publicState = res.state;
        lastKnownTotalVotes = Number(res.totalVotes ?? 0);
        selectedVideoId = '';
        showToast('Terima kasih! Suaramu berhasil tercatat.');
        renderAll();
      } catch (err) {
        showToast(err.message || 'Gagal mengirim suara.');
        if (err.data?.state) publicState = err.data.state;
        renderAll();
      }
    });

    // 10. Kontrol Podium Pemenang (Tersinkron Global + Validasi Suara 0)
    document.getElementById('btnRevealNext')?.addEventListener('click', () => {
      const state = getViewState();
      const total = getTotalVotes(state);
      if (total <= 0) {
        showToast('Tidak dapat menjalankan countdown pemenang karena jumlah suara masih 0.');
        return;
      }

      const best = isBestVideoSession(state);
      const curStep = Number(state.revealStep || 0);
      let targetStep = 1;
      let label = 'MEMBUKA BEST VIDEO';

      if (!best) {
        if (curStep === 0) {
          targetStep = 1;
          label = 'MEMBUKA JUARA 3';
        } else if (curStep === 1) {
          targetStep = 2;
          label = 'MEMBUKA JUARA 2';
        } else if (curStep === 2) {
          targetStep = 3;
          label = 'MEMBUKA JUARA 1';
        } else {
          return;
        }
      } else if (curStep >= 1) {
        return;
      }

      adminMutate('trigger_reveal_countdown', { seconds: 3, targetStep, label })
        .catch((err) => showToast(err.message));
    });

    document.getElementById('btnRevealAll')?.addEventListener('click', () => {
      const state = getViewState();
      if (getTotalVotes(state) <= 0) {
        showToast('Tidak dapat membuka pemenang karena jumlah suara masih 0.');
        return;
      }
      adminMutate('reveal_all', {})
        .then(() => showToast('Semua juara dibuka serentak.'))
        .catch((err) => showToast(err.message));
    });

    document.getElementById('btnResetReveal')?.addEventListener('click', () => {
      adminMutate('reset_reveal', {})
        .then(() => {
          lastRenderedRevealStep = 0;
          showToast('Tampilan podium dikunci kembali.');
        })
        .catch((err) => showToast(err.message));
    });

    document.getElementById('tieBreakBanner')?.addEventListener('click', (e) => {
      const btn = e.target.closest('#btnStartTieRunoff');
      if (!btn) return;
      let ids = [];
      try {
        ids = JSON.parse(btn.dataset.tieIds || '[]');
      } catch {
        ids = [];
      }
      if (ids.length < 2) return;
      if (
        !confirm(
          `Mulai sesi ADU ULANG khusus untuk ${ids.length} video yang seri?\n\nSesi saat ini akan di-auto-backup dulu, lalu suara direset ke 0 dalam status DITUTUP.`
        )
      ) {
        return;
      }
      adminMutate('start_tie_runoff', { videoIds: ids })
        .then(() => {
          lastRenderedRevealStep = 0;
          refreshBackupListSafely();
          showToast('Sesi Adu Ulang Seri berhasil dibuat (auto-backup aman).');
        })
        .catch((err) => showToast(err.message));
    });

    // 11. Login & Logout Admin (Jaga PIN agar backups-admin.js langsung terbaca)
    const doAdminLogin = async () => {
      const pinInp = document.getElementById('adminPinInput');
      const msgEl = document.getElementById('adminLoginMsg');
      const pin = String(pinInp?.value || '').trim();
      if (!pin) {
        if (msgEl) msgEl.textContent = 'Masukkan PIN Admin terlebih dahulu.';
        return;
      }
      if (msgEl) msgEl.textContent = 'Memeriksa PIN...';

      try {
        const res = await fetchJson(API_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'admin_login', pin }),
        });
        syncServerClock(res.serverTime);
        setAdminSession(res.token || '', pin);
        adminState = res.state;
        syncPublicMirrorFromAdmin(adminState);
        lastVideoGridSignature = '';
        if (msgEl) msgEl.textContent = '';
        showToast('Login Admin berhasil.');
        renderAll();
        refreshBackupListSafely();
      } catch (err) {
        if (msgEl) msgEl.textContent = err.message || 'PIN Admin salah.';
      }
    };

    document.getElementById('btnAdminLogin')?.addEventListener('click', doAdminLogin);
    document.getElementById('adminPinInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doAdminLogin();
    });

    document.getElementById('btnAdminLogout')?.addEventListener('click', () => {
      clearAdminSession();
      drivePlayMode = 'poster';
      lastVideoGridSignature = '';
      switchTab('vote');
      showToast('Berhasil keluar dari Panel Admin.');
    });

    // 12. Tombol Kontrol Sesi Admin
    document.getElementById('btnToggleOpen')?.addEventListener('click', () => {
      const nextOpen = !isEffectivelyOpen(adminState);
      adminMutate('toggle_open', { isOpen: nextOpen })
        .then(() => showToast(nextOpen ? 'Voting DIBUKA.' : 'Voting DITUTUP.'))
        .catch((e) => showToast(e.message));
    });

    document.getElementById('btnCountdown5')?.addEventListener('click', () => {
      adminMutate('trigger_countdown', { seconds: 5 })
        .then(() => showToast('Countdown buka voting 5 detik dimulai!'))
        .catch((e) => showToast(e.message));
    });

    document.getElementById('btnCloseCountdown5')?.addEventListener('click', () => {
      if (getTotalVotes(adminState) <= 0) {
        showToast('Tidak dapat menjalankan countdown tutup karena jumlah suara masih 0.');
        return;
      }
      if (!isEffectivelyOpen(adminState)) {
        showToast('Voting saat ini sudah dalam status DITUTUP.');
        return;
      }
      adminMutate('trigger_close_countdown', { seconds: 5 })
        .then(() => showToast('Countdown tutup voting 5 detik dimulai!'))
        .catch((e) => showToast(e.message));
    });

    document.getElementById('btnToggleVideosHidden')?.addEventListener('click', () => {
      const nextHidden = !adminState?.videosHidden;
      adminMutate('toggle_videos_hidden', { videosHidden: nextHidden })
        .then(() =>
          showToast(
            nextHidden
              ? 'Akses video DITUTUP untuk peserta.'
              : 'Akses video DIBUKA untuk peserta.'
          )
        )
        .catch((e) => showToast(e.message));
    });

    document.getElementById('btnToggleQc')?.addEventListener('click', () => {
      const nextQc = !adminState?.showQuickCount;
      adminMutate('toggle_qc', { showQuickCount: nextQc })
        .then(() =>
          showToast(nextQc ? 'Quick Count ditampilkan.' : 'Quick Count disembunyikan.')
        )
        .catch((e) => showToast(e.message));
    });

    document.getElementById('btnToggleWinners')?.addEventListener('click', () => {
      const nextWin = !adminState?.showWinnerReveal;
      if (nextWin && getTotalVotes(adminState) <= 0) {
        showToast('Suara masih 0 — tab Pemenang belum dapat ditampilkan.');
        return;
      }
      adminMutate('toggle_winners', { showWinnerReveal: nextWin })
        .then(() =>
          showToast(
            nextWin ? 'Tab Pemenang ditampilkan.' : 'Tab Pemenang disembunyikan.'
          )
        )
        .catch((e) => showToast(e.message));
    });

    document.getElementById('btnResetVotesOnly')?.addEventListener('click', () => {
      if (
        !confirm(
          'Reset semua suara sesi aktif menjadi 0?\n\nData saat ini akan otomatis di-backup permanen terlebih dahulu sebelum direset.'
        )
      ) {
        return;
      }
      adminMutate('reset_votes', {})
        .then(() => {
          lastRenderedRevealStep = 0;
          refreshBackupListSafely();
          showToast('Suara berhasil direset ke 0 (auto-backup tersimpan).');
        })
        .catch((e) => showToast(e.message));
    });

    document.getElementById('btnSaveSessionInfo')?.addEventListener('click', () => {
      const activeSession = document.getElementById('adminSessionKeyInput')?.value || '';
      const activeSessionLabel = document.getElementById('adminSessionLabelInput')?.value || '';
      adminMutate('save_session_info', { activeSession, activeSessionLabel })
        .then(() => showToast('Identitas sesi berhasil disimpan.'))
        .catch((e) => showToast(e.message));
    });

    // 13. Tambah, Edit, Hapus, Urutan Angka & Drag-Drop Video Admin
    document.getElementById('btnAddSingleVideo')?.addEventListener('click', () => {
      const titleEl = document.getElementById('addVideoTitle');
      const teamEl = document.getElementById('addVideoTeam');
      const labelEl = document.getElementById('addVideoLabel');
      const urlEl = document.getElementById('addVideoUrl');
      const descEl = document.getElementById('addVideoDesc');
      const autoRenumber = Boolean(document.getElementById('chkAutoRenumber')?.checked);

      const url = String(urlEl?.value || '').trim();
      if (!url) {
        showToast('Link video wajib diisi.');
        urlEl?.focus();
        return;
      }

      adminMutate('add_video', {
        title: titleEl?.value || '',
        team: teamEl?.value || '',
        label: labelEl?.value || '',
        url,
        desc: descEl?.value || '',
        autoRenumber,
      })
        .then(() => {
          if (titleEl) titleEl.value = '';
          if (teamEl) teamEl.value = '';
          if (labelEl) labelEl.value = '';
          if (urlEl) urlEl.value = '';
          if (descEl) descEl.value = '';
          showToast('Video kandidat berhasil ditambahkan dengan Primary Key baru.');
        })
        .catch((e) => showToast(e.message));
    });

    document.getElementById('btnRenumberVideos')?.addEventListener('click', () => {
      adminMutate('renumber_videos', {})
        .then(() => showToast('Label VIDEO #1..N dirapikan (Primary Key tetap terkunci).'))
        .catch((e) => showToast(e.message));
    });

    const adminVideoListEl = document.getElementById('adminVideoList');

    // Ubah nomor urutan langsung di baris video
    const applyOrderChange = (inputEl) => {
      const id = inputEl.dataset.orderInput;
      const order = Math.floor(Number(inputEl.value));
      if (!id || !Number.isFinite(order) || order < 1) return;
      const vids = getVideosList(adminState);
      const current = vids.find((x) => String(x.id) === String(id));
      if (current && Number(current.order) === order) return;

      const autoRenumber = Boolean(document.getElementById('chkAutoRenumber')?.checked);
      adminMutate('set_video_order', { id, order, autoRenumber })
        .then(() => showToast(`Urutan video ${id} dipindah ke posisi #${order}.`))
        .catch((err) => showToast(err.message));
    };

    adminVideoListEl?.addEventListener('change', (e) => {
      const ordInp = e.target.closest('[data-order-input]');
      if (ordInp) applyOrderChange(ordInp);
    });

    adminVideoListEl?.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const ordInp = e.target.closest('[data-order-input]');
      if (!ordInp) return;
      e.preventDefault();
      ordInp.blur();
      applyOrderChange(ordInp);
    });

    adminVideoListEl?.addEventListener('click', (e) => {
      const delBtn = e.target.closest('[data-delete-video]');
      if (delBtn) {
        const id = delBtn.dataset.deleteVideo;
        if (!confirm(`Hapus video kandidat ${id}?`)) return;
        const autoRenumber = Boolean(document.getElementById('chkAutoRenumber')?.checked);
        adminMutate('delete_video', { id, autoRenumber })
          .then(() => showToast('Video dihapus.'))
          .catch((err) => showToast(err.message));
        return;
      }

      const editBtn = e.target.closest('[data-edit-video]');
      if (editBtn) {
        const id = editBtn.dataset.editVideo;
        const vids = getVideosList(adminState);
        const idx = vids.findIndex((item) => String(item.id) === String(id));
        if (idx === -1) return;
        const v = vids[idx];
        const pk = getVideoPk(v, idx);

        ensureEditModalMetaFields();
        const pkBadge = document.getElementById('editVideoPkBadge');
        if (pkBadge) pkBadge.textContent = `ID: ${pk}`;
        const orderInp = document.getElementById('editVideoOrder');
        if (orderInp) {
          orderInp.max = String(vids.length);
          orderInp.value = String(Number(v.order) > 0 ? Number(v.order) : idx + 1);
        }

        document.getElementById('editVideoId').value = pk;
        document.getElementById('editVideoLabel').value = v.label || '';
        document.getElementById('editVideoTitle').value = v.title || '';
        document.getElementById('editVideoTeam').value = v.team || '';
        document.getElementById('editVideoDesc').value = v.desc || '';
        document.getElementById('editVideoUrl').value = v.url || '';
        const modal = document.getElementById('videoEditModal');
        if (modal) modal.hidden = false;
        return;
      }

      const moveBtn = e.target.closest('[data-move-video]');
      if (moveBtn && !moveBtn.disabled) {
        const dir = moveBtn.dataset.moveVideo;
        const id = moveBtn.dataset.videoId;
        const vids = [...getVideosList(adminState)];
        const idx = vids.findIndex((item) => String(item.id) === String(id));
        if (idx === -1) return;
        const targetIdx = dir === 'up' ? idx - 1 : idx + 1;
        if (targetIdx < 0 || targetIdx >= vids.length) return;
        const [moved] = vids.splice(idx, 1);
        vids.splice(targetIdx, 0, moved);
        const autoRenumber = Boolean(document.getElementById('chkAutoRenumber')?.checked);
        adminMutate('reorder_videos', {
          orderedIds: vids.map((x) => x.id),
          autoRenumber,
        }).catch((err) => showToast(err.message));
      }
    });

    // Drag & Drop Reorder Video
    adminVideoListEl?.addEventListener('dragstart', (e) => {
      if (e.target.closest('input, button')) {
        e.preventDefault();
        return;
      }
      const row = e.target.closest('.admin-video-row');
      if (!row) return;
      draggedVideoId = row.dataset.videoId || '';
      row.classList.add('is-dragging');
    });

    adminVideoListEl?.addEventListener('dragend', (e) => {
      const row = e.target.closest('.admin-video-row');
      row?.classList.remove('is-dragging');
      adminVideoListEl
        .querySelectorAll('.drag-over')
        .forEach((el) => el.classList.remove('drag-over'));
    });

    adminVideoListEl?.addEventListener('dragover', (e) => {
      e.preventDefault();
      const row = e.target.closest('.admin-video-row');
      if (row && row.dataset.videoId !== draggedVideoId) {
        row.classList.add('drag-over');
      }
    });

    adminVideoListEl?.addEventListener('dragleave', (e) => {
      const row = e.target.closest('.admin-video-row');
      row?.classList.remove('drag-over');
    });

    adminVideoListEl?.addEventListener('drop', (e) => {
      e.preventDefault();
      const targetRow = e.target.closest('.admin-video-row');
      if (!targetRow || !draggedVideoId) return;
      const targetId = targetRow.dataset.videoId || '';
      if (!targetId || targetId === draggedVideoId) return;

      const vids = [...getVideosList(adminState)];
      const fromIdx = vids.findIndex((x) => String(x.id) === draggedVideoId);
      const toIdx = vids.findIndex((x) => String(x.id) === targetId);
      if (fromIdx === -1 || toIdx === -1) return;

      const [moved] = vids.splice(fromIdx, 1);
      vids.splice(toIdx, 0, moved);
      const autoRenumber = Boolean(document.getElementById('chkAutoRenumber')?.checked);
      adminMutate('reorder_videos', {
        orderedIds: vids.map((x) => x.id),
        autoRenumber,
      })
        .then(() => showToast('Urutan video diperbarui (Primary Key tetap terkunci).'))
        .catch((err) => showToast(err.message));
    });

    // Modal Edit Video
    const closeEditModal = () => {
      const modal = document.getElementById('videoEditModal');
      if (modal) modal.hidden = true;
    };
    document.getElementById('btnCloseVideoEditModal')?.addEventListener('click', closeEditModal);
    document.getElementById('btnCancelEditVideo')?.addEventListener('click', closeEditModal);

    document.getElementById('btnSaveEditVideo')?.addEventListener('click', () => {
      const id = document.getElementById('editVideoId')?.value || '';
      const label = document.getElementById('editVideoLabel')?.value ?? '';
      const title = document.getElementById('editVideoTitle')?.value ?? '';
      const team = document.getElementById('editVideoTeam')?.value ?? '';
      const desc = document.getElementById('editVideoDesc')?.value ?? '';
      const url = document.getElementById('editVideoUrl')?.value || '';
      const orderRaw = Number(document.getElementById('editVideoOrder')?.value);
      const autoRenumber = Boolean(document.getElementById('chkAutoRenumber')?.checked);

      if (!String(url).trim()) {
        showToast('Link video tidak boleh kosong.');
        return;
      }

      const payload = { id, label, title, team, desc, url, autoRenumber };
      if (Number.isFinite(orderRaw) && orderRaw >= 1) {
        payload.order = Math.floor(orderRaw);
      }

      adminMutate('edit_video', payload)
        .then(() => {
          closeEditModal();
          showToast(`Detail video ${id} disimpan (suara & log tetap sinkron).`);
        })
        .catch((e) => showToast(e.message));
    });

    // Bulk Edit Video
    document.getElementById('btnLoadCurrentVideosToBox')?.addEventListener('click', () => {
      const box = document.getElementById('adminVideosBulkInput');
      if (!box) return;
      const lines = getVideosList(adminState).map(
        (v) =>
          `${v.title || ''} | ${v.url || ''} | ${v.team || ''} | ${v.label || ''} | ${
            v.desc || ''
          }`
      );
      box.value = lines.join('\n');
    });

    const parseBulkVideos = () => {
      const raw = document.getElementById('adminVideosBulkInput')?.value || '';
      return raw
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line, idx) => {
          const parts = line.split('|').map((p) => p.trim());
          return {
            title: parts[0] || '',
            url: parts[1] || '',
            team: parts[2] || '',
            label: parts[3] !== undefined ? parts[3] : `VIDEO #${idx + 1}`,
            desc: parts[4] || '',
          };
        })
        .filter((v) => v.url);
    };

    document.getElementById('btnSaveVideos')?.addEventListener('click', () => {
      const videos = parseBulkVideos();
      if (videos.length === 0) {
        showToast('Isi minimal 1 baris dengan format: Judul | Link Video | Tim');
        return;
      }
      adminMutate('save_videos', { videos, resetVotes: false })
        .then(() => showToast('Daftar video diperbarui (suara dipertahankan).'))
        .catch((e) => showToast(e.message));
    });

    document.getElementById('btnSaveVideosReset')?.addEventListener('click', () => {
      const videos = parseBulkVideos();
      if (videos.length === 0) {
        showToast('Isi minimal 1 baris dengan format: Judul | Link Video | Tim');
        return;
      }
      if (!confirm('Simpan daftar baru dan reset semua suara ke 0 (auto-backup dulu)?')) return;
      adminMutate('save_videos', { videos, resetVotes: true })
        .then(() => {
          lastRenderedRevealStep = 0;
          refreshBackupListSafely();
          showToast('Daftar baru disimpan & suara direset ke 0.');
        })
        .catch((e) => showToast(e.message));
    });

    // 14. Audit Log Live Controls
    document.getElementById('auditSearchInput')?.addEventListener('input', () => {
      if (adminState) renderLiveAuditTable(adminState, getMergedAuditEntries(adminState));
    });

    document.getElementById('auditVideoFilter')?.addEventListener('change', () => {
      if (adminState) renderLiveAuditTable(adminState, getMergedAuditEntries(adminState));
    });

    document.getElementById('btnRefreshLiveAudit')?.addEventListener('click', () => {
      fetchAdminState()
        .then(() => showToast('Audit log live diperbarui.'))
        .catch((e) => showToast(e.message));
    });

    document.getElementById('btnExportLiveCsv')?.addEventListener('click', exportLiveAuditCsv);

    document.getElementById('liveAuditBody')?.addEventListener('click', (e) => {
      const delBtn = e.target.closest('[data-del-audit-id], [data-del-device-id]');
      if (!delBtn) return;
      const auditId = delBtn.dataset.delAuditId || '';
      const deviceId = delBtn.dataset.delDeviceId || '';
      const voterName = delBtn.dataset.delVoterName || 'pemilih ini';

      if (
        !confirm(
          `Hapus log suara milik "${voterName}" dan kurangi 1 suara dari video pilihannya?`
        )
      ) {
        return;
      }

      adminMutate('delete_audit_entry', {
        auditId,
        deviceId,
        decrementVote: true,
      })
        .then(() => showToast(`Log suara "${voterName}" berhasil dihapus.`))
        .catch((err) => showToast(err.message));
    });

    // Resize listener untuk halftone canvas
    window.addEventListener('resize', () => {
      if (currentTheme === 'light') startHalftoneCanvas();
    });
  }

  // ==========================================================================
  // INITIALIZATION & GLOBAL SYNC POLLING
  // ==========================================================================
  async function init() {
    applyTheme(currentTheme);
    updateAdminDriveModeControls();
    bindEvents();

    // Muat state awal publik
    try {
      await fetchPublicState(true);
    } catch (err) {
      showToast(err.message || 'Gagal memuat data voting dari server.');
    }

    // Pulihkan sesi Admin dari sessionStorage & sinkronkan PIN ke #adminPinInput
    const savedPin = getAdminPin();
    if (savedPin) syncAdminPinStorage(savedPin);
    if (getAdminToken() || savedPin) {
      fetchAdminState()
        .then(() => refreshBackupListSafely())
        .catch(() => clearAdminSession());
    }

    // Polling ringan 2 detik untuk sinkronisasi real-time countdown & suara antar perangkat
    pollTimer = setInterval(async () => {
      if (document.hidden || isPolling) return;
      const editModal = document.getElementById('videoEditModal');
      const bkModal = document.getElementById('backupPreviewModal');
      if ((editModal && !editModal.hidden) || (bkModal && !bkModal.hidden)) return;

      isPolling = true;
      try {
        if (isAdminLoggedIn()) {
          await fetchAdminState();
        } else {
          await fetchPublicState(false);
        }
      } catch {
        // Abaikan error jaringan sesaat saat polling
      } finally {
        isPolling = false;
      }
    }, 2000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
