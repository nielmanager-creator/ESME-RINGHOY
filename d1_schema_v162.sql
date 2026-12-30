-- LUX VOICE CHAT ROOM — D1 Server-Authoritative Schema (v162)
-- Database binding name: DB (Lux)
-- Coins/Chips are virtual entertainment tokens used strictly for games & sending gifts.
-- Diamonds are Withdrawable Diamonds earned from gifts, hosting, and weekly room rewards.

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  name TEXT,
  pin TEXT,
  country TEXT DEFAULT 'International',
  flag TEXT DEFAULT '🌐',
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
);

CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  title TEXT,
  owner_id TEXT,
  raw_json TEXT,
  updated_at INTEGER
);

CREATE TABLE IF NOT EXISTS ledger_tx (
  tx_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  tx_type TEXT NOT NULL,
  -- Allowed tx_type values:
  -- 'COIN_PURCHASE', 'GAME_BET', 'GAME_WIN', 'GIFT_SEND', 'GIFT_LUCKY_WIN',
  -- 'GIFT_HOST_DIAMONDS', 'GIFT_AGENCY_CUT', 'ROOM_REWARD_WEEKLY',
  -- 'WITHDRAW_HOLD', 'WITHDRAW_APPROVED', 'WITHDRAW_REFUND', 'CEO_GRANT'
  currency TEXT NOT NULL, -- 'coins' or 'diamonds'
  delta REAL NOT NULL,
  balance_after REAL NOT NULL,
  ref_id TEXT,
  meta_json TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ledger_account ON ledger_tx(account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ledger_type ON ledger_tx(tx_type, created_at DESC);

CREATE TABLE IF NOT EXISTS withdrawals (
  req_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  country TEXT NOT NULL,
  assigned_seller TEXT NOT NULL,
  channel TEXT NOT NULL,
  payout_account TEXT NOT NULL,
  diamonds_amount REAL NOT NULL,
  rate_per_usd REAL NOT NULL DEFAULT 4000000,
  status TEXT NOT NULL DEFAULT 'pending', -- 'pending' | 'approved' | 'rejected'
  note TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolved_by TEXT
);

CREATE INDEX IF NOT EXISTS idx_withdraw_status ON withdrawals(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_withdraw_account ON withdrawals(account_id, created_at DESC);
