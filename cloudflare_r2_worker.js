// Unified Cloudflare R2 + D1 Worker for LUX VOICE CHAT ROOM (v129)
// Bindings required in Cloudflare Worker -> Settings -> Bindings:
//   1. R2 Bucket binding: name = R2_BUCKET   -> bucket = luxvoiceapp
//   2. D1 Database binding: name = DB        -> your D1 database (e.g. luxvoice-db)
// Optional Environment Variables:
//   - PUBLIC_BASE_URL = https://pub-6db2d214ed2f4bf6b458c4bfc02e71de.r2.dev
//   - UPLOAD_TOKEN    = (optional bearer token)

const MAX_BYTES = 10 * 1024 * 1024;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Lux-Key, X-Lux-Ceo-Email',
};

function jsonRes(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

async function ensureSchema(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE,
      name TEXT,
      pin TEXT,
      country TEXT,
      flag TEXT,
      role TEXT DEFAULT 'Member',
      approved INTEGER DEFAULT 0,
      vipLevel INTEGER DEFAULT 0,
      coins REAL DEFAULT 0,
      diamonds REAL DEFAULT 0,
      equippedFrame TEXT,
      specialId TEXT,
      avatar TEXT,
      raw_json TEXT,
      updated_at INTEGER
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY,
      title TEXT,
      owner_id TEXT,
      raw_json TEXT,
      updated_at INTEGER
    )`),
  ]);
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    // Health check
    if (path === '/api/health') {
      return jsonRes({ ok: true, r2: !!env.R2_BUCKET, d1: !!env.DB, version: 'v129' });
    }

    // D1 Global Database API
    if (path.startsWith('/api/')) {
      if (!env.DB) return jsonRes({ error: 'D1 binding DB not configured yet' }, 503);
      await ensureSchema(env.DB);

      // GET /api/accounts -> list all global accounts
      if (path === '/api/accounts' && request.method === 'GET') {
        const rows = await env.DB.prepare('SELECT id, email, name, country, flag, role, approved, vipLevel, coins, diamonds, equippedFrame, specialId, avatar, raw_json, updated_at FROM accounts ORDER BY updated_at DESC LIMIT 500').all();
        const accounts = (rows.results || []).map((r) => {
          let extra = {};
          try { extra = r.raw_json ? JSON.parse(r.raw_json) : {}; } catch (e) {}
          return { ...extra, id: r.id, email: r.email, name: r.name, country: r.country, flag: r.flag, role: r.role, approved: !!r.approved, vipLevel: r.vipLevel || 0, coins: r.coins || 0, diamonds: r.diamonds || 0, equippedFrame: r.equippedFrame || null, specialId: r.specialId || null, avatar: r.avatar || extra.avatar || '', updatedAt: r.updated_at || 0 };
        });
        return jsonRes({ ok: true, accounts });
      }

      // GET /api/accounts/find?q=<id_or_email>
      if (path === '/api/accounts/find' && request.method === 'GET') {
        const q = (url.searchParams.get('q') || '').trim().toLowerCase();
        if (!q) return jsonRes({ error: 'Missing query q' }, 400);
        const r = await env.DB.prepare('SELECT * FROM accounts WHERE LOWER(id) = ? OR LOWER(email) = ? OR LOWER(name) = ? LIMIT 1').bind(q, q, q).first();
        if (!r) return jsonRes({ ok: false, account: null }, 404);
        let extra = {};
        try { extra = r.raw_json ? JSON.parse(r.raw_json) : {}; } catch (e) {}
        return jsonRes({ ok: true, account: { ...extra, id: r.id, email: r.email, name: r.name, pin: r.pin || extra.pin, country: r.country, flag: r.flag, role: r.role, approved: !!r.approved, vipLevel: r.vipLevel || 0, coins: r.coins || 0, diamonds: r.diamonds || 0, equippedFrame: r.equippedFrame || null, specialId: r.specialId || null, avatar: r.avatar || extra.avatar || '', updatedAt: r.updated_at || 0 } });
      }

      // POST /api/accounts -> upsert user account from any country
      if (path === '/api/accounts' && request.method === 'POST') {
        const body = await request.json().catch(() => null);
        if (!body || !body.id) return jsonRes({ error: 'Missing account id' }, 400);
        const email = String(body.email || '').trim().toLowerCase();
        const now = Date.now();
        const avatarStr = (body.avatar && String(body.avatar).length <= 2000) ? String(body.avatar) : '';
        const slim = { ...body };
        if (slim.avatar && String(slim.avatar).length > 2000) delete slim.avatar;
        await env.DB.prepare(`INSERT INTO accounts (id, email, name, pin, country, flag, role, approved, vipLevel, coins, diamonds, equippedFrame, specialId, avatar, raw_json, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            email=excluded.email, name=excluded.name, pin=COALESCE(NULLIF(excluded.pin,''), accounts.pin),
            country=excluded.country, flag=excluded.flag, role=excluded.role, approved=excluded.approved,
            vipLevel=excluded.vipLevel, coins=excluded.coins, diamonds=excluded.diamonds,
            equippedFrame=excluded.equippedFrame, specialId=excluded.specialId,
            avatar=COALESCE(NULLIF(excluded.avatar,''), accounts.avatar),
            raw_json=excluded.raw_json, updated_at=excluded.updated_at`).bind(
          String(body.id), email, String(body.name || ''), String(body.pin || ''),
          String(body.country || 'International'), String(body.flag || '🌐'),
          String(body.role || 'Member'), body.approved ? 1 : 0,
          Number(body.vipLevel || 0), Number(body.coins || 0), Number(body.diamonds || 0),
          body.equippedFrame ? String(body.equippedFrame) : null,
          body.specialId ? String(body.specialId) : null,
          avatarStr, JSON.stringify(slim), now
        ).run();
        return jsonRes({ ok: true, id: body.id, updatedAt: now });
      }

      // POST /api/accounts/grant -> CEO assigns role / VIP / frame / coins / diamonds globally
      if (path === '/api/accounts/grant' && request.method === 'POST') {
        const ceoEmail = String(request.headers.get('X-Lux-Ceo-Email') || '').trim().toLowerCase();
        if (ceoEmail !== 'nielmanager@gmail.com') return jsonRes({ error: 'CEO access only' }, 403);
        const body = await request.json().catch(() => null);
        const q = String(body?.target || '').trim().toLowerCase();
        if (!q) return jsonRes({ error: 'Missing target id/email' }, 400);
        const r = await env.DB.prepare('SELECT * FROM accounts WHERE LOWER(id) = ? OR LOWER(email) = ? LIMIT 1').bind(q, q).first();
        if (!r) return jsonRes({ error: 'Account not found in global D1 database' }, 404);
        const role = body.role ? String(body.role) : r.role;
        const approved = body.role ? 1 : r.approved;
        const vipLevel = (body.vipLevel !== undefined && body.vipLevel !== '') ? Number(body.vipLevel) : r.vipLevel;
        const equippedFrame = body.equippedFrame ? String(body.equippedFrame) : r.equippedFrame;
        const specialId = body.specialId ? String(body.specialId) : r.specialId;
        const coins = Math.max(0, Number(r.coins || 0) + Number(body.coinsDelta || 0));
        const diamonds = Math.max(0, Number(r.diamonds || 0) + Number(body.diamondsDelta || 0));
        const now = Date.now();
        await env.DB.prepare('UPDATE accounts SET role=?, approved=?, vipLevel=?, equippedFrame=?, specialId=?, coins=?, diamonds=?, updated_at=? WHERE id=?').bind(
          role, approved, vipLevel, equippedFrame, specialId, coins, diamonds, now, r.id
        ).run();
        return jsonRes({ ok: true, account: { id: r.id, email: r.email, name: r.name, country: r.country, flag: r.flag, role, approved: !!approved, vipLevel, equippedFrame, specialId, coins, diamonds, updatedAt: now } });
      }

      // GET /api/rooms & POST /api/rooms
      if (path === '/api/rooms' && request.method === 'GET') {
        const rows = await env.DB.prepare('SELECT raw_json FROM rooms ORDER BY updated_at DESC LIMIT 200').all();
        const rooms = (rows.results || []).map((r) => { try { return JSON.parse(r.raw_json); } catch (e) { return null; } }).filter(Boolean);
        return jsonRes({ ok: true, rooms });
      }
      if (path === '/api/rooms' && request.method === 'POST') {
        const body = await request.json().catch(() => null);
        if (!body || !body.id) return jsonRes({ error: 'Missing room id' }, 400);
        const now = Date.now();
        await env.DB.prepare(`INSERT INTO rooms (id, title, owner_id, raw_json, updated_at) VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET title=excluded.title, raw_json=excluded.raw_json, updated_at=excluded.updated_at`).bind(
          String(body.id), String(body.title || ''), String(body.ownerId || ''), JSON.stringify(body), now
        ).run();
        return jsonRes({ ok: true, id: body.id, updatedAt: now });
      }

      return jsonRes({ error: 'Not found' }, 404);
    }

    // Existing R2 Image Upload Handler
    if (request.method !== 'POST') return jsonRes({ error: 'Method not allowed' }, 405);
    if (env.UPLOAD_TOKEN) {
      const auth = request.headers.get('Authorization') || '';
      if (auth !== `Bearer ${env.UPLOAD_TOKEN}`) return jsonRes({ error: 'Unauthorized' }, 401);
    }
    const contentType = request.headers.get('Content-Type') || 'image/webp';
    if (!contentType.startsWith('image/')) return jsonRes({ error: 'Only image uploads allowed' }, 400);
    const rawKey = url.searchParams.get('key') || request.headers.get('X-Lux-Key') || `uploads/lux_${Date.now()}.webp`;
    const key = rawKey.replace(/[^a-zA-Z0-9/._-]/g, '_').replace(/^\/+/, '');
    const buf = await request.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > MAX_BYTES) return jsonRes({ error: 'File empty or exceeds 10 MB' }, 413);
    await env.R2_BUCKET.put(key, buf, { httpMetadata: { contentType, cacheControl: 'public, max-age=31536000, immutable' } });
    const base = String(env.PUBLIC_BASE_URL || 'https://pub-6db2d214ed2f4bf6b458c4bfc02e71de.r2.dev').replace(/\/+$/, '');
    return jsonRes({ ok: true, key, url: base ? `${base}/${key}` : '' });
  },
};
