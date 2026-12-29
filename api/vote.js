import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';

const ACTIVE_STATE_ID = process.env.ACTIVE_STATE_ID || 'main_2026';
const STATE_TABLE = process.env.VOTING_STATE_TABLE || 'voting_state';
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 jam

function setNoStoreHeaders(res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
}

function getSupabaseClient() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    return {
      client: null,
      error: 'Konfigurasi server belum lengkap (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY kosong di Vercel).',
    };
  }
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return { client, error: null };
}

function formatDbError(err, fallback = 'Terjadi kesalahan pada database Supabase.') {
  if (!err) return fallback;
  const msg = err.message || err.details || err.hint || '';
  const code = err.code ? ` [${err.code}]` : '';
  return msg ? `${fallback} (${msg}${code})` : `${fallback}${code}`;
}

function parseBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'object') return req.body;
  try {
    return JSON.parse(req.body);
  } catch {
    return {};
  }
}

function timingSafeEqualStr(a, b) {
  const ha = crypto.createHash('sha256').update(String(a || '')).digest();
  const hb = crypto.createHash('sha256').update(String(b || '')).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function getTokenSecret() {
  return process.env.ADMIN_TOKEN_SECRET || process.env.ADMIN_PIN || '';
}

function signAdminToken() {
  const secret = getTokenSecret();
  if (!secret) return '';
  const payload = Buffer.from(
    JSON.stringify({ role: 'admin', exp: Date.now() + TOKEN_TTL_MS })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifyAdminToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return false;
  const secret = getTokenSecret();
  if (!secret) return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (!timingSafeEqualStr(sig, expectedSig)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (parsed?.role !== 'admin') return false;
    if (!parsed?.exp || Date.now() > Number(parsed.exp)) return false;
    return true;
  } catch {
    return false;
  }
}

function checkAdminAuth(req, body = {}) {
  const adminPin = process.env.ADMIN_PIN;
  if (!adminPin) {
    return {
      ok: false,
      status: 500,
      error: 'ADMIN_PIN belum diatur di Environment Variables Vercel.',
    };
  }

  const authHeader = String(req.headers?.authorization || '');
  const bearer = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const tokenHeader = String(req.headers?.['x-admin-token'] || '').trim();
  const pinHeader = String(req.headers?.['x-admin-pin'] || '').trim();
  const bodyToken = String(body?.token || '').trim();
  const bodyPin = String(body?.pin || '').trim();

  const candidateTokens = [bearer, tokenHeader, bodyToken].filter(Boolean);
  for (const t of candidateTokens) {
    if (verifyAdminToken(t) || timingSafeEqualStr(t, adminPin)) {
      return { ok: true };
    }
  }

  const candidatePins = [pinHeader, bodyPin].filter(Boolean);
  for (const p of candidatePins) {
    if (timingSafeEqualStr(p, adminPin)) {
      return { ok: true };
    }
  }

  return { ok: false, status: 401, error: 'Akses Admin ditolak. Silakan login ulang.' };
}

function getClientIp(req) {
  const xff = String(req.headers?.['x-forwarded-for'] || '');
  if (xff) {
    const first = xff.split(',')[0].trim();
    if (first) return first.slice(0, 80);
  }
  const realIp = String(req.headers?.['x-real-ip'] || '').trim();
  if (realIp) return realIp.slice(0, 80);
  return String(req.socket?.remoteAddress || '-').slice(0, 80);
}

function parseDeviceLabel(uaRaw) {
  const ua = String(uaRaw || '');
  if (!ua) return 'Perangkat Tidak Dikenal';

  let os = 'Desktop/Lainnya';
  if (/iPhone/i.test(ua)) os = 'iPhone (iOS)';
  else if (/iPad/i.test(ua)) os = 'iPad (iPadOS)';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows NT/i.test(ua)) os = 'Windows';
  else if (/Mac OS X/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/SamsungBrowser/i.test(ua)) browser = 'Samsung Internet';
  else if (/CriOS|Chrome\//i.test(ua)) browser = 'Chrome';
  else if (/FxiOS|Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  return `${os} • ${browser}`;
}

function getMediaList(state) {
  if (Array.isArray(state?.videos)) return state.videos;
  if (Array.isArray(state?.candidates)) return state.candidates;
  return [];
}

function normalizeVideo(raw, idx = 0) {
  const fallbackId = `v_${idx + 1}`;
  const id = String(raw?.id || '').trim() || fallbackId;
  const votes = Math.max(0, Math.floor(Number(raw?.votes || 0) || 0));
  const url = String(raw?.url ?? raw?.videoUrl ?? raw?.driveUrl ?? '').trim();
  return {
    id,
    label: typeof raw?.label === 'string' ? raw.label.trim() : '',
    title: typeof raw?.title === 'string' ? raw.title.trim() : '',
    team: typeof raw?.team === 'string' ? raw.team.trim() : '',
    desc: typeof raw?.desc === 'string' ? raw.desc.trim() : '',
    url,
    votes,
  };
}

function syncCandidatesMirror(state) {
  const normalized = getMediaList(state).map((v, i) => normalizeVideo(v, i));
  state.videos = normalized;
  state.candidates = normalized.map((v) => ({ ...v }));
  return state;
}

function computeTotalVotes(state) {
  return getMediaList(state).reduce((acc, v) => acc + Math.max(0, Number(v?.votes || 0) || 0), 0);
}

function ensureStateShape(raw) {
  const s = raw && typeof raw === 'object' ? { ...raw } : {};
  const list = getMediaList(s).map((v, i) => normalizeVideo(v, i));
  const isOpen = Boolean(s.isOpen);
  const next = {
    activeSession: String(s.activeSession || ACTIVE_STATE_ID).trim() || ACTIVE_STATE_ID,
    activeSessionLabel: String(s.activeSessionLabel || 'Voting Video 2026').trim(),
    isOpen,
    status: isOpen ? 'open' : 'closed',
    videosHidden: Boolean(s.videosHidden),
    showQuickCount: Boolean(s.showQuickCount),
    showWinnerReveal: Boolean(s.showWinnerReveal),
    countdownStartedAt: s.countdownStartedAt || null,
    openAt: s.openAt || null,
    closeCountdownStartedAt: s.closeCountdownStartedAt || null,
    closeAt: s.closeAt || null,
    videos: list,
    candidates: list.map((v) => ({ ...v })),
    voters: s.voters && typeof s.voters === 'object' && !Array.isArray(s.voters) ? { ...s.voters } : {},
    auditLog: Array.isArray(s.auditLog) ? [...s.auditLog] : [],
    resetCounts:
      s.resetCounts && typeof s.resetCounts === 'object' && !Array.isArray(s.resetCounts)
        ? { ...s.resetCounts }
        : {},
    updatedAt: s.updatedAt || new Date().toISOString(),
  };
  return next;
}

function applyAutoCloseIfExpired(state, nowMs = Date.now()) {
  if (!state?.isOpen || !state?.closeAt) {
    return { state, expired: false };
  }
  const closeMs = Date.parse(state.closeAt);
  if (!Number.isFinite(closeMs) || nowMs < closeMs) {
    return { state, expired: false };
  }
  const next = {
    ...state,
    isOpen: false,
    status: 'closed',
    closeCountdownStartedAt: null,
    closeAt: null,
    updatedAt: new Date(nowMs).toISOString(),
  };
  return { state: next, expired: true };
}

function buildPublicPayload(state, devId = '') {
  const cleanDevId = String(devId || '').trim();
  const voters = state?.voters && typeof state.voters === 'object' ? state.voters : {};
  const myRecord = cleanDevId && voters[cleanDevId] ? voters[cleanDevId] : null;
  const { state: effectiveState } = applyAutoCloseIfExpired(state);

  const videos = getMediaList(effectiveState).map((v, i) => normalizeVideo(v, i));
  return {
    activeSession: effectiveState.activeSession,
    activeSessionLabel: effectiveState.activeSessionLabel,
    isOpen: Boolean(effectiveState.isOpen),
    status: effectiveState.isOpen ? 'open' : 'closed',
    videosHidden: Boolean(effectiveState.videosHidden),
    showQuickCount: Boolean(effectiveState.showQuickCount),
    showWinnerReveal: Boolean(effectiveState.showWinnerReveal),
    countdownStartedAt: effectiveState.countdownStartedAt || null,
    openAt: effectiveState.openAt || null,
    closeCountdownStartedAt: effectiveState.closeCountdownStartedAt || null,
    closeAt: effectiveState.closeAt || null,
    videos,
    candidates: videos,
    hasVoted: Boolean(myRecord),
    myVote: myRecord
      ? {
          videoId: myRecord.videoId || '',
          videoTitle: myRecord.videoTitle || '',
          videoLabel: myRecord.videoLabel || '',
          name: myRecord.name || '',
          unit: myRecord.unit || '',
          votedAt: myRecord.votedAt || '',
        }
      : null,
    updatedAt: effectiveState.updatedAt || new Date().toISOString(),
  };
}

async function readActiveState(supabase) {
  const { data, error } = await supabase
    .from(STATE_TABLE)
    .select('*')
    .eq('id', ACTIVE_STATE_ID)
    .maybeSingle();

  if (error) {
    return {
      state: null,
      rowUpdatedAt: null,
      hasUpdatedAtCol: false,
      status: 500,
      error: formatDbError(error, 'Gagal membaca state voting dari database.'),
    };
  }

  if (!data) {
    return {
      state: null,
      rowUpdatedAt: null,
      hasUpdatedAtCol: false,
      status: 404,
      error: `Baris state aktif "${ACTIVE_STATE_ID}" tidak ditemukan di tabel ${STATE_TABLE}.`,
    };
  }

  const hasUpdatedAtCol = Object.prototype.hasOwnProperty.call(data, 'updated_at');
  return {
    state: ensureStateShape(data.state),
    rowUpdatedAt: hasUpdatedAtCol ? data.updated_at : null,
    hasUpdatedAtCol,
    status: 200,
    error: null,
  };
}

async function saveActiveState(supabase, nextState, options = {}) {
  const { hasUpdatedAtCol = false, expectedRowUpdatedAt = undefined } = options;
  const nowIso = new Date().toISOString();
  const cleanState = ensureStateShape({ ...nextState, updatedAt: nowIso });

  const patch = { state: cleanState };
  if (hasUpdatedAtCol) {
    patch.updated_at = nowIso;
  }

  let query = supabase.from(STATE_TABLE).update(patch).eq('id', ACTIVE_STATE_ID);

  if (hasUpdatedAtCol && expectedRowUpdatedAt !== undefined) {
    query =
      expectedRowUpdatedAt === null
        ? query.is('updated_at', null)
        : query.eq('updated_at', expectedRowUpdatedAt);
  }

  const { data, error } = await query.select('id');

  if (error) {
    return {
      ok: false,
      conflict: false,
      status: 500,
      error: formatDbError(error, 'Gagal menyimpan perubahan ke database.'),
      state: null,
    };
  }

  if (!data || data.length === 0) {
    return {
      ok: false,
      conflict: true,
      status: 409,
      error: 'Konflik pembaruan data bersamaan, silakan coba ulang.',
      state: null,
    };
  }

  return { ok: true, conflict: false, status: 200, error: null, state: cleanState };
}

function makeVideoId() {
  const rand = crypto.randomBytes(3).toString('hex');
  return `v_${Date.now()}_${rand}`;
}

function applyAutoRenumber(videos) {
  return videos.map((v, idx) => ({
    ...v,
    label: `VIDEO #${idx + 1}`,
  }));
}

export default async function handler(req, res) {
  setNoStoreHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  try {
    const { client: supabase, error: cfgErr } = getSupabaseClient();
    if (cfgErr || !supabase) {
      return res.status(500).json({ ok: false, error: cfgErr || 'Supabase client gagal diinisialisasi.' });
    }

    // =========================================================================
    // GET: State Publik (atau Admin jika meminta ?action=admin_state + auth sah)
    // =========================================================================
    if (req.method === 'GET') {
      const action = String(req.query?.action || '').trim();
      const devId = String(req.query?.deviceId || req.headers?.['x-device-id'] || '').trim();

      const loaded = await readActiveState(supabase);
      if (loaded.error) {
        return res.status(loaded.status).json({ ok: false, error: loaded.error });
      }

      let activeState = loaded.state;
      const auto = applyAutoCloseIfExpired(activeState);
      if (auto.expired) {
        activeState = auto.state;
        // Sinkronkan penutupan otomatis ke database (best-effort)
        await saveActiveState(supabase, activeState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        }).catch(() => {});
      }

      if (action === 'admin_state') {
        const auth = checkAdminAuth(req);
        if (!auth.ok) {
          return res.status(auth.status).json({ ok: false, error: auth.error });
        }
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(activeState),
          state: activeState,
        });
      }

      return res.status(200).json({
        ok: true,
        serverTime: new Date().toISOString(),
        totalVotes: computeTotalVotes(activeState),
        state: buildPublicPayload(activeState, devId),
      });
    }

    // Hanya terima GET & POST
    if (req.method !== 'POST') {
      return res.status(405).json({ ok: false, error: `Method ${req.method} tidak didukung.` });
    }

    const body = parseBody(req);
    const action = String(body?.action || '').trim();

    // =========================================================================
    // POST: Admin Login
    // =========================================================================
    if (action === 'admin_login') {
      const adminPin = process.env.ADMIN_PIN;
      if (!adminPin) {
        return res.status(500).json({
          ok: false,
          error: 'ADMIN_PIN belum dikonfigurasi di Vercel Environment Variables.',
        });
      }

      const inputPin = String(body?.pin || '').trim();
      if (!inputPin || !timingSafeEqualStr(inputPin, adminPin)) {
        return res.status(401).json({ ok: false, error: 'PIN Admin salah.' });
      }

      const loaded = await readActiveState(supabase);
      if (loaded.error) {
        return res.status(loaded.status).json({ ok: false, error: loaded.error });
      }

      let activeState = loaded.state;
      const auto = applyAutoCloseIfExpired(activeState);
      if (auto.expired) {
        activeState = auto.state;
        await saveActiveState(supabase, activeState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        }).catch(() => {});
      }

      return res.status(200).json({
        ok: true,
        serverTime: new Date().toISOString(),
        token: signAdminToken(),
        totalVotes: computeTotalVotes(activeState),
        state: activeState,
      });
    }

    // =========================================================================
    // POST: Ambil State Lengkap Admin
    // =========================================================================
    if (action === 'admin_state') {
      const auth = checkAdminAuth(req, body);
      if (!auth.ok) {
        return res.status(auth.status).json({ ok: false, error: auth.error });
      }

      const loaded = await readActiveState(supabase);
      if (loaded.error) {
        return res.status(loaded.status).json({ ok: false, error: loaded.error });
      }

      let activeState = loaded.state;
      const auto = applyAutoCloseIfExpired(activeState);
      if (auto.expired) {
        activeState = auto.state;
        await saveActiveState(supabase, activeState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        }).catch(() => {});
      }

      return res.status(200).json({
        ok: true,
        serverTime: new Date().toISOString(),
        totalVotes: computeTotalVotes(activeState),
        state: activeState,
      });
    }

    // =========================================================================
    // POST: Kirim Suara Peserta (Optimistic Lock Anti-Bentrok)
    // =========================================================================
    if (action === 'vote') {
      const videoId = String(body?.videoId || '').trim();
      const name = String(body?.name || '').trim().slice(0, 60);
      const unit = String(body?.unit || '').trim().slice(0, 50);
      const devId = String(body?.deviceId || req.headers?.['x-device-id'] || '').trim().slice(0, 120);

      if (!videoId) {
        return res.status(400).json({ ok: false, error: 'Silakan pilih 1 video terlebih dahulu.' });
      }
      if (name.length < 2) {
        return res.status(400).json({ ok: false, error: 'Nama Lengkap wajib diisi (minimal 2 karakter).' });
      }
      if (unit.length < 2) {
        return res.status(400).json({ ok: false, error: 'Unit / Bagian / Jabatan wajib diisi.' });
      }
      if (devId.length < 6) {
        return res.status(400).json({ ok: false, error: 'ID perangkat tidak valid. Silakan muat ulang halaman.' });
      }

      const ip = getClientIp(req);
      const userAgent = String(req.headers?.['user-agent'] || '').slice(0, 260);
      const deviceLabel = parseDeviceLabel(userAgent);

      for (let attempt = 0; attempt < 5; attempt++) {
        const loaded = await readActiveState(supabase);
        if (loaded.error) {
          return res.status(loaded.status).json({ ok: false, error: loaded.error });
        }

        const nowMs = Date.now();
        const nowIso = new Date(nowMs).toISOString();
        const current = loaded.state;

        // 1. Cek apakah countdown tutup sudah lewat
        const auto = applyAutoCloseIfExpired(current, nowMs);
        if (auto.expired) {
          await saveActiveState(supabase, auto.state, {
            hasUpdatedAtCol: loaded.hasUpdatedAtCol,
          }).catch(() => {});
          return res.status(403).json({
            ok: false,
            error: 'Waktu voting telah berakhir (ditutup oleh panitia).',
          });
        }

        // 2. Cek apakah video disembunyikan admin
        if (current.videosHidden) {
          return res.status(403).json({
            ok: false,
            error: 'Akses video sedang ditutup oleh panitia.',
          });
        }

        // 3. Cek apakah voting ditutup
        if (!current.isOpen) {
          return res.status(403).json({
            ok: false,
            error: 'Voting masih ditutup panitia.',
          });
        }

        // 4. Cek apakah countdown buka masih berjalan
        if (current.openAt) {
          const openMs = Date.parse(current.openAt);
          if (Number.isFinite(openMs) && nowMs < openMs) {
            return res.status(403).json({
              ok: false,
              error: 'Voting segera dibuka — tunggu hitung mundur selesai.',
            });
          }
        }

        // 5. Cek duplikat suara di sesi aktif berdasarkan Device ID
        if (current.voters && current.voters[devId]) {
          return res.status(409).json({
            ok: false,
            error: 'Perangkat ini sudah menggunakan hak suara pada sesi ini.',
            state: buildPublicPayload(current, devId),
          });
        }

        // 6. Cari kandidat video
        const nextVideos = getMediaList(current).map((v, i) => normalizeVideo(v, i));
        const targetIdx = nextVideos.findIndex((v) => String(v.id) === videoId);
        if (targetIdx === -1) {
          return res.status(404).json({
            ok: false,
            error: 'Video pilihan tidak ditemukan pada sesi aktif. Silakan muat ulang halaman.',
          });
        }

        const targetVideo = nextVideos[targetIdx];
        const videoTitle = targetVideo.title || targetVideo.label || `VIDEO #${targetIdx + 1}`;
        nextVideos[targetIdx] = {
          ...targetVideo,
          votes: Number(targetVideo.votes || 0) + 1,
        };

        const auditId = `log_${nowMs}_${crypto.randomBytes(3).toString('hex')}`;
        const voteRecord = {
          id: auditId,
          deviceId: devId,
          name,
          unit,
          role: 'REGULER',
          videoId: targetVideo.id,
          videoTitle,
          videoLabel: targetVideo.label || `VIDEO #${targetIdx + 1}`,
          votedAt: nowIso,
          ip,
          userAgent,
          deviceLabel,
        };

        const nextState = {
          ...current,
          videos: nextVideos,
          candidates: nextVideos.map((v) => ({ ...v })),
          voters: {
            ...current.voters,
            [devId]: voteRecord,
          },
          auditLog: [voteRecord, ...(Array.isArray(current.auditLog) ? current.auditLog : [])],
          updatedAt: nowIso,
        };

        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
          expectedRowUpdatedAt: loaded.hasUpdatedAtCol ? loaded.rowUpdatedAt : undefined,
        });

        if (saved.conflict) {
          continue; // Retry bila ada suara lain masuk tepat di milidetik yang sama
        }
        if (!saved.ok) {
          return res.status(saved.status).json({ ok: false, error: saved.error });
        }

        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          myVote: {
            videoId: voteRecord.videoId,
            videoTitle: voteRecord.videoTitle,
            videoLabel: voteRecord.videoLabel,
            name: voteRecord.name,
            unit: voteRecord.unit,
            votedAt: voteRecord.votedAt,
          },
          state: buildPublicPayload(saved.state, devId),
        });
      }

      return res.status(503).json({
        ok: false,
        error: 'Lalu lintas voting sedang sangat padat. Mohon klik Kirim Suara sekali lagi.',
      });
    }

    // =========================================================================
    // POST: Mutasi Panel Admin
    // =========================================================================
    if (action === 'admin_mutate') {
      const auth = checkAdminAuth(req, body);
      if (!auth.ok) {
        return res.status(auth.status).json({ ok: false, error: auth.error });
      }

      const subAction = String(body?.subAction || '').trim();
      const payload = body?.payload && typeof body.payload === 'object' ? body.payload : {};

      const loaded = await readActiveState(supabase);
      if (loaded.error) {
        return res.status(loaded.status).json({ ok: false, error: loaded.error });
      }

      const current = loaded.state;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();

      // 1. Buka / Tutup Voting Manual
      if (subAction === 'toggle_open') {
        const nextOpen =
          typeof payload.isOpen === 'boolean' ? payload.isOpen : !current.isOpen;
        const nextState = {
          ...current,
          isOpen: nextOpen,
          status: nextOpen ? 'open' : 'closed',
          countdownStartedAt: null,
          openAt: null,
          closeCountdownStartedAt: null,
          closeAt: null,
          updatedAt: nowIso,
        };
        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        });
        if (!saved.ok) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          state: saved.state,
        });
      }

      // 2. Countdown Buka Voting
      if (subAction === 'trigger_countdown') {
        const seconds = Math.max(3, Math.min(30, Math.round(Number(payload.seconds) || 5)));
        const openAtIso = new Date(nowMs + seconds * 1000).toISOString();
        const nextState = {
          ...current,
          isOpen: true,
          status: 'open',
          videosHidden: false,
          countdownStartedAt: nowIso,
          openAt: openAtIso,
          closeCountdownStartedAt: null,
          closeAt: null,
          updatedAt: nowIso,
        };
        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        });
        if (!saved.ok) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          state: saved.state,
        });
      }

      // 3. Countdown Tutup Voting
      if (subAction === 'trigger_close_countdown') {
        const seconds = Math.max(3, Math.min(30, Math.round(Number(payload.seconds) || 5)));
        const closeAtIso = new Date(nowMs + seconds * 1000).toISOString();
        const nextState = {
          ...current,
          isOpen: true,
          status: 'open',
          countdownStartedAt: null,
          openAt: null,
          closeCountdownStartedAt: nowIso,
          closeAt: closeAtIso,
          updatedAt: nowIso,
        };
        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        });
        if (!saved.ok) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          state: saved.state,
        });
      }

      // 4. Tutup / Buka Akses Video
      if (subAction === 'toggle_videos_hidden') {
        const nextHidden =
          typeof payload.videosHidden === 'boolean'
            ? payload.videosHidden
            : !current.videosHidden;
        const nextState = {
          ...current,
          videosHidden: nextHidden,
          updatedAt: nowIso,
        };
        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        });
        if (!saved.ok) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          state: saved.state,
        });
      }

      // 5. Tampilkan / Sembunyikan Quick Count
      if (subAction === 'toggle_qc') {
        const nextQc =
          typeof payload.showQuickCount === 'boolean'
            ? payload.showQuickCount
            : !current.showQuickCount;
        const nextState = {
          ...current,
          showQuickCount: nextQc,
          updatedAt: nowIso,
        };
        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        });
        if (!saved.ok) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          state: saved.state,
        });
      }

      // 6. Tampilkan / Sembunyikan Pemenang
      if (subAction === 'toggle_winners') {
        const nextWinners =
          typeof payload.showWinnerReveal === 'boolean'
            ? payload.showWinnerReveal
            : !current.showWinnerReveal;
        const nextState = {
          ...current,
          showWinnerReveal: nextWinners,
          updatedAt: nowIso,
        };
        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        });
        if (!saved.ok) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          state: saved.state,
        });
      }

      // 7. Simpan Identitas Sesi
      if (subAction === 'save_session_info') {
        const nextKey = String(payload.activeSession || current.activeSession || ACTIVE_STATE_ID)
          .trim()
          .replace(/[^a-zA-Z0-9_-]/g, '_')
          .slice(0, 80);
        const nextLabel = String(payload.activeSessionLabel ?? current.activeSessionLabel ?? '')
          .trim()
          .slice(0, 120);
        if (!nextKey) {
          return res.status(400).json({ ok: false, error: 'Kode sesi tidak boleh kosong.' });
        }
        const nextState = {
          ...current,
          activeSession: nextKey,
          activeSessionLabel: nextLabel || nextKey,
          updatedAt: nowIso,
        };
        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        });
        if (!saved.ok) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          state: saved.state,
        });
      }

      // 8. Tambah 1 Video
      if (subAction === 'add_video') {
        const url = String(payload.url || '').trim().slice(0, 500);
        if (!url) {
          return res.status(400).json({ ok: false, error: 'Link video wajib diisi.' });
        }
        let videos = getMediaList(current).map((v, i) => normalizeVideo(v, i));
        const nextLabel = String(payload.label || '').trim() || `VIDEO #${videos.length + 1}`;
        videos.push(
          normalizeVideo(
            {
              id: makeVideoId(),
              label: nextLabel,
              title: String(payload.title || '').trim().slice(0, 120),
              team: String(payload.team || '').trim().slice(0, 100),
              desc: String(payload.desc || '').trim().slice(0, 300),
              url,
              votes: 0,
            },
            videos.length
          )
        );
        if (payload.autoRenumber) {
          videos = applyAutoRenumber(videos);
        }
        const nextState = syncCandidatesMirror({
          ...current,
          videos,
          updatedAt: nowIso,
        });
        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        });
        if (!saved.ok) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          state: saved.state,
        });
      }

      // 9. Edit Detail Video (Suara Utuh, Kolom Opsional Boleh Kosong)
      if (subAction === 'edit_video') {
        const targetId = String(payload.id || '').trim();
        const url = String(payload.url || '').trim().slice(0, 500);
        if (!targetId) {
          return res.status(400).json({ ok: false, error: 'ID video tidak valid.' });
        }
        if (!url) {
          return res.status(400).json({ ok: false, error: 'Link video tidak boleh kosong.' });
        }
        const videos = getMediaList(current).map((v, i) => normalizeVideo(v, i));
        const idx = videos.findIndex((v) => v.id === targetId);
        if (idx === -1) {
          return res.status(404).json({ ok: false, error: 'Video yang akan diedit tidak ditemukan.' });
        }
        videos[idx] = {
          ...videos[idx],
          label: String(payload.label ?? '').trim().slice(0, 60),
          title: String(payload.title ?? '').trim().slice(0, 120),
          team: String(payload.team ?? '').trim().slice(0, 100),
          desc: String(payload.desc ?? '').trim().slice(0, 300),
          url,
        };
        const nextState = syncCandidatesMirror({
          ...current,
          videos,
          updatedAt: nowIso,
        });
        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        });
        if (!saved.ok) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          state: saved.state,
        });
      }

      // 10. Hapus 1 Video
      if (subAction === 'delete_video') {
        const targetId = String(payload.id || '').trim();
        let videos = getMediaList(current)
          .map((v, i) => normalizeVideo(v, i))
          .filter((v) => v.id !== targetId);
        if (payload.autoRenumber) {
          videos = applyAutoRenumber(videos);
        }
        const nextState = syncCandidatesMirror({
          ...current,
          videos,
          updatedAt: nowIso,
        });
        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        });
        if (!saved.ok) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          state: saved.state,
        });
      }

      // 11. Urutkan Ulang Video (Drag & Drop / Panah)
      if (subAction === 'reorder_videos') {
        const orderedIds = Array.isArray(payload.orderedIds)
          ? payload.orderedIds.map((x) => String(x || '').trim()).filter(Boolean)
          : [];
        const currentVideos = getMediaList(current).map((v, i) => normalizeVideo(v, i));
        const byId = new Map(currentVideos.map((v) => [v.id, v]));
        const reordered = [];
        for (const id of orderedIds) {
          if (byId.has(id)) {
            reordered.push(byId.get(id));
            byId.delete(id);
          }
        }
        for (const leftover of byId.values()) {
          reordered.push(leftover);
        }
        const finalVideos = payload.autoRenumber ? applyAutoRenumber(reordered) : reordered;
        const nextState = syncCandidatesMirror({
          ...current,
          videos: finalVideos,
          updatedAt: nowIso,
        });
        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        });
        if (!saved.ok) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          state: saved.state,
        });
      }

      // 12. Rapikan Label VIDEO #1..N
      if (subAction === 'renumber_videos') {
        const videos = applyAutoRenumber(
          getMediaList(current).map((v, i) => normalizeVideo(v, i))
        );
        const nextState = syncCandidatesMirror({
          ...current,
          videos,
          updatedAt: nowIso,
        });
        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        });
        if (!saved.ok) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          state: saved.state,
        });
      }

      // 13. Simpan Daftar Video Massal (Pertahankan Suara / Reset + Auto-Backup)
      if (subAction === 'save_videos') {
        const incoming = Array.isArray(payload.videos) ? payload.videos : [];
        if (incoming.length === 0) {
          return res.status(400).json({ ok: false, error: 'Daftar video tidak boleh kosong.' });
        }
        const resetVotes = Boolean(payload.resetVotes);
        const oldVideos = getMediaList(current).map((v, i) => normalizeVideo(v, i));
        const byId = new Map(oldVideos.map((v) => [v.id, v]));
        const byUrl = new Map(oldVideos.filter((v) => v.url).map((v) => [v.url, v]));
        const byTitle = new Map(
          oldVideos.filter((v) => v.title).map((v) => [v.title.toLowerCase(), v])
        );

        const nextVideos = incoming.map((raw, idx) => {
          const url = String(raw?.url || '').trim().slice(0, 500);
          const title = String(raw?.title ?? '').trim().slice(0, 120);
          const rawId = String(raw?.id || '').trim();
          const matched =
            (rawId && byId.get(rawId)) ||
            (url && byUrl.get(url)) ||
            (title && byTitle.get(title.toLowerCase())) ||
            null;
          return normalizeVideo(
            {
              id: matched ? matched.id : rawId || makeVideoId(),
              label:
                raw?.label !== undefined ? String(raw.label).trim().slice(0, 60) : `VIDEO #${idx + 1}`,
              title,
              team: String(raw?.team ?? '').trim().slice(0, 100),
              desc: String(raw?.desc ?? '').trim().slice(0, 300),
              url,
              votes: resetVotes ? 0 : matched ? matched.votes : 0,
            },
            idx
          );
        });

        if (resetVotes) {
          const nextState = syncCandidatesMirror({
            ...current,
            isOpen: false,
            status: 'closed',
            showQuickCount: false,
            showWinnerReveal: false,
            countdownStartedAt: null,
            openAt: null,
            closeCountdownStartedAt: null,
            closeAt: null,
            videos: nextVideos,
            voters: {},
            auditLog: [],
            resetCounts: {},
            updatedAt: nowIso,
          });
          const { error: arcErr } = await supabase.rpc('archive_and_swap_state_atomic', {
            p_active_id: ACTIVE_STATE_ID,
            p_session_key: `auto_before_bulkreset_${nowMs}`,
            p_session_label: `Auto-Backup Sebelum Reset Massal (${current.activeSessionLabel || current.activeSession})`,
            p_next_state: nextState,
            p_is_auto_safety: true,
          });
          if (arcErr) {
            return res.status(500).json({
              ok: false,
              error: formatDbError(arcErr, 'Gagal auto-backup sebelum simpan & reset suara.'),
            });
          }
          return res.status(200).json({
            ok: true,
            serverTime: new Date().toISOString(),
            totalVotes: 0,
            state: nextState,
          });
        }

        const nextState = syncCandidatesMirror({
          ...current,
          videos: nextVideos,
          updatedAt: nowIso,
        });
        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        });
        if (!saved.ok) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          state: saved.state,
        });
      }

      // 14. Reset Suara Sesi Ini ke 0 (Wajib Auto-Backup Permanen)
      if (subAction === 'reset_votes') {
        const zeroedVideos = getMediaList(current).map((v, i) => ({
          ...normalizeVideo(v, i),
          votes: 0,
        }));
        const nextState = syncCandidatesMirror({
          ...current,
          isOpen: false,
          status: 'closed',
          showQuickCount: false,
          showWinnerReveal: false,
          countdownStartedAt: null,
          openAt: null,
          closeCountdownStartedAt: null,
          closeAt: null,
          videos: zeroedVideos,
          voters: {},
          auditLog: [],
          resetCounts: {},
          updatedAt: nowIso,
        });

        const { error: arcErr } = await supabase.rpc('archive_and_swap_state_atomic', {
          p_active_id: ACTIVE_STATE_ID,
          p_session_key: `auto_before_reset_${nowMs}`,
          p_session_label: `Auto-Backup Sebelum Reset (${current.activeSessionLabel || current.activeSession})`,
          p_next_state: nextState,
          p_is_auto_safety: true,
        });
        if (arcErr) {
          return res.status(500).json({
            ok: false,
            error: formatDbError(arcErr, 'Gagal melakukan auto-backup sebelum reset suara.'),
          });
        }

        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: 0,
          state: nextState,
        });
      }

      // 15. Mulai Sesi Adu Ulang Khusus Video Seri (Wajib Auto-Backup Permanen)
      if (subAction === 'start_tie_runoff') {
        const tiedIds = Array.isArray(payload.videoIds)
          ? [...new Set(payload.videoIds.map((x) => String(x || '').trim()).filter(Boolean))]
          : [];
        if (tiedIds.length < 2) {
          return res.status(400).json({
            ok: false,
            error: 'Minimal 2 video seri diperlukan untuk membuka sesi adu ulang.',
          });
        }

        const currentVideos = getMediaList(current).map((v, i) => normalizeVideo(v, i));
        const runoffVideos = currentVideos
          .filter((v) => tiedIds.includes(v.id))
          .map((v) => ({ ...v, votes: 0 }));

        if (runoffVideos.length < 2) {
          return res.status(400).json({
            ok: false,
            error: 'Kandidat video seri tidak ditemukan di sesi aktif.',
          });
        }

        const nextState = syncCandidatesMirror({
          ...current,
          activeSession: `tiebreak_${nowMs}`,
          activeSessionLabel: `Adu Ulang Seri (${runoffVideos.length} Video)`,
          isOpen: false,
          status: 'closed',
          videosHidden: false,
          showQuickCount: false,
          showWinnerReveal: false,
          countdownStartedAt: null,
          openAt: null,
          closeCountdownStartedAt: null,
          closeAt: null,
          videos: runoffVideos,
          voters: {},
          auditLog: [],
          resetCounts: {},
          updatedAt: nowIso,
        });

        const { error: arcErr } = await supabase.rpc('archive_and_swap_state_atomic', {
          p_active_id: ACTIVE_STATE_ID,
          p_session_key: `auto_before_tiebreak_${nowMs}`,
          p_session_label: `Auto-Backup Sebelum Adu Ulang Seri (${current.activeSessionLabel || current.activeSession})`,
          p_next_state: nextState,
          p_is_auto_safety: true,
        });
        if (arcErr) {
          return res.status(500).json({
            ok: false,
            error: formatDbError(arcErr, 'Gagal melakukan auto-backup sebelum adu ulang seri.'),
          });
        }

        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: 0,
          state: nextState,
        });
      }

      // 16. Hapus 1 Entri Audit Log (dan Kurangi 1 Suara Secara Aman)
      if (subAction === 'delete_audit_entry') {
        const targetDevId = String(payload.deviceId || '').trim();
        const targetAuditId = String(payload.auditId || '').trim();
        const decrementVote = payload.decrementVote !== false;

        const nextAudit = Array.isArray(current.auditLog) ? [...current.auditLog] : [];
        const nextVoters = { ...current.voters };
        let removedRecord = null;

        if (targetAuditId) {
          const i = nextAudit.findIndex((r) => String(r?.id || '') === targetAuditId);
          if (i !== -1) {
            removedRecord = nextAudit.splice(i, 1)[0];
          }
        }
        if (!removedRecord && targetDevId) {
          const i = nextAudit.findIndex((r) => String(r?.deviceId || '') === targetDevId);
          if (i !== -1) {
            removedRecord = nextAudit.splice(i, 1)[0];
          }
        }

        const voterKey = targetDevId || String(removedRecord?.deviceId || '').trim();
        if (voterKey && nextVoters[voterKey]) {
          if (!removedRecord) removedRecord = nextVoters[voterKey];
          delete nextVoters[voterKey];
        }

        if (!removedRecord) {
          return res.status(404).json({ ok: false, error: 'Entri audit log tidak ditemukan.' });
        }

        const nextVideos = getMediaList(current).map((v, i) => normalizeVideo(v, i));
        if (decrementVote && removedRecord.videoId) {
          const vIdx = nextVideos.findIndex((v) => v.id === String(removedRecord.videoId));
          if (vIdx !== -1) {
            nextVideos[vIdx] = {
              ...nextVideos[vIdx],
              votes: Math.max(0, Number(nextVideos[vIdx].votes || 0) - 1),
            };
          }
        }

        const nextState = syncCandidatesMirror({
          ...current,
          videos: nextVideos,
          voters: nextVoters,
          auditLog: nextAudit,
          updatedAt: nowIso,
        });
        const saved = await saveActiveState(supabase, nextState, {
          hasUpdatedAtCol: loaded.hasUpdatedAtCol,
        });
        if (!saved.ok) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(saved.state),
          state: saved.state,
        });
      }

      return res.status(400).json({ ok: false, error: `subAction "${subAction}" tidak dikenali.` });
    }

    return res.status(400).json({ ok: false, error: `action "${action}" tidak dikenali.` });
  } catch (err) {
    console.error('[api/vote] Unhandled error:', err);
    return res.status(500).json({
      ok: false,
      error: `Terjadi error server tak terduga: ${err?.message || String(err)}`,
    });
  }
}
