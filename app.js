(() => {
  const DEV_ID_KEY = 'bca_vote_2026_dev_id';
  const ADMIN_PIN_KEY = 'bca_vote_2026_admin_pin';
  const POLL_INTERVAL_MS = 4000;

  let publicState = null;
  let adminState = null;
  let selectedVideoId = null;
  let activeTab = 'vote';
  let adminPin = sessionStorage.getItem(ADMIN_PIN_KEY) || '';
  let serverOffsetMs = 0;

  // Mencegah pop-up toast saat halaman baru pertama dibuka
  let initialLoadDone = false;
  const seenFeedIds = new Set();

  // Kontrol countdown agar tidak berjalan berulang untuk token yang sama
  let lastCountdownToken = null;
  let countdownTimer = null;

  // Kontrol podium reveal (3 -> 2 -> 1)
  let revealStep = 0;

  // Cache iframe yang sudah dibuka agar HP tidak berat
  const openedVideoIds = new Set();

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

  function showToast(message) {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3600);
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
    if (dock) {
      dock.hidden = tabName !== 'vote' || !publicState?.isOpen || publicState?.hasVoted;
    }
    if (tabName === 'admin' && adminPin) {
      fetchAdminState().catch(() => {});
    }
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
    if (!state?.isOpen || !openAtIso || !token) {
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
        }, 1200);
        return;
      }
      numEl.textContent = String(Math.ceil(rem / 1000));
      labelEl.textContent = 'Siapkan pilihan terbaikmu!';
    };

    tick();
    countdownTimer = setInterval(tick, 200);
  }

  function processLiveFeedToasts(feed) {
    if (!Array.isArray(feed)) return;
    if (!initialLoadDone) {
      // Pada muat halaman pertama: catat saja tanpa memunculkan pop-up!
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

    // Pastikan semua ID tetap tercatat
    feed.forEach((item) => {
      if (item.id) seenFeedIds.add(item.id);
    });
  }

  function renderHeader(state) {
    document.getElementById('sessionBadge').textContent = state.activeSessionLabel || 'Sesi Voting';
    const statusPill = document.getElementById('statusBadge');
    statusPill.textContent = state.isOpen ? 'DIBUKA' : 'DITUTUP';
    statusPill.className = `status-pill ${state.isOpen ? 'status-open' : 'status-closed'}`;
    document.getElementById('totalVotesBadge').textContent = `${state.totalVotes || 0} Suara`;
  }

  function renderVoteTab(state) {
    const closedNotice = document.getElementById('voterClosedNotice');
    const countdownNotice = document.getElementById('voterCountdownNotice');
    const alreadyCard = document.getElementById('alreadyVotedCard');
    const alreadyInfo = document.getElementById('alreadyVotedInfo');
    const voterForm = document.getElementById('voterForm');
    const dock = document.getElementById('submitDock');
    const submitBtn = document.getElementById('btnSubmitVote');
    const selectedBanner = document.getElementById('selectedVideoBanner');

    const isCountingDown = Boolean(state.isOpen && state.openAt && new Date(state.openAt).getTime() > estimatedServerNowMs());

    closedNotice.hidden = state.isOpen;
    countdownNotice.hidden = !isCountingDown;
    alreadyCard.hidden = !state.hasVoted;
    voterForm.hidden = state.hasVoted;

    if (state.hasVoted) {
      alreadyInfo.textContent = state.votedForTitle
        ? `Pilihan kamu yang tercatat: "${state.votedForTitle}".`
        : 'Hak suara kamu pada sesi ini sudah tercatat di server.';
    }

    if (dock) {
      dock.hidden = activeTab !== 'vote' || !state.isOpen || state.hasVoted;
    }

    const videos = Array.isArray(state.videos) ? state.videos : [];
    const query = (document.getElementById('searchVideoInput')?.value || '').trim().toLowerCase();
    const filtered = query
      ? videos.filter((v) => `${v.title} ${v.team}`.toLowerCase().includes(query))
      : videos;

    const grid = document.getElementById('videoGrid');
    if (videos.length === 0) {
      grid.innerHTML = '<div class="card empty-state">Belum ada video kandidat di sesi ini. Admin dapat mengisi dari tab Admin Panitia.</div>';
      selectedVideoId = null;
      selectedBanner.textContent = 'Belum ada video dipilih';
      submitBtn.disabled = true;
      return;
    }

    if (selectedVideoId && !videos.some((v) => v.id === selectedVideoId)) {
      selectedVideoId = null;
    }

    grid.innerHTML = filtered
      .map((v) => {
        const originalIdx = videos.findIndex((x) => x.id === v.id) + 1;
        const isSelected = selectedVideoId === v.id;
        const driveId = v.driveId || window.VideoHelpers?.extractDriveId(v.driveUrl) || '';
        const previewUrl = window.VideoHelpers?.toDrivePreviewUrl(driveId) || '';
        const viewUrl = window.VideoHelpers?.toDriveViewUrl(driveId, v.driveUrl) || '';
        const isOpened = openedVideoIds.has(v.id);

        const mediaHtml = previewUrl
          ? isOpened
            ? `<iframe src="${escapeHtml(previewUrl)}" allow="autoplay; fullscreen" loading="lazy" title="${escapeHtml(v.title)}"></iframe>`
            : `<div class="video-placeholder">
                 <span>Video siap diputar (Google Drive)</span>
                 <button type="button" class="btn btn-ghost btn-sm" data-open-video="${escapeHtml(v.id)}">Putar Video</button>
               </div>`
          : `<div class="video-placeholder"><span>Link video belum tersedia</span></div>`;

        const canPick = state.isOpen && !state.hasVoted && !isCountingDown;

        return `
          <article class="video-card ${isSelected ? 'selected' : ''}">
            <div>
              <div class="video-num">VIDEO #${originalIdx}</div>
              <h3 class="video-title">${escapeHtml(v.title)}</h3>
              <div class="video-team">${escapeHtml(v.team || 'Peserta BCA KCU Serang')}</div>
            </div>
            <div class="video-frame-wrap">${mediaHtml}</div>
            <div class="video-card-actions">
              <button
                type="button"
                class="btn ${isSelected ? 'btn-primary' : 'btn-ghost'} btn-sm btn-pick"
                data-pick-video="${escapeHtml(v.id)}"
                ${canPick ? '' : 'disabled'}
              >
                ${isSelected ? 'Dipilih ✓' : 'Pilih Video Ini'}
              </button>
              ${
                viewUrl
                  ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(viewUrl)}" target="_blank" rel="noopener noreferrer">Buka Drive</a>`
                  : ''
              }
            </div>
          </article>
        `;
      })
      .join('');

    const picked = videos.find((v) => v.id === selectedVideoId);
    selectedBanner.textContent = picked ? `Pilihan: ${picked.title}` : 'Belum ada video dipilih';
    submitBtn.disabled = !picked || !state.isOpen || state.hasVoted || isCountingDown;
  }

  function renderQuickCountTab(state) {
    const hiddenNotice = document.getElementById('qcHiddenNotice');
    const content = document.getElementById('qcContent');
    const isVisible = Boolean(state.showQuickCount);

    hiddenNotice.hidden = isVisible;
    content.hidden = !isVisible;
    if (!isVisible) return;

    document.getElementById('qcSessionLabel').textContent = `Live Quick Count — ${state.activeSessionLabel || ''}`;
    document.getElementById('qcTotalVotes').textContent = `${state.totalVotes || 0} Suara`;

    const videos = [...(state.videos || [])].sort((a, b) => Number(b.votes || 0) - Number(a.votes || 0));
    const total = Number(state.totalVotes || 0);
    const listEl = document.getElementById('qcList');

    if (videos.length === 0) {
      listEl.innerHTML = '<div class="card empty-state">Belum ada kandidat video.</div>';
      return;
    }

    listEl.innerHTML = videos
      .map((v, idx) => {
        const score = Number(v.votes || 0);
        const pct = total > 0 ? ((score / total) * 100).toFixed(1) : '0.0';
        return `
          <div class="qc-item">
            <div class="qc-item-top">
              <div><span class="qc-rank">#${idx + 1}</span> ${escapeHtml(v.title)} <small class="muted-text">${escapeHtml(v.team || '')}</small></div>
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

  function renderWinnersTab(state) {
    const hiddenNotice = document.getElementById('winnersHiddenNotice');
    const content = document.getElementById('winnersContent');
    const isVisible = Boolean(state.showWinnerReveal);

    hiddenNotice.hidden = isVisible;
    content.hidden = !isVisible;
    if (!isVisible) return;

    const isBestVideo = String(state.activeSession || '').toLowerCase().includes('best_video');
    document.getElementById('winnersSessionLabel').textContent = isBestVideo
      ? 'Pengumuman Best Video'
      : `Podium Pemenang — ${state.activeSessionLabel || ''}`;

    const ranked = [...(state.videos || [])].sort((a, b) => Number(b.votes || 0) - Number(a.votes || 0));
    const total = Number(state.totalVotes || 0);
    const podiumEl = document.getElementById('podiumContainer');

    const topCount = isBestVideo ? 1 : Math.min(3, ranked.length);
    const orderIdx = isBestVideo ? [0] : topCount === 3 ? [1, 0, 2] : [0, 1, 2].slice(0, topCount);

    podiumEl.innerHTML = orderIdx
      .map((idx) => {
        const item = ranked[idx];
        if (!item) return '';
        const rankNum = idx + 1;
        const isShown = isBestVideo ? revealStep >= 1 : revealStep >= 4 - rankNum;
        const badgeLabel = isBestVideo ? '🏆 BEST VIDEO' : rankNum === 1 ? '🥇 JUARA 1' : rankNum === 2 ? '🥈 JUARA 2' : '🥉 JUARA 3';
        const score = Number(item.votes || 0);
        const pct = total > 0 ? ((score / total) * 100).toFixed(1) : '0.0';

        return `
          <div class="podium-card podium-${rankNum} ${isShown ? '' : 'masked'}">
            <div class="podium-badge">${badgeLabel}</div>
            <h3 class="video-title">${isShown ? escapeHtml(item.title) : '???'}</h3>
            <div class="video-team">${isShown ? escapeHtml(item.team || '-') : 'Menunggu dibuka...'}</div>
            <div class="podium-score">${isShown ? score : '—'}</div>
            <div class="muted-text">${isShown ? `${pct}% suara` : 'Terkunci'}</div>
          </div>
        `;
      })
      .join('');

    const tbody = document.getElementById('winnersRankingBody');
    tbody.innerHTML = ranked
      .map((item, idx) => {
        const rankNum = idx + 1;
        const score = Number(item.votes || 0);
        const pct = total > 0 ? ((score / total) * 100).toFixed(1) : '0.0';
        const isHiddenRow = rankNum <= (isBestVideo ? 1 : 3) && !(isBestVideo ? revealStep >= 1 : revealStep >= 4 - rankNum);
        return `
          <tr>
            <td>#${rankNum}</td>
            <td>${isHiddenRow ? '<em>Menunggu reveal...</em>' : escapeHtml(item.title)}</td>
            <td>${isHiddenRow ? '-' : escapeHtml(item.team || '-')}</td>
            <td class="text-right">${isHiddenRow ? '-' : score}</td>
            <td class="text-right">${isHiddenRow ? '-' : `${pct}%`}</td>
          </tr>
        `;
      })
      .join('');
  }

  function renderAdminDashboard() {
    const loginBox = document.getElementById('adminLoginBox');
    const dashboard = document.getElementById('adminDashboard');
    const isLoggedIn = Boolean(adminPin && adminState);

    loginBox.hidden = isLoggedIn;
    dashboard.hidden = !isLoggedIn;
    if (!isLoggedIn) return;

    const totalVotes = (adminState.videos || []).reduce((sum, v) => sum + Number(v.votes || 0), 0);
    document.getElementById('adminStatusSummary').textContent =
      `Sesi: ${adminState.activeSessionLabel} (${adminState.activeSession}) • Voting: ${adminState.isOpen ? 'DIBUKA' : 'DITUTUP'} • ` +
      `Quick Count: ${adminState.showQuickCount ? 'TAMPIL' : 'TERSEMBUNYI'} • Pemenang: ${adminState.showWinnerReveal ? 'TAMPIL' : 'TERSEMBUNYI'} • ` +
      `${(adminState.videos || []).length} video • ${totalVotes} suara`;

    document.getElementById('btnToggleOpen').textContent = adminState.isOpen ? 'Tutup Voting' : 'Buka Voting Langsung';
    document.getElementById('btnToggleQc').textContent = adminState.showQuickCount ? 'Sembunyikan Quick Count' : 'Tampilkan Quick Count';
    document.getElementById('btnToggleWinners').textContent = adminState.showWinnerReveal ? 'Sembunyikan Pemenang' : 'Tampilkan Pemenang';

    const keyInput = document.getElementById('adminSessionKeyInput');
    const labelInput = document.getElementById('adminSessionLabelInput');
    if (document.activeElement !== keyInput) keyInput.value = adminState.activeSession || '';
    if (document.activeElement !== labelInput) labelInput.value = adminState.activeSessionLabel || '';

    document.getElementById('adminVideoCount').textContent = String((adminState.videos || []).length);

    renderLiveAuditLog();
  }

  function renderLiveAuditLog() {
    const tbody = document.getElementById('liveAuditBody');
    if (!tbody || !adminState) return;

    const q = (document.getElementById('auditSearchInput')?.value || '').trim().toLowerCase();
    const audit = Array.isArray(adminState.auditLog) ? [...adminState.auditLog].reverse() : [];
    const filtered = q
      ? audit.filter((a) => `${a.name} ${a.unit} ${a.videoTitle} ${a.devId}`.toLowerCase().includes(q))
      : audit;

    if (filtered.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="text-center muted-text">Belum ada suara pada sesi aktif ini.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered
      .map(
        (a, idx) => `
        <tr>
          <td>${idx + 1}</td>
          <td>${escapeHtml(a.name || '-')}</td>
          <td>${escapeHtml(a.unit || '-')}</td>
          <td>${escapeHtml(a.videoTitle || a.videoId || '-')}</td>
          <td><small>${escapeHtml(formatDateTime(a.at))}</small></td>
          <td><small class="muted-text">${escapeHtml(String(a.devId || '').slice(0, 12))}</small></td>
          <td>
            <button type="button" class="btn btn-danger btn-sm" data-del-vote="${escapeHtml(a.id)}">Hapus</button>
          </td>
        </tr>`
      )
      .join('');
  }

  async function fetchPublicState() {
    const devId = getDeviceId();
    const res = await fetch(`/api/vote?devId=${encodeURIComponent(devId)}`, { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      throw new Error(data.error || 'Gagal memuat status voting.');
    }

    updateServerClockOffset(data.serverTime);
    publicState = data;
    renderHeader(data);
    renderVoteTab(data);
    renderQuickCountTab(data);
    renderWinnersTab(data);
    checkCountdown(data);
    processLiveFeedToasts(data.recentFeed);
  }

  async function fetchAdminState() {
    if (!adminPin) return;
    const res = await fetch('/api/vote?admin=1', {
      headers: { 'x-admin-pin': adminPin },
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) {
      if (res.status === 401) {
        adminPin = '';
        adminState = null;
        sessionStorage.removeItem(ADMIN_PIN_KEY);
        renderAdminDashboard();
      }
      throw new Error(data.error || 'Gagal memuat panel admin.');
    }
    adminState = data.state;
    renderAdminDashboard();
  }

  async function adminMutate(subAction, payload = {}) {
    if (!adminPin) throw new Error('PIN Admin belum diisi.');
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
      throw new Error(data.error || 'Gagal memperbarui state admin.');
    }
    adminState = data.state;
    renderAdminDashboard();
    await fetchPublicState();
    return data;
  }

  async function submitVote() {
    const name = document.getElementById('voterName').value.trim();
    const unit = document.getElementById('voterUnit').value.trim();
    if (name.length < 2) {
      alert('Masukkan Nama Lengkap minimal 2 karakter.');
      return;
    }
    if (!unit) {
      alert('Masukkan Unit / Bagian / Jabatan.');
      return;
    }
    if (!selectedVideoId) {
      alert('Pilih salah satu video terlebih dahulu.');
      return;
    }

    const picked = (publicState?.videos || []).find((v) => v.id === selectedVideoId);
    if (!confirm(`Kirim 1 hak suara kamu untuk:\n"${picked?.title || 'Video'}"\n\nSuara tidak bisa diubah setelah dikirim.`)) {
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
      await fetchPublicState();
    } catch (err) {
      alert(err.message);
    } finally {
      btn.textContent = 'Kirim Suara';
      if (publicState) renderVoteTab(publicState);
    }
  }

  function exportLiveCsv() {
    if (!adminState) return;
    const videos = [...(adminState.videos || [])].sort((a, b) => Number(b.votes || 0) - Number(a.votes || 0));
    const audit = Array.isArray(adminState.auditLog) ? adminState.auditLog : [];
    const lines = [
      ['SESI AKTIF', adminState.activeSessionLabel, adminState.activeSession, formatDateTime(new Date().toISOString())].map(csvCell).join(','),
      '',
      ['RANK', 'VIDEO', 'TIM / UNIT', 'TOTAL SUARA'].map(csvCell).join(','),
      ...videos.map((v, i) => [i + 1, v.title, v.team || '-', Number(v.votes || 0)].map(csvCell).join(',')),
      '',
      ['NO', 'NAMA', 'UNIT', 'PILIHAN VIDEO', 'WAKTU', 'DEVICE_ID'].map(csvCell).join(','),
      ...audit.map((a, i) => [i + 1, a.name, a.unit, a.videoTitle, a.at, a.devId].map(csvCell).join(',')),
    ];
    const blob = new Blob([`\uFEFF${lines.join('\r\n')}`], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `live-voting-${adminState.activeSession || 'session'}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function openQrModal() {
    const shareUrl = `${window.location.origin}${window.location.pathname}`;
    const img = document.getElementById('qrImage');
    const urlEl = document.getElementById('qrFallbackUrl');
    img.src = `https://api.qrserver.com/v1/create-qr-code/?size=300x300&margin=8&data=${encodeURIComponent(shareUrl)}`;
    img.onerror = () => {
      img.style.display = 'none';
    };
    img.onload = () => {
      img.style.display = 'block';
    };
    urlEl.textContent = shareUrl;
    document.getElementById('qrModal').hidden = false;
  }

  function bindEvents() {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    document.getElementById('searchVideoInput')?.addEventListener('input', () => {
      if (publicState) renderVoteTab(publicState);
    });

    document.getElementById('videoGrid')?.addEventListener('click', (e) => {
      const openBtn = e.target.closest('button[data-open-video]');
      if (openBtn) {
        openedVideoIds.add(openBtn.dataset.openVideo);
        if (publicState) renderVoteTab(publicState);
        return;
      }
      const pickBtn = e.target.closest('button[data-pick-video]');
      if (pickBtn) {
        selectedVideoId = pickBtn.dataset.pickVideo;
        if (publicState) renderVoteTab(publicState);
      }
    });

    document.getElementById('btnSubmitVote')?.addEventListener('click', submitVote);

    // QR & Proyektor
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
      document.body.classList.add('projector-mode');
      document.getElementById('btnExitProjector').hidden = false;
      switchTab('quickcount');
    });
    document.getElementById('btnExitProjector')?.addEventListener('click', () => {
      document.body.classList.remove('projector-mode');
      document.getElementById('btnExitProjector').hidden = true;
    });

    // Podium Reveal
    document.getElementById('btnRevealNext')?.addEventListener('click', () => {
      revealStep = Math.min(3, revealStep + 1);
      if (publicState) renderWinnersTab(publicState);
    });
    document.getElementById('btnRevealAll')?.addEventListener('click', () => {
      revealStep = 3;
      if (publicState) renderWinnersTab(publicState);
    });
    document.getElementById('btnResetReveal')?.addEventListener('click', () => {
      revealStep = 0;
      if (publicState) renderWinnersTab(publicState);
    });

    // Admin Login / Logout
    document.getElementById('btnAdminLogin')?.addEventListener('click', async () => {
      const pin = document.getElementById('adminPinInput').value.trim();
      const msgEl = document.getElementById('adminLoginMsg');
      msgEl.textContent = '';
      if (!pin) {
        msgEl.textContent = 'PIN Admin wajib diisi.';
        return;
      }
      adminPin = pin;
      try {
        await fetchAdminState();
        sessionStorage.setItem(ADMIN_PIN_KEY, pin);
        document.getElementById('adminPinInput').value = '';
        await window.BackupAdmin?.loadList();
      } catch (err) {
        adminPin = '';
        msgEl.textContent = err.message;
      }
    });

    document.getElementById('btnAdminLogout')?.addEventListener('click', () => {
      adminPin = '';
      adminState = null;
      sessionStorage.removeItem(ADMIN_PIN_KEY);
      renderAdminDashboard();
    });

    // Kontrol Admin
    document.getElementById('btnToggleOpen')?.addEventListener('click', () => {
      adminMutate('toggle_open', { isOpen: !adminState?.isOpen }).catch((e) => alert(e.message));
    });
    document.getElementById('btnCountdown5')?.addEventListener('click', () => {
      adminMutate('trigger_countdown', { seconds: 5 }).catch((e) => alert(e.message));
    });
    document.getElementById('btnCountdown10')?.addEventListener('click', () => {
      adminMutate('trigger_countdown', { seconds: 10 }).catch((e) => alert(e.message));
    });
    document.getElementById('btnToggleQc')?.addEventListener('click', () => {
      adminMutate('toggle_quick_count', { showQuickCount: !adminState?.showQuickCount }).catch((e) => alert(e.message));
    });
    document.getElementById('btnToggleWinners')?.addEventListener('click', () => {
      adminMutate('toggle_winner_reveal', { showWinnerReveal: !adminState?.showWinnerReveal }).catch((e) => alert(e.message));
    });
    document.getElementById('btnResetVotesOnly')?.addEventListener('click', () => {
      const typed = prompt('Suara sesi ini akan di-AUTO-BACKUP dulu lalu direset ke 0 (status DITUTUP).\n\nKetik RESET untuk konfirmasi:');
      if (typed !== 'RESET') return;
      adminMutate('reset_votes_only', {})
        .then(() => {
          window.BackupAdmin?.loadList().catch(() => {});
          alert('Suara berhasil direset ke 0 (salinan aman sudah tersimpan di tabel backup).');
        })
        .catch((e) => alert(e.message));
    });

    document.getElementById('btnSaveSessionInfo')?.addEventListener('click', () => {
      const activeSession = document.getElementById('adminSessionKeyInput').value.trim();
      const activeSessionLabel = document.getElementById('adminSessionLabelInput').value.trim();
      if (!activeSession || !activeSessionLabel) {
        alert('Kode dan nama sesi wajib diisi.');
        return;
      }
      adminMutate('update_session_info', { activeSession, activeSessionLabel })
        .then(() => showToast('Identitas sesi diperbarui.'))
        .catch((e) => alert(e.message));
    });

    // Kelola Daftar Video
    document.getElementById('btnLoadCurrentVideosToBox')?.addEventListener('click', () => {
      const text = window.VideoHelpers?.formatVideosToBulkText(adminState?.videos || []) || '';
      document.getElementById('adminVideosBulkInput').value = text;
    });

    document.getElementById('btnSaveVideos')?.addEventListener('click', () => {
      const raw = document.getElementById('adminVideosBulkInput').value;
      const parsed = window.VideoHelpers?.parseVideoBulkText(raw) || [];
      if (parsed.length === 0) {
        alert('Isi minimal 1 baris video dengan format: Judul | Link Drive | Tim');
        return;
      }
      const existingById = new Map((adminState?.videos || []).map((v) => [v.id, v]));
      const existingByTitle = new Map((adminState?.videos || []).map((v) => [String(v.title).toLowerCase(), v]));
      const merged = parsed.map((v) => {
        const old = existingById.get(v.id) || existingByTitle.get(v.title.toLowerCase());
        return { ...v, votes: old ? Number(old.votes || 0) : 0 };
      });
      adminMutate('set_videos', { videos: merged, preserveVotes: true })
        .then(() => alert(`Daftar ${merged.length} video berhasil disimpan (suara lama tetap terjaga).`))
        .catch((e) => alert(e.message));
    });

    document.getElementById('btnSaveVideosReset')?.addEventListener('click', () => {
      const raw = document.getElementById('adminVideosBulkInput').value;
      const parsed = window.VideoHelpers?.parseVideoBulkText(raw) || [];
      if (parsed.length === 0) {
        alert('Isi minimal 1 baris video dengan format: Judul | Link Drive | Tim');
        return;
      }
      const typed = prompt(`Daftar video lama & skor akan di-AUTO-BACKUP dulu, lalu diganti ${parsed.length} video baru (skor 0, status DITUTUP).\n\nKetik GANTI untuk lanjut:`);
      if (typed !== 'GANTI') return;
      adminMutate('set_videos', { videos: parsed, preserveVotes: false })
        .then(() => {
          window.BackupAdmin?.loadList().catch(() => {});
          alert(`Daftar ${parsed.length} video baru tersimpan dan suara direset ke 0.`);
        })
        .catch((e) => alert(e.message));
    });

    // Audit Log Live
    document.getElementById('auditSearchInput')?.addEventListener('input', renderLiveAuditLog);
    document.getElementById('btnExportLiveCsv')?.addEventListener('click', exportLiveCsv);
    document.getElementById('liveAuditBody')?.addEventListener('click', (e) => {
      const delBtn = e.target.closest('button[data-del-vote]');
      if (!delBtn) return;
      if (!confirm('Hapus 1 entri vote ini? Skor video terkait akan dikurangi 1 dan perangkat tersebut bisa memilih ulang.')) return;
      adminMutate('remove_single_vote', { voteId: delBtn.dataset.delVote })
        .then(() => showToast('1 entri vote berhasil dihapus.'))
        .catch((err) => alert(err.message));
    });
  }

  async function init() {
    window.BackupAdmin?.init({
      getPin: () => adminPin,
      getCurrentState: () => adminState,
      onStateChanged: () => {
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
      try {
        await fetchAdminState();
        await window.BackupAdmin?.loadList();
      } catch {
        // biarkan tampil form login
      }
    }

    setInterval(() => {
      if (document.hidden) return;
      fetchPublicState().catch(() => {});
      if (adminPin && activeTab === 'admin') {
        fetchAdminState().catch(() => {});
      }
    }, POLL_INTERVAL_MS);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
