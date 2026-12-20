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
    return `${msg} — Jalankan SQL GRANT service_role pada public.voting_backups dan pastikan SUPABASE_SERVICE_ROLE_KEY di Vercel memakai kunci service_role/secret (bukan anon/publishable).`;
  }
  return msg;
}

const ACTIVE_STATE_ID = cleanEnv(process.env.ACTIVE_STATE_ID) || 'main_2026';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');

  if (!isAuthorizedAdmin(req)) {
    return res.status(401).json({ ok: false, error: 'PIN Admin tidak valid.' });
  }

  let supabase;
  try {
    supabase = getSupabaseAdmin();
  } catch (err) {
    return res.status(500).json({ ok: false, error: err.message });
  }

  // GET: Daftar ringkas arsip atau detail 1 arsip penuh (callback read-only)
  if (req.method === 'GET') {
    const id = req.query?.id ? String(req.query.id).trim() : null;
    const sessionKey = req.query?.session_key ? String(req.query.session_key).trim() : null;

    if (id || sessionKey) {
      if (id && !UUID_REGEX.test(id)) {
        return res.status(400).json({ ok: false, error: 'Format ID backup tidak valid.' });
      }
      const query = supabase
        .from('voting_backups')
        .select(
          'id, session_key, session_label, source_state_id, is_auto_safety, candidate_count, voter_count, snapshot_state, archived_at'
        );

      const { data, error } = id
        ? await query.eq('id', id).maybeSingle()
        : await query.eq('session_key', sessionKey).maybeSingle();

      if (error) {
        return res.status(500).json({
          ok: false,
          error: formatDbError(error, 'Gagal membaca detail arsip backup.'),
          code: error.code || null,
        });
      }
      if (!data) {
        return res.status(404).json({ ok: false, error: 'Arsip backup tidak ditemukan.' });
      }
      return res.status(200).json({ ok: true, backup: data });
    }

    const { data, error } = await supabase
      .from('voting_backups')
      .select('id, session_key, session_label, source_state_id, is_auto_safety, candidate_count, voter_count, archived_at')
      .order('archived_at', { ascending: false });

    if (error) {
      return res.status(500).json({
        ok: false,
        error: formatDbError(error, 'Gagal memuat daftar arsip backup.'),
        code: error.code || null,
      });
    }
    return res.status(200).json({ ok: true, backups: data || [] });
  }

  // POST: archive | archive_and_switch | restore
  if (req.method === 'POST') {
    let body;
    try {
      body = parseBody(req);
    } catch {
      return res.status(400).json({ ok: false, error: 'Body JSON tidak valid.' });
    }

    const { action, sessionKey, sessionLabel, nextState, backupId } = body;

    if (action === 'archive' || action === 'archive_and_switch') {
      const cleanKey = String(sessionKey || '').trim();
      const cleanLabel = String(sessionLabel || '').trim();
      if (!cleanKey || !cleanLabel) {
        return res.status(400).json({ ok: false, error: 'Kode arsip dan label sesi wajib diisi.' });
      }
      if (action === 'archive_and_switch' && (!nextState || typeof nextState !== 'object')) {
        return res.status(400).json({ ok: false, error: 'Data sesi tujuan (nextState) tidak valid.' });
      }

      const { data, error } = await supabase.rpc('archive_and_swap_state_atomic', {
        p_active_id: ACTIVE_STATE_ID,
        p_session_key: cleanKey,
        p_session_label: cleanLabel,
        p_next_state: action === 'archive_and_switch' ? nextState : null,
        p_is_auto_safety: false,
      });

      if (error) {
        const isDuplicate = error.code === '23505';
        return res.status(isDuplicate ? 409 : 500).json({
          ok: false,
          error: isDuplicate
            ? `Kode arsip "${cleanKey}" sudah ada. Gunakan kode baru (mis. tambah _v2) supaya arsip lama tidak tertimpa.`
            : formatDbError(error, 'Gagal membackup sesi.'),
          code: error.code || null,
        });
      }
      return res.status(200).json(data);
    }

    if (action === 'restore') {
      const cleanBackupId = String(backupId || '').trim();
      if (!cleanBackupId || !UUID_REGEX.test(cleanBackupId)) {
        return res.status(400).json({ ok: false, error: 'backupId tidak valid.' });
      }
      const { data, error } = await supabase.rpc('restore_voting_backup', {
        p_active_id: ACTIVE_STATE_ID,
        p_backup_id: cleanBackupId,
      });
      if (error) {
        return res.status(500).json({
          ok: false,
          error: formatDbError(error, 'Gagal melakukan restore backup.'),
          code: error.code || null,
        });
      }
      return res.status(200).json(data);
    }

    return res.status(400).json({ ok: false, error: 'Action tidak dikenali.' });
  }

  return res.status(405).json({ ok: false, error: 'Method tidak diizinkan.' });
}
