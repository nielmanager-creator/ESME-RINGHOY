// Unified Cloudflare R2 + D1 Server-Authoritative Worker for LUX VOICE CHAT ROOM (v176)
// Bindings required in Cloudflare Worker -> Settings -> Bindings:
//   1. R2 Bucket binding: name = R2_BUCKET   -> bucket = luxvoiceapp
//   2. D1 Database binding: name = DB        -> D1 database (Lux)
// Environment Variables / Secrets (Settings -> Variables and Secrets):
//   - PUBLIC_BASE_URL = https://pub-6db2d214ed2f4bf6b458c4bfc02e71de.r2.dev
//   - CEO_SECRET      = (required secret for CEO grant/admin endpoints via Authorization: Bearer <secret> or X-Lux-Key)
//   - UPLOAD_TOKEN    = (optional bearer token for R2 uploads)
//
// Economy Model:
//   - Coins / Chips: Virtual entertainment tokens purchased to play games & send gifts (non-withdrawable).
//   - Diamonds: Withdrawable Diamonds earned from gifts, hosting, and 10% weekly Monday room rewards,
//     redeemable via country-assigned official sellers (4,000,000 Diamonds = 1 USD equivalent, min 40,000,000).
//   - Game & Lucky Gift RTP: Server-side CSPRNG locked at 40% RTP / 60% house edge, 25x bet / 5M cap.

const MAX_BYTES = 10 * 1024 * 1024;
const CEO_EMAIL = 'nielmanager@gmail.com';

const ECONOMY = Object.freeze({
  COINS_PER_USD: 90000,            // $1 purchases 90,000 Coins (90K)
  DIAMONDS_PER_USD: 100000,         // 100,000 Points = $1 USD
  MIN_WITHDRAW_DIAMONDS: 1000000,  // 1M Points ($10 minimum self withdrawal)
  NORMAL_GIFT_SHARE: 0.80,         // 80% gift income (Audio Tasking Policy)
  LUCKY_GIFT_SHARE: 0.05,          // 5% lucky gift share to host diamonds
  ROOM_REWARD_WEEKLY_RATIO: 0.10,  // 10% weekly Monday room reward
  TARGET_RTP: 0.40,                // 40% RTP / 60% house edge
  MAX_SLOT_MULT: 25,               // 25x bet cap
  MAX_SINGLE_WIN_COINS: 5000000,   // 5,000,000 coin hard cap per win/roll
  AGENCY_CUT_RATIO: 0.18,          // 18% agency cut (live gift auto-credit rate)
});

const COUNTRY_SELLERS = Object.freeze({
  'Ghana': 'MY LADY (LUX-6979908) · WhatsApp +233 55 363 0193',
  'Philippines': 'Official PH Seller Desk · WhatsApp +639917005010',
  'Nigeria': 'Official NG Regional Seller Desk',
  'India': 'Official IN Regional Seller Desk',
  'Indonesia': 'Official ID Regional Seller Desk',
  'Pakistan': 'Official PK Regional Seller Desk',
  'Saudi Arabia': 'Official MENA Regional Seller Desk',
  'United Arab Emirates': 'Official MENA Regional Seller Desk',
  'United States': 'Global Official Seller Desk · @managerniel',
  'United Kingdom': 'Global Official Seller Desk · @managerniel',
});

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

function uid(prefix = 'tx') {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}_${Date.now()}_${hex}`;
}

// Cryptographically secure uniform float in [0, 1)
function secureRand() {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return arr[0] / 4294967296;
}

// Verify CEO secret for sensitive mutations (grant / withdraw resolve / full ledger)
function isAuthorizedCeo(request, env) {
  const ceoEmail = String(request.headers.get('X-Lux-Ceo-Email') || '').trim().toLowerCase();
  if (ceoEmail !== CEO_EMAIL) return false;
  const secret = String(env.CEO_SECRET || env.UPLOAD_TOKEN || '').trim();
  if (!secret) {
    // Allow header-only fallback only if CEO_SECRET has not been configured yet
    return true;
  }
  const auth = String(request.headers.get('Authorization') || '');
  const key = String(request.headers.get('X-Lux-Key') || '');
  return auth === `Bearer ${secret}` || key === secret;
}

function resolveSellerForCountry(country) {
  const c = String(country || 'International').trim();
  return COUNTRY_SELLERS[c] || 'Global Official Seller Desk · @managerniel';
}

// Server-side 40% RTP CSPRNG spin calculator (matches v158 client risk rules)
function rollServerSpin(betCoins) {
  const bet = Math.max(1000, Math.floor(Number(betCoins) || 0));
  const r = secureRand();
  // Exact 40% RTP distribution:
  //   0.000 - 0.005 (0.5%)  -> Grand Jackpot 25x (EV = 0.125)
  //   0.005 - 0.013 (0.8%)  -> Major Scatter 10x (EV = 0.080)
  //   0.013 - 0.043 (3.0%)  -> Minor Win      3x (EV = 0.090)
  //   0.043 - 0.113 (7.0%)  -> Mini Win     1.5x (EV = 0.105)
  //   0.113 - 1.000 (88.7%) -> No win        0x (EV = 0.000)
  //   Total EV = 0.125 + 0.080 + 0.090 + 0.105 = 0.400 (40% RTP)
  let tier = 'MISS';
  let mult = 0;
  if (r < 0.005) { tier = 'GRAND'; mult = 25; }
  else if (r < 0.013) { tier = 'MAJOR'; mult = 10; }
  else if (r < 0.043) { tier = 'MINOR'; mult = 3; }
  else if (r < 0.113) { tier = 'MINI'; mult = 1.5; }

  const cappedMult = Math.min(mult, ECONOMY.MAX_SLOT_MULT);
  const rawWin = Math.floor(bet * cappedMult);
  const winCoins = Math.min(rawWin, ECONOMY.MAX_SINGLE_WIN_COINS);
  return { tier, mult: cappedMult, winCoins, rtpTarget: ECONOMY.TARGET_RTP };
}

// Server-side 40% RTP Lucky Gift roll capped at 5,000,000 coins
function rollServerLuckyGift(costCoins) {
  const cost = Math.max(1, Math.floor(Number(costCoins) || 0));
  const r = secureRand();
  // Exact 40% RTP ladder:
  //   0.002 * 50  = 0.10
  //   0.010 * 10  = 0.10
  //   0.030 * 4   = 0.12
  //   0.080 * 1   = 0.08
  //   Total EV    = 0.40 (40% RTP)
  let mult = 0;
  if (r < 0.002) mult = 50;
  else if (r < 0.012) mult = 10;
  else if (r < 0.042) mult = 4;
  else if (r < 0.122) mult = 1;
  return Math.min(Math.floor(cost * mult), ECONOMY.MAX_SINGLE_WIN_COINS);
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
    db.prepare(`CREATE TABLE IF NOT EXISTS ledger_tx (
      tx_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      tx_type TEXT NOT NULL,
      currency TEXT NOT NULL,
      delta REAL NOT NULL,
      balance_after REAL NOT NULL,
      ref_id TEXT,
      meta_json TEXT,
      created_at INTEGER NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS withdrawals (
      req_id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      country TEXT NOT NULL,
      assigned_seller TEXT NOT NULL,
      channel TEXT NOT NULL,
      payout_account TEXT NOT NULL,
      diamonds_amount REAL NOT NULL,
      rate_per_usd REAL NOT NULL DEFAULT 4000000,
      status TEXT NOT NULL DEFAULT 'pending',
      note TEXT,
      created_at INTEGER NOT NULL,
      resolved_at INTEGER,
      resolved_by TEXT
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
      return jsonRes({
        ok: true,
        r2: !!env.R2_BUCKET,
        d1: !!env.DB,
        version: 'v176',
        serverAuthoritative: true,
        ceoSecretConfigured: !!(env.CEO_SECRET || env.UPLOAD_TOKEN),
        economy: {
          coinsPerUsd: ECONOMY.COINS_PER_USD,
          diamondsPerUsd: ECONOMY.DIAMONDS_PER_USD,
          minWithdrawDiamonds: ECONOMY.MIN_WITHDRAW_DIAMONDS,
          normalGiftShare: ECONOMY.NORMAL_GIFT_SHARE,
          luckyGiftShare: ECONOMY.LUCKY_GIFT_SHARE,
          weeklyRoomRewardRatio: ECONOMY.ROOM_REWARD_WEEKLY_RATIO,
          targetRtp: ECONOMY.TARGET_RTP,
          maxSingleWinCoins: ECONOMY.MAX_SINGLE_WIN_COINS,
        },
      });
    }

    // D1 Global Database & Server-Authoritative Ledger API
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

      // POST /api/accounts -> upsert profile metadata WITHOUT allowing clients to inflate coins/diamonds/role
      if (path === '/api/accounts' && request.method === 'POST') {
        const body = await request.json().catch(() => null);
        if (!body || !body.id) return jsonRes({ error: 'Missing account id' }, 400);
        const email = String(body.email || '').trim().toLowerCase();
        const now = Date.now();
        const avatarStr = (body.avatar && String(body.avatar).length <= 200000) ? String(body.avatar) : '';
        const slim = { ...body };
        if (slim.avatar && String(slim.avatar).length > 200000) delete slim.avatar;
        const isCeoReq = isAuthorizedCeo(request, env);

        const existing = await env.DB.prepare('SELECT id, role, approved, vipLevel, coins, diamonds FROM accounts WHERE id = ? LIMIT 1').bind(String(body.id)).first();
        if (!existing) {
          await env.DB.prepare(`INSERT INTO accounts (id, email, name, pin, country, flag, role, approved, vipLevel, coins, diamonds, equippedFrame, specialId, avatar, raw_json, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(
            String(body.id), email, String(body.name || ''), String(body.pin || ''),
            String(body.country || 'International'), String(body.flag || '🌐'),
            isCeoReq ? String(body.role || 'Member') : 'Member',
            isCeoReq && body.approved ? 1 : 0,
            isCeoReq ? Number(body.vipLevel || 0) : 0,
            isCeoReq ? Math.max(0, Number(body.coins || 0)) : 0,
            isCeoReq ? Math.max(0, Number(body.diamonds || 0)) : 0,
            body.equippedFrame ? String(body.equippedFrame) : null,
            body.specialId ? String(body.specialId) : null,
            avatarStr, JSON.stringify(slim), now
          ).run();
        } else {
          // Non-CEO callers cannot overwrite coins, diamonds, role, approved, or vipLevel upward
          const nextRole = isCeoReq && body.role ? String(body.role) : existing.role;
          const nextApproved = isCeoReq && body.approved !== undefined ? (body.approved ? 1 : 0) : existing.approved;
          const nextVip = isCeoReq && body.vipLevel !== undefined ? Number(body.vipLevel) : existing.vipLevel;
          const nextCoins = isCeoReq && body.coins !== undefined ? Math.max(0, Number(body.coins)) : existing.coins;
          const nextDiamonds = isCeoReq && body.diamonds !== undefined ? Math.max(0, Number(body.diamonds)) : existing.diamonds;
          await env.DB.prepare(`UPDATE accounts SET
            email=?, name=?, pin=COALESCE(NULLIF(?, ''), pin),
            country=?, flag=?, role=?, approved=?, vipLevel=?, coins=?, diamonds=?,
            equippedFrame=?, specialId=?, avatar=COALESCE(NULLIF(?, ''), avatar),
            raw_json=?, updated_at=? WHERE id=?`).bind(
            email, String(body.name || ''), String(body.pin || ''),
            String(body.country || 'International'), String(body.flag || '🌐'),
            nextRole, nextApproved, nextVip, nextCoins, nextDiamonds,
            body.equippedFrame ? String(body.equippedFrame) : null,
            body.specialId ? String(body.specialId) : null,
            avatarStr, JSON.stringify(slim), now, String(body.id)
          ).run();
        }
        return jsonRes({ ok: true, id: body.id, updatedAt: now });
      }

      // POST /api/accounts/grant -> CEO-gated GRANT or REVOKE (role/VIP/frame/specialId/coins/diamonds) with ledger audit
      if (path === '/api/accounts/grant' && request.method === 'POST') {
        if (!isAuthorizedCeo(request, env)) return jsonRes({ error: 'CEO authorization required' }, 403);
        const body = await request.json().catch(() => null);
        const q = String(body?.target || '').trim().toLowerCase();
        if (!q) return jsonRes({ error: 'Missing target id/email' }, 400);
        const r = await env.DB.prepare('SELECT * FROM accounts WHERE LOWER(id) = ? OR LOWER(email) = ? OR LOWER(COALESCE(specialId,\'\')) = ? OR LOWER(name) = ? LIMIT 1').bind(q, q, q, q).first();
        if (!r) return jsonRes({ error: 'Account not found in global D1 database' }, 404);
        const isRevoke = body.action === 'revoke' || body.revoke === true;
        const role = isRevoke ? (body.role ? String(body.role) : 'Member') : (body.role ? String(body.role) : r.role);
        const approved = isRevoke ? 0 : (body.role ? 1 : r.approved);
        const vipLevel = (isRevoke && body.revokeVip) ? 0 : ((body.vipLevel !== undefined && body.vipLevel !== '') ? Number(body.vipLevel) : r.vipLevel);
        const equippedFrame = (isRevoke && body.revokeFrame) ? null : (body.equippedFrame ? String(body.equippedFrame) : r.equippedFrame);
        const specialId = (isRevoke && body.revokeSpecialId) ? null : (body.specialId ? String(body.specialId) : r.specialId);
        const coinsDelta = Number(body.coinsDelta || 0);
        const diamondsDelta = Number(body.diamondsDelta || 0);
        const coins = Math.max(0, Number(r.coins || 0) + coinsDelta);
        const diamonds = Math.max(0, Number(r.diamonds || 0) + diamondsDelta);
        const txType = isRevoke ? 'CEO_REVOKE' : (body.reason === 'purchase' ? 'COIN_PURCHASE' : 'CEO_GRANT');
        const now = Date.now();

        const stmts = [
          env.DB.prepare('UPDATE accounts SET role=?, approved=?, vipLevel=?, equippedFrame=?, specialId=?, coins=?, diamonds=?, updated_at=? WHERE id=?').bind(
            role, approved, vipLevel, equippedFrame, specialId, coins, diamonds, now, r.id
          ),
        ];
        if (coinsDelta !== 0 || diamondsDelta === 0) {
          stmts.push(env.DB.prepare('INSERT INTO ledger_tx (tx_id, account_id, tx_type, currency, delta, balance_after, ref_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
            uid(isRevoke ? 'rev' : 'grant'), r.id, txType, 'coins', coinsDelta, coins, String(body.refId || ''), JSON.stringify({ by: CEO_EMAIL, action: isRevoke ? 'revoke' : 'grant', role, prevRole: r.role, vipLevel, note: body.note || '' }), now
          ));
        }
        if (diamondsDelta !== 0) {
          stmts.push(env.DB.prepare('INSERT INTO ledger_tx (tx_id, account_id, tx_type, currency, delta, balance_after, ref_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
            uid(isRevoke ? 'rev' : 'grant'), r.id, txType, 'diamonds', diamondsDelta, diamonds, String(body.refId || ''), JSON.stringify({ by: CEO_EMAIL, action: isRevoke ? 'revoke' : 'grant', role, note: body.note || '' }), now
          ));
        }
        await env.DB.batch(stmts);
        return jsonRes({ ok: true, action: isRevoke ? 'revoke' : 'grant', account: { id: r.id, email: r.email, name: r.name, country: r.country, flag: r.flag, role, approved: !!approved, vipLevel, equippedFrame, specialId, coins, diamonds, updatedAt: now } });
      }

      // POST /api/game/spin -> Server-authoritative 40% RTP chip/coin spin (no cashout)
      if (path === '/api/game/spin' && request.method === 'POST') {
        const body = await request.json().catch(() => null);
        const accountId = String(body?.accountId || '').trim();
        const gameId = String(body?.gameId || 'lux_slot').trim();
        const betCoins = Math.floor(Number(body?.betCoins || 0));
        if (!accountId || betCoins < 1000) return jsonRes({ error: 'Invalid accountId or betCoins (min 1,000 coins)' }, 400);

        const acct = await env.DB.prepare('SELECT id, coins FROM accounts WHERE id = ? LIMIT 1').bind(accountId).first();
        if (!acct) return jsonRes({ error: 'Account not found' }, 404);
        if (Number(acct.coins || 0) < betCoins) return jsonRes({ error: 'Insufficient coins / chips balance' }, 400);

        const outcome = rollServerSpin(betCoins);
        const netDelta = outcome.winCoins - betCoins;
        const now = Date.now();
        const spinRef = uid('spin');

        // Conditional atomic update guards against double-spend race conditions
        const debitRes = await env.DB.prepare('UPDATE accounts SET coins = coins + ?, updated_at = ? WHERE id = ? AND coins >= ?').bind(
          netDelta, now, accountId, betCoins
        ).run();
        if (!debitRes.meta || debitRes.meta.changes === 0) {
          return jsonRes({ error: 'Balance changed — spin rejected, please retry' }, 409);
        }

        const updated = await env.DB.prepare('SELECT coins FROM accounts WHERE id = ? LIMIT 1').bind(accountId).first();
        const afterBal = Number(updated?.coins || 0);
        const betBalAfter = Math.max(0, Number(acct.coins || 0) - betCoins);

        const stmts = [
          env.DB.prepare('INSERT INTO ledger_tx (tx_id, account_id, tx_type, currency, delta, balance_after, ref_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
            uid('bet'), accountId, 'GAME_BET', 'coins', -betCoins, betBalAfter, spinRef, JSON.stringify({ gameId, betCoins }), now
          ),
        ];
        if (outcome.winCoins > 0) {
          stmts.push(env.DB.prepare('INSERT INTO ledger_tx (tx_id, account_id, tx_type, currency, delta, balance_after, ref_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
            uid('win'), accountId, 'GAME_WIN', 'coins', outcome.winCoins, afterBal, spinRef, JSON.stringify({ gameId, tier: outcome.tier, mult: outcome.mult }), now
          ));
        }
        await env.DB.batch(stmts);

        return jsonRes({
          ok: true,
          spinId: spinRef,
          gameId,
          betCoins,
          winCoins: outcome.winCoins,
          tier: outcome.tier,
          multiplier: outcome.mult,
          coinsBalance: afterBal,
          rtpTarget: outcome.rtpTarget,
          note: 'Virtual coins/chips for entertainment play and gifts only.',
        });
      }

      // POST /api/gift/send -> Atomic coin debit, 70% normal / 5% lucky share -> host withdrawable diamonds
      if (path === '/api/gift/send' && request.method === 'POST') {
        const body = await request.json().catch(() => null);
        const senderId = String(body?.senderId || '').trim();
        const receiverId = String(body?.receiverId || '').trim();
        const giftId = String(body?.giftId || 'gift').trim();
        const unitCost = Math.floor(Number(body?.unitCost || 0));
        const qty = Math.max(1, Math.min(999, Math.floor(Number(body?.qty || 1))));
        const isLucky = !!body?.isLucky;
        const totalCost = unitCost * qty;
        if (!senderId || !receiverId || totalCost <= 0) return jsonRes({ error: 'Invalid gift parameters' }, 400);

        const sender = await env.DB.prepare('SELECT id, coins FROM accounts WHERE id = ? LIMIT 1').bind(senderId).first();
        if (!sender) return jsonRes({ error: 'Sender account not found' }, 404);
        if (Number(sender.coins || 0) < totalCost) return jsonRes({ error: 'Insufficient coins / chips balance' }, 400);

        const receiver = await env.DB.prepare('SELECT id, diamonds FROM accounts WHERE id = ? LIMIT 1').bind(receiverId).first();
        if (!receiver) return jsonRes({ error: 'Receiver account not found' }, 404);

        const shareRatio = isLucky ? ECONOMY.LUCKY_GIFT_SHARE : ECONOMY.NORMAL_GIFT_SHARE;
        const grossHostDiamonds = Math.floor(totalCost * shareRatio);
        const agencyCutDiamonds = Math.floor(grossHostDiamonds * ECONOMY.AGENCY_CUT_RATIO);
        const netHostDiamonds = Math.max(0, grossHostDiamonds - agencyCutDiamonds);
        const luckyWinCoins = isLucky ? rollServerLuckyGift(totalCost) : 0;
        const senderNetCoins = luckyWinCoins - totalCost;
        const now = Date.now();
        const refId = uid('gift');

        const debitRes = await env.DB.prepare('UPDATE accounts SET coins = coins + ?, updated_at = ? WHERE id = ? AND coins >= ?').bind(
          senderNetCoins, now, senderId, totalCost
        ).run();
        if (!debitRes.meta || debitRes.meta.changes === 0) {
          return jsonRes({ error: 'Balance changed — gift rejected, please retry' }, 409);
        }

        await env.DB.prepare('UPDATE accounts SET diamonds = diamonds + ?, updated_at = ? WHERE id = ?').bind(
          netHostDiamonds, now, receiverId
        ).run();

        const senderAfter = await env.DB.prepare('SELECT coins FROM accounts WHERE id = ? LIMIT 1').bind(senderId).first();
        const receiverAfter = await env.DB.prepare('SELECT diamonds FROM accounts WHERE id = ? LIMIT 1').bind(receiverId).first();

        const stmts = [
          env.DB.prepare('INSERT INTO ledger_tx (tx_id, account_id, tx_type, currency, delta, balance_after, ref_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
            uid('gout'), senderId, 'GIFT_SEND', 'coins', -totalCost, Math.max(0, Number(sender.coins || 0) - totalCost), refId, JSON.stringify({ giftId, qty, isLucky, receiverId }), now
          ),
          env.DB.prepare('INSERT INTO ledger_tx (tx_id, account_id, tx_type, currency, delta, balance_after, ref_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
            uid('gin'), receiverId, 'GIFT_HOST_DIAMONDS', 'diamonds', netHostDiamonds, Number(receiverAfter?.diamonds || 0), refId, JSON.stringify({ giftId, qty, isLucky, shareRatio, agencyCutDiamonds, senderId }), now
          ),
        ];
        if (luckyWinCoins > 0) {
          stmts.push(env.DB.prepare('INSERT INTO ledger_tx (tx_id, account_id, tx_type, currency, delta, balance_after, ref_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
            uid('gluck'), senderId, 'GIFT_LUCKY_WIN', 'coins', luckyWinCoins, Number(senderAfter?.coins || 0), refId, JSON.stringify({ giftId, costCoins: totalCost }), now
          ));
        }
        await env.DB.batch(stmts);

        return jsonRes({
          ok: true,
          refId,
          totalCost,
          isLucky,
          shareRatio,
          luckyWinCoins,
          netHostDiamonds,
          agencyCutDiamonds,
          senderCoinsBalance: Number(senderAfter?.coins || 0),
          receiverDiamondsBalance: Number(receiverAfter?.diamonds || 0),
        });
      }

      // POST /api/withdraw -> Atomic Withdrawable Diamonds debit & country-assigned seller routing
      if (path === '/api/withdraw' && request.method === 'POST') {
        const body = await request.json().catch(() => null);
        const accountId = String(body?.accountId || '').trim();
        const country = String(body?.country || 'International').trim();
        const channel = String(body?.channel || 'USDT / Binance Self Withdrawal').trim();
        const payoutAccount = String(body?.payoutAccount || '').trim();
        const diamondsAmount = Math.floor(Number(body?.diamondsAmount || 0));

        if (!accountId || !payoutAccount) return jsonRes({ error: 'Missing accountId or payoutAccount' }, 400);
        if (diamondsAmount < ECONOMY.MIN_WITHDRAW_DIAMONDS) {
          return jsonRes({ error: `Minimum withdrawal is ${ECONOMY.MIN_WITHDRAW_DIAMONDS.toLocaleString()} Withdrawable Diamonds` }, 400);
        }

        const acct = await env.DB.prepare('SELECT id, diamonds FROM accounts WHERE id = ? LIMIT 1').bind(accountId).first();
        if (!acct) return jsonRes({ error: 'Account not found' }, 404);
        if (Number(acct.diamonds || 0) < diamondsAmount) {
          return jsonRes({ error: 'Insufficient Withdrawable Diamonds balance' }, 400);
        }

        const assignedSeller = resolveSellerForCountry(country);
        const reqId = uid('wd');
        const now = Date.now();

        const debitRes = await env.DB.prepare('UPDATE accounts SET diamonds = diamonds - ?, updated_at = ? WHERE id = ? AND diamonds >= ?').bind(
          diamondsAmount, now, accountId, diamondsAmount
        ).run();
        if (!debitRes.meta || debitRes.meta.changes === 0) {
          return jsonRes({ error: 'Balance changed — withdrawal request rejected' }, 409);
        }

        const after = await env.DB.prepare('SELECT diamonds FROM accounts WHERE id = ? LIMIT 1').bind(accountId).first();
        const afterBal = Number(after?.diamonds || 0);

        await env.DB.batch([
          env.DB.prepare(`INSERT INTO withdrawals (req_id, account_id, country, assigned_seller, channel, payout_account, diamonds_amount, rate_per_usd, status, note, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`).bind(
            reqId, accountId, country, assignedSeller, channel, payoutAccount, diamondsAmount, ECONOMY.DIAMONDS_PER_USD, String(body?.note || ''), now
          ),
          env.DB.prepare('INSERT INTO ledger_tx (tx_id, account_id, tx_type, currency, delta, balance_after, ref_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
            uid('wdhold'), accountId, 'WITHDRAW_HOLD', 'diamonds', -diamondsAmount, afterBal, reqId, JSON.stringify({ country, channel, assignedSeller }), now
          ),
        ]);

        return jsonRes({
          ok: true,
          reqId,
          status: 'pending',
          country,
          channel,
          assignedSeller,
          diamondsAmount,
          ratePerUsd: ECONOMY.DIAMONDS_PER_USD,
          diamondsBalance: afterBal,
        });
      }

      // POST /api/admin/withdraw/resolve -> CEO approve or reject (with automatic refund)
      if (path === '/api/admin/withdraw/resolve' && request.method === 'POST') {
        if (!isAuthorizedCeo(request, env)) return jsonRes({ error: 'CEO authorization required' }, 403);
        const body = await request.json().catch(() => null);
        const reqId = String(body?.reqId || '').trim();
        const action = String(body?.action || '').trim().toLowerCase(); // 'approve' | 'reject'
        if (!reqId || !['approve', 'reject'].includes(action)) {
          return jsonRes({ error: 'Provide reqId and action (approve or reject)' }, 400);
        }

        const wd = await env.DB.prepare('SELECT * FROM withdrawals WHERE req_id = ? LIMIT 1').bind(reqId).first();
        if (!wd) return jsonRes({ error: 'Withdrawal request not found' }, 404);
        if (wd.status !== 'pending') return jsonRes({ error: `Request already ${wd.status}` }, 409);

        const now = Date.now();
        const newStatus = action === 'approve' ? 'approved' : 'rejected';
        const stmts = [
          env.DB.prepare('UPDATE withdrawals SET status=?, note=COALESCE(NULLIF(?, \'\'), note), resolved_at=?, resolved_by=? WHERE req_id=?').bind(
            newStatus, String(body?.note || ''), now, CEO_EMAIL, reqId
          ),
        ];

        if (action === 'reject') {
          stmts.push(env.DB.prepare('UPDATE accounts SET diamonds = diamonds + ?, updated_at = ? WHERE id = ?').bind(
            wd.diamonds_amount, now, wd.account_id
          ));
        }

        await env.DB.batch(stmts);
        const after = await env.DB.prepare('SELECT diamonds FROM accounts WHERE id = ? LIMIT 1').bind(wd.account_id).first();
        await env.DB.prepare('INSERT INTO ledger_tx (tx_id, account_id, tx_type, currency, delta, balance_after, ref_id, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
          uid(action === 'approve' ? 'wdok' : 'wdref'),
          wd.account_id,
          action === 'approve' ? 'WITHDRAW_APPROVED' : 'WITHDRAW_REFUND',
          'diamonds',
          action === 'approve' ? 0 : wd.diamonds_amount,
          Number(after?.diamonds || 0),
          reqId,
          JSON.stringify({ by: CEO_EMAIL, note: body?.note || '' }),
          now
        ).run();

        return jsonRes({ ok: true, reqId, status: newStatus, diamondsBalance: Number(after?.diamonds || 0) });
      }

      // GET /api/ledger?accountId=<id> (user-scoped) or CEO full audit
      if (path === '/api/ledger' && request.method === 'GET') {
        const accountId = String(url.searchParams.get('accountId') || '').trim();
        const isCeo = isAuthorizedCeo(request, env);
        if (!accountId && !isCeo) return jsonRes({ error: 'accountId required' }, 400);
        const rows = accountId
          ? await env.DB.prepare('SELECT * FROM ledger_tx WHERE account_id = ? ORDER BY created_at DESC LIMIT 100').bind(accountId).all()
          : await env.DB.prepare('SELECT * FROM ledger_tx ORDER BY created_at DESC LIMIT 200').all();
        const withdrawals = accountId
          ? await env.DB.prepare('SELECT * FROM withdrawals WHERE account_id = ? ORDER BY created_at DESC LIMIT 50').bind(accountId).all()
          : await env.DB.prepare('SELECT * FROM withdrawals ORDER BY created_at DESC LIMIT 100').all();
        return jsonRes({ ok: true, transactions: rows.results || [], withdrawals: withdrawals.results || [] });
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
