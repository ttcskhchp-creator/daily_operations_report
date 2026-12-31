/**
 * Vercel Edge Proxy (Zero-Dependency) — /api/ops-edge (v2 · Schema-Verified App 2)
 * Phục vụ Hub & App 2: Meta-First (jobs_hash / plan_hash) + Storage Edge Cache + ETag 304
 */
const crypto = require('crypto');

const DEFAULT_URL = 'https://tncacmmosygygbplwobr.supabase.co';
const DEFAULT_KEY = 'sb_publishable_sIaJPsZCE_1GNMZJF7DfLQ_7Vbg3gsL';
const DEFAULT_BUCKET = 'tos-vessel-plans';

function cleanEnv(v) { return String(v || '').trim().replace(/^["']+|["']+$/g, ''); }

function buildHeaders(key, extra = {}) {
  const h = { apikey: key, ...extra };
  if (!/^sb_(secret|publishable)_/i.test(key)) h.Authorization = `Bearer ${key}`;
  return h;
}

function isAllowedPath(raw) {
  const p = String(raw || '').trim().replace(/^\/+/, '');
  if (!p || p.includes('..') || p.includes('//')) return false;
  if (p === '_deleted_vessels.json') return true;
  if (p === '_bot_control/bot_alerts.json' || p === '_bot_control/ops_benchmarks.json') return true;
  if (/^_integration\/[a-zA-Z0-9._-]+\.(json|json\.gz)$/i.test(p)) return true;
  if (/^_archive\/[a-zA-Z0-9._\/-]+\.(json|json\.gz)$/i.test(p)) return true;
  if (/^[a-zA-Z0-9._-]+\/(jobs|tentative|reserved|final|edi_stowage|ops_annotations)\.(json|json\.gz)$/i.test(p)) return true;
  return false;
}

function resolveCacheControl(p, vStr) {
  const isManual = vStr.startsWith('m_') || vStr.includes('_m_');
  if (isManual) return 'public, max-age=10, s-maxage=15, stale-while-revalidate=30';
  if (/^_archive\/\d{4}\/\d{2}\//i.test(p)) {
    return 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=86400';
  }
  const hasImmutableHash = Boolean(vStr && vStr.length >= 8 && /^[a-zA-Z0-9_-]+$/.test(vStr));
  if (/\/(jobs|tentative|reserved|final|edi_stowage)\.json/i.test(p)) {
    if (hasImmutableHash) return 'public, max-age=300, s-maxage=1800, stale-while-revalidate=3600';
    return /\/jobs\.json/i.test(p)
      ? 'public, max-age=20, s-maxage=45, stale-while-revalidate=90'
      : 'public, max-age=60, s-maxage=180, stale-while-revalidate=300';
  }
  if (/tanvu_berth_plan\.json$/i.test(p) || p === '_archive/_index.json') {
    return 'public, max-age=60, s-maxage=180, stale-while-revalidate=300';
  }
  return 'public, max-age=20, s-maxage=45, stale-while-revalidate=90';
}

function matchEtag(req, res, tag) {
  const quoted = `"${tag}"`;
  res.setHeader('ETag', quoted);
  const inm = String((req.headers && req.headers['if-none-match']) || '').trim();
  return Boolean(inm && (inm === quoted || inm.replace(/^W\//, '') === quoted));
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, If-None-Match');
  res.setHeader('Access-Control-Expose-Headers', 'ETag, X-CHP-Edge-Proxy');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method Not Allowed' });

  const u = new URL(String(req.url || '/'), 'https://local.vercel.app');
  const qGet = (k) => String((req.query && req.query[k]) || u.searchParams.get(k) || '').trim();
  const type = (qGet('type') || (qGet('path') ? 'raw' : 'meta')).toLowerCase();

  const baseUrl = (cleanEnv(process.env.SUPABASE_URL) || DEFAULT_URL).replace(/\/+$/, '');
  const key = cleanEnv(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || process.env.SUPABASE_ANON_KEY) || DEFAULT_KEY;
  const bucket = cleanEnv(process.env.APP2_BUCKET) || DEFAULT_BUCKET;

  try {
    if (type === 'meta') {
      const restUrl = `${baseUrl}/rest/v1/vessel_sessions?select=session_id,vessel_name,voyage,berth,jobs_hash,plan_hash,is_archived,updated_at&or=(is_archived.is.null,is_archived.eq.false)&order=updated_at.desc&limit=25`;
      const r = await fetch(restUrl, { headers: buildHeaders(key, { Accept: 'application/json' }) });
      if (!r.ok) return res.status(502).json({ ok: false, error: `REST HTTP ${r.status}` });
      const rows = await r.json();
      const sig = crypto.createHash('sha256').update(JSON.stringify(rows || [])).digest('hex').slice(0, 16);
      res.setHeader('Cache-Control', 'public, max-age=15, s-maxage=30, stale-while-revalidate=60');
      res.setHeader('X-CHP-Edge-Proxy', 'ops-edge-v2');
      if (matchEtag(req, res, `ops-meta-${sig}`)) return res.status(304).end();
      return res.status(200).json({ ok: true, sessions: Array.isArray(rows) ? rows : [], server_time: new Date().toISOString() });
    }

    const rawPath = qGet('path').replace(/^\/+/, '');
    const vStr = qGet('v');
    if (!isAllowedPath(rawPath)) {
      return res.status(400).json({ ok: false, error: 'Đường dẫn path không được phép.' });
    }
    const encPath = rawPath.split('/').map(encodeURIComponent).join('/');
    const r = await fetch(`${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encPath}`, {
      headers: buildHeaders(key)
    });
    if (!r.ok) {
      res.setHeader('Cache-Control', 'public, max-age=10, s-maxage=15');
      return res.status(r.status === 404 || r.status === 400 ? 404 : 502).json({ ok: false, error: `HTTP ${r.status}` });
    }
    const buf = Buffer.from(await r.arrayBuffer());
    const bufTag = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 20);
    res.setHeader('Cache-Control', resolveCacheControl(rawPath, vStr));
    res.setHeader('X-CHP-Edge-Proxy', 'ops-edge-v2');
    if (matchEtag(req, res, `ops-raw-${bufTag}`)) return res.status(304).end();
    res.setHeader('Content-Type', rawPath.endsWith('.gz') ? 'application/gzip' : 'application/json; charset=utf-8');
    return res.status(200).send(buf);
  } catch (_) {
    return res.status(502).json({ ok: false, error: 'Lỗi máy chủ proxy App 2.' });
  }
};
