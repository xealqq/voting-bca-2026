import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

function cleanEnv(value) {
  return String(value || '')
    .trim()
    .replace(/^['"]|['"]$/g, '');
}

function detectSupabaseKeyRole(key) {
  const k = cleanEnv(key);
  if (!k) return 'missing';
  if (k.startsWith('sb_publishable_')) return 'publishable';
  if (k.startsWith('sb_secret_')) return 'secret';

  const parts = k.split('.');
  if (parts.length === 3) {
    try {
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      return String(payload?.role || 'unknown');
    } catch {
      return 'unknown';
    }
  }
  return 'unknown';
}

function formatDbError(error, fallback = 'Terjadi kesalahan database.') {
  const msg = String(error?.message || fallback);
  if (error?.code === '42501' || /permission denied/i.test(msg)) {
    return `${msg} — Jalankan SQL GRANT service_role pada database dan pastikan SUPABASE_SERVICE_ROLE_KEY di Vercel memakai kunci service_role/secret (bukan anon/publishable).`;
  }
  return msg;
}

const ACTIVE_STATE_ID = cleanEnv(process.env.ACTIVE_STATE_ID) || 'main_2026';

function getSupabaseAdmin() {
  const rawUrl = cleanEnv(process.env.SUPABASE_URL);
  const serviceKey = cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (!rawUrl || !serviceKey) {
    throw new Error('SUPABASE_URL atau SUPABASE_SERVICE_ROLE_KEY belum diset di Vercel.');
  }

  const keyRole = detectSupabaseKeyRole(serviceKey);
  if (keyRole === 'anon' || keyRole === 'publishable') {
    throw new Error(
      'SUPABASE_SERVICE_ROLE_KEY di Vercel saat ini berisi kunci anon/publishable, bukan service_role/secret key. Ganti di Vercel → Settings → Environment Variables lalu Redeploy.'
    );
  }

  let cleanOrigin;
  try {
    cleanOrigin = new URL(rawUrl).origin;
  } catch {
    throw new Error('Format SUPABASE_URL di Vercel tidak valid.');
  }

  return createClient(cleanOrigin, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function isAuthorizedAdmin(req) {
  const configuredPin = cleanEnv(process.env.ADMIN_PIN);
  const incomingPin = String(req.headers['x-admin-pin'] || '').trim();
  if (!configuredPin || !incomingPin) return false;
  const expectedBuf = Buffer.from(configuredPin, 'utf8');
  const actualBuf = Buffer.from(incomingPin, 'utf8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function parseBody(req) {
  if (!req.body) return {};
  if (typeof req.body === 'string') {
    const trimmed = req.body.trim();
    return trimmed ? JSON.parse(trimmed) : {};
  }
  return req.body;
}

function extractClientIp(req) {
  const forwarded =
    req.headers['x-vercel-forwarded-for'] ||
    req.headers['x-forwarded-for'] ||
    req.headers['x-real-ip'] ||
    req.headers['cf-connecting-ip'] ||
    '';
  const first = String(forwarded).split(',')[0].trim();
  if (first) return first;
  return String(req.socket?.remoteAddress || '-').replace(/^::ffff:/, '') || '-';
}

function parseDeviceInfo(uaRaw) {
  const ua = String(uaRaw || '');
  if (!ua) return '-';

  let os = 'Lainnya';
  if (/iPhone/i.test(ua)) os = 'iPhone (iOS)';
  else if (/iPad/i.test(ua)) os = 'iPad (iOS)';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows NT/i.test(ua)) os = 'Windows';
  else if (/Macintosh|Mac OS X/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/WhatsApp/i.test(ua)) browser = 'WhatsApp';
  else if (/Instagram/i.test(ua)) browser = 'Instagram';
  else if (/FBAN|FBAV/i.test(ua)) browser = 'Facebook';
  else if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua)) browser = 'Safari';

  return `${browser} • ${os}`;
}

function maskName(name) {
  const clean = String(name || 'Peserta').trim();
  if (!clean) return 'P***';
  return clean
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => (part.length <= 1 ? `${part}*` : `${part[0]}***`))
    .join(' ');
}

function extractDriveIdServer(raw) {
  const s = String(raw || '').trim();
  if (!s || /youtube\.com|youtu\.be/i.test(s)) return '';
  if (/^[a-zA-Z0-9_-]{12,80}$/.test(s)) return s;
  const match =
    s.match(/\/file\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)/i) ||
    s.match(/\/d\/([a-zA-Z0-9_-]+)/i) ||
    s.match(/[?&]id=([a-zA-Z0-9_-]+)/i);
  return match && match[1] ? match[1] : '';
}

function isAutoNumberLabel(label) {
  const clean = String(label || '').trim();
  return /^video\s*#?\s*\d+$/i.test(clean) || /^#\s*\d+$/.test(clean);
}

function renumberAutoLabels(videos, forceAll = false) {
  return videos.map((v, idx) => {
    const hasLabelProp = Object.prototype.hasOwnProperty.call(v, 'label');
    const curLabel = hasLabelProp ? String(v.label ?? '').trim() : '';
    if (forceAll || !hasLabelProp || isAutoNumberLabel(curLabel)) {
      return { ...v, order: idx + 1, label: `VIDEO #${idx + 1}` };
    }
    return { ...v, order: idx + 1 };
  });
}

function isRawVideoId(value) {
  return /^vid-[a-z0-9-]+$/i.test(String(value || '').trim());
}

function getMediaList(state) {
  if (!state || typeof state !== 'object') return [];
  if (Array.isArray(state.videos) && state.videos.length > 0) return state.videos;
  if (Array.isArray(state.candidates) && state.candidates.length > 0) return state.candidates;
  return Array.isArray(state.videos) ? state.videos : [];
}

function sanitizeVideoObject(v, fallbackId, fallbackOrder = 1) {
  if (!v || typeof v !== 'object') return null;
  const id = String(v.id || fallbackId)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '-');
  if (!id) return null;
  const title = String(v.title ?? '').trim().slice(0, 120);
  const team = String(v.team ?? '').trim().slice(0, 100);
  const rawUrl = String(v.driveUrl ?? v.url ?? '').trim().slice(0, 500);
  const driveId = String(v.driveId || extractDriveIdServer(rawUrl)).trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const description = String(v.description ?? '').trim().slice(0, 300);
  const votes = Math.max(0, Number.parseInt(v.votes ?? 0, 10) || 0);
  const order = Math.max(1, Number.parseInt(v.order ?? fallbackOrder, 10) || fallbackOrder);

  const out = { id, order, title, team, driveUrl: rawUrl, driveId, description, votes };
  if (Object.prototype.hasOwnProperty.call(v, 'label')) {
    out.label = String(v.label ?? '').trim().slice(0, 60);
  }
  return out;
}

function sanitizeVideosInput(videos) {
  if (!Array.isArray(videos)) return [];
  return videos
    .map((v, idx) => sanitizeVideoObject(v, `V${String(idx + 1).padStart(2, '0')}`, idx + 1))
    .filter(Boolean);
}

function buildVoterIdKey(name, unit) {
  const n = String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const u = String(unit || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return `${n}|${u}`;
}

function isVipVoter(role, unit) {
  const r = String(role || '').trim().toUpperCase();
  const u = String(unit || '').trim().toLowerCase();
  return r === 'VIP' || r.includes('VIP') || u.includes('vip') || u.includes('atasan') || u.includes('ceo');
}

function syncCandidatesMirror(state) {
  if (!Array.isArray(state.candidates)) return;
  const videos = Array.isArray(state.videos) ? state.videos : [];
  state.candidates = videos.map((v, idx) => {
    const c = {
      id: v.id,
      order: v.order ?? idx + 1,
      title: v.title || '',
      team: v.team || '',
      url: v.driveUrl || '',
      description: v.description || '',
      votes: Math.max(0, Number(v.votes || 0)),
    };
    if (Object.prototype.hasOwnProperty.call(v, 'label')) c.label = v.label;
    return c;
  });
}

function findVoterRecord(voters, devId) {
  const safeDevId = String(devId || '').trim();
  if (!safeDevId) return null;
  if (voters[safeDevId] && typeof voters[safeDevId] === 'object') {
    return voters[safeDevId];
  }
  if (safeDevId.length < 6) return null;
  const legacyMatch = Object.entries(voters).find(
    ([key, val]) =>
      val &&
      typeof val === 'object' &&
      (key.startsWith(`${safeDevId}#`) || String(val.devId || '').trim() === safeDevId)
  );
  return legacyMatch ? legacyMatch[1] : null;
}

function computeTotalVotes(state) {
  return getMediaList(state).reduce((sum, v) => sum + (Number(v?.votes) || 0), 0);
}

async function settleExpiredCloseCountdown(supabase, state) {
  if (!state?.closeCountdownStartedAt || !state?.isOpen) return state;
  const sec = Math.max(1, Number(state.closeCountdownSeconds || 10));
  const endMs = new Date(state.closeCountdownStartedAt).getTime() + sec * 1000;
  if (Number.isNaN(endMs) || Date.now() < endMs) return state;

  const nextState = {
    ...state,
    isOpen: false,
    status: 'closed',
    closeCountdownStartedAt: null,
    updatedAt: new Date().toISOString(),
  };
  await supabase.from('voting_state').update({ state: nextState }).eq('id', ACTIVE_STATE_ID);
  return nextState;
}

function buildPublicPayload(state, devId) {
  const rawVideos = getMediaList(state);
  const voters =
    state?.voters && typeof state.voters === 'object' && !Array.isArray(state.voters)
      ? state.voters
      : {};
  const auditLog = Array.isArray(state?.auditLog) ? state.auditLog : [];

  const isOpen = Boolean(state?.isOpen);
  const videosHidden = Boolean(state?.videosHidden);
  const showQuickCount = Boolean(state?.showQuickCount);
  const showWinnerReveal = Boolean(state?.showWinnerReveal);
  const canSeeScores = showQuickCount || showWinnerReveal;

  const totalVotes = rawVideos.reduce((sum, v) => sum + (Number(v?.votes) || 0), 0);
  const voterRecord = findVoterRecord(voters, devId);

  const videos = videosHidden
    ? []
    : rawVideos.map((v, idx) => {
        const item = {
          id: v.id || `V${String(idx + 1).padStart(2, '0')}`,
          order: v.order ?? idx + 1,
          title: String(v.title ?? ''),
          team: String(v.team ?? ''),
          description: String(v.description ?? ''),
          driveUrl: String(v.driveUrl || v.url || ''),
          driveId: String(v.driveId || ''),
          votes: canSeeScores ? Number(v.votes || 0) : null,
        };
        if (Object.prototype.hasOwnProperty.call(v, 'label')) {
          item.label = String(v.label ?? '');
        }
        return item;
      });

  const chosenId = String(voterRecord?.videoId || voterRecord?.candidateId || '').trim();
  const chosenIdx = chosenId ? rawVideos.findIndex((v) => v.id === chosenId) : -1;
  const chosenObj = chosenIdx >= 0 ? rawVideos[chosenIdx] : null;
  const chosenTitle = chosenObj
    ? String(chosenObj.title || chosenObj.label || chosenObj.team || `Video #${chosenIdx + 1}`).trim()
    : null;
  const rawVoterTitle = String(voterRecord?.videoTitle || '').trim();
  const votedForTitle = voterRecord
    ? chosenTitle ||
      (rawVoterTitle && !isRawVideoId(rawVoterTitle) ? rawVoterTitle : null) ||
      (chosenId && !isRawVideoId(chosenId) ? chosenId : 'Video yang sebelumnya kamu pilih (sudah diperbarui panitia)')
    : null;

  const recentFeed = videosHidden
    ? []
    : auditLog
        .slice(-8)
        .reverse()
        .map((entry) => ({
          id: entry.id || `${entry.at || ''}-${entry.unit || ''}`,
          maskedName: maskName(entry.name || entry.nama),
          unit: String(entry.unit || entry.divisi || '').trim(),
          at: entry.at || entry.timestamp || null,
        }));

  return {
    ok: true,
    serverTime: new Date().toISOString(),
    activeSession: state?.activeSession || 'final_top5_2026',
    activeSessionLabel: state?.activeSessionLabel || 'Final Top 5',
    isOpen,
    videosHidden,
    status: isOpen ? 'open' : 'closed',
    showQuickCount,
    showWinnerReveal,
    countdownSeconds: Number(state?.countdownSeconds || 5),
    countdownStartedAt: state?.countdownStartedAt || null,
    closeCountdownSeconds: Number(state?.closeCountdownSeconds || 10),
    closeCountdownStartedAt: state?.closeCountdownStartedAt || null,
    tieRunoffActive: Boolean(state?.tieRunoffActive),
    tieRunoffIds: Array.isArray(state?.tieRunoffIds) ? state.tieRunoffIds : [],
    openAt: state?.openAt || null,
    mode: 'employee',
    maxVotes: 1,
    totalVotes,
    videos,
    recentFeed,
    hasVoted: Boolean(voterRecord),
    votedForTitle,
    updatedAt: state?.updatedAt || null,
  };
}

async function readActiveState(supabase) {
  const { data, error } = await supabase
    .from('voting_state')
    .select('state')
    .eq('id', ACTIVE_STATE_ID)
    .maybeSingle();

  if (error) {
    return { error: formatDbError(error, 'Gagal membaca database.'), status: 500, code: error.code || null };
  }
  if (!data?.state) {
    return { error: `Baris "${ACTIVE_STATE_ID}" belum ada di tabel voting_state.`, status: 404, code: null };
  }
  const settled = await settleExpiredCloseCountdown(supabase, data.state);
  return { state: settled };
}

async function saveActiveState(supabase, nextState) {
  const { error } = await supabase
    .from('voting_state')
    .update({ state: nextState })
    .eq('id', ACTIVE_STATE_ID);

  if (error) {
    return { error: formatDbError(error, 'Gagal menyimpan perubahan ke database.'), status: 500, code: error.code || null };
  }
  return { ok: true };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');

  let supabase;
  try {
    supabase = getSupabaseAdmin();
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }

  // GET: State publik atau Admin lengkap (?admin=1 + header x-admin-pin)
  if (req.method === 'GET') {
    const wantsAdmin = String(req.query?.admin || '') === '1';
    if (wantsAdmin && !isAuthorizedAdmin(req)) {
      return res.status(401).json({ ok: false, error: 'PIN Admin tidak valid.' });
    }

    const loaded = await readActiveState(supabase);
    if (loaded.error) {
      return res.status(loaded.status).json({ ok: false, error: loaded.error, code: loaded.code });
    }

    if (wantsAdmin) {
      return res.status(200).json({
        ok: true,
        serverTime: new Date().toISOString(),
        totalVotes: computeTotalVotes(loaded.state),
        state: loaded.state,
      });
    }

    return res.status(200).json(buildPublicPayload(loaded.state, req.query?.devId));
  }

  // POST: action = 'vote' (publik) | 'admin_mutate' (admin)
  if (req.method === 'POST') {
    let body;
    try {
      body = parseBody(req);
    } catch {
      return res.status(400).json({ ok: false, error: 'Format JSON tidak valid.' });
    }

    const { action } = body;

    if (action === 'vote') {
      const name = String(body.name || '').trim();
      const unit = String(body.unit || '').trim();
      const videoId = String(body.videoId || '').trim();
      const devId = String(body.devId || '').trim();

      if (name.length < 2 || unit.length < 1 || !videoId || devId.length < 6) {
        return res.status(400).json({
          ok: false,
          error: 'Nama, unit, dan pilihan video wajib diisi lengkap.',
        });
      }

      const current = await readActiveState(supabase);
      if (current.error) {
        return res.status(current.status).json({ ok: false, error: current.error });
      }
      if (!current.state?.isOpen) {
        return res.status(403).json({
          ok: false,
          error: 'Sesi voting sedang ditutup oleh panitia.',
        });
      }
      if (current.state?.videosHidden) {
        return res.status(403).json({
          ok: false,
          error: 'Akses video dan voting sedang ditutup sementara oleh Admin.',
        });
      }

      const clientIp = extractClientIp(req);
      const userAgent = String(req.headers['user-agent'] || '').slice(0, 260);
      const deviceInfo = parseDeviceInfo(userAgent);

      const { data, error } = await supabase.rpc('cast_vote_atomic', {
        p_active_id: ACTIVE_STATE_ID,
        p_video_id: videoId,
        p_name: name,
        p_unit: unit,
        p_dev_id: devId,
      });

      if (error) {
        const msg = formatDbError(error, 'Gagal mencatat suara.');
        const isDuplicate = msg.includes('DUPLICATE_VOTE:');
        return res.status(isDuplicate ? 409 : 400).json({
          ok: false,
          error: msg.replace('DUPLICATE_VOTE:', '').trim(),
          code: error.code || null,
        });
      }

      const { error: metaError } = await supabase.rpc('attach_vote_meta', {
        p_active_id: ACTIVE_STATE_ID,
        p_dev_id: devId,
        p_ip: clientIp,
        p_device_info: deviceInfo,
        p_user_agent: userAgent,
      });
      if (metaError) {
        console.warn('[attach_vote_meta] gagal:', metaError.code, metaError.message);
      }

      return res.status(200).json(data);
    }

    if (action === 'admin_mutate') {
      if (!isAuthorizedAdmin(req)) {
        return res.status(401).json({ ok: false, error: 'PIN Admin tidak valid.' });
      }

      const subAction = String(body.subAction || '').trim();
      const payload = body.payload && typeof body.payload === 'object' ? { ...body.payload } : {};

      if (subAction === 'toggle_open') {
        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const nextOpen = Boolean(payload.isOpen);
        const nextState = {
          ...loaded.state,
          isOpen: nextOpen,
          status: nextOpen ? 'open' : 'closed',
          countdownStartedAt: null,
          closeCountdownStartedAt: null,
          openAt: nextOpen ? new Date().toISOString() : loaded.state.openAt || null,
          updatedAt: new Date().toISOString(),
        };
        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'start_countdown') {
        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const seconds = Math.max(1, Math.min(60, Number.parseInt(payload.seconds ?? 5, 10) || 5));
        const nextState = {
          ...loaded.state,
          isOpen: false,
          status: 'closed',
          countdownSeconds: seconds,
          countdownStartedAt: new Date().toISOString(),
          closeCountdownStartedAt: null,
          updatedAt: new Date().toISOString(),
        };
        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'start_close_countdown') {
        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const totalVotes = computeTotalVotes(loaded.state);
        if (totalVotes <= 0) {
          return res.status(400).json({
            ok: false,
            error: 'Tidak dapat menjalankan countdown tutup voting saat total suara masih 0.',
          });
        }

        const seconds = Math.max(1, Math.min(300, Number.parseInt(payload.seconds ?? 10, 10) || 10));
        const nextState = {
          ...loaded.state,
          isOpen: true,
          status: 'open',
          closeCountdownSeconds: seconds,
          closeCountdownStartedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes,
          state: nextState,
        });
      }

      if (subAction === 'cancel_close_countdown') {
        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const nextState = {
          ...loaded.state,
          closeCountdownStartedAt: null,
          updatedAt: new Date().toISOString(),
        };
        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'start_tie_runoff') {
        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const ids = Array.isArray(payload.ids)
          ? payload.ids.map((x) => String(x || '').trim().toUpperCase()).filter(Boolean)
          : [];
        if (ids.length < 2) {
          return res.status(400).json({ ok: false, error: 'Adu ulang membutuhkan minimal 2 video yang seri.' });
        }

        const nextState = {
          ...loaded.state,
          tieRunoffActive: true,
          tieRunoffIds: ids,
          isOpen: true,
          status: 'open',
          closeCountdownStartedAt: null,
          updatedAt: new Date().toISOString(),
        };
        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'end_tie_runoff') {
        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const nextState = {
          ...loaded.state,
          tieRunoffActive: false,
          tieRunoffIds: [],
          updatedAt: new Date().toISOString(),
        };
        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'toggle_qc') {
        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const nextState = {
          ...loaded.state,
          showQuickCount: Boolean(payload.showQuickCount),
          updatedAt: new Date().toISOString(),
        };
        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'toggle_winners') {
        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const nextState = {
          ...loaded.state,
          showWinnerReveal: Boolean(payload.showWinnerReveal),
          updatedAt: new Date().toISOString(),
        };
        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'set_session_info') {
        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const nextState = {
          ...loaded.state,
          activeSession: String(payload.activeSession || loaded.state.activeSession || 'final_top5_2026').trim(),
          activeSessionLabel: String(
            payload.activeSessionLabel || loaded.state.activeSessionLabel || 'Final Top 5'
          ).trim(),
          updatedAt: new Date().toISOString(),
        };
        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });
        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'toggle_videos_hidden') {
        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const nextState = {
          ...loaded.state,
          videosHidden: Boolean(payload.videosHidden),
          updatedAt: new Date().toISOString(),
        };
        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });

        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'add_video') {
        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const videos = getMediaList(loaded.state).map((v, i) => ({ ...v, order: v.order ?? i + 1 }));
        const requestedId = String(payload.id || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '-');
        const usedIds = new Set(videos.map((v) => String(v.id || '').toUpperCase()));
        let newId = requestedId;
        if (!newId || usedIds.has(newId)) {
          let n = videos.length + 1;
          while (usedIds.has(`V${String(n).padStart(2, '0')}`)) n += 1;
          newId = `V${String(n).padStart(2, '0')}`;
        }

        const inputLabel = Object.prototype.hasOwnProperty.call(payload, 'label')
          ? String(payload.label ?? '').trim()
          : '';
        const autoLabel = Boolean(payload.autoLabel);

        const rawInput = {
          id: newId,
          order: Number.parseInt(payload.order, 10) || videos.length + 1,
          title: payload.title ?? '',
          team: payload.team ?? '',
          driveUrl: payload.driveUrl ?? payload.url ?? '',
          driveId: payload.driveId ?? '',
          description: payload.description ?? '',
          label: inputLabel || (autoLabel ? `VIDEO #${videos.length + 1}` : ''),
          votes: 0,
        };
        const cleaned = sanitizeVideoObject(rawInput, newId, videos.length + 1);
        if (!cleaned) {
          return res.status(400).json({ ok: false, error: 'Data video tidak valid.' });
        }

        videos.push(cleaned);
        videos.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
        const finalVideos = autoLabel ? renumberAutoLabels(videos, false) : videos;
        const nextState = {
          ...loaded.state,
          videos: finalVideos,
          updatedAt: new Date().toISOString(),
        };
        syncCandidatesMirror(nextState);

        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });

        return res.status(200).json({
          ok: true,
          addedId: cleaned.id,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'edit_video') {
        const targetId = String(payload.id || '').trim().toUpperCase();
        if (!targetId) return res.status(400).json({ ok: false, error: 'ID video wajib diisi.' });

        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const videos = getMediaList(loaded.state).map((v, i) => ({ ...v, order: v.order ?? i + 1 }));
        const idx = videos.findIndex((v) => String(v?.id).toUpperCase() === targetId);
        if (idx === -1) {
          return res.status(404).json({ ok: false, error: 'Video yang akan diedit tidak ditemukan.' });
        }

        const existing = videos[idx];
        const rawUrl = payload.driveUrl ?? payload.url ?? existing.driveUrl ?? existing.url ?? '';
        const merged = {
          id: existing.id, // Primary Key tetap terkunci
          order: Number.parseInt(payload.order, 10) || existing.order || idx + 1,
          title: payload.title !== undefined ? payload.title : existing.title ?? '',
          team: payload.team !== undefined ? payload.team : existing.team ?? '',
          driveUrl: rawUrl,
          driveId: extractDriveIdServer(rawUrl),
          description: payload.description !== undefined ? payload.description : existing.description ?? '',
          votes: Math.max(0, Number(existing.votes || 0)),
        };
        if (Object.prototype.hasOwnProperty.call(payload, 'label')) {
          merged.label = payload.label ?? '';
        } else if (Object.prototype.hasOwnProperty.call(existing, 'label')) {
          merged.label = existing.label;
        }

        videos[idx] = sanitizeVideoObject(merged, existing.id, existing.order || idx + 1);
        videos.sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
        const finalVideos = payload.autoRenumberLabels ? renumberAutoLabels(videos, false) : videos;

        const nextState = {
          ...loaded.state,
          videos: finalVideos,
          updatedAt: new Date().toISOString(),
        };
        syncCandidatesMirror(nextState);

        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });

        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'delete_video') {
        const targetId = String(payload.id || '').trim().toUpperCase();
        if (!targetId) return res.status(400).json({ ok: false, error: 'ID video wajib diisi.' });

        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const videos = getMediaList(loaded.state);
        const filtered = videos.filter((v) => String(v?.id).toUpperCase() !== targetId);
        if (filtered.length === videos.length) {
          return res.status(404).json({ ok: false, error: 'Video tidak ditemukan.' });
        }

        const finalVideos = payload.autoRenumberLabels
          ? renumberAutoLabels(filtered, false)
          : filtered.map((v, i) => ({ ...v, order: i + 1 }));

        const nextState = {
          ...loaded.state,
          videos: finalVideos,
          updatedAt: new Date().toISOString(),
        };
        syncCandidatesMirror(nextState);

        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });

        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'reorder_videos') {
        const orderedIds = Array.isArray(payload.orderedIds)
          ? payload.orderedIds.map((x) => String(x || '').trim().toUpperCase()).filter(Boolean)
          : [];
        if (orderedIds.length === 0) {
          return res.status(400).json({ ok: false, error: 'Urutan video tidak valid.' });
        }

        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const videos = getMediaList(loaded.state).map((v) => ({ ...v }));
        const byId = new Map(videos.map((v) => [String(v.id).toUpperCase(), v]));
        const reordered = [];
        const usedIds = new Set();

        orderedIds.forEach((id) => {
          if (byId.has(id) && !usedIds.has(id)) {
            reordered.push(byId.get(id));
            usedIds.add(id);
          }
        });
        videos.forEach((v) => {
          const id = String(v.id).toUpperCase();
          if (!usedIds.has(id)) {
            reordered.push(v);
            usedIds.add(id);
          }
        });

        const indexed = reordered.map((v, i) => ({ ...v, order: i + 1 }));
        const finalVideos = payload.autoRenumberLabels
          ? renumberAutoLabels(indexed, false)
          : indexed;

        const nextState = {
          ...loaded.state,
          videos: finalVideos,
          updatedAt: new Date().toISOString(),
        };
        syncCandidatesMirror(nextState);

        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });

        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'renumber_video_labels') {
        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const videos = getMediaList(loaded.state).map((v) => ({ ...v }));
        const finalVideos = renumberAutoLabels(videos, Boolean(payload.forceAll ?? true));

        const nextState = {
          ...loaded.state,
          videos: finalVideos,
          updatedAt: new Date().toISOString(),
        };
        syncCandidatesMirror(nextState);

        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });

        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'set_videos') {
        const cleaned = sanitizeVideosInput(payload.videos);
        if (cleaned.length === 0) {
          return res.status(400).json({ ok: false, error: 'Daftar video minimal 1 baris.' });
        }

        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        if (payload.preserveVotes === false) {
          const resetVideos = cleaned.map((v, i) => ({ ...v, order: i + 1, votes: 0 }));
          const nextState = {
            ...loaded.state,
            isOpen: false,
            status: 'closed',
            showQuickCount: false,
            showWinnerReveal: false,
            countdownStartedAt: null,
            closeCountdownStartedAt: null,
            tieRunoffActive: false,
            tieRunoffIds: [],
            openAt: null,
            videos: resetVideos,
            voters: {},
            auditLog: [],
            resetCounts: {},
            updatedAt: new Date().toISOString(),
          };
          syncCandidatesMirror(nextState);

          const autoKey = `auto_before_replace_${Date.now()}`;
          const { error: arcErr } = await supabase.rpc('archive_and_swap_state_atomic', {
            p_active_id: ACTIVE_STATE_ID,
            p_session_key: autoKey,
            p_session_label: `Auto-Backup Sebelum Ganti Daftar Video (${loaded.state.activeSessionLabel || ACTIVE_STATE_ID})`,
            p_next_state: nextState,
            p_is_auto_safety: true,
          });
          if (arcErr) {
            return res.status(500).json({
              ok: false,
              error: formatDbError(arcErr, 'Gagal melakukan auto-backup sebelum ganti daftar video.'),
            });
          }

          return res.status(200).json({
            ok: true,
            serverTime: new Date().toISOString(),
            totalVotes: 0,
            state: nextState,
          });
        }

        const nextState = {
          ...loaded.state,
          videos: cleaned,
          updatedAt: new Date().toISOString(),
        };
        syncCandidatesMirror(nextState);

        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });

        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      if (subAction === 'void_vote' || subAction === 'remove_single_vote' || subAction === 'reset_voter_votes') {
        const loaded = await readActiveState(supabase);
        if (loaded.error) return res.status(loaded.status).json({ ok: false, error: loaded.error });

        const state = loaded.state;
        const videos = getMediaList(state).map((v) => ({ ...v }));
        const auditLog = Array.isArray(state.auditLog) ? [...state.auditLog] : [];
        const voters =
          state.voters && typeof state.voters === 'object' && !Array.isArray(state.voters)
            ? { ...state.voters }
            : {};
        const resetCounts =
          state.resetCounts && typeof state.resetCounts === 'object' && !Array.isArray(state.resetCounts)
            ? { ...state.resetCounts }
            : {};

        const reqVoteId = String(payload.voteId || '').trim();
        const reqVoterKey = String(payload.voterKey || payload.entryKey || '').trim();
        const reqDevId = String(payload.devId || '').trim();
        const reqVideoId = String(payload.videoId || '').trim();

        let auditIdx = -1;
        if (reqVoteId) {
          auditIdx = auditLog.findIndex((entry) => String(entry?.id || '') === reqVoteId);
        }
        const auditEntry = auditIdx >= 0 ? auditLog[auditIdx] : null;

        let matchedVoterKey = '';
        if (reqVoterKey && Object.prototype.hasOwnProperty.call(voters, reqVoterKey)) {
          matchedVoterKey = reqVoterKey;
        } else {
          const searchDev = String(auditEntry?.devId || auditEntry?.deviceId || reqDevId || '').trim();
          const searchVid = String(auditEntry?.videoId || auditEntry?.candidateId || reqVideoId || '').trim();
          if (searchDev && Object.prototype.hasOwnProperty.call(voters, searchDev)) {
            matchedVoterKey = searchDev;
          } else if (searchDev) {
            const found = Object.entries(voters).find(([vk, info]) => {
              if (!info || typeof info !== 'object') return false;
              const vDev = String(info.devId || vk.split('#')[0] || '').trim();
              const vVid = String(info.videoId || info.candidateId || '').trim();
              return vDev === searchDev && (!searchVid || !vVid || vVid === searchVid);
            });
            if (found) matchedVoterKey = found[0];
          }
        }
        const voterEntry = matchedVoterKey ? voters[matchedVoterKey] : null;

        if (!auditEntry && !voterEntry) {
          return res.status(404).json({ ok: false, error: 'Entri suara tidak ditemukan atau sudah dihapus.' });
        }

        const targetName = String(auditEntry?.name || auditEntry?.nama || voterEntry?.name || voterEntry?.nama || payload.name || '-').trim();
        const targetUnit = String(auditEntry?.unit || auditEntry?.divisi || voterEntry?.unit || voterEntry?.divisi || payload.unit || '-').trim();
        const targetRole = String(auditEntry?.role || voterEntry?.role || payload.role || '').trim();
        const targetVideoId = String(
          auditEntry?.videoId ||
          auditEntry?.candidateId ||
          voterEntry?.videoId ||
          voterEntry?.candidateId ||
          reqVideoId ||
          ''
        ).trim();

        if (subAction === 'reset_voter_votes') {
          const vip = isVipVoter(targetRole, targetUnit);
          const maxReset = vip ? 3 : 1;
          const idKey = buildVoterIdKey(targetName, targetUnit);
          const used = Number(resetCounts[idKey] || 0);
          if (used >= maxReset) {
            return res.status(400).json({
              ok: false,
              error: `Batas reset suara untuk "${targetName}" sudah habis (${used}/${maxReset}x). Gunakan tombol Anulir bila suara tidak sah.`,
            });
          }
          resetCounts[idKey] = used + 1;
        }

        if (auditIdx >= 0) {
          auditLog.splice(auditIdx, 1);
        }
        if (matchedVoterKey) {
          delete voters[matchedVoterKey];
        }

        if (targetVideoId) {
          const vIdx = videos.findIndex((v) => String(v?.id) === targetVideoId);
          if (vIdx >= 0) {
            videos[vIdx].votes = Math.max(0, Number(videos[vIdx].votes || 0) - 1);
          }
        }

        const nextState = {
          ...state,
          videos,
          auditLog,
          voters,
          resetCounts,
          updatedAt: new Date().toISOString(),
        };
        syncCandidatesMirror(nextState);

        const saved = await saveActiveState(supabase, nextState);
        if (saved.error) return res.status(saved.status).json({ ok: false, error: saved.error });

        return res.status(200).json({
          ok: true,
          serverTime: new Date().toISOString(),
          totalVotes: computeTotalVotes(nextState),
          state: nextState,
        });
      }

      const { data, error } = await supabase.rpc('admin_mutate_atomic', {
        p_active_id: ACTIVE_STATE_ID,
        p_action: subAction,
        p_payload: payload,
      });

      if (error) {
        return res.status(400).json({
          ok: false,
          error: formatDbError(error, 'Gagal memperbarui state admin.'),
          code: error.code || null,
        });
      }
      return res.status(200).json({
        ...data,
        serverTime: new Date().toISOString(),
        totalVotes: data?.state ? computeTotalVotes(data.state) : undefined,
      });
    }

    return res.status(400).json({ ok: false, error: 'Action tidak dikenali.' });
  }

  return res.status(405).json({ ok: false, error: 'Method tidak diizinkan.' });
}
