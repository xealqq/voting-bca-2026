import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

function cleanEnv(value) {
  return String(value || '')
    .trim()
    .replace(/^['"]|['"]$/g, '');
}

const ACTIVE_STATE_ID = cleanEnv(process.env.ACTIVE_STATE_ID) || 'main_2026';

function getSupabaseAdmin() {
  const rawUrl = cleanEnv(process.env.SUPABASE_URL);
  const serviceKey = cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (!rawUrl || !serviceKey) {
    throw new Error('SUPABASE_URL atau SUPABASE_SERVICE_ROLE_KEY belum diset di Vercel.');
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
  if (typeof req.body === 'string') return JSON.parse(req.body);
  return req.body;
}

function extractClientIp(req) {
  const forwarded =
    req.headers['x-vercel-forwarded-for'] ||
    req.headers['x-forwarded-for'] ||
    req.headers['x-real-ip'] ||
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

function sanitizeVideosInput(videos) {
  if (!Array.isArray(videos)) return [];
  return videos
    .map((v, idx) => {
      const id = String(v?.id || `vid-${idx + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '-');
      const title = String(v?.title || '').trim();
      const team = String(v?.team || '').trim();
      const driveUrl = String(v?.driveUrl || '').trim();
      const driveId = String(v?.driveId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
      const votes = Math.max(0, Number.parseInt(v?.votes ?? 0, 10) || 0);
      if (!title) return null;
      return { id, title, team, driveUrl, driveId, votes };
    })
    .filter(Boolean);
}

function buildPublicPayload(state, devId) {
  const rawVideos = Array.isArray(state?.videos) ? state.videos : [];
  const voters = state?.voters && typeof state.voters === 'object' && !Array.isArray(state.voters)
    ? state.voters
    : {};
  const auditLog = Array.isArray(state?.auditLog) ? state.auditLog : [];

  const isOpen = Boolean(state?.isOpen);
  const showQuickCount = Boolean(state?.showQuickCount);
  const showWinnerReveal = Boolean(state?.showWinnerReveal);
  const canSeeScores = showQuickCount || showWinnerReveal;

  const totalVotes = rawVideos.reduce((sum, v) => sum + (Number(v?.votes) || 0), 0);
  const safeDevId = String(devId || '').trim();
  const voterRecord = safeDevId ? voters[safeDevId] : null;

  const videos = rawVideos.map((v, idx) => ({
    id: v.id || `vid-${idx + 1}`,
    title: v.title || `Video ${idx + 1}`,
    team: v.team || '',
    driveUrl: v.driveUrl || '',
    driveId: v.driveId || '',
    votes: canSeeScores ? Number(v.votes || 0) : null,
  }));

  // Publik hanya menerima 8 feed ter-mask tanpa pilihan video
  const recentFeed = auditLog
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
    status: isOpen ? 'open' : 'closed',
    showQuickCount,
    showWinnerReveal,
    countdownSeconds: Number(state?.countdownSeconds || 5),
    countdownStartedAt: state?.countdownStartedAt || null,
    openAt: state?.openAt || null,
    mode: 'employee',
    maxVotes: 1,
    totalVotes,
    videos,
    recentFeed,
    hasVoted: Boolean(voterRecord),
    votedForTitle: voterRecord?.videoTitle || null,
    updatedAt: state?.updatedAt || null,
  };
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

    const { data, error } = await supabase
      .from('voting_state')
      .select('state')
      .eq('id', ACTIVE_STATE_ID)
      .maybeSingle();

    if (error) {
      return res.status(500).json({
        ok: false,
        error: `Gagal membaca database: ${error.message}`,
        code: error.code || null,
      });
    }

    if (!data?.state) {
      return res.status(404).json({
        ok: false,
        error: `Baris "${ACTIVE_STATE_ID}" belum ada di tabel voting_state.`,
      });
    }

    if (wantsAdmin) {
      const state = data.state;
      const rawVideos = Array.isArray(state.videos) ? state.videos : [];
      const totalVotes = rawVideos.reduce((sum, v) => sum + (Number(v?.votes) || 0), 0);
      return res.status(200).json({
        ok: true,
        serverTime: new Date().toISOString(),
        totalVotes,
        state,
      });
    }

    return res.status(200).json(buildPublicPayload(data.state, req.query?.devId));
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
        const msg = error.message || 'Gagal mencatat suara.';
        const isDuplicate = msg.includes('DUPLICATE_VOTE:');
        return res.status(isDuplicate ? 409 : 400).json({
          ok: false,
          error: msg.replace('DUPLICATE_VOTE:', '').trim(),
        });
      }

      // Simpan IP & Perangkat/OS secara non-blocking agar vote tetap sukses walau SQL tambahan belum dijalankan
      try {
        await supabase.rpc('attach_vote_meta', {
          p_active_id: ACTIVE_STATE_ID,
          p_dev_id: devId,
          p_ip: clientIp,
          p_device_info: deviceInfo,
          p_user_agent: userAgent,
        });
      } catch {
        // Lewati jika RPC belum dipasang
      }

      return res.status(200).json(data);
    }

    if (action === 'admin_mutate') {
      if (!isAuthorizedAdmin(req)) {
        return res.status(401).json({ ok: false, error: 'PIN Admin tidak valid.' });
      }

      const subAction = String(body.subAction || '').trim();
      const payload = body.payload && typeof body.payload === 'object' ? { ...body.payload } : {};

      if (subAction === 'set_videos') {
        const cleaned = sanitizeVideosInput(payload.videos);
        if (cleaned.length === 0) {
          return res.status(400).json({ ok: false, error: 'Daftar video tidak boleh kosong.' });
        }
        payload.videos = cleaned;
      }

      const { data, error } = await supabase.rpc('admin_mutate_atomic', {
        p_active_id: ACTIVE_STATE_ID,
        p_action: subAction,
        p_payload: payload,
      });

      if (error) {
        return res.status(400).json({ ok: false, error: error.message });
      }
      return res.status(200).json(data);
    }

    return res.status(400).json({ ok: false, error: 'Action tidak dikenali.' });
  }

  return res.status(405).json({ ok: false, error: 'Method tidak diizinkan.' });
}
