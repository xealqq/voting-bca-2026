import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const ACTIVE_STATE_ID = process.env.ACTIVE_STATE_ID || 'main_2026';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getSupabaseAdmin() {
  const url = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error('SUPABASE_URL atau SUPABASE_SERVICE_ROLE_KEY belum diset di Vercel.');
  }
  return createClient(url, serviceKey, { auth: { persistSession: false } });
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
        .select('id, session_key, session_label, source_state_id, is_auto_safety, candidate_count, voter_count, snapshot_state, archived_at');

      const { data, error } = id
        ? await query.eq('id', id).single()
        : await query.eq('session_key', sessionKey).single();

      if (error || !data) {
        return res.status(404).json({ ok: false, error: 'Arsip backup tidak ditemukan.' });
      }
      return res.status(200).json({ ok: true, backup: data });
    }

    const { data, error } = await supabase
      .from('voting_backups')
      .select('id, session_key, session_label, source_state_id, is_auto_safety, candidate_count, voter_count, archived_at')
      .order('archived_at', { ascending: false });

    if (error) {
      return res.status(500).json({ ok: false, error: error.message });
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
      if (!sessionKey || !sessionLabel) {
        return res.status(400).json({ ok: false, error: 'Kode arsip dan label sesi wajib diisi.' });
      }
      if (action === 'archive_and_switch' && (!nextState || typeof nextState !== 'object')) {
        return res.status(400).json({ ok: false, error: 'Data sesi tujuan (nextState) tidak valid.' });
      }

      const { data, error } = await supabase.rpc('archive_and_swap_state_atomic', {
        p_active_id: ACTIVE_STATE_ID,
        p_session_key: String(sessionKey),
        p_session_label: String(sessionLabel),
        p_next_state: action === 'archive_and_switch' ? nextState : null,
        p_is_auto_safety: false,
      });

      if (error) {
        const isDuplicate = error.code === '23505';
        return res.status(isDuplicate ? 409 : 500).json({
          ok: false,
          error: isDuplicate
            ? `Kode arsip "${sessionKey}" sudah ada. Gunakan kode baru (mis. tambah _v2) supaya arsip lama tidak tertimpa.`
            : error.message,
        });
      }
      return res.status(200).json(data);
    }

    if (action === 'restore') {
      if (!backupId || !UUID_REGEX.test(String(backupId))) {
        return res.status(400).json({ ok: false, error: 'backupId tidak valid.' });
      }
      const { data, error } = await supabase.rpc('restore_voting_backup', {
        p_active_id: ACTIVE_STATE_ID,
        p_backup_id: String(backupId),
      });
      if (error) {
        return res.status(500).json({ ok: false, error: error.message });
      }
      return res.status(200).json(data);
    }

    return res.status(400).json({ ok: false, error: 'Action tidak dikenali.' });
  }

  return res.status(405).json({ ok: false, error: 'Method tidak diizinkan.' });
}
