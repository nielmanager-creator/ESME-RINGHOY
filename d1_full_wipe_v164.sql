-- LUX VOICE CHAT ROOM — D1 Full Wipe Script (v164)
-- IMPORTANT: Export a backup of your D1 database before running!
-- Removes all non-CEO users, rooms, ledger transactions, and withdrawal requests,
-- and resets the CEO account balance (nielmanager@gmail.com) to 0 coins / 0 diamonds.

DELETE FROM accounts WHERE LOWER(COALESCE(email, '')) != 'nielmanager@gmail.com';
UPDATE accounts
SET coins = 0,
    diamonds = 0,
    updated_at = CAST(strftime('%s','now') AS INTEGER) * 1000
WHERE LOWER(COALESCE(email, '')) = 'nielmanager@gmail.com';

DELETE FROM rooms;
DELETE FROM ledger_tx;
DELETE FROM withdrawals;
