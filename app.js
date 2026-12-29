(() => {
  const DEVICE_KEY = 'bca_voting_device_id_2026';
  const ADMIN_PIN_KEY = 'bca_voting_admin_pin_2026';
  const THEME_KEY = 'bca_voting_theme_2026';
  const ADMIN_DRIVE_MODE_KEY = 'bca_voting_admin_drive_mode_2026';

  const POLL_INTERVAL_MS = 2000;
  const CHANNEL_NAME = 'bca_voting_live_2026';

  let deviceId = getOrCreateDeviceId();
  let adminPin = sessionStorage.getItem(ADMIN_PIN_KEY) || '';
  let adminUnlocked = Boolean(adminPin);
  let adminDriveEmbedMode = localStorage.getItem(ADMIN_DRIVE_MODE_KEY) === 'embed';

  let publicState = null;
  let adminState = null;
  let serverOffsetMs = 0;

  let selectedVideoId = '';
  let activeTab = 'vote';
  let revealedRanks = new Set(); // 1, 2, 3
  let lastSeenFeedIds = new Set();
  let hasInitialFeedLoaded = false;

  let pollTimer = null;
  let countdownTimer = null;
  let closeCountdownTimer = null;
  let dragSourceId = '';
  let logoClickCount = 0;
  let logoClickTimer = null;

  const bc = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL_NAME) : null;

  // ---------- Utilities ----------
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

  function getOrCreateDeviceId() {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id || id.length < 8) {
      id = `dev-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  }

  function nowServerMs() {
    return Date.now() + serverOffsetMs;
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

  function showToast(message, durationMs = 3800) {
    const container = $('toastContainer');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, durationMs);
  }

  function notifyOtherTabs() {
    try {
      bc?.postMessage({ type: 'refresh', at: Date.now() });
    } catch {
      // ignore
    }
  }

  function sortVideosByOrder(videos) {
    if (!Array.isArray(videos)) return [];
    return videos
      .map((v, idx) => ({ v, idx }))
      .sort((a, b) => {
        const oa = Number.isFinite(Number(a.v?.order)) ? Number(a.v.order) : a.idx + 1;
        const ob = Number.isFinite(Number(b.v?.order)) ? Number(b.v.order) : b.idx + 1;
        if (oa !== ob) return oa - ob;
        return a.idx - b.idx;
      })
      .map((x) => x.v);
  }

  function getActiveState() {
    return adminUnlocked && adminState ? adminState : publicState;
  }

  function getVisibleVideos(state) {
    const all = sortVideosByOrder(Array.isArray(state?.videos) ? state.videos : []);
    const runoffIds = Array.isArray(state?.tieRunoffIds)
      ? state.tieRunoffIds.map((x) => String(x || '').trim()).filter(Boolean)
      : [];
    if (runoffIds.length > 0 && state?.tieRunoffActive) {
      const set = new Set(runoffIds);
      const filtered = all.filter((v) => set.has(String(v.id)));
      if (filtered.length > 0) return filtered;
    }
    return all;
  }

  function getTotalVotes(state) {
    if (typeof state?.totalVotes === 'number' && !Array.isArray(state?.videos)) {
      return state.totalVotes;
    }
    const list = Array.isArray(state?.videos) ? state.videos : [];
    return list.reduce((sum, v) => sum + (Number(v?.votes) || 0), 0);
  }

  function computeTieAnalysis(videos) {
    const sorted = [...(Array.isArray(videos) ? videos : [])].sort(
      (a, b) => (Number(b.votes) || 0) - (Number(a.votes) || 0)
    );
    const groups = new Map();
    sorted.forEach((v) => {
      const score = Number(v.votes) || 0;
      if (score <= 0) return;
      if (!groups.has(score)) groups.set(score, []);
      groups.get(score).push(v);
    });

    const tiedGroups = [];
    const tiedIdSet = new Set();
    groups.forEach((items, score) => {
      if (items.length > 1) {
        tiedGroups.push({ score, items });
        items.forEach((it) => tiedIdSet.add(String(it.id)));
      }
    });

    // Urutan skor tertinggi ke terendah
    tiedGroups.sort((a, b) => b.score - a.score);

    return {
      sorted,
      tiedGroups,
      tiedIdSet,
      hasAnyTie: tiedGroups.length > 0,
      totalVotes: sorted.reduce((sum, v) => sum + (Number(v.votes) || 0), 0),
    };
  }

  // ---------- Tema & Halftone Canvas ----------
  let halftoneAnimId = null;
  function applyTheme(theme) {
    const safe = theme === 'light' ? 'light' : 'dark';
    document.body.setAttribute('data-theme', safe);
    localStorage.setItem(THEME_KEY, safe);
    const btn = $('btnThemeToggle');
    if (btn) btn.textContent = safe === 'light' ? '🌙 Gelap' : '☀️ Terang';
    if (safe === 'light') startHalftone();
    else stopHalftone();
  }

  function startHalftone() {
    const canvas = $('halftoneCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    let t = 0;

    function resize() {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    }
    resize();
    window.addEventListener('resize', resize);

    function draw() {
      if (document.body.getAttribute('data-theme') !== 'light') return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const step = 34;
      ctx.fillStyle = 'rgba(0, 180, 216, 0.16)';
      for (let y = 0; y < canvas.height + step; y += step) {
        for (let x = 0; x < canvas.width + step; x += step) {
          const wave = Math.sin(x * 0.01 + t) * Math.cos(y * 0.01 + t * 0.7);
          const r = 1.6 + Math.max(0, wave) * 2.2;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      t += 0.02;
      halftoneAnimId = requestAnimationFrame(draw);
    }
    if (halftoneAnimId) cancelAnimationFrame(halftoneAnimId);
    draw();
  }

  function stopHalftone() {
    if (halftoneAnimId) {
      cancelAnimationFrame(halftoneAnimId);
      halftoneAnimId = null;
    }
  }

  // ---------- API ----------
  async function fetchPublicState() {
    try {
      const res = await fetch(`./api/vote?devId=${encodeURIComponent(deviceId)}&_=${Date.now()}`, {
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) throw new Error(data?.error || 'Gagal memuat state voting.');
      if (data.serverTime) {
        const st = new Date(data.serverTime).getTime();
        if (!Number.isNaN(st)) serverOffsetMs = st - Date.now();
      }
      publicState = data;
      handleFeedNotifications(data.recentFeed);
      renderAll();
    } catch (err) {
      console.warn('[fetchPublicState]', err.message);
    }
  }

  async function fetchAdminState() {
    if (!adminPin) return null;
    try {
      const res = await fetch(`./api/vote?admin=1&_=${Date.now()}`, {
        headers: { 'x-admin-pin': adminPin },
        cache: 'no-store',
      });
      const data = await res.json();
      if (res.status === 401) {
        adminUnlocked = false;
        adminPin = '';
        sessionStorage.removeItem(ADMIN_PIN_KEY);
        updateAdminVisibility();
        return null;
      }
      if (!res.ok || !data?.ok) throw new Error(data?.error || 'Gagal memuat state admin.');
      if (data.serverTime) {
        const st = new Date(data.serverTime).getTime();
        if (!Number.isNaN(st)) serverOffsetMs = st - Date.now();
      }
      adminState = data.state;
      adminState.totalVotes = data.totalVotes;
      renderAll();
      return adminState;
    } catch (err) {
      console.warn('[fetchAdminState]', err.message);
      return null;
    }
  }

  async function adminMutate(subAction, payload = {}) {
    if (!adminPin) {
      showToast('Silakan login Admin terlebih dahulu.');
      return null;
    }
    const res = await fetch('./api/vote', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-admin-pin': adminPin,
      },
      body: JSON.stringify({ action: 'admin_mutate', subAction, payload }),
    });
    const data = await res.json();
    if (!res.ok || !data?.ok) {
      throw new Error(data?.error || 'Gagal memperbarui server.');
    }
    if (data.serverTime) {
      const st = new Date(data.serverTime).getTime();
      if (!Number.isNaN(st)) serverOffsetMs = st - Date.now();
    }
    if (data.state) {
      adminState = data.state;
      adminState.totalVotes = data.totalVotes;
    }
    await fetchPublicState();
    notifyOtherTabs();
    return data;
  }

  // Ekspos ke backups-admin.js & audit-panel.js
  window.VotingApp = {
    getAdminPin: () => adminPin,
    getAdminState: () => adminState,
    refreshAll: async () => {
      await fetchPublicState();
      if (adminUnlocked) await fetchAdminState();
    },
    adminMutate,
  };

  function handleFeedNotifications(feed) {
    if (!Array.isArray(feed)) return;
    if (!hasInitialFeedLoaded) {
      feed.forEach((f) => lastSeenFeedIds.add(String(f.id)));
      hasInitialFeedLoaded = true;
      return;
    }
    feed.forEach((f) => {
      const key = String(f.id);
      if (!lastSeenFeedIds.has(key)) {
        lastSeenFeedIds.add(key);
        showToast(`🗳️ Suara masuk dari ${f.maskedName || 'Peserta'}${f.unit ? ` (${f.unit})` : ''}`);
      }
    });
  }

  // ---------- Render All ----------
  function renderAll() {
    renderHeader();
    renderVoteTab();
    renderQuickCountTab();
    renderWinnersTab();
    updateAdminVisibility();
    if (adminUnlocked && adminState) {
      renderAdminPanel();
    }
    syncCountdowns();
  }

  function renderHeader() {
    const state = publicState || adminState;
    if (!state) return;

    const sessionBadge = $('sessionBadge');
    if (sessionBadge) {
      const label = state.activeSessionLabel || 'Final Top 5';
      sessionBadge.textContent = state.tieRunoffActive ? `${label} • ⚔️ Adu Ulang` : label;
    }

    const statusBadge = $('statusBadge');
    if (statusBadge) {
      const isOpen = Boolean(state.isOpen);
      statusBadge.textContent = isOpen ? 'DIBUKA' : 'DITUTUP';
      statusBadge.className = `status-pill ${isOpen ? 'status-open' : 'status-closed'}`;
    }

    const totalVotes = getTotalVotes(state);
    const totalBadge = $('totalVotesBadge');
    if (totalBadge) totalBadge.textContent = `${totalVotes} Suara`;
  }

  // ---------- Tab 1: Bilik Voting ----------
  function renderVoteTab() {
    const pub = publicState;
    if (!pub) return;

    const isOpen = Boolean(pub.isOpen);
    const videosHidden = Boolean(pub.videosHidden);
    const hasVoted = Boolean(pub.hasVoted);
    const runoffActive = Boolean(pub.tieRunoffActive);

    const previewNotice = $('adminVotePreviewNotice');
    if (previewNotice) {
      previewNotice.hidden = !(adminUnlocked && videosHidden);
      if (!previewNotice.hidden) {
        previewNotice.textContent = 'Mode Pratinjau Admin — Akses video masih ditutup untuk peserta reguler.';
      }
    }

    const runoffBanner = $('runoffActiveBanner');
    if (runoffBanner) {
      runoffBanner.hidden = !runoffActive;
      const info = $('runoffActiveInfo');
      if (info && runoffActive) {
        info.textContent =
          'Terdapat video dengan jumlah suara seri. Voting ulang ini hanya menampilkan video yang seri.';
      }
    }

    $('voterVideosHiddenNotice').hidden = !videosHidden || adminUnlocked;
    $('voterClosedNotice').hidden = isOpen || videosHidden;
    $('alreadyVotedCard').hidden = !hasVoted;

    if (hasVoted && $('alreadyVotedInfo')) {
      const picked = pub.votedForTitle || 'Video pilihanmu';
      $('alreadyVotedInfo').textContent = `Hak suara kamu sudah masuk untuk: ${picked}.`;
    }

    const searchEl = $('searchVideoInput');
    const query = String(searchEl?.value || '').trim().toLowerCase();

    const grid = $('videoGrid');
    const sourceState = adminUnlocked && videosHidden && adminState ? adminState : pub;
    const allVideos = getVisibleVideos(sourceState);

    if (videosHidden && !adminUnlocked) {
      grid.innerHTML = `<div class="card empty-state">Akses video sedang ditutup oleh panitia.</div>`;
      updateSubmitDock(isOpen, hasVoted, videosHidden, allVideos);
      return;
    }

    if (allVideos.length === 0) {
      grid.innerHTML = `<div class="card empty-state">Belum ada video kandidat pada sesi ini.</div>`;
      updateSubmitDock(isOpen, hasVoted, videosHidden, allVideos);
      return;
    }

    const filtered = query
      ? allVideos.filter((v) => {
          const hay = `${v.id} ${v.label || ''} ${v.title || ''} ${v.team || ''} ${v.description || ''}`.toLowerCase();
          return hay.includes(query);
        })
      : allVideos;

    const canPick = isOpen && !hasVoted && (!videosHidden || adminUnlocked);

    grid.innerHTML = filtered
      .map((v, idx) => {
        const displayIdx = allVideos.indexOf(v) + 1;
        const vidId = String(v.id || `V${String(displayIdx).padStart(2, '0')}`);
        const badgeLabel = String(v.label || `VIDEO #${displayIdx}`).trim();
        const title = String(v.title || '').trim();
        const team = String(v.team || '').trim();
        const desc = String(v.description || '').trim();
        const info = window.VideoHelpers
          ? window.VideoHelpers.getVideoEmbedInfo(v.driveUrl || v.url || '', v.driveId || '')
          : { type: 'none', embedUrl: '', externalUrl: v.driveUrl || '' };

        const isSelected = selectedVideoId === vidId;
        const isDrive = info.type === 'drive';
        const showAdminEmbed = isDrive && adminUnlocked && adminDriveEmbedMode;

        const playerHtml =
          info.type === 'none'
            ? `<div class="video-placeholder">Link video belum tersedia.</div>`
            : showAdminEmbed
            ? `<iframe src="${escapeHtml(info.embedUrl)}" allow="autoplay; fullscreen" allowfullscreen loading="lazy"></iframe>`
            : `
              <div class="drive-poster-box" data-video-box="${escapeHtml(vidId)}">
                <div class="drive-poster-overlay">
                  <button type="button" class="btn-play-poster" data-play-id="${escapeHtml(vidId)}" data-embed-url="${escapeHtml(info.embedUrl)}" data-embed-type="${escapeHtml(info.type)}" data-ext-url="${escapeHtml(info.externalUrl)}">
                    ▶ Putar Video
                  </button>
                  ${
                    info.externalUrl
                      ? `<a class="drive-poster-ext" href="${escapeHtml(info.externalUrl)}" target="_blank" rel="noopener noreferrer">Buka langsung di Tab Baru ↗</a>`
                      : ''
                  }
                </div>
              </div>`;

        const pickBtnText = !isOpen
          ? 'Voting Ditutup Panitia'
          : hasVoted
          ? 'Kamu Sudah Memilih'
          : isSelected
          ? 'Dipilih ✓'
          : 'Pilih Video Ini';

        return `
          <article class="video-card ${isSelected ? 'selected' : ''}" data-video-id="${escapeHtml(vidId)}">
            <div class="video-card-head">
              <div class="video-card-meta">
                <span class="video-num">${escapeHtml(badgeLabel)}</span>
                ${title ? `<h3 class="video-title">${escapeHtml(title)}</h3>` : ''}
                ${team ? `<div class="video-team">${escapeHtml(team)}</div>` : ''}
                ${desc ? `<div class="video-desc">${escapeHtml(desc)}</div>` : ''}
              </div>
              ${
                info.externalUrl
                  ? `<a class="drive-corner-link" href="${escapeHtml(info.externalUrl)}" target="_blank" rel="noopener noreferrer" title="Buka di tab baru">Drive ↗</a>`
                  : ''
              }
            </div>

            <div class="video-frame-wrap" id="frame-wrap-${escapeHtml(vidId)}">
              ${playerHtml}
            </div>

            ${
              info.externalUrl
                ? `<div class="drive-login-tip">
                    <span>Minta login Google?</span>
                    <a href="${escapeHtml(info.externalUrl)}" target="_blank" rel="noopener noreferrer">Buka di Tab / App Drive ↗</a>
                  </div>`
                : ''
            }

            <div class="video-pick-center">
              <button type="button" class="btn btn-pick ${isSelected ? 'is-selected' : ''}" data-pick-id="${escapeHtml(vidId)}" ${canPick ? '' : 'disabled'}>
                ${escapeHtml(pickBtnText)}
              </button>
            </div>
          </article>
        `;
      })
      .join('');

    // Event: Putar video di dalam kotak (hitam polos sebelum diklik)
    grid.querySelectorAll('[data-play-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const vidId = btn.getAttribute('data-play-id');
        const embedUrl = btn.getAttribute('data-embed-url');
        const embedType = btn.getAttribute('data-embed-type');
        const extUrl = btn.getAttribute('data-ext-url');
        const wrap = $(`frame-wrap-${vidId}`);
        if (!wrap) return;

        if (embedType === 'mp4' && embedUrl) {
          wrap.innerHTML = `<video src="${escapeHtml(embedUrl)}" controls autoplay playsinline></video>`;
        } else if (embedUrl) {
          wrap.innerHTML = `
            <iframe src="${escapeHtml(embedUrl)}" allow="autoplay; fullscreen" allowfullscreen></iframe>
            <div class="iframe-error-cover" id="cover-${escapeHtml(vidId)}" hidden>
              <div style="font-weight:700;">Video dibatasi oleh Google Drive</div>
              ${extUrl ? `<a class="btn btn-gold btn-sm" href="${escapeHtml(extUrl)}" target="_blank" rel="noopener noreferrer">Buka di Tab / App Drive ↗</a>` : ''}
            </div>
          `;
        } else if (extUrl) {
          window.open(extUrl, '_blank', 'noopener,noreferrer');
        }
      });
    });

    // Event: Pilih video
    grid.querySelectorAll('[data-pick-id]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!canPick) return;
        const vidId = btn.getAttribute('data-pick-id');
        selectedVideoId = selectedVideoId === vidId ? '' : vidId;
        renderVoteTab();
      });
    });

    updateSubmitDock(isOpen, hasVoted, videosHidden, allVideos);
  }

  function updateSubmitDock(isOpen, hasVoted, videosHidden, allVideos) {
    const infoEl = $('selectedVideoBanner');
    const submitBtn = $('btnSubmitVote');
    if (!infoEl || !submitBtn) return;

    const chosenIdx = allVideos.findIndex((v) => String(v.id) === selectedVideoId);
    const chosen = chosenIdx >= 0 ? allVideos[chosenIdx] : null;

    if (!isOpen) {
      infoEl.textContent = 'Voting masih ditutup oleh panitia';
      submitBtn.textContent = 'Voting Ditutup Panitia';
      submitBtn.disabled = true;
      return;
    }

    if (videosHidden && !adminUnlocked) {
      infoEl.textContent = 'Akses video sedang ditutup panitia';
      submitBtn.textContent = 'Voting Ditutup Panitia';
      submitBtn.disabled = true;
      return;
    }

    if (hasVoted) {
      infoEl.textContent = 'Suara kamu sudah tercatat di server';
      submitBtn.textContent = 'Sudah Memilih ✓';
      submitBtn.disabled = true;
      return;
    }

    if (chosen) {
      const label = chosen.label || `VIDEO #${chosenIdx + 1}`;
      infoEl.textContent = `Pilihanmu: ${label}${chosen.title ? ` — ${chosen.title}` : ''}`;
      submitBtn.textContent = 'Kirim Suara Sekarang ✓';
      submitBtn.disabled = false;
    } else {
      infoEl.textContent = 'Belum ada video dipilih';
      submitBtn.textContent = 'Pilih Video Terlebih Dahulu';
      submitBtn.disabled = true;
    }
  }

  async function handleSubmitVote() {
    const name = String($('voterName')?.value || '').trim();
    const unit = String($('voterUnit')?.value || '').trim();
    if (!publicState?.isOpen) {
      showToast('Voting masih ditutup panitia.');
      return;
    }
    if (!selectedVideoId) {
      showToast('Pilih 1 video terlebih dahulu.');
      return;
    }
    if (name.length < 2) {
      showToast('Nama lengkap wajib diisi (minimal 2 huruf).');
      $('voterName')?.focus();
      return;
    }
    if (unit.length < 1) {
      showToast('Unit / Bagian wajib diisi.');
      $('voterUnit')?.focus();
      return;
    }

    const btn = $('btnSubmitVote');
    btn.disabled = true;
    btn.textContent = 'Mengirim suara...';

    try {
      const res = await fetch('./api/vote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'vote',
          name,
          unit,
          videoId: selectedVideoId,
          devId: deviceId,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || 'Gagal mengirim suara.');
      }
      showToast('Suara berhasil dicatat! Terima kasih 🎉');
      selectedVideoId = '';
      await fetchPublicState();
      notifyOtherTabs();
    } catch (err) {
      showToast(err.message);
      btn.disabled = false;
      renderVoteTab();
    }
  }

  // ---------- Tab 2: Quick Count ----------
  function renderQuickCountTab() {
    const state = getActiveState();
    if (!state) return;
    const canView = Boolean(publicState?.showQuickCount) || adminUnlocked;

    $('qcHiddenNotice').hidden = canView;
    $('qcContent').hidden = !canView;
    if (!canView) return;

    $('qcAdminPreviewNotice').hidden = !(adminUnlocked && !publicState?.showQuickCount);
    $('qcSessionLabel').textContent = `Live Quick Count — ${state.activeSessionLabel || 'Sesi Aktif'}`;

    const videos = getVisibleVideos(state);
    const analysis = computeTieAnalysis(videos);
    $('qcTotalVotes').textContent = `${analysis.totalVotes} Suara`;

    const tieBanner = $('qcTieAlertBanner');
    if (tieBanner) {
      if (analysis.hasAnyTie) {
        const desc = analysis.tiedGroups
          .map((g) => `${g.items.length} video seri di ${g.score} suara`)
          .join(' • ');
        tieBanner.hidden = false;
        tieBanner.textContent = `⚠️ DETEKSI SUARA SERI: ${desc}. Video yang seri belum dapat dinobatkan menjadi juara dan harus diadu ulang (runoff).`;
      } else {
        tieBanner.hidden = true;
      }
    }

    const listEl = $('qcList');
    if (analysis.sorted.length === 0) {
      listEl.innerHTML = `<div class="card empty-state">Belum ada video kandidat.</div>`;
      return;
    }

    const maxScore = Math.max(1, Number(analysis.sorted[0]?.votes) || 0);
    listEl.innerHTML = analysis.sorted
      .map((v, idx) => {
        const votes = Number(v.votes) || 0;
        const pct = analysis.totalVotes > 0 ? ((votes / analysis.totalVotes) * 100).toFixed(1) : '0.0';
        const widthPct = analysis.totalVotes > 0 ? Math.max(2, (votes / maxScore) * 100) : 0;
        const isTied = analysis.tiedIdSet.has(String(v.id));
        return `
          <div class="qc-item ${isTied ? 'is-tied' : ''}">
            <div class="qc-item-top">
              <div>
                <span class="qc-rank">#${idx + 1}</span>
                <span class="pk-badge">${escapeHtml(v.id)}</span>
                <span>${escapeHtml(v.title || v.label || v.id)}</span>
                ${v.team ? `<span class="muted-text"> — ${escapeHtml(v.team)}</span>` : ''}
                ${isTied ? `<span class="tie-badge">SERI</span>` : ''}
                ${votes === 0 ? `<span class="zero-badge">0 Suara</span>` : ''}
              </div>
              <div>${votes} suara (${pct}%)</div>
            </div>
            <div class="qc-bar-track">
              <div class="qc-bar-fill" style="width:${widthPct}%"></div>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // ---------- Tab 3: Pemenang ----------
  function renderWinnersTab() {
    const state = getActiveState();
    if (!state) return;
    const canView = Boolean(publicState?.showWinnerReveal) || adminUnlocked;

    $('winnersHiddenNotice').hidden = canView;
    $('winnersContent').hidden = !canView;
    if (!canView) return;

    $('winnersAdminPreviewNotice').hidden = !(adminUnlocked && !publicState?.showWinnerReveal);
    $('winnersSessionLabel').textContent = `Podium Pemenang — ${state.activeSessionLabel || 'Sesi Aktif'}`;

    const videos = getVisibleVideos(state);
    const analysis = computeTieAnalysis(videos);
    const { sorted, tiedIdSet, tiedGroups, hasAnyTie, totalVotes } = analysis;

    const tieBanner = $('winnersTieAlertBanner');
    if (tieBanner) {
      if (totalVotes === 0) {
        tieBanner.hidden = false;
        tieBanner.textContent = '⚠️ Belum ada suara masuk (0 suara). Tidak ada video yang dapat dinobatkan menjadi juara.';
      } else if (hasAnyTie) {
        const desc = tiedGroups.map((g) => `${g.items.length} video seri di ${g.score} suara`).join(' • ');
        tieBanner.hidden = false;
        tieBanner.textContent = `⚠️ ADA SUARA SERI (${desc}). Juara pada posisi yang seri diblokir sampai dilakukan Adu Ulang (Runoff) di Admin Panitia.`;
      } else {
        tieBanner.hidden = true;
      }
    }

    const podiumOrder = [
      { rank: 2, cls: 'podium-2', label: '🥈 Juara 2' },
      { rank: 1, cls: 'podium-1', label: '🏆 Juara 1' },
      { rank: 3, cls: 'podium-3', label: '🥉 Juara 3' },
    ];

    $('podiumContainer').innerHTML = podiumOrder
      .map(({ rank, cls, label }) => {
        const candidate = sorted[rank - 1];
        const votes = Number(candidate?.votes) || 0;
        const isZero = !candidate || votes <= 0;
        const isTied = candidate ? tiedIdSet.has(String(candidate.id)) : false;
        const blocked = isZero || isTied;
        const isRevealed = revealedRanks.has(rank);

        if (!isRevealed) {
          return `
            <div class="podium-card ${cls} masked">
              <div class="podium-badge">${label}</div>
              <div class="podium-score">?</div>
              <div class="muted-text">Menunggu dibuka...</div>
            </div>
          `;
        }

        if (blocked) {
          const reason = isZero ? '0 Suara (Tidak sah jadi juara)' : 'SERI — Wajib Adu Ulang';
          return `
            <div class="podium-card ${cls} is-blocked just-revealed">
              <div class="podium-badge">${label}</div>
              <div class="podium-score">${isZero ? '0' : `${votes}`}</div>
              <div style="font-weight:800; color:#fca5a5;">${escapeHtml(reason)}</div>
            </div>
          `;
        }

        return `
          <div class="podium-card ${cls} revealed just-revealed">
            <div class="podium-badge">${label}</div>
            <div style="font-size:1.15rem; font-weight:900;">${escapeHtml(candidate.title || candidate.label || candidate.id)}</div>
            <div class="muted-text">${escapeHtml(candidate.team || '')}</div>
            <div class="podium-score">${votes}</div>
            <div class="muted-text">Suara • <span class="pk-badge">${escapeHtml(candidate.id)}</span></div>
          </div>
        `;
      })
      .join('');

    $('winnersRankingBody').innerHTML = sorted
      .map((v, idx) => {
        const votes = Number(v.votes) || 0;
        const pct = totalVotes > 0 ? ((votes / totalVotes) * 100).toFixed(1) : '0.0';
        const isTied = tiedIdSet.has(String(v.id));
        const status =
          votes <= 0
            ? '<span class="zero-badge">0 Suara (Gugur Juara)</span>'
            : isTied
            ? '<span class="tie-badge">SERI (Adu Ulang)</span>'
            : idx < 3
            ? '<span style="color:#4ade80; font-weight:700;">Sah</span>'
            : '-';
        return `
          <tr>
            <td><strong>#${idx + 1}</strong></td>
            <td><span class="pk-badge">${escapeHtml(v.id)}</span></td>
            <td>${escapeHtml(v.title || v.label || '-')}</td>
            <td>${escapeHtml(v.team || '-')}</td>
            <td class="text-right"><strong>${votes}</strong></td>
            <td class="text-right">${pct}%</td>
            <td>${status}</td>
          </tr>
        `;
      })
      .join('');

    const btnNext = $('btnRevealNext');
    if (btnNext) {
      if (!revealedRanks.has(3)) btnNext.textContent = 'Buka Juara 3';
      else if (!revealedRanks.has(2)) btnNext.textContent = 'Buka Juara 2';
      else if (!revealedRanks.has(1)) btnNext.textContent = 'Buka Juara 1';
      else btnNext.textContent = 'Semua Terbuka ✓';
    }
  }

  // ---------- Tab 4: Admin Panitia ----------
  function updateAdminVisibility() {
    const navBtn = $('navAdminTabBtn');
    if (navBtn) navBtn.hidden = !adminUnlocked;
    $('adminLoginBox').hidden = adminUnlocked;
    $('adminDashboard').hidden = !adminUnlocked;

    const driveBtn = $('btnDriveModeToggle');
    if (driveBtn) {
      driveBtn.textContent = adminDriveEmbedMode
        ? 'Mode Drive Admin: Embed Langsung'
        : 'Mode Drive Admin: Layar Hitam';
    }
  }

  function renderAdminPanel() {
    const st = adminState;
    if (!st) return;

    const totalVotes = getTotalVotes(st);
    const videos = sortVideosByOrder(Array.isArray(st.videos) ? st.videos : []);
    $('adminVideoCount').textContent = String(videos.length);

    $('adminStatusSummary').textContent = `Status: ${st.isOpen ? 'DIBUKA' : 'DITUTUP'} • Video: ${
      st.videosHidden ? 'Disembunyikan' : 'Tampil'
    } • Total Suara: ${totalVotes}`;

    if (document.activeElement !== $('adminSessionKeyInput')) {
      $('adminSessionKeyInput').value = st.activeSession || '';
    }
    if (document.activeElement !== $('adminSessionLabelInput')) {
      $('adminSessionLabelInput').value = st.activeSessionLabel || '';
    }

    const btnHide = $('btnToggleVideosHidden');
    if (btnHide) {
      btnHide.textContent = st.videosHidden
        ? '✅ Buka Kembali Akses Video'
        : '🔒 Tutup Akses Video oleh Admin';
      btnHide.classList.toggle('is-active-lock', Boolean(st.videosHidden));
    }

    // Validasi tombol countdown tutup voting jika suara 0
    const cdNote = $('closeCountdownAdminNote');
    const btnStartCloseCd = $('btnStartCloseCountdown');
    if (btnStartCloseCd) btnStartCloseCd.disabled = totalVotes <= 0;
    if (cdNote) {
      cdNote.textContent =
        totalVotes <= 0
          ? '⚠️ Countdown tutup voting dikunci karena total suara masih 0.'
          : `✅ Siap menjalankan countdown tutup voting (${totalVotes} suara tercatat).`;
    }
    const btnCancelCloseCd = $('btnCancelCloseCountdown');
    if (btnCancelCloseCd) btnCancelCloseCd.hidden = !st.closeCountdownStartedAt;

    // Render deteksi seri & adu ulang
    renderAdminTieCard(st, videos);

    // Render daftar video admin
    renderAdminVideoList(videos);

    // Render audit log live
    renderAdminAuditLog(st, videos);
  }

  function renderAdminTieCard(st, videos) {
    const analysis = computeTieAnalysis(videos);
    const statusEl = $('adminTieStatusText');
    const buttonsEl = $('adminTieButtons');
    const endBtn = $('btnEndRunoff');

    if (endBtn) endBtn.hidden = !st.tieRunoffActive;

    if (st.tieRunoffActive) {
      statusEl.textContent = `⚔️ Mode Adu Ulang sedang aktif untuk ${
        Array.isArray(st.tieRunoffIds) ? st.tieRunoffIds.length : 0
      } video yang seri.`;
    } else if (analysis.totalVotes === 0) {
      statusEl.textContent = 'Belum ada suara masuk (0 suara). Deteksi seri akan aktif setelah suara masuk.';
    } else if (analysis.hasAnyTie) {
      statusEl.textContent = `Ditemukan ${analysis.tiedGroups.length} kelompok suara seri! Pilih kelompok di bawah untuk memulai Adu Ulang (Runoff).`;
    } else {
      statusEl.textContent = '✅ Aman — Tidak ada suara seri. Seluruh peringkat sah.';
    }

    if (!buttonsEl) return;
    if (!analysis.hasAnyTie) {
      buttonsEl.innerHTML = '';
      return;
    }

    buttonsEl.innerHTML = analysis.tiedGroups
      .map((g, idx) => {
        const ids = g.items.map((x) => x.id);
        const names = g.items.map((x) => `${x.id} (${x.title || x.label || ''})`).join(', ');
        return `
          <button type="button" class="btn btn-danger btn-sm" data-runoff-ids="${escapeHtml(ids.join(','))}" data-runoff-score="${g.score}">
            ⚔️ Adu Ulang Grup #${idx + 1} (${g.score} suara): ${escapeHtml(names)}
          </button>
        `;
      })
      .join('');

    buttonsEl.querySelectorAll('[data-runoff-ids]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ids = String(btn.getAttribute('data-runoff-ids') || '')
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean);
        const score = btn.getAttribute('data-runoff-score');
        if (!confirm(`Mulai Adu Ulang hanya untuk video seri (${score} suara): ${ids.join(', ')}?`)) return;
        try {
          await adminMutate('start_tie_runoff', { ids });
          showToast('Mode Adu Ulang aktif! Voting hanya menampilkan video yang seri.');
        } catch (err) {
          showToast(err.message);
        }
      });
    });
  }

  function renderAdminVideoList(videos) {
    const container = $('adminVideoList');
    if (!container) return;
    if (videos.length === 0) {
      container.innerHTML = `<div class="empty-state">Belum ada video kandidat.</div>`;
      return;
    }

    container.innerHTML = videos
      .map((v, idx) => {
        const orderNum = idx + 1;
        const vidId = String(v.id);
        const votes = Number(v.votes) || 0;
        return `
          <div class="admin-video-row" draggable="true" data-vid-id="${escapeHtml(vidId)}">
            <div class="admin-video-left">
              <span class="drag-handle" title="Geser untuk urutkan">☰</span>
              <span class="admin-order-num">#${orderNum}</span>
              <div class="admin-video-info">
                <div class="admin-video-title-line">
                  <span class="pk-badge">${escapeHtml(vidId)}</span>
                  ${escapeHtml(v.label ? `[${v.label}] ` : '')}${escapeHtml(v.title || '(Tanpa Judul)')}
                </div>
                <div class="admin-video-sub">
                  ${escapeHtml(v.team || '-')} • <span class="admin-video-votes">${votes} suara</span>
                </div>
              </div>
            </div>
            <div class="admin-video-actions">
              <button type="button" class="btn btn-ghost btn-sm btn-move-mini" data-move-up="${escapeHtml(vidId)}" ${idx === 0 ? 'disabled' : ''}>▲</button>
              <button type="button" class="btn btn-ghost btn-sm btn-move-mini" data-move-down="${escapeHtml(vidId)}" ${idx === videos.length - 1 ? 'disabled' : ''}>▼</button>
              <button type="button" class="btn btn-primary btn-sm" data-edit-vid="${escapeHtml(vidId)}">Edit</button>
              <button type="button" class="btn btn-danger btn-sm" data-del-vid="${escapeHtml(vidId)}">Hapus</button>
            </div>
          </div>
        `;
      })
      .join('');

    // Move up/down
    container.querySelectorAll('[data-move-up]').forEach((btn) => {
      btn.addEventListener('click', () => moveVideoOffset(btn.getAttribute('data-move-up'), -1));
    });
    container.querySelectorAll('[data-move-down]').forEach((btn) => {
      btn.addEventListener('click', () => moveVideoOffset(btn.getAttribute('data-move-down'), 1));
    });

    // Edit modal
    container.querySelectorAll('[data-edit-vid]').forEach((btn) => {
      btn.addEventListener('click', () => openEditVideoModal(btn.getAttribute('data-edit-vid')));
    });

    // Delete
    container.querySelectorAll('[data-del-vid]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-del-vid');
        if (!confirm(`Hapus video "${id}"?`)) return;
        try {
          await adminMutate('delete_video', {
            id,
            autoRenumberLabels: Boolean($('chkAutoRenumber')?.checked),
          });
          showToast(`Video ${id} dihapus.`);
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    // Drag & drop reorder
    container.querySelectorAll('.admin-video-row').forEach((row) => {
      row.addEventListener('dragstart', () => {
        dragSourceId = row.getAttribute('data-vid-id');
        row.classList.add('is-dragging');
      });
      row.addEventListener('dragend', () => {
        row.classList.remove('is-dragging');
        container.querySelectorAll('.is-drag-over').forEach((el) => el.classList.remove('is-drag-over'));
      });
      row.addEventListener('dragover', (e) => {
        e.preventDefault();
        row.classList.add('is-drag-over');
      });
      row.addEventListener('dragleave', () => row.classList.remove('is-drag-over'));
      row.addEventListener('drop', async (e) => {
        e.preventDefault();
        row.classList.remove('is-drag-over');
        const targetId = row.getAttribute('data-vid-id');
        if (!dragSourceId || !targetId || dragSourceId === targetId) return;
        const ids = videos.map((v) => String(v.id));
        const from = ids.indexOf(dragSourceId);
        const to = ids.indexOf(targetId);
        if (from === -1 || to === -1) return;
        const [moved] = ids.splice(from, 1);
        ids.splice(to, 0, moved);
        await saveNewVideoOrder(ids);
      });
    });
  }

  async function moveVideoOffset(id, offset) {
    const videos = sortVideosByOrder(Array.isArray(adminState?.videos) ? adminState.videos : []);
    const ids = videos.map((v) => String(v.id));
    const idx = ids.indexOf(String(id));
    const nextIdx = idx + offset;
    if (idx < 0 || nextIdx < 0 || nextIdx >= ids.length) return;
    [ids[idx], ids[nextIdx]] = [ids[nextIdx], ids[idx]];
    await saveNewVideoOrder(ids);
  }

  async function saveNewVideoOrder(orderedIds) {
    try {
      await adminMutate('reorder_videos', {
        orderedIds,
        autoRenumberLabels: Boolean($('chkAutoRenumber')?.checked),
      });
      showToast('Urutan tampilan video diperbarui (ID Permanen tetap terkunci).');
    } catch (err) {
      showToast(err.message);
    }
  }

  function openEditVideoModal(id) {
    const videos = sortVideosByOrder(Array.isArray(adminState?.videos) ? adminState.videos : []);
    const idx = videos.findIndex((v) => String(v.id) === String(id));
    if (idx === -1) return;
    const v = videos[idx];

    $('editVideoId').value = String(v.id);
    $('editVideoIdDisplay').value = String(v.id);
    $('editVideoOrder').value = String(idx + 1);
    $('editVideoLabel').value = String(v.label ?? '');
    $('editVideoTitle').value = String(v.title ?? '');
    $('editVideoTeam').value = String(v.team ?? '');
    $('editVideoDesc').value = String(v.description ?? '');
    $('editVideoUrl').value = String(v.driveUrl || v.url || '');
    $('videoEditModal').hidden = false;
  }

  async function handleSaveEditVideo() {
    const id = String($('editVideoId').value || '').trim();
    const order = Number.parseInt($('editVideoOrder').value, 10) || undefined;
    if (!id) return;
    try {
      await adminMutate('edit_video', {
        id,
        order,
        label: $('editVideoLabel').value,
        title: $('editVideoTitle').value,
        team: $('editVideoTeam').value,
        description: $('editVideoDesc').value,
        driveUrl: $('editVideoUrl').value,
        autoRenumberLabels: Boolean($('chkAutoRenumber')?.checked),
      });
      $('videoEditModal').hidden = true;
      showToast(`Video ${id} berhasil diperbarui.`);
    } catch (err) {
      showToast(err.message);
    }
  }

  function renderAdminAuditLog(st, videos) {
    const body = $('liveAuditBody');
    const filterSel = $('auditVideoFilter');
    if (!body) return;

    const currentFilter = filterSel ? filterSel.value : 'ALL';
    if (filterSel) {
      const opts = [`<option value="ALL">Semua Video Kandidat</option>`];
      videos.forEach((v) => {
        opts.push(
          `<option value="${escapeHtml(v.id)}" ${currentFilter === String(v.id) ? 'selected' : ''}>${escapeHtml(
            `${v.id} — ${v.title || v.label || ''}`
          )}</option>`
        );
      });
      filterSel.innerHTML = opts.join('');
    }

    const q = String($('auditSearchInput')?.value || '').trim().toLowerCase();
    const logs = Array.isArray(st.auditLog) ? [...st.auditLog].reverse() : [];
    const byId = new Map(videos.map((v) => [String(v.id), v]));

    const filtered = logs.filter((entry) => {
      const vid = String(entry.videoId || entry.candidateId || '');
      if (currentFilter !== 'ALL' && vid !== currentFilter) return false;
      if (!q) return true;
      const hay = `${entry.name || ''} ${entry.unit || ''} ${entry.role || ''} ${vid} ${entry.ip || ''} ${entry.devId || ''}`.toLowerCase();
      return hay.includes(q);
    });

    $('liveAuditCount').textContent = `Menampilkan ${filtered.length} dari ${logs.length} entri suara.`;

    if (filtered.length === 0) {
      body.innerHTML = `<tr><td colspan="11" class="text-center muted-text">Belum ada data log suara.</td></tr>`;
      return;
    }

    body.innerHTML = filtered
      .map((entry, idx) => {
        const vidId = String(entry.videoId || entry.candidateId || '-');
        const vObj = byId.get(vidId);
        const vTitle = vObj ? vObj.title || vObj.label || vidId : entry.videoTitle || vidId;
        return `
          <tr>
            <td>${idx + 1}</td>
            <td><strong>${escapeHtml(entry.name || '-')}</strong></td>
            <td>${escapeHtml(entry.role || 'REG')}</td>
            <td>${escapeHtml(entry.unit || '-')}</td>
            <td><span class="pk-badge">${escapeHtml(vidId)}</span></td>
            <td>${escapeHtml(vTitle)}</td>
            <td>${escapeHtml(formatWib(entry.at || entry.timestamp))}</td>
            <td>${escapeHtml(entry.deviceInfo || '-')}</td>
            <td><code>${escapeHtml(String(entry.devId || '').slice(0, 12))}</code></td>
            <td>${escapeHtml(entry.ip || '-')}</td>
            <td>
              <div class="audit-action-stack">
                <button type="button" class="btn btn-danger btn-sm" data-void-id="${escapeHtml(entry.id || '')}" data-void-dev="${escapeHtml(entry.devId || '')}" data-void-vid="${escapeHtml(vidId)}">Anulir</button>
              </div>
            </td>
          </tr>
        `;
      })
      .join('');

    body.querySelectorAll('[data-void-id]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('Anulir suara ini?')) return;
        try {
          await adminMutate('void_vote', {
            voteId: btn.getAttribute('data-void-id'),
            devId: btn.getAttribute('data-void-dev'),
            videoId: btn.getAttribute('data-void-vid'),
          });
          showToast('Suara berhasil dianulir.');
        } catch (err) {
          showToast(err.message);
        }
      });
    });
  }

  // ---------- Sinkronisasi Countdown Global ----------
  function syncCountdowns() {
    const st = publicState;
    if (!st) return;

    // 1. Countdown Buka Voting
    if (st.countdownStartedAt && !st.isOpen) {
      const dur = Math.max(1, Number(st.countdownSeconds || 5)) * 1000;
      const start = new Date(st.countdownStartedAt).getTime();
      const end = start + dur;
      if (nowServerMs() < end) {
        if (!countdownTimer) {
          $('countdownOverlay').hidden = false;
          $('countdownTag').textContent = 'VOTING AKAN DIBUKA';
          $('countdownLabel').textContent = 'Siapkan pilihan terbaikmu!';
          countdownTimer = setInterval(() => {
            const rem = Math.ceil((end - nowServerMs()) / 1000);
            if (rem <= 0) {
              clearInterval(countdownTimer);
              countdownTimer = null;
              $('countdownOverlay').hidden = true;
              fetchPublicState();
            } else {
              $('countdownNumber').textContent = String(rem);
            }
          }, 200);
        }
      } else {
        $('countdownOverlay').hidden = true;
        if (countdownTimer) {
          clearInterval(countdownTimer);
          countdownTimer = null;
        }
      }
    } else if (!st.closeCountdownStartedAt) {
      $('countdownOverlay').hidden = true;
      if (countdownTimer) {
        clearInterval(countdownTimer);
        countdownTimer = null;
      }
    }

    // 2. Countdown Tutup Voting Global
    const bar = $('globalCloseCountdownBar');
    const banner = $('closeCountdownBanner');
    if (st.closeCountdownStartedAt && st.isOpen) {
      const dur = Math.max(1, Number(st.closeCountdownSeconds || 10)) * 1000;
      const start = new Date(st.closeCountdownStartedAt).getTime();
      const end = start + dur;

      if (nowServerMs() < end) {
        bar.hidden = false;
        if (banner) banner.hidden = false;
        if (!closeCountdownTimer) {
          closeCountdownTimer = setInterval(() => {
            const rem = Math.max(0, Math.ceil((end - nowServerMs()) / 1000));
            const mm = String(Math.floor(rem / 60)).padStart(2, '0');
            const ss = String(rem % 60).padStart(2, '0');
            $('globalCloseCountdownTime').textContent = `${mm}:${ss}`;
            if ($('closeCountdownInlineTimer')) $('closeCountdownInlineTimer').textContent = String(rem);
            if (rem <= 0) {
              clearInterval(closeCountdownTimer);
              closeCountdownTimer = null;
              bar.hidden = true;
              if (banner) banner.hidden = true;
              fetchPublicState();
            }
          }, 200);
        }
      } else {
        bar.hidden = true;
        if (banner) banner.hidden = true;
        if (closeCountdownTimer) {
          clearInterval(closeCountdownTimer);
          closeCountdownTimer = null;
        }
      }
    } else {
      if (bar) bar.hidden = true;
      if (banner) banner.hidden = true;
      if (closeCountdownTimer) {
        clearInterval(closeCountdownTimer);
        closeCountdownTimer = null;
      }
    }
  }

  // ---------- Event Bindings ----------
  function bindEvents() {
    // Tab navigation
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.getAttribute('data-tab');
        if (!target) return;
        activeTab = target;
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${target}`));
        if (target === 'admin' && adminUnlocked) fetchAdminState();
      });
    });

    // Klik 3x logo BCA untuk membuka tab Admin
    $('bcaLogoSecret')?.addEventListener('click', () => {
      logoClickCount += 1;
      clearTimeout(logoClickTimer);
      logoClickTimer = setTimeout(() => {
        logoClickCount = 0;
      }, 900);
      if (logoClickCount >= 3) {
        logoClickCount = 0;
        const navBtn = $('navAdminTabBtn');
        if (navBtn) {
          navBtn.hidden = false;
          navBtn.click();
        }
      }
    });

    // Tema
    $('btnThemeToggle')?.addEventListener('click', () => {
      const cur = document.body.getAttribute('data-theme') || 'dark';
      applyTheme(cur === 'light' ? 'dark' : 'light');
    });

    // Proyektor
    $('btnProjector')?.addEventListener('click', () => {
      document.body.classList.toggle('projector-mode');
    });

    // QR Modal
    $('btnOpenQr')?.addEventListener('click', () => {
      const url = window.location.origin + window.location.pathname;
      $('qrImage').src = `https://api.qrserver.com/v1/create-qr-code/?size=260x260&data=${encodeURIComponent(url)}`;
      $('qrFallbackUrl').href = url;
      $('qrFallbackUrl').textContent = url;
      $('btnOpenQrUrl').href = url;
      $('qrModal').hidden = false;
    });
    $('btnCloseQrModal')?.addEventListener('click', () => ($('qrModal').hidden = true));
    $('btnCopyQrUrl')?.addEventListener('click', async () => {
      const url = window.location.origin + window.location.pathname;
      try {
        await navigator.clipboard.writeText(url);
        showToast('Link voting disalin!');
      } catch {
        showToast(url);
      }
    });

    // Search video
    $('searchVideoInput')?.addEventListener('input', () => renderVoteTab());

    // Submit vote
    $('btnSubmitVote')?.addEventListener('click', handleSubmitVote);

    // Reveal controls
    $('btnRevealNext')?.addEventListener('click', () => {
      if (!revealedRanks.has(3)) revealedRanks.add(3);
      else if (!revealedRanks.has(2)) revealedRanks.add(2);
      else if (!revealedRanks.has(1)) revealedRanks.add(1);
      renderWinnersTab();
    });
    $('btnRevealAll')?.addEventListener('click', () => {
      revealedRanks = new Set([1, 2, 3]);
      renderWinnersTab();
    });
    $('btnResetReveal')?.addEventListener('click', () => {
      revealedRanks.clear();
      renderWinnersTab();
    });

    // Admin login / logout
    $('btnAdminLogin')?.addEventListener('click', async () => {
      const pin = String($('adminPinInput')?.value || '').trim();
      if (!pin) return;
      adminPin = pin;
      const st = await fetchAdminState();
      if (st) {
        adminUnlocked = true;
        sessionStorage.setItem(ADMIN_PIN_KEY, pin);
        $('adminLoginMsg').textContent = '';
        updateAdminVisibility();
        renderAdminPanel();
        window.BackupAdmin?.loadBackups?.();
      } else {
        $('adminLoginMsg').textContent = 'PIN Admin salah.';
      }
    });

    $('btnAdminLogout')?.addEventListener('click', () => {
      adminUnlocked = false;
      adminPin = '';
      adminState = null;
      sessionStorage.removeItem(ADMIN_PIN_KEY);
      updateAdminVisibility();
      document.querySelector('[data-tab="vote"]')?.click();
    });

    // Admin controls
    $('btnToggleOpen')?.addEventListener('click', async () => {
      try {
        await adminMutate('toggle_open', { isOpen: !adminState?.isOpen });
        showToast(`Voting ${adminState?.isOpen ? 'DIBUKA' : 'DITUTUP'}.`);
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnCountdown5')?.addEventListener('click', async () => {
      try {
        await adminMutate('start_countdown', { seconds: 5 });
        showToast('Countdown 5 detik dimulai!');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnStartCloseCountdown')?.addEventListener('click', async () => {
      const total = getTotalVotes(adminState || publicState);
      if (total <= 0) {
        showToast('Tidak dapat menjalankan countdown tutup voting saat total suara masih 0.');
        return;
      }
      const seconds = Number.parseInt($('closeCountdownSecondsSelect')?.value || '10', 10) || 10;
      try {
        await adminMutate('start_close_countdown', { seconds });
        showToast(`Countdown tutup voting ${seconds} detik dimulai untuk semua perangkat!`);
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnCancelCloseCountdown')?.addEventListener('click', async () => {
      try {
        await adminMutate('cancel_close_countdown', {});
        showToast('Countdown tutup voting dibatalkan.');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnEndRunoff')?.addEventListener('click', async () => {
      try {
        await adminMutate('end_tie_runoff', {});
        showToast('Mode Adu Ulang diakhiri.');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnToggleVideosHidden')?.addEventListener('click', async () => {
      try {
        await adminMutate('toggle_videos_hidden', { videosHidden: !adminState?.videosHidden });
        showToast(adminState?.videosHidden ? 'Akses video ditutup.' : 'Akses video dibuka kembali.');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnToggleQc')?.addEventListener('click', async () => {
      try {
        await adminMutate('toggle_qc', { showQuickCount: !adminState?.showQuickCount });
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnToggleWinners')?.addEventListener('click', async () => {
      try {
        await adminMutate('toggle_winners', { showWinnerReveal: !adminState?.showWinnerReveal });
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnDriveModeToggle')?.addEventListener('click', () => {
      adminDriveEmbedMode = !adminDriveEmbedMode;
      localStorage.setItem(ADMIN_DRIVE_MODE_KEY, adminDriveEmbedMode ? 'embed' : 'poster');
      updateAdminVisibility();
      renderVoteTab();
      showToast(
        adminDriveEmbedMode
          ? 'Mode Drive Admin: Embed Langsung (peserta tetap layar hitam).'
          : 'Mode Drive Admin: Layar Hitam.'
      );
    });

    $('btnSaveSessionInfo')?.addEventListener('click', async () => {
      try {
        await adminMutate('set_session_info', {
          activeSession: $('adminSessionKeyInput').value.trim(),
          activeSessionLabel: $('adminSessionLabelInput').value.trim(),
        });
        showToast('Identitas sesi disimpan.');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnAddSingleVideo')?.addEventListener('click', async () => {
      const id = $('addVideoId').value.trim();
      const order = Number.parseInt($('addVideoOrder').value, 10) || undefined;
      const title = $('addVideoTitle').value.trim();
      const team = $('addVideoTeam').value.trim();
      const label = $('addVideoLabel').value.trim();
      const driveUrl = $('addVideoUrl').value.trim();
      const description = $('addVideoDesc').value.trim();
      try {
        await adminMutate('add_video', {
          id,
          order,
          title,
          team,
          label,
          driveUrl,
          description,
          autoLabel: !label && Boolean($('chkAutoRenumber')?.checked),
        });
        ['addVideoId', 'addVideoOrder', 'addVideoTitle', 'addVideoTeam', 'addVideoLabel', 'addVideoUrl', 'addVideoDesc'].forEach(
          (fid) => {
            if ($(fid)) $(fid).value = '';
          }
        );
        showToast('Video berhasil ditambahkan!');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnRenumberVideos')?.addEventListener('click', async () => {
      try {
        await adminMutate('renumber_video_labels', { forceAll: true });
        showToast('Label VIDEO #1–N berhasil dirapikan (ID Permanen tetap).');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnCloseVideoEditModal')?.addEventListener('click', () => ($('videoEditModal').hidden = true));
    $('btnCancelEditVideo')?.addEventListener('click', () => ($('videoEditModal').hidden = true));
    $('btnSaveEditVideo')?.addEventListener('click', handleSaveEditVideo);

    $('btnLoadCurrentVideosToBox')?.addEventListener('click', () => {
      if (!adminState || !window.VideoHelpers) return;
      $('adminVideosBulkInput').value = window.VideoHelpers.formatVideosToBulkText(
        sortVideosByOrder(adminState.videos || [])
      );
    });

    $('btnSaveVideos')?.addEventListener('click', async () => {
      if (!window.VideoHelpers) return;
      const parsed = window.VideoHelpers.parseVideoBulkText($('adminVideosBulkInput').value);
      try {
        await adminMutate('set_videos', { videos: parsed, preserveVotes: true });
        showToast('Daftar video diperbarui (suara dipertahankan).');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('btnSaveVideosReset')?.addEventListener('click', async () => {
      if (!confirm('Backup sesi ini lalu ganti daftar video & reset semua suara ke 0?')) return;
      if (!window.VideoHelpers) return;
      const parsed = window.VideoHelpers.parseVideoBulkText($('adminVideosBulkInput').value);
      try {
        await adminMutate('set_videos', { videos: parsed, preserveVotes: false });
        showToast('Daftar video diganti & suara direset ke 0 (auto-backup tersimpan).');
      } catch (err) {
        showToast(err.message);
      }
    });

    $('auditSearchInput')?.addEventListener('input', () => adminState && renderAdminPanel());
    $('auditVideoFilter')?.addEventListener('change', () => adminState && renderAdminPanel());
    $('btnRefreshLiveAudit')?.addEventListener('click', () => fetchAdminState());
  }

  // ---------- Init ----------
  function init() {
    applyTheme(localStorage.getItem(THEME_KEY) || 'dark');
    bindEvents();
    fetchPublicState();
    if (adminUnlocked) fetchAdminState();

    pollTimer = setInterval(() => {
      fetchPublicState();
      if (adminUnlocked && activeTab === 'admin') fetchAdminState();
    }, POLL_INTERVAL_MS);

    bc?.addEventListener('message', () => {
      fetchPublicState();
      if (adminUnlocked) fetchAdminState();
    });
  }

  init();
})();
