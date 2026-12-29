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
  const THEME_KEY = 'bca_vote_2026_theme_v2';
  const VOTER_PROFILE_KEY = 'bca_vote_2026_voter_profile';

  // State Runtime
  let publicState = null;
  let adminState = null;
  let serverOffsetMs = 0;
  let activeTab = 'vote';
  let selectedVideoId = '';
  let searchKeyword = '';
  let drivePlayMode = 'poster'; // 'poster' | 'embed' (embed hanya untuk Admin)
  const activatedDriveIds = new Set();

  let currentTheme = localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light';
  let pollTimer = null;
  let isPolling = false;
  let lastKnownTotalVotes = null;

  // Countdown & Reveal State
  let lastCountdownToken = null;
  let countdownTimer = null;
  let lastCloseCountdownToken = null;
  let closeCountdownTimer = null;

  let revealStep = 0; // 0 = terkunci, 1 = Juara 3 (atau Best), 2 = Juara 2, 3 = Juara 1
  let lastSessionForReveal = '';
  const revealedRanks = new Set();
  let suspenseTimer = null;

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
        const rand =
          typeof crypto !== 'undefined' && crypto.randomUUID
            ? crypto.randomUUID()
            : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 11)}`;
        id = rand;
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
      return sessionStorage.getItem(ADMIN_PIN_KEY) || '';
    } catch {
      return '';
    }
  }

  function setAdminSession(token, pin) {
    try {
      if (token) sessionStorage.setItem(ADMIN_TOKEN_KEY, token);
      if (pin) sessionStorage.setItem(ADMIN_PIN_KEY, pin);
    } catch {
      // Abaikan jika storage diblokir
    }
  }

  function clearAdminSession() {
    try {
      sessionStorage.removeItem(ADMIN_TOKEN_KEY);
      sessionStorage.removeItem(ADMIN_PIN_KEY);
    } catch {
      // Abaikan
    }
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

  function getVideosList(state) {
    if (Array.isArray(state?.videos)) return state.videos;
    if (Array.isArray(state?.candidates)) return state.candidates;
    return [];
  }

  function getVideoDisplayName(v, idx = 0) {
    const title = String(v?.title || '').trim();
    const label = String(v?.label || '').trim();
    if (title) return title;
    if (label) return label;
    return `VIDEO #${idx + 1}`;
  }

  // ==========================================================================
  // MEDIA & GOOGLE DRIVE / YOUTUBE / MP4 PARSER
  // ==========================================================================
  function parseVideoEmbed(rawUrl) {
    const url = String(rawUrl || '').trim();
    if (!url) {
      return { type: 'empty', src: '', openUrl: '', thumbUrl: '' };
    }

    // 1. Direct MP4 / WebM / MOV / OGG (mis. Supabase Storage)
    if (/\.(mp4|webm|ogg|mov)(\?.*)?$/i.test(url)) {
      return { type: 'mp4', src: url, openUrl: url, thumbUrl: '' };
    }

    // 2. Google Drive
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
        thumbUrl: `https://drive.google.com/thumbnail?id=${fileId}&sz=w960`,
      };
    }

    // 3. YouTube / YouTube Shorts / youtu.be
    const ytMatch =
      url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{6,})/i);
    if (ytMatch && ytMatch[1]) {
      const ytId = ytMatch[1];
      return {
        type: 'youtube',
        src: `https://www.youtube-nocookie.com/embed/${ytId}?rel=0&modestbranding=1`,
        openUrl: url,
        thumbUrl: `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`,
      };
    }

    // 4. Fallback iframe / direct link
    return { type: 'iframe', src: url, openUrl: url, thumbUrl: '' };
  }

  function updateDriveModeButton(hasDriveVideo) {
    const btn = document.getElementById('btnDriveModeToggle');
    if (!btn) return;
    // Mode Drive: Embed hanya tampil & aktif untuk Admin
    btn.hidden = !hasDriveVideo || !isAdminLoggedIn();
    btn.textContent =
      drivePlayMode === 'poster' ? 'Mode Drive: Poster' : 'Mode Drive: Embed';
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

      // Pola titik halftone cyan lembut di sisi kiri tengah & kanan bawah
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
    renderAll();
    return data;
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
      // Sinkronkan juga ke publicState agar perubahan langsung terasa di seluruh tab
      publicState = {
        ...(publicState || {}),
        activeSession: adminState.activeSession,
        activeSessionLabel: adminState.activeSessionLabel,
        isOpen: adminState.isOpen,
        status: adminState.status,
        videosHidden: adminState.videosHidden,
        showQuickCount: adminState.showQuickCount,
        showWinnerReveal: adminState.showWinnerReveal,
        countdownStartedAt: adminState.countdownStartedAt || null,
        openAt: adminState.openAt || null,
        closeCountdownStartedAt: adminState.closeCountdownStartedAt || null,
        closeAt: adminState.closeAt || null,
        videos: getVideosList(adminState),
        candidates: getVideosList(adminState),
        hasVoted: Boolean(adminState.voters?.[DEVICE_ID]),
        myVote: adminState.voters?.[DEVICE_ID] || null,
      };
      lastKnownTotalVotes = Number(data.totalVotes ?? 0);
    }
    renderAll();
    return data;
  }

  function applyAdminStateFromExternal(nextAdminState) {
    if (!nextAdminState || typeof nextAdminState !== 'object') return;
    adminState = nextAdminState;
    publicState = {
      ...(publicState || {}),
      activeSession: adminState.activeSession,
      activeSessionLabel: adminState.activeSessionLabel,
      isOpen: adminState.isOpen,
      status: adminState.status,
      videosHidden: adminState.videosHidden,
      showQuickCount: adminState.showQuickCount,
      showWinnerReveal: adminState.showWinnerReveal,
      countdownStartedAt: adminState.countdownStartedAt || null,
      openAt: adminState.openAt || null,
      closeCountdownStartedAt: adminState.closeCountdownStartedAt || null,
      closeAt: adminState.closeAt || null,
      videos: getVideosList(adminState),
      candidates: getVideosList(adminState),
      hasVoted: Boolean(adminState.voters?.[DEVICE_ID]),
      myVote: adminState.voters?.[DEVICE_ID] || null,
    };
    renderAll();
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
    if (tabName === 'admin' && !isAdminLoggedIn()) {
      setTimeout(() => document.getElementById('adminPinInput')?.focus(), 60);
    }
    renderAll();
  }

  // ==========================================================================
  // RENDERING: HEADER, VOTE TAB, QUICK COUNT, WINNERS (TIE-AWARE), ADMIN
  // ==========================================================================
  function renderHeader(state) {
    const isAdmin = isAdminLoggedIn();
    const navAdminBtn = document.getElementById('navAdminTabBtn');
    if (navAdminBtn) {
      navAdminBtn.hidden = !isAdmin;
    }

    const sessionBadge = document.getElementById('sessionBadge');
    if (sessionBadge) {
      sessionBadge.textContent = state.activeSessionLabel || state.activeSession || 'Voting Video 2026';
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

    const videos = getVideosList(state);
    const total = videos.reduce((acc, v) => acc + Math.max(0, Number(v?.votes || 0) || 0), 0);
    const totalBadge = document.getElementById('totalVotesBadge');
    if (totalBadge) {
      totalBadge.textContent = `${total} Suara`;
    }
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

    const picked = videos.find((v) => String(v.id) === selectedVideoId);
    const pickedIdx = videos.findIndex((v) => String(v.id) === selectedVideoId);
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

  function renderVoteTab(state) {
    const isAdmin = isAdminLoggedIn();
    const videos = getVideosList(state);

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

    // Jika akses video ditutup oleh admin & bukan admin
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
    const isWaitingOpenCountdown =
      Boolean(state.isOpen && Number.isFinite(openAtMs) && estimatedServerNowMs() < openAtMs);

    if (closedNotice) {
      closedNotice.hidden = state.isOpen || isAdmin;
    }
    if (countdownNotice) {
      countdownNotice.hidden = !isWaitingOpenCountdown;
    }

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

    // Validasi pilihan yang masih tersimpan
    if (selectedVideoId && !videos.some((v) => String(v.id) === selectedVideoId)) {
      selectedVideoId = '';
    }

    let hasDriveVideo = false;
    const kw = searchKeyword.trim().toLowerCase();
    const indexed = videos.map((v, idx) => ({ v, idx }));
    const filtered = kw
      ? indexed.filter(({ v, idx }) => {
          const hay = `${v.label || ''} ${v.title || ''} ${v.team || ''} ${v.desc || ''} video #${
            idx + 1
          }`.toLowerCase();
          return hay.includes(kw);
        })
      : indexed;

    if (!videoGrid) return;

    if (filtered.length === 0) {
      videoGrid.innerHTML = `<div class="card empty-state">Tidak ada video yang cocok dengan pencarian "<strong>${escapeHtml(
        searchKeyword
      )}</strong>".</div>`;
      updateDriveModeButton(false);
      syncSelectionUiOnly(state);
      return;
    }

    const canPick = Boolean(state.isOpen && !state.videosHidden && !state.hasVoted);
    const effectiveDriveMode = isAdmin ? drivePlayMode : 'poster';

    videoGrid.innerHTML = filtered
      .map(({ v, idx }) => {
        const embed = parseVideoEmbed(v.url);
        if (embed.type === 'drive') hasDriveVideo = true;

        const isSel = selectedVideoId === String(v.id);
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
        if (embed.type === 'mp4') {
          mediaHtml = `<video class="video-frame" src="${escapeHtml(
            embed.src
          )}" controls playsinline preload="metadata"></video>`;
        } else if (embed.type === 'drive') {
          const forceEmbed =
            effectiveDriveMode === 'embed' || activatedDriveIds.has(String(v.id));
          if (forceEmbed) {
            mediaHtml = `<iframe class="video-frame" src="${escapeHtml(
              embed.src
            )}" allow="autoplay; fullscreen" allowfullscreen loading="lazy" title="${escapeHtml(
              topLabel
            )}"></iframe>`;
          } else {
            mediaHtml = `
              <button type="button" class="video-poster" data-activate-drive="${escapeHtml(
                v.id
              )}" title="Klik untuk memutar video">
                <img src="${escapeHtml(embed.thumbUrl)}" alt="${escapeHtml(
              topLabel
            )}" loading="lazy" onerror="this.style.display='none'; this.nextElementSibling.hidden=false;" />
                <span class="video-poster-fallback" hidden>Klik untuk memutar pratinjau video</span>
                <span class="video-poster-play" aria-hidden="true">▶</span>
              </button>
            `;
          }
        } else if (embed.type === 'youtube' || embed.type === 'iframe') {
          mediaHtml = `<iframe class="video-frame" src="${escapeHtml(
            embed.src
          )}" allow="autoplay; encrypted-media; fullscreen" allowfullscreen loading="lazy" title="${escapeHtml(
            topLabel
          )}"></iframe>`;
        } else {
          mediaHtml = `<div class="video-poster-fallback" style="display:flex;align-items:center;justify-content:center;height:100%;">Link video belum diatur</div>`;
        }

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
        )}">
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

    updateDriveModeButton(hasDriveVideo);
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
    const total = videos.reduce((acc, v) => acc + Math.max(0, Number(v?.votes || 0) || 0), 0);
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
      .sort((a, b) => Number(b.v.votes || 0) - Number(a.v.votes || 0) || a.origIdx - b.origIdx);

    listEl.innerHTML = ranked
      .map(({ v, origIdx }, rankIdx) => {
        const votes = Math.max(0, Number(v.votes || 0) || 0);
        const pct = total > 0 ? ((votes / total) * 100).toFixed(1) : '0.0';
        const dispTitle = getVideoDisplayName(v, origIdx);
        return `
          <div class="qc-row">
            <div class="qc-rank">#${rankIdx + 1}</div>
            <div class="qc-main">
              <div class="qc-top">
                <div>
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
    // Suara 0 tidak pernah bisa menjadi juara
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
        // Tahan slot juara berikutnya sampai suara seri diadu ulang
        break;
      }

      slots.push({ rank, entry: eligible[cursor], status: 'ok' });
      cursor += 1;
    }

    return { slots, tieInfo, eligibleCount: eligible.length };
  }

  function renderWinnersTab(state, freshRank = 0) {
    const isAdmin = isAdminLoggedIn();
    const hiddenNotice = document.getElementById('winnersHiddenNotice');
    const content = document.getElementById('winnersContent');
    const adminNotice = document.getElementById('winnersAdminPreviewNotice');

    const sessKey = `${state.activeSession || ''}|${state.activeSessionLabel || ''}`;
    if (lastSessionForReveal !== sessKey) {
      lastSessionForReveal = sessKey;
      revealStep = 0;
      revealedRanks.clear();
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
    const total = videos.reduce((acc, v) => acc + Math.max(0, Number(v?.votes || 0) || 0), 0);
    const ranked = videos
      .map((v, origIdx) => ({ v, origIdx }))
      .sort((a, b) => Number(b.v.votes || 0) - Number(a.v.votes || 0) || a.origIdx - b.origIdx);

    const isBestVideo =
      /best[_\s-]*video/i.test(String(state.activeSession || '')) ||
      /best[_\s-]*video/i.test(String(state.activeSessionLabel || ''));
    const topCount = isBestVideo ? 1 : 3;

    const { slots, tieInfo } = analyzeWinnersAndTies(ranked, topCount);

    // Update Tombol Kontrol Reveal
    const revealControls = document.getElementById('winnersRevealControls');
    if (revealControls) {
      revealControls.hidden = !isAdmin;
    }
    const btnNext = document.getElementById('btnRevealNext');
    if (btnNext) {
      if (tieInfo) {
        btnNext.disabled = true;
        btnNext.textContent = 'Tertahan (Ada Suara Seri)';
      } else if (isBestVideo) {
        btnNext.disabled = revealStep >= 1;
        btnNext.textContent = revealStep >= 1 ? 'Best Video Terbuka' : 'Buka Best Video';
      } else if (revealStep === 0) {
        btnNext.disabled = false;
        btnNext.textContent = 'Buka Juara 3';
      } else if (revealStep === 1) {
        btnNext.disabled = false;
        btnNext.textContent = 'Buka Juara 2';
      } else if (revealStep === 2) {
        btnNext.disabled = false;
        btnNext.textContent = 'Buka Juara 1';
      } else {
        btnNext.disabled = true;
        btnNext.textContent = 'Semua Juara Terbuka';
      }
    }

    // Banner Peringatan Seri (Tie-Break)
    const tieBanner = document.getElementById('tieBreakBanner');
    if (tieBanner) {
      if (tieInfo) {
        const names = tieInfo.entries
          .map((e) => escapeHtml(getVideoDisplayName(e.v, e.origIdx)))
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

    // Render Kartu Podium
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
          const isShown = isBestVideo
            ? revealStep >= 1
            : revealStep >= topCount + 1 - rankNum;
          if (isShown) revealedRanks.add(rankNum);
          const justNow = isShown && freshRank === rankNum;
          const score = Math.max(0, Number(item.votes || 0) || 0);
          const pct = total > 0 ? ((score / total) * 100).toFixed(1) : '0.0';
          const dispTitle = getVideoDisplayName(item, origIdx);

          return `
            <div class="podium-card podium-${rankNum} ${isShown ? 'revealed' : 'masked'} ${
            justNow ? 'just-revealed' : ''
          }" data-podium-rank="${rankNum}">
              <div class="podium-badge">${badgeLabel}</div>
              <h3 class="video-title">${isShown ? escapeHtml(dispTitle) : '???'}</h3>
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

    // Render Klasemen Lengkap
    const tbody = document.getElementById('winnersRankingBody');
    if (tbody) {
      if (ranked.length === 0) {
        tbody.innerHTML =
          '<tr><td colspan="5" class="text-center muted-text">Belum ada data video.</td></tr>';
      } else {
        tbody.innerHTML = ranked
          .map(({ v, origIdx }, idx) => {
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
                <td>${escapeHtml(getVideoDisplayName(v, origIdx))}${statusTag}</td>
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

    const videos = getVideosList(adminState);
    const totalVotes = videos.reduce((acc, v) => acc + Math.max(0, Number(v?.votes || 0) || 0), 0);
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
    if (btnOpen) {
      btnOpen.textContent = effOpen ? 'Tutup Voting' : 'Buka Voting';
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

    renderAdminVideoList(videos);
    renderLiveAuditTable(adminState, auditEntries);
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
        const label = String(v.label || '').trim() || `VIDEO #${idx + 1}`;
        const title = String(v.title || '').trim();
        const team = String(v.team || '').trim();
        const votes = Math.max(0, Number(v.votes || 0) || 0);
        return `
          <div class="admin-video-row" draggable="true" data-video-id="${escapeHtml(v.id)}">
            <span class="admin-video-drag" title="Geser untuk ubah urutan">⋮⋮</span>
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
      if (!map.has(key)) {
        map.set(key, v);
      }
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
              `<option value="${escapeHtml(v.id)}">${escapeHtml(
                getVideoDisplayName(v, i)
              )}</option>`
          )
          .join('');
      filterSel.value = Array.from(filterSel.options).some((o) => o.value === prevVal)
        ? prevVal
        : 'ALL';
    }

    const q = (document.getElementById('auditSearchInput')?.value || '').trim().toLowerCase();
    const vidFilter = filterSel?.value || 'ALL';

    const filtered = entries.filter((item) => {
      if (vidFilter !== 'ALL' && String(item.videoId || '') !== vidFilter) return false;
      if (!q) return true;
      const hay = `${item.name || ''} ${item.role || ''} ${item.unit || ''} ${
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
        return `
          <tr>
            <td>${idx + 1}</td>
            <td><strong>${escapeHtml(item.name || '-')}</strong></td>
            <td><span class="role-badge ${isVip ? 'role-vip' : 'role-regular'}">${
          isVip ? 'VIP' : 'REGULER'
        }</span></td>
            <td>${escapeHtml(item.unit || '-')}</td>
            <td>${escapeHtml(item.videoTitle || item.videoLabel || '-')}</td>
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
  // COUNTDOWN OVERLAY (BUKA & TUTUP VOTING)
  // ==========================================================================
  function checkCountdown(state) {
    const overlay = document.getElementById('countdownOverlay');
    const tagEl = document.getElementById('countdownTag');
    const numEl = document.getElementById('countdownNumber');
    const labelEl = document.getElementById('countdownLabel');
    if (!overlay || !numEl || !labelEl) return;

    // 1. Cek Countdown TUTUP Voting
    const closeAtIso = state?.closeAt;
    const closeToken = state?.closeCountdownStartedAt;
    if (closeAtIso && closeToken && !state?.videosHidden) {
      const closeAtMs = Date.parse(closeAtIso);
      const remClose = closeAtMs - estimatedServerNowMs();
      if (Number.isFinite(closeAtMs) && remClose > 0) {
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
                  adminMutate('toggle_open', { isOpen: false }).catch(() => {});
                } else {
                  fetchPublicState(true).catch(() => {});
                }
              }, 1100);
              return;
            }
            numEl.textContent = String(Math.ceil(rem / 1000));
            labelEl.textContent = 'Segera kirim suara pilihanmu!';
          };

          tickClose();
          closeCountdownTimer = setInterval(tickClose, 180);
        }
        return;
      }
    }

    // 2. Cek Countdown BUKA Voting
    const openAtIso = state?.openAt;
    const token = state?.countdownStartedAt;
    if (!state?.isOpen || !openAtIso || !token || state?.videosHidden) {
      if (countdownTimer) {
        clearInterval(countdownTimer);
        countdownTimer = null;
      }
      if (closeCountdownTimer) {
        clearInterval(closeCountdownTimer);
        closeCountdownTimer = null;
      }
      overlay.hidden = true;
      overlay.classList.remove('is-closing');
      return;
    }

    const openAtMs = Date.parse(openAtIso);
    const remainingMs = openAtMs - estimatedServerNowMs();
    if (!Number.isFinite(openAtMs) || remainingMs <= 0) {
      overlay.hidden = true;
      overlay.classList.remove('is-closing');
      return;
    }

    if (lastCountdownToken === token && countdownTimer) return;
    lastCountdownToken = token;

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
          fetchPublicState(true).catch(() => {});
        }, 1000);
        return;
      }
      numEl.textContent = String(Math.ceil(rem / 1000));
      labelEl.textContent = 'Siapkan pilihan terbaikmu!';
    };

    tickOpen();
    countdownTimer = setInterval(tickOpen, 180);
  }

  // ==========================================================================
  // PODIUM REVEAL SUSPENSE & CONFETTI
  // ==========================================================================
  function triggerSuspenseReveal(nextStep, labelText, freshRank) {
    const overlay = document.getElementById('revealSuspenseOverlay');
    const tagEl = document.getElementById('revealSuspenseTag');
    const textEl = document.getElementById('revealSuspenseText');

    if (!overlay || !textEl) {
      revealStep = nextStep;
      renderWinnersTab(getViewState(), freshRank);
      if (freshRank === 1) launchConfetti();
      return;
    }

    if (suspenseTimer) clearInterval(suspenseTimer);
    let count = 3;
    overlay.hidden = false;
    if (tagEl) tagEl.textContent = labelText;
    textEl.textContent = String(count);

    suspenseTimer = setInterval(() => {
      count -= 1;
      if (count <= 0) {
        clearInterval(suspenseTimer);
        suspenseTimer = null;
        overlay.hidden = true;
        revealStep = nextStep;
        renderWinnersTab(getViewState(), freshRank);
        if (freshRank === 1) launchConfetti();
        return;
      }
      textEl.textContent = String(count);
    }, 550);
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
    checkCountdown(state);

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
    // 1. Klik 3x pada badge header untuk membuka login Admin rahasia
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

    // 3. Toggle Tema Terang / Gelap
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

    // 6. Mode Drive (Khusus Admin) & Pencarian Video
    document.getElementById('btnDriveModeToggle')?.addEventListener('click', () => {
      if (!isAdminLoggedIn()) return;
      drivePlayMode = drivePlayMode === 'poster' ? 'embed' : 'poster';
      renderVoteTab(getViewState());
    });

    document.getElementById('searchVideoInput')?.addEventListener('input', (e) => {
      searchKeyword = e.target.value || '';
      renderVoteTab(getViewState());
    });

    // 7. Simpan Nama & Unit ke localStorage agar nyaman saat refresh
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

    // 8. Klik Kartu Video (Pilih Video / Putar Poster Drive)
    document.getElementById('videoGrid')?.addEventListener('click', (e) => {
      const playPoster = e.target.closest('[data-activate-drive]');
      if (playPoster) {
        const vidId = playPoster.dataset.activateDrive;
        if (vidId) {
          activatedDriveIds.add(vidId);
          renderVoteTab(getViewState());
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
        if (err.data?.state) {
          publicState = err.data.state;
        }
        renderAll();
      }
    });

    // 10. Kontrol Podium Pemenang & Adu Ulang Seri
    document.getElementById('btnRevealNext')?.addEventListener('click', () => {
      const state = getViewState();
      const isBestVideo =
        /best[_\s-]*video/i.test(String(state.activeSession || '')) ||
        /best[_\s-]*video/i.test(String(state.activeSessionLabel || ''));

      if (isBestVideo) {
        triggerSuspenseReveal(1, 'MEMBUKA BEST VIDEO', 1);
        return;
      }
      if (revealStep === 0) {
        triggerSuspenseReveal(1, 'MEMBUKA JUARA 3', 3);
      } else if (revealStep === 1) {
        triggerSuspenseReveal(2, 'MEMBUKA JUARA 2', 2);
      } else if (revealStep === 2) {
        triggerSuspenseReveal(3, 'MEMBUKA JUARA 1', 1);
      }
    });

    document.getElementById('btnRevealAll')?.addEventListener('click', () => {
      revealStep = 3;
      renderWinnersTab(getViewState(), 1);
      launchConfetti();
    });

    document.getElementById('btnResetReveal')?.addEventListener('click', () => {
      revealStep = 0;
      revealedRanks.clear();
      renderWinnersTab(getViewState(), 0);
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
          revealStep = 0;
          revealedRanks.clear();
          window.BackupAdmin?.loadList?.().catch(() => {});
          showToast('Sesi Adu Ulang Seri berhasil dibuat (auto-backup aman).');
        })
        .catch((err) => showToast(err.message));
    });

    // 11. Login & Logout Admin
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
        if (pinInp) pinInp.value = '';
        if (msgEl) msgEl.textContent = '';
        showToast('Login Admin berhasil.');
        renderAll();
        window.BackupAdmin?.loadList?.().catch(() => {});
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
          revealStep = 0;
          revealedRanks.clear();
          window.BackupAdmin?.loadList?.().catch(() => {});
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

    // 13. Tambah, Edit, Hapus, & Reorder Video Admin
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
          showToast('Video kandidat berhasil ditambahkan.');
        })
        .catch((e) => showToast(e.message));
    });

    document.getElementById('btnRenumberVideos')?.addEventListener('click', () => {
      adminMutate('renumber_videos', {})
        .then(() => showToast('Label VIDEO #1..N berhasil dirapikan.'))
        .catch((e) => showToast(e.message));
    });

    const adminVideoListEl = document.getElementById('adminVideoList');
    adminVideoListEl?.addEventListener('click', (e) => {
      const delBtn = e.target.closest('[data-delete-video]');
      if (delBtn) {
        const id = delBtn.dataset.deleteVideo;
        if (!confirm('Hapus video kandidat ini?')) return;
        const autoRenumber = Boolean(document.getElementById('chkAutoRenumber')?.checked);
        adminMutate('delete_video', { id, autoRenumber })
          .then(() => showToast('Video dihapus.'))
          .catch((err) => showToast(err.message));
        return;
      }

      const editBtn = e.target.closest('[data-edit-video]');
      if (editBtn) {
        const id = editBtn.dataset.editVideo;
        const v = getVideosList(adminState).find((item) => String(item.id) === String(id));
        if (!v) return;
        document.getElementById('editVideoId').value = v.id;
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
        .then(() => showToast('Urutan video diperbarui.'))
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

      if (!String(url).trim()) {
        showToast('Link video tidak boleh kosong.');
        return;
      }

      adminMutate('edit_video', { id, label, title, team, desc, url })
        .then(() => {
          closeEditModal();
          showToast('Detail video berhasil disimpan.');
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
          window.BackupAdmin?.loadList?.().catch(() => {});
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
  // INITIALIZATION & AUTO-POLLING
  // ==========================================================================
  async function init() {
    applyTheme(currentTheme);
    bindEvents();

    // Muat state awal publik
    try {
      await fetchPublicState(true);
    } catch (err) {
      showToast(err.message || 'Gagal memuat data voting dari server.');
    }

    // Jika sesi Admin masih tersimpan di sessionStorage, pulihkan otomatis
    if (getAdminToken() || getAdminPin()) {
      fetchAdminState()
        .then(() => window.BackupAdmin?.loadList?.().catch(() => {}))
        .catch(() => clearAdminSession());
    }

    // Polling ringan setiap 4 detik tanpa mengganggu modal/video yang sedang diputar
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
    }, 4000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
