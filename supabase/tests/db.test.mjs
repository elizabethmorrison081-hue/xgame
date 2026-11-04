// Database tests for supabase/migrations: run with `npm run test:db`.
// Each check calls the SQL functions as the app does (player, anon or server key).
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { createDb, as, expectError } from './harness.mjs';

const SERVICE = { role: 'service_role' };
const ANON = { role: 'anon' };
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const uuid = () => crypto.randomUUID();
let passed = 0;
const ok = (name) => { passed++; console.log('  ✓', name); };

const db = await createDb();
const q = async (s, p) => (await db.query(s, p)).rows;
console.log('migration applied');

// ---------------------------------------------------------------------------
// Sign-up helper: what /api/auth/signup does with the service key. `components` are the
// device signals the browser sent (see src/lib/server/device-signals.ts).
async function signup({ name, phone, country = 'GH', did = uuid(), fp = sha(uuid()), hw = sha(uuid()), ip = '41.66.1.10', ref = null, components = { test: true } }) {
  const comp = JSON.stringify(components);
  const [{ device_reserve_signup: r }] = await as(db, SERVICE,
    `select public.device_reserve_signup($1, $2, $3, $4, $5, $6)`,
    [[did], fp, hw, ip, 'Mozilla/5.0 test', comp]);
  if (!r.ok) return { blocked: r.reason };
  const id = uuid();
  await db.query(`insert into auth.users (id, email, phone) values ($1, $2, $3)`, [id, `${phone.slice(1)}@phone.apex.invalid`, phone]);
  const [{ complete_signup: c }] = await as(db, SERVICE,
    `select public.complete_signup($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [id, r.reservation, name, phone, country, 'Africa/Accra', ref, [did], fp, hw, ip, 'Mozilla/5.0 test', comp]);
  const session = uuid();
  const [{ device_verify_session: v }] = await as(db, SERVICE,
    `select public.device_verify_session($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, session, [did], fp, hw, ip, 'Mozilla/5.0 test', comp]);
  assert.equal(v.ok, true, 'fresh device verifies');
  return { id, session, did, fp, hw, ip, components, role: 'authenticated', code: c.referral_code };
}
const verify = async (who, { did = uuid(), fp = sha(uuid()), hw = sha(uuid()), ip, components, session = uuid() }) => {
  const [{ device_verify_session: v }] = await as(db, SERVICE,
    `select public.device_verify_session($1, $2, $3, $4, $5, $6, $7, $8)`,
    [who.id, session, [did], fp, hw, ip, 'Mozilla/5.0 test', JSON.stringify(components ?? {})]);
  return v;
};
// What an iPhone reports (as recorded from a real one): every iPhone browser is WebKit, so
// Safari and Chrome differ only in their own name, the iOS version they claim and how the
// canvas came out that time.
const iphone = (browser, { screen = [393, 852], canvas = '1fbd1c10d1394c' } = {}) => ({
  os: 'ios', osVersion: browser === 'safari' ? '18' : '26', platform: 'iPhone', model: '', screen, dpr: 3,
  colorDepth: 24, gpu: ['Apple Inc.', 'Apple GPU'], cores: 4, memory: null, touch: 5, timezone: 'Africa/Accra',
  browser, vendor: 'Apple Computer, Inc.', languages: browser === 'safari' ? ['en-US'] : ['en-US', 'en'], canvas,
  webgl: ['16384|16384|16384x16384|1x1|1x511|16|31|1024|1024|32|16384|16|16', '0d2fd209377c6b', '127,127,23|31,30,0'],
  audio: '124.04346622781304', fonts: ['Arial', 'Courier New', 'Georgia', 'Helvetica', 'Menlo'],
  math: '1.4473588658278522,709.889355822726', intl: 'en-US|gregory|latn|en-US', media: 'p3|hdr|coarse|nohover',
  pdf: true, avail: screen, webdriver: false,
});
const rpc = async (who, fn, args = {}) => {
  const keys = Object.keys(args);
  const sql = `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`;
  const [{ r }] = await as(db, who, sql, keys.map((k) => args[k]));
  return r;
};

console.log('\nAccounts and device locks');
const ama = await signup({ name: 'Ama  Owusu', phone: '+233241234567' });
assert.match(ama.code, /^XGAME-GH-[A-Z2-9]{4}$/);
ok('sign-up creates profile, wallet and referral code');

let me = await rpc(ama, 'me');
assert.equal(me.full_name, 'Ama Owusu');
assert.equal(Number(me.balance), 0);
assert.equal(me.session_verified, true);
ok('me() returns the profile, zero balance and a verified session');

// Same device id -> blocked
let r = await signup({ name: 'Kofi', phone: '+233201111111', did: ama.did, ip: '102.176.1.1' });
assert.equal(r.blocked, 'device_taken');
ok('second account on the same device id is refused');

// Same full fingerprint, new device id, other network -> blocked
r = await signup({ name: 'Kofi', phone: '+233201111111', fp: ama.fp, ip: '102.176.1.2' });
assert.equal(r.blocked, 'device_taken');
ok('second account with the same fingerprint (e.g. incognito) is refused');

// Same hardware + same IP (other browser on the same phone) -> blocked
r = await signup({ name: 'Kofi', phone: '+233201111111', hw: ama.hw, ip: ama.ip });
assert.equal(r.blocked, 'device_taken');
ok('same hardware on the same network as another account is refused');

// Same hardware, different network -> allowed (identical phone models elsewhere)
const kofi = await signup({ name: 'Kofi Mensah', phone: '+233201111111', hw: ama.hw, ip: '197.251.9.9', ref: ama.code.toLowerCase() });
assert.ok(kofi.id);
ok('same phone model on a different network is allowed (referral code is case-insensitive)');

// IP limit: 3 sign-ups per IP per day (ama + 2 more on 41.66.1.10)
const p3 = await signup({ name: 'Efua', phone: '+233501234561', ip: '41.66.1.10' });
// Yaw uses an invite shared before the rename: APEX-GH-XXXX still finds Kofi's XGAME-GH-XXXX.
const p4 = await signup({ name: 'Yaw', phone: '+233501234562', ip: '41.66.1.10', ref: `apex-${kofi.code.slice(6)}` });
assert.ok(p3.id && p4.id);
assert.equal((await q(`select referred_by from public.profiles where id = $1`, [p4.id]))[0].referred_by, kofi.id);
ok('an invite code from before the XGAME rename (APEX-…) still links the friend');
r = await signup({ name: 'Akos', phone: '+233501234563', ip: '41.66.1.10' });
assert.equal(r.blocked, 'network_limit');
ok('a 4th sign-up from one IP within 24h is refused');

// IPv6: same /64 counts as one network
const v6a = await signup({ name: 'Esi', phone: '+233501234564', ip: '2c0f:2a80:10:20::1' });
const v6b = await signup({ name: 'Kwesi', phone: '+233501234565', ip: '2c0f:2a80:10:20:aaaa::9' });
const v6c = await signup({ name: 'Adwoa', phone: '+233501234566', ip: '2c0f:2a80:10:20:ffff::2' });
r = await signup({ name: 'Abena', phone: '+233501234567', ip: '2c0f:2a80:10:20:1234::3' });
assert.ok(v6a.id && v6b.id && v6c.id);
assert.equal(r.blocked, 'network_limit');
ok('IPv6 addresses in the same /64 share the daily limit');

// Missing fingerprint -> refused
const [{ device_reserve_signup: nofp }] = await as(db, SERVICE,
  `select public.device_reserve_signup($1, $2, $3, $4, $5, $6)`, [[uuid()], null, null, '8.8.8.8', 'x', '{}']);
assert.equal(nofp.reason, 'device_unidentified');
ok('sign-up without a fingerprint is refused');

// Login of Kofi on Ama's device -> blocked
let [{ device_verify_session: lv }] = await as(db, SERVICE,
  `select public.device_verify_session($1, $2, $3, $4, $5, $6, $7, $8)`,
  [kofi.id, uuid(), [ama.did], sha('other'), sha('otherhw'), '1.2.3.4', 'x', '{}']);
assert.equal(lv.reason, 'device_taken');
ok("logging into another account on a device that already has one is refused");

// Login of Ama on a new laptop -> allowed and bound
const laptop = uuid();
[{ device_verify_session: lv }] = await as(db, SERVICE,
  `select public.device_verify_session($1, $2, $3, $4, $5, $6, $7, $8)`,
  [ama.id, uuid(), [laptop], sha('laptop'), sha('laptophw'), '154.160.0.1', 'x', '{}']);
assert.equal(lv.ok, true);
assert.equal(lv.device_id, laptop);
r = await signup({ name: 'Nana', phone: '+233271111111', did: laptop, ip: '154.160.0.2' });
assert.equal(r.blocked, 'device_taken');
ok('a new device is bound to the account that logs in on it first');

// Players cannot call server-only functions or read private tables
await expectError(as(db, ama, `select public.device_reserve_signup('{}', null, null, null, null, null)`), 'permission denied');
await expectError(as(db, ama, `select public.wallet_apply($1, 1000, 'deposit')`, [ama.id]), 'permission denied');
await expectError(as(db, ama, `select * from public.device_claims`), 'permission denied');
await expectError(as(db, ama, `update public.wallets set balance = 99999 where user_id = $1`, [ama.id]), 'permission denied');
await expectError(as(db, ANON, `select public.me()`), 'permission denied');
const settings = await rpc(ANON, 'get_public_settings');
assert.equal(settings.fx_ghs_per_usd, 14.6);
assert.equal(settings.signup_max_per_ip_per_day, undefined);
ok('server-only functions, private tables and direct writes are locked down');

// RLS: Ama sees only her own wallet
const wallets = await as(db, ama, `select user_id from public.wallets`);
assert.deepEqual(wallets.map((w) => w.user_id), [ama.id]);
ok('RLS: a player reads only their own wallet');

// Unverified session cannot move money
const unverified = { ...ama, session: uuid() };
me = await rpc(unverified, 'me');
assert.equal(me.session_verified, false);
await expectError(rpc(unverified, 'claim_check_in'), 'device_not_verified');
ok('a session that skipped the device check cannot move money');

console.log('\nFree Money');
let res = await rpc(ama, 'claim_check_in');
assert.equal(res.day, 1);
assert.equal(Number(res.reward), 1);
assert.equal(Number(res.balance), 1);
await expectError(rpc(ama, 'claim_check_in'), 'already_claimed');
ok('daily check-in pays day 1 once per day');

// Streak continues from yesterday
await db.query(`update public.check_ins set day = day - 1 where user_id = $1`, [ama.id]);
await db.query(`update public.check_ins set streak = 6 where user_id = $1`, [ama.id]);
res = await rpc(ama, 'claim_check_in');
assert.equal(res.day, 7);
assert.equal(Number(res.reward), 20);
let state = await rpc(ama, 'rewards_state');
assert.equal(state.check_in.streak, 7);
assert.equal(state.check_in.claimed_today, true);
assert.equal(Number(state.earned_today), 21); // day-1 ledger row is still dated today
ok('streak continues from yesterday (day 7 pays 20) and rewards_state reflects it');

await db.query(`insert into public.promo_codes (code, reward, max_redemptions) values ('APEX10', 10, 2)`);
res = await rpc(ama, 'redeem_promo', { p_code: ' apex10 ' });
assert.equal(Number(res.reward), 10);
await expectError(rpc(ama, 'redeem_promo', { p_code: 'APEX10' }), 'code_used');
await expectError(rpc(ama, 'redeem_promo', { p_code: 'NOPE' }), 'invalid_code');
await rpc(kofi, 'redeem_promo', { p_code: 'APEX10' });
await expectError(rpc(p3, 'redeem_promo', { p_code: 'APEX10' }), 'code_exhausted');
ok('promo codes: once per player, capped redemptions, unknown codes refused');

console.log('\nRed or Black');
let before = Number((await rpc(ama, 'me')).balance);
await expectError(rpc(ama, 'rb_play', { p_stake: 0.5, p_pick: 'red' }), 'stake_out_of_range');
await expectError(rpc(ama, 'rb_play', { p_stake: 1000, p_pick: 'red' }), 'insufficient_funds');
let wins = 0;
for (let i = 0; i < 5; i++) {
  const play = await rpc(ama, 'rb_play', { p_stake: 1, p_pick: 'red' });
  assert.equal(play.won, ['H', 'D'].includes(play.card.slice(-1)));
  assert.equal(Number(play.rate), 1.9);
  wins += play.won ? 1 : 0;
}
let after = Number((await rpc(ama, 'me')).balance);
assert.equal(after, Math.round((before - 5 + wins * 1.9) * 100) / 100);
const rb = await rpc(ama, 'rb_state');
assert.equal(Number(rb.rate), 1.9);
assert.equal(rb.recent.length, 5);
assert.equal(rb.stats.played, 5);
ok(`rounds settle on the server (${wins}/5 won), a right guess pays 1.9x (5% house edge), stats tracked`);

// No deck to count through: every card is the top card of a freshly shuffled deck.
const play = await rpc(ama, 'rb_play', { p_stake: 1, p_pick: 'black' });
assert.equal(play.deck_left, 52);
assert.equal((await q(`select count(*)::int as n from public.rb_decks`))[0].n, 0);
const [{ red }] = await q(`select avg((right((public.shuffled_deck())[1], 1) in ('H', 'D'))::int)::float as red from generate_series(1, 2000)`);
assert.ok(red > 0.45 && red < 0.55, `red ${red}`);
ok(`every card comes from a fresh shuffle, so nothing can be counted (${(red * 100).toFixed(1)}% red)`);

state = await rpc(ama, 'rewards_state');
const rbRounds = state.tasks.find((t) => t.id === 'rb-rounds');
assert.equal(rbRounds.progress, 6);
res = await rpc(ama, 'claim_task', { p_task: 'rb-rounds' });
assert.equal(Number(res.reward), 3);
await expectError(rpc(ama, 'claim_task', { p_task: 'rb-rounds' }), 'already_claimed');
await expectError(rpc(ama, 'claim_task', { p_task: 'aviator' }), 'task_incomplete');
await expectError(rpc(ama, 'claim_task', { p_task: 'verify' }), 'task_locked');
ok('daily tasks track real rounds and pay once');

console.log('\nBottle Flip (server-settled)');
// The server's replay says it landed upright (p_won); it then stays standing or tips over.
before = Number((await rpc(ama, 'me')).balance);
res = await rpc(SERVICE, 'bottle_flip_settle', { p_user: ama.id, p_session: ama.session, p_stake: 2, p_won: true, p_detail: '{}' });
assert.deepEqual([res.landed, res.tipped], [true, !res.won]);
assert.equal(Number(res.balance), before + (res.won ? 2 : -2));
res = await rpc(SERVICE, 'bottle_flip_settle', { p_user: ama.id, p_session: ama.session, p_stake: 2, p_won: false, p_detail: '{}' });
assert.deepEqual([res.won, res.landed, res.tipped], [false, false, false]);
await expectError(rpc(SERVICE, 'bottle_flip_settle', { p_user: ama.id, p_session: uuid(), p_stake: 2, p_won: true, p_detail: '{}' }), 'device_not_verified');
await expectError(rpc(ama, 'bottle_flip_settle', { p_user: ama.id, p_session: ama.session, p_stake: 2, p_won: true, p_detail: '{}' }), 'permission denied');
ok('flip outcomes are only accepted from the server, for verified sessions');

console.log('\nDeposits, admin review, withdrawals');
await expectError(rpc(ama, 'create_deposit', { p_method: 'mtn', p_amount: 100, p_payer_phone: '0241234567' }), 'method_unavailable');
await db.query(`update public.app_settings set value = '{"mtn": {"number": "0240000000", "name": "Apex Ltd"}, "telecel": {"number": "", "name": ""}, "at": {"number": "", "name": ""}}' where key = 'momo_accounts'`);
await expectError(rpc(ama, 'create_deposit', { p_method: 'mtn', p_amount: 5, p_payer_phone: '0241234567' }), 'amount_out_of_range');
let dep = await rpc(ama, 'create_deposit', { p_method: 'mtn', p_amount: 500, p_payer_phone: '0241234567' });
assert.equal(dep.status, 'awaiting_payment');
assert.equal(dep.pay_to, '0240000000');
assert.match(dep.reference, /^DEP-[A-Z2-9]{8}$/);
dep = await rpc(ama, 'submit_deposit_reference', { p_deposit: dep.id, p_tx_reference: 'MP231031.1234.A12345' });
assert.equal(dep.status, 'pending');
const dep2 = await rpc(kofi, 'create_deposit', { p_method: 'mtn', p_amount: 100, p_payer_phone: '0201111111' });
await expectError(rpc(kofi, 'submit_deposit_reference', { p_deposit: dep2.id, p_tx_reference: 'mp231031.1234.a12345' }), 'reference_used');
ok('MoMo deposit: request -> transaction id -> pending; a transaction id cannot be reused');

await expectError(rpc(ama, 'admin_queue'), 'forbidden');
const admin = await signup({ name: 'Admin User', phone: '+233209999999', ip: '10.0.0.1' });
await db.query(`update public.profiles set role = 'admin' where id = $1`, [admin.id]);
const queue = await rpc(admin, 'admin_queue');
assert.equal(queue.deposits.length, 2);
before = Number((await rpc(ama, 'me')).balance);
await rpc(admin, 'admin_review_deposit', { p_deposit: dep.id, p_approve: true });
after = Number((await rpc(ama, 'me')).balance);
assert.equal(after, before + 500);
await expectError(rpc(admin, 'admin_review_deposit', { p_deposit: dep.id, p_approve: true }), 'not_pending');
await expectError(db.query(`update public.deposits set status = 'pending' where id = $1`, [dep.id]), 'deposit_finalized');
ok('admin approval credits the wallet exactly once; finished deposits are locked');

// Crediting from the table editor works the same way
await rpc(kofi, 'submit_deposit_reference', { p_deposit: dep2.id, p_tx_reference: 'KOFI-TX-998877' });
await db.query(`update public.deposits set status = 'completed' where id = $1`, [dep2.id]);
assert.equal(Number((await rpc(kofi, 'me')).balance), 110);
ok('setting status = completed in the table editor also credits the wallet');

// Crypto deposit
await db.query(`update public.app_settings set value = '{"TRC20": "TXYZabc", "BEP20": "", "ERC20": "", "BTC": ""}' where key = 'crypto_addresses'`);
const cdep = await rpc(ama, 'create_deposit', { p_method: 'crypto', p_amount: 20, p_network: 'TRC20', p_tx_reference: '0xabc1234567890' });
assert.equal(cdep.status, 'pending');
assert.equal(Number(cdep.amount), 292);
ok('crypto deposit records the USD value and converts it to GHS');

// Withdrawals go to the saved payout account (bonus locks are checked further down)
await db.query(`update public.app_settings set value = '{"start": 0, "end": 24}' where key = 'withdraw_hours'`);
await db.query(`update public.app_settings set value = '0' where key = 'bonus_wagering'`);
await expectError(rpc(ama, 'request_withdrawal', { p_amount: 50 }), 'payout_account_missing');
await expectError(rpc(ama, 'set_payout_account', { p_method: 'mtn', p_destination: '12345', p_name: 'Ama Owusu' }), 'invalid_destination');
await expectError(rpc(ama, 'set_payout_account', { p_method: 'mtn', p_destination: '0241234567', p_name: '7' }), 'invalid_payer_name');
let ws = await rpc(ama, 'set_payout_account', { p_method: 'mtn', p_destination: '+233 24 123 4567', p_name: 'Ama  Owusu' });
assert.deepEqual([ws.account.method, ws.account.destination, ws.account.name], ['mtn', '0241234567', 'Ama Owusu']);
await rpc(p3, 'set_payout_account', { p_method: 'mtn', p_destination: '0501234561', p_name: 'Efua' });
await expectError(rpc(p3, 'request_withdrawal', { p_amount: 20 }), 'deposit_required');
await expectError(rpc(ama, 'request_withdrawal', { p_amount: 10 }), 'amount_out_of_range');
before = Number((await rpc(ama, 'me')).balance);
let wd = await rpc(ama, 'request_withdrawal', { p_amount: 100 });
assert.deepEqual([wd.method, wd.destination, wd.account_name], ['mtn', '0241234567', 'Ama Owusu']);
assert.equal(Number(wd.fee), 1);
assert.equal(Number(wd.net_amount), 99);
assert.equal(Number(wd.balance), before - 100);
await expectError(rpc(ama, 'set_payout_account', { p_method: 'mtn', p_destination: '0551234567', p_name: 'Ama Owusu' }), 'withdrawal_pending');
wd = await rpc(ama, 'cancel_withdrawal', { p_withdrawal: wd.id });
assert.equal(Number(wd.balance), before);
await rpc(ama, 'set_payout_account', { p_method: 'usdt_trc20', p_destination: 'TYD3v7Nk9vLQ9R4qWp7sVfXp6jFwR2tM1a', p_name: 'Ama Owusu' });
const wd2 = await rpc(ama, 'request_withdrawal', { p_amount: 50 });
assert.equal(wd2.method, 'usdt_trc20');
await rpc(admin, 'admin_review_withdrawal', { p_withdrawal: wd2.id, p_paid: false, p_note: 'Wrong address' });
assert.equal(Number((await rpc(ama, 'me')).balance), before);
await rpc(ama, 'set_payout_account', { p_method: 'mtn', p_destination: '0241234567', p_name: 'Ama Owusu' });
const wd3 = await rpc(ama, 'request_withdrawal', { p_amount: 30 });
await rpc(admin, 'admin_review_withdrawal', { p_withdrawal: wd3.id, p_paid: true, p_payout_reference: 'MOMO-1' });
assert.equal(Number((await rpc(ama, 'me')).balance), before - 30);
await expectError(db.query(`update public.withdrawals set status = 'rejected' where id = $1`, [wd3.id]), 'withdrawal_finalized');
ok('withdrawals go to the saved payout account; held, refunded on cancel/reject, locked once paid');

// Withdrawal hours (Africa/Accra is UTC+0)
const hourNow = new Date().getUTCHours();
const closedHours = hourNow < 23 ? { start: hourNow + 1, end: 24 } : { start: 0, end: 23 };
await db.query(`update public.app_settings set value = $1 where key = 'withdraw_hours'`, [JSON.stringify(closedHours)]);
await expectError(rpc(ama, 'request_withdrawal', { p_amount: 30 }), 'withdrawals_closed');
assert.equal((await rpc(ama, 'withdraw_state')).open_now, false);
await db.query(`update public.app_settings set value = '{"start": 0, "end": 24}' where key = 'withdraw_hours'`);
assert.equal((await rpc(ama, 'withdraw_state')).open_now, true);
ok('withdrawals can only be requested during withdrawal hours');

console.log('\nAviator');
let av = await rpc(ama, 'aviator_state');
assert.equal(av.round.phase, 'waiting');
assert.equal(av.round.crash_point, undefined);
const roundId = av.round.id;
before = Number((await rpc(ama, 'me')).balance);
let bet = await rpc(ama, 'aviator_bet', { p_slot: 0, p_amount: 10 });
assert.equal(bet.bet.status, 'placed');
assert.equal(Number(bet.balance), before - 10);
await expectError(rpc(ama, 'aviator_bet', { p_slot: 0, p_amount: 10 }), 'slot_busy');
await rpc(ama, 'aviator_bet', { p_slot: 1, p_amount: 5, p_auto_cashout: 1.5 });
const kbet = await rpc(kofi, 'aviator_bet', { p_slot: 0, p_amount: 2 });
av = await rpc(kofi, 'aviator_state');
assert.equal(av.bets.length, 3);
assert.ok(av.bets.every((b) => /^[a-z]\*\*\*\d$/.test(b.user)));
assert.equal(av.bets.filter((b) => b.mine).length, 1);
ok('bets join the round in its betting window; other players show as masked handles');

// Cancel before take-off refunds
await rpc(kofi, 'aviator_cancel', { p_bet: kbet.bet.id });
assert.equal(Number((await rpc(kofi, 'me')).balance), 110);
ok('cancelling before take-off refunds the stake');

// Force a known crash point and put the plane in the air 5 s ago (multiplier e^0.45 ≈ 1.56)
await db.query(`update public.aviator_rounds set crash_point = 50, flight_starts_at = now() - interval '5 seconds',
  betting_opens_at = now() - interval '10 seconds', crash_at = now() + interval '60 seconds', ends_at = now() + interval '63 seconds' where id = $1`, [roundId]);
av = await rpc(ama, 'aviator_state');
assert.equal(av.round.phase, 'flying');
assert.equal(av.round.crash_point, undefined, 'crash point stays hidden in flight');
const autoBet = av.mine.find((b) => b.slot === 1);
assert.equal(autoBet.status, 'cashed', 'auto cash-out at 1.5x paid once passed');
assert.equal(Number(autoBet.payout), 7.5);
const cash = await rpc(ama, 'aviator_cashout', { p_bet: bet.bet.id });
assert.equal(cash.bet.status, 'cashed');
const m = Number(cash.bet.cashout_multiplier);
assert.ok(m >= 1.56 && m < 1.6, `multiplier ${m}`);
assert.equal(Number(cash.balance), Number((before - 15 + 7.5 + 10 * m).toFixed(2)));
await expectError(rpc(ama, 'aviator_bet', { p_slot: 0, p_amount: 1 }).then(async (b) => {
  assert.equal(b.bet.status, 'queued');
  throw new Error('queued_ok');
}), 'queued_ok');
ok(`manual cash-out pays at the server multiplier (${m}x); bets in flight queue for the next round`);

// Crash the round: queued bet should join the next round
await db.query(`update public.aviator_rounds set crash_at = now() - interval '1 second', ends_at = now() - interval '0.5 seconds' where id = $1`, [roundId]);
av = await rpc(ama, 'aviator_state');
assert.notEqual(av.round.id, roundId);
assert.equal(av.previous.id, roundId);
assert.equal(Number(av.previous.crash_point), 50);
assert.equal(av.history[0], 50);
const queued = av.mine.find((b) => b.slot === 0);
assert.equal(queued.status, 'placed');
assert.equal(queued.round_id, av.round.id);
ok('after the crash the next round starts, history updates and queued bets join it');

// Too late after crash: make round crash at 1.00 instantly
await db.query(`update public.aviator_rounds set crash_point = 1.2, betting_opens_at = now() - interval '10 seconds', flight_starts_at = now() - interval '5 seconds', crash_at = now() - interval '2 seconds', ends_at = now() + interval '1 second' where id = $1`, [av.round.id]);
await expectError(rpc(ama, 'aviator_cashout', { p_bet: queued.id }), 'too_late');
av = await rpc(ama, 'aviator_state');
assert.equal(av.round.phase, 'crashed');
assert.equal(Number(av.round.crash_point), 1.2);
assert.equal(av.mine.find((b) => b.id === queued.id).status, 'lost');
ok('cashing out after the crash is refused and the bet is settled as lost');

const hist = await rpc(ama, 'aviator_history');
assert.ok(hist.length >= 3);
ok('bet history lists settled bets');

// Crash points with the 3% house edge: P(crash >= x) = 0.97 / x.
const [{ instant, median, back }] = await q(`
  with s as (select public.aviator_crash_point() as c from generate_series(1, 20000))
  select avg((c = 1)::int)::float as instant, percentile_cont(0.5) within group (order by c) as median,
         2 * avg((c >= 2)::int)::float as back from s`);
// Rounding down to cents: P(1.00x) = 1 - 0.97 / 1.01 ≈ 3.96%.
assert.ok(instant > 0.032 && instant < 0.047, `instant ${instant}`);
assert.ok(median > 1.8 && median < 2.08, `median ${median}`);
assert.ok(back > 0.935 && back < 1.005, `cashing out at 2x pays back ${back}`);
ok(`crash points: ${(instant * 100).toFixed(2)}% instant, median ${Number(median).toFixed(2)}x, cashing out at 2x pays back ${(back * 100).toFixed(1)}%`);

console.log('\nInvest');
await db.query(`select public.wallet_apply($1, 2000, 'adjustment', 'test top-up')`, [ama.id]);
await expectError(rpc(ama, 'invest_stake', { p_pool: 'starter', p_amount: 100 }), 'below_min_stake');
before = Number((await rpc(ama, 'me')).balance);
res = await rpc(ama, 'invest_stake', { p_pool: 'starter', p_amount: 150 });
assert.equal(Number(res.balance), before - 150);
let inv = await rpc(ama, 'invest_state');
assert.equal(inv.active.length, 1);
assert.equal(Number(inv.totals.invested), 150);
assert.equal(Number(inv.pools.find((p) => p.id === 'starter').filled), 150);
ok('staking takes the stake from the wallet and fills the pool');

// One day later: 150 * 1.2% = 1.80 GHS
await db.query(`update public.investments set started_at = started_at - interval '1 day', last_harvest_at = last_harvest_at - interval '1 day' where user_id = $1`, [ama.id]);
inv = await rpc(ama, 'invest_state');
assert.ok(Math.abs(Number(inv.totals.unclaimed) - 1.8) < 0.01, `unclaimed ${inv.totals.unclaimed}`);
res = await rpc(ama, 'invest_harvest');
assert.ok(Math.abs(Number(res.yield) - 1.8) < 0.01);
await expectError(rpc(ama, 'invest_harvest'), 'nothing_to_harvest');
ok('simple pool accrues 1.2%/day and harvests once');

// Compounding pool: 750 at 1.8% for 2 days = 750 * (1.018^2 - 1) = 27.243
await rpc(ama, 'invest_stake', { p_pool: 'gaming-vault', p_amount: 750 });
await db.query(`update public.investments set last_harvest_at = now() - interval '2 days' where pool_id = 'gaming-vault' and user_id = $1`, [ama.id]);
inv = await rpc(ama, 'invest_state');
const vault = inv.active.find((i) => i.pool_id === 'gaming-vault');
assert.ok(Math.abs(Number(vault.unclaimed) - 27.243) < 0.01, `vault ${vault.unclaimed}`);
ok('compounding pool accrues (1 + rate)^days');

// Maturity: stake + remaining yield come back
before = Number((await rpc(ama, 'me')).balance);
await db.query(`update public.investments set matures_at = now() - interval '1 minute' where pool_id = 'starter' and user_id = $1`, [ama.id]);
const settled = await rpc(SERVICE, 'invest_settle_matured');
assert.equal(settled, 1);
after = Number((await rpc(ama, 'me')).balance);
assert.ok(after >= before + 150, 'principal returned');
inv = await rpc(ama, 'invest_state');
assert.equal(inv.history.length, 1);
ok('matured stakes return the principal automatically');

console.log('\nMy Team');
let team = await rpc(ama, 'team_state');
assert.equal(team.invited, 1);
assert.equal(team.members[0].name, 'Kofi M.');
assert.equal(team.members[0].deposited, true);
assert.equal(team.members[0].qualified, false, 'Kofi has not played yet');
await rpc(kofi, 'rb_play', { p_stake: 1, p_pick: 'red' });
team = await rpc(ama, 'team_state');
assert.equal(team.qualified, 1);
assert.equal(team.progress, 1);
await expectError(rpc(ama, 'claim_referral_bonus'), 'not_eligible');
await db.query(`insert into public.app_settings (key, value) values ('referral_target', '1') on conflict (key) do update set value = '1'`);
res = await rpc(ama, 'claim_referral_bonus');
assert.equal(Number(res.amount), 75);
await expectError(rpc(ama, 'claim_referral_bonus'), 'not_eligible');
await db.query(`update public.app_settings set value = '10' where key = 'referral_target'`);
ok('a referral qualifies after a deposit and a round; the bonus pays once per milestone');

console.log('\nLobby');
const feed = await rpc(ama, 'activity_feed', { p_limit: 5 });
assert.ok(feed.length > 0 && feed.every((f) => /^[A-Z][a-z]+( [A-Z]\.)?$/.test(f.name)));
const overview = await rpc(ama, 'games_overview');
assert.ok(overview.top_win_today && Number(overview.top_win_today.amount) > 0);
ok('activity feed and games overview come from real rounds with shortened names');

const catalog = await rpc(ama, 'games_catalog');
assert.deepEqual(catalog.map((g) => g.slug), ['aviator', 'red-or-black', 'bottle-flip']);
assert.ok(catalog.every((g) => g.studio.startsWith('XGAME Originals')));
assert.ok(catalog.find((g) => g.slug === 'red-or-black').plays_24h >= 7, 'red or black rounds counted');
assert.ok(catalog.find((g) => g.slug === 'aviator').plays_24h >= 3, 'aviator bets counted');
await expectError(as(db, ANON, `select public.games_catalog()`), 'permission denied');
await expectError(as(db, ama, `select * from public.games`), 'permission denied');
ok('the game list holds only the playable games, with real play counts from the last 24h');

// Favourites through RLS
await as(db, ama, `insert into public.favorite_games (user_id, game) values ($1, 'aviator')`, [ama.id]);
await expectError(as(db, ama, `insert into public.favorite_games (user_id, game) values ($1, 'aviator')`, [kofi.id]), 'row-level security');
let favs = await as(db, kofi, `select * from public.favorite_games`);
assert.equal(favs.length, 0);
await as(db, ama, `delete from public.favorite_games where game = 'aviator'`);
favs = await as(db, ama, `select * from public.favorite_games`);
assert.equal(favs.length, 0);
ok('favourites: players add and remove only their own');

// Ledger is consistent with balances
const [{ bad }] = await q(`
  select count(*)::int as bad from public.wallets w
   where w.balance <> coalesce((select sum(amount) from public.wallet_transactions t where t.user_id = w.user_id), 0)`);
assert.equal(bad, 0);
ok('every wallet balance equals the sum of its ledger');

// Suspended accounts are shut out
await db.query(`update public.profiles set status = 'suspended' where id = $1`, [kofi.id]);
await expectError(rpc(kofi, 'rb_play', { p_stake: 1, p_pick: 'red' }), 'account_suspended');
[{ device_verify_session: lv }] = await as(db, SERVICE,
  `select public.device_verify_session($1, $2, $3, $4, $5, $6, $7, $8)`,
  [kofi.id, uuid(), [kofi.did], kofi.fp, kofi.hw, kofi.ip, 'x', '{}']);
assert.equal(lv.reason, 'account_suspended');
ok('suspended accounts can neither play nor log in');

// ---------------------------------------------------------------------------
console.log('\nMoMo deposits confirmed from the receiving phone\'s SMS');
const ingest = (args) => rpc(SERVICE, 'momo_sms_ingest', { p_sender: 'MobileMoney', p_network: 'mtn', ...args });
const mtnSms = (amount, txid, name, ref = '1') =>
  `Payment received for GHS ${amount.toFixed(2)} from ${name} Current Balance: GHS 900.00 . Available Balance: GHS 900.00. Reference: ${ref}. Transaction ID: ${txid}. TRANSACTION FEE: 0.00`;
const kwame = await signup({ name: 'Kwame Mensah', phone: '+233244440000', ip: '102.176.60.1' });
let md = await rpc(kwame, 'create_deposit', { p_method: 'mtn', p_amount: 50, p_payer_phone: '0244440000' });
assert.match(md.pay_code, /^[A-HJ-NP-Z]{2}[1-9][0-9]{2}$/);
await expectError(rpc(kwame, 'momo_sms_ingest', { p_sender: 'MobileMoney', p_body: 'x' }), 'permission denied');
const codeSms = mtnSms(50, '41234567890', 'KWAME MENSAH', md.pay_code.toLowerCase());
let ing = await ingest({ p_body: codeSms, p_amount: 50, p_transaction_id: '41234567890', p_sender_name: 'KWAME MENSAH' });
assert.deepEqual([ing.status, ing.deposit_id], ['matched', md.id]);
let drow = (await q(`select status, confirmed_via, match_rule from public.deposits where id = $1`, [md.id]))[0];
assert.deepEqual(drow, { status: 'completed', confirmed_via: 'sms', match_rule: 'code' });
assert.equal(Number((await rpc(kwame, 'me')).balance), 50);
ing = await ingest({ p_body: codeSms, p_amount: 50 });
assert.equal(ing.duplicate, true);
assert.equal(Number((await rpc(kwame, 'me')).balance), 50);
ok('an SMS with the pay code and the amount confirms the deposit at once; a re-sent SMS counts once');

md = await rpc(kwame, 'create_deposit', { p_method: 'mtn', p_amount: 75, p_payer_phone: '0244440000' });
md = await rpc(kwame, 'submit_deposit_reference', { p_deposit: md.id, p_tx_reference: '41234567891', p_payer_name: 'Kwame Mensah' });
assert.equal(md.status, 'pending');
ing = await ingest({ p_body: mtnSms(75, '41234567891', 'KWAME MENSAH'), p_amount: 75, p_transaction_id: '41234567891', p_sender_name: 'KWAME MENSAH' });
assert.equal(ing.deposit_id, md.id);
assert.equal((await q(`select match_rule from public.deposits where id = $1`, [md.id]))[0].match_rule, 'transaction_id');
ing = await ingest({ p_body: mtnSms(20, '41234567892', 'KWAME MENSAH'), p_amount: 20, p_transaction_id: '41234567892', p_sender_name: 'KWAME MENSAH' });
assert.equal(ing.status, 'unmatched');
md = await rpc(kwame, 'create_deposit', { p_method: 'mtn', p_amount: 20, p_payer_phone: '0244440000' });
md = await rpc(kwame, 'submit_deposit_reference', { p_deposit: md.id, p_tx_reference: '4123 4567 892', p_payer_name: 'Kwame Mensah' });
assert.deepEqual([md.status, md.match_rule, md.confirmed_via], ['completed', 'transaction_id', 'sms']);
assert.equal(Number((await rpc(kwame, 'me')).balance), 145);
ok('a transaction id confirms the deposit whether the SMS comes after or before the player submits it');

md = await rpc(kwame, 'create_deposit', { p_method: 'mtn', p_amount: 30, p_payer_phone: '0244440000' });
md = await rpc(kwame, 'submit_deposit_reference', { p_deposit: md.id, p_tx_reference: '41234567893', p_payer_name: 'Kwame Mensah' });
ing = await ingest({ p_body: mtnSms(3, '41234567893', 'KWAME MENSAH'), p_amount: 3, p_transaction_id: '41234567893', p_sender_name: 'KWAME MENSAH' });
assert.equal(ing.status, 'unmatched');
ing = await ingest({ p_body: mtnSms(30, '41234567893', 'ABENA BOATENG'), p_amount: 30, p_transaction_id: '41234567893', p_sender_name: 'ABENA BOATENG' });
assert.equal(ing.status, 'unmatched');
assert.equal((await q(`select status from public.deposits where id = $1`, [md.id]))[0].status, 'pending');
ok('a different amount, or the transaction id with someone else\'s name, is left for an admin');

// Money the merchant phone sent out (p_ignore) is logged but never confirms a deposit, even
// with an open deposit's pay code and amount in it.
let od = await rpc(kwame, 'create_deposit', { p_method: 'mtn', p_amount: 60, p_payer_phone: '0244440000' });
ing = await ingest({ p_body: `Payment made for GHS 60.00 to KWAME MENSAH. Reference: ${od.pay_code}. Transaction ID: 41234567999.`,
  p_amount: 60, p_transaction_id: '41234567999', p_reference: od.pay_code, p_ignore: true });
assert.deepEqual([ing.status, ing.deposit_id], ['ignored', null]);
assert.equal((await q(`select status from public.deposits where id = $1`, [od.id]))[0].status, 'awaiting_payment');
od = await rpc(kwame, 'cancel_deposit', { p_deposit: od.id });
assert.equal(od.status, 'cancelled');
ok('an SMS about money the phone sent is kept for the admin but never credits anyone');

await db.query(`update public.app_settings set value = '{"mtn": {"number": "0240000000", "name": "XGAME"}, "telecel": {"number": "0200000000", "name": "XGAME"}, "at": {"number": "", "name": ""}}' where key = 'momo_accounts'`);
const crossSms = (amount, name, phone) =>
  `0000011980473267 Confirmed. You have received GHS${amount.toFixed(2)} from MTN MOBILE MONEY with transaction reference: Transfer From: ${phone}-${name} on 2026-02-05 at 21:28:33. Your Telecel Cash balance is GHS1,007.89. Ref: 1`;
const kwaku = await signup({ name: 'Kwaku Mensah Boakye', phone: '+233531112244', ip: '102.176.70.1' });
let xd = await rpc(kwaku, 'create_deposit', { p_method: 'telecel', p_amount: 40, p_payer_phone: '0531112244' });
xd = await rpc(kwaku, 'submit_deposit_reference', { p_deposit: xd.id, p_tx_reference: 'MTN-77812', p_payer_name: 'Kwaku Mensah Boakye' });
ing = await ingest({ p_sender: 'T-CASH', p_network: 'telecel', p_body: crossSms(40, 'KWAKU MENSAH BOAKYE', '233531112244'),
  p_amount: 40, p_transaction_id: '0000011980473267', p_sender_name: 'KWAKU MENSAH BOAKYE', p_cross_network: true });
assert.equal(ing.deposit_id, xd.id);
assert.equal((await q(`select match_rule from public.deposits where id = $1`, [xd.id]))[0].match_rule, 'name');
const twinA = await signup({ name: 'Yaw Asante', phone: '+233531112245', ip: '102.176.70.2' });
const twinB = await signup({ name: 'Yaw Asante', phone: '+233531112246', ip: '102.176.70.3' });
for (const who of [twinA, twinB]) {
  const d = await rpc(who, 'create_deposit', { p_method: 'telecel', p_amount: 25, p_payer_phone: '0531112245' });
  await rpc(who, 'submit_deposit_reference', { p_deposit: d.id, p_tx_reference: `X-${who.id.slice(0, 6)}`, p_payer_name: 'Yaw Asante' });
}
ing = await ingest({ p_sender: 'T-CASH', p_network: 'telecel', p_body: crossSms(25, 'YAW ASANTE', '233531112245'),
  p_amount: 25, p_sender_name: 'YAW ASANTE', p_cross_network: true });
assert.equal(ing.status, 'unmatched');
ok('cross-network transfers match by full name and amount, but never when two deposits fit');

const loose = (await q(`select id from public.momo_sms where amount = 3`))[0];
md = await rpc(admin, 'admin_match_sms', { p_sms: loose.id, p_deposit: md.id });
assert.deepEqual([md.status, Number(md.amount), md.confirmed_via], ['completed', 3, 'admin']);
await expectError(rpc(admin, 'admin_match_sms', { p_sms: loose.id, p_deposit: md.id }), 'sms_not_open');
const stray = (await q(`select id from public.momo_sms where sender_name = 'ABENA BOATENG'`))[0];
const ignored = await rpc(admin, 'admin_set_sms_status', { p_sms: stray.id, p_status: 'ignored', p_note: 'not ours' });
assert.equal(ignored.status, 'ignored');
await expectError(rpc(kwame, 'admin_match_sms', { p_sms: stray.id, p_deposit: md.id }), 'forbidden');
ok('admins can confirm a deposit with an SMS by hand (crediting the SMS amount) or set an SMS aside');

// ---------------------------------------------------------------------------
console.log('\nBonus money is played before it can be withdrawn');
await db.query(`update public.app_settings set value = '1' where key = 'bonus_wagering'`);
const bo = await signup({ name: 'Bonus Player', phone: '+233551110000', ip: '102.176.80.1' });
const bdep = await rpc(bo, 'create_deposit', { p_method: 'mtn', p_amount: 100, p_payer_phone: '0551110000' });
await rpc(admin, 'admin_review_deposit', { p_deposit: bdep.id, p_approve: true });
await db.query(`insert into public.promo_codes (code, reward) values ('WELCOME50', 50)`);
await rpc(bo, 'redeem_promo', { p_code: 'WELCOME50' });
await rpc(bo, 'set_payout_account', { p_method: 'mtn', p_destination: '0551110000', p_name: 'Bonus Player' });
let bst = await rpc(bo, 'withdraw_state');
assert.deepEqual([Number(bst.balance), Number(bst.bonus_locked), Number(bst.withdrawable)], [150, 50, 100]);
await expectError(rpc(bo, 'request_withdrawal', { p_amount: 120 }), 'bonus_locked');
await expectError(rpc(bo, 'request_withdrawal', { p_amount: 500 }), 'insufficient_funds');
await rpc(bo, 'rb_play', { p_stake: 30, p_pick: 'red' });
bst = await rpc(bo, 'withdraw_state');
assert.equal(Number(bst.bonus_locked), 20);
assert.equal(Number(bst.withdrawable), Number(bst.balance) - 20);
await db.query(`update public.app_settings set value = '0' where key = 'bonus_wagering'`);
assert.equal(Number((await rpc(bo, 'withdraw_state')).bonus_locked), 0);
ok('bonuses must be bet once before they can be withdrawn (0 turns the lock off)');

// ---------------------------------------------------------------------------
console.log('\nOne account per device, across browsers');
const safari = await signup({ name: 'Iris Safari', phone: '+233245550001', ip: '154.163.1.1', components: iphone('safari') });
r = await signup({ name: 'Iris Chrome', phone: '+233245550002', ip: '102.176.9.1', components: iphone('chrome', { canvas: '052458fc16e3b1' }) });
assert.equal(r.blocked, 'device_taken');
ok('strict: another browser on the same iPhone is refused, even on another network (the case reported)');

await db.query(`update public.app_settings set value = '"balanced"' where key = 'device_lock_mode'`);
const twin = await signup({ name: 'Iris Twin', phone: '+233245550003', ip: '102.176.9.2', components: iphone('chrome') });
assert.ok(twin.id);
r = await signup({ name: 'Iris Again', phone: '+233245550004', ip: '154.163.1.1', components: iphone('chrome') });
assert.equal(r.blocked, 'device_taken');
ok('balanced: an identical phone elsewhere is allowed; the same device on a shared network is not');

await db.query(`update public.app_settings set value = '"strict"' where key = 'device_lock_mode'`);
// The server adds where each attempt connected from; it must not change how devices are matched.
let lv2 = await verify(twin, { ip: '102.176.9.2', components: { ...iphone('chrome'), ipCountry: 'US', ipCountrySource: 'ip' } });
assert.equal(lv2.reason, 'device_taken');
lv2 = await verify(safari, { ip: '102.176.9.7', components: { ...iphone('chrome'), ipCountry: 'GH', ipCountrySource: 'header' } });
assert.equal(lv2.ok, true);
ok("strict: logging in to another account on that device is refused; the owner's own other browser is fine");

const blocks = await rpc(admin, 'admin_device_blocks', { p_limit: 10 });
const refused = blocks.find((b) => b.event === 'login_blocked' && b.user?.name === 'Iris Twin');
assert.equal(refused.holder.name, 'Iris Safari');
assert.equal(refused.country, 'US');
const safariSeen = (await rpc(admin, 'admin_user', { p_user: safari.id })).devices[0];
assert.deepEqual([safariSeen.event, safariSeen.country, safariSeen.timezone], ['login', 'GH', 'Africa/Accra']);
const allowedKeys = await rpc(admin, 'admin_allow_device', { p_event: refused.id, p_note: 'identical phones' });
assert.ok(allowedKeys.allowed >= 2);
lv2 = await verify(twin, { ip: '102.176.9.2', components: iphone('chrome') });
assert.equal(lv2.ok, true);
ok('an admin can allow a refused device (e.g. two identical phones)');

// ---------------------------------------------------------------------------
console.log('\nPhone number from the country they connect from');
// What /api/auth/signup adds to the device details: where the visitor connects from (the
// server's lookup of the address) and the phone number's country.
const onVpn = { ipCountry: 'GB', ipCountrySource: 'ip', phoneCountry: 'GH' };
assert.equal((await rpc(admin, 'admin_settings')).find((s) => s.key === 'signup_country_match').value, false);
const vpnOff = await signup({ name: 'Kojo Mensah', phone: '+233245560001', ip: '81.2.69.1', components: onVpn });
assert.ok(vpnOff.id);
await expectError(rpc(admin, 'admin_update_setting', { p_key: 'signup_country_match', p_value: '"on"' }), 'invalid_setting_value');
await rpc(admin, 'admin_update_setting', { p_key: 'signup_country_match', p_value: 'true' });
r = await signup({ name: 'Kojo Boateng', phone: '+233245560002', ip: '81.2.69.2', components: onVpn });
assert.equal(r.blocked, 'country_mismatch');
const atHome = await signup({ name: 'Kojo Asare', phone: '+233245560003', ip: '154.163.2.1', components: { ...onVpn, ipCountry: 'GH', ipCountrySource: 'header' } });
const unplaced = await signup({ name: 'Kojo Owusu', phone: '+233245560004', ip: '154.163.2.2', components: { ...onVpn, ipCountry: null, ipCountrySource: null } });
assert.ok(atHome.id && unplaced.id);
const countryBlock = (await rpc(admin, 'admin_device_blocks', { p_limit: 10 })).find((b) => b.reason === 'country_mismatch');
assert.deepEqual([countryBlock.event, countryBlock.country, countryBlock.phone_country, countryBlock.holder], ['signup_blocked', 'GB', 'GH', null]);
await rpc(admin, 'admin_update_setting', { p_key: 'signup_country_match', p_value: 'false' });
ok('phone country check (off by default): a number from another country than the connection is refused, one that can’t be located passes');

// ---------------------------------------------------------------------------
console.log('\nAdmin dashboard');
await expectError(rpc(kwame, 'admin_overview'), 'forbidden');
const ov = await rpc(admin, 'admin_overview');
assert.ok(Number(ov.users) >= 12 && Number(ov.deposited) > 0 && Number(ov.withdrawn) > 0, JSON.stringify(ov));
assert.ok(Number(ov.auto_confirmed_today) >= 4 && Number(ov.pending_deposits) >= 2);
const adeps = await rpc(admin, 'admin_deposits', { p_status: 'completed', p_search: 'kwame' });
assert.ok(adeps.length >= 4 && adeps.every((d) => d.status === 'completed' && d.player === 'Kwame Mensah'));
assert.ok(adeps.some((d) => d.confirmed_via === 'sms' && d.sms?.body));
const open = await rpc(admin, 'admin_deposits', { p_status: 'open' });
assert.ok(open.length >= 2 && open.every((d) => ['awaiting_payment', 'pending'].includes(d.status)));
const asms = await rpc(admin, 'admin_sms', { p_status: 'all' });
assert.ok(asms.counts.matched >= 4 && asms.counts.ignored === 2 && asms.rows.length >= 7);
const found = await rpc(admin, 'admin_users', { p_search: '024 444 0000' });
assert.deepEqual(found.users.map((u) => u.name), ['Kwame Mensah']);
const twinDetail = await rpc(admin, 'admin_user', { p_user: twin.id });
assert.ok(twinDetail.linked.some((l) => l.name === 'Iris Safari' && l.reasons.includes('device')));
const balanceBefore = Number((await rpc(kwame, 'me')).balance);
const adj = await rpc(admin, 'admin_adjust_wallet', { p_user: kwame.id, p_amount: 5, p_note: 'Goodwill credit' });
assert.equal(Number(adj.balance), balanceBefore + 5);
await expectError(rpc(admin, 'admin_adjust_wallet', { p_user: kwame.id, p_amount: -100000, p_note: 'Too much' }), 'insufficient_funds');
await expectError(rpc(admin, 'admin_adjust_wallet', { p_user: kwame.id, p_amount: 5, p_note: '' }), 'note_required');
ok('overview, deposit / SMS / user lists, linked accounts and wallet adjustments');

await expectError(rpc(admin, 'admin_update_setting', { p_key: 'withdraw_hours', p_value: '{"start": 18, "end": 9}' }), 'invalid_setting_value');
await expectError(rpc(admin, 'admin_update_setting', { p_key: 'referral_target', p_value: '2.5' }), 'invalid_setting_value');
await expectError(rpc(admin, 'admin_update_setting', { p_key: 'momo_accounts', p_value: '{"mtn": {"number": "12"}}' }), 'invalid_setting_value');
await expectError(rpc(admin, 'admin_update_setting', { p_key: 'no_such_setting', p_value: '1' }), 'invalid_setting');
const upd = await rpc(admin, 'admin_update_setting', { p_key: 'withdraw_limits', p_value: '{"min": 50, "max": 5000, "fee_rate": 0.025}' });
assert.equal(upd.value.fee_rate, 0.025);
assert.ok((await rpc(admin, 'admin_settings')).some((s) => s.key === 'device_lock_mode' && s.value === 'strict'));
await rpc(admin, 'admin_save_promo', { p_code: 'launch25', p_reward: 25, p_max_redemptions: 100 });
assert.ok((await rpc(admin, 'admin_promos')).some((p) => p.code === 'LAUNCH25' && Number(p.reward) === 25));
const pools = await rpc(admin, 'admin_pools');
const pool = await rpc(admin, 'admin_update_pool', { p_id: pools[0].id, p_daily_rate: 0.011, p_term_days: 7, p_min_stake: 100, p_max_stake: null, p_capacity: 100000, p_active: true });
assert.equal(Number(pool.daily_rate), 0.011);
ok('settings are checked before they change; promo codes and pools can be edited');

await rpc(admin, 'admin_update_user', { p_user: kwame.id, p_status: 'suspended' });
await expectError(rpc(kwame, 'claim_check_in'), 'account_suspended');
await expectError(rpc(admin, 'admin_update_user', { p_user: admin.id, p_role: 'player' }), 'cannot_change_self');
await rpc(admin, 'admin_update_user', { p_user: kwame.id, p_status: 'active' });
await expectError(rpc(kwame, 'claim_check_in'), 'device_not_verified');
ok('suspending a player ends their sessions; admins cannot demote themselves');

// ---------------------------------------------------------------------------
console.log('\nHouse edge');
const gameLimits = (await rpc(admin, 'admin_settings')).find((s) => s.key === 'game_limits').value;
assert.deepEqual([gameLimits.aviator.edge, gameLimits.red_or_black.edge, gameLimits.bottle_flip.edge], [0.03, 0.05, 0.05]);
const rbEdge = (edge) => JSON.stringify({ ...gameLimits, red_or_black: { ...gameLimits.red_or_black, edge } });
for (const bad of [0.3, -0.01, '5%']) {
  await expectError(rpc(admin, 'admin_update_setting', { p_key: 'game_limits', p_value: rbEdge(bad) }), 'invalid_setting_value');
}
await rpc(admin, 'admin_update_setting', { p_key: 'game_limits', p_value: rbEdge(0.03) });
assert.equal(Number((await rpc(ama, 'rb_state')).rate), 1.94);
await rpc(admin, 'admin_update_setting', { p_key: 'game_limits', p_value: JSON.stringify(gameLimits) });
assert.equal(Number((await rpc(ama, 'rb_state')).rate), 1.9);
assert.equal((await rpc(ama, 'games_catalog')).find((g) => g.slug === 'red-or-black').tag, '50/50 Pick');
ok('every game has an edge (Aviator 3%, Red or Black and Bottle Flip 5%) that the admin sets from 0 to 25%');

// Bottle Flip: even a flick that always lands upright gets back at most 1 - edge of its stakes.
const flipper = await signup({ name: 'Flip Tester', phone: '+233245570001', ip: '41.75.0.1' });
await db.query(`select public.wallet_apply($1, 5000, 'adjustment', 'test top-up')`, [flipper.id]);
assert.equal(Number((await rpc(flipper, 'bottle_flip_state')).stay_chance), 0.475);
const FLIPS = 600;
let stayed = 0;
for (let i = 0; i < FLIPS; i++) {
  const f = await rpc(SERVICE, 'bottle_flip_settle', { p_user: flipper.id, p_session: flipper.session, p_stake: 1, p_won: true, p_detail: '{}' });
  stayed += f.won ? 1 : 0;
}
// 47.5% expected; these bounds are four standard deviations wide.
assert.ok(stayed / FLIPS > 0.395 && stayed / FLIPS < 0.555, `stayed ${stayed}/${FLIPS}`);
const [{ paid }] = await q(`select sum(payout)::float / sum(stake)::float as paid from public.game_rounds where user_id = $1`, [flipper.id]);
ok(`Bottle Flip: ${stayed}/${FLIPS} perfect landings stayed standing, paying back ${(paid * 100).toFixed(1)}% of the stakes (95% expected)`);

// ---------------------------------------------------------------------------
console.log('\nRunning the payments migration again');
// Two accounts made on one phone (two browsers) before device signatures existed.
const oldA = await signup({ name: 'Old Safari', phone: '+233245559001', ip: '41.70.0.1' });
const oldB = await signup({ name: 'Old Chrome', phone: '+233245559002', ip: '41.70.0.2' });
const oldPhone = { screen: [390, 844] };
await q(`update public.device_events set components = $2, sig = null, hw_sig = null where user_id = $1`, [oldA.id, JSON.stringify(iphone('safari', oldPhone))]);
await q(`update public.device_events set components = $2, sig = null, hw_sig = null, created_at = now() + interval '1 minute' where user_id = $1`, [oldB.id, JSON.stringify(iphone('chrome', oldPhone))]);
const { readFileSync } = await import('node:fs');
await db.exec(readFileSync(new URL('../migrations/20261103180000_payments_admin.sql', import.meta.url), 'utf8'));
assert.equal((await rpc(oldA, 'me')).session_verified, true);
assert.equal((await rpc(oldB, 'me')).session_verified, false);
lv2 = await verify(oldB, { did: oldB.did, fp: oldB.fp, hw: oldB.hw, ip: '41.70.0.2', components: iphone('chrome', oldPhone), session: oldB.session });
assert.equal(lv2.reason, 'device_taken');
ok('it runs twice safely, and links devices used by two older accounts to the first one');

// Ledger still matches every balance
const [{ bad: bad2 }] = await q(`
  select count(*)::int as bad from public.wallets w
   where w.balance <> coalesce((select sum(amount) from public.wallet_transactions t where t.user_id = w.user_id), 0)`);
assert.equal(bad2, 0);
ok('every wallet balance still equals the sum of its ledger');

console.log(`\nAll ${passed} checks passed.`);
