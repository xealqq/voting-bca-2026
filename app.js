const API_URL = '/api/vote';
const POLL_MS = 2500;
const DEVICE_KEY = 'bca_voting_device_id_2026';
const THEME_KEY = 'bca_voting_theme_2026_light_v1';
const DRIVE_MODE_KEY = 'bca_drive_embed_mode_2026';
const AUTO_RENUMBER_KEY = 'bca_auto_renumber_2026';

let adminToken = '';
let selectedVideoId = '';
let activeTab = 'vote';
let pollTimer = null;
let countdownTimer = null;
let closeCountdownInterval = null;
let revealSuspenseTimer = null;
let lastState = null;
let lastSessionKey = '';
let lastRenderedVotesKey = '';
let lastRenderedVideosKey = '';
let lastCountdownTrigger = 0;
let revealStep = 0; // 0 = tersembunyi, 1 = juara 3, 2 = juara 2, 3 = juara 1
let lastRevealedStep = 0;
let isAdminPreviewMode = false;
let adminDriveEmbedMode = false; // default: layar hitam anti-spoiler
let draggedVideoId = '';
let lastServerCloseAt = 0;
let autoClosedForTarget = 0;
let activePlayerKey = '';

const $ = (id) => document.getElementById(id);

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(msg, ms = 3200) {
  const box = $('toastContainer');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateY(8px)';
    el.style.transition = '0.2s ease';
    setTimeout(() => el.remove(), 220);
  }, ms);
}

/* ===== TEMA TERANG (DEFAULT) / GELAP ===== */
function applyTheme(theme) {
  const mode = theme === 'dark' ? 'dark' : 'light';
  document.body.setAttribute('data-theme', mode);
  try {
    localStorage.setItem(THEME_KEY, mode);
  } catch {}

  const btn = $('btnThemeToggle');
  if (btn) {
    btn.textContent = mode === 'light' ? '🌙 Gelap' : '☀️ Terang';
  }
}

function bindThemeToggle() {
  $('btnThemeToggle')?.addEventListener('click', () => {
    const current = document.body.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    applyTheme(current === 'light' ? 'dark' : 'light');
  });
}

/* ===== DEVICE ID ===== */
function getDeviceId() {
  try {
    let id = localStorage.getItem(DEVICE_KEY);
    if (!id) {
      id = 'dev_' + Math.random().toString(36).slice(2, 10) + '_' + Date.now().toString(36);
      localStorage.setItem(DEVICE_KEY, id);
    }
    return id;
  } catch {
    return 'dev_fallback_' + Date.now().toString(36);
  }
}

function getVotedSessionStorageKey(sessionKey) {
  return `bca_voted_session_${sessionKey || 'default'}`;
}

function hasVotedLocally(sessionKey) {
  try {
    return Boolean(localStorage.getItem(getVotedSessionStorageKey(sessionKey)));
  } catch {
    return false;
  }
}

function markVotedLocally(sessionKey, videoId) {
  try {
    localStorage.setItem(getVotedSessionStorageKey(sessionKey), JSON.stringify({ videoId, at: Date.now() }));
  } catch {}
}

function clearVotedLocally(sessionKey) {
  try {
    localStorage.removeItem(getVotedSessionStorageKey(sessionKey));
  } catch {}
}

/* ===== API CALLER ===== */
async function apiGet(action) {
  const sep = API_URL.includes('?') ? '&' : '?';
  const res = await fetch(`${API_URL}${sep}action=${encodeURIComponent(action)}&_=${Date.now()}`, {
    cache: 'no-store'
  });
  return res.json();
}

async function apiPost(payload) {
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(payload)
  });
  return res.json();
}

/* ===== VIDEO HELPERS (ID PERMANEN & ANTI-SPOILER) ===== */
function normalizeVideoId(raw, fallbackIdx = 0) {
  const cleaned = String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '');
  if (cleaned) return cleaned;
  return 'V' + String(fallbackIdx + 1).padStart(2, '0');
}

function getDriveFileId(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  let m = s.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (m) return m[1];
  m = s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (m) return m[1];
  m = s.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (m) return m[1];
  return '';
}

function getYouTubeId(url) {
  const s = String(url || '').trim();
  if (!s) return '';
  let m = s.match(/youtu\.be\/([a-zA-Z0-9_-]{6,})/);
  if (m) return m[1];
  m = s.match(/[?&]v=([a-zA-Z0-9_-]{6,})/);
  if (m) return m[1];
  m = s.match(/\/embed\/([a-zA-Z0-9_-]{6,})/);
  if (m) return m[1];
  return '';
}

function isDirectVideoUrl(url) {
  return /\.(mp4|webm|ogg|mov)(\?.*)?$/i.test(String(url || '').trim());
}

function buildEmbedSrc(url) {
  const raw = String(url || '').trim();
  if (!raw) return '';
  const driveId = getDriveFileId(raw);
  if (driveId) return `https://drive.google.com/file/d/${driveId}/preview`;
  const ytId = getYouTubeId(raw);
  if (ytId) return `https://www.youtube-nocookie.com/embed/${ytId}?rel=0`;
  return raw;
}

function getSortedVideos(state) {
  const list = Array.isArray(state?.videos) ? state.videos.slice() : [];
  list.sort((a, b) => {
    const oa = Number(a?.order);
    const ob = Number(b?.order);
    if (Number.isFinite(oa) && Number.isFinite(ob) && oa !== ob) return oa - ob;
    return 0;
  });
  return list.map((v, idx) => ({
    ...v,
    id: normalizeVideoId(v?.id, idx),
    order: Number.isFinite(Number(v?.order)) && Number(v?.order) > 0 ? Number(v.order) : idx + 1,
    label: String(v?.label || '').trim() || `VIDEO #${idx + 1}`,
    title: String(v?.title || '').trim(),
    team: String(v?.team || '').trim(),
    desc: String(v?.desc || '').trim(),
    url: String(v?.url || '').trim()
  }));
}

function getVisibleVideosForVoting(state) {
  const all = getSortedVideos(state);
  const runoff = state?.runoff;
  if (runoff && runoff.active && Array.isArray(runoff.videoIds) && runoff.videoIds.length > 0) {
    const set = new Set(runoff.videoIds.map((x) => String(x).toUpperCase()));
    const filtered = all.filter((v) => set.has(String(v.id).toUpperCase()));
    if (filtered.length > 0) return filtered;
  }
  return all;
}

function isVideoHiddenByAdmin(state) {
  return Boolean(state?.videosHidden);
}

function isAdminLoggedIn() {
  return Boolean(adminToken);
}

function syncAdminDriveModeButton() {
  const btn = $('btnDriveModeToggle');
  if (!btn) return;
  btn.hidden = !isAdminLoggedIn();
  btn.textContent = adminDriveEmbedMode ? 'Mode Drive Admin: Embed' : 'Mode Drive Admin: Layar Hitam';
}

/* ===== TIE-BREAKER & RANKING ===== */
function computeRanking(state) {
  const videos = getSortedVideos(state);
  const votes = state?.votes && typeof state.votes === 'object' ? state.votes : {};
  const totalVotes = Object.values(votes).reduce((a, b) => a + (Number(b) || 0), 0);

  const rows = videos.map((v, idx) => {
    const count = Number(votes[v.id] ?? votes[v.title] ?? 0) || 0;
    const pct = totalVotes > 0 ? (count / totalVotes) * 100 : 0;
    return { ...v, _idx: idx, votes: count, pct };
  });

  rows.sort((a, b) => {
    if (b.votes !== a.votes) return b.votes - a.votes;
    return a.order - b.order;
  });

  const countFreq = {};
  rows.forEach((r) => {
    countFreq[r.votes] = (countFreq[r.votes] || 0) + 1;
  });

  rows.forEach((r, i) => {
    r.rank = i + 1;
    r.isTied = r.votes > 0 && countFreq[r.votes] > 1;
    r.isZero = r.votes <= 0;
  });

  return { rows, totalVotes };
}

function findTieGroups(rows) {
  const map = new Map();
  rows.forEach((r) => {
    if (r.votes <= 0) return;
    if (!map.has(r.votes)) map.set(r.votes, []);
    map.get(r.votes).push(r);
  });
  return Array.from(map.entries())
    .filter(([, arr]) => arr.length > 1)
    .sort((a, b) => b[0] - a[0])
    .map(([votes, items]) => ({ votes, items }));
}

/* ===== TABS & PROJECTOR ===== */
function switchTab(tabName) {
  if (tabName === 'admin' && !isAdminLoggedIn()) tabName = 'vote';
  activeTab = tabName;
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
  if (lastState) renderAll(lastState);
}

function bindTabs() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
}

function bindProjectorButton() {
  $('btnProjector')?.addEventListener('click', () => {
    document.body.classList.toggle('projector-mode');
    showToast(document.body.classList.contains('projector-mode') ? 'Mode Proyektor aktif' : 'Mode Proyektor nonaktif');
  });
}

function bindSecretAdminLogo() {
  let clicks = 0;
  let timer = null;
  $('bcaLogoSecret')?.addEventListener('click', () => {
    clicks += 1;
    clearTimeout(timer);
    timer = setTimeout(() => { clicks = 0; }, 1100);
    if (clicks >= 3) {
      clicks = 0;
      const navAdmin = $('navAdminTabBtn');
      if (navAdmin) navAdmin.hidden = false;
      switchTab('admin');
      showToast('Panel Admin dibuka');
    }
  });
}

/* ===== COUNTDOWN BUKA & TUTUP ===== */
function triggerCountdownOverlay(seconds = 5, tag = 'VOTING AKAN DIBUKA', label = 'Siapkan pilihan terbaikmu!') {
  clearInterval(countdownTimer);
  const ov = $('countdownOverlay');
  const numEl = $('countdownNumber');
  const tagEl = $('countdownTag');
  const lblEl = $('countdownLabel');
  if (!ov || !numEl) return;

  let cur = Math.max(1, Number(seconds) || 5);
  if (tagEl) tagEl.textContent = tag;
  if (lblEl) lblEl.textContent = label;
  numEl.textContent = String(cur);
  ov.hidden = false;

  countdownTimer = setInterval(() => {
    cur -= 1;
    if (cur <= 0) {
      clearInterval(countdownTimer);
      ov.hidden = true;
      return;
    }
    numEl.textContent = String(cur);
  }, 1000);
}

function syncGlobalCloseCountdown(state) {
  const closeAt = Number(state?.closeCountdownAt || 0);
  const bar = $('globalCloseCountdownBar');
  const banner = $('closeCountdownBanner');
  const timeEl = $('globalCloseCountdownTime');
  const inlineEl = $('closeCountdownInlineTimer');
  const cancelBtn = $('btnCancelCloseCountdown');
  const noteEl = $('closeCountdownAdminNote');

  clearInterval(closeCountdownInterval);

  if (!closeAt || !state?.isOpen) {
    lastServerCloseAt = 0;
    if (bar) bar.hidden = true;
    if (banner) banner.hidden = true;
    if (cancelBtn) cancelBtn.hidden = true;
    if (noteEl) noteEl.textContent = 'Tidak ada countdown penutupan aktif.';
    return;
  }

  lastServerCloseAt = closeAt;
  if (cancelBtn) cancelBtn.hidden = false;

  const tick = async () => {
    const remMs = Math.max(0, closeAt - Date.now());
    const remSec = Math.ceil(remMs / 1000);

    if (bar) bar.hidden = false;
    if (banner) banner.hidden = false;
    if (timeEl) timeEl.textContent = `00:${String(remSec).padStart(2, '0')}`;
    if (inlineEl) inlineEl.textContent = String(remSec);
    if (noteEl) noteEl.textContent = `Countdown aktif: otomatis tutup dalam ${remSec} detik.`;

    if (remMs <= 0 && autoClosedForTarget !== closeAt) {
      autoClosedForTarget = closeAt;
      clearInterval(closeCountdownInterval);
      if (bar) bar.hidden = true;
      if (banner) banner.hidden = true;
      try {
        await apiPost({ action: 'auto_close_if_expired', sessionKey: state.sessionKey });
      } catch {}
      await refreshAll();
    }
  };

  tick();
  closeCountdownInterval = setInterval(tick, 250);
}

/* ===== RENDER BILIK VOTING ===== */
function renderVideoPlayerInner(video, state) {
  const url = video.url;
  if (!url) {
    return `<div class="video-placeholder">Link video belum diatur panitia.</div>`;
  }
  if (isDirectVideoUrl(url)) {
    return `<video controls preload="metadata" playsinline controlsList="nodownload" src="${escapeHtml(url)}"></video>`;
  }

  const driveId = getDriveFileId(url);
  const embedSrc = buildEmbedSrc(url);
  const isAdminEmbed = isAdminLoggedIn() && adminDriveEmbedMode && driveId;
  const playerKey = `${state.sessionKey || 'main'}_${video.id}`;
  const isActivated = activePlayerKey === playerKey || isAdminEmbed;

  if (isActivated && embedSrc) {
    return `
      <iframe
        src="${escapeHtml(embedSrc)}"
        allow="autoplay; encrypted-media; fullscreen"
        allowfullscreen
        loading="lazy"
        referrerpolicy="no-referrer-when-downgrade"
      ></iframe>
    `;
  }

  return `
    <div class="drive-poster-box">
      <div class="drive-poster-overlay">
        <button type="button" class="btn-play-poster" data-play-key="${escapeHtml(playerKey)}" data-video-id="${escapeHtml(video.id)}">
          ▶ Putar Video (${escapeHtml(video.id)})
        </button>
        <a class="drive-poster-ext" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">Buka di tab baru ↗</a>
      </div>
    </div>
  `;
}

function renderVoteTab(state) {
  const isAdmin = isAdminLoggedIn();
  const hiddenByAdmin = isVideoHiddenByAdmin(state);
  const isOpen = Boolean(state?.isOpen);
  const sessionKey = state?.sessionKey || 'main_2026';
  const alreadyVoted = !isAdmin && hasVotedLocally(sessionKey);

  const previewBanner = $('adminVotePreviewNotice');
  if (previewBanner) {
    if (isAdmin && (hiddenByAdmin || !isOpen)) {
      previewBanner.hidden = false;
      previewBanner.textContent = `Mode Pratinjau Admin — Status saat ini: ${isOpen ? 'TERBUKA' : 'DITUTUP'}${hiddenByAdmin ? ' • Akses video disembunyikan dari peserta' : ''}.`;
    } else {
      previewBanner.hidden = true;
    }
  }

  const runoff = state?.runoff;
  const runoffBanner = $('runoffActiveBanner');
  if (runoffBanner) {
    runoffBanner.hidden = !(runoff && runoff.active);
    if (runoff && runoff.active) {
      $('runoffActiveInfo').textContent = `Adu ulang untuk ${runoff.videoIds.length} video seri (${runoff.videoIds.join(', ')}).`;
    }
  }

  $('voterVideosHiddenNotice').hidden = isAdmin || !hiddenByAdmin;
  $('voterClosedNotice').hidden = isAdmin || hiddenByAdmin || isOpen || alreadyVoted;
  $('voterCountdownNotice').hidden = true;
  $('alreadyVotedCard').hidden = !alreadyVoted;
  $('voterForm').hidden = !isAdmin && (hiddenByAdmin || !isOpen || alreadyVoted);
  $('voteToolbar').hidden = !isAdmin && (hiddenByAdmin || !isOpen);

  const grid = $('videoGrid');
  if (!grid) return;

  if (!isAdmin && hiddenByAdmin) {
    grid.innerHTML = '';
    lastRenderedVideosKey = 'HIDDEN';
  } else {
    const q = String($('searchVideoInput')?.value || '').trim().toLowerCase();
    const videos = getVisibleVideosForVoting(state).filter((v) => {
      if (!q) return true;
      return `${v.id} ${v.label} ${v.title} ${v.team} ${v.desc}`.toLowerCase().includes(q);
    });

    const videosKey = JSON.stringify(videos.map((v) => [v.id, v.order, v.label, v.title, v.team, v.desc, v.url])) + `|${activePlayerKey}|${isOpen}|${alreadyVoted}|${isAdmin}|${adminDriveEmbedMode}`;
    if (videosKey !== lastRenderedVideosKey) {
      lastRenderedVideosKey = videosKey;
      if (videos.length === 0) {
        grid.innerHTML = `<div class="card empty-state">Tidak ada video yang cocok.</div>`;
      } else {
        grid.innerHTML = videos.map((v) => {
          const isSelected = selectedVideoId === v.id;
          const canPick = isOpen && !alreadyVoted && !isAdmin;
          const pickLabel = isSelected ? '✓ Terpilih' : 'Pilih Video Ini';
          return `
            <article class="video-card ${isSelected ? 'selected' : ''}" data-video-id="${escapeHtml(v.id)}">
              <div class="video-card-head">
                <div class="video-card-meta">
                  <span class="video-num">${escapeHtml(v.label)} • ${escapeHtml(v.id)}</span>
                  ${v.title ? `<h3 class="video-title">${escapeHtml(v.title)}</h3>` : ''}
                  ${v.team ? `<div class="video-team">${escapeHtml(v.team)}</div>` : ''}
                  ${v.desc ? `<div class="video-desc">${escapeHtml(v.desc)}</div>` : ''}
                </div>
                ${v.url ? `<a class="drive-corner-link" href="${escapeHtml(v.url)}" target="_blank" rel="noopener noreferrer">Link ↗</a>` : ''}
              </div>
              <div class="video-frame-wrap">
                ${renderVideoPlayerInner(v, state)}
              </div>
              <div class="video-pick-center">
                <button
                  type="button"
                  class="btn btn-pick ${isSelected ? 'is-selected' : ''}"
                  data-pick-id="${escapeHtml(v.id)}"
                  ${canPick ? '' : 'disabled'}
                >${pickLabel}</button>
              </div>
            </article>
          `;
        }).join('');
      }
    }
  }

  const banner = $('selectedVideoBanner');
  const submitBtn = $('btnSubmitVote');
  const chosen = getSortedVideos(state).find((v) => v.id === selectedVideoId);
  if (banner) {
    banner.textContent = chosen
      ? `Terpilih: ${chosen.label} (${chosen.id})${chosen.title ? ' — ' + chosen.title : ''}`
      : 'Belum ada video dipilih';
  }
  if (submitBtn) {
    if (isAdmin) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Mode Admin (Pratinjau)';
    } else if (alreadyVoted) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Suara Sudah Tercatat';
    } else if (!isOpen) {
      submitBtn.disabled = true;
      submitBtn.textContent = 'Voting Ditutup Panitia';
    } else {
      submitBtn.disabled = !selectedVideoId;
      submitBtn.textContent = 'Kirim Suara';
    }
  }
}

function bindVoterEvents() {
  $('searchVideoInput')?.addEventListener('input', () => {
    lastRenderedVideosKey = '';
    if (lastState) renderVoteTab(lastState);
  });

  $('videoGrid')?.addEventListener('click', (e) => {
    const playBtn = e.target.closest('[data-play-key]');
    if (playBtn) {
      activePlayerKey = playBtn.dataset.playKey || '';
      lastRenderedVideosKey = '';
      if (lastState) renderVoteTab(lastState);
      return;
    }

    const pickBtn = e.target.closest('[data-pick-id]');
    if (pickBtn && !pickBtn.disabled) {
      selectedVideoId = pickBtn.dataset.pickId || '';
      lastRenderedVideosKey = '';
      if (lastState) renderVoteTab(lastState);
    }
  });

  $('btnSubmitVote')?.addEventListener('click', async () => {
    if (!lastState?.isOpen || isAdminLoggedIn()) return;
    const name = String($('voterName')?.value || '').trim();
    const unit = String($('voterUnit')?.value || '').trim();
    if (!name || !unit) {
      showToast('Isi Nama Lengkap dan Unit terlebih dahulu.');
      return;
    }
    if (!selectedVideoId) {
      showToast('Pilih 1 video terlebih dahulu.');
      return;
    }

    const btn = $('btnSubmitVote');
    btn.disabled = true;
    btn.textContent = 'Mengirim...';

    try {
      const res = await apiPost({
        action: 'vote',
        sessionKey: lastState.sessionKey,
        videoId: selectedVideoId,
        voterName: name,
        voterUnit: unit,
        deviceId: getDeviceId()
      });
      if (!res?.ok) {
        showToast(res?.error || 'Gagal mengirim suara.');
        btn.disabled = false;
        btn.textContent = 'Kirim Suara';
        return;
      }
      markVotedLocally(lastState.sessionKey, selectedVideoId);
      showToast('Terima kasih! Suara kamu sudah tercatat.');
      await refreshAll();
    } catch {
      showToast('Gangguan jaringan saat mengirim suara.');
      btn.disabled = false;
      btn.textContent = 'Kirim Suara';
    }
  });
}

/* ===== QUICK COUNT ===== */
function renderQuickCountTab(state) {
  const isAdmin = isAdminLoggedIn();
  const showQc = Boolean(state?.showQuickCount) || isAdmin;
  $('qcHiddenNotice').hidden = showQc;
  $('qcContent').hidden = !showQc;
  $('qcAdminPreviewNotice').hidden = !(isAdmin && !state?.showQuickCount);
  if (!showQc) return;

  const { rows, totalVotes } = computeRanking(state);
  $('qcSessionLabel').textContent = `Live Quick Count — ${state?.sessionLabel || state?.sessionKey || ''}`;
  $('qcTotalVotes').textContent = `${totalVotes} Suara`;

  const ties = findTieGroups(rows);
  const tieBanner = $('qcTieAlertBanner');
  if (tieBanner) {
    tieBanner.hidden = ties.length === 0;
    if (ties.length > 0) {
      tieBanner.textContent = '⚔️ Terdeteksi suara seri: ' + ties.map((t) => `${t.items.map((x) => x.id).join(' & ')} (${t.votes} suara)`).join(' • ');
    }
  }

  const maxVotes = Math.max(1, ...rows.map((r) => r.votes));
  const listEl = $('qcList');
  if (!listEl) return;

  if (rows.length === 0) {
    listEl.innerHTML = `<div class="card empty-state">Belum ada video kandidat.</div>`;
    return;
  }

  listEl.innerHTML = rows.map((r) => {
    const widthPct = totalVotes > 0 ? Math.max(2, (r.votes / maxVotes) * 100) : 0;
    return `
      <div class="qc-item ${r.isTied ? 'is-tied' : ''}">
        <div class="qc-item-top">
          <div>
            <span class="qc-rank">#${r.rank}</span>
            <span class="pk-badge">${escapeHtml(r.id)}</span>
            <span>${escapeHtml(r.title || r.label)}</span>
            ${r.team ? `<span class="muted-text"> • ${escapeHtml(r.team)}</span>` : ''}
            ${r.isTied ? `<span class="tie-badge">SERI</span>` : ''}
            ${r.isZero ? `<span class="zero-badge">0 SUARA</span>` : ''}
          </div>
          <div>${r.votes} suara (${r.pct.toFixed(1)}%)</div>
        </div>
        <div class="qc-bar-track">
          <div class="qc-bar-fill" style="width:${widthPct.toFixed(1)}%"></div>
        </div>
      </div>
    `;
  }).join('');
}

/* ===== PODIUM & PEMENANG ===== */
function launchConfetti() {
  const canvas = $('confettiCanvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  const colors = ['#c8ff00', '#8582ff', '#00e5ff', '#ff3fa4', '#ffd166'];
  const pieces = Array.from({ length: 110 }, () => ({
    x: Math.random() * canvas.width,
    y: -20 - Math.random() * 220,
    w: 6 + Math.random() * 7,
    h: 4 + Math.random() * 6,
    vy: 2.5 + Math.random() * 4.5,
    vx: -2 + Math.random() * 4,
    rot: Math.random() * Math.PI * 2,
    vr: -0.12 + Math.random() * 0.24,
    color: colors[Math.floor(Math.random() * colors.length)]
  }));

  let frame = 0;
  function draw() {
    frame += 1;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    pieces.forEach((p) => {
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.vr;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      ctx.restore();
    });
    if (frame < 160) requestAnimationFrame(draw);
    else ctx.clearRect(0, 0, canvas.width, canvas.height);
  }
  requestAnimationFrame(draw);
}

function triggerRevealSuspense(targetRank, onDone) {
  const ov = $('revealSuspenseOverlay');
  const tag = $('revealSuspenseTag');
  const txt = $('revealSuspenseText');
  if (!ov || !txt) {
    onDone?.();
    return;
  }
  clearTimeout(revealSuspenseTimer);
  if (tag) tag.textContent = `MEMBUKA JUARA ${targetRank}`;
  txt.textContent = '3';
  ov.hidden = false;

  let n = 3;
  const iv = setInterval(() => {
    n -= 1;
    if (n > 0) {
      txt.textContent = String(n);
    } else {
      clearInterval(iv);
      ov.hidden = true;
      onDone?.();
    }
  }, 520);
}

function renderWinnersTab(state) {
  const isAdmin = isAdminLoggedIn();
  const showWinners = Boolean(state?.showWinners) || isAdmin;
  $('winnersHiddenNotice').hidden = showWinners;
  $('winnersContent').hidden = !showWinners;
  $('winnersAdminPreviewNotice').hidden = !(isAdmin && !state?.showWinners);
  if (!showWinners) return;

  const { rows, totalVotes } = computeRanking(state);
  $('winnersSessionLabel').textContent = `Podium Pemenang — ${state?.sessionLabel || state?.sessionKey || ''}`;

  const ties = findTieGroups(rows);
  const tieBanner = $('winnersTieAlertBanner');
  if (tieBanner) {
    tieBanner.hidden = ties.length === 0;
    if (ties.length > 0) {
      tieBanner.textContent = '⚠️ Penobatan juara tertahan pada nilai seri: ' + ties.map((t) => `${t.items.map((x) => x.id).join(' & ')} (${t.votes} suara)`).join(' • ');
    }
  }

  const nextBtn = $('btnRevealNext');
  if (nextBtn) {
    if (revealStep === 0) nextBtn.textContent = 'Buka Juara 3';
    else if (revealStep === 1) nextBtn.textContent = 'Buka Juara 2';
    else if (revealStep === 2) nextBtn.textContent = 'Buka Juara 1';
    else nextBtn.textContent = 'Semua Terbuka';
    nextBtn.disabled = revealStep >= 3;
  }

  const podiumOrder = [
    { rank: 2, cls: 'podium-2', badge: 'Juara 2', reqStep: 2 },
    { rank: 1, cls: 'podium-1', badge: 'Juara 1', reqStep: 3 },
    { rank: 3, cls: 'podium-3', badge: 'Juara 3', reqStep: 1 }
  ];

  const podiumEl = $('podiumContainer');
  if (podiumEl) {
    podiumEl.innerHTML = podiumOrder.map((slot) => {
      const row = rows[slot.rank - 1];
      const revealed = revealStep >= slot.reqStep;
      const justRevealed = revealed && lastRevealedStep < slot.reqStep;
      const blocked = !row || row.votes <= 0 || row.isTied;

      if (!row) {
        return `<div class="podium-card ${slot.cls} masked"><div class="podium-badge">${slot.badge}</div><div>—</div></div>`;
      }

      const titleText = !revealed ? 'Menunggu Reveal...' : blocked ? (row.votes <= 0 ? 'Belum Ada Suara' : 'Seri — Perlu Adu Ulang') : (row.title || row.label);
      return `
        <div class="podium-card ${slot.cls} ${revealed ? 'revealed' : 'masked'} ${justRevealed ? 'just-revealed' : ''} ${blocked && revealed ? 'is-blocked' : ''}">
          <div class="podium-badge">${slot.badge}</div>
          <div class="pk-badge">${escapeHtml(row.id)}</div>
          <h3 class="video-title">${escapeHtml(titleText)}</h3>
          <div class="video-team">${revealed ? escapeHtml(row.team || '-') : ''}</div>
          <div class="podium-score">${revealed ? `${row.votes} Suara` : '???'}</div>
        </div>
      `;
    }).join('');
  }

  const tbody = $('winnersRankingBody');
  if (tbody) {
    tbody.innerHTML = rows.map((r) => {
      const status = r.votes <= 0 ? '0 Suara' : r.isTied ? 'Seri' : 'Eligible';
      return `
        <tr>
          <td>#${r.rank}</td>
          <td><code>${escapeHtml(r.id)}</code></td>
          <td>${escapeHtml(r.title || r.label)}</td>
          <td>${escapeHtml(r.team || '-')}</td>
          <td class="text-right">${r.votes}</td>
          <td class="text-right">${totalVotes > 0 ? r.pct.toFixed(1) : '0.0'}%</td>
          <td>${status}</td>
        </tr>
      `;
    }).join('');
  }
}

/* ===== ADMIN PANEL & VIDEO CRUD ===== */
function getAutoRenumberEnabled() {
  try {
    const v = localStorage.getItem(AUTO_RENUMBER_KEY);
    return v === null ? true : v === 'true';
  } catch {
    return true;
  }
}

function applyAutoLabelsIfEnabled(videos) {
  if (!getAutoRenumberEnabled()) return videos;
  return videos.map((v, idx) => ({
    ...v,
    order: idx + 1,
    label: `VIDEO #${idx + 1}`
  }));
}

async function saveVideosToServer(videos, resetVotes = false) {
  const res = await apiPost({
    action: 'admin_save_videos',
    pin: adminToken,
    sessionKey: lastState?.sessionKey,
    videos,
    resetVotes
  });
  if (!res?.ok) {
    showToast(res?.error || 'Gagal menyimpan daftar video.');
    return false;
  }
  showToast(resetVotes ? 'Daftar video disimpan & suara direset (auto-backup).' : 'Daftar video disimpan (ID permanen & suara terjaga).');
  await refreshAll();
  return true;
}

function renderAdminVideoList(state) {
  const listEl = $('adminVideoList');
  const countEl = $('adminVideoCount');
  if (!listEl) return;

  const videos = getSortedVideos(state);
  if (countEl) countEl.textContent = String(videos.length);

  const chk = $('chkAutoRenumber');
  if (chk) chk.checked = getAutoRenumberEnabled();

  if (videos.length === 0) {
    listEl.innerHTML = `<div class="empty-state">Belum ada video kandidat.</div>`;
    return;
  }

  const votes = state?.votes || {};
  listEl.innerHTML = videos.map((v, idx) => {
    const vCount = Number(votes[v.id] ?? 0) || 0;
    return `
      <div class="admin-video-row" draggable="true" data-drag-id="${escapeHtml(v.id)}">
        <div class="admin-video-left">
          <span class="drag-handle" title="Geser untuk ubah urutan">⋮⋮</span>
          <span class="admin-order-num">#${idx + 1}</span>
          <div class="admin-video-info">
            <div class="admin-video-title-line"><code>${escapeHtml(v.id)}</code> ${escapeHtml(v.title || v.label)}</div>
            <div class="admin-video-sub">${escapeHtml(v.label)} • ${escapeHtml(v.team || '-')} • <span class="admin-video-votes">${vCount} suara</span></div>
          </div>
        </div>
        <div class="admin-video-actions">
          <button type="button" class="btn btn-ghost btn-sm btn-move-mini" data-move-dir="-1" data-video-id="${escapeHtml(v.id)}" ${idx === 0 ? 'disabled' : ''}>▲</button>
          <button type="button" class="btn btn-ghost btn-sm btn-move-mini" data-move-dir="1" data-video-id="${escapeHtml(v.id)}" ${idx === videos.length - 1 ? 'disabled' : ''}>▼</button>
          <button type="button" class="btn btn-primary btn-sm" data-edit-id="${escapeHtml(v.id)}">Edit</button>
          <button type="button" class="btn btn-danger btn-sm" data-del-id="${escapeHtml(v.id)}">Hapus</button>
        </div>
      </div>
    `;
  }).join('');
}

function renderAdminTieControls(state) {
  const { rows } = computeRanking(state);
  const ties = findTieGroups(rows);
  const statusEl = $('adminTieStatusText');
  const btnsEl = $('adminTieButtons');
  const endBtn = $('btnEndRunoff');
  const isRunoff = Boolean(state?.runoff?.active);

  if (endBtn) endBtn.hidden = !isRunoff;
  if (!statusEl || !btnsEl) return;

  if (ties.length === 0) {
    statusEl.textContent = isRunoff
      ? `Mode Adu Ulang aktif untuk: ${(state.runoff.videoIds || []).join(', ')}.`
      : 'Tidak ada suara seri yang perlu adu ulang saat ini.';
    btnsEl.innerHTML = '';
    return;
  }

  statusEl.textContent = `Ditemukan ${ties.length} kelompok seri.`;
  btnsEl.innerHTML = ties.map((t, i) => {
    const ids = t.items.map((x) => x.id);
    return `<button type="button" class="btn btn-gold btn-sm" data-runoff-ids="${escapeHtml(ids.join(','))}">Mulai Adu Ulang Seri #${i + 1} (${ids.join(' vs ')} — ${t.votes} suara)</button>`;
  }).join('');
}

function openVideoEditModal(videoId) {
  const videos = getSortedVideos(lastState);
  const v = videos.find((x) => x.id === videoId);
  if (!v) return;
  $('editVideoId').value = v.id;
  $('editVideoIdDisplay').value = v.id;
  $('editVideoOrder').value = String(v.order || 1);
  $('editVideoLabel').value = v.label || '';
  $('editVideoTitle').value = v.title || '';
  $('editVideoTeam').value = v.team || '';
  $('editVideoDesc').value = v.desc || '';
  $('editVideoUrl').value = v.url || '';
  $('videoEditModal').hidden = false;
}

function bindVideoEditModal() {
  const close = () => { $('videoEditModal').hidden = true; };
  $('btnCloseVideoEditModal')?.addEventListener('click', close);
  $('btnCancelEditVideo')?.addEventListener('click', close);

  $('btnSaveEditVideo')?.addEventListener('click', async () => {
    const id = $('editVideoId').value;
    const videos = getSortedVideos(lastState);
    const idx = videos.findIndex((x) => x.id === id);
    if (idx < 0) return;

    const targetOrder = Math.max(1, Number($('editVideoOrder').value) || idx + 1);
    videos[idx] = {
      ...videos[idx],
      order: targetOrder,
      label: String($('editVideoLabel').value || '').trim(),
      title: String($('editVideoTitle').value || '').trim(),
      team: String($('editVideoTeam').value || '').trim(),
      desc: String($('editVideoDesc').value || '').trim(),
      url: String($('editVideoUrl').value || '').trim()
    };

    videos.sort((a, b) => a.order - b.order);
    const nextList = applyAutoLabelsIfEnabled(videos);
    close();
    await saveVideosToServer(nextList, false);
  });
}

function bindAdminEvents() {
  $('btnAdminLogin')?.addEventListener('click', async () => {
    const pin = String($('adminPinInput')?.value || '').trim();
    if (!pin) return;
    const res = await apiPost({ action: 'admin_login', pin });
    if (!res?.ok) {
      $('adminLoginMsg').textContent = res?.error || 'PIN salah.';
      return;
    }
    adminToken = pin;
    $('adminLoginMsg').textContent = '';
    $('adminLoginBox').hidden = true;
    $('adminDashboard').hidden = false;
    $('navAdminTabBtn').hidden = false;
    syncAdminDriveModeButton();
    await refreshAll();
    window.BackupsAdmin?.loadBackups?.();
    window.AuditPanel?.refresh?.();
  });

  $('btnAdminLogout')?.addEventListener('click', () => {
    adminToken = '';
    adminDriveEmbedMode = false;
    syncAdminDriveModeButton();
    $('adminDashboard').hidden = true;
    $('adminLoginBox').hidden = false;
    $('navAdminTabBtn').hidden = true;
    switchTab('vote');
  });

  $('btnToggleOpen')?.addEventListener('click', async () => {
    const nextOpen = !Boolean(lastState?.isOpen);
    const res = await apiPost({ action: 'admin_set_open', pin: adminToken, isOpen: nextOpen });
    if (!res?.ok) return showToast(res?.error || 'Gagal mengubah status.');
    await refreshAll();
  });

  $('btnCountdown5')?.addEventListener('click', async () => {
    const res = await apiPost({ action: 'admin_countdown_open', pin: adminToken, seconds: 5 });
    if (!res?.ok) return showToast(res?.error || 'Gagal memulai countdown.');
    triggerCountdownOverlay(5);
    await refreshAll();
  });

  $('btnToggleVideosHidden')?.addEventListener('click', async () => {
    const nextHidden = !Boolean(lastState?.videosHidden);
    const res = await apiPost({ action: 'admin_set_videos_hidden', pin: adminToken, videosHidden: nextHidden });
    if (!res?.ok) return showToast(res?.error || 'Gagal mengubah akses video.');
    await refreshAll();
  });

  $('btnToggleQc')?.addEventListener('click', async () => {
    const res = await apiPost({ action: 'admin_set_visibility', pin: adminToken, showQuickCount: !Boolean(lastState?.showQuickCount) });
    if (!res?.ok) return showToast(res?.error || 'Gagal mengubah visibilitas Quick Count.');
    await refreshAll();
  });

  $('btnToggleWinners')?.addEventListener('click', async () => {
    const res = await apiPost({ action: 'admin_set_visibility', pin: adminToken, showWinners: !Boolean(lastState?.showWinners) });
    if (!res?.ok) return showToast(res?.error || 'Gagal mengubah visibilitas Pemenang.');
    await refreshAll();
  });

  $('btnResetVotesOnly')?.addEventListener('click', async () => {
    if (!confirm('Backup otomatis lalu reset semua suara sesi aktif ke 0?')) return;
    const res = await apiPost({ action: 'admin_reset_votes', pin: adminToken, sessionKey: lastState?.sessionKey });
    if (!res?.ok) return showToast(res?.error || 'Gagal reset suara.');
    showToast('Suara direset (auto-backup tersimpan).');
    await refreshAll();
  });

  $('btnStartCloseCountdown')?.addEventListener('click', async () => {
    const { totalVotes } = computeRanking(lastState);
    if (totalVotes <= 0) {
      showToast('Tidak dapat memulai countdown tutup saat total suara masih 0.');
      return;
    }
    const sec = Number($('closeCountdownSecondsSelect')?.value || 10);
    const res = await apiPost({ action: 'admin_start_close_countdown', pin: adminToken, seconds: sec });
    if (!res?.ok) return showToast(res?.error || 'Gagal memulai countdown tutup.');
    await refreshAll();
  });

  $('btnCancelCloseCountdown')?.addEventListener('click', async () => {
    const res = await apiPost({ action: 'admin_cancel_close_countdown', pin: adminToken });
    if (!res?.ok) return showToast(res?.error || 'Gagal membatalkan countdown.');
    await refreshAll();
  });

  $('btnDriveModeToggle')?.addEventListener('click', () => {
    adminDriveEmbedMode = !adminDriveEmbedMode;
    try { localStorage.setItem(DRIVE_MODE_KEY, String(adminDriveEmbedMode)); } catch {}
    syncAdminDriveModeButton();
    lastRenderedVideosKey = '';
    if (lastState) renderVoteTab(lastState);
  });

  $('btnSaveSessionInfo')?.addEventListener('click', async () => {
    const sessionKey = String($('adminSessionKeyInput')?.value || '').trim();
    const sessionLabel = String($('adminSessionLabelInput')?.value || '').trim();
    const res = await apiPost({ action: 'admin_set_session', pin: adminToken, sessionKey, sessionLabel });
    if (!res?.ok) return showToast(res?.error || 'Gagal menyimpan sesi.');
    showToast('Identitas sesi diperbarui.');
    await refreshAll();
  });

  $('adminTieButtons')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-runoff-ids]');
    if (!btn) return;
    const ids = btn.dataset.runoffIds.split(',').filter(Boolean);
    const res = await apiPost({ action: 'admin_start_runoff', pin: adminToken, videoIds: ids });
    if (!res?.ok) return showToast(res?.error || 'Gagal memulai adu ulang.');
    showToast('Mode Adu Ulang (Tie-Breaker) diaktifkan.');
    await refreshAll();
  });

  $('btnEndRunoff')?.addEventListener('click', async () => {
    const res = await apiPost({ action: 'admin_end_runoff', pin: adminToken });
    if (!res?.ok) return showToast(res?.error || 'Gagal mengakhiri adu ulang.');
    showToast('Mode Adu Ulang diakhiri.');
    await refreshAll();
  });

  $('btnAddSingleVideo')?.addEventListener('click', async () => {
    const current = getSortedVideos(lastState);
    const existingIds = new Set(current.map((v) => v.id.toUpperCase()));
    let id = normalizeVideoId($('addVideoId')?.value, current.length);
    let seq = current.length + 1;
    while (existingIds.has(id)) {
      id = 'V' + String(++seq).padStart(2, '0');
    }

    const orderVal = Number($('addVideoOrder')?.value);
    const newItem = {
      id,
      order: Number.isFinite(orderVal) && orderVal > 0 ? orderVal : current.length + 1,
      title: String($('addVideoTitle')?.value || '').trim(),
      team: String($('addVideoTeam')?.value || '').trim(),
      label: String($('addVideoLabel')?.value || '').trim() || `VIDEO #${current.length + 1}`,
      url: String($('addVideoUrl')?.value || '').trim(),
      desc: String($('addVideoDesc')?.value || '').trim()
    };

    const next = current.concat(newItem).sort((a, b) => a.order - b.order);
    const saved = await saveVideosToServer(applyAutoLabelsIfEnabled(next), false);
    if (saved) {
      $('addVideoId').value = '';
      $('addVideoOrder').value = '';
      $('addVideoTitle').value = '';
      $('addVideoTeam').value = '';
      $('addVideoLabel').value = '';
      $('addVideoUrl').value = '';
      $('addVideoDesc').value = '';
    }
  });

  $('chkAutoRenumber')?.addEventListener('change', async (e) => {
    const enabled = Boolean(e.target.checked);
    try { localStorage.setItem(AUTO_RENUMBER_KEY, String(enabled)); } catch {}
    if (enabled && lastState) {
      await saveVideosToServer(applyAutoLabelsIfEnabled(getSortedVideos(lastState)), false);
    }
  });

  $('btnRenumberVideos')?.addEventListener('click', async () => {
    const list = getSortedVideos(lastState).map((v, i) => ({ ...v, order: i + 1, label: `VIDEO #${i + 1}` }));
    await saveVideosToServer(list, false);
  });

  $('adminVideoList')?.addEventListener('click', async (e) => {
    const editBtn = e.target.closest('[data-edit-id]');
    if (editBtn) return openVideoEditModal(editBtn.dataset.editId);

    const delBtn = e.target.closest('[data-del-id]');
    if (delBtn) {
      const id = delBtn.dataset.delId;
      if (!confirm(`Hapus video ${id}?`)) return;
      const next = getSortedVideos(lastState).filter((v) => v.id !== id);
      await saveVideosToServer(applyAutoLabelsIfEnabled(next), false);
      return;
    }

    const moveBtn = e.target.closest('[data-move-dir]');
    if (moveBtn) {
      const dir = Number(moveBtn.dataset.moveDir);
      const id = moveBtn.dataset.videoId;
      const list = getSortedVideos(lastState);
      const idx = list.findIndex((v) => v.id === id);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= list.length) return;
      const [item] = list.splice(idx, 1);
      list.splice(target, 0, item);
      await saveVideosToServer(applyAutoLabelsIfEnabled(list), false);
    }
  });

  $('adminVideoList')?.addEventListener('dragstart', (e) => {
    const row = e.target.closest('.admin-video-row');
    if (!row) return;
    draggedVideoId = row.dataset.dragId || '';
    row.classList.add('is-dragging');
  });

  $('adminVideoList')?.addEventListener('dragover', (e) => {
    e.preventDefault();
    const row = e.target.closest('.admin-video-row');
    document.querySelectorAll('.admin-video-row.is-drag-over').forEach((r) => r.classList.remove('is-drag-over'));
    if (row && row.dataset.dragId !== draggedVideoId) row.classList.add('is-drag-over');
  });

  $('adminVideoList')?.addEventListener('drop', async (e) => {
    e.preventDefault();
    const targetRow = e.target.closest('.admin-video-row');
    document.querySelectorAll('.admin-video-row').forEach((r) => r.classList.remove('is-dragging', 'is-drag-over'));
    if (!targetRow || !draggedVideoId) return;
    const targetId = targetRow.dataset.dragId;
    if (targetId === draggedVideoId) return;

    const list = getSortedVideos(lastState);
    const fromIdx = list.findIndex((v) => v.id === draggedVideoId);
    const toIdx = list.findIndex((v) => v.id === targetId);
    draggedVideoId = '';
    if (fromIdx < 0 || toIdx < 0) return;

    const [moved] = list.splice(fromIdx, 1);
    list.splice(toIdx, 0, moved);
    await saveVideosToServer(applyAutoLabelsIfEnabled(list), false);
  });

  $('btnLoadCurrentVideosToBox')?.addEventListener('click', () => {
    const lines = getSortedVideos(lastState).map((v) => [v.title, v.url, v.team, v.label, v.desc].join(' | '));
    $('adminVideosBulkInput').value = lines.join('\n');
  });

  const parseBulk = () => {
    const rawLines = String($('adminVideosBulkInput')?.value || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const existing = getSortedVideos(lastState);
    return rawLines.map((line, i) => {
      const parts = line.split('|').map((p) => p.trim());
      const prev = existing[i];
      return {
        id: prev?.id || normalizeVideoId('', i),
        order: i + 1,
        title: parts[0] || '',
        url: parts[1] || '',
        team: parts[2] || '',
        label: parts[3] || `VIDEO #${i + 1}`,
        desc: parts[4] || ''
      };
    });
  };

  $('btnSaveVideos')?.addEventListener('click', () => saveVideosToServer(parseBulk(), false));
  $('btnSaveVideosReset')?.addEventListener('click', () => saveVideosToServer(parseBulk(), true));
}

/* ===== QR MODAL ===== */
function bindQrModal() {
  $('btnOpenQr')?.addEventListener('click', () => {
    const url = window.location.href;
    const qrImg = $('qrImage');
    if (qrImg) {
      qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=260x260&data=${encodeURIComponent(url)}`;
    }
    const link = $('qrFallbackUrl');
    const openBtn = $('btnOpenQrUrl');
    if (link) { link.href = url; link.textContent = url; }
    if (openBtn) openBtn.href = url;
    $('qrModal').hidden = false;
  });

  $('btnCloseQrModal')?.addEventListener('click', () => { $('qrModal').hidden = true; });
  $('btnCopyQrUrl')?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      showToast('Link voting disalin.');
    } catch {
      showToast('Gagal menyalin link.');
    }
  });
}

/* ===== RENDER ALL & POLLING ===== */
function renderHeader(state) {
  const isOpen = Boolean(state?.isOpen);
  const badge = $('statusBadge');
  if (badge) {
    badge.textContent = isOpen ? 'DIBUKA' : 'DITUTUP';
    badge.className = `status-pill ${isOpen ? 'status-open' : 'status-closed'}`;
  }

  const { totalVotes } = computeRanking(state);
  if ($('totalVotesBadge')) $('totalVotesBadge').textContent = `${totalVotes} Suara`;
  if ($('sessionBadge')) $('sessionBadge').textContent = state?.sessionLabel || state?.sessionKey || 'Sesi Voting';
}

function renderAll(state) {
  lastState = state;
  const sessionKey = state?.sessionKey || 'main_2026';

  if (lastSessionKey && lastSessionKey !== sessionKey) {
    selectedVideoId = '';
    revealStep = 0;
    lastRevealedStep = 0;
    activePlayerKey = '';
  }
  lastSessionKey = sessionKey;

  if (state?.countdownTrigger && state.countdownTrigger !== lastCountdownTrigger) {
    lastCountdownTrigger = state.countdownTrigger;
    triggerCountdownOverlay(Number(state.countdownSeconds || 5));
  }

  renderHeader(state);
  syncGlobalCloseCountdown(state);
  renderVoteTab(state);
  renderQuickCountTab(state);
  renderWinnersTab(state);

  if (isAdminLoggedIn()) {
    if ($('adminSessionKeyInput') && document.activeElement !== $('adminSessionKeyInput')) {
      $('adminSessionKeyInput').value = state?.sessionKey || '';
    }
    if ($('adminSessionLabelInput') && document.activeElement !== $('adminSessionLabelInput')) {
      $('adminSessionLabelInput').value = state?.sessionLabel || '';
    }
    const { totalVotes } = computeRanking(state);
    if ($('adminStatusSummary')) {
      $('adminStatusSummary').textContent = `Sesi: ${state?.sessionKey || '-'} • Status: ${state?.isOpen ? 'DIBUKA' : 'DITUTUP'} • Total: ${totalVotes} suara`;
    }
    renderAdminVideoList(state);
    renderAdminTieControls(state);
  }

  window.AuditPanel?.onStateUpdated?.(state, adminToken);
}

async function refreshAll() {
  try {
    const data = await apiGet('state');
    if (data?.ok && data.state) {
      const votesKey = JSON.stringify(data.state.votes || {}) + `|${data.state.isOpen}|${data.state.videosHidden}|${data.state.showQuickCount}|${data.state.showWinners}|${data.state.closeCountdownAt || 0}`;
      if (votesKey !== lastRenderedVotesKey || !lastState) {
        lastRenderedVotesKey = votesKey;
        renderAll(data.state);
      } else {
        syncGlobalCloseCountdown(data.state);
      }
    }
  } catch {}
}

function startPolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(refreshAll, POLL_MS);
}

function bindRevealControls() {
  $('btnRevealNext')?.addEventListener('click', () => {
    if (revealStep >= 3) return;
    const target = revealStep + 1;
    triggerRevealSuspense(target, () => {
      lastRevealedStep = revealStep;
      revealStep = target;
      if (lastState) renderWinnersTab(lastState);
      if (revealStep === 3) launchConfetti();
    });
  });

  $('btnRevealAll')?.addEventListener('click', () => {
    lastRevealedStep = 0;
    revealStep = 3;
    if (lastState) renderWinnersTab(lastState);
    launchConfetti();
  });

  $('btnResetReveal')?.addEventListener('click', () => {
    revealStep = 0;
    lastRevealedStep = 0;
    if (lastState) renderWinnersTab(lastState);
  });
}

async function init() {
  applyTheme(localStorage.getItem(THEME_KEY) || 'light');

  bindThemeToggle();
  bindTabs();
  bindVoterEvents();
  bindAdminEvents();
  bindRevealControls();
  bindQrModal();
  bindProjectorButton();
  bindSecretAdminLogo();
  bindVideoEditModal();

  await refreshAll();
  startPolling();
}

window.VotingApp = {
  getState: () => lastState,
  getAdminPin: () => adminToken,
  refreshAll,
  clearVotedLocally
};

document.addEventListener('DOMContentLoaded', init);
