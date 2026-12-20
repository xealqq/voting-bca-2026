(() => {
  const DEV_ID_KEY = 'bca_vote_2026_dev_id';
  const ADMIN_PIN_KEY = 'bca_vote_2026_admin_pin';
  const AUDIT_PIN_KEY = 'bca_2026_audit_pin_v1';
  const THEME_KEY = 'bca_vote_2026_theme';
  const DRIVE_MODE_KEY = 'bca_vote_2026_drive_mode';
  const POLL_INTERVAL_MS = 2000;

  // Sinkronisasi instan lintas tab (Admin <-> Proyektor <-> Quick Count) tanpa refresh
  let syncChannel = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      syncChannel = new BroadcastChannel('bca_vote_2026_sync');
    }
  } catch {
    syncChannel = null;
  }

  let publicState = null;
  let adminState = null;
  let selectedVideoId = null;
  let activeTab = 'vote';
  let adminPin = sessionStorage.getItem(ADMIN_PIN_KEY) || '';
  let serverOffsetMs = 0;

  // Tema (dark | light halftone referensi) & mode player Google Drive (poster | embed)
  let currentTheme = localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
  let drivePlayMode = localStorage.getItem(DRIVE_MODE_KEY) === 'embed' ? 'embed' : 'poster';
  const activatedDriveIds = new Set();

  // Pengunci polling agar request lambat tidak menumpuk
  let isFetchingPublic = false;
  let isFetchingAdmin = false;

  // Klik 3x rahasia pada logo BCA
  let secretClickCount = 0;
  let secretClickTimer = null;

  // Mencegah pop-up toast saat halaman baru pertama dibuka
  let initialLoadDone = false;
  const seenFeedIds = new Set();

  // Kontrol countdown sebelum voting dibuka
  let lastCountdownToken = null;
  let countdownTimer = null;

  // Kontrol podium reveal & animasi juara
  let revealStep = 0;
  let isRevealing = false;
  let suspenseTimer = null;
  let revealedRanks = new Set();
  let newlyRevealedRank = null;
  let lastWinnersSession = '';

  // Konfeti canvas & Halftone canvas state
  let confettiAnimId = null;
  let confettiParticles = [];
  let halftoneAnimId = null;
  let halftoneLastFrame = 0;

  // Cache agar polling cepat tidak mereload iframe video yang sedang diputar
  let lastVoteGridRenderKey = '';

  // Kontrol drag & drop di panel admin
  let isDraggingAdminVideo = false;
  let draggedVideoId = null;
  let lastAdminVideoSig = '';

  function broadcastSync(reason = 'update') {
    try {
      syncChannel?.postMessage({ type: 'state_updated', reason, ts: Date.now() });
    } catch {
      // abaikan
    }
  }

  function isAdminLoggedIn() {
    return Boolean(adminPin && adminState);
  }

  function syncAdminNavVisibility() {
    const btn = document.getElementById('navAdminTabBtn');
    if (btn) btn.hidden = !isAdminLoggedIn();
  }

  function isAutoRenumberEnabled() {
    const chk = document.getElementById('chkAutoRenumber');
    return chk ? Boolean(chk.checked) : true;
  }

  function isRawVideoId(val) {
    return /^vid-[a-z0-9-]+$/i.test(String(val || '').trim());
  }

  function isAutoNumberLabel(label) {
    const clean = String(label || '').trim();
    return /^video\s*#?\s*\d+$/i.test(clean) || /^#\s*\d+$/.test(clean);
  }

  function renumberAutoLabelsLocal(videos) {
    return videos.map((v, idx) => {
      const hasLabelProp = Object.prototype.hasOwnProperty.call(v, 'label');
      const curLabel = hasLabelProp ? String(v.label ?? '').trim() : '';
      if (!hasLabelProp || isAutoNumberLabel(curLabel)) {
        return { ...v, label: `VIDEO #${idx + 1}` };
      }
      return v;
    });
  }

  // ===== TEMA TERANG / GELAP + ANIMASI HALFTONE CYAN =====
  function stopHalftoneLoop() {
    if (halftoneAnimId) {
      cancelAnimationFrame(halftoneAnimId);
      halftoneAnimId = null;
    }
  }

  function startHalftoneLoop() {
    const canvas = document.getElementById('halftoneCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    stopHalftoneLoop();

    const prefersReduced =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const draw = (timeMs) => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      ctx.clearRect(0, 0, w, h);

      const step = w < 640 ? 20 : 16;
      const maxR = step * 0.44;
      const t = timeMs * 0.0011;

      for (let y = step / 2; y < h + step; y += step) {
        const ny = y / h;
        for (let x = step / 2; x < w + step; x += step) {
          const nx = x / w;

          // Gelombang diagonal organik halftone cyan ala referensi
          const wave1 = Math.sin(nx * 5.2 - ny * 2.6 + t);
          const wave2 = Math.cos(nx * 3.1 + ny * 4.4 - t * 0.85);
          const wave3 = Math.sin((nx + ny) * 6.5 - t * 0.6);
          const combined = (wave1 * 0.45 + wave2 * 0.35 + wave3 * 0.2);

          // Sisakan ruang putih bersih agar teks tetap sangat kontras
          const intensity = Math.max(0, (combined - 0.12) / 0.88);
          if (intensity <= 0.05) continue;

          const r = maxR * intensity;
          const alpha = Math.min(0.88, 0.22 + intensity * 0.68);
          ctx.fillStyle = `rgba(0, 234, 255, ${alpha.toFixed(2)})`;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    };

    if (prefersReduced) {
      draw(2000);
      return;
    }

    const loop = (now) => {
      if (currentTheme !== 'light') {
        stopHalftoneLoop();
        return;
      }
      if (!document.hidden && now - halftoneLastFrame >= 32) {
        halftoneLastFrame = now;
        draw(now);
      }
      halftoneAnimId = requestAnimationFrame(loop);
    };

    draw(performance.now());
    halftoneAnimId = requestAnimationFrame(loop);
  }

  function applyTheme(theme) {
    currentTheme = theme === 'light' ? 'light' : 'dark';
    document.body.setAttribute('data-theme', currentTheme);
    try {
      localStorage.setItem(THEME_KEY, currentTheme);
    } catch {
      // abaikan
    }
    const btn = document.getElementById('btnThemeToggle');
    if (btn) {
      btn.textContent = currentTheme === 'light' ? '🌙 Gelap' : '☀️ Terang';
      btn.title = currentTheme === 'light' ? 'Kembali ke tema gelap' : 'Ganti ke tema terang halftone';
    }
    if (currentTheme === 'light') {
      startHalftoneLoop();
    } else {
      stopHalftoneLoop();
    }
  }

  function updateDriveModeButton(hasDriveVideo) {
    const btn = document.getElementById('btnDriveModeToggle');
    if (!btn) return;
    btn.hidden = !hasDriveVideo;
    btn.textContent =
      drivePlayMode === 'poster' ? 'Mode Drive: Poster' : 'Mode Drive: Embed';
  }

  function getDeviceId() {
    let id = localStorage.getItem(DEV_ID_KEY);
    if (!id || id.length < 6) {
      id = typeof crypto !== 'undefined' && crypto.randomUUID
        ? `dev-${crypto.randomUUID()}`
        : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
      localStorage.setItem(DEV_ID_KEY, id);
    }
    return id;
  }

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

  function getMediaList(state) {
    if (!state || typeof state !== 'object') return [];
    if (Array.isArray(state.videos) && state.videos.length > 0) return state.videos;
    if (Array.isArray(state.candidates) && state.candidates.length > 0) return state.candidates;
    return Array.isArray(state.videos) ? state.videos : [];
  }

  function getViewState() {
    if (isAdminLoggedIn()) {
      const rawVideos = getMediaList(adminState);
      const totalVotes = rawVideos.reduce((sum, v) => sum + (Number(v?.votes) || 0), 0);
      return {
        isAdminPreview: true,
        activeSession: adminState.activeSession || 'final_top5_2026',
        activeSessionLabel: adminState.activeSessionLabel || 'Final Top 5',
        isOpen: Boolean(adminState.isOpen),
        videosHidden: Boolean(adminState.videosHidden),
        showQuickCount: Boolean(adminState.showQuickCount),
        showWinnerReveal: Boolean(adminState.showWinnerReveal),
        countdownSeconds: Number(adminState.countdownSeconds || 5),
        countdownStartedAt: adminState.countdownStartedAt || null,
        openAt: adminState.openAt || null,
        totalVotes,
        videos: rawVideos,
        hasVoted: Boolean(publicState?.hasVoted),
        votedForTitle: publicState?.votedForTitle || null,
      };
    }
    return publicState;
  }

  function getVideoLabel(v, idx) {
    if (!v || typeof v !== 'object') return '';
    if (Object.prototype.hasOwnProperty.call(v, 'label')) {
      return String(v.label ?? '').trim();
    }
    return `VIDEO #${idx + 1}`;
  }

  function getVideoDisplayName(v, idx) {
    if (!v || typeof v !== 'object') return `Video #${idx + 1}`;
    const title = String(v.title ?? '').trim();
    const label = getVideoLabel(v, idx);
    const team = String(v.team ?? '').trim();
    return title || label || team || `Video #${idx + 1}`;
  }

  function buildMediaMap(state) {
    const map = {};
    const addItems = (arr) => {
      if (!Array.isArray(arr)) return;
      arr.forEach((item, idx) => {
        if (!item || typeof item !== 'object') return;
        const id = String(item.id || `vid-${idx + 1}`);
        const title = getVideoDisplayName(item, idx);
        const num = String(idx + 1).padStart(2, '0');
        if (!map[id]) {
          map[id] = { id, title, label: `#${num} ${title}` };
        }
      });
    };
    addItems(state?.videos);
    addItems(state?.candidates);
    return map;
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

  function extractUnifiedLogs(state) {
    const mediaMap = buildMediaMap(state);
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
    const auditArr = Array.isArray(state?.auditLog) ? state.auditLog : [];
    const matchedVoterKeys = new Set();
    const rows = [];

    const inferRole = (rawRole, unit) => {
      const r = String(rawRole || '').trim();
      if (r) return r;
      return isVipVoter('', unit) ? 'VIP' : 'Peserta';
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

    auditArr.forEach((entry, idx) => {
      if (!entry || typeof entry !== 'object') return;
      const devId = String(entry.devId || entry.deviceId || '').trim();
      const videoId = String(entry.videoId || entry.candidateId || '').trim();
      const epoch = parseEpoch(entry.at ?? entry.timestamp ?? entry.time ?? entry.ts);
      const matched = findMatchingVoter(devId, videoId, entry.voterKey, epoch);
      if (matched) matchedVoterKeys.add(matched[0]);
      const fb = matched ? matched[1] : {};

      const finalVideoId = videoId || String(fb.videoId || fb.candidateId || '').trim();
      const finalName = String(entry.name || entry.nama || fb.name || '-').trim();
      const finalUnit = String(entry.unit || entry.divisi || fb.unit || '-').trim();
      const finalRole = inferRole(entry.role || fb.role, finalUnit);
      const vip = isVipVoter(finalRole, finalUnit);
      const maxReset = vip ? 3 : 1;
      const usedReset = Number(resetCounts[buildVoterIdKey(finalName, finalUnit)] || 0);
      const rawTime = entry.at ?? entry.timestamp ?? entry.time ?? entry.ts ?? fb.at ?? fb.timestamp ?? fb.ts ?? 0;

      rows.push({
        source: 'auditLog',
        voteId: String(entry.id || ''),
        voterKey: matched ? matched[0] : '',
        rowKey: String(entry.id || `log-${idx}`),
        name: finalName,
        role: finalRole,
        isVip: vip,
        maxReset,
        usedReset,
        resetLeft: Math.max(0, maxReset - usedReset),
        unit: finalUnit,
        videoId: finalVideoId,
        videoTitle:
          (finalVideoId && mediaMap[finalVideoId]?.title) ||
          String(entry.videoTitle || entry.choice || fb.videoTitle || finalVideoId || '-'),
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

    voterEntries.forEach(([entryKey, info]) => {
      if (matchedVoterKeys.has(entryKey)) return;
      const devId = String(info.devId || entryKey.split('#')[0] || entryKey).trim();
      const videoId = String(info.videoId || info.candidateId || '').trim();
      const name = String(info.name || info.nama || '-').trim();
      const unit = String(info.unit || info.divisi || '-').trim();
      const role = inferRole(info.role, unit);
      const vip = isVipVoter(role, unit);
      const maxReset = vip ? 3 : 1;
      const usedReset = Number(resetCounts[buildVoterIdKey(name, unit)] || 0);
      const rawTime = info.at ?? info.timestamp ?? info.time ?? info.ts ?? 0;

      rows.push({
        source: 'voters',
        voteId: '',
        voterKey: entryKey,
        rowKey: entryKey,
        name,
        role,
        isVip: vip,
        maxReset,
        usedReset,
        resetLeft: Math.max(0, maxReset - usedReset),
        unit,
        videoId,
        videoTitle:
          (videoId && mediaMap[videoId]?.title) ||
          String(info.videoTitle || info.choice || videoId || '-'),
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

    rows.sort((a, b) => b.epoch - a.epoch);
    return rows;
  }

  function clearAdminStorage() {
    try {
      sessionStorage.removeItem(ADMIN_PIN_KEY);
      sessionStorage.removeItem(AUDIT_PIN_KEY);
    } catch {
      // abaikan
    }
  }

  function saveAdminStorage(pin) {
    try {
      sessionStorage.setItem(ADMIN_PIN_KEY, pin);
      sessionStorage.setItem(AUDIT_PIN_KEY, pin);
    } catch {
      // abaikan
    }
  }

  function showToast(message) {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3400);
  }

  function refreshAllViews() {
    syncAdminNavVisibility();
    const viewState = getViewState();
    if (!viewState) return;
    renderHeader(viewState);
    renderVoteTab(viewState);
    renderQuickCountTab(viewState);
    renderWinnersTab(viewState);
  }

  function switchTab(tabName) {
    activeTab = tabName;
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${tabName}`);
    });
    const dock = document.getElementById('submitDock');
    const viewState = getViewState();
    if (dock) {
      dock.hidden =
        tabName !== 'vote' ||
        !viewState?.isOpen ||
        Boolean(viewState?.videosHidden) ||
        Boolean(viewState?.hasVoted) ||
        Boolean(viewState?.isAdminPreview);
    }
    // Sinkronisasi instan begitu tab dibuka
    fetchPublicState().catch(() => {});
    if (tabName === 'admin' && adminPin) {
      fetchAdminState().catch(() => {});
    }
  }

  // ===== MODE PROYEKTOR (FULLSCREEN + HEAD BAR & NAVIGASI TETAP TAMPIL) =====
  function isFullscreenActive() {
    return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
  }

  function syncProjectorUi(active) {
    document.body.classList.toggle('projector-mode', active);
    const projBtn = document.getElementById('btnProjector');
    if (projBtn) {
      projBtn.textContent = active ? '✕ Keluar Fullscreen' : 'Proyektor';
    }
  }

  async function enterProjectorMode() {
    syncProjectorUi(true);
    const root = document.documentElement;
    try {
      if (root.requestFullscreen) {
        await root.requestFullscreen();
      } else if (root.webkitRequestFullscreen) {
        root.webkitRequestFullscreen();
      }
    } catch {
      // Tetap tampil penuh dalam viewport apabila browser membatasi Fullscreen API
    }
  }

  async function exitProjectorMode() {
    try {
      if (document.fullscreenElement && document.exitFullscreen) {
        await document.exitFullscreen();
      } else if (document.webkitFullscreenElement && document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
      }
    } catch {
      // abaikan
    }
    syncProjectorUi(false);
  }

  function updateServerClockOffset(serverTimeIso) {
    if (!serverTimeIso) return;
    const serverMs = new Date(serverTimeIso).getTime();
    if (Number.isFinite(serverMs)) {
      serverOffsetMs = serverMs - Date.now();
    }
  }

  function estimatedServerNowMs() {
    return Date.now() + serverOffsetMs;
  }

  function checkCountdown(state) {
    const overlay = document.getElementById('countdownOverlay');
    const numEl = document.getElementById('countdownNumber');
    const labelEl = document.getElementById('countdownLabel');
    if (!overlay || !numEl || !labelEl) return;

    const openAtIso = state?.openAt;
    const token = state?.countdownStartedAt;
    if (!state?.isOpen || !openAtIso || !token || state?.videosHidden) {
      if (countdownTimer) {
        clearInterval(countdownTimer);
        countdownTimer = null;
      }
      overlay.hidden = true;
      return;
    }

    const openAtMs = new Date(openAtIso).getTime();
    const remainingMs = openAtMs - estimatedServerNowMs();

    if (remainingMs <= 0) {
      overlay.hidden = true;
      return;
    }

    if (lastCountdownToken === token && countdownTimer) return;
    lastCountdownToken = token;

    if (countdownTimer) clearInterval(countdownTimer);
    overlay.hidden = false;

    const tick = () => {
      const rem = openAtMs - estimatedServerNowMs();
      if (rem <= 0) {
        clearInterval(countdownTimer);
        countdownTimer = null;
        numEl.textContent = 'GO!';
        labelEl.textContent = 'Voting Resmi Dibuka!';
        setTimeout(() => {
          overlay.hidden = true;
          fetchPublicState().catch(() => {});
        }, 1000);
        return;
      }
      numEl.textContent = String(Math.ceil(rem / 1000));
      labelEl.textContent = 'Siapkan pilihan terbaikmu!';
    };

    tick();
    countdownTimer = setInterval(tick, 180);
  }

  function processLiveFeedToasts(feed) {
    if (!Array.isArray(feed)) return;
    if (!initialLoadDone) {
      feed.forEach((item) => {
        if (item.id) seenFeedIds.add(item.id);
      });
      initialLoadDone = true;
      return;
    }

    const freshItems = feed.filter((item) => item.id && !seenFeedIds.has(item.id));
    freshItems
      .reverse()
      .slice(-2)
      .forEach((item) => {
        seenFeedIds.add(item.id);
        const unitPart = item.unit ? ` (${item.unit})` : '';
        showToast(`${item.maskedName}${unitPart} baru saja memilih!`);
      });

    feed.forEach((item) => {
      if (item.id) seenFeedIds.add(item.id);
    });
  }

  function renderHeader(state) {
    document.getElementById('sessionBadge').textContent = state.activeSessionLabel || 'Sesi Voting';
    const statusPill = document.getElementById('statusBadge');
    if (state.videosHidden) {
      statusPill.textContent = 'VIDEO DIKUNCI';
      statusPill.className = 'status-pill status-closed';
    } else {
      statusPill.textContent = state.isOpen ? 'DIBUKA' : 'DITUTUP';
      statusPill.className = `status-pill ${state.isOpen ? 'status-open' : 'status-closed'}`;
    }
    document.getElementById('totalVotesBadge').textContent = `${state.totalVotes || 0} Suara`;
  }

  // Filter kartu lewat properti hidden (0ms, tanpa merusak iframe video yang sedang jalan)
  function applyVoteSearchFilter() {
    const grid = document.getElementById('videoGrid');
    if (!grid) return;
    const query = (document.getElementById('searchVideoInput')?.value || '').trim().toLowerCase();
    grid.querySelectorAll('.video-card[data-search-text]').forEach((card) => {
      card.hidden = Boolean(query) && !card.dataset.searchText.includes(query);
    });
  }

  // Update pilihan kartu secara instan (0ms, tanpa rebuild DOM / reload iframe)
  function syncSelectionUiOnly(state) {
    const grid = document.getElementById('videoGrid');
    const submitBtn = document.getElementById('btnSubmitVote');
    const selectedBanner = document.getElementById('selectedVideoBanner');
    const isAdmin = Boolean(state?.isAdminPreview);
    const videosHidden = Boolean(state?.videosHidden);
    const isCountingDown = Boolean(
      state?.isOpen && state?.openAt && new Date(state.openAt).getTime() > estimatedServerNowMs()
    );
    const canPick = Boolean(state?.isOpen && !state?.hasVoted && !isCountingDown && !videosHidden && !isAdmin);

    if (grid) {
      grid.querySelectorAll('.video-card[data-card-video-id]').forEach((card) => {
        const isSel = card.dataset.cardVideoId === selectedVideoId;
        card.classList.toggle('selected', isSel);
        const btn = card.querySelector('button[data-pick-video]');
        if (btn) {
          btn.classList.toggle('is-selected', isSel);
          btn.textContent = isSel ? 'Dipilih ✓' : 'Pilih Video Ini';
          btn.disabled = !canPick;
        }
      });
    }

    const videos = getMediaList(state);
    const pickedIdx = videos.findIndex((v) => v.id === selectedVideoId);
    const picked = pickedIdx >= 0 ? videos[pickedIdx] : null;
    if (selectedBanner) {
      selectedBanner.textContent = picked ? `Pilihan: ${getVideoDisplayName(picked, pickedIdx)}` : 'Belum ada video dipilih';
    }
    if (submitBtn) {
      submitBtn.disabled = !picked || !canPick;
    }
  }

  function buildMediaInnerHtml(embed, videoId, displayName, forceEmbed) {
    if (embed.type === 'mp4' && embed.embedUrl) {
      return `<video controls playsinline preload="metadata" src="${escapeHtml(embed.embedUrl)}"></video>`;
    }
    if (embed.type === 'youtube' && embed.embedUrl) {
      return `<iframe src="${escapeHtml(embed.embedUrl)}" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen loading="lazy" title="${escapeHtml(displayName)}"></iframe>`;
    }
    if (embed.type === 'drive' && embed.embedUrl) {
      if (forceEmbed) {
        return `<iframe src="${escapeHtml(embed.embedUrl)}" allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen loading="lazy" title="${escapeHtml(displayName)}"></iframe>`;
      }
      const thumbImg = embed.thumbnailUrl
        ? `<img class="drive-poster-img" src="${escapeHtml(embed.thumbnailUrl)}" alt="" loading="lazy" onerror="this.remove()" />`
        : '';
      return `
        <div class="drive-poster-box">
          ${thumbImg}
          <div class="drive-poster-overlay">
            <button type="button" class="btn-play-poster" data-play-drive="${escapeHtml(videoId)}">▶ Putar Video</button>
            ${
              embed.externalUrl
                ? `<a class="drive-poster-ext" href="${escapeHtml(embed.externalUrl)}" target="_blank" rel="noopener noreferrer">Atau buka di Tab Baru / App Drive ↗</a>`
                : ''
            }
          </div>
        </div>
      `;
    }
    if (embed.type === 'external' && embed.externalUrl) {
      return `<div class="video-placeholder">
        <span>Link video eksternal tersedia</span>
        <a class="btn btn-ghost btn-sm" href="${escapeHtml(embed.externalUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(embed.buttonLabel || 'Buka Link')}</a>
      </div>`;
    }
    return '<div class="video-placeholder"><span>Link video belum tersedia</span></div>';
  }

  function renderVoteTab(state) {
    const adminPreviewEl = document.getElementById('adminVotePreviewNotice');
    const hiddenByAdminNotice = document.getElementById('voterVideosHiddenNotice');
    const closedNotice = document.getElementById('voterClosedNotice');
    const countdownNotice = document.getElementById('voterCountdownNotice');
    const alreadyCard = document.getElementById('alreadyVotedCard');
    const alreadyInfo = document.getElementById('alreadyVotedInfo');
    const voterForm = document.getElementById('voterForm');
    const voteToolbar = document.getElementById('voteToolbar');
    const grid = document.getElementById('videoGrid');
    const dock = document.getElementById('submitDock');

    const isAdmin = Boolean(state.isAdminPreview);
    const videosHidden = Boolean(state.videosHidden);
    const isCountingDown = Boolean(
      state.isOpen && state.openAt && new Date(state.openAt).getTime() > estimatedServerNowMs()
    );

    if (adminPreviewEl) {
      if (isAdmin && videosHidden) {
        adminPreviewEl.textContent =
          'Mode Pratinjau Admin — Akses video sedang DITUTUP untuk pengunjung reguler (link video aman tidak dikirim ke publik).';
        adminPreviewEl.hidden = false;
      } else if (isAdmin && !state.isOpen) {
        adminPreviewEl.textContent =
          'Mode Pratinjau Admin — Voting sedang DITUTUP untuk pengunjung reguler.';
        adminPreviewEl.hidden = false;
      } else {
        adminPreviewEl.hidden = true;
      }
    }

    const videos = getMediaList(state);

    if (isAdmin) {
      if (hiddenByAdminNotice) hiddenByAdminNotice.hidden = true;
      if (closedNotice) closedNotice.hidden = true;
      if (countdownNotice) countdownNotice.hidden = true;
      if (alreadyCard) alreadyCard.hidden = true;
      if (voterForm) voterForm.hidden = false;
      if (voteToolbar) voteToolbar.hidden = false;
      if (grid) grid.hidden = false;
    } else {
      if (hiddenByAdminNotice) hiddenByAdminNotice.hidden = !videosHidden;
      if (closedNotice) closedNotice.hidden = videosHidden || state.isOpen;
      if (countdownNotice) countdownNotice.hidden = videosHidden || !isCountingDown;
      if (alreadyCard) alreadyCard.hidden = videosHidden || !state.hasVoted;
      if (voterForm) voterForm.hidden = videosHidden || state.hasVoted;
      // Sembunyikan toolbar judul saat video dikunci agar tidak ada bar kosong menggantung
      if (voteToolbar) voteToolbar.hidden = videosHidden || videos.length === 0;
      if (grid) grid.hidden = videosHidden;

      if (videosHidden) {
        if (dock) dock.hidden = true;
        selectedVideoId = null;
        if (grid) grid.innerHTML = '';
        lastVoteGridRenderKey = '';
        updateDriveModeButton(false);
        return;
      }
    }

    if (state.hasVoted && !isAdmin) {
      const cleanChoice =
        state.votedForTitle && !isRawVideoId(state.votedForTitle)
          ? state.votedForTitle
          : 'Video yang sebelumnya kamu pilih (sudah diperbarui panitia)';
      alreadyInfo.textContent = `Pilihan kamu yang tercatat: "${cleanChoice}".`;
    }

    if (dock) {
      dock.hidden =
        activeTab !== 'vote' ||
        !state.isOpen ||
        videosHidden ||
        state.hasVoted ||
        isAdmin;
    }

    const hasDrive = videos.some((v) => {
      const info = window.VideoHelpers?.getVideoEmbedInfo(v.driveUrl || v.url || '', v.driveId);
      return info?.type === 'drive';
    });
    updateDriveModeButton(hasDrive);

    if (videos.length === 0) {
      const emptyKey = 'EMPTY';
      if (lastVoteGridRenderKey !== emptyKey) {
        grid.innerHTML =
          '<div class="card empty-state">Belum ada video kandidat di sesi ini. Admin dapat mengisi dari tab Admin Panitia.</div>';
        lastVoteGridRenderKey = emptyKey;
      }
      selectedVideoId = null;
      syncSelectionUiOnly(state);
      return;
    }

    if (selectedVideoId && !videos.some((v) => v.id === selectedVideoId)) {
      selectedVideoId = null;
    }

    // Hanya rebuild DOM video saat daftar video / mode Drive berubah — klik pilih & pencarian tidak mereload iframe
    const gridKey = JSON.stringify({
      drivePlayMode,
      videos: videos.map((v, i) => [
        v.id,
        getVideoLabel(v, i),
        String(v.title ?? ''),
        String(v.team ?? ''),
        String(v.description ?? ''),
        String(v.driveUrl || v.url || ''),
        String(v.driveId || ''),
      ]),
    });

    if (gridKey !== lastVoteGridRenderKey) {
      lastVoteGridRenderKey = gridKey;
      grid.innerHTML = videos
        .map((v, idx) => {
          const rawLink = v.driveUrl || v.url || '';
          const embed = window.VideoHelpers?.getVideoEmbedInfo(rawLink, v.driveId) || {
            type: 'none',
            embedUrl: '',
            externalUrl: '',
            thumbnailUrl: '',
            buttonLabel: '',
          };
          const displayName = getVideoDisplayName(v, idx);
          const forceEmbed =
            embed.type === 'drive' && (drivePlayMode === 'embed' || activatedDriveIds.has(v.id));
          const mediaHtml = buildMediaInnerHtml(embed, v.id, displayName, forceEmbed);

          const labelText = getVideoLabel(v, idx);
          const titleText = String(v.title ?? '').trim();
          const teamText = String(v.team ?? '').trim();
          const descText = String(v.description ?? '').trim();
          const shortCornerLabel =
            embed.type === 'youtube' ? 'YT ↗' : embed.type === 'drive' ? 'Drive ↗' : 'Link ↗';
          const searchText = `${labelText} ${titleText} ${teamText} ${descText}`.toLowerCase();

          return `
            <article class="video-card" data-card-video-id="${escapeHtml(v.id)}" data-search-text="${escapeHtml(searchText)}">
              <div class="video-card-head">
                <div class="video-card-meta">
                  ${labelText ? `<div class="video-num">${escapeHtml(labelText)}</div>` : ''}
                  ${titleText ? `<h3 class="video-title">${escapeHtml(titleText)}</h3>` : ''}
                  ${teamText ? `<div class="video-team">${escapeHtml(teamText)}</div>` : ''}
                  ${descText ? `<div class="video-desc">${escapeHtml(descText)}</div>` : ''}
                </div>
                ${
                  embed.externalUrl
                    ? `<a class="drive-corner-link" href="${escapeHtml(embed.externalUrl)}" target="_blank" rel="noopener noreferrer" title="Buka video di tab baru">${shortCornerLabel}</a>`
                    : ''
                }
              </div>
              <div class="video-frame-wrap" data-frame-for="${escapeHtml(v.id)}">${mediaHtml}</div>
              ${
                embed.type === 'drive' && forceEmbed && embed.externalUrl
                  ? `<div class="drive-login-tip" data-tip-for="${escapeHtml(v.id)}">
                      <span>Minta login Google?</span>
                      <a href="${escapeHtml(embed.externalUrl)}" target="_blank" rel="noopener noreferrer">Buka di Tab / App Drive ↗</a>
                    </div>`
                  : ''
              }
              <div class="video-pick-center">
                <button type="button" class="btn btn-sm btn-pick" data-pick-video="${escapeHtml(v.id)}">Pilih Video Ini</button>
              </div>
            </article>
          `;
        })
        .join('');
    }

    syncSelectionUiOnly(state);
    applyVoteSearchFilter();
  }

  function renderQuickCountTab(state) {
    const hiddenNotice = document.getElementById('qcHiddenNotice');
    const content = document.getElementById('qcContent');
    const adminPreviewEl = document.getElementById('qcAdminPreviewNotice');
    const isAdmin = Boolean(state.isAdminPreview);
    const isVisible = Boolean(state.showQuickCount) || isAdmin;

    hiddenNotice.hidden = isVisible;
    content.hidden = !isVisible;
    if (adminPreviewEl) adminPreviewEl.hidden = !(isAdmin && !state.showQuickCount);
    if (!isVisible) return;

    document.getElementById('qcSessionLabel').textContent = `Live Quick Count — ${state.activeSessionLabel || ''}`;
    document.getElementById('qcTotalVotes').textContent = `${state.totalVotes || 0} Suara`;

    const videos = [...getMediaList(state)]
      .map((v, idx) => ({ v, origIdx: idx }))
      .sort((a, b) => Number(b.v.votes || 0) - Number(a.v.votes || 0));
    const total = Number(state.totalVotes || 0);
    const listEl = document.getElementById('qcList');

    if (videos.length === 0) {
      listEl.innerHTML = '<div class="card empty-state">Belum ada kandidat video.</div>';
      return;
    }

    listEl.innerHTML = videos
      .map(({ v, origIdx }, idx) => {
        const score = Number(v.votes || 0);
        const pct = total > 0 ? ((score / total) * 100).toFixed(1) : '0.0';
        return `
          <div class="qc-item">
            <div class="qc-item-top">
              <div><span class="qc-rank">#${idx + 1}</span> ${escapeHtml(getVideoDisplayName(v, origIdx))} <small class="muted-text">${escapeHtml(v.team || '')}</small></div>
              <div>${score} suara (${pct}%)</div>
            </div>
            <div class="qc-bar-track">
              <div class="qc-bar-fill" style="width:${pct}%"></div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // ===== ANIMASI KONFETI & REVEAL JUARA =====
  function launchConfetti(intensity = 140, durationMs = 3600) {
    const canvas = document.getElementById('confettiCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;

    const colors = ['#c8ff00', '#00e5ff', '#8582ff', '#22c55e', '#ffd166', '#ff3fa4'];
    confettiParticles = Array.from({ length: intensity }, () => ({
      x: Math.random() * canvas.width,
      y: -20 - Math.random() * canvas.height * 0.4,
      w: 6 + Math.random() * 8,
      h: 4 + Math.random() * 8,
      color: colors[Math.floor(Math.random() * colors.length)],
      vx: -3 + Math.random() * 6,
      vy: 3 + Math.random() * 5,
      rot: Math.random() * Math.PI * 2,
      vRot: -0.15 + Math.random() * 0.3,
    }));

    const startTime = performance.now();
    if (confettiAnimId) cancelAnimationFrame(confettiAnimId);

    const frame = (now) => {
      const elapsed = now - startTime;
      ctx.clearRect(0, 0, canvas.width, canvas.height);

      const alpha = elapsed > durationMs - 800 ? Math.max(0, (durationMs - elapsed) / 800) : 1;
      ctx.globalAlpha = alpha;

      confettiParticles.forEach((p) => {
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vRot;
        p.vy += 0.04;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      });

      ctx.globalAlpha = 1;
      if (elapsed < durationMs) {
        confettiAnimId = requestAnimationFrame(frame);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        confettiAnimId = null;
      }
    };

    confettiAnimId = requestAnimationFrame(frame);
  }

  function animateScoreCounter(el, targetScore) {
    if (!el || !Number.isFinite(targetScore) || targetScore <= 0) {
      if (el) el.textContent = String(targetScore || 0);
      return;
    }
    const duration = 900;
    const start = performance.now();
    const tick = (now) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      el.textContent = String(Math.round(eased * targetScore));
      if (progress < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function updateRevealNextButtonLabel(rankedLen, isBestVideo) {
    const btn = document.getElementById('btnRevealNext');
    if (!btn) return;
    if (isBestVideo) {
      btn.textContent = revealStep >= 1 ? 'Best Video Terbuka!' : 'Buka Best Video!';
      btn.disabled = revealStep >= 1 || isRevealing;
      return;
    }
    const topCount = Math.min(3, rankedLen);
    if (topCount === 0) {
      btn.textContent = 'Belum Ada Data';
      btn.disabled = true;
      return;
    }
    if (revealStep >= topCount) {
      btn.textContent = 'Semua Podium Terbuka!';
      btn.disabled = true;
      return;
    }
    const nextRank = topCount - revealStep;
    btn.textContent = `Buka Juara ${nextRank}`;
    btn.disabled = isRevealing;
  }

  function runRevealSuspense(tagText, onDone) {
    const overlay = document.getElementById('revealSuspenseOverlay');
    const tagEl = document.getElementById('revealSuspenseTag');
    const textEl = document.getElementById('revealSuspenseText');
    if (!overlay || !tagEl || !textEl) {
      onDone();
      return;
    }

    isRevealing = true;
    const btn = document.getElementById('btnRevealNext');
    if (btn) btn.disabled = true;

    const steps = ['3', '2', '1', '🎉'];
    let idx = 0;
    tagEl.textContent = tagText;
    textEl.textContent = steps[0];
    overlay.hidden = false;

    if (suspenseTimer) clearInterval(suspenseTimer);
    suspenseTimer = setInterval(() => {
      idx += 1;
      if (idx >= steps.length) {
        clearInterval(suspenseTimer);
        suspenseTimer = null;
        overlay.hidden = true;
        isRevealing = false;
        onDone();
        return;
      }
      textEl.textContent = steps[idx];
    }, 450);
  }

  function renderWinnersTab(state) {
    const hiddenNotice = document.getElementById('winnersHiddenNotice');
    const content = document.getElementById('winnersContent');
    const adminPreviewEl = document.getElementById('winnersAdminPreviewNotice');
    const isAdmin = Boolean(state.isAdminPreview);
    const isVisible = Boolean(state.showWinnerReveal) || isAdmin;

    hiddenNotice.hidden = isVisible;
    content.hidden = !isVisible;
    if (adminPreviewEl) adminPreviewEl.hidden = !(isAdmin && !state.showWinnerReveal);
    if (!isVisible) return;

    const sessionKeyNow = String(state.activeSession || '');
    if (lastWinnersSession && lastWinnersSession !== sessionKeyNow) {
      revealStep = 0;
      revealedRanks.clear();
      newlyRevealedRank = null;
    }
    lastWinnersSession = sessionKeyNow;

    const isBestVideo = sessionKeyNow.toLowerCase().includes('best_video');
    document.getElementById('winnersSessionLabel').textContent = isBestVideo
      ? 'Pengumuman Best Video'
      : `Podium Pemenang — ${state.activeSessionLabel || ''}`;

    const ranked = [...getMediaList(state)]
      .map((v, origIdx) => ({ v, origIdx }))
      .sort((a, b) => Number(b.v.votes || 0) - Number(a.v.votes || 0));
    const total = Number(state.totalVotes || 0);
    const podiumEl = document.getElementById('podiumContainer');

    const topCount = isBestVideo ? Math.min(1, ranked.length) : Math.min(3, ranked.length);
    const orderIdx = isBestVideo
      ? [0]
      : topCount === 3
      ? [1, 0, 2]
      : Array.from({ length: topCount }, (_, i) => i);

    const freshRank = newlyRevealedRank;
    newlyRevealedRank = null;

    podiumEl.innerHTML = orderIdx
      .map((idx) => {
        const entry = ranked[idx];
        if (!entry) return '';
        const { v: item, origIdx } = entry;
        const rankNum = idx + 1;
        const isShown = isBestVideo
          ? revealStep >= 1
          : revealStep >= topCount + 1 - rankNum;
        if (isShown) revealedRanks.add(rankNum);
        const justNow = isShown && freshRank === rankNum;

        const badgeLabel = isBestVideo
          ? '🏆 BEST VIDEO'
          : rankNum === 1
          ? '🥇 JUARA 1'
          : rankNum === 2
          ? '🥈 JUARA 2'
          : '🥉 JUARA 3';
        const score = Number(item.votes || 0);
        const pct = total > 0 ? ((score / total) * 100).toFixed(1) : '0.0';
        const dispTitle = getVideoDisplayName(item, origIdx);

        return `
          <div class="podium-card podium-${rankNum} ${isShown ? 'revealed' : 'masked'} ${justNow ? 'just-revealed' : ''}" data-podium-rank="${rankNum}">
            <div class="podium-badge">${badgeLabel}</div>
            <h3 class="video-title">${isShown ? escapeHtml(dispTitle) : '???'}</h3>
            <div class="video-team">${isShown ? escapeHtml(item.team || '-') : 'Menunggu dibuka...'}</div>
            <div class="podium-score" data-target-score="${score}">${isShown ? score : '—'}</div>
            <div class="muted-text">${isShown ? `${pct}% suara` : 'Terkunci'}</div>
          </div>
        `;
      })
      .join('');

    if (freshRank !== null) {
      const scoreEl = podiumEl.querySelector(`[data-podium-rank="${freshRank}"] .podium-score`);
      if (scoreEl) animateScoreCounter(scoreEl, Number(scoreEl.dataset.targetScore || 0));
    }

    const tbody = document.getElementById('winnersRankingBody');
    tbody.innerHTML = ranked
      .map(({ v: item, origIdx }, idx) => {
        const rankNum = idx + 1;
        const score = Number(item.votes || 0);
        const pct = total > 0 ? ((score / total) * 100).toFixed(1) : '0.0';
        const isHiddenRow =
          rankNum <= topCount &&
          !(isBestVideo ? revealStep >= 1 : revealStep >= topCount + 1 - rankNum);
        return `
          <tr>
            <td>#${rankNum}</td>
            <td>${isHiddenRow ? '<em>Menunggu reveal...</em>' : escapeHtml(getVideoDisplayName(item, origIdx))}</td>
            <td>${isHiddenRow ? '-' : escapeHtml(item.team || '-')}</td>
            <td class="text-right">${isHiddenRow ? '-' : score}</td>
            <td class="text-right">${isHiddenRow ? '-' : `${pct}%`}</td>
          </tr>
        `;
      })
      .join('');

    updateRevealNextButtonLabel(ranked.length, isBestVideo);
  }

  function renderAdminDashboard() {
    const loginBox = document.getElementById('adminLoginBox');
    const dashboard = document.getElementById('adminDashboard');
    const isLoggedIn = isAdminLoggedIn();

    loginBox.hidden = isLoggedIn;
    dashboard.hidden = !isLoggedIn;
    syncAdminNavVisibility();
    if (!isLoggedIn) return;

    const videos = getMediaList(adminState);
    const totalVotes = videos.reduce((sum, v) => sum + Number(v.votes || 0), 0);
    const logs = extractUnifiedLogs(adminState);
    const videosHidden = Boolean(adminState.videosHidden);

    document.getElementById('adminStatusSummary').textContent =
      `Sesi: ${adminState.activeSessionLabel} (${adminState.activeSession}) • Voting: ${adminState.isOpen ? 'DIBUKA' : 'DITUTUP'} • ` +
      `Akses Video: ${videosHidden ? 'DITUTUP ADMIN' : 'DIBUKA'} • Quick Count: ${adminState.showQuickCount ? 'TAMPIL' : 'TERSEMBUNYI'} • ` +
      `Pemenang: ${adminState.showWinnerReveal ? 'TAMPIL' : 'TERSEMBUNYI'} • ${videos.length} video • ${totalVotes} suara • ${logs.length} log`;

    document.getElementById('btnToggleOpen').textContent = adminState.isOpen ? 'Tutup Voting' : 'Buka Voting Langsung';
    const btnVideosHidden = document.getElementById('btnToggleVideosHidden');
    if (btnVideosHidden) {
      btnVideosHidden.textContent = videosHidden
        ? 'Buka Akses Video oleh Admin'
        : 'Tutup Akses Video oleh Admin';
      btnVideosHidden.classList.toggle('is-active-lock', videosHidden);
    }
    document.getElementById('btnToggleQc').textContent = adminState.showQuickCount ? 'Sembunyikan Quick Count' : 'Tampilkan Quick Count';
    document.getElementById('btnToggleWinners').textContent = adminState.showWinnerReveal ? 'Sembunyikan Pemenang' : 'Tampilkan Pemenang';

    const keyInput = document.getElementById('adminSessionKeyInput');
    const labelInput = document.getElementById('adminSessionLabelInput');
    if (document.activeElement !== keyInput) keyInput.value = adminState.activeSession || '';
    if (document.activeElement !== labelInput) labelInput.value = adminState.activeSessionLabel || '';

    document.getElementById('adminVideoCount').textContent = String(videos.length);

    renderAdminVideoList();
    renderAuditVideoFilter(videos);
    renderLiveAuditLog();
  }

  function renderAdminVideoList() {
    const container = document.getElementById('adminVideoList');
    if (!container || !adminState) return;
    if (isDraggingAdminVideo) return;

    const videos = getMediaList(adminState);
    const sig = JSON.stringify(
      videos.map((v, i) => [v.id, getVideoLabel(v, i), v.title, v.team, v.description, v.driveUrl || v.url, v.votes])
    );
    if (sig === lastAdminVideoSig && container.children.length > 0) return;
    lastAdminVideoSig = sig;

    if (videos.length === 0) {
      container.innerHTML = '<div class="empty-state">Belum ada video kandidat. Tambahkan dari form di atas.</div>';
      return;
    }

    container.innerHTML = videos
      .map((v, idx) => {
        const labelText = getVideoLabel(v, idx);
        const titleText = String(v.title ?? '').trim();
        const teamText = String(v.team ?? '').trim();
        const descText = String(v.description ?? '').trim();
        const rawLink = v.driveUrl || v.url || '';
        const hasLink = Boolean(String(rawLink || v.driveId || '').trim());
        const votes = Number(v.votes || 0);

        const displayHeading = titleText || labelText || `(Tanpa Judul #${idx + 1})`;
        const subParts = [];
        if (labelText) subParts.push(`Label: ${labelText}`);
        if (teamText) subParts.push(teamText);
        if (descText) subParts.push(descText);
        if (!hasLink) subParts.push('⚠️ Link belum diisi');

        return `
          <div class="admin-video-row" draggable="true" data-video-row-id="${escapeHtml(v.id)}">
            <div class="admin-video-left">
              <span class="drag-handle" title="Geser untuk mengubah urutan">⋮⋮</span>
              <span class="admin-order-num">#${idx + 1}</span>
              <div class="admin-video-info">
                <div class="admin-video-title-line">${escapeHtml(displayHeading)}</div>
                <div class="admin-video-sub">
                  ${escapeHtml(subParts.join(' • ') || 'Tanpa keterangan')} • <span class="admin-video-votes">${votes} Suara</span>
                </div>
              </div>
            </div>
            <div class="admin-video-actions">
              <button type="button" class="btn btn-ghost btn-sm btn-move-mini" data-move-video="up" data-video-id="${escapeHtml(v.id)}" ${idx === 0 ? 'disabled' : ''} title="Naikkan posisi">▲</button>
              <button type="button" class="btn btn-ghost btn-sm btn-move-mini" data-move-video="down" data-video-id="${escapeHtml(v.id)}" ${idx === videos.length - 1 ? 'disabled' : ''} title="Turunkan posisi">▼</button>
              <button type="button" class="btn btn-ghost btn-sm" data-edit-video="${escapeHtml(v.id)}">Edit</button>
              <button type="button" class="btn btn-danger btn-sm" data-delete-video="${escapeHtml(v.id)}">Hapus</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  async function saveReorderedIds(orderedIds) {
    if (!adminState) return;
    const prevSnapshot = JSON.parse(JSON.stringify(adminState));

    // Optimistic reorder: UI langsung pindah dalam 0ms tanpa menunggu server
    const current = getMediaList(adminState);
    const byId = new Map(current.map((v) => [String(v.id), v]));
    const nextVideos = orderedIds.map((id) => byId.get(id)).filter(Boolean);
    adminState = {
      ...adminState,
      videos: isAutoRenumberEnabled() ? renumberAutoLabelsLocal(nextVideos) : nextVideos,
    };
    lastAdminVideoSig = '';
    renderAdminVideoList();
    refreshAllViews();

    try {
      await adminMutate('reorder_videos', {
        orderedIds,
        autoRenumberLabels: isAutoRenumberEnabled(),
      });
      showToast('Urutan video diperbarui!');
    } catch (err) {
      adminState = prevSnapshot;
      lastAdminVideoSig = '';
      renderAdminDashboard();
      refreshAllViews();
      showToast(`Gagal mengubah urutan: ${err.message}`);
    }
  }

  let lastAuditVideoSig = '';
  function renderAuditVideoFilter(videos) {
    const select = document.getElementById('auditVideoFilter');
    if (!select) return;
    const sig = videos.map((v, i) => `${v.id}:${getVideoDisplayName(v, i)}`).join('|');
    if (sig === lastAuditVideoSig) return;
    const prev = select.value || 'ALL';
    select.innerHTML = [
      '<option value="ALL">Semua Video Kandidat</option>',
      ...videos.map((v, i) => `<option value="${escapeHtml(v.id)}">#${String(i + 1).padStart(2, '0')} — ${escapeHtml(getVideoDisplayName(v, i))}</option>`),
    ].join('');
    select.value = videos.some((v) => v.id === prev) ? prev : 'ALL';
    lastAuditVideoSig = sig;
  }

  function renderLiveAuditLog() {
    const tbody = document.getElementById('liveAuditBody');
    const countEl = document.getElementById('liveAuditCount');
    if (!tbody || !adminState) return;

    const q = (document.getElementById('auditSearchInput')?.value || '').trim().toLowerCase();
    const selectedVideo = document.getElementById('auditVideoFilter')?.value || 'ALL';
    const allLogs = extractUnifiedLogs(adminState);
    const filtered = allLogs.filter((a) => {
      const okVid = selectedVideo === 'ALL' || a.videoId === selectedVideo;
      const okQ =
        !q ||
        `${a.name} ${a.role} ${a.unit} ${a.videoTitle} ${a.videoLabel} ${a.deviceInfo} ${a.devId} ${a.ip}`
          .toLowerCase()
          .includes(q);
      return okVid && okQ;
    });

    if (countEl) {
      countEl.textContent = `Menampilkan ${filtered.length} dari ${allLogs.length} bukti suara (lengkap Role/VIP, Waktu WIB, Perangkat & IP Address).`;
    }

    if (filtered.length === 0) {
      tbody.innerHTML =
        `<tr><td colspan="10" class="text-center muted-text">${allLogs.length === 0 ? 'Belum ada suara pada sesi aktif ini.' : 'Tidak ada data yang cocok dengan filter / pencarian.'}</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((a, idx) => {
        const roleHtml = a.isVip
          ? '<span class="bk-badge bk-badge-auto" style="margin-left:0;">👑 VIP</span>'
          : `<span class="muted-text">${escapeHtml(a.role || 'Peserta')}</span>`;
        const shortDev = a.devId.length > 12 ? `${a.devId.slice(0, 12)}…` : a.devId;
        const payloadAttrs =
          `data-vote-id="${escapeHtml(a.voteId)}" ` +
          `data-voter-key="${escapeHtml(a.voterKey)}" ` +
          `data-video-id="${escapeHtml(a.videoId)}" ` +
          `data-dev-id="${escapeHtml(a.devId)}" ` +
          `data-name="${escapeHtml(a.name)}" ` +
          `data-unit="${escapeHtml(a.unit)}" ` +
          `data-role="${escapeHtml(a.role)}"`;

        return `
          <tr>
            <td>${idx + 1}</td>
            <td><strong>${escapeHtml(a.name)}</strong></td>
            <td>${roleHtml}</td>
            <td>${escapeHtml(a.unit)}</td>
            <td>${escapeHtml(a.videoLabel)}</td>
            <td><small>${escapeHtml(formatDateTime(a.rawTime))}</small></td>
            <td><small class="muted-text">${escapeHtml(a.deviceInfo)}</small></td>
            <td><small class="muted-text" title="${escapeHtml(a.devId)}">${escapeHtml(shortDev)}</small></td>
            <td><small><code>${escapeHtml(a.ip)}</code></small></td>
            <td>
              <div class="audit-action-stack">
                <button type="button" class="btn btn-danger btn-sm" data-audit-action="void" ${payloadAttrs}>Anulir</button>
                <button type="button" class="btn btn-gold btn-sm" data-audit-action="reset" ${payloadAttrs} ${a.resetLeft <= 0 ? 'disabled' : ''}>Reset (${a.resetLeft}/${a.maxReset}x)</button>
              </div>
            </td>
          </tr>`;
      })
      .join('');
  }

  function openVideoEditModal(videoId) {
    const videos = getMediaList(adminState);
    const idx = videos.findIndex((v) => String(v.id) === String(videoId));
    if (idx === -1) return;
    const v = videos[idx];

    document.getElementById('editVideoId').value = v.id;
    document.getElementById('editVideoLabel').value = getVideoLabel(v, idx);
    document.getElementById('editVideoTitle').value = String(v.title ?? '');
    document.getElementById('editVideoTeam').value = String(v.team ?? '');
    document.getElementById('editVideoDesc').value = String(v.description ?? '');
    document.getElementById('editVideoUrl').value = String(v.driveUrl || v.url || v.driveId || '');
    document.getElementById('videoEditModal').hidden = false;
  }

  function closeVideoEditModal() {
    const modal = document.getElementById('videoEditModal');
    if (modal) modal.hidden = true;
  }

  async function fetchPublicState() {
    if (isFetchingPublic) return;
    isFetchingPublic = true;
    try {
      const devId = getDeviceId();
      const res = await fetch(`/api/vote?devId=${encodeURIComponent(devId)}`, { cache: 'no-store' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Gagal memuat status voting (HTTP ${res.status}).`);
      }

      updateServerClockOffset(data.serverTime);
      publicState = data;
      refreshAllViews();
      checkCountdown(data);
      processLiveFeedToasts(data.recentFeed);
    } finally {
      isFetchingPublic = false;
    }
  }

  async function fetchAdminState() {
    if (!adminPin || isFetchingAdmin) return;
    isFetchingAdmin = true;
    try {
      const res = await fetch('/api/vote?admin=1', {
        headers: { 'x-admin-pin': adminPin },
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        if (res.status === 401) {
          adminPin = '';
          adminState = null;
          clearAdminStorage();
          renderAdminDashboard();
          refreshAllViews();
        }
        throw new Error(data.error || `Gagal memuat panel admin (HTTP ${res.status}).`);
      }
      adminState = data.state;
      renderAdminDashboard();
      refreshAllViews();
    } finally {
      isFetchingAdmin = false;
    }
  }

  async function adminMutate(subAction, payload = {}) {
    if (!adminPin) throw new Error('PIN Admin belum diisi. Silakan keluar lalu login ulang.');
    const res = await fetch('/api/vote', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-pin': adminPin,
      },
      body: JSON.stringify({ action: 'admin_mutate', subAction, payload }),
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      if (res.status === 401) {
        adminPin = '';
        adminState = null;
        clearAdminStorage();
        renderAdminDashboard();
        refreshAllViews();
        const msgEl = document.getElementById('adminLoginMsg');
        if (msgEl) msgEl.textContent = data.error || 'Sesi PIN Admin tidak valid. Silakan login ulang.';
      }
      throw new Error(data.error || `Gagal memperbarui state admin (HTTP ${res.status}).`);
    }
    adminState = data.state;
    renderAdminDashboard();
    refreshAllViews();
    broadcastSync(subAction);
    // Sinkronkan public state di latar belakang tanpa memblokir respons UI
    fetchPublicState().catch(() => {});
    return data;
  }

  // Helper update cepat untuk toggle Admin (langsung berubah 0ms!)
  async function optimisticToggle(patch, subAction, payload, successMsg) {
    if (!adminState) return;
    const prevSnapshot = JSON.parse(JSON.stringify(adminState));
    adminState = { ...adminState, ...patch };
    renderAdminDashboard();
    refreshAllViews();
    try {
      await adminMutate(subAction, payload);
      if (successMsg) showToast(successMsg);
    } catch (err) {
      adminState = prevSnapshot;
      renderAdminDashboard();
      refreshAllViews();
      showToast(err.message);
    }
  }

  async function submitVote() {
    const name = document.getElementById('voterName').value.trim();
    const unit = document.getElementById('voterUnit').value.trim();
    if (name.length < 2) {
      showToast('Masukkan Nama Lengkap minimal 2 karakter.');
      document.getElementById('voterName')?.focus();
      return;
    }
    if (!unit) {
      showToast('Masukkan Unit / Bagian / Jabatan.');
      document.getElementById('voterUnit')?.focus();
      return;
    }
    if (!selectedVideoId) {
      showToast('Pilih salah satu video terlebih dahulu.');
      return;
    }

    const videos = getMediaList(getViewState());
    const pickedIdx = videos.findIndex((v) => v.id === selectedVideoId);
    const pickedLabel = pickedIdx >= 0 ? getVideoDisplayName(videos[pickedIdx], pickedIdx) : 'Video';
    if (!confirm(`Kirim 1 hak suara kamu untuk:\n"${pickedLabel}"\n\nSuara tidak bisa diubah setelah dikirim.`)) {
      return;
    }

    const btn = document.getElementById('btnSubmitVote');
    btn.disabled = true;
    btn.textContent = 'Mengirim...';

    try {
      const res = await fetch('/api/vote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'vote',
          name,
          unit,
          videoId: selectedVideoId,
          devId: getDeviceId(),
        }),
        cache: 'no-store',
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Gagal mengirim suara.');
      }
      showToast('Suara kamu berhasil dicatat!');
      selectedVideoId = null;
      broadcastSync('vote_cast');
      await fetchPublicState();
    } catch (err) {
      showToast(err.message);
    } finally {
      btn.textContent = 'Kirim Suara';
      const viewState = getViewState();
      if (viewState) syncSelectionUiOnly(viewState);
    }
  }

  function exportLiveCsv() {
    if (!adminState) return;
    const videos = [...getMediaList(adminState)]
      .map((v, idx) => ({ v, origIdx: idx }))
      .sort((a, b) => Number(b.v.votes || 0) - Number(a.v.votes || 0));
    const logs = extractUnifiedLogs(adminState);
    const lines = [
      ['SESI AKTIF', adminState.activeSessionLabel, adminState.activeSession, formatDateTime(Date.now())].map(csvCell).join(','),
      '',
      ['RANK', 'VIDEO', 'TIM / UNIT', 'TOTAL SUARA'].map(csvCell).join(','),
      ...videos.map(({ v, origIdx }, i) => [i + 1, getVideoDisplayName(v, origIdx), v.team || '-', Number(v.votes || 0)].map(csvCell).join(',')),
      '',
      ['NO', 'WAKTU_WIB', 'NAMA', 'ROLE', 'UNIT', 'PILIHAN_VIDEO', 'PERANGKAT_OS', 'DEVICE_ID', 'IP_ADDRESS', 'SUMBER_DATA'].map(csvCell).join(','),
      ...logs.map((a, i) =>
        [i + 1, formatDateTime(a.rawTime), a.name, a.role, a.unit, a.videoLabel, a.deviceInfo, a.devId, a.ip, a.source]
          .map(csvCell)
          .join(',')
      ),
    ];
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `live-voting-log-${adminState.activeSession || 'session'}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function openQrModal() {
    const shareUrl = `${window.location.origin}${window.location.pathname}`;
    const img = document.getElementById('qrImage');
    const urlLink = document.getElementById('qrFallbackUrl');
    const openBtn = document.getElementById('btnOpenQrUrl');

    img.src = `https://api.qrserver.com/v1/create-qr-code/?size=320x320&margin=12&data=${encodeURIComponent(shareUrl)}`;
    img.onerror = () => {
      img.style.display = 'none';
    };
    img.onload = () => {
      img.style.display = 'block';
    };
    if (urlLink) {
      urlLink.textContent = shareUrl;
      urlLink.href = shareUrl;
    }
    if (openBtn) {
      openBtn.href = shareUrl;
    }
    document.getElementById('qrModal').hidden = false;
  }

  function bindEvents() {
    // Tombol ganti Tema Terang <-> Gelap
    document.getElementById('btnThemeToggle')?.addEventListener('click', () => {
      applyTheme(currentTheme === 'light' ? 'dark' : 'light');
      showToast(currentTheme === 'light' ? 'Tema Terang aktif!' : 'Tema Gelap aktif!');
    });

    // Sakelar Mode Google Drive (Poster rapi vs Embed langsung)
    document.getElementById('btnDriveModeToggle')?.addEventListener('click', () => {
      drivePlayMode = drivePlayMode === 'poster' ? 'embed' : 'poster';
      try {
        localStorage.setItem(DRIVE_MODE_KEY, drivePlayMode);
      } catch {
        // abaikan
      }
      if (drivePlayMode === 'poster') activatedDriveIds.clear();
      lastVoteGridRenderKey = '';
      const viewState = getViewState();
      if (viewState) renderVoteTab(viewState);
      showToast(
        drivePlayMode === 'poster'
          ? 'Mode Drive: Poster + Klik Putar'
          : 'Mode Drive: Embed langsung di semua kartu'
      );
    });

    // Akses rahasia: klik logo BCA 3x cepat -> masuk tab Admin
    document.getElementById('bcaLogoSecret')?.addEventListener('click', () => {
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

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // Search filter instan (tanpa rebuild iframe)
    document.getElementById('searchVideoInput')?.addEventListener('input', applyVoteSearchFilter);

    // Klik "▶ Putar Video" (Drive poster) & "Pilih Video Ini" (instan 0ms)
    document.getElementById('videoGrid')?.addEventListener('click', (e) => {
      const playDriveBtn = e.target.closest('button[data-play-drive]');
      if (playDriveBtn) {
        const vidId = playDriveBtn.dataset.playDrive;
        const videos = getMediaList(getViewState());
        const idx = videos.findIndex((x) => x.id === vidId);
        if (idx === -1) return;
        const v = videos[idx];
        const embed = window.VideoHelpers?.getVideoEmbedInfo(v.driveUrl || v.url || '', v.driveId);
        if (!embed || !embed.embedUrl) return;

        activatedDriveIds.add(vidId);
        const frameWrap = document.querySelector(`.video-frame-wrap[data-frame-for="${CSS.escape(vidId)}"]`);
        if (frameWrap) {
          frameWrap.innerHTML = buildMediaInnerHtml(embed, vidId, getVideoDisplayName(v, idx), true);
          if (embed.externalUrl && !document.querySelector(`.drive-login-tip[data-tip-for="${CSS.escape(vidId)}"]`)) {
            const tip = document.createElement('div');
            tip.className = 'drive-login-tip';
            tip.dataset.tipFor = vidId;
            tip.innerHTML = `<span>Minta login Google?</span><a href="${escapeHtml(embed.externalUrl)}" target="_blank" rel="noopener noreferrer">Buka di Tab / App Drive ↗</a>`;
            frameWrap.insertAdjacentElement('afterend', tip);
          }
        }
        return;
      }

      const pickBtn = e.target.closest('button[data-pick-video]');
      if (!pickBtn || pickBtn.disabled) return;
      selectedVideoId = pickBtn.dataset.pickVideo;
      const viewState = getViewState();
      if (viewState) syncSelectionUiOnly(viewState);
    });

    document.getElementById('btnSubmitVote')?.addEventListener('click', submitVote);

    // QR & Proyektor (Fullscreen penuh dengan head bar & navigasi tetap tampil)
    document.getElementById('btnOpenQr')?.addEventListener('click', openQrModal);
    document.getElementById('btnCloseQrModal')?.addEventListener('click', () => {
      document.getElementById('qrModal').hidden = true;
    });
    document.getElementById('btnCopyQrUrl')?.addEventListener('click', async () => {
      const url = `${window.location.origin}${window.location.pathname}`;
      try {
        await navigator.clipboard.writeText(url);
        showToast('Link voting berhasil disalin.');
      } catch {
        prompt('Salin link ini:', url);
      }
    });

    document.getElementById('btnProjector')?.addEventListener('click', () => {
      if (document.body.classList.contains('projector-mode') || isFullscreenActive()) {
        exitProjectorMode();
      } else {
        enterProjectorMode();
      }
    });

    document.addEventListener('fullscreenchange', () => {
      if (!isFullscreenActive() && document.body.classList.contains('projector-mode')) {
        syncProjectorUi(false);
      }
    });
    document.addEventListener('webkitfullscreenchange', () => {
      if (!isFullscreenActive() && document.body.classList.contains('projector-mode')) {
        syncProjectorUi(false);
      }
    });

    // Podium Reveal & Animasi Juara
    document.getElementById('btnRevealNext')?.addEventListener('click', () => {
      const viewState = getViewState();
      if (isRevealing || !viewState) return;
      const isBestVideo = String(viewState.activeSession || '').toLowerCase().includes('best_video');
      const rankedLen = getMediaList(viewState).length;
      const topCount = isBestVideo ? Math.min(1, rankedLen) : Math.min(3, rankedLen);
      if (revealStep >= topCount) return;

      const targetRank = isBestVideo ? 1 : topCount - revealStep;
      const tagText = isBestVideo
        ? '🏆 MEMBUKA BEST VIDEO 🏆'
        : targetRank === 1
        ? '👑 MEMBUKA JUARA 1 👑'
        : `MEMBUKA JUARA ${targetRank}`;

      runRevealSuspense(tagText, () => {
        revealStep = Math.min(topCount, revealStep + 1);
        newlyRevealedRank = targetRank;
        renderWinnersTab(getViewState());
        if (targetRank === 1) {
          launchConfetti(190, 4400);
        } else {
          launchConfetti(75, 2400);
        }
      });
    });

    document.getElementById('btnRevealAll')?.addEventListener('click', () => {
      const viewState = getViewState();
      if (!viewState) return;
      if (suspenseTimer) {
        clearInterval(suspenseTimer);
        suspenseTimer = null;
      }
      isRevealing = false;
      const overlay = document.getElementById('revealSuspenseOverlay');
      if (overlay) overlay.hidden = true;

      revealStep = 3;
      newlyRevealedRank = 1;
      renderWinnersTab(viewState);
      launchConfetti(180, 4000);
    });

    document.getElementById('btnResetReveal')?.addEventListener('click', () => {
      if (suspenseTimer) {
        clearInterval(suspenseTimer);
        suspenseTimer = null;
      }
      isRevealing = false;
      const overlay = document.getElementById('revealSuspenseOverlay');
      if (overlay) overlay.hidden = true;
      revealStep = 0;
      revealedRanks.clear();
      newlyRevealedRank = null;
      const viewState = getViewState();
      if (viewState) renderWinnersTab(viewState);
    });

    // Admin Login / Logout
    document.getElementById('btnAdminLogin')?.addEventListener('click', async () => {
      const pinInput = document.getElementById('adminPinInput');
      const pin = pinInput.value.trim();
      const msgEl = document.getElementById('adminLoginMsg');
      msgEl.textContent = '';
      if (!pin) {
        msgEl.textContent = 'PIN Admin wajib diisi.';
        return;
      }

      adminPin = pin;
      try {
        await fetchAdminState();
      } catch (err) {
        adminPin = '';
        adminState = null;
        clearAdminStorage();
        renderAdminDashboard();
        refreshAllViews();
        msgEl.textContent = err.message;
        return;
      }

      saveAdminStorage(pin);
      pinInput.value = '';
      showToast('Login Admin berhasil!');

      window.BackupAdmin?.loadList().catch(() => {
        showToast('Daftar backup belum termuat. Cek pesan di panel Backup.');
      });
    });

    document.getElementById('adminPinInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') document.getElementById('btnAdminLogin')?.click();
    });

    document.getElementById('btnAdminLogout')?.addEventListener('click', () => {
      adminPin = '';
      adminState = null;
      lastVoteGridRenderKey = '';
      lastAdminVideoSig = '';
      clearAdminStorage();
      renderAdminDashboard();
      switchTab('vote');
      refreshAllViews();
    });

    // Kontrol Admin (Optimistic UI — berubah 0ms!)
    document.getElementById('btnToggleOpen')?.addEventListener('click', () => {
      const nextOpen = !adminState?.isOpen;
      optimisticToggle(
        { isOpen: nextOpen, status: nextOpen ? 'open' : 'closed' },
        'toggle_open',
        { isOpen: nextOpen },
        nextOpen ? 'Voting DIBUKA!' : 'Voting DITUTUP!'
      );
    });

    document.getElementById('btnCountdown5')?.addEventListener('click', () => {
      if (adminState?.videosHidden) {
        const proceed = confirm(
          'Akses Video saat ini masih DITUTUP oleh Admin. Peserta tidak akan melihat video sampai akses dibuka.\n\nTetap jalankan Countdown 5s?'
        );
        if (!proceed) return;
      }
      adminMutate('trigger_countdown', { seconds: 5 }).catch((e) => showToast(e.message));
    });

    document.getElementById('btnToggleVideosHidden')?.addEventListener('click', () => {
      const nextHidden = !adminState?.videosHidden;
      const msg = nextHidden
        ? 'Tutup akses video untuk seluruh pengunjung reguler? (Admin tetap dapat melihat & mengedit video, link disembunyikan dari publik, dan suara baru sementara diblokir.)'
        : 'Buka kembali akses video untuk seluruh pengunjung?';
      if (!confirm(msg)) return;
      optimisticToggle(
        { videosHidden: nextHidden },
        'toggle_videos_hidden',
        { videosHidden: nextHidden },
        nextHidden ? 'Akses video ditutup untuk pengunjung.' : 'Akses video dibuka kembali!'
      );
    });

    document.getElementById('btnToggleQc')?.addEventListener('click', () => {
      const nextQc = !adminState?.showQuickCount;
      optimisticToggle(
        { showQuickCount: nextQc },
        'toggle_quick_count',
        { showQuickCount: nextQc },
        nextQc ? 'Quick Count ditampilkan ke publik!' : 'Quick Count disembunyikan.'
      );
    });

    document.getElementById('btnToggleWinners')?.addEventListener('click', () => {
      const nextWin = !adminState?.showWinnerReveal;
      optimisticToggle(
        { showWinnerReveal: nextWin },
        'toggle_winner_reveal',
        { showWinnerReveal: nextWin },
        nextWin ? 'Pengumuman Pemenang dibuka!' : 'Pengumuman Pemenang disembunyikan.'
      );
    });

    document.getElementById('btnResetVotesOnly')?.addEventListener('click', () => {
      const typed = prompt('Suara sesi ini akan di-AUTO-BACKUP dulu lalu direset ke 0 (status DITUTUP).\n\nKetik RESET untuk konfirmasi:');
      if (typed !== 'RESET') return;
      adminMutate('reset_votes_only', {})
        .then(() => {
          window.BackupAdmin?.loadList().catch(() => {});
          showToast('Suara berhasil direset ke 0 (backup aman tersimpan).');
        })
        .catch((e) => showToast(e.message));
    });

    document.getElementById('btnSaveSessionInfo')?.addEventListener('click', () => {
      const activeSession = document.getElementById('adminSessionKeyInput').value.trim();
      const activeSessionLabel = document.getElementById('adminSessionLabelInput').value.trim();
      if (!activeSession || !activeSessionLabel) {
        showToast('Kode dan nama sesi wajib diisi.');
        return;
      }
      optimisticToggle(
        { activeSession, activeSessionLabel },
        'update_session_info',
        { activeSession, activeSessionLabel },
        'Identitas sesi diperbarui!'
      );
    });

    // Tambah Video Satu-Satu
    document.getElementById('btnAddSingleVideo')?.addEventListener('click', async () => {
      const titleEl = document.getElementById('addVideoTitle');
      const teamEl = document.getElementById('addVideoTeam');
      const labelEl = document.getElementById('addVideoLabel');
      const urlEl = document.getElementById('addVideoUrl');
      const descEl = document.getElementById('addVideoDesc');
      const btn = document.getElementById('btnAddSingleVideo');

      const title = titleEl.value.trim();
      const team = teamEl.value.trim();
      const label = labelEl.value.trim();
      const driveUrl = urlEl.value.trim();
      const description = descEl.value.trim();

      if (!title && !team && !label && !driveUrl && !description) {
        if (!confirm('Semua kolom masih kosong. Tetap tambahkan slot video kosong ini?')) return;
      }

      btn.disabled = true;
      btn.textContent = 'Menyimpan...';
      try {
        lastAdminVideoSig = '';
        await adminMutate('add_video', {
          title,
          team,
          label,
          driveUrl,
          description,
          autoLabel: isAutoRenumberEnabled(),
        });
        titleEl.value = '';
        teamEl.value = '';
        labelEl.value = '';
        urlEl.value = '';
        descEl.value = '';
        showToast('Video baru berhasil ditambahkan!');
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = '+ Tambah Video';
      }
    });

    // Rapikan Label #1–N secara manual
    document.getElementById('btnRenumberVideos')?.addEventListener('click', async () => {
      const videos = getMediaList(adminState);
      if (videos.length === 0) return;
      if (!confirm(`Rapikan seluruh label video sesuai urutannya menjadi VIDEO #1 sampai VIDEO #${videos.length}?\n(Jumlah suara & judul tidak berubah.)`)) return;
      try {
        lastAdminVideoSig = '';
        await adminMutate('renumber_video_labels', { forceAll: true });
        showToast('Semua label video berhasil dirapikan!');
      } catch (err) {
        showToast(err.message);
      }
    });

    // Edit, Hapus & Pindah Posisi (▲ / ▼)
    const adminListEl = document.getElementById('adminVideoList');
    adminListEl?.addEventListener('click', async (e) => {
      const moveBtn = e.target.closest('button[data-move-video]');
      if (moveBtn) {
        const dir = moveBtn.dataset.moveVideo;
        const targetId = String(moveBtn.dataset.videoId || '');
        const list = getMediaList(adminState);
        const ids = list.map((v) => String(v.id));
        const idx = ids.indexOf(targetId);
        if (idx === -1) return;
        const swapIdx = dir === 'up' ? idx - 1 : idx + 1;
        if (swapIdx < 0 || swapIdx >= ids.length) return;
        [ids[idx], ids[swapIdx]] = [ids[swapIdx], ids[idx]];
        await saveReorderedIds(ids);
        return;
      }

      const editBtn = e.target.closest('button[data-edit-video]');
      if (editBtn) {
        openVideoEditModal(editBtn.dataset.editVideo);
        return;
      }

      const delBtn = e.target.closest('button[data-delete-video]');
      if (delBtn) {
        const targetId = delBtn.dataset.deleteVideo;
        const list = getMediaList(adminState);
        const idx = list.findIndex((v) => String(v.id) === targetId);
        const name = idx >= 0 ? getVideoDisplayName(list[idx], idx) : targetId;
        const votes = idx >= 0 ? Number(list[idx].votes || 0) : 0;
        if (!confirm(`Hapus video "${name}" (${votes} suara)?\nTindakan ini tidak dapat dibatalkan.`)) return;
        try {
          activatedDriveIds.delete(targetId);
          lastAdminVideoSig = '';
          await adminMutate('delete_video', {
            id: targetId,
            autoRenumberLabels: isAutoRenumberEnabled(),
          });
          showToast(`Video "${name}" berhasil dihapus.`);
        } catch (err) {
          showToast(err.message);
        }
      }
    });

    // Drag & Drop Reorder (PC / Laptop)
    adminListEl?.addEventListener('dragstart', (e) => {
      const row = e.target.closest('.admin-video-row');
      if (!row) return;
      draggedVideoId = row.dataset.videoRowId;
      isDraggingAdminVideo = true;
      row.classList.add('is-dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', draggedVideoId);
      }
    });

    adminListEl?.addEventListener('dragover', (e) => {
      if (!draggedVideoId) return;
      const row = e.target.closest('.admin-video-row');
      if (!row) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      adminListEl.querySelectorAll('.admin-video-row.is-drag-over').forEach((el) => {
        if (el !== row) el.classList.remove('is-drag-over');
      });
      if (row.dataset.videoRowId !== draggedVideoId) {
        row.classList.add('is-drag-over');
      }
    });

    adminListEl?.addEventListener('dragleave', (e) => {
      const row = e.target.closest('.admin-video-row');
      if (row && !row.contains(e.relatedTarget)) {
        row.classList.remove('is-drag-over');
      }
    });

    adminListEl?.addEventListener('drop', async (e) => {
      e.preventDefault();
      const targetRow = e.target.closest('.admin-video-row');
      const fromId = draggedVideoId || e.dataTransfer?.getData('text/plain') || '';
      adminListEl.querySelectorAll('.is-dragging, .is-drag-over').forEach((el) => {
        el.classList.remove('is-dragging', 'is-drag-over');
      });
      draggedVideoId = null;
      isDraggingAdminVideo = false;

      if (!targetRow || !fromId) return;
      const toId = targetRow.dataset.videoRowId;
      if (!toId || fromId === toId) return;

      const ids = getMediaList(adminState).map((v) => String(v.id));
      const fromIdx = ids.indexOf(fromId);
      const toIdx = ids.indexOf(toId);
      if (fromIdx === -1 || toIdx === -1) return;

      const [moved] = ids.splice(fromIdx, 1);
      ids.splice(toIdx, 0, moved);
      await saveReorderedIds(ids);
    });

    adminListEl?.addEventListener('dragend', () => {
      adminListEl.querySelectorAll('.is-dragging, .is-drag-over').forEach((el) => {
        el.classList.remove('is-dragging', 'is-drag-over');
      });
      draggedVideoId = null;
      isDraggingAdminVideo = false;
    });

    // Modal Edit Video
    document.getElementById('btnCloseVideoEditModal')?.addEventListener('click', closeVideoEditModal);
    document.getElementById('btnCancelEditVideo')?.addEventListener('click', closeVideoEditModal);
    document.getElementById('btnSaveEditVideo')?.addEventListener('click', async () => {
      const id = document.getElementById('editVideoId').value.trim();
      const label = document.getElementById('editVideoLabel').value.trim();
      const title = document.getElementById('editVideoTitle').value.trim();
      const team = document.getElementById('editVideoTeam').value.trim();
      const description = document.getElementById('editVideoDesc').value.trim();
      const driveUrl = document.getElementById('editVideoUrl').value.trim();
      const btn = document.getElementById('btnSaveEditVideo');

      btn.disabled = true;
      btn.textContent = 'Menyimpan...';
      try {
        lastAdminVideoSig = '';
        await adminMutate('edit_video', { id, label, title, team, description, driveUrl });
        closeVideoEditModal();
        showToast('Detail video berhasil diperbarui!');
      } catch (err) {
        showToast(err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = 'Simpan Perubahan';
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeVideoEditModal();
      }
    });

    // Kelola Daftar Video (Mode Edit Massal)
    document.getElementById('btnLoadCurrentVideosToBox')?.addEventListener('click', () => {
      const text = window.VideoHelpers?.formatVideosToBulkText(getMediaList(adminState)) || '';
      document.getElementById('adminVideosBulkInput').value = text;
    });

    document.getElementById('btnSaveVideos')?.addEventListener('click', () => {
      const raw = document.getElementById('adminVideosBulkInput').value;
      const parsed = window.VideoHelpers?.parseVideoBulkText(raw) || [];
      if (parsed.length === 0) {
        showToast('Isi minimal 1 baris video.');
        return;
      }
      const currentList = getMediaList(adminState);
      const existingById = new Map(currentList.map((v) => [v.id, v]));
      const existingByTitle = new Map(
        currentList
          .filter((v) => String(v.title || '').trim())
          .map((v) => [String(v.title).trim().toLowerCase(), v])
      );
      const merged = parsed.map((v) => {
        const old = existingById.get(v.id) || (v.title ? existingByTitle.get(v.title.toLowerCase()) : null);
        return { ...v, votes: old ? Number(old.votes || 0) : 0 };
      });
      lastAdminVideoSig = '';
      adminMutate('set_videos', { videos: merged, preserveVotes: true })
        .then(() => showToast(`${merged.length} video tersimpan (suara tetap terjaga).`))
        .catch((e) => showToast(e.message));
    });

    document.getElementById('btnSaveVideosReset')?.addEventListener('click', () => {
      const raw = document.getElementById('adminVideosBulkInput').value;
      const parsed = window.VideoHelpers?.parseVideoBulkText(raw) || [];
      if (parsed.length === 0) {
        showToast('Isi minimal 1 baris video.');
        return;
      }
      const typed = prompt(`Daftar video lama & skor akan di-AUTO-BACKUP dulu, lalu diganti ${parsed.length} video baru (skor 0, status DITUTUP).\n\nKetik GANTI untuk lanjut:`);
      if (typed !== 'GANTI') return;
      lastAdminVideoSig = '';
      adminMutate('set_videos', { videos: parsed, preserveVotes: false })
        .then(() => {
          window.BackupAdmin?.loadList().catch(() => {});
          showToast(`${parsed.length} video baru tersimpan dan suara direset ke 0.`);
        })
        .catch((e) => showToast(e.message));
    });

    // Audit Log Live
    document.getElementById('auditSearchInput')?.addEventListener('input', renderLiveAuditLog);
    document.getElementById('auditVideoFilter')?.addEventListener('change', renderLiveAuditLog);
    document.getElementById('btnRefreshLiveAudit')?.addEventListener('click', () => {
      fetchAdminState()
        .then(() => showToast('Data Audit Log disinkronkan!'))
        .catch((e) => showToast(e.message));
    });
    document.getElementById('btnExportLiveCsv')?.addEventListener('click', exportLiveCsv);

    document.getElementById('liveAuditBody')?.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-audit-action]');
      if (!btn) return;
      const act = btn.dataset.auditAction;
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
        if (!confirm(`ANULIR suara milik "${label}"?\n\nSkor video terkait akan dikurangi 1 dan entri dihapus dari log.`)) return;
        adminMutate('void_vote', payload)
          .then(() => showToast(`Suara "${label}" berhasil dianulir.`))
          .catch((err) => showToast(err.message));
      } else if (act === 'reset') {
        if (!confirm(`RESET 1 suara milik "${label}"?\n\nSkor video terkait dikurangi 1, pemilih bisa vote ulang, dan jatah reset berkurang 1.`)) return;
        adminMutate('reset_voter_votes', payload)
          .then(() => showToast(`1 suara "${label}" berhasil di-reset.`))
          .catch((err) => showToast(err.message));
      }
    });

    // Sinkronisasi dari popup Log audit-panel.js
    window.addEventListener('bca-audit-updated', (e) => {
      if (e.detail?.state) {
        adminState = e.detail.state;
        renderAdminDashboard();
        refreshAllViews();
        broadcastSync('audit_updated');
        fetchPublicState().catch(() => {});
      }
    });

    // Sinkronisasi instan lintas tab & saat kembali fokus ke browser
    if (syncChannel) {
      syncChannel.addEventListener('message', () => {
        fetchPublicState().catch(() => {});
        if (adminPin) fetchAdminState().catch(() => {});
      });
    }
    window.addEventListener('focus', () => {
      fetchPublicState().catch(() => {});
      if (adminPin && activeTab === 'admin') fetchAdminState().catch(() => {});
    });
    window.addEventListener('online', () => {
      fetchPublicState().catch(() => {});
      if (adminPin) fetchAdminState().catch(() => {});
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        fetchPublicState().catch(() => {});
        if (adminPin && activeTab === 'admin') fetchAdminState().catch(() => {});
      }
    });
  }

  async function init() {
    applyTheme(currentTheme);

    window.BackupAdmin?.init({
      getPin: () => adminPin,
      getCurrentState: () => adminState,
      onStateChanged: () => {
        lastVoteGridRenderKey = '';
        lastAdminVideoSig = '';
        broadcastSync('backup_changed');
        fetchPublicState().catch(() => {});
        fetchAdminState().catch(() => {});
      },
    });

    bindEvents();

    try {
      await fetchPublicState();
    } catch (err) {
      document.getElementById('videoGrid').innerHTML = `<div class="card empty-state">${escapeHtml(err.message)}</div>`;
    }

    if (adminPin) {
      saveAdminStorage(adminPin);
      try {
        await fetchAdminState();
        await window.BackupAdmin?.loadList().catch(() => {});
      } catch {
        // biarkan tampil form login
      }
    }

    setInterval(() => {
      if (document.hidden) return;
      fetchPublicState().catch(() => {});
      if (adminPin && activeTab === 'admin' && !isDraggingAdminVideo) {
        fetchAdminState().catch(() => {});
      }
    }, POLL_INTERVAL_MS);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
