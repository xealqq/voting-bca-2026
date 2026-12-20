import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

function cleanEnv(value) {
  return String(value || '')
    .trim()
    .replace(/^['"]|['"]$/g, '');
}

const ACTIVE_STATE_ID = cleanEnv(process.env.ACTIVE_STATE_ID) || 'main_2026';

function getSupabaseAdmin() {
  const url = cleanEnv(process.env.SUPABASE_URL).replace(/\/+$/, '');
  const serviceKey = cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY);
  if (!url || !serviceKey) {
    throw new Error('SUPABASE_URL atau SUPABASE_SERVICE_ROLE_KEY belum diset di Vercel.');
  }
  return createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

// Info diagnosa aman (tidak menampilkan isi kunci rahasia)
function getSafeDebugInfo() {
  const url = cleanEnv(process.env.SUPABASE_URL).replace(/\/+$/, '');
  const serviceKey = cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY);

  let supabaseHost = null;
  try {
    supabaseHost = url ? new URL(url).host : 'KOSONG';
  } catch {
    supabaseHost = 'FORMAT_URL_TIDAK_VALID';
  }

  let keyType = 'KOSONG';
  let jwtRole = null;
  let jwtRef = null;

  if (serviceKey.startsWith('sb_publishable_')) {
    keyType = 'sb_publishable (SALAH: ini key publik)';
  } else if (serviceKey.startsWith('sb_secret_')) {
    keyType = 'sb_secret';
  } else if (serviceKey.startsWith('eyJ')) {
    keyType = 'legacy_jwt';
    try {
      const parts = serviceKey.split('.');
      if (parts.length === 3) {
        const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
        const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
        const payload = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
        jwtRole = payload?.role || null;
        jwtRef = payload?.ref || null;
      }
    } catch {
      jwtRole = 'GAGAL_BACA_JWT';
    }
  } else if (serviceKey) {
    keyType = 'FORMAT_TIDAK_DIKENALI';
  }

  return {
    activeStateId: ACTIVE_STATE_ID,
    supabaseHost,
    keyType,
    jwtRole,
    jwtRef,
    keyLength: serviceKey.length,
  };
}

function isAuthorizedAdmin(req) {
  const configuredPin = process.env.ADMIN_PIN || '';
  const incomingPin = String(req.headers['x-admin-pin'] || '');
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

  // Hanya kirim 8 entri terakhir yang di-mask (tanpa pilihan video agar tally tetap rahasia)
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

  // GET: State publik atau Admin lengkap (?admin=1)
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
        error: `Error asli Supabase: ${error.message || 'Unknown error'}`,
        code: error.code || null,
        hint: error.hint || null,
        details: error.details || null,
        debug: getSafeDebugInfo(),
      });
    }

    if (!data?.state) {
      return res.status(404).json({
        ok: false,
        error: `Query sukses tapi baris "${ACTIVE_STATE_ID}" menghasilkan 0 data di tabel voting_state.`,
        debug: getSafeDebugInfo(),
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
