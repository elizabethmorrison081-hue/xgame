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
// Balances are cents: compare sums rounded to cents, not with float noise (0.1 + 0.2).
const cents = (x) => Math.round(x * 100) / 100;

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
assert.equal(Number(res.balance), cents(before + (res.won ? 2 : -2)));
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
assert.equal(after, cents(before + 500));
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
assert.equal(Number(wd.balance), cents(before - 100));
await expectError(rpc(ama, 'set_payout_account', { p_method: 'mtn', p_destination: '0551234567', p_name: 'Ama Owusu' }), 'withdrawal_pending');
wd = await rpc(ama, 'cancel_withdrawal', { p_withdrawal: wd.id });
assert.equal(Number(wd.balance), before);
await rpc(ama, 'set_payout_account', { p_method: 'usdt_trc20', p_destination: 'TQwcH969ZGzrDcZCPrFsGqLrwqoQM8caKY', p_name: 'Ama Owusu' });
const wd2 = await rpc(ama, 'request_withdrawal', { p_amount: 50 });
assert.equal(wd2.method, 'usdt_trc20');
await rpc(admin, 'admin_review_withdrawal', { p_withdrawal: wd2.id, p_paid: false, p_note: 'Wrong address' });
assert.equal(Number((await rpc(ama, 'me')).balance), before);
await rpc(ama, 'set_payout_account', { p_method: 'mtn', p_destination: '0241234567', p_name: 'Ama Owusu' });
const wd3 = await rpc(ama, 'request_withdrawal', { p_amount: 30 });
await rpc(admin, 'admin_review_withdrawal', { p_withdrawal: wd3.id, p_paid: true, p_payout_reference: 'MOMO-1' });
assert.equal(Number((await rpc(ama, 'me')).balance), cents(before - 30));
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
assert.equal(Number(bet.balance), cents(before - 10));
await expectError(rpc(ama, 'aviator_bet', { p_slot: 0, p_amount: 10 }), 'slot_busy');
await rpc(ama, 'aviator_bet', { p_slot: 1, p_amount: 5, p_auto_cashout: 1.5 });
const kbet = await rpc(kofi, 'aviator_bet', { p_slot: 0, p_amount: 2 });
av = await rpc(kofi, 'aviator_state');
// Players also see simulated bettors (ids from 10^12, see "Simulated crowds" below).
assert.equal(av.bets.filter((b) => b.id < 1e12).length, 3);
assert.ok(av.bets.every((b) => /^[a-z]\*\*\*\d$/.test(b.user)));
assert.equal(av.bets.filter((b) => b.mine).length, 1);
assert.ok(av.bets[0].mine, 'the player’s own bet comes first');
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

console.log('\nInvest (old staking pools)');
// The plans migration closed the pools to new stakes; open them again to test stakes made before it.
await db.query(`update public.investment_pools set active = true`);
await db.query(`select public.wallet_apply($1, 2000, 'adjustment', 'test top-up')`, [ama.id]);
await expectError(rpc(ama, 'invest_stake', { p_pool: 'starter', p_amount: 100 }), 'below_min_stake');
before = Number((await rpc(ama, 'me')).balance);
res = await rpc(ama, 'invest_stake', { p_pool: 'starter', p_amount: 150 });
assert.equal(Number(res.balance), cents(before - 150));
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
console.log('\nGame odds');
// The old house edges (3% Aviator, 5% the others) became win chances and payouts.
const gameLimits = (await rpc(admin, 'admin_settings')).find((s) => s.key === 'game_limits').value;
assert.deepEqual(gameLimits, {
  aviator: { min: 1, max: 1000, win_chance: 0.485 },
  red_or_black: { min: 1, max: 5000, win_chance: 0.5, payout: 1.9 },
  bottle_flip: { min: 1, max: 2000, win_chance: 0.475, payout: 2, difficulty: 'normal' },
});
const ag = await rpc(admin, 'admin_games');
assert.deepEqual([ag.edge.aviator, ag.edge.red_or_black, ag.edge.bottle_flip].map(Number), [0.03, 0.05, 0.05]);
assert.equal((await rpc(ama, 'games_catalog')).find((g) => g.slug === 'red-or-black').tag, '50/50 Pick');
ok('the house edges became win chances: Aviator 48.5% past 2x, Red or Black 50% paying 1.9x, Bottle Flip 47.5% paying 2x');

const withOdds = (patch) =>
  JSON.stringify(Object.fromEntries(Object.entries(gameLimits).map(([k, v]) => [k, { ...v, ...(patch[k] ?? {}) }])));
for (const bad of [
  { red_or_black: { win_chance: 1.2 } }, { red_or_black: { win_chance: '50%' } }, { red_or_black: { payout: 1 } },
  { bottle_flip: { difficulty: 'insane' } }, { aviator: { edge: 0.4 } }, { aviator: { min: 0 } },
]) {
  await expectError(rpc(admin, 'admin_update_setting', { p_key: 'game_limits', p_value: withOdds(bad) }), 'invalid_setting_value');
}
await expectError(db.query(`update public.app_settings set value = jsonb_set(value, '{aviator,win_chance}', '2') where key = 'game_limits'`), 'invalid_setting_value');
ok('win chances (1% to 99%), payouts (more than 1x) and difficulties are checked, from the Admin screen or the table editor');

const odds = await signup({ name: 'Odds Tester', phone: '+233245570001', ip: '41.75.0.1' });
await db.query(`select public.wallet_apply($1, 20000, 'adjustment', 'test top-up')`, [odds.id]);
await rpc(admin, 'admin_update_setting', { p_key: 'game_limits', p_value: withOdds({ red_or_black: { win_chance: 0.3, payout: 1.8 } }) });
let rbs = await rpc(odds, 'rb_state');
assert.deepEqual([Number(rbs.win_chance), Number(rbs.rate)], [0.3, 1.8]);
const ROUNDS = 400;
let rbWins = 0;
for (let i = 0; i < ROUNDS; i++) {
  const pick = i % 2 ? 'red' : 'black';
  const p = await rpc(odds, 'rb_play', { p_stake: 1, p_pick: pick });
  assert.equal(p.color, ['H', 'D'].includes(p.card.slice(-1)) ? 'red' : 'black');
  assert.equal(p.won, p.color === pick);
  assert.equal(Number(p.payout), p.won ? 1.8 : 0);
  rbWins += p.won ? 1 : 0;
}
// 30% expected; the bounds are four standard deviations either side.
assert.ok(rbWins / ROUNDS > 0.208 && rbWins / ROUNDS < 0.392, `won ${rbWins}/${ROUNDS}`);
ok(`Red or Black at a 30% win chance: ${rbWins}/${ROUNDS} rounds won, each paying 1.8x, the card always of the colour that came up`);

await rpc(admin, 'admin_update_setting', { p_key: 'game_limits', p_value: withOdds({ aviator: { win_chance: 0.4 } }) });
const [{ past2 }] = await q(`select avg((public.aviator_crash_point() >= 2)::int)::float as past2 from generate_series(1, 20000)`);
assert.ok(past2 > 0.386 && past2 < 0.414, `past 2x ${past2}`);
ok(`Aviator at a 40% win chance: ${(past2 * 100).toFixed(1)}% of rounds flew past 2x`);

await rpc(admin, 'admin_update_setting', { p_key: 'game_limits', p_value: withOdds({ bottle_flip: { win_chance: 0.6, payout: 1.5, difficulty: 'hard' } }) });
const bfs = await rpc(odds, 'bottle_flip_state');
assert.deepEqual([Number(bfs.stay_chance), Number(bfs.rate), bfs.difficulty], [0.6, 1.5, 'hard']);
const FLIPS = 400;
let stayed = 0;
for (let i = 0; i < FLIPS; i++) {
  const f = await rpc(SERVICE, 'bottle_flip_settle', { p_user: odds.id, p_session: odds.session, p_stake: 1, p_won: true, p_detail: '{}' });
  assert.equal(Number(f.payout), f.won ? 1.5 : 0);
  stayed += f.won ? 1 : 0;
}
assert.ok(stayed / FLIPS > 0.502 && stayed / FLIPS < 0.698, `stayed ${stayed}/${FLIPS}`);
ok(`Bottle Flip at a 60% win chance and 1.5x: ${stayed}/${FLIPS} upright landings stayed standing; the difficulty reaches the game`);

const results = (await rpc(admin, 'admin_games')).results;
assert.ok(results.red_or_black.today.rounds >= ROUNDS && results.red_or_black.today.wins >= rbWins);
assert.ok(results.bottle_flip.week.rounds >= FLIPS && Number(results.bottle_flip.week.paid) >= stayed * 1.5);
await rpc(admin, 'admin_update_setting', { p_key: 'game_limits', p_value: JSON.stringify(gameLimits) });
rbs = await rpc(odds, 'rb_state');
assert.deepEqual([Number(rbs.win_chance), Number(rbs.rate)], [0.5, 1.9]);
ok('Admin > Games shows each game’s real results today and over 7 days');

// ---------------------------------------------------------------------------
console.log('\nSimulated crowds');
const slugs = ['aviator', 'red-or-black', 'bottle-flip'];
let crowd = await rpc(odds, 'players_now', { p_game: 'aviator' });
assert.ok(slugs.every((s) => crowd.games[s] >= 120 && crowd.games[s] <= 851), JSON.stringify(crowd));
assert.ok(crowd.total >= slugs.reduce((n, s) => n + crowd.games[s], 0));
assert.equal(crowd.real, undefined);
ok(`players see hundreds on every game (${slugs.map((s) => crowd.games[s]).join(', ')}) and ${crowd.total} online`);

const adminCrowd = await rpc(admin, 'players_now', { p_game: 'red-or-black' });
assert.equal(adminCrowd.real, true);
assert.equal(adminCrowd.total, 2);
assert.deepEqual(adminCrowd.games, { aviator: 1, 'red-or-black': 1 });
assert.ok(adminCrowd.shown.games.aviator >= 121);
assert.equal((await rpc(admin, 'admin_overview')).online, 2);
ok('admins see the real players online (2, and on which game) and what players are shown');

const [{ same }] = await q(`select public.players_sim('aviator', '2026-11-07 21:00+00') = public.players_sim('aviator', '2026-11-07 21:00+00') as same`);
assert.equal(same, true);
const [{ night, evening }] = await q(`
  select avg(public.players_sim('aviator', d + interval '4 hours 30 minutes'))::float as night,
         avg(public.players_sim('aviator', d + interval '21 hours'))::float as evening
    from generate_series('2026-11-01 00:00+00'::timestamptz, '2026-11-30 00:00+00', interval '1 day') as d`);
assert.ok(night >= 120 && evening > night * 2 && evening <= 850, `${night} at night, ${evening} in the evening`);
const [{ busiest }] = await q(`
  select bool_and(public.players_sim('aviator', t) > public.players_sim('red-or-black', t)
                  and public.players_sim('red-or-black', t) >= public.players_sim('bottle-flip', t)) as busiest
    from generate_series('2026-11-01 12:00+00'::timestamptz, '2026-11-30 12:00+00', interval '7 hours') as t`);
assert.equal(busiest, true, 'Aviator always draws the biggest crowd');
ok(`the crowd follows the day, the same for everyone (Aviator averages ${Math.round(night)} at 04:30 and ${Math.round(evening)} at 21:00, Accra time)`);

const realRb = (await q(`select count(*)::int as n from public.game_rounds where game = 'red_or_black' and created_at > now() - interval '24 hours'`))[0].n;
assert.equal(Number((await rpc(admin, 'games_catalog')).find((g) => g.slug === 'red-or-black').plays_24h), realRb);
assert.ok(Number((await rpc(odds, 'games_catalog')).find((g) => g.slug === 'red-or-black').plays_24h) > realRb + 1000);
ok('rounds played today: admins see the real count, players the crowd’s rounds as well');

// A round in the air (10 s: e^0.9 = 2.45x): players see simulated bettors, the same for all of them, cashing out
// as the plane passes their multiplier; admins see only real bets.
const live = (await rpc(odds, 'aviator_state')).round.id;
await db.query(`update public.aviator_rounds set crash_point = 20, betting_opens_at = now() - interval '15 seconds',
  flight_starts_at = now() - interval '10 seconds', crash_at = now() + interval '60 seconds', ends_at = now() + interval '63 seconds' where id = $1`, [live]);
const seenA = await rpc(odds, 'aviator_state');
const seenB = await rpc(ama, 'aviator_state');
const adminSees = await rpc(admin, 'aviator_state');
const simOf = (s) => s.bets.filter((b) => b.id >= 1e12);
assert.equal(seenA.round.id, live);
assert.ok(simOf(seenA).length >= 20 && seenA.bets_total >= 60, `${simOf(seenA).length} rows, ${seenA.bets_total} bets`);
assert.ok(simOf(seenA).every((b) => /^[a-z]\*\*\*\d$/.test(b.user) && !b.mine && Number(b.amount) >= 1));
assert.ok(simOf(seenA).every((b) => b.status === 'placed' || (b.status === 'cashed' && Number(b.cashout_multiplier) <= 2.6)));
assert.ok(simOf(seenA).some((b) => b.status === 'cashed') && seenA.bets_cashed > 0 && Number(seenA.bets_win) > 0);
assert.deepEqual(simOf(seenB).map((b) => [b.id, b.user, b.amount]), simOf(seenA).map((b) => [b.id, b.user, b.amount]));
assert.equal(simOf(adminSees).length, 0);
assert.equal(adminSees.bets_total, adminSees.bets.length);
await db.query(`update public.aviator_rounds set crash_at = now() - interval '1 second', ends_at = now() + interval '2 seconds' where id = $1`, [live]);
const crashedView = await rpc(odds, 'aviator_state');
assert.equal(crashedView.round.phase, 'crashed');
assert.ok(simOf(crashedView).every((b) => (b.status === 'cashed' && Number(b.cashout_multiplier) < 20) || (b.status === 'lost' && b.cashout_multiplier === null)));
ok(`Aviator: players see ${seenA.bets_total} bets (${simOf(seenA).length} listed), the same for everyone; admins only real ones`);

await rpc(admin, 'admin_update_setting', { p_key: 'simulated_players', p_value: '{"enabled": false, "min": 120, "max": 850}' });
crowd = await rpc(odds, 'players_now', { p_game: 'aviator' });
assert.deepEqual([crowd.total, crowd.games], [2, { aviator: 1, 'red-or-black': 1 }]);
assert.equal(simOf(await rpc(odds, 'aviator_state')).length, 0);
await expectError(rpc(admin, 'admin_update_setting', { p_key: 'simulated_players', p_value: '{"enabled": true, "min": 500, "max": 100}' }), 'invalid_setting_value');
await rpc(admin, 'admin_update_setting', { p_key: 'simulated_players', p_value: '{"enabled": true, "min": 120, "max": 850}' });
assert.equal((await rpc(ANON, 'get_public_settings')).simulated_players, undefined);
ok('with the simulation off players see the real numbers; its range is checked and never sent to the app');

// ---------------------------------------------------------------------------
console.log('\nInvestment plans');
const planArgs = (o) => ({
  p_id: null, p_name: 'Gold Plan', p_tier: 'intermediate', p_icon: 'diamond', p_price: 500, p_daily_income: 25,
  p_days: 30, p_badge: 'Popular', p_max_per_user: 2, p_status: 'open', p_sort: 1, ...o,
});
await expectError(rpc(odds, 'admin_save_plan', planArgs({})), 'forbidden');
const gold = await rpc(admin, 'admin_save_plan', planArgs({}));
const vip = await rpc(admin, 'admin_save_plan', planArgs({ p_name: 'VIP Plan', p_tier: 'advanced', p_price: 5000, p_daily_income: 300, p_max_per_user: null, p_status: 'soon', p_sort: 2 }));
const draft = await rpc(admin, 'admin_save_plan', planArgs({ p_name: 'Draft', p_tier: 'primary', p_price: 50, p_daily_income: 3, p_status: 'hidden' }));
await expectError(rpc(admin, 'admin_save_plan', planArgs({ p_price: 0 })), 'amount_out_of_range');
await expectError(rpc(admin, 'admin_save_plan', planArgs({ p_name: 'X' })), 'invalid_plan_name');
await expectError(rpc(admin, 'admin_save_plan', planArgs({ p_tier: 'vip' })), 'invalid_setting_value');
await expectError(rpc(admin, 'admin_save_plan', planArgs({ p_status: 'live' })), 'invalid_status');
let plans = await rpc(odds, 'plans_state');
assert.deepEqual(plans.plans.map((p) => [p.name, p.status]), [['Gold Plan', 'open'], ['VIP Plan', 'soon']]);
assert.equal(Number(plans.plans[0].total_return), 750);
ok('admins create plans (total return = daily income x days); hidden plans are not shown');

await expectError(rpc(odds, 'plan_buy', { p_plan: vip.id }), 'plan_closed');
await expectError(rpc(odds, 'plan_buy', { p_plan: draft.id }), 'plan_not_found');
const broke = await signup({ name: 'Broke Tester', phone: '+233245570002', ip: '41.75.0.2' });
await expectError(rpc(broke, 'plan_buy', { p_plan: gold.id }), 'insufficient_funds');
await expectError(rpc({ ...odds, session: uuid() }, 'plan_buy', { p_plan: gold.id }), 'device_not_verified');
before = Number((await rpc(odds, 'me')).balance);
const order = await rpc(odds, 'plan_buy', { p_plan: gold.id });
assert.equal(Number(order.balance), cents(before - 500));
await rpc(odds, 'plan_buy', { p_plan: gold.id });
await expectError(rpc(odds, 'plan_buy', { p_plan: gold.id }), 'plan_limit_reached');
plans = await rpc(odds, 'plans_state');
assert.equal(plans.active.length, 2);
assert.equal(plans.plans[0].owned, 2);
assert.deepEqual([plans.totals.invested, plans.totals.daily_income, plans.totals.to_come].map(Number), [1000, 50, 1500]);
assert.ok(plans.totals.next_income_at - plans.server_time > 86_000_000);
ok('buying takes the price from the wallet; closed, hidden and sold-out plans, an empty wallet and an unchecked device are refused');

// A day later: the first daily income.
await db.query(`update public.plan_orders set started_at = started_at - interval '1 day 1 minute',
  next_income_at = next_income_at - interval '1 day 1 minute' where id = $1`, [order.order_id]);
before = Number((await rpc(odds, 'me')).balance);
plans = await rpc(odds, 'plans_state');
assert.equal(Number(plans.balance), cents(before + 25));
const firstDay = plans.active.find((o) => o.id === order.order_id);
assert.deepEqual([firstDay.days_paid, Number(firstDay.earned)], [1, 25]);
// Four days nobody opened the app: the scheduled job pays them at once.
await db.query(`update public.plan_orders set started_at = started_at - interval '4 days',
  next_income_at = next_income_at - interval '4 days' where id = $1`, [order.order_id]);
assert.equal(await rpc(SERVICE, 'plan_settle_due'), 1);
assert.equal(await rpc(SERVICE, 'plan_settle_due'), 0);
let [row] = await q(`select days_paid, earned::float as earned from public.plan_orders where id = $1`, [order.order_id]);
assert.deepEqual([row.days_paid, row.earned], [5, 125]);
// Long after the last day: 30 days paid, 750 GHS in all, and nothing more.
await db.query(`update public.plan_orders set started_at = now() - interval '45 days', next_income_at = now() - interval '1 minute' where id = $1`, [order.order_id]);
plans = await rpc(odds, 'plans_state');
const finished = plans.completed.find((o) => o.id === order.order_id);
assert.deepEqual([finished.status, finished.days_paid, Number(finished.earned), finished.next_income_at], ['completed', 30, 750, null]);
assert.equal(await rpc(SERVICE, 'plan_settle_due'), 0);
const [{ income }] = await q(`select sum(amount)::float as income from public.wallet_transactions
  where user_id = $1 and kind = 'yield' and reference = $2`, [odds.id, `plan:${order.order_id.slice(0, 8)}`]);
assert.equal(income, 750);
ok('income is paid every 24 hours, catching up on missed days; after 30 days the plan has paid 750 GHS and stops');

const goldStats = (await rpc(admin, 'admin_plans')).find((p) => p.id === gold.id);
assert.deepEqual([goldStats.sold, goldStats.active, goldStats.buyers].map(Number), [2, 1, 1]);
assert.deepEqual([goldStats.revenue, goldStats.paid_out, goldStats.owed].map(Number), [1000, 750, 750]);
const ovPlans = await rpc(admin, 'admin_overview');
assert.deepEqual([ovPlans.plans_sold_today, ovPlans.plans_sold_today_total, ovPlans.plan_income_today, ovPlans.plans_active, ovPlans.plans_owed].map(Number), [1, 500, 750, 1, 750]);
assert.ok((await rpc(odds, 'activity_feed', { p_limit: 30 })).some((f) => f.kind === 'stake' && f.pool === 'Gold Plan'));
ok('admins see each plan’s sales, income paid and income still owed');

await rpc(admin, 'admin_save_plan', planArgs({ p_id: gold.id, p_price: 600, p_daily_income: 20, p_days: 40, p_badge: '', p_max_per_user: null }));
plans = await rpc(odds, 'plans_state');
assert.equal(Number(plans.active[0].daily_income), 25, 'a plan already bought keeps its terms');
assert.equal(Number(plans.plans.find((p) => p.id === gold.id).total_return), 800);
await expectError(rpc(admin, 'admin_delete_plan', { p_id: gold.id }), 'plan_in_use');
await rpc(admin, 'admin_delete_plan', { p_id: draft.id });
await expectError(rpc(admin, 'admin_delete_plan', { p_id: draft.id }), 'plan_not_found');
ok('editing a plan changes it for new buyers only; a plan that was bought can be hidden but not deleted');

await expectError(as(db, odds, `select public.plan_settle_due()`), 'permission denied');
await expectError(as(db, odds, `select public.players_sim('aviator')`), 'permission denied');
await expectError(as(db, odds, `select * from public.plan_orders`), 'permission denied');
await expectError(as(db, odds, `select * from public.online_pings`), 'permission denied');
await expectError(rpc(odds, 'admin_plans'), 'forbidden');
await expectError(rpc(odds, 'admin_games'), 'forbidden');
ok('plan payouts, the crowd simulation and their tables are server-only; the admin screens are for admins');

// ---------------------------------------------------------------------------
console.log('\nAutomatic USDT');
assert.deepEqual((await q(`select value -> 'networks' as n from public.app_settings where key = 'crypto_auto'`))[0].n, { TRC20: false, BEP20: false }, 'off until the admin turns it on');
await db.query(`update public.app_settings set value = jsonb_set(value, '{networks}', '{"TRC20": true, "BEP20": true}') where key = 'crypto_auto'`);
const { TronWeb } = await import('tronweb');
const { Wallet } = await import('ethers');
const randomTron = () => TronWeb.address.fromHex(`41${Wallet.createRandom().address.slice(2)}`);
const randomBsc = () => Wallet.createRandom().address;
const tronOk = async (a) => (await q(`select public.tron_address_ok($1) as ok`, [a]))[0].ok;
const valid = Array.from({ length: 12 }, randomTron);
assert.equal(await tronOk('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'), true);
for (const a of valid) assert.equal(await tronOk(a), true, a);
for (const a of valid.slice(0, 6)) {
  // One character changed: the checksum no longer matches.
  const i = 5 + (a.charCodeAt(9) % 25);
  const swapped = a.slice(0, i) + (a[i] === 'a' ? 'b' : 'a') + a.slice(i + 1);
  assert.equal(await tronOk(swapped), false, swapped);
}
assert.equal(await tronOk('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u'), false);
assert.equal(await tronOk('AR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'), false);
ok('TRON addresses are checked down to their checksum, so a mistyped one is refused');

const usdtPlayer = await signup({ name: 'Crypto Payee', phone: '+233245580001', ip: '41.76.0.1' });
const payee = randomBsc();
await expectError(rpc(usdtPlayer, 'set_payout_account', { p_method: 'usdt_trc20', p_destination: `${valid[0].slice(0, 30)}aaaa`, p_name: 'Crypto Payee' }), 'invalid_destination');
await expectError(rpc(usdtPlayer, 'set_payout_account', { p_method: 'usdt_trc20', p_destination: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', p_name: 'Crypto Payee' }), 'invalid_destination');
await expectError(rpc(usdtPlayer, 'set_payout_account', { p_method: 'usdt_bep20', p_destination: '0x55d398326f99059fF775485246999027B3197955', p_name: 'Crypto Payee' }), 'invalid_destination');
await expectError(rpc(usdtPlayer, 'set_payout_account', { p_method: 'usdt_bep20', p_destination: '0x123', p_name: 'Crypto Payee' }), 'invalid_destination');
const wstate = await rpc(usdtPlayer, 'set_payout_account', { p_method: 'usdt_bep20', p_destination: payee, p_name: 'Crypto Payee' });
assert.equal(wstate.account.method, 'usdt_bep20');
assert.deepEqual([wstate.crypto.payout_hour, wstate.crypto.network_fee.BEP20, wstate.crypto.networks.TRC20], [16, 0.1, true]);
ok('players can save a USDT BEP-20 payout address; the USDT contracts and bad addresses are refused');

// Deposit addresses: one number per player in the deposit seed, two addresses each.
await expectError(rpc(usdtPlayer, 'crypto_hd_index', { p_user: usdtPlayer.id }), 'permission denied');
const idxA = await rpc(SERVICE, 'crypto_hd_index', { p_user: usdtPlayer.id });
assert.equal(await rpc(SERVICE, 'crypto_hd_index', { p_user: usdtPlayer.id }), idxA);
const depositor = await signup({ name: 'Crypto Depositor', phone: '+233245580002', ip: '41.76.0.2' });
const idxB = await rpc(SERVICE, 'crypto_hd_index', { p_user: depositor.id });
assert.equal(idxB, idxA + 1);
const depTron = randomTron();
const depBsc = randomBsc();
await rpc(SERVICE, 'crypto_register_addresses', { p_user: depositor.id, p_index: idxB, p_tron: depTron, p_bsc: depBsc, p_bsc_block: 1000 });
await rpc(SERVICE, 'crypto_register_addresses', { p_user: depositor.id, p_index: idxB, p_tron: depTron, p_bsc: depBsc, p_bsc_block: 5000 });
await expectError(rpc(SERVICE, 'crypto_register_addresses', { p_user: depositor.id, p_index: idxB, p_tron: randomTron(), p_bsc: depBsc }), 'address_mismatch');
await expectError(rpc(SERVICE, 'crypto_register_addresses', { p_user: depositor.id, p_index: idxB + 5, p_tron: depTron, p_bsc: depBsc }), 'address_mismatch');
const [bscRow] = await q(`select scan_cursor::int as cursor from public.deposit_addresses where address = $1`, [depBsc]);
assert.equal(bscRow.cursor, 800, 'BNB Smart Chain reading starts 200 blocks before the address was first shown');
await expectError(rpc(depositor, 'set_payout_account', { p_method: 'usdt_trc20', p_destination: depTron, p_name: 'Crypto Depositor' }), 'invalid_destination');
const targets = await rpc(SERVICE, 'crypto_scan_targets', { p_network: 'TRC20', p_limit: 50 });
assert.ok(targets.some((t) => t.address === depTron));
assert.equal((await rpc(SERVICE, 'crypto_scan_targets', { p_network: 'TRC20', p_limit: 50 })).some((t) => t.address === depTron), false, 'claimed targets wait their turn');
ok('each player gets one number in the deposit seed and keeps their addresses; a different address (a changed seed) is refused');

// Transfers: credited once they reach the minimum and the address holds them.
const tx = (n) => n.toString(16).padStart(64, '0');
const record = (txid, amount, idx = 0) => rpc(SERVICE, 'crypto_record_transfer', { p_network: 'TRC20', p_txid: txid, p_idx: idx, p_address: depTron, p_from: randomTron(), p_amount: amount });
const settle = (balance) => rpc(SERVICE, 'crypto_settle_address', { p_network: 'TRC20', p_address: depTron, p_balance: balance });
assert.equal(await record(tx(1), 5), true);
assert.equal(await record(tx(1), 5), false, 'the same transfer is stored once');
assert.equal(await record(tx(2), 0.001), false, 'dust is ignored');
assert.equal(await rpc(SERVICE, 'crypto_record_transfer', { p_network: 'TRC20', p_txid: tx(3), p_idx: 0, p_address: randomTron(), p_from: null, p_amount: 50 }), false);
let st = await settle(5);
assert.deepEqual([Number(st.credited), st.reason], [0, 'below_min']);
await record(tx(4), 7);
st = await settle(11);
assert.deepEqual([Number(st.credited), st.reason], [0, 'balance_check']);
const beforeDep = Number((await rpc(depositor, 'me')).balance);
st = await settle(12);
assert.equal(Number(st.credited), 12);
assert.equal(Number((await rpc(depositor, 'me')).balance), cents(beforeDep + 12 * 14.6));
const [dep12] = await q(`select status, confirmed_via, network, usd_amount::float as usd, amount::float as ghs from public.deposits where id = $1`, [st.deposit_id]);
assert.deepEqual(dep12, { status: 'completed', confirmed_via: 'chain', network: 'TRC20', usd: 12, ghs: 175.2 });
assert.equal(Number((await settle(12)).credited), 0, 'nothing is credited twice');
const [addrRow] = await q(`select credited_unswept::float as unswept, received_total::float as received from public.deposit_addresses where address = $1`, [depTron]);
assert.deepEqual(addrRow, { unswept: 12, received: 12 });
const mine = await rpc(SERVICE, 'crypto_user_transfers', { p_user: depositor.id });
assert.deepEqual(mine.map((t) => [t.status, Number(t.amount)]), [['credited', 7], ['credited', 5]]);
ok('a deposit is credited in GHS once it adds up to the minimum (10 USDT) and the address holds it, once');

// Sweeps.
let cands = await rpc(SERVICE, 'crypto_sweep_candidates', { p_network: 'TRC20', p_min: 10, p_limit: 5 });
assert.ok(cands.some((c) => c.address === depTron && Number(c.credited_unswept) === 12));
assert.equal((await rpc(SERVICE, 'crypto_sweep_candidates', { p_network: 'TRC20', p_min: 50, p_limit: 5 })).length, 0);
await expectError(rpc(SERVICE, 'crypto_sweep_start', { p_network: 'TRC20', p_address: depTron, p_amount: 13, p_destination: valid[1], p_kind: 'cold', p_state: 'funding', p_gas_txid: tx(10) }), 'invalid_sweep');
const sweepId = await rpc(SERVICE, 'crypto_sweep_start', { p_network: 'TRC20', p_address: depTron, p_amount: 12, p_destination: valid[1], p_kind: 'cold', p_state: 'funding', p_gas_txid: tx(10), p_gas_amount: 13000000 });
await expectError(rpc(SERVICE, 'crypto_sweep_start', { p_network: 'TRC20', p_address: depTron, p_amount: 12, p_destination: valid[1], p_kind: 'cold', p_state: 'funding' }), 'sweep_active');
assert.equal((await rpc(SERVICE, 'crypto_sweep_candidates', { p_network: 'TRC20', p_min: 10 })).length, 0);
assert.equal((await rpc(SERVICE, 'crypto_sweeps_active', { p_network: 'TRC20' }))[0].hd_index, idxB);
assert.equal(await rpc(SERVICE, 'crypto_sweep_update', { p_id: sweepId, p_state: 'done' }), false, 'a sweep still funding can only go on to sending');
assert.equal(await rpc(SERVICE, 'crypto_sweep_update', { p_id: sweepId, p_state: 'sending', p_txid: tx(11), p_raw: '{}', p_amount: 12 }), true);
assert.equal(await rpc(SERVICE, 'crypto_sweep_update', { p_id: sweepId, p_state: 'done' }), true);
assert.equal(await rpc(SERVICE, 'crypto_sweep_update', { p_id: sweepId, p_state: 'failed' }), false, 'a finished sweep stays finished');
const [swept] = await q(`select credited_unswept::float as unswept, swept_total::float as swept from public.deposit_addresses where address = $1`, [depTron]);
assert.deepEqual(swept, { unswept: 0, swept: 12 });
ok('a sweep goes funding -> sending -> done once, and takes the amount off what the address holds for players');

// Payouts.
await db.query(`update public.app_settings set value = jsonb_set(value, '{payout_hour}', '0') where key = 'crypto_auto'`);
const beforeW = Number((await rpc(usdtPlayer, 'me')).balance);
await db.query(`select public.wallet_apply($1, 5000, 'adjustment', 'test top-up')`, [usdtPlayer.id]);
await db.query(`insert into public.deposits (reference, user_id, method, amount, status) values ('DEP-TESTUSDT', $1, 'mtn', 10, 'completed')`, [usdtPlayer.id]);
// The amount less the withdrawal fee, in USD at 14.6 GHS, less the 0.1 USDT network fee, rounded down to cents.
const feeRate = (await rpc(admin, 'admin_settings')).find((s) => s.key === 'withdraw_limits').value.fee_rate;
const usdtFor = (ghs) => Math.floor(((ghs - Math.round(ghs * feeRate * 100) / 100) / 14.6 - 0.1) * 100) / 100;
await db.query(`update public.app_settings set value = jsonb_set(value, '{network_fee,BEP20}', '5') where key = 'crypto_auto'`);
await expectError(rpc(usdtPlayer, 'request_withdrawal', { p_amount: 60 }), 'crypto_amount_too_small');
await db.query(`update public.app_settings set value = jsonb_set(value, '{network_fee,BEP20}', '0.1') where key = 'crypto_auto'`);
const usdtW = await rpc(usdtPlayer, 'request_withdrawal', { p_amount: 100 });
const usdt100 = usdtFor(100);
assert.deepEqual([usdtW.network, Number(usdtW.crypto_amount), Number(usdtW.crypto_fee), usdtW.crypto_state, usdtW.crypto_raw], ['BEP20', usdt100, 0.1, 'review', undefined]);
let due = await rpc(SERVICE, 'crypto_payout_due', { p_network: 'BEP20' });
assert.deepEqual([due.due, due.items.length], [false, 0], 'nothing is paid before an admin approves it');
await db.query(`update public.withdrawals set created_at = now() - interval '1 day' where id = $1`, [usdtW.id]);
assert.equal((await rpc(SERVICE, 'crypto_payout_due', { p_network: 'BEP20' })).items.length, 0, 'not even once its payout time has passed');
let listed = (await rpc(admin, 'admin_withdrawals', { p_status: 'review' })).find((w) => w.id === usdtW.id);
assert.deepEqual([listed.crypto_state, listed.due_now, listed.country, listed.flags], ['review', true, 'GH', ['address_changed']]);
assert.deepEqual([Number(listed.deposited), Number(listed.deposits), Number(listed.withdrawn)], [10, 1, 0]);
await expectError(rpc(usdtPlayer, 'admin_approve_withdrawals', { p_ids: [usdtW.id] }), 'forbidden');
await expectError(rpc(admin, 'admin_approve_withdrawals', { p_ids: [] }), 'invalid_request');
assert.deepEqual(await rpc(admin, 'admin_approve_withdrawals', { p_ids: [usdtW.id] }), { approved: 1, skipped: 0 });
let [wrow] = await q(`select crypto_state, crypto_approved_by, crypto_approved_at is not null as at from public.withdrawals where id = $1`, [usdtW.id]);
assert.deepEqual(wrow, { crypto_state: 'queued', crypto_approved_by: admin.id, at: true });
due = await rpc(SERVICE, 'crypto_payout_due', { p_network: 'BEP20' });
assert.deepEqual(due.items.map((i) => [i.id, Number(i.amount), i.destination]), [[usdtW.id, usdt100, payee]]);
ok('USDT withdrawals are worked out in USDT, wait for an admin, and are paid once approved; the admin sees the player and what to check');

assert.equal(await rpc(SERVICE, 'crypto_payout_claim', { p_withdrawal: usdtW.id, p_txid: `0x${tx(20)}`, p_raw: '0xsigned', p_from: randomBsc() }), true);
assert.equal(await rpc(SERVICE, 'crypto_payout_claim', { p_withdrawal: usdtW.id, p_txid: `0x${tx(21)}`, p_raw: '0xother', p_from: randomBsc() }), false, 'never claimed twice');
await expectError(rpc(usdtPlayer, 'cancel_withdrawal', { p_withdrawal: usdtW.id }), 'withdrawal_sending');
await expectError(rpc(admin, 'admin_review_withdrawal', { p_withdrawal: usdtW.id, p_paid: false, p_note: 'no' }), 'withdrawal_sending');
assert.deepEqual(await rpc(admin, 'admin_decline_withdrawals', { p_ids: [usdtW.id], p_note: 'no' }), { declined: 0, skipped: 1 }, 'not declined on its way');
assert.equal((await rpc(SERVICE, 'crypto_payouts_sending', { p_network: 'BEP20' }))[0].raw, '0xsigned');
assert.equal(Number((await rpc(SERVICE, 'crypto_payout_due', { p_network: 'BEP20' })).sent_24h), usdt100);
assert.equal(await rpc(SERVICE, 'crypto_payout_result', { p_withdrawal: usdtW.id, p_result: 'paid' }), true);
[wrow] = await q(`select status, payout_reference, crypto_state, processed_at is not null as processed from public.withdrawals where id = $1`, [usdtW.id]);
assert.deepEqual(wrow, { status: 'paid', payout_reference: `0x${tx(20)}`, crypto_state: null, processed: true });
const [run] = await q(`select paid_count, paid_usdt::float as usdt from public.crypto_payout_runs where network = 'BEP20'`);
assert.deepEqual(run, { paid_count: 1, usdt: usdt100 });
assert.equal(Number((await rpc(usdtPlayer, 'me')).balance), cents(beforeW + 5000 + 10 - 100));
ok('a payout is recorded before it is sent, can\'t be claimed twice, cancelled or declined on the way, and is paid once confirmed');

const ownRows = await as(db, usdtPlayer, `select id, status, crypto_state, crypto_amount, crypto_txid, crypto_approved_at, payout_reference from public.withdrawals`);
assert.ok(ownRows.some((w) => w.id === usdtW.id && w.payout_reference === `0x${tx(20)}`));
for (const column of ['crypto_raw', 'crypto_hold', 'crypto_error', 'crypto_approved_by', 'reviewed_by']) {
  await expectError(as(db, usdtPlayer, `select ${column} from public.withdrawals`), 'permission denied');
}
ok('players read their own withdrawals, but not the signed transaction, hold reasons or who reviewed them');

// The payout time: approved, a request made before it is paid at once; one made after it waits
// for the next day's.
await db.query(`update public.profiles set payout_updated_at = now() - interval '3 days' where id = $1`, [usdtPlayer.id]);
const late = await rpc(usdtPlayer, 'request_withdrawal', { p_amount: 60 });
let stats = await rpc(admin, 'admin_withdrawal_stats');
assert.deepEqual([stats.payout_hour, stats.review.count, stats.review.now, stats.review.next], [0, 1, 0, 1], 'made after the payout time: the next payout');
assert.equal(Number(stats.review.next_usdt), usdtFor(60));
assert.ok(stats.next_cutoff - stats.last_cutoff === 24 * 3600 * 1000 && stats.last_cutoff <= Date.now());
listed = (await rpc(admin, 'admin_withdrawals', { p_status: 'review' })).find((w) => w.id === late.id);
assert.deepEqual([listed.due_now, listed.flags], [false, []]);
await rpc(admin, 'admin_approve_withdrawals', { p_ids: [late.id] });
assert.equal((await rpc(SERVICE, 'crypto_payout_due', { p_network: 'BEP20' })).items.length, 0, 'approved after the payout time: waits for the next day');
await db.query(`update public.withdrawals set created_at = now() - interval '1 day' where id = $1`, [late.id]);
assert.deepEqual((await rpc(SERVICE, 'crypto_payout_due', { p_network: 'BEP20' })).items.map((i) => i.id), [late.id], 'a day later it is paid');
const wstateNow = await rpc(usdtPlayer, 'withdraw_state');
assert.equal(wstateNow.crypto.next_payout_at - wstateNow.crypto.last_payout_at, 24 * 3600 * 1000);
await rpc(usdtPlayer, 'cancel_withdrawal', { p_withdrawal: late.id });
ok('approved, a request made before the payout time is paid that day (at once if later), one made after it the next day');

// A failed payout stays with the admin; one that provably never went out goes back in the queue.
const usdtW2 = await rpc(usdtPlayer, 'request_withdrawal', { p_amount: 200 });
await db.query(`update public.withdrawals set created_at = now() - interval '1 day' where id = $1`, [usdtW2.id]);
await rpc(admin, 'admin_crypto_withdrawal', { p_withdrawal: usdtW2.id, p_action: 'approve' });
due = await rpc(SERVICE, 'crypto_payout_due', { p_network: 'BEP20' });
assert.deepEqual(due.items.map((i) => i.id), [usdtW2.id], 'approved one by one too');
await rpc(SERVICE, 'crypto_payout_claim', { p_withdrawal: usdtW2.id, p_txid: `0x${tx(30)}`, p_raw: '0x1', p_from: randomBsc() });
await rpc(SERVICE, 'crypto_payout_result', { p_withdrawal: usdtW2.id, p_result: 'requeue', p_note: 'expired unseen' });
[wrow] = await q(`select crypto_state, crypto_txid from public.withdrawals where id = $1`, [usdtW2.id]);
assert.deepEqual(wrow, { crypto_state: 'queued', crypto_txid: null });
await rpc(SERVICE, 'crypto_payout_claim', { p_withdrawal: usdtW2.id, p_txid: `0x${tx(31)}`, p_raw: '0x2', p_from: randomBsc() });
await rpc(SERVICE, 'crypto_payout_result', { p_withdrawal: usdtW2.id, p_result: 'failed', p_note: 'reverted' });
assert.equal((await rpc(SERVICE, 'crypto_payout_due', { p_network: 'BEP20' })).items.length, 0, 'a failed payout is not retried by itself');
await rpc(admin, 'admin_crypto_withdrawal', { p_withdrawal: usdtW2.id, p_action: 'retry' });
assert.equal((await rpc(SERVICE, 'crypto_payout_due', { p_network: 'BEP20' })).items.length, 1);
const before3 = Number((await rpc(usdtPlayer, 'me')).balance);
await rpc(usdtPlayer, 'cancel_withdrawal', { p_withdrawal: usdtW2.id });
assert.equal(Number((await rpc(usdtPlayer, 'me')).balance), cents(before3 + 200));
ok('failed payouts wait for an admin (retry or refund), and an approved one can still be cancelled');

// Mass approval and decline: what the admin selected, or all of those shown.
const big = await rpc(usdtPlayer, 'request_withdrawal', { p_amount: 4500 });
const small = await rpc(usdtPlayer, 'request_withdrawal', { p_amount: 150 });
const momoPayee = await signup({ name: 'Momo Payee', phone: '+233245580005', ip: '41.76.0.5' });
await rpc(momoPayee, 'set_payout_account', { p_method: 'mtn', p_destination: '0245580005', p_name: 'Momo Payee' });
await db.query(`select public.wallet_apply($1, 500, 'adjustment', 'test')`, [momoPayee.id]);
await db.query(`insert into public.deposits (reference, user_id, method, amount, status) values ('DEP-TESTMOMO', $1, 'mtn', 10, 'completed')`, [momoPayee.id]);
const momoW = await rpc(momoPayee, 'request_withdrawal', { p_amount: 100 });
listed = await rpc(admin, 'admin_withdrawals', { p_status: 'review' });
assert.ok([big.id, small.id, momoW.id].every((id) => listed.some((w) => w.id === id)), 'mobile money waits for the admin too');
assert.ok(listed.find((w) => w.id === big.id).flags.includes('large'), 'big ones are flagged');
stats = await rpc(admin, 'admin_withdrawal_stats');
assert.deepEqual([stats.review.count, Number(stats.review.usdt)], [2, cents(usdtFor(4500) + usdtFor(150))]);
assert.ok(stats.momo.count >= 1 && Number(stats.momo.ghs) >= Number(momoW.net_amount));
assert.deepEqual(await rpc(admin, 'admin_approve_withdrawals', { p_ids: [small.id, momoW.id] }), { approved: 1, skipped: 1 }, 'mobile money is paid by hand');
assert.equal((await rpc(admin, 'admin_withdrawals', { p_status: 'approved' })).some((w) => w.id === small.id), true);
const beforeDecline = Number((await rpc(usdtPlayer, 'me')).balance);
assert.deepEqual(await rpc(admin, 'admin_decline_withdrawals', { p_ids: [big.id, small.id], p_note: 'Please contact support' }), { declined: 2, skipped: 0 });
assert.equal(Number((await rpc(usdtPlayer, 'me')).balance), cents(beforeDecline + 4500 + 150), 'declined amounts go back to the balance');
[wrow] = await q(`select status, admin_note from public.withdrawals where id = $1`, [big.id]);
assert.deepEqual(wrow, { status: 'rejected', admin_note: 'Please contact support' });
stats = await rpc(admin, 'admin_withdrawal_stats');
assert.ok(stats.declined_today.count >= 2 && stats.review.count === 0);
await rpc(admin, 'admin_review_withdrawal', { p_withdrawal: momoW.id, p_paid: true, p_payout_reference: 'MOMO123' });
assert.ok((await rpc(admin, 'admin_withdrawal_stats')).paid_today.count >= 2);
ok('the admin approves or declines a selection or all at once (declined ones refunded), and sees the day\'s figures');

// A payout address that became one of our deposit addresses after it was saved: held, not sent.
const looper = await signup({ name: 'Crypto Looper', phone: '+233245580003', ip: '41.76.0.3' });
const loopAddr = randomBsc();
await rpc(looper, 'set_payout_account', { p_method: 'usdt_bep20', p_destination: loopAddr.toLowerCase(), p_name: 'Crypto Looper' });
await db.query(`update public.profiles set payout_updated_at = now() - interval '3 days' where id = $1`, [looper.id]);
const other = await signup({ name: 'Crypto Other', phone: '+233245580004', ip: '41.76.0.4' });
await rpc(SERVICE, 'crypto_register_addresses', {
  p_user: other.id, p_index: await rpc(SERVICE, 'crypto_hd_index', { p_user: other.id }), p_tron: randomTron(), p_bsc: loopAddr,
});
await db.query(`select public.wallet_apply($1, 500, 'adjustment', 'test')`, [looper.id]);
await db.query(`insert into public.deposits (reference, user_id, method, amount, status) values ('DEP-TESTLOOP', $1, 'mtn', 10, 'completed')`, [looper.id]);
const loopW = await rpc(looper, 'request_withdrawal', { p_amount: 100 });
await db.query(`update public.withdrawals set created_at = now() - interval '1 day' where id = $1`, [loopW.id]);
assert.ok((await rpc(admin, 'admin_withdrawals', { p_status: 'review' })).find((w) => w.id === loopW.id).flags.includes('site_address'));
await rpc(admin, 'admin_approve_withdrawals', { p_ids: [loopW.id] });
await rpc(SERVICE, 'crypto_payout_due', { p_network: 'BEP20' });
[wrow] = await q(`select crypto_state, crypto_hold from public.withdrawals where id = $1`, [loopW.id]);
assert.deepEqual(wrow, { crypto_state: 'held', crypto_hold: "The payout address is one of this site's deposit addresses" });
ok("a payout to one of this site's own deposit addresses is flagged, and held even once approved");

// Jobs, keys and settings.
assert.equal(await rpc(SERVICE, 'crypto_lease', { p_key: 'tick', p_seconds: 60 }), true);
assert.equal(await rpc(SERVICE, 'crypto_lease', { p_key: 'tick', p_seconds: 60 }), false);
await rpc(SERVICE, 'crypto_release', { p_key: 'tick', p_result: { ok: true } });
assert.equal(await rpc(SERVICE, 'crypto_lease', { p_key: 'tick', p_seconds: 60 }), true);
await rpc(SERVICE, 'crypto_release', { p_key: 'tick', p_result: { ok: true } });
const hotT = randomTron();
const hotB = randomBsc();
assert.equal(await rpc(SERVICE, 'crypto_check_keys', { p_tron_hot: hotT, p_bsc_hot: hotB }), true);
assert.equal(await rpc(SERVICE, 'crypto_check_keys', { p_tron_hot: hotT, p_bsc_hot: hotB }), true);
assert.equal(await rpc(SERVICE, 'crypto_check_keys', { p_tron_hot: randomTron(), p_bsc_hot: hotB }), false, 'a different seed stops the jobs');
assert.equal(await rpc(SERVICE, 'crypto_cron_call'), null, 'no scheduler call until the URL and secret are set');
for (const [key, value] of [
  ['crypto_auto', { networks: { TRC20: true, BEP20: true }, payout_hour: 24, network_fee: { TRC20: 2, BEP20: 0.1 } }],
  ['crypto_auto', { networks: { TRC20: 'yes', BEP20: true }, payout_hour: 16, network_fee: { TRC20: 2, BEP20: 0.1 } }],
  ['crypto_rules', { auto_max_usd: 300, address_hold_hours: 24, sweep_min: { TRC20: 0, BEP20: 2 } }],
  ['crypto_cron', { url: 'ftp://x', secret: '' }],
  ['crypto_cron', { url: 'https://xgame.example.com', secret: 'short' }],
]) {
  await expectError(rpc(admin, 'admin_update_setting', { p_key: key, p_value: JSON.stringify(value) }), 'invalid_setting_value');
}
await rpc(admin, 'admin_update_setting', { p_key: 'crypto_cron', p_value: JSON.stringify({ url: 'https://xgame.example.com', secret: 'a'.repeat(40) }) });
assert.equal((await rpc(ANON, 'get_public_settings')).crypto_cron, undefined, 'the scheduler secret is never sent to the app');
const cov = await rpc(admin, 'admin_crypto_overview');
assert.deepEqual([cov.settings.cron_url, cov.settings.cron_secret_set, cov.settings.cron_secret], ['https://xgame.example.com', true, undefined]);
assert.deepEqual([Number(cov.networks.TRC20.credited_today), Number(cov.networks.BEP20.paid_today.usdt), cov.keys.TRC20], [12, usdt100, hotT]);
assert.ok((await rpc(admin, 'admin_overview')).crypto_attention >= 0);
await expectError(rpc(usdtPlayer, 'admin_crypto_overview'), 'forbidden');
for (const sql of [
  `select public.crypto_settle_address('TRC20', 'x', 1)`,
  `select public.crypto_payout_claim('${usdtW.id}', 'x', 'x', 'x', null)`,
  `select public.crypto_sweep_start('TRC20', 'x', 1, 'x', 'cold', 'funding')`,
  `select public.crypto_register_addresses('${usdtPlayer.id}', 1, 'x', 'y')`,
  `select public.crypto_lease('tick', 60)`,
  `select public.crypto_cron_call()`,
]) {
  await expectError(as(db, usdtPlayer, sql), 'permission denied');
}
await expectError(as(db, usdtPlayer, `select * from public.deposit_addresses`), 'permission denied');
await expectError(as(db, usdtPlayer, `select * from public.crypto_transfers`), 'permission denied');
ok('one job run at a time, a changed seed stops everything, settings are checked and the scheduler secret stays private');

// ---------------------------------------------------------------------------
console.log('\nRunning the migrations again');
// Two accounts made on one phone (two browsers) before device signatures existed.
const oldA = await signup({ name: 'Old Safari', phone: '+233245559001', ip: '41.70.0.1' });
const oldB = await signup({ name: 'Old Chrome', phone: '+233245559002', ip: '41.70.0.2' });
const oldPhone = { screen: [390, 844] };
await q(`update public.device_events set components = $2, sig = null, hw_sig = null where user_id = $1`, [oldA.id, JSON.stringify(iphone('safari', oldPhone))]);
await q(`update public.device_events set components = $2, sig = null, hw_sig = null, created_at = now() + interval '1 minute' where user_id = $1`, [oldB.id, JSON.stringify(iphone('chrome', oldPhone))]);
const { readFileSync } = await import('node:fs');
// Pasted again in order, as the SQL editor would run them.
for (const file of ['20261103180000_payments_admin.sql', '20261104120000_house_edge.sql', '20261107120000_plans_crowds_odds.sql', '20261108120000_crypto_auto.sql']) {
  await db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
}
assert.equal((await rpc(oldA, 'me')).session_verified, true);
assert.equal((await rpc(oldB, 'me')).session_verified, false);
lv2 = await verify(oldB, { did: oldB.did, fp: oldB.fp, hw: oldB.hw, ip: '41.70.0.2', components: iphone('chrome', oldPhone), session: oldB.session });
assert.equal(lv2.reason, 'device_taken');
ok('the payments migration runs twice safely, and links devices used by two older accounts to the first one');
assert.deepEqual((await rpc(admin, 'admin_settings')).find((s) => s.key === 'game_limits').value, gameLimits);
assert.deepEqual([Number((await rpc(odds, 'rb_state')).rate), (await rpc(admin, 'admin_plans')).length], [1.9, 2]);
assert.equal((await rpc(admin, 'players_now', {})).real, true);
assert.deepEqual([(await rpc(usdtPlayer, 'withdraw_state')).crypto.payout_hour, Number((await rpc(admin, 'admin_crypto_overview')).networks.TRC20.unswept)], [0, 0]);
ok('so do the later ones: game settings, plans, the crowd and USDT all survive');

// Ledger still matches every balance
const [{ bad: bad2 }] = await q(`
  select count(*)::int as bad from public.wallets w
   where w.balance <> coalesce((select sum(amount) from public.wallet_transactions t where t.user_id = w.user_id), 0)`);
assert.equal(bad2, 0);
ok('every wallet balance still equals the sum of its ledger');

console.log(`\nAll ${passed} checks passed.`);
