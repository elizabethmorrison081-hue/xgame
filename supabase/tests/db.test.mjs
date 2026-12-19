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

// The old staking pools and review queue are closed to the API now (20261205); the older tests
// below still call them, so they are opened again for this run.
const LEGACY_RPCS = ['invest_state()', 'invest_stake(text, numeric)', 'invest_harvest()', 'admin_queue()', 'admin_pools()',
  'admin_update_pool(text, numeric, int, numeric, numeric, numeric, boolean)'];
const legacyOpen = async () => (await q(
  `select count(*)::int as n from unnest($1::text[]) f where has_function_privilege('authenticated', 'public.' || f, 'execute')`,
  [LEGACY_RPCS]))[0].n;
assert.equal(await legacyOpen(), 0, 'legacy pool and queue functions are closed to players');
for (const f of LEGACY_RPCS) await db.query(`grant execute on function public.${f} to authenticated`);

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

// Every game's smallest stake is 5 GHS (admin-control migration). The game checks below were
// written with 1 GHS stakes, so until "Game odds" they run with the old minimums, set straight in
// the table as an older database had them.
const limitsNow = (await q(`select value from public.app_settings where key = 'game_limits'`))[0].value;
assert.deepEqual(Object.values(limitsNow).map((v) => v.min), [5, 5, 5], 'the migration made every minimum 5 GHS');
await q(`update public.app_settings set value = $1 where key = 'game_limits'`,
  [JSON.stringify(Object.fromEntries(Object.entries(limitsNow).map(([k, v]) => [k, { ...v, min: 1 }])))]);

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
assert.equal(Number(res.reward), 7, 'the Christmas amounts: +1 each day, so day 7 pays 7');
let state = await rpc(ama, 'rewards_state');
assert.equal(state.check_in.streak, 7);
assert.equal(state.check_in.claimed_today, true);
assert.equal(Number(state.earned_today), 8); // day-1 ledger row is still dated today
ok('streak continues from yesterday (day 7 pays 7) and rewards_state reflects it');

await db.query(`insert into public.promo_codes (code, reward, max_redemptions) values ('APEX10', 10, 2)`);
res = await rpc(ama, 'redeem_promo', { p_code: ' apex10 ' });
assert.equal(Number(res.reward), 10);
await expectError(rpc(ama, 'redeem_promo', { p_code: 'APEX10' }), 'code_used');
assert.deepEqual(await rpc(ama, 'redeem_promo', { p_code: 'NOPE' }), { ok: false, error: 'invalid_code' });
await rpc(kofi, 'redeem_promo', { p_code: 'APEX10' });
// Used up: the same answer as an unknown code (20261205), so guesses can't tell real codes.
assert.deepEqual(await rpc(p3, 'redeem_promo', { p_code: 'APEX10' }), { ok: false, error: 'invalid_code' });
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
await db.query(`update public.app_settings set value = '[{"network": "mtn", "number": "0240000000", "name": "Apex Ltd", "enabled": true}]' where key = 'momo_deposit_accounts'`);
await expectError(rpc(ama, 'create_deposit', { p_method: 'mtn', p_amount: 5, p_payer_phone: '0241234567' }), 'amount_out_of_range');
let dep = await rpc(ama, 'create_deposit', { p_method: 'mtn', p_amount: 500, p_payer_phone: '0241234567' });
assert.equal(dep.status, 'awaiting_payment');
assert.equal(dep.pay_to, '0240000000');
assert.match(dep.reference, /^DEP-[A-Z2-9]{8}$/);
dep = await rpc(ama, 'submit_deposit_reference', { p_deposit: dep.id, p_tx_reference: 'MP231031.1234.A12345', p_payer_name: 'Ama Owusu' });
assert.equal(dep.status, 'pending');
const dep2 = await rpc(kofi, 'create_deposit', { p_method: 'mtn', p_amount: 100, p_payer_phone: '0201111111' });
await expectError(rpc(kofi, 'submit_deposit_reference', { p_deposit: dep2.id, p_tx_reference: 'mp231031.1234.a12345', p_payer_name: 'Kofi Mensah' }), 'reference_used');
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
await rpc(kofi, 'submit_deposit_reference', { p_deposit: dep2.id, p_tx_reference: 'KOFI-TX-998877', p_payer_name: 'Kofi Mensah' });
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
// Changing the payout account holds withdrawals for a while (tested with the admin rules below):
// off here.
await db.query(`update public.app_settings set value = jsonb_set(value, '{payout_change_hold_hours}', '0') where key = 'withdraw_rules'`);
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
await db.query(`update public.app_settings set value = jsonb_set(value, '{payout_change_hold_hours}', '24') where key = 'withdraw_rules'`);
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
assert.ok(feed.length > 0 && feed.every((f) => /^\+\d{5}X{6}\d{2}$/.test(f.name)), JSON.stringify(feed.map((f) => f.name)));
const overview = await rpc(ama, 'games_overview');
assert.ok(overview.top_win_today && Number(overview.top_win_today.amount) > 0);
// Every entry is a real player's, no name or whole number goes out, and no one has more than three.
const feedAll = await rpc(ama, 'activity_feed', { p_limit: 30 });
const feedPeople = await q(`select id, phone, full_name, public.mask_phone(phone) as masked from public.profiles`);
for (const f of feedAll) assert.ok(feedPeople.some((p) => p.masked === f.name), f.name);
for (const p of feedPeople) assert.ok(![p.phone, p.full_name].some((x) => JSON.stringify(feedAll).includes(x)), 'no name or number');
for (const m of new Set(feedAll.map((f) => f.name))) {
  assert.ok(feedAll.filter((f) => f.name === m).length <= 3 * feedPeople.filter((p) => p.masked === m).length, `${m} at most three times`);
}
const masks = (await q(`select public.mask_phone('+233541234576') gh, public.mask_phone('+1234567') short`))[0];
assert.deepEqual(masks, { gh: '+23354XXXXXX76', short: '+1XXXXXX67' });
// Withdrawals show once they are paid, not before.
const feedWd = (status) => q(`insert into public.withdrawals (reference, user_id, method, destination, amount, net_amount, status, processed_at)
  values ('FEED-' || $2, $1, 'mtn', '0541234576', 64, 63, $2, now() + interval '1 minute')`, [ama.id, status]);
await feedWd('pending');
assert.ok(!(await rpc(ama, 'activity_feed', { p_limit: 30 })).some((f) => f.kind === 'withdrawal' && Number(f.amount) === 63));
await feedWd('paid');
const paidEntry = (await rpc(ama, 'activity_feed', { p_limit: 30 })).find((f) => f.kind === 'withdrawal');
assert.deepEqual([Number(paidEntry.amount), paidEntry.name], [63, feedPeople.find((p) => p.id === ama.id).masked]);
await q(`delete from public.withdrawals where reference like 'FEED-%'`);
ok('the activity feed is real wins and paid withdrawals, by part of the number, three a player at most; games overview too');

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

await db.query(`update public.app_settings set value = '[{"network": "mtn", "number": "0240000000", "name": "XGAME", "enabled": true}, {"network": "telecel", "number": "0200000000", "name": "XGAME", "enabled": true}]' where key = 'momo_deposit_accounts'`);
const crossSms = (amount, name, phone) =>
  `0000011980473267 Confirmed. You have received GHS${amount.toFixed(2)} from MTN MOBILE MONEY with transaction reference: Transfer From: ${phone}-${name} on 2026-02-05 at 21:28:33. Your Telecel Cash balance is GHS1,007.89. Ref: 1`;
const kwaku = await signup({ name: 'Kwaku Mensah Boakye', phone: '+233531112244', ip: '102.176.70.1' });
let xd = await rpc(kwaku, 'create_deposit', { p_method: 'telecel', p_amount: 40, p_payer_phone: '0531112244' });
xd = await rpc(kwaku, 'submit_deposit_reference', { p_deposit: xd.id, p_tx_reference: 'MTN-778120', p_payer_name: 'Kwaku Mensah Boakye' });
ing = await ingest({ p_sender: 'T-CASH', p_network: 'telecel', p_body: crossSms(40, 'KWAKU MENSAH BOAKYE', '233531112244'),
  p_amount: 40, p_transaction_id: '0000011980473267', p_sender_name: 'KWAKU MENSAH BOAKYE', p_cross_network: true });
assert.equal(ing.deposit_id, xd.id);
assert.equal((await q(`select match_rule from public.deposits where id = $1`, [xd.id]))[0].match_rule, 'name');
const twinA = await signup({ name: 'Yaw Asante', phone: '+233531112245', ip: '102.176.70.2' });
const twinB = await signup({ name: 'Yaw Asante', phone: '+233531112246', ip: '102.176.70.3' });
for (const who of [twinA, twinB]) {
  const d = await rpc(who, 'create_deposit', { p_method: 'telecel', p_amount: 25, p_payer_phone: '0531112245' });
  await rpc(who, 'submit_deposit_reference', { p_deposit: d.id, p_tx_reference: `X-60000${who === twinA ? 1 : 2}`, p_payer_name: 'Yaw Asante' });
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
  JSON.stringify(Object.fromEntries(Object.entries(gameLimits).map(([k, v]) => [k, { ...v, min: Math.max(5, v.min), ...(patch[k] ?? {}) }])));
for (const bad of [
  { red_or_black: { win_chance: 1.2 } }, { red_or_black: { win_chance: '50%' } }, { red_or_black: { payout: 1 } },
  { bottle_flip: { difficulty: 'insane' } }, { aviator: { edge: 0.4 } }, { aviator: { min: 0 } }, { red_or_black: { min: 4.99 } },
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
  const p = await rpc(odds, 'rb_play', { p_stake: 5, p_pick: pick });
  assert.equal(p.color, ['H', 'D'].includes(p.card.slice(-1)) ? 'red' : 'black');
  assert.equal(p.won, p.color === pick);
  assert.equal(Number(p.payout), p.won ? 9 : 0);
  rbWins += p.won ? 1 : 0;
}
// 30% expected; the bounds are four standard deviations either side.
assert.ok(rbWins / ROUNDS > 0.208 && rbWins / ROUNDS < 0.392, `won ${rbWins}/${ROUNDS}`);
await expectError(rpc(odds, 'rb_play', { p_stake: 4, p_pick: 'red' }), 'stake_out_of_range');
ok(`5 GHS is the smallest stake an admin can set and a player can bet; Red or Black at a 30% win chance: ${rbWins}/${ROUNDS} rounds won, each paying 1.8x, the card always of the colour that came up`);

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
  const f = await rpc(SERVICE, 'bottle_flip_settle', { p_user: odds.id, p_session: odds.session, p_stake: 5, p_won: true, p_detail: '{}' });
  assert.equal(Number(f.payout), f.won ? 7.5 : 0);
  stayed += f.won ? 1 : 0;
}
assert.ok(stayed / FLIPS > 0.502 && stayed / FLIPS < 0.698, `stayed ${stayed}/${FLIPS}`);
ok(`Bottle Flip at a 60% win chance and 1.5x: ${stayed}/${FLIPS} upright landings stayed standing; the difficulty reaches the game`);

const results = (await rpc(admin, 'admin_games')).results;
assert.ok(results.red_or_black.today.rounds >= ROUNDS && results.red_or_black.today.wins >= rbWins);
assert.ok(results.bottle_flip.week.rounds >= FLIPS && Number(results.bottle_flip.week.paid) >= stayed * 7.5);

// The live bets view: real money only, per game; the Aviator round in progress keeps its crash
// point to itself until it has crashed.
let liveBets = await rpc(admin, 'admin_live_bets');
assert.ok(liveBets.instant.red_or_black.last24h.rounds >= ROUNDS && liveBets.instant.red_or_black.last5m.rounds >= ROUNDS);
assert.ok(Number(liveBets.instant.red_or_black.last5m.staked) >= ROUNDS * 5);
assert.ok(liveBets.instant.bottle_flip.last5m.rounds >= FLIPS);
assert.ok(Number(liveBets.instant.bottle_flip.last5m.paid) === stayed * 7.5 || Number(liveBets.instant.bottle_flip.last5m.paid) > stayed * 7.5);
const lbRound = (await q(`insert into public.aviator_rounds (crash_point, betting_opens_at, flight_starts_at, crash_at, ends_at)
  values (3.21, now() - interval '1 second', now() + interval '4 seconds', now() + interval '30 seconds', now() + interval '33 seconds') returning id`))[0].id;
await q(`insert into public.aviator_bets (round_id, user_id, slot, amount) values ($1, $2, 0, 25), ($1, $2, 1, 15)`, [lbRound, odds.id]);
liveBets = await rpc(admin, 'admin_live_bets');
assert.equal(liveBets.aviator.current.id, lbRound);
assert.deepEqual([liveBets.aviator.current.phase, liveBets.aviator.current.bets, liveBets.aviator.current.players, Number(liveBets.aviator.current.staked)],
  ['betting', 2, 1, 40]);
assert.equal(liveBets.aviator.current.crash_point, null, 'no crash point before the crash');
await q(`update public.aviator_rounds set betting_opens_at = now() - interval '40 seconds', flight_starts_at = now() - interval '35 seconds',
  crash_at = now() - interval '1 second', ends_at = now() + interval '2 seconds' where id = $1`, [lbRound]);
liveBets = await rpc(admin, 'admin_live_bets');
assert.deepEqual([liveBets.aviator.current.phase, Number(liveBets.aviator.current.crash_point)], ['crashed', 3.21]);
assert.equal(liveBets.aviator.recent[0].id, lbRound);
assert.equal(Number(liveBets.aviator.recent[0].staked), 40);
await expectError(rpc(odds, 'admin_live_bets'), 'forbidden');
await q(`delete from public.aviator_rounds where id = $1`, [lbRound]);
await rpc(admin, 'admin_update_setting', { p_key: 'game_limits', p_value: withOdds({}) });
rbs = await rpc(odds, 'rb_state');
assert.deepEqual([Number(rbs.win_chance), Number(rbs.rate)], [0.5, 1.9]);
ok('Admin > Games shows each game’s real results today and over 7 days, and the real money in play right now (players cannot see it)');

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
// The first income is at the next midnight in Ghana (UTC).
assert.equal(plans.totals.next_income_at, Math.floor(plans.server_time / 86_400_000) * 86_400_000 + 86_400_000);
const nextIncome = async (at, paid) => (await q(`select public.plan_next_income($1, $2) as t`, [at, paid]))[0].t.toISOString();
assert.equal(await nextIncome('2026-12-18T23:59:00Z', 0), '2026-12-19T00:00:00.000Z');
assert.equal(await nextIncome('2026-12-18T00:00:00Z', 0), '2026-12-19T00:00:00.000Z');
assert.equal(await nextIncome('2026-12-18T15:00:00Z', 4), '2026-12-23T00:00:00.000Z');
await q(`update public.app_settings set value = '"Africa/Lagos"' where key = 'platform_timezone'`);
assert.equal(await nextIncome('2026-12-18T23:30:00Z', 0), '2026-12-19T23:00:00.000Z', 'midnight where the platform is');
await q(`update public.app_settings set value = '"Africa/Accra"' where key = 'platform_timezone'`);
ok('buying takes the price from the wallet; closed, hidden and sold-out plans, an empty wallet and an unchecked device are refused');

// Bought a minute before midnight: the first daily income is paid at midnight, not a day later.
const lastNight = `date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' - interval '1 minute'`;
assert.equal(await rpc(SERVICE, 'plan_settle_due'), 0, 'nothing is paid before midnight');
await db.query(`update public.plan_orders set started_at = ${lastNight}, next_income_at = public.plan_next_income(${lastNight}, 0)
  where id = $1`, [order.order_id]);
before = Number((await rpc(odds, 'me')).balance);
plans = await rpc(odds, 'plans_state');
assert.equal(Number(plans.balance), cents(before + 25));
const firstDay = plans.active.find((o) => o.id === order.order_id);
assert.deepEqual([firstDay.days_paid, Number(firstDay.earned)], [1, 25]);
assert.equal(firstDay.next_income_at, Math.floor(plans.server_time / 86_400_000) * 86_400_000 + 86_400_000);
assert.equal(await rpc(SERVICE, 'plan_settle_due'), 0, 'once a day');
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
ok('income is paid at 12am each day, catching up on missed days; after 30 days the plan has paid 750 GHS and stops');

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
console.log('\nAdmin control: live signals, audit log, sessions, maintenance and rules');
const setting = async (key) => (await q(`select value from public.app_settings where key = $1`, [key]))[0]?.value;
const put = (key, value) => db.query(`update public.app_settings set value = $1 where key = $2`, [JSON.stringify(value), key]);
let acN = 0;
const fresh = (name, extra = {}) => {
  acN += 1;
  return signup({ name, phone: `+23355900${String(acN).padStart(4, '0')}`, ip: `102.210.${acN}.1`, ...extra });
};
const fund = (who, amount) => db.query(`select public.wallet_apply($1, $2, 'adjustment', 'test top-up')`, [who.id, amount]);
const nowSec = () => Math.floor(Date.now() / 1000);
// The same session, signed in `secondsAgo` (the token's amr sign-in time).
const signedIn = (who, secondsAgo) => ({ ...who, claims: { amr: [{ method: 'password', timestamp: nowSec() - secondsAgo }] } });
const count = async (sql, params = []) => (await q(`select count(*)::int as n from ${sql}`, params))[0].n;
const lastAudit = async () => (await q(`select * from public.admin_audit order by id desc limit 1`))[0];
const flip = (who, session = who.session) =>
  as(db, SERVICE, `select public.bottle_flip_settle($1, $2, $3, $4, $5)`, [who.id, session, 5, true, '{}']);
const savedSettings = Object.fromEntries((await q(`select key, value from public.app_settings where key = any($1)`,
  [['bonus_wagering', 'withdraw_requires_deposit', 'withdraw_hours', 'withdraw_limits', 'crypto_auto', 'momo_match']]))
  .map((s) => [s.key, s.value]));
await put('bonus_wagering', 0);
await put('withdraw_requires_deposit', false);
await put('withdraw_hours', { start: 0, end: 24 });
await put('withdraw_limits', { min: 50, max: 5000, fee_rate: 0.025 });

// New settings, their checks, and secrets
const pubSettings = await rpc(ANON, 'get_public_settings');
assert.deepEqual([pubSettings.maintenance, pubSettings.signup_status], [{ enabled: false, message: '' }, { open: true, message: '' }]);
assert.deepEqual([pubSettings.announcement, pubSettings.faq],
  [{ enabled: false, text: '', tone: 'info', link: '' }, { show_builtin: true, items: [] }]);
assert.deepEqual([pubSettings.withdraw_rules.max_pending, pubSettings.withdraw_rules.payout_change_hold_hours, pubSettings.withdraw_rules.paused],
  [3, 24, false]);
assert.deepEqual([pubSettings.admin_security, pubSettings.momo_senders, pubSettings.owner_id], [undefined, undefined, undefined]);
assert.deepEqual(await setting('admin_security'), { session_hours: 12 });
const senders = await setting('momo_senders');
assert.ok(['MobileMoney', 'T-CASH', 'Telecel Cash', 'AT Money'].every((s) => senders.includes(s)));
assert.equal(await setting('owner_id'), null, 'there was no admin when the migration ran');
assert.equal((await setting('momo_match')).auto_max, 0);
const wrDefault = await setting('withdraw_rules');
const badValues = [
  ['announcement', { enabled: true, text: 'Hi', tone: 'info', link: 'javascript:alert(1)' }],
  ['announcement', { enabled: true, text: 'Hi', tone: 'info', link: '//evil.example/x' }],
  ['announcement', { enabled: true, text: 'Hi', tone: 'info', link: 'data:text/html,hi' }],
  ['announcement', { enabled: true, text: 'Hi', tone: 'info', link: 'http://plain.example' }],
  ['announcement', { enabled: true, text: 'Hi', tone: 'loud', link: '' }],
  ['announcement', { enabled: true, text: 'x'.repeat(281), tone: 'info', link: '' }],
  ['withdraw_rules', { ...wrDefault, max_pending: 0 }],
  ['withdraw_rules', { ...wrDefault, daily_count: 1.5 }],
  ['withdraw_rules', { ...wrDefault, payout_change_hold_hours: 169 }],
  ['withdraw_rules', { ...wrDefault, deposit_wagering: 51 }],
  ['withdraw_rules', { ...wrDefault, paused: 'yes' }],
  ['withdraw_rules', { ...wrDefault, methods: { ...wrDefault.methods, paypal: true } }],
  ['withdraw_rules', { ...wrDefault, methods: { mtn: true } }],
  ['withdraw_rules', { ...wrDefault, surprise: 1 }],
  ['withdraw_hours', { start: 0, end: 24, days: [7] }],
  ['withdraw_hours', { start: 0, end: 24, days: [1, 1] }],
  ['withdraw_hours', { start: 0, end: 24, days: [] }],
  ['signup_status', { open: 'yes', message: '' }],
  ['signup_status', { open: false, message: 'x'.repeat(201) }],
  ['maintenance', { enabled: true, message: 'x'.repeat(301) }],
  ['faq', { show_builtin: true, items: [{ q: '', a: 'An answer' }] }],
  ['faq', { show_builtin: true, items: Array.from({ length: 31 }, () => ({ q: 'Q?', a: 'A.' })) }],
  ['admin_security', { session_hours: 0 }],
  ['admin_security', { session_hours: 721 }],
  ['support_contacts', { whatsapp: 'call me', telegram: '', live_chat_url: '' }],
  ['support_contacts', { whatsapp: '', telegram: '', live_chat_url: 'http://chat.example' }],
  ['support_contacts', { whatsapp: '', telegram: '', live_chat_url: '', email: 'help@example.com' }],
  ['crypto_cron', { url: 'http://xgame.example.com', secret: 'a'.repeat(40) }],
  ['momo_senders', []],
  ['momo_senders', ['A']],
  ['momo_match', { window_minutes: 120, name_window_minutes: 30, auto_max: -1 }],
  ['owner_id', uuid()],
  ['owner_id', ama.id],
];
for (const [key, value] of badValues) {
  await expectError(rpc(admin, 'admin_update_setting', { p_key: key, p_value: JSON.stringify(value) }), 'invalid_setting_value')
    .catch((e) => { throw new Error(`${key} ${JSON.stringify(value)}: ${e.message}`); });
}
for (const [key, value] of [
  ['announcement', { enabled: false, text: 'Double rewards today', tone: 'promo', link: '/deposit?from=banner' }],
  ['announcement', { enabled: false, text: '', tone: 'info', link: 'https://xgame.example.com/news' }],
  ['withdraw_hours', { start: 0, end: 24, days: [0, 1, 2, 3, 4, 5, 6] }],
  ['faq', { show_builtin: false, items: [{ q: 'How fast are withdrawals?', a: 'Within a day.' }] }],
  ['support_contacts', { whatsapp: '+233 24 000 0000', telegram: 't.me/xgame_help', live_chat_url: 'https://chat.example.com' }],
  ['support_contacts', { whatsapp: '', telegram: '@xgame_help', live_chat_url: '' }],
  ['momo_match', { ...savedSettings.momo_match, auto_max: 0 }],
  ['admin_security', { session_hours: 12 }],
  ['withdraw_rules', wrDefault],
]) {
  await rpc(admin, 'admin_update_setting', { p_key: key, p_value: JSON.stringify(value) });
}
await put('withdraw_hours', { start: 0, end: 24 });
await put('faq', { show_builtin: true, items: [] });
await put('announcement', { enabled: false, text: '', tone: 'info', link: '' });
const cronBefore = await setting('crypto_cron');
assert.ok(cronBefore.secret.length >= 24);
const cronSeen = (await rpc(admin, 'admin_settings')).find((s) => s.key === 'crypto_cron').value;
assert.deepEqual([cronSeen.secret, cronSeen.secret_set], ['••••', true]);
const cronSaved = await rpc(admin, 'admin_update_setting', { p_key: 'crypto_cron', p_value: JSON.stringify({ ...cronSeen, url: 'https://xgame2.example.com' }) });
assert.deepEqual([cronSaved.value.secret, cronSaved.value.url], ['••••', 'https://xgame2.example.com']);
assert.deepEqual(await setting('crypto_cron'), { url: 'https://xgame2.example.com', secret: cronBefore.secret });
const cronAudit = await lastAudit();
assert.deepEqual([cronAudit.target_id, cronAudit.before.secret, cronAudit.after.secret], ['crypto_cron', '••••', '••••']);
assert.ok(!JSON.stringify(cronAudit).includes(cronBefore.secret));
await put('crypto_cron', cronBefore);
ok('new settings are in place, checked on save (no javascript: or //host links), and secrets never leave the database');

// Live signals
const topicRows = (topic) => count(`public.live_topics where topic = $1`, [topic]);
const userRows = (who) => count(`public.live_user_signals where user_id = $1`, [who.id]);
const pl = await fresh('Live Player');
await fund(pl, 1000);
let n0 = await topicRows('settings');
await db.exec(`begin;
  update public.app_settings set value = '{"show_builtin": false, "items": []}' where key = 'faq';
  update public.app_settings set value = '{"show_builtin": true, "items": []}' where key = 'faq';
  update public.app_settings set value = '{"enabled": true, "message": ""}' where key = 'signup_status';
  update public.app_settings set value = '{"open": true, "message": ""}' where key = 'signup_status';
  commit;`);
assert.equal(await topicRows('settings'), n0 + 1, 'one settings signal for the whole transaction');
await put('faq', { show_builtin: false, items: [] });
await put('faq', { show_builtin: true, items: [] });
assert.equal(await topicRows('settings'), n0 + 3, 'one per transaction');
assert.deepEqual((await q(`select audience from public.live_topics where topic = 'settings' order by id desc limit 1`))[0].audience, 'public');
const u0 = await userRows(pl);
const d0 = await topicRows('deposits');
const plDep = await rpc(pl, 'create_deposit', { p_method: 'mtn', p_amount: 60, p_payer_phone: '0559000001' });
assert.deepEqual([await userRows(pl), await topicRows('deposits')], [u0 + 1, d0 + 1]);
assert.equal((await q(`select reason from public.live_user_signals where user_id = $1 order by id desc limit 1`, [pl.id]))[0].reason, 'deposit');
const all0 = await count('public.live_topics');
const s0 = await userRows(pl);
await rpc(pl, 'rb_play', { p_stake: 5, p_pick: 'red' });
await verify(pl, { did: pl.did, fp: pl.fp, hw: pl.hw, ip: pl.ip, components: pl.components, session: pl.session });
assert.deepEqual([await count('public.live_topics'), await userRows(pl)], [all0, s0], 'bets and logins add no signals');
const dv0 = await topicRows('devices');
await verify(pl, { did: ama.did, ip: '102.210.250.1' });
assert.equal(await topicRows('devices'), dv0 + 1, 'a refused login is signalled');
assert.deepEqual((await as(db, pl, `select distinct audience from public.live_topics`)).map((r) => r.audience), ['public']);
assert.deepEqual((await as(db, admin, `select distinct audience from public.live_topics order by 1`)).map((r) => r.audience), ['admin', 'public']);
assert.deepEqual((await as(db, pl, `select distinct user_id from public.live_user_signals`)).map((r) => r.user_id), [pl.id]);
await expectError(as(db, ANON, `select * from public.live_topics`), 'permission denied');
await expectError(as(db, ANON, `select * from public.live_user_signals`), 'permission denied');
await expectError(as(db, pl, `insert into public.live_topics (topic, audience) values ('settings', 'public')`), 'permission denied');
await expectError(rpc(pl, 'live_touch', { p_topic: 'withdrawals' }), 'permission denied');
await expectError(rpc(pl, 'live_touch_user', { p_user: ama.id, p_reason: 'x' }), 'permission denied');
await q(`update public.live_topics set at = now() - interval '20 minutes' where id in (select id from public.live_topics order by id limit 3)`);
await q(`update public.live_user_signals set at = now() - interval '20 minutes' where id in (select id from public.live_user_signals order by id limit 2)`);
const topicsBefore = await count('public.live_topics');
assert.deepEqual(await rpc(SERVICE, 'live_cleanup'), { topics: 3, signals: 2 });
assert.equal(await count('public.live_topics'), topicsBefore - 3);
await expectError(rpc(pl, 'live_cleanup'), 'permission denied');
assert.deepEqual((await q(`select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by 1`)).map((r) => r.tablename),
  ['live_topics', 'live_user_signals', 'wallets']);
ok('a change adds one signal per topic per transaction (none for bets or logins); players see public topics and their own signals; old ones are removed');

// Audit log
const audits = () => count('public.admin_audit');
await rpc(admin, 'admin_update_setting', { p_key: 'faq', p_value: JSON.stringify({ show_builtin: false, items: [] }) });
let au = await lastAudit();
assert.deepEqual([au.actor, au.admin_id, au.admin_name, au.action, au.target_type, au.target_id],
  ['admin', admin.id, 'Admin User', 'setting.update', 'setting', 'faq']);
assert.deepEqual([au.before.show_builtin, au.after.show_builtin], [true, false]);
assert.deepEqual((await q(`select topic from public.live_topics order by id desc limit 2`)).map((r) => r.topic).sort(), ['audit', 'settings']);
await rpc(admin, 'admin_update_setting', { p_key: 'faq', p_value: JSON.stringify({ show_builtin: true, items: [] }) });
await fund(admin, 500);
let a0 = await audits();
const adminDep = await rpc(admin, 'create_deposit', { p_method: 'mtn', p_amount: 60, p_payer_phone: '0209999999' });
await rpc(admin, 'cancel_deposit', { p_deposit: adminDep.id });
await rpc(admin, 'rb_play', { p_stake: 5, p_pick: 'black' });
assert.equal(await audits(), a0, 'an admin playing as a player is not an admin action');
await q(`update public.games set subtitle = subtitle || '!' where slug = 'aviator'`);
au = await lastAudit();
assert.deepEqual([au.actor, au.admin_id, au.action, au.target_type, au.target_id], ['sql', null, 'game.update', 'game', 'aviator']);
await q(`update public.games set subtitle = rtrim(subtitle, '!') where slug = 'aviator'`);
a0 = await audits();
await q(`update public.deposits set admin_note = 'checked' where id = $1`, [plDep.id]);
assert.equal(await audits(), a0, 'only settings, games and player roles/status/holds are logged from the SQL editor');
await rpc(admin, 'admin_adjust_wallet', { p_user: pl.id, p_amount: 25, p_note: 'Goodwill credit' });
assert.equal((await q(`select note from public.wallet_transactions where user_id = $1 and kind = 'adjustment' order by created_at desc limit 1`, [pl.id]))[0].note,
  'Goodwill credit (admin)');
au = await lastAudit();
assert.deepEqual([au.action, au.target_type, au.target_id, Number(au.after.amount)], ['wallet.adjust', 'wallet', pl.id, 25]);
const page1 = await rpc(admin, 'admin_audit_log', { p_limit: 2 });
assert.equal(page1.rows.length, 2);
assert.ok(page1.next && page1.rows.every((r) => r.id >= page1.next));
assert.deepEqual(Object.keys(page1.rows[0]).sort(),
  ['action', 'actor', 'admin_id', 'admin_name', 'after', 'at', 'before', 'id', 'summary', 'target_id', 'target_type']);
const page2 = await rpc(admin, 'admin_audit_log', { p_limit: 2, p_before: page1.next });
assert.ok(page2.rows.length > 0 && page2.rows.every((r) => r.id < page1.next));
const faqLog = await rpc(admin, 'admin_audit_log', { p_type: 'setting', p_target: 'faq' });
assert.ok(faqLog.rows.length >= 2 && faqLog.rows.every((r) => r.target_type === 'setting' && r.target_id === 'faq'));
assert.ok((await rpc(admin, 'admin_audit_log', { p_admin: admin.id })).rows.every((r) => r.admin_id === admin.id));
assert.equal((await rpc(admin, 'admin_audit_log', { p_target: pl.id })).rows[0].action, 'wallet.adjust');
await expectError(rpc(pl, 'admin_audit_log'), 'forbidden');
await expectError(as(db, ANON, 'select public.admin_audit_log()'), 'permission denied');
await expectError(as(db, pl, 'select * from public.admin_audit'), 'permission denied');
ok('admin changes are logged with who did them (secrets masked), SQL editor edits as "sql", and an admin playing as a player is not logged');

// The owner
const admin2 = await fresh('Second Admin');
await q(`update public.profiles set role = 'admin' where id = $1`, [admin2.id]);
au = await lastAudit();
assert.deepEqual([au.actor, au.action, au.target_id], ['sql', 'player.role', admin2.id]);
await rpc(admin, 'admin_update_setting', { p_key: 'owner_id', p_value: JSON.stringify(admin.id) });
assert.deepEqual([(await rpc(admin, 'admin_user', { p_user: admin.id })).profile.is_owner,
  (await rpc(admin, 'admin_user', { p_user: admin2.id })).profile.is_owner], [true, false]);
await expectError(rpc(admin2, 'admin_update_user', { p_user: admin.id, p_role: 'player' }), 'owner_only');
await expectError(rpc(admin2, 'admin_update_user', { p_user: admin.id, p_status: 'suspended' }), 'owner_only');
await expectError(rpc(admin2, 'admin_sign_out_user', { p_user: admin.id }), 'owner_only');
await expectError(rpc(admin2, 'admin_set_player_hold', { p_user: admin.id, p_kind: 'withdraw', p_hold: true }), 'owner_only');
await expectError(rpc(admin2, 'admin_adjust_wallet', { p_user: admin.id, p_amount: 10, p_note: 'test' }), 'owner_only');
await expectError(rpc(admin2, 'admin_give_bonus', { p_user: admin.id, p_amount: 10, p_note: 'test' }), 'owner_only');
await expectError(rpc(admin2, 'admin_update_setting', { p_key: 'owner_id', p_value: JSON.stringify(admin2.id) }), 'owner_only');
await expectError(rpc(admin, 'admin_update_user', { p_user: admin.id, p_role: 'player' }), 'cannot_change_self');
await rpc(admin2, 'admin_set_player_hold', { p_user: pl.id, p_kind: 'play', p_hold: false });
await rpc(admin, 'admin_set_player_hold', { p_user: admin2.id, p_kind: 'withdraw', p_hold: false });
ok('only the owner can change another admin (role, status, holds, sign-out, wallet) or pass ownership on');

// Admin levels: the owner makes, changes and removes admins; a main admin can do everything else;
// a support admin everything but money.
const sup = await fresh('Support Admin');
const cand = await fresh('Admin Candidate');
assert.deepEqual([(await rpc(admin, 'me')).admin_level, (await rpc(admin2, 'me')).admin_level, (await rpc(pl, 'me')).admin_level],
  ['owner', 'main', null]);
await expectError(rpc(admin2, 'admin_update_user', { p_user: cand.id, p_role: 'main_admin' }), 'owner_only');
await expectError(rpc(admin2, 'admin_update_user', { p_user: cand.id, p_role: 'support_admin' }), 'owner_only');
let lvl = await rpc(admin, 'admin_update_user', { p_user: sup.id, p_role: 'support_admin' });
assert.deepEqual([lvl.role, lvl.admin_level], ['admin', 'support']);
assert.equal((await rpc(sup, 'me')).admin_level, 'support');
await expectError(rpc(admin2, 'admin_update_user', { p_user: sup.id, p_role: 'player' }), 'owner_only');
await expectError(rpc(admin2, 'admin_update_user', { p_user: sup.id, p_role: 'main_admin' }), 'owner_only');
await expectError(rpc(sup, 'admin_update_user', { p_user: cand.id, p_role: 'support_admin' }), 'owner_only');
await expectError(rpc(admin, 'admin_update_user', { p_user: admin.id, p_role: 'support_admin' }), 'cannot_change_self');
// Changing only the status (not the role) is still fine for a main admin, on a player.
await rpc(admin2, 'admin_update_user', { p_user: cand.id, p_status: 'active', p_role: 'player' });
assert.deepEqual([(await rpc(admin2, 'admin_user', { p_user: cand.id })).can_set_role, (await rpc(admin2, 'admin_user', { p_user: cand.id })).my_level],
  [false, 'main']);
assert.equal((await rpc(admin, 'admin_user', { p_user: cand.id })).can_set_role, true);
assert.equal((await rpc(admin, 'admin_user', { p_user: admin.id })).can_set_role, false);
assert.equal((await rpc(admin, 'admin_user', { p_user: sup.id })).profile.admin_level, 'support');
lvl = await rpc(admin, 'admin_update_user', { p_user: cand.id, p_role: 'main_admin' });
assert.deepEqual([lvl.role, lvl.admin_level], ['admin', 'main']);
lvl = await rpc(admin, 'admin_update_user', { p_user: cand.id, p_role: 'player' });
assert.deepEqual([lvl.role, lvl.admin_level], ['player', null]);
assert.equal((await q(`select admin_level from public.profiles where id = $1`, [cand.id]))[0].admin_level, null);

// Every money action refuses a support admin before anything else; a main admin gets past it.
const moneyFns = await q(`select p.proname, pg_get_function_identity_arguments(p.oid) as args,
    pg_get_functiondef(p.oid) like '%require_money_admin()%' as guarded
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where n.nspname = 'public' and p.proname in ('admin_adjust_wallet', 'admin_give_bonus', 'admin_clear_payout_account',
   'admin_approve_withdrawals', 'admin_decline_withdrawals', 'admin_review_withdrawal', 'admin_crypto_withdrawal',
   'admin_crypto_schedule', 'admin_review_deposit', 'admin_cancel_stale_deposits', 'admin_match_sms', 'admin_set_sms_status',
   'admin_trust_sms_sender', 'admin_withdrawals', 'admin_withdrawal_stats', 'admin_deposits', 'admin_sms') order by 1`);
assert.equal(moneyFns.length, 17);
for (const fn of moneyFns) {
  assert.ok(fn.guarded, fn.proname);
  // Called with nulls of the right types: the support admin is refused first.
  const nulls = fn.args ? fn.args.split(', ').map((a) => `null::${a.trim().split(/\s+/).slice(1).join(' ')}`).join(', ') : '';
  await expectError(as(db, sup, `select public.${fn.proname}(${nulls})`), 'support_admin_no_money');
  const asMain = await as(db, admin2, `select public.${fn.proname}(${nulls})`).then(() => '', (e) => e.message);
  assert.ok(!asMain.includes('support_admin_no_money'), fn.proname);
}
await expectError(rpc(sup, 'admin_update_setting', { p_key: 'momo_deposit_accounts', p_value: JSON.stringify(await setting('momo_deposit_accounts') ?? []) }), 'support_admin_no_money');
await expectError(rpc(sup, 'admin_update_setting', { p_key: 'withdraw_rules', p_value: JSON.stringify(await setting('withdraw_rules')) }), 'support_admin_no_money');
await expectError(rpc(sup, 'admin_set_switch', { p_switch: 'withdrawals', p_on: true }), 'support_admin_no_money');
await expectError(rpc(sup, 'admin_set_switch', { p_switch: 'deposits_momo', p_on: true }), 'support_admin_no_money');
await expectError(rpc(sup, 'admin_money_guard'), 'support_admin_no_money');
assert.equal(await rpc(admin2, 'admin_money_guard'), true);
// Support admins can't read the money screens either; they keep the dashboard's totals and the rest.
for (const fn of ['admin_withdrawals', 'admin_withdrawal_stats', 'admin_deposits', 'admin_sms']) {
  await expectError(rpc(sup, fn), 'support_admin_no_money');
  await rpc(admin2, fn);
}
await rpc(sup, 'admin_overview');
await rpc(sup, 'admin_live_bets');
await rpc(sup, 'admin_update_setting', { p_key: 'announcement', p_value: JSON.stringify(await setting('announcement')) });
await rpc(sup, 'admin_set_switch', { p_switch: 'signups', p_on: (await setting('signup_status'))?.open !== false });
await rpc(sup, 'admin_set_player_hold', { p_user: pl.id, p_kind: 'play', p_hold: false });
// Resetting a password (and so being able to log in as the player): the owner and main admins only.
await expectError(rpc(sup, 'admin_begin_password_reset', { p_user: pl.id }), 'main_admin_only');
await expectError(rpc(sup, 'admin_begin_password_reset', { p_user: sup.id }), 'main_admin_only');
assert.deepEqual(await rpc(admin2, 'admin_begin_password_reset', { p_user: pl.id }), { ok: true });
await expectError(rpc(admin2, 'admin_begin_password_reset', { p_user: sup.id }), 'owner_only');
assert.deepEqual(await rpc(admin, 'admin_begin_password_reset', { p_user: sup.id }), { ok: true });
await rpc(admin, 'admin_update_user', { p_user: sup.id, p_role: 'player' });
await expectError(rpc(sup, 'admin_system_status'), 'forbidden');
ok('admin levels: only the owner makes or changes admins; support admins get no money lists, actions or settings, and reset no passwords');

// Admin sessions expire
await expectError(rpc(signedIn(admin, 13 * 3600), 'admin_system_status'), 'admin_reauth_required');
await expectError(rpc({ ...admin, claims: { amr: null } }, 'admin_system_status'), 'admin_reauth_required');
await rpc(signedIn(admin, 11 * 3600), 'admin_system_status');
await put('admin_security', { session_hours: 24 });
await rpc(signedIn(admin, 13 * 3600), 'admin_system_status');
await put('admin_security', { session_hours: 12 });
assert.equal(await rpc(admin, 'admin_guard'), true);
await expectError(rpc(signedIn(admin, 13 * 3600), 'admin_guard'), 'admin_reauth_required');
await expectError(rpc(pl, 'admin_guard'), 'forbidden');
assert.equal(await rpc(pl, 'player_guard'), pl.id);
await rpc(signedIn(pl, 30 * 86400), 'withdraw_state');
ok('admins must sign in again after admin_security.session_hours (the sign-in time in the token, not the device check)');

// Signing a player out everywhere
const sp = await fresh('Signed Out Player');
const spOld = signedIn(sp, 120);
assert.equal((await rpc(spOld, 'me')).id, sp.id);
const so = await rpc(admin, 'admin_sign_out_user', { p_user: sp.id });
assert.ok(so.sessions_ended === 0 && so.revoked_at);
au = await lastAudit();
assert.deepEqual([au.action, au.target_id], ['player.sign_out', sp.id]);
await expectError(rpc(spOld, 'me'), 'session_revoked');
await expectError(rpc(spOld, 'withdraw_state'), 'session_revoked');
await expectError(rpc(spOld, 'rb_play', { p_stake: 5, p_pick: 'red' }), 'session_revoked');
// Row Level Security (and so Realtime) refuses the signed-out token too.
await fund(sp, 10);
const rowsSeen = async (who, table) => (await as(db, who, `select user_id from public.${table}`)).length;
for (const table of ['wallets', 'wallet_transactions', 'live_user_signals']) {
  assert.equal(await rowsSeen(spOld, table), 0, `${table}: a signed-out token reads nothing`);
  assert.ok(await rowsSeen(sp, table) > 0, `${table}: a token from after the sign-out reads its rows`);
}
assert.deepEqual([(await as(db, spOld, `select id from public.profiles`)).length, (await as(db, sp, `select id from public.profiles`)).length], [0, 1]);
for (const table of ['deposits', 'withdrawals', 'investments', 'favorite_games']) {
  assert.equal((await as(db, spOld, `select user_id from public.${table}`)).length, 0, table);
}
await expectError(as(db, spOld, `insert into public.favorite_games (user_id, game) values ($1, 'aviator')`, [sp.id]), 'row-level security');
ok('a signed-out token reads none of the player\'s rows (profile, wallet, ledger, deposits, withdrawals, favourites, signals)');
assert.equal(await rpc(SERVICE, 'session_revoked', { p_user: sp.id, p_signed_in_at: nowSec() - 120 }), true);
assert.equal(await rpc(SERVICE, 'session_revoked', { p_user: sp.id, p_signed_in_at: nowSec() + 1 }), false);
assert.equal(await rpc(SERVICE, 'session_revoked', { p_user: pl.id, p_signed_in_at: nowSec() - 120 }), false);
await expectError(rpc(sp, 'session_revoked', { p_user: sp.id, p_signed_in_at: 1 }), 'permission denied');
const spNew = { ...sp, session: uuid() };
assert.equal((await rpc(spNew, 'me')).session_verified, false, 'signing in again works; the device check runs again');
assert.equal((await verify(spNew, { did: sp.did, fp: sp.fp, hw: sp.hw, ip: sp.ip, components: sp.components, session: spNew.session })).ok, true);
assert.equal((await rpc(spNew, 'me')).session_verified, true);
await expectError(rpc(admin, 'admin_sign_out_user', { p_user: admin.id }), 'cannot_sign_out_self');
// With Supabase Auth's sessions table (absent in this harness): signed-out sessions fail the device
// check and Bottle Flip, and a sign-out deletes them.
await q(`create table auth.sessions (id uuid primary key, user_id uuid not null, created_at timestamptz not null default now())`);
const authSession = uuid();
await q(`insert into auth.sessions (id, user_id) values ($1, $2)`, [authSession, sp.id]);
const spDevice = (session) => ({ did: sp.did, fp: sp.fp, hw: sp.hw, ip: sp.ip, components: sp.components, session });
assert.equal((await verify(sp, spDevice(authSession))).ok, true);
assert.equal((await verify(sp, spDevice(uuid()))).reason, 'session_revoked', 'a session Supabase Auth no longer has');
await expectError(flip(sp, spNew.session), 'session_revoked');
await q(`update auth.sessions set created_at = now() - interval '1 hour' where id = $1`, [authSession]);
assert.equal((await verify(sp, spDevice(authSession))).reason, 'session_revoked', 'a session from before the sign-out');
assert.equal((await rpc(admin, 'admin_sign_out_user', { p_user: sp.id })).sessions_ended, 1);
assert.equal(await count(`auth.sessions where user_id = $1`, [sp.id]), 0);
// When Row Level Security hides auth.sessions' rows from these functions (their owner can read
// the table but doesn't bypass RLS), a session is unknown: it counts as fine, nobody is locked
// out, and a sign-out deletes nothing it can't see.
const liveSession = uuid();
await q(`insert into auth.sessions (id, user_id) values ($1, $2)`, [liveSession, sp.id]);
await db.exec(`create role fn_owner nologin nobypassrls; grant usage on schema auth to fn_owner;
  grant select, delete on auth.sessions to fn_owner;
  grant execute on function public.signed_in_before_revoke(uuid, timestamptz) to fn_owner;
  alter function public.auth_session_revoked(uuid, uuid) owner to fn_owner;
  alter function public.end_auth_sessions(uuid) owner to fn_owner;
  alter table auth.sessions enable row level security;`);
try {
  assert.equal((await verify(sp, spDevice(liveSession))).ok, true, 'rows hidden by RLS: not refused');
  assert.equal((await as(db, SERVICE, `select public.auth_session_revoked($1, $2) as r`, [sp.id, uuid()]))[0].r, false);
  assert.equal((await rpc(admin, 'admin_sign_out_user', { p_user: sp.id })).sessions_ended, 0);
  assert.equal(await count(`auth.sessions where user_id = $1`, [sp.id]), 1);
} finally {
  await db.exec(`alter function public.auth_session_revoked(uuid, uuid) owner to current_user;
    alter function public.end_auth_sessions(uuid) owner to current_user;
    alter table auth.sessions disable row level security; drop owned by fn_owner; drop role fn_owner;`);
}
ok('auth.sessions hidden by Row Level Security counts as unknown: no lockout, nothing deleted');
await q(`drop table auth.sessions`);
await rpc(admin, 'admin_update_user', { p_user: sp.id, p_status: 'suspended' });
assert.ok((await rpc(admin, 'admin_user', { p_user: sp.id })).profile.sessions_revoked_at);
await rpc(admin, 'admin_update_user', { p_user: sp.id, p_status: 'active' });
ok('signing a player out everywhere (or suspending them) ends every session: me(), the API, the device check and Bottle Flip refuse it');

// Maintenance
const avNow = await rpc(pl, 'aviator_state');
await q(`update public.aviator_rounds set crash_point = 50, betting_opens_at = now() - interval '1 second', flight_starts_at = now() + interval '30 seconds',
  crash_at = now() + interval '90 seconds', ends_at = now() + interval '93 seconds' where id = $1`, [avNow.round.id]);
const plBet = await rpc(pl, 'aviator_bet', { p_slot: 0, p_amount: 5 });
const plBet2 = await rpc(pl, 'aviator_bet', { p_slot: 1, p_amount: 5 });
assert.deepEqual([plBet.bet.status, plBet2.bet.status], ['placed', 'placed']);
let sw = await rpc(admin, 'admin_set_switch', { p_switch: 'maintenance', p_on: true, p_message: 'Back at 6' });
assert.deepEqual(sw.maintenance, { enabled: true, message: 'Back at 6' });
await expectError(rpc(admin, 'admin_set_switch', { p_switch: 'lights', p_on: true }), 'invalid_switch');
await expectError(rpc(pl, 'rb_play', { p_stake: 5, p_pick: 'red' }), 'maintenance');
await expectError(rpc(pl, 'aviator_bet', { p_slot: 1, p_amount: 5 }), 'maintenance');
await expectError(rpc(pl, 'create_deposit', { p_method: 'mtn', p_amount: 60, p_payer_phone: '0559000001' }), 'maintenance');
await expectError(rpc(pl, 'player_guard'), 'maintenance');
await expectError(flip(pl), 'maintenance');
assert.equal((await rpc(pl, 'me')).id, pl.id, 'me() still answers');
await rpc(pl, 'aviator_cancel', { p_bet: plBet2.bet.id });
await rpc(pl, 'cancel_deposit', { p_deposit: plDep.id });
await q(`update public.aviator_rounds set flight_starts_at = now() - interval '2 seconds' where id = $1`, [avNow.round.id]);
assert.equal((await rpc(pl, 'aviator_cashout', { p_bet: plBet.bet.id })).bet.status, 'cashed');
await rpc(admin, 'rb_play', { p_stake: 5, p_pick: 'red' });
await flip(admin);
sw = await rpc(admin, 'admin_set_switch', { p_switch: 'maintenance', p_on: false });
assert.deepEqual(sw.maintenance, { enabled: false, message: 'Back at 6' }, 'the message stays when none is given');
await rpc(pl, 'rb_play', { p_stake: 5, p_pick: 'red' });
ok('maintenance: players are refused (Bottle Flip too) but can still cash out, cancel and get refunds; admins carry on');

// Pausing a game, holding one player's play
const aviatorTag = (await rpc(admin, 'admin_games_catalog')).find((g) => g.slug === 'aviator').tag;
await rpc(admin, 'admin_update_game', { p_slug: 'red-or-black', p_active: false });
await expectError(rpc(pl, 'rb_play', { p_stake: 5, p_pick: 'red' }), 'game_paused');
assert.deepEqual((await rpc(pl, 'games_catalog')).map((g) => [g.slug, g.active]),
  [['aviator', true], ['red-or-black', false], ['bottle-flip', true]]);
au = await lastAudit();
assert.deepEqual([au.actor, au.action, au.target_id], ['admin', 'game.update', 'red-or-black']);
const avP = await rpc(pl, 'aviator_state');
await q(`update public.aviator_rounds set crash_point = 50, betting_opens_at = now() - interval '1 second', flight_starts_at = now() + interval '30 seconds',
  crash_at = now() + interval '90 seconds', ends_at = now() + interval '93 seconds' where id = $1`, [avP.round.id]);
const keepBet = await rpc(pl, 'aviator_bet', { p_slot: 0, p_amount: 5 });
const dropBet = await rpc(pl, 'aviator_bet', { p_slot: 1, p_amount: 5 });
await rpc(admin, 'admin_update_game', { p_slug: 'aviator', p_active: false });
await rpc(pl, 'aviator_cancel', { p_bet: dropBet.bet.id });
await expectError(rpc(pl, 'aviator_bet', { p_slot: 1, p_amount: 5 }), 'game_paused');
await q(`update public.aviator_rounds set flight_starts_at = now() - interval '2 seconds' where id = $1`, [avP.round.id]);
assert.equal((await rpc(pl, 'aviator_cashout', { p_bet: keepBet.bet.id })).bet.status, 'cashed', 'a paused game still cashes out and cancels');
await rpc(admin, 'admin_update_game', { p_slug: 'bottle-flip', p_active: false });
await expectError(flip(pl), 'game_paused');
for (const slug of ['aviator', 'red-or-black', 'bottle-flip']) await rpc(admin, 'admin_update_game', { p_slug: slug, p_active: true });
await expectError(rpc(admin, 'admin_update_game', { p_slug: 'poker', p_active: true }), 'game_not_found');
const tagged = await rpc(admin, 'admin_update_game', { p_slug: 'aviator', p_tag: '', p_sort: 1 });
assert.deepEqual([tagged.tag, tagged.sort, tagged.active], ['', 1, true]);
await rpc(admin, 'admin_update_game', { p_slug: 'aviator', p_tag: aviatorTag });
assert.deepEqual(Object.keys((await rpc(admin, 'admin_games_catalog'))[0]).sort(),
  ['active', 'category', 'slug', 'sort', 'subtitle', 'tag', 'tag_style', 'title']);
const held = await rpc(admin, 'admin_set_player_hold', { p_user: pl.id, p_kind: 'play', p_hold: true, p_reason: 'Taking a break' });
assert.deepEqual(held, { id: pl.id, withdraw_hold: false, withdraw_hold_reason: null, play_hold: true, play_hold_reason: 'Taking a break' });
await expectError(rpc(pl, 'rb_play', { p_stake: 5, p_pick: 'red' }), 'play_held');
await expectError(rpc(pl, 'aviator_bet', { p_slot: 0, p_amount: 5 }), 'play_held');
await expectError(flip(pl), 'play_held');
await expectError(rpc(admin, 'admin_set_player_hold', { p_user: pl.id, p_kind: 'snooze', p_hold: true }), 'invalid_request');
await rpc(admin, 'admin_set_player_hold', { p_user: pl.id, p_kind: 'play', p_hold: false });
await rpc(pl, 'rb_play', { p_stake: 5, p_pick: 'red' });
ok('a paused game takes no new bets but still cashes out and cancels (it stays listed, inactive); one player\'s play can be held');

// Quick switches and the status card
const events0 = await count('public.device_events');
sw = await rpc(admin, 'admin_set_switch', { p_switch: 'signups', p_on: false, p_message: 'Full for today' });
assert.deepEqual(sw.signups, { open: false, message: 'Full for today' });
const [{ device_reserve_signup: closedSignup }] = await as(db, SERVICE, `select public.device_reserve_signup($1, $2, $3, $4, $5, $6)`,
  [[uuid()], sha(uuid()), sha(uuid()), '102.211.0.1', 'Mozilla/5.0 test', '{}']);
assert.deepEqual(closedSignup, { ok: false, reason: 'signups_paused' });
assert.equal(await count('public.device_events'), events0, 'a closed sign-up logs nothing');
await rpc(admin, 'admin_set_switch', { p_switch: 'signups', p_on: true });
sw = await rpc(admin, 'admin_set_switch', { p_switch: 'deposits_momo', p_on: false });
assert.equal(sw.deposits.momo, false);
await expectError(rpc(pl, 'create_deposit', { p_method: 'mtn', p_amount: 60, p_payer_phone: '0559000001' }), 'method_unavailable');
await rpc(admin, 'admin_set_switch', { p_switch: 'deposits_momo', p_on: true });
sw = await rpc(admin, 'admin_set_switch', { p_switch: 'withdrawals', p_on: false, p_message: 'Back on Monday' });
assert.deepEqual([sw.withdrawals.paused, sw.withdrawals.pause_message, sw.withdrawals.open_now, sw.withdrawals.next_open_at], [true, 'Back on Monday', true, null]);
await expectError(rpc(pl, 'request_withdrawal', { p_amount: 100 }), 'withdrawals_paused');
sw = await rpc(admin, 'admin_set_switch', { p_switch: 'withdrawals', p_on: true });
assert.equal(sw.withdrawals.paused, false);
assert.deepEqual(sw.games.map((g) => [g.slug, g.active]), [['aviator', true], ['red-or-black', true], ['bottle-flip', true]]);
assert.equal(typeof sw.live_players, 'number');
await expectError(rpc(pl, 'admin_set_switch', { p_switch: 'maintenance', p_on: true }), 'forbidden');
ok('quick switches: maintenance, sign-ups (refused without logging anything), MoMo or crypto deposits, withdrawals');

// Withdrawal rules, in order
const wp = await fresh('Rule Player');
await fund(wp, 2000);
const rules = (patch) => put('withdraw_rules', { ...wrDefault, ...patch });
const wreq = (amount) => rpc(wp, 'request_withdrawal', { p_amount: amount });
const wrules = async () => (await rpc(wp, 'withdraw_state')).rules;
const [{ dow }] = await q(`select extract(dow from now() at time zone 'Africa/Accra')::int as dow`);
await rules({ paused: true, pause_message: 'Bank holiday' });
await rpc(admin, 'admin_set_player_hold', { p_user: wp.id, p_kind: 'withdraw', p_hold: true, p_reason: 'Checking documents' });
await expectError(wreq(100), 'withdrawals_paused');
let wr = await wrules();
assert.deepEqual(Object.keys(wr).sort(), ['account_ok_at', 'cooldown_minutes', 'cooldown_until', 'daily_amount', 'daily_count', 'days',
  'deposit_wagering', 'end', 'held', 'held_reason', 'max_pending', 'method_enabled', 'min_account_age_hours', 'next_open_at',
  'pause_message', 'paused', 'payout_change_hold_hours', 'payout_ok_at', 'pending', 'start', 'today_amount', 'today_count']);
assert.deepEqual([wr.paused, wr.pause_message, wr.held, wr.held_reason, wr.days, wr.start, wr.end, wr.max_pending],
  [true, 'Bank holiday', true, 'Checking documents', [0, 1, 2, 3, 4, 5, 6], 0, 24, 3]);
await rules({ methods: { ...wrDefault.methods, mtn: false }, min_account_age_hours: 48 });
await expectError(wreq(100), 'withdrawals_held');
await rpc(admin, 'admin_set_player_hold', { p_user: wp.id, p_kind: 'withdraw', p_hold: false });
await put('withdraw_hours', { start: 0, end: 24, days: [(dow + 1) % 7] });
await expectError(wreq(100), 'payout_account_missing');
await rpc(wp, 'set_payout_account', { p_method: 'mtn', p_destination: '0559100001', p_name: 'Rule Player' });
await expectError(wreq(100), 'withdraw_method_paused');
assert.equal((await wrules()).method_enabled, false);
await rules({ min_account_age_hours: 48 });
await expectError(wreq(100), 'withdrawals_closed');
wr = await wrules();
const [{ tomorrow }] = await q(`select public.epoch_ms(((now() at time zone 'Africa/Accra')::date + 1)::timestamp at time zone 'Africa/Accra') as tomorrow`);
assert.deepEqual([wr.next_open_at, wr.days], [Number(tomorrow), [(dow + 1) % 7]]);
await put('withdraw_hours', { start: 0, end: 24 });
await expectError(wreq(100), 'account_too_new');
assert.ok((await wrules()).account_ok_at > Date.now() + 47 * 3600e3);
await q(`update public.profiles set created_at = now() - interval '49 hours' where id = $1`, [wp.id]);
wr = await wrules();
assert.deepEqual([wr.account_ok_at, wr.next_open_at, wr.payout_ok_at], [null, null, null]);
const w1 = await wreq(100);
assert.equal(w1.status, 'pending', 'a first payout account is never held');
await rpc(admin, 'admin_review_withdrawal', { p_withdrawal: w1.id, p_paid: true, p_payout_reference: 'MOMO-R1' });
await rpc(wp, 'set_payout_account', { p_method: 'mtn', p_destination: '0559100002', p_name: 'Rule Player' });
await expectError(wreq(10), 'payout_recently_changed');
wr = await wrules();
assert.ok(wr.payout_ok_at > Date.now() + 23 * 3600e3 && wr.payout_change_hold_hours === 24);
await q(`update public.profiles set payout_updated_at = now() - interval '25 hours' where id = $1`, [wp.id]);
assert.equal((await wrules()).payout_ok_at, null);
await put('withdraw_requires_deposit', true);
await expectError(wreq(10), 'amount_out_of_range');
await expectError(wreq(100), 'deposit_required');
await put('withdraw_requires_deposit', false);
const w2 = await wreq(100);
await rules({ max_pending: 1, cooldown_minutes: 1 });
await expectError(wreq(100), 'too_many_pending');
await rules({ cooldown_minutes: 1, daily_count: 2 });
await expectError(wreq(100), 'withdraw_cooldown');
assert.ok((await wrules()).cooldown_until > Date.now());
await q(`update public.withdrawals set created_at = now() - interval '2 minutes' where user_id = $1`, [wp.id]);
assert.equal((await wrules()).cooldown_until, null);
await expectError(wreq(100), 'daily_withdraw_count');
wr = await wrules();
assert.deepEqual([wr.today_count, wr.today_amount, wr.pending], [2, 200, 1]);
await rules({ daily_amount: 250 });
await expectError(wreq(100), 'daily_withdraw_amount');
await rpc(wp, 'cancel_withdrawal', { p_withdrawal: w2.id });
assert.deepEqual([(await wrules()).today_count], [1], 'cancelled requests do not count');
await q(`update public.withdrawals set created_at = now() - interval '1 day' where user_id = $1`, [wp.id]);
await rules({ daily_count: 1, daily_amount: 5000, cooldown_minutes: 60 });
await expectError(wreq(4000), 'insufficient_funds');
const wdep = await rpc(wp, 'create_deposit', { p_method: 'mtn', p_amount: 300, p_payer_phone: '0559100001' });
await q(`update public.deposits set status = 'completed' where id = $1`, [wdep.id]);
const lockedOf = async (who) => Number((await q(`select public.bonus_locked($1) as b`, [who.id]))[0].b);
assert.equal(await lockedOf(wp), 0);
await rules({ deposit_wagering: 2 });
// Deposits 300, of which 100 was already paid out: 200 x 2 to play through.
assert.equal(await lockedOf(wp), 400);
const wsx = await rpc(wp, 'withdraw_state');
assert.deepEqual([Number(wsx.bonus_locked), Number(wsx.withdrawable), wsx.rules.deposit_wagering], [400, 1800, 2]);
await expectError(wreq(1900), 'bonus_locked');
await rpc(wp, 'rb_play', { p_stake: 50, p_pick: 'red' });
assert.equal(await lockedOf(wp), 350);
await rules({});
assert.equal(await lockedOf(wp), 0);
const w3 = await wreq(100);
assert.deepEqual([w3.status, Number(w3.amount)], ['pending', 100]);
ok('withdrawal rules apply at once and in order: pause, hold, account, method, days, account age, payout change, amount, deposit, pending, cooldown, daily count and amount, balance, deposit play-through');

// Deposit play-through: buying a plan counts as playing, and deposits already paid back out
// don't count again.
const completedDeposit = async (who, amount, phone) => {
  const d = await rpc(who, 'create_deposit', { p_method: 'mtn', p_amount: amount, p_payer_phone: phone });
  await q(`update public.deposits set status = 'completed' where id = $1`, [d.id]);
};
const cheapPlan = (await q(`select id, price from public.investment_plans where status = 'open' order by price limit 1`))[0];
const investor = await fresh('Plan Investor');
await completedDeposit(investor, Number(cheapPlan.price), '0559100011');
await rpc(investor, 'plan_buy', { p_plan: cheapPlan.id });
await q(`select public.wallet_apply($1, 60, 'yield', 'plan income')`, [investor.id]);
await rules({ deposit_wagering: 1 });
let invState = await rpc(investor, 'withdraw_state');
assert.deepEqual([Number(invState.balance), Number(invState.bonus_locked), Number(invState.withdrawable)], [60, 0, 60]);
await rpc(investor, 'set_payout_account', { p_method: 'mtn', p_destination: '0559100011', p_name: 'Plan Investor' });
assert.equal((await rpc(investor, 'request_withdrawal', { p_amount: 60 })).status, 'pending', 'plan income can be withdrawn');
await rules({});
const oldPlayer = await fresh('Old Player');
await completedDeposit(oldPlayer, 1000, '0559100012');
await rpc(oldPlayer, 'set_payout_account', { p_method: 'mtn', p_destination: '0559100012', p_name: 'Old Player' });
const oldW = await rpc(oldPlayer, 'request_withdrawal', { p_amount: 1000 });
await rpc(admin, 'admin_review_withdrawal', { p_withdrawal: oldW.id, p_paid: true, p_payout_reference: 'MOMO-OLD' });
await rules({ deposit_wagering: 1 });
await completedDeposit(oldPlayer, 100, '0559100012');
await q(`select public.wallet_apply($1, -100, 'bet', 'red_or_black'), public.wallet_apply($1, 200, 'win', 'red_or_black')`, [oldPlayer.id]);
assert.equal(await lockedOf(oldPlayer), 0, 'the 1000 deposited and paid out before is not locked again');
await q(`select public.wallet_apply($1, -50, 'stake', 'pool'), public.wallet_apply($1, 50, 'stake_return', 'matured')`, [oldPlayer.id]);
await completedDeposit(oldPlayer, 100, '0559100012');
assert.equal(await lockedOf(oldPlayer), 100, 'a stake that came back is not play');
await rules({});
ok('deposit play-through counts plan purchases as play and leaves out deposits already paid back out');

// Automatic USDT payouts stop while withdrawals are paused (or in maintenance) and hold a held player's
await put('crypto_auto', { ...savedSettings.crypto_auto, networks: { ...savedSettings.crypto_auto.networks, TRC20: true } });
await rules({ paused: true });
assert.deepEqual(await rpc(SERVICE, 'crypto_payout_due', { p_network: 'TRC20' }), { due: false, reason: 'paused' });
await rules({});
await put('maintenance', { enabled: true, message: '' });
assert.equal((await rpc(SERVICE, 'crypto_payout_due', { p_network: 'TRC20' })).reason, 'paused');
await put('maintenance', { enabled: false, message: '' });
const [{ id: heldPayout }] = await q(`insert into public.withdrawals (reference, user_id, method, destination, amount, fee, net_amount, network,
    crypto_amount, crypto_fee, crypto_state, created_at, account_name)
  values ('WDR-HOLDTEST', $1, 'usdt_trc20', 'TQwcH969ZGzrDcZCPrFsGqLrwqoQM8caKY', 100, 0, 100, 'TRC20', 5, 2, 'queued', now() - interval '3 days', 'Rule Player')
  returning id`, [wp.id]);
await rpc(admin, 'admin_set_player_hold', { p_user: wp.id, p_kind: 'withdraw', p_hold: true });
await rpc(SERVICE, 'crypto_payout_due', { p_network: 'TRC20' });
assert.deepEqual((await q(`select crypto_state, crypto_hold from public.withdrawals where id = $1`, [heldPayout]))[0],
  { crypto_state: 'held', crypto_hold: 'withdraw_hold' });
await q(`delete from public.withdrawals where id = $1`, [heldPayout]);
await rpc(admin, 'admin_set_player_hold', { p_user: wp.id, p_kind: 'withdraw', p_hold: false });
await put('crypto_auto', savedSettings.crypto_auto);
ok('automatic USDT payouts stop while withdrawals are paused or in maintenance, and a held player\'s are held');

// MoMo: trusted senders, real transaction ids, a cap on automatic credits
const att = await fresh('Momo Attacker');
const victim = await fresh('Momo Victim');
const ad = await rpc(att, 'create_deposit', { p_method: 'mtn', p_amount: 77, p_payer_phone: '0559000099' });
let sms = await ingest({ p_sender: '+233241112222', p_body: mtnSms(77, '41230000001', 'KOFI BOAKYE', ad.pay_code),
  p_amount: 77, p_transaction_id: '41230000001', p_sender_name: 'KOFI BOAKYE' });
assert.deepEqual([sms.status, sms.deposit_id], ['ignored', null]);
assert.equal((await q(`select note from public.momo_sms where id = $1`, [sms.id]))[0].note, 'untrusted_sender');
sms = await ingest({ p_sender: 'NotMoMo', p_body: mtnSms(77, '41230000009', 'KOFI BOAKYE', ad.pay_code), p_amount: 77,
  p_transaction_id: '41230000009', p_sender_name: 'KOFI BOAKYE' });
assert.equal(sms.status, 'ignored');
assert.equal((await q(`select status from public.deposits where id = $1`, [ad.id]))[0].status, 'awaiting_payment');
for (const ref of ['Payment', '100.00', 'GHS', '12345', 'AB-1234']) {
  await expectError(rpc(att, 'submit_deposit_reference', { p_deposit: ad.id, p_tx_reference: ref, p_payer_name: 'Att Acker' }), 'invalid_reference');
}
await expectError(rpc(att, 'submit_deposit_reference', { p_deposit: ad.id, p_tx_reference: '41239999999' }), 'invalid_payer_name');
// A deposit submitted before these rules, with a word of the SMS as its "transaction id" and no name
await q(`update public.deposits set status = 'pending', tx_reference = 'Payment' where id = $1`, [ad.id]);
sms = await ingest({ p_body: mtnSms(77, '41230000002', 'ABENA MENSAH'), p_amount: 77, p_transaction_id: '41230000002', p_sender_name: 'ABENA MENSAH' });
assert.equal(sms.status, 'unmatched');
sms = await ingest({ p_body: `Payment received for GHS 77.00 from ABENA MENSAH. Ref 2.`, p_amount: 77, p_sender_name: 'ABENA MENSAH' });
assert.equal(sms.status, 'unmatched', 'a word of the SMS is no transaction id');
const vd = await rpc(victim, 'create_deposit', { p_method: 'mtn', p_amount: 77, p_payer_phone: '0559000098' });
await rpc(victim, 'submit_deposit_reference', { p_deposit: vd.id, p_tx_reference: '41230000004', p_payer_name: 'Momo Victim' });
sms = await ingest({ p_body: mtnSms(77, '41230000004', 'MOMO VICTIM'), p_amount: 77, p_transaction_id: '41230000004', p_sender_name: 'MOMO VICTIM' });
assert.deepEqual([sms.status, sms.deposit_id], ['matched', vd.id], 'a real transaction id with the payer\'s name still matches');
await put('momo_match', { ...savedSettings.momo_match, auto_max: 100 });
const bigD = await rpc(victim, 'create_deposit', { p_method: 'mtn', p_amount: 150, p_payer_phone: '0559000098' });
const vBal = Number((await rpc(victim, 'me')).balance);
sms = await ingest({ p_body: mtnSms(150, '41230000005', 'MOMO VICTIM', bigD.pay_code), p_amount: 150, p_transaction_id: '41230000005', p_sender_name: 'MOMO VICTIM' });
assert.deepEqual([sms.status, sms.deposit_id], ['matched', bigD.id]);
assert.equal((await q(`select status from public.deposits where id = $1`, [bigD.id]))[0].status, 'pending', 'above auto_max it waits for an admin');
assert.equal(Number((await rpc(victim, 'me')).balance), vBal);
await rpc(admin, 'admin_review_deposit', { p_deposit: bigD.id, p_approve: true });
assert.equal(Number((await rpc(victim, 'me')).balance), vBal + 150);
await put('momo_match', savedSettings.momo_match);
const trusted = await rpc(admin, 'admin_trust_sms_sender', { p_sender: 'NotMoMo' });
assert.ok(trusted.senders.includes('NotMoMo'));
assert.equal((await rpc(admin, 'admin_trust_sms_sender', { p_sender: ' notmomo ' })).senders.length, trusted.senders.length);
await expectError(rpc(admin, 'admin_trust_sms_sender', { p_sender: '+233241112222' }), 'invalid_request');
sms = await ingest({ p_sender: 'notMOMO', p_body: mtnSms(12, '41230000006', 'NOBODY'), p_amount: 12, p_transaction_id: '41230000006' });
assert.equal(sms.status, 'unmatched');
await rpc(att, 'create_deposit', { p_method: 'mtn', p_amount: 60, p_payer_phone: '0559000099' });
await rpc(att, 'create_deposit', { p_method: 'mtn', p_amount: 60, p_payer_phone: '0559000099' });
await expectError(rpc(att, 'create_deposit', { p_method: 'mtn', p_amount: 60, p_payer_phone: '0559000099' }), 'too_many_open_deposits');
ok('MoMo: SMS from untrusted senders never credit, a transaction id must be a real one with the payer\'s name, big payments wait for an admin');

// Promo codes: limited guesses
const pg = await fresh('Promo Guesser');
for (let i = 0; i < 10; i += 1) {
  assert.deepEqual(await rpc(pg, 'redeem_promo', { p_code: `GUESS${i}` }), { ok: false, error: 'invalid_code' });
}
await expectError(rpc(pg, 'redeem_promo', { p_code: 'WELCOME50' }), 'too_many_attempts');
await q(`update public.promo_attempts set at = now() - interval '61 minutes' where user_id = $1`, [pg.id]);
const won = await rpc(pg, 'redeem_promo', { p_code: 'WELCOME50' });
assert.deepEqual([won.ok, Number(won.reward)], [true, 50]);
await expectError(rpc(pg, 'redeem_promo', { p_code: 'WELCOME50' }), 'code_used');
assert.equal(await count(`public.promo_attempts where user_id = $1`, [pg.id]), 10);
const later = await rpc(admin, 'admin_save_promo', { p_code: 'later5', p_reward: 5, p_starts_at: new Date(Date.now() + 86400e3).toISOString() });
assert.ok(later.starts_at && later.code === 'LATER5');
assert.ok((await rpc(admin, 'admin_promos')).find((p) => p.code === 'LATER5').starts_at);
assert.deepEqual(await rpc(pg, 'redeem_promo', { p_code: 'LATER5' }), { ok: false, error: 'invalid_code' });
await expectError(rpc(admin, 'admin_save_promo', { p_code: 'BAD1', p_reward: 5, p_starts_at: '2030-01-02', p_expires_at: '2030-01-01' }), 'invalid_setting_value');
assert.deepEqual(await rpc(admin, 'admin_delete_promo', { p_code: 'LATER5' }), { deleted: true });
assert.deepEqual(await rpc(admin, 'admin_delete_promo', { p_code: 'WELCOME50' }), { deleted: false });
assert.equal((await q(`select active from public.promo_codes where code = 'WELCOME50'`))[0].active, false);
await expectError(rpc(admin, 'admin_delete_promo', { p_code: 'NOSUCH' }), 'invalid_code');
assert.equal(await count(`pg_proc where proname = 'admin_save_promo'`), 1, 'the old five-argument version is gone');
ok('promo codes: 10 wrong guesses an hour, a wrong code never says why; codes get start dates and can be deleted');

// Tasks, bonuses, payout accounts, devices, stale deposits
const tasks = await rpc(admin, 'admin_tasks');
assert.ok(tasks.metrics.includes('bf_wins') && tasks.icons.includes('task_alt') && tasks.tasks.some((t) => t.id === 'aviator'));
assert.equal(tasks.tasks.find((t) => t.id === 'rb-rounds').claims_total, 1);
const taskIn = { title: 'Flip 3 bottles', detail: 'Any stake', icon: 'sports_bar', reward: 2, goal: 3, metric: 'bf_flips' };
const nt = await rpc(admin, 'admin_save_task', { p_task: JSON.stringify(taskIn) });
assert.deepEqual([nt.id, nt.href, nt.active, nt.available, nt.claims_total], ['flip-3-bottles', '/games/bottle-flip', true, true, 0]);
assert.equal((await rpc(admin, 'admin_save_task', { p_task: JSON.stringify(taskIn) })).id, 'flip-3-bottles-2');
for (const bad of [{ icon: 'skull' }, { reward: 0 }, { goal: 1.5 }, { metric: 'logins' }, { href: 'https://evil.example' }, { href: '//evil.example' },
  { title: 'x' }, { id: 'Bad Id' }]) {
  await expectError(rpc(admin, 'admin_save_task', { p_task: JSON.stringify({ ...taskIn, ...bad }) }), 'invalid_task');
}
const nt2 = await rpc(admin, 'admin_save_task', { p_task: JSON.stringify({ ...nt, title: 'Flip 4 bottles', goal: 4 }) });
assert.deepEqual([nt2.id, nt2.goal, nt2.title], ['flip-3-bottles', 4, 'Flip 4 bottles']);
assert.deepEqual(await rpc(admin, 'admin_delete_task', { p_id: nt.id }), { deleted: true });
assert.deepEqual(await rpc(admin, 'admin_delete_task', { p_id: 'flip-3-bottles-2' }), { deleted: true });
assert.deepEqual(await rpc(admin, 'admin_delete_task', { p_id: 'rb-rounds' }), { deleted: false });
assert.equal((await q(`select active from public.daily_tasks where id = 'rb-rounds'`))[0].active, false);
await q(`update public.daily_tasks set active = true where id = 'rb-rounds'`);
await expectError(rpc(pl, 'admin_tasks'), 'forbidden');
await put('bonus_wagering', 1);
const bp = await fresh('Bonus Receiver');
await expectError(rpc(admin, 'admin_give_bonus', { p_user: bp.id, p_amount: 0, p_note: 'Sorry' }), 'amount_out_of_range');
await expectError(rpc(admin, 'admin_give_bonus', { p_user: bp.id, p_amount: 20, p_note: 'x' }), 'note_required');
assert.equal(Number((await rpc(admin, 'admin_give_bonus', { p_user: bp.id, p_amount: 20, p_note: 'Sorry for the wait' })).balance), 20);
assert.equal(await lockedOf(bp), 20, 'a bonus has to be played through');
assert.equal((await q(`select kind from public.wallet_transactions where user_id = $1`, [bp.id]))[0].kind, 'promo');
await put('bonus_wagering', 0);
await expectError(rpc(admin, 'admin_clear_payout_account', { p_user: wp.id }), 'withdrawal_pending');
await rpc(wp, 'cancel_withdrawal', { p_withdrawal: w3.id });
assert.deepEqual(await rpc(admin, 'admin_clear_payout_account', { p_user: wp.id }), { ok: true });
assert.equal((await rpc(wp, 'withdraw_state')).account, null);
const wpAdmin = await rpc(admin, 'admin_user', { p_user: wp.id });
assert.deepEqual([wpAdmin.profile.withdraw_hold, wpAdmin.profile.play_hold, wpAdmin.profile.is_owner, wpAdmin.profile.sessions_revoked_at],
  [false, false, false, null]);
assert.ok('withdraw_hold' in (await rpc(admin, 'admin_users', { p_search: 'Rule Player' })).users[0]);
await q(`insert into public.device_allow (key, note) values ('sig:test-allow', 'Shared family phone')`);
assert.ok((await rpc(admin, 'admin_device_allows')).some((x) => x.key === 'sig:test-allow' && x.note === 'Shared family phone'));
assert.deepEqual(await rpc(admin, 'admin_revoke_device_allow', { p_key: 'sig:test-allow' }), { removed: 1 });
assert.equal((await lastAudit()).action, 'device.allow_removed');
assert.ok((await rpc(admin, 'admin_release_devices', { p_user: sp.id })).released >= 1);
assert.equal(await count(`public.device_claims where user_id = $1`, [sp.id]), 0);
assert.equal((await lastAudit()).action, 'device.release');
await q(`update public.deposits set created_at = now() - interval '3 days' where user_id = $1 and status = 'awaiting_payment'`, [att.id]);
assert.deepEqual(await rpc(admin, 'admin_cancel_stale_deposits', { p_hours: 48 }), { cancelled: 2, hours: 48 });
await expectError(rpc(admin, 'admin_cancel_stale_deposits', { p_hours: 0 }), 'invalid_request');
// A deposit can still be paid (and its SMS matched) for momo_match.window_minutes (120): "older
// than 1 hour" is raised to 2 hours.
const latePayer = await fresh('Late Payer');
const lateDep = await rpc(latePayer, 'create_deposit', { p_method: 'mtn', p_amount: 80, p_payer_phone: '0559100013' });
await q(`update public.deposits set created_at = now() - interval '90 minutes' where id = $1`, [lateDep.id]);
assert.equal((await rpc(admin, 'admin_cancel_stale_deposits', { p_hours: 1 })).hours, 2);
assert.equal((await q(`select status from public.deposits where id = $1`, [lateDep.id]))[0].status, 'awaiting_payment');
await q(`update public.deposits set created_at = now() - interval '3 hours' where id = $1`, [lateDep.id]);
assert.ok((await rpc(admin, 'admin_cancel_stale_deposits', { p_hours: 1 })).cancelled >= 1);
assert.equal((await q(`select status from public.deposits where id = $1`, [lateDep.id]))[0].status, 'cancelled');
ok('admins edit daily tasks, give bonuses that must be played through, clear payout accounts, free devices and cancel stale deposits (never inside the SMS window)');

// Deleting a user who has money history
const gone = await fresh('Leaving Player');
const openPlan = (await q(`select id, price from public.investment_plans where status = 'open' order by price limit 1`))[0];
await fund(gone, 1000 + Number(openPlan.price));
await rpc(gone, 'set_payout_account', { p_method: 'mtn', p_destination: '0559200001', p_name: 'Leaving Player' });
await rpc(gone, 'request_withdrawal', { p_amount: 100 });
await rpc(gone, 'create_deposit', { p_method: 'mtn', p_amount: 60, p_payer_phone: '0559200001' });
await rpc(gone, 'plan_buy', { p_plan: openPlan.id });
await q(`delete from auth.users where id = $1`, [gone.id]);
assert.deepEqual(await Promise.all(['public.profiles where id = $1', 'public.deposits where user_id = $1', 'public.withdrawals where user_id = $1',
  'public.plan_orders where user_id = $1'].map((t) => count(t, [gone.id]))), [0, 0, 0, 0]);
ok('a user with deposits, withdrawals and plans can still be deleted');

// MoMo: an SMS without a transaction id can't be claimed with a phone number as its "id" (an
// airtime notice from a trusted sender id, or a payment whose id the reader didn't find).
const momoThief = await fresh('Airtime Seller');
const airDep = await rpc(momoThief, 'create_deposit', { p_method: 'mtn', p_amount: 50, p_payer_phone: '0244123456' });
sms = await ingest({ p_body: 'You have received GHS 50.00 airtime from 233244123456. Your new airtime balance is GHS 52.10.', p_amount: 50 });
assert.equal(sms.status, 'unmatched');
assert.equal((await rpc(momoThief, 'submit_deposit_reference', { p_deposit: airDep.id, p_tx_reference: '233244123456', p_payer_name: 'Any Name' })).status,
  'pending', 'an SMS without the payer\'s name');
const noIdSms = `000001184133762 Confirmed. You have received GHS37.50 from 233201112233 - AKUA DONKOR on 2026-12-17 at 10:16:20. Your Telecel Cash balance is GHS154.30. Reference: 1.`;
sms = await ingest({ p_sender: 'T-CASH', p_network: 'telecel', p_body: noIdSms, p_amount: 37.5, p_sender_name: 'AKUA DONKOR', p_sender_phone: '0201112233' });
assert.equal(sms.status, 'unmatched');
for (const ref of ['233201112233', '201112233']) {
  const d = await rpc(momoThief, 'create_deposit', { p_method: 'telecel', p_amount: 37.5, p_payer_phone: '0244123456' });
  assert.equal((await rpc(momoThief, 'submit_deposit_reference', { p_deposit: d.id, p_tx_reference: ref, p_payer_name: 'Akua' })).status, 'pending', ref);
}
assert.equal(Number((await rpc(momoThief, 'me')).balance), 0);
const akua = await fresh('Akua Donkor');
const akuaDep = await rpc(akua, 'create_deposit', { p_method: 'telecel', p_amount: 37.5, p_payer_phone: '0201112233' });
const akuaSub = await rpc(akua, 'submit_deposit_reference', { p_deposit: akuaDep.id, p_tx_reference: '000001184133762', p_payer_name: 'Akua Donkor' });
assert.deepEqual([akuaSub.status, akuaSub.match_rule], ['completed', 'transaction_id'], 'the real id found in the text still works');
ok('MoMo: an SMS without a transaction id is never claimed with a phone number as the id (airtime notices included)');

// MoMo rule 3 (cross-network, by name): one common name word, another phone number, or another
// open deposit of the same amount is never enough.
const crossIngest = (id, amount, name, phone, readPhone = true) => ingest({
  p_sender: 'T-CASH', p_network: 'telecel', p_amount: amount, p_transaction_id: id, p_sender_name: name, p_cross_network: true,
  p_sender_phone: readPhone ? `0${phone.slice(3)}` : null,
  p_body: `${id} Confirmed. You have received GHS${amount.toFixed(2)} from MTN MOBILE MONEY with transaction reference: Transfer From: ${phone}-${name} on 2026-12-17 at 21:28:33. Your Telecel Cash balance is GHS1,007.89. Ref: 1` });
const r3victim = await fresh('Kwaku Owusu Boakye');
const r3thief = await fresh('Thief Person');
const r3tdep = await rpc(r3thief, 'create_deposit', { p_method: 'telecel', p_amount: 100, p_payer_phone: '0559000200' });
await rpc(r3thief, 'submit_deposit_reference', { p_deposit: r3tdep.id, p_tx_reference: 'X-123456', p_payer_name: 'Boakye' });
const r3vdep = await rpc(r3victim, 'create_deposit', { p_method: 'telecel', p_amount: 100, p_payer_phone: '0531112299' });
sms = await crossIngest('0000011980470001', 100, 'KWAKU OWUSU BOAKYE', '233531112299');
assert.equal(sms.status, 'unmatched', 'one name word from another phone, and the payer\'s own deposit still open');
const r3v = await rpc(r3victim, 'submit_deposit_reference', { p_deposit: r3vdep.id, p_tx_reference: '0000011980470001', p_payer_name: 'Kwaku Owusu Boakye' });
assert.deepEqual([r3v.status, r3v.match_rule], ['completed', 'transaction_id']);
assert.equal((await q(`select status from public.deposits where id = $1`, [r3tdep.id]))[0].status, 'pending');
sms = await crossIngest('0000011980470002', 200, 'YAW OWUSU ANSAH', '233531112288');
const r3thief2 = await fresh('Thief Two');
for (const name of ['Owusu', 'Yaw Owusu Ansah']) {
  const d = await rpc(r3thief2, 'create_deposit', { p_method: 'telecel', p_amount: 200, p_payer_phone: '0559000201' });
  const sub = await rpc(r3thief2, 'submit_deposit_reference', { p_deposit: d.id, p_tx_reference: `REF-65432${name.length}`, p_payer_name: name });
  assert.equal(sub.status, 'pending', `${name}: one word, or the full name from another phone`);
}
const r3named = await fresh('Esi Mensah');
await rpc(r3named, 'create_deposit', { p_method: 'telecel', p_amount: 120, p_payer_phone: '0531112277' });
const r3thief3 = await fresh('Thief Three');
const t3dep = await rpc(r3thief3, 'create_deposit', { p_method: 'telecel', p_amount: 120, p_payer_phone: '0559000202' });
await rpc(r3thief3, 'submit_deposit_reference', { p_deposit: t3dep.id, p_tx_reference: 'REF-654329', p_payer_name: 'Esi Mensah' });
sms = await crossIngest('0000011980470003', 120, 'ESI MENSAH', '233531112277', false);
assert.equal(sms.status, 'unmatched', 'another open deposit of that amount (not named yet) could be the one paid');
const r3payer = await fresh('Ama Serwaa Boateng');
const r3okDep = await rpc(r3payer, 'create_deposit', { p_method: 'telecel', p_amount: 210, p_payer_phone: '0531112266' });
await rpc(r3payer, 'submit_deposit_reference', { p_deposit: r3okDep.id, p_tx_reference: 'MTN-990001', p_payer_name: 'Ama Serwaa Boateng' });
sms = await crossIngest('0000011980470004', 210, 'AMA SERWAA BOATENG', '233531112266');
assert.equal(sms.deposit_id, r3okDep.id, 'the full name from the payer\'s phone, the only deposit of that amount');
assert.equal((await q(`select match_rule from public.deposits where id = $1`, [r3okDep.id]))[0].match_rule, 'name');
ok('MoMo rule 3: a cross-network SMS needs the payer\'s full name and phone, and no other open deposit of that amount');

// An untrusted SMS can't be put back into matching (and is never matched automatically); an
// admin can still link it to a deposit on purpose.
const fakePayer = await fresh('Fake Payer');
const fdep = await rpc(fakePayer, 'create_deposit', { p_method: 'mtn', p_amount: 500, p_payer_phone: '0559000126' });
sms = await ingest({ p_sender: '0244999888', p_body: mtnSms(500, '71234567890', 'FAKE PAYER', fdep.pay_code), p_amount: 500,
  p_transaction_id: '71234567890', p_sender_name: 'FAKE PAYER' });
assert.equal(sms.status, 'ignored');
await expectError(rpc(admin, 'admin_set_sms_status', { p_sms: sms.id, p_status: 'unmatched' }), 'untrusted_sender');
const smsRow = async (id) => (await q(`select status, note, deposit_id from public.momo_sms where id = $1`, [id]))[0];
assert.deepEqual(await smsRow(sms.id), { status: 'ignored', note: 'untrusted_sender', deposit_id: null });
assert.equal((await rpc(admin, 'admin_set_sms_status', { p_sms: sms.id, p_status: 'ignored' })).note, 'untrusted_sender', 'an empty note keeps the old one');
await q(`update public.momo_sms set status = 'unmatched', note = null where id = $1`, [sms.id]);
assert.equal((await rpc(fakePayer, 'submit_deposit_reference', { p_deposit: fdep.id, p_tx_reference: '71234567890', p_payer_name: 'Fake Payer' })).status,
  'pending', 'an untrusted SMS put back by hand still matches nothing');
assert.equal(await rpc(SERVICE, 'momo_match_sms', { p_sms: sms.id }), null);
assert.equal(Number((await rpc(fakePayer, 'me')).balance), 0);
assert.equal((await rpc(admin, 'admin_match_sms', { p_sms: sms.id, p_deposit: fdep.id })).status, 'completed');
const laterDep = await rpc(fakePayer, 'create_deposit', { p_method: 'mtn', p_amount: 45, p_payer_phone: '0559000126' });
sms = await ingest({ p_sender: 'NewMoMo', p_body: mtnSms(45, '71234567891', 'FAKE PAYER', laterDep.pay_code), p_amount: 45,
  p_transaction_id: '71234567891', p_sender_name: 'FAKE PAYER' });
assert.equal(sms.status, 'ignored');
await rpc(admin, 'admin_trust_sms_sender', { p_sender: 'NewMoMo' });
const putBack = await rpc(admin, 'admin_set_sms_status', { p_sms: sms.id, p_status: 'unmatched' });
assert.deepEqual([putBack.status, putBack.note, putBack.deposit_id], ['matched', null, laterDep.id], 'once the sender is trusted it can go back');
ok('an SMS from an untrusted sender can\'t be put back into matching and never matches by itself; an admin can still link it');

// The placeholder sender 'unknown' (an SMS forwarded without its sender) is never trusted.
await expectError(rpc(admin, 'admin_trust_sms_sender', { p_sender: ' Unknown ' }), 'invalid_request');
const sendersNow = await setting('momo_senders');
await expectError(rpc(admin, 'admin_update_setting', { p_key: 'momo_senders', p_value: JSON.stringify([...sendersNow, 'UNKNOWN']) }), 'invalid_setting_value');
await put('momo_senders', [...sendersNow, 'unknown']);
const unknownDep = await rpc(fakePayer, 'create_deposit', { p_method: 'mtn', p_amount: 33, p_payer_phone: '0559000126' });
for (const [sender, id] of [['unknown', '71234567892'], [null, '71234567893']]) {
  sms = await ingest({ p_sender: sender, p_body: mtnSms(33, id, 'FAKE PAYER', unknownDep.pay_code), p_amount: 33, p_transaction_id: id, p_sender_name: 'FAKE PAYER' });
  assert.deepEqual([sms.status, (await q(`select sender, note from public.momo_sms where id = $1`, [sms.id]))[0]],
    ['ignored', { sender: 'unknown', note: 'untrusted_sender' }]);
}
assert.equal((await q(`select status from public.deposits where id = $1`, [unknownDep.id]))[0].status, 'awaiting_payment');
await put('momo_senders', sendersNow);
await rpc(fakePayer, 'cancel_deposit', { p_deposit: unknownDep.id });
const overviewNow = await rpc(admin, 'admin_overview');
assert.equal(overviewNow.untrusted_sms, await count(`public.momo_sms where status = 'ignored' and note = 'untrusted_sender' and created_at > now() - interval '7 days'`));
assert.ok(overviewNow.untrusted_sms >= 2);
ok('the sender "unknown" is never trusted, and the dashboard counts SMS set aside as untrusted');

// Parallel deposit requests can't all pass the open-deposit count: each takes the player's lock.
const lockPlayer = await fresh('Lock Player');
await db.exec('begin');
try {
  await db.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ role: 'authenticated', sub: lockPlayer.id,
    session_id: lockPlayer.session, amr: [{ method: 'password', timestamp: nowSec() }] })]);
  await db.query('set local role authenticated');
  await db.query(`select public.create_deposit('mtn', 60, '0559000302')`);
  await db.query('reset role');
  const [{ held: lockHeld }] = await q(`select exists (select 1 from pg_locks l, (select hashtextextended('deposit:' || $1, 0) as k) x
     where l.locktype = 'advisory' and l.objsubid = 1 and l.classid::text::bigint = (x.k >> 32) & 4294967295
       and l.objid::text::bigint = x.k & 4294967295) as held`, [lockPlayer.id]);
  assert.equal(lockHeld, true);
} finally {
  await db.exec('rollback');
}
ok('a deposit request takes the player\'s lock before counting their open deposits');

// Automatic USDT payouts: checked again when the server claims one (the admin may act while it
// prepares the payout); lifting a withdrawal hold puts the payout back in the queue.
await put('crypto_auto', { ...savedSettings.crypto_auto, networks: { ...savedSettings.crypto_auto.networks, TRC20: true } });
const cryptoPayee = await fresh('Crypto Payee');
await fund(cryptoPayee, 2000);
await rpc(cryptoPayee, 'set_payout_account', { p_method: 'usdt_trc20', p_destination: 'TQwcH969ZGzrDcZCPrFsGqLrwqoQM8caKY', p_name: 'Crypto Payee' });
const cw = await rpc(cryptoPayee, 'request_withdrawal', { p_amount: 500 });
assert.equal(cw.crypto_state, 'review');
await rpc(admin, 'admin_crypto_withdrawal', { p_withdrawal: cw.id, p_action: 'approve' });
const claim = () => rpc(SERVICE, 'crypto_payout_claim', { p_withdrawal: cw.id, p_txid: 'ab'.repeat(32), p_raw: '{}', p_from: 'THot' });
const cwRow = async () => (await q(`select crypto_state, crypto_hold from public.withdrawals where id = $1`, [cw.id]))[0];
await rules({ paused: true });
assert.equal(await claim(), false, 'withdrawals paused');
await rules({});
await put('maintenance', { enabled: true, message: '' });
assert.equal(await claim(), false, 'maintenance');
await put('maintenance', { enabled: false, message: '' });
assert.deepEqual(await cwRow(), { crypto_state: 'queued', crypto_hold: null });
await rpc(admin, 'admin_set_player_hold', { p_user: cryptoPayee.id, p_kind: 'withdraw', p_hold: true, p_reason: 'Checking documents' });
assert.equal(await claim(), false, 'the player was held');
assert.deepEqual(await cwRow(), { crypto_state: 'held', crypto_hold: 'withdraw_hold' });
await rpc(admin, 'admin_set_player_hold', { p_user: cryptoPayee.id, p_kind: 'withdraw', p_hold: false });
assert.deepEqual(await cwRow(), { crypto_state: 'queued', crypto_hold: null }, 'lifting the hold queues it again');
au = await lastAudit();
assert.deepEqual([au.action, au.target_id], ['withdrawal.requeued', cw.id]);
await rpc(admin, 'admin_update_user', { p_user: cryptoPayee.id, p_status: 'suspended' });
assert.equal(await claim(), false, 'the player was suspended');
assert.deepEqual(await cwRow(), { crypto_state: 'held', crypto_hold: 'The account is suspended' });
await rpc(admin, 'admin_update_user', { p_user: cryptoPayee.id, p_status: 'active' });
await rpc(admin, 'admin_crypto_withdrawal', { p_withdrawal: cw.id, p_action: 'approve' });
assert.equal(await claim(), true);
assert.equal((await cwRow()).crypto_state, 'sending');
await rpc(SERVICE, 'crypto_payout_result', { p_withdrawal: cw.id, p_result: 'paid' });
await put('crypto_auto', savedSettings.crypto_auto);
ok('a USDT payout is not claimed while withdrawals are paused or in maintenance, nor for a held or suspended player; a lifted hold re-queues it');

// The payout-account change hold: after a cancelled or rejected withdrawal too, and not for
// saving the same account again.
const hijacked = await fresh('Hijacked Player');
await fund(hijacked, 1000);
await rpc(hijacked, 'set_payout_account', { p_method: 'mtn', p_destination: '0559100021', p_name: 'Hijacked Player' });
const hjW = await rpc(hijacked, 'request_withdrawal', { p_amount: 300 });
await rpc(hijacked, 'cancel_withdrawal', { p_withdrawal: hjW.id });
await rpc(hijacked, 'set_payout_account', { p_method: 'mtn', p_destination: '0559100666', p_name: 'Thief Name' });
await expectError(rpc(hijacked, 'request_withdrawal', { p_amount: 1000 }), 'payout_recently_changed');
const rejectedP = await fresh('Rejected Player');
await fund(rejectedP, 500);
await rpc(rejectedP, 'set_payout_account', { p_method: 'mtn', p_destination: '0559100022', p_name: 'Rejected Player' });
const rjW = await rpc(rejectedP, 'request_withdrawal', { p_amount: 100 });
await rpc(admin, 'admin_review_withdrawal', { p_withdrawal: rjW.id, p_paid: false, p_note: 'Network down' });
await rpc(rejectedP, 'set_payout_account', { p_method: 'mtn', p_destination: '0559100667', p_name: 'Thief Name' });
await expectError(rpc(rejectedP, 'request_withdrawal', { p_amount: 300 }), 'payout_recently_changed');
await q(`update public.profiles set payout_updated_at = now() - interval '25 hours' where id = $1`, [hijacked.id]);
await rpc(hijacked, 'set_payout_account', { p_method: 'mtn', p_destination: '+233 55 910 0666', p_name: 'Thief Name K' });
assert.equal((await rpc(hijacked, 'withdraw_state')).rules.payout_ok_at, null, 'the same number saved again (a name fix)');
const bep = `0x${'ab'.repeat(20)}`;
await rpc(rejectedP, 'set_payout_account', { p_method: 'usdt_bep20', p_destination: bep, p_name: 'Rejected Player' });
const payoutAt = async (who) => (await q(`select payout_updated_at as at from public.profiles where id = $1`, [who.id]))[0].at;
const bepAt = await payoutAt(rejectedP);
await rpc(rejectedP, 'set_payout_account', { p_method: 'usdt_bep20', p_destination: `0x${'AB'.repeat(20)}`, p_name: 'Rejected Player' });
assert.deepEqual(await payoutAt(rejectedP), bepAt, 'a BNB Smart Chain address in other letter case is the same address');
ok('a changed payout account is held after any earlier withdrawal (cancelled or rejected too), but not when the same one is saved again');

// Live: private settings only signal admins; a referrer's team and a player's wallet screen hear
// about changes.
const priv0 = await topicRows('settings_private');
const pub0 = await topicRows('settings');
await rpc(admin, 'admin_update_setting', { p_key: 'admin_security', p_value: JSON.stringify({ session_hours: 12 }) });
assert.deepEqual([await topicRows('settings_private'), await topicRows('settings')], [priv0 + 1, pub0]);
assert.equal((await q(`select audience from public.live_topics where topic = 'settings_private' order by id desc limit 1`))[0].audience, 'admin');
assert.equal((await as(db, pl, `select count(*)::int as n from public.live_topics where topic = 'settings_private'`))[0].n, 0);
assert.ok((await as(db, admin, `select count(*)::int as n from public.live_topics where topic = 'settings_private'`))[0].n > 0);
const reasonRows = (who, reason) => count(`public.live_user_signals where user_id = $1 and reason = $2`, [who.id, reason]);
const leader = await fresh('Team Leader');
const tm0 = await reasonRows(leader, 'team');
const recruit = await fresh('Team Recruit', { ref: leader.code });
assert.equal(await reasonRows(leader, 'team'), tm0 + 1, 'a friend signs up with the code');
const recruitDep = await rpc(recruit, 'create_deposit', { p_method: 'mtn', p_amount: 60, p_payer_phone: '0559000301' });
assert.equal(await reasonRows(leader, 'team'), tm0 + 1, 'not for a deposit that isn\'t paid');
await q(`update public.deposits set status = 'completed' where id = $1`, [recruitDep.id]);
assert.equal(await reasonRows(leader, 'team'), tm0 + 2, 'the friend\'s deposit completes');
const wl0 = await reasonRows(pl, 'wallet');
await rpc(admin, 'admin_give_bonus', { p_user: pl.id, p_amount: 5, p_note: 'Thank you' });
await rpc(admin, 'admin_adjust_wallet', { p_user: pl.id, p_amount: -5, p_note: 'Bonus taken back' });
assert.equal(await reasonRows(pl, 'wallet'), wl0 + 2);
ok('private settings signal admins only (settings_private); a referrer hears about friends joining and paying; bonuses and adjustments signal the player');

// Admin > Players: the owner chip, holds the player sees, who may change whom, plans, tier and name.
const adminRows = (await rpc(admin, 'admin_users', { p_search: 'Admin' })).users;
assert.deepEqual([adminRows.find((u) => u.id === admin.id).is_owner, adminRows.find((u) => u.id === admin2.id).is_owner], [true, false]);
await rpc(admin, 'admin_set_player_hold', { p_user: pl.id, p_kind: 'play', p_hold: true, p_reason: 'Taking a break' });
let plMe = await rpc(pl, 'me');
assert.deepEqual([plMe.play_held, plMe.play_hold_reason], [true, 'Taking a break']);
await rpc(admin, 'admin_set_player_hold', { p_user: pl.id, p_kind: 'play', p_hold: false });
plMe = await rpc(pl, 'me');
assert.deepEqual([plMe.play_held, plMe.play_hold_reason], [false, null]);
const admin3 = await fresh('Third Admin');
await q(`update public.profiles set role = 'admin' where id = $1`, [admin3.id]);
assert.deepEqual([(await rpc(admin2, 'admin_user', { p_user: admin3.id })).can_manage, (await rpc(admin2, 'admin_user', { p_user: pl.id })).can_manage,
  (await rpc(admin, 'admin_user', { p_user: admin3.id })).can_manage], [false, true, true]);
const investorSeen = await rpc(admin, 'admin_user', { p_user: investor.id });
assert.deepEqual(Object.keys(investorSeen.orders[0]).sort(),
  ['created_at', 'daily_income', 'days', 'days_paid', 'id', 'next_income_at', 'plan_name', 'price', 'status']);
const [{ name: cheapName }] = await q(`select name from public.investment_plans where id = $1`, [cheapPlan.id]);
assert.deepEqual([investorSeen.orders.length, investorSeen.orders[0].plan_name, Number(investorSeen.orders[0].price), investorSeen.orders[0].status],
  [1, cheapName, Number(cheapPlan.price), 'active']);
assert.ok(Date.parse(investorSeen.orders[0].created_at) > 0 && Date.parse(investorSeen.orders[0].next_income_at) > 0);
assert.deepEqual(await rpc(admin, 'admin_set_player_tier', { p_user: pl.id, p_tier: 'Gold' }), { id: pl.id, tier: 'Gold' });
assert.equal((await rpc(pl, 'me')).tier, 'Gold');
au = await lastAudit();
assert.deepEqual([au.action, au.target_id, au.before.tier, au.after.tier], ['player.tier', pl.id, 'Bronze', 'Gold']);
await expectError(rpc(admin, 'admin_set_player_tier', { p_user: pl.id, p_tier: 'Mythic' }), 'invalid_request');
await expectError(rpc(admin, 'admin_set_player_tier', { p_user: uuid(), p_tier: 'Gold' }), 'user_not_found');
await expectError(rpc(admin2, 'admin_set_player_tier', { p_user: admin.id, p_tier: 'Gold' }), 'owner_only');
await expectError(rpc(pl, 'admin_set_player_tier', { p_user: pl.id, p_tier: 'Diamond' }), 'forbidden');
assert.deepEqual(await rpc(admin, 'admin_rename_player', { p_user: pl.id, p_name: '  Live   Player Two ' }), { id: pl.id, name: 'Live Player Two' });
au = await lastAudit();
assert.deepEqual([au.action, au.target_id, au.before.name, au.after.name], ['player.rename', pl.id, 'Live Player', 'Live Player Two']);
for (const bad of ['x', '12345', 'x'.repeat(61)]) {
  await expectError(rpc(admin, 'admin_rename_player', { p_user: pl.id, p_name: bad }), 'invalid_name');
}
await expectError(rpc(admin2, 'admin_rename_player', { p_user: admin.id, p_name: 'The Boss' }), 'owner_only');
await rpc(admin, 'admin_rename_player', { p_user: pl.id, p_name: 'Live Player' });
await rpc(admin, 'admin_set_player_tier', { p_user: pl.id, p_tier: 'Bronze' });
ok('admins see the owner in the list, who they may change, a player\'s plans, and set tiers and names (audited); players see a play hold');

// Games: title and tag colour.
const renamed = await rpc(admin, 'admin_update_game', { p_slug: 'bottle-flip', p_title: '  Bottle   Flip Pro ', p_tag_style: 'secondary' });
assert.deepEqual([renamed.title, renamed.tag_style, renamed.active], ['Bottle Flip Pro', 'secondary', true]);
assert.equal((await rpc(pl, 'games_catalog')).find((g) => g.slug === 'bottle-flip').title, 'Bottle Flip Pro');
au = await lastAudit();
assert.deepEqual([au.action, au.target_id, au.before.title, au.after.title], ['game.update', 'bottle-flip', 'Bottle Flip', 'Bottle Flip Pro']);
for (const bad of [{ p_title: 'B' }, { p_title: 'x'.repeat(41) }, { p_title: '' }, { p_tag_style: 'loud' }]) {
  await expectError(rpc(admin, 'admin_update_game', { p_slug: 'bottle-flip', ...bad }), 'invalid_setting_value');
}
await rpc(admin, 'admin_update_game', { p_slug: 'bottle-flip', p_title: 'Bottle Flip', p_tag_style: 'tertiary' });
assert.equal(await count(`pg_proc where proname = 'admin_update_game'`), 1, 'the old five-argument version is gone');
ok('admins rename a game and pick its tag colour');

// Setting a temporary password (step 1 in the database: allowed? then logged, never the password).
assert.deepEqual(await rpc(admin, 'admin_begin_password_reset', { p_user: pl.id }), { ok: true });
au = await lastAudit();
assert.deepEqual([au.action, au.target_type, au.target_id, au.admin_id, au.before, au.after], ['player.password_reset', 'player', pl.id, admin.id, null, null]);
await expectError(rpc(admin, 'admin_begin_password_reset', { p_user: admin.id }), 'cannot_change_self');
await expectError(rpc(admin2, 'admin_begin_password_reset', { p_user: admin.id }), 'owner_only');
await expectError(rpc(admin, 'admin_begin_password_reset', { p_user: uuid() }), 'user_not_found');
await expectError(rpc(pl, 'admin_begin_password_reset', { p_user: wp.id }), 'forbidden');
await expectError(as(db, ANON, `select public.admin_begin_password_reset($1)`, [pl.id]), 'permission denied');
ok('a temporary password can be started only by an admin allowed to change that account, and is logged');

// MoMo deposit accounts: any number of them, one in use at random per request.
const savedAccounts = await setting('momo_deposit_accounts');
const poolSay = (value) => rpc(admin, 'admin_update_setting', { p_key: 'momo_deposit_accounts', p_value: JSON.stringify(value) });
const acct = (network, number, name = 'XGAME Ltd', enabled = true) => ({ network, number, name, enabled });
for (const bad of [
  [acct('mtn', '024000000')], // 9 digits
  [acct('vodafone', '0200000001')],
  [acct('mtn', '0240000001'), acct('telecel', '0240000001')], // the same number twice
  [{ ...acct('mtn', '0240000001'), extra: 1 }],
  [{ network: 'mtn', number: '0240000001', enabled: true }], // no name
  [acct('mtn', '0240000001', 'x'.repeat(61))],
  { mtn: acct('mtn', '0240000001') },
  Array.from({ length: 31 }, (_, i) => acct('mtn', `02400${String(i).padStart(5, '0')}`)),
]) {
  await expectError(poolSay(bad), 'invalid_setting_value');
}
// Several numbers on one network are fine (only the same number twice is refused).
await poolSay([acct('mtn', '0240000011', 'XGAME MTN'), acct('telecel', '0200000012', 'XGAME Telecel'), acct('at', '0270000013', '', false),
  acct('mtn', '0540000014', 'XGAME MTN 2')]);
assert.equal((await rpc(ANON, 'get_public_settings')).momo_deposit_accounts, undefined, 'players never get the list');
assert.equal((await rpc(ANON, 'get_public_settings')).momo_accounts, undefined, 'nor the old numbers');
const poolPlayer = await fresh('Pool Payer');
const seen = new Map();
for (let i = 0; i < 36; i++) {
  const d = await rpc(poolPlayer, 'create_deposit', { p_method: 'momo', p_amount: 20 + i, p_payer_phone: '0559000777' });
  seen.set(d.pay_to, [d.method, d.pay_to_name]);
  await rpc(poolPlayer, 'cancel_deposit', { p_deposit: d.id });
}
assert.deepEqual(Object.fromEntries([...seen].sort()), { '0200000012': ['telecel', 'XGAME Telecel'], '0240000011': ['mtn', 'XGAME MTN'],
  '0540000014': ['mtn', 'XGAME MTN 2'] }, 'every account in use comes up, both MTN ones included, never the one switched off');
// Older app versions ask for a network: one of its accounts in use.
const byNet = await rpc(poolPlayer, 'create_deposit', { p_method: 'telecel', p_amount: 40, p_payer_phone: '0559000777' });
assert.deepEqual([byNet.method, byNet.pay_to], ['telecel', '0200000012']);
await rpc(poolPlayer, 'cancel_deposit', { p_deposit: byNet.id });
await expectError(rpc(poolPlayer, 'create_deposit', { p_method: 'at', p_amount: 40, p_payer_phone: '0559000777' }), 'method_unavailable');
await expectError(rpc(poolPlayer, 'create_deposit', { p_method: 'vodafone', p_amount: 40, p_payer_phone: '0559000777' }), 'invalid_method');
// A request keeps its account after the list changes.
const kept = await rpc(poolPlayer, 'create_deposit', { p_method: 'momo', p_amount: 41, p_payer_phone: '0559000777' });
await poolSay([acct('at', '0270000013', 'XGAME AT', false)]);
assert.equal((await q(`select pay_to from public.deposits where id = $1`, [kept.id]))[0].pay_to, kept.pay_to);
await rpc(poolPlayer, 'cancel_deposit', { p_deposit: kept.id });
await expectError(rpc(poolPlayer, 'create_deposit', { p_method: 'momo', p_amount: 40, p_payer_phone: '0559000777' }), 'method_unavailable');
await poolSay([]);
await expectError(rpc(poolPlayer, 'create_deposit', { p_method: 'momo', p_amount: 40, p_payer_phone: '0559000777' }), 'method_unavailable');
await put('momo_deposit_accounts', savedAccounts);
ok('MoMo deposits go to one account in use at random, from a list players never see; the list is checked');

// Who may call what
const anonCan = (await q(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute') order by 1`)).map((r) => r.proname);
assert.deepEqual(anonCan, ['get_public_settings', 'is_admin']);
const playerCan = (fn) => q(`select has_function_privilege('authenticated', p.oid, 'execute') as ok from pg_proc p
   join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`, [fn]).then((r) => r.every((x) => x.ok));
for (const fn of ['live_touch', 'live_touch_user', 'live_cleanup', 'acting_admin', 'audit_admin_change', 'session_revoked', 'crypto_open_due',
  'require_player_any', 'game_open', 'momo_sender_trusted', 'setting_valid', 'owner_id', 'plan_next_income', 'end_auth_sessions',
  'admin_level_of', 'require_money_admin', 'money_setting', 'mask_phone']) {
  assert.equal(await playerCan(fn), false, fn);
}
for (const fn of ['admin_guard', 'player_guard', 'admin_system_status', 'admin_set_switch', 'admin_audit_log', 'admin_tasks', 'admin_save_task',
  'admin_delete_task', 'admin_games_catalog', 'admin_update_game', 'admin_set_player_hold', 'admin_sign_out_user', 'admin_give_bonus',
  'admin_clear_payout_account', 'admin_device_allows', 'admin_revoke_device_allow', 'admin_release_devices', 'admin_cancel_stale_deposits',
  'admin_trust_sms_sender', 'admin_delete_promo', 'admin_save_promo', 'admin_live_bets', 'admin_money_guard', 'is_admin']) {
  assert.equal(await playerCan(fn), true, fn);
}
assert.equal(await rpc(SERVICE, 'crypto_open_due', { p_user: pl.id }), true);
const tablePriv = (await q(`select has_table_privilege('authenticated', 'public.admin_audit', 'select') a, has_table_privilege('authenticated', 'public.promo_attempts', 'select') p,
  has_table_privilege('authenticated', 'public.live_topics', 'select') t, has_table_privilege('authenticated', 'public.live_topics', 'insert') i`))[0];
assert.deepEqual(tablePriv, { a: false, p: false, t: true, i: false });
for (const [key, value] of Object.entries(savedSettings)) await put(key, value);
ok('the API roles reach only what they should: anon just get_public_settings and is_admin, players no helpers or signal writers');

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
// What the admin-control migration works out or fixes when it is pasted: the trusted SMS senders
// (from matched SMS), the owner (the oldest admin) and support contacts the stricter check refuses.
await q(`delete from public.app_settings where key in ('momo_senders', 'owner_id', 'momo_deposit_accounts')`);
// Check-in amounts still at the original defaults become +1 each day.
const rewardsBefore = await setting('check_in_rewards');
await put('check_in_rewards', [1, 2, 3, 5, 8, 10, 20]);
// The numbers as they were before the account list: public, one per network.
await q(`update public.app_settings set is_public = true, value = $1 where key = 'momo_accounts'`, [JSON.stringify({
  mtn: { number: '0240000000', name: 'XGAME' }, telecel: { number: '0200000000', name: 'XGAME', enabled: false }, at: { number: '', name: '' } })]);
await q(`insert into public.momo_sms (sender, body, status) values ('MyBankAlerts', 'paid 1', 'matched'), ('+233200000000', 'paid 2', 'matched')`);
await put('support_contacts', { whatsapp: '024-000-0000', telegram: 'ab', live_chat_url: 'http://chat.example', email: 'x@y.z' });
// SMS kept before senders were checked: a spoof from a phone number and one forwarded without its
// sender, both still waiting for a deposit, and a matched one from 'unknown' (never trusted).
await q(`insert into public.momo_sms (sender, body, status, amount) values ('+233555000111', 'spoof 1', 'unmatched', 200),
  ('unknown', 'no sender 1', 'unmatched', 50), ('unknown', 'paid 3', 'matched', null)`);
// A scheduler address saved before https was required.
await put('crypto_cron', { url: 'http://xgame.example.com', secret: 'b'.repeat(40) });
// Two plans running under the old 24-hour rule: one bought last night, one just now.
const oldRule = (await q(`select id from public.plan_orders where user_id = $1 and status = 'active'`, [odds.id]))[0].id;
await q(`update public.plan_orders set started_at = ${lastNight}, days_paid = 0, earned = 0, next_income_at = ${lastNight} + interval '1 day' where id = $1`, [oldRule]);
const today = (await q(`select id from public.plan_orders where user_id = $1 and status = 'active'`, [investor.id]))[0].id;
await q(`update public.plan_orders set started_at = now(), next_income_at = now() + interval '1 day' where id = $1`, [today]);
// A database this migration was never pasted into has no audit triggers yet.
await db.exec(`drop trigger audit_change on public.app_settings; drop trigger audit_change_update on public.app_settings;`);
for (const file of ['20261103180000_payments_admin.sql', '20261104120000_house_edge.sql', '20261107120000_plans_crowds_odds.sql', '20261108120000_crypto_auto.sql',
  '20261205120000_admin_control.sql', '20261218120000_activity_feed_numbers.sql', '20261219120000_plan_income_midnight.sql', '20261220120000_password_reset_admins.sql']) {
  await db.exec(readFileSync(new URL(`../migrations/${file}`, import.meta.url), 'utf8'));
}
assert.equal((await rpc(oldA, 'me')).session_verified, true);
assert.equal((await rpc(oldB, 'me')).session_verified, false);
lv2 = await verify(oldB, { did: oldB.did, fp: oldB.fp, hw: oldB.hw, ip: '41.70.0.2', components: iphone('chrome', oldPhone), session: oldB.session });
assert.equal(lv2.reason, 'device_taken');
ok('the payments migration runs twice safely, and links devices used by two older accounts to the first one');
assert.deepEqual((await rpc(admin, 'admin_settings')).find((s) => s.key === 'game_limits').value, JSON.parse(withOdds({})));
assert.deepEqual([Number((await rpc(odds, 'rb_state')).rate), (await rpc(admin, 'admin_plans')).length], [1.9, 2]);
assert.equal((await rpc(admin, 'players_now', {})).real, true);
assert.deepEqual([(await rpc(usdtPlayer, 'withdraw_state')).crypto.payout_hour, Number((await rpc(admin, 'admin_crypto_overview')).networks.TRC20.unswept)], [0, 0]);
ok('so do the later ones: game settings, plans, the crowd and USDT all survive');
await rpc(SERVICE, 'plan_settle_due');
const moved = await q(`select id, days_paid, next_income_at = date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' + interval '1 day' as midnight
  from public.plan_orders where id = any($1::uuid[])`, [[oldRule, today]]);
assert.deepEqual([oldRule, today].map((id) => moved.find((o) => o.id === id)).map((o) => [o.days_paid, o.midnight]), [[1, true], [0, true]]);
ok('plans already running move to midnight: last night\'s purchase is paid today\'s income at once, today\'s waits for 12am');
assert.deepEqual(await setting('momo_deposit_accounts'), [
  { network: 'mtn', number: '0240000000', name: 'XGAME', enabled: true },
  { network: 'telecel', number: '0200000000', name: 'XGAME', enabled: false },
], 'the account list starts with the numbers already set');
assert.equal((await q(`select is_public from public.app_settings where key = 'momo_accounts'`))[0].is_public, false);
assert.deepEqual(await setting('check_in_rewards'), [1, 2, 3, 4, 5, 6, 7], 'default check-in amounts become +1 each day');
// Amounts an admin set are kept when it is pasted again.
await put('check_in_rewards', [2, 4, 6]);
await db.exec(readFileSync(new URL('../migrations/20261205120000_admin_control.sql', import.meta.url), 'utf8'));
assert.deepEqual(await setting('check_in_rewards'), [2, 4, 6]);
await put('check_in_rewards', rewardsBefore);
assert.equal((await rpc(ANON, 'get_public_settings')).momo_accounts, undefined);
const sendersAgain = await setting('momo_senders');
assert.ok(['MyBankAlerts', 'MobileMoney', 'T-CASH'].every((x) => sendersAgain.includes(x)) && !sendersAgain.includes('+233200000000'));
assert.ok(['unknown', 'MTN', 'AT'].every((x) => !sendersAgain.includes(x)), 'no plain network ids, never unknown');
assert.deepEqual(await setting('support_contacts'), { whatsapp: '0240000000', telegram: 'https://t.me/ab', live_chat_url: 'https://chat.example' });
const pasteAudit = async (key) => (await q(`select * from public.admin_audit where target_id = $1 order by id desc limit 1`, [key]))[0];
const contactsAudit = await pasteAudit('support_contacts');
assert.deepEqual([contactsAudit.actor, contactsAudit.before.live_chat_url, contactsAudit.after.live_chat_url],
  ['sql', 'http://chat.example', 'https://chat.example'], 'the rewrite is in the audit log');
assert.equal((await setting('crypto_cron')).url, 'https://xgame.example.com');
const cronPasteAudit = await pasteAudit('crypto_cron');
assert.deepEqual([cronPasteAudit.actor, cronPasteAudit.before.url, cronPasteAudit.after.url, cronPasteAudit.after.secret],
  ['sql', 'http://xgame.example.com', 'https://xgame.example.com', '••••']);
assert.deepEqual(await q(`select sender, status, note from public.momo_sms where body in ('spoof 1', 'no sender 1') order by body`),
  [{ sender: 'unknown', status: 'ignored', note: 'untrusted_sender' }, { sender: '+233555000111', status: 'ignored', note: 'untrusted_sender' }]);
assert.equal(await setting('owner_id'), admin.id);
assert.deepEqual((await q(`select key from public.app_settings where key = any($1) order by key`, [['admin_security', 'announcement', 'faq',
  'maintenance', 'momo_senders', 'owner_id', 'signup_status', 'withdraw_rules']])).length, 8);
assert.equal(await legacyOpen(), 0);
assert.deepEqual((await q(`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and has_function_privilege('anon', p.oid, 'execute') order by 1`)).map((r) => r.proname), ['get_public_settings', 'is_admin']);
assert.equal(await count(`pg_proc where proname = 'admin_save_promo'`), 1);
assert.equal(await count(`pg_trigger where tgname = 'live_change' and tgrelid = 'public.app_settings'::regclass`), 1);
assert.deepEqual((await q(`select tablename from pg_publication_tables where pubname = 'supabase_realtime' order by 1`)).map((r) => r.tablename),
  ['live_topics', 'live_user_signals', 'wallets']);
await put('withdraw_rules', { ...wrDefault, paused: true });
await expectError(rpc(pl, 'request_withdrawal', { p_amount: 100 }), 'withdrawals_paused');
await put('withdraw_rules', wrDefault);
assert.ok('rules' in (await rpc(pl, 'withdraw_state')) && (await rpc(pl, 'games_catalog')).every((g) => 'active' in g));
assert.deepEqual(await rpc(pl, 'redeem_promo', { p_code: 'NOPE2' }), { ok: false, error: 'invalid_code' });
await expectError(rpc(signedIn(admin, 13 * 3600), 'admin_system_status'), 'admin_reauth_required');
const auditBefore = await audits();
await rpc(admin, 'admin_set_switch', { p_switch: 'signups', p_on: false });
await rpc(admin, 'admin_set_switch', { p_switch: 'signups', p_on: true });
assert.equal(await audits(), auditBefore + 2, 'switching changes are logged once each');
ok('and so does the admin-control one: rules, signals, audit, holds and grants survive, trusted senders are rebuilt, bad support contacts fixed');

// Ledger still matches every balance
const [{ bad: bad2 }] = await q(`
  select count(*)::int as bad from public.wallets w
   where w.balance <> coalesce((select sum(amount) from public.wallet_transactions t where t.user_id = w.user_id), 0)`);
assert.equal(bad2, 0);
ok('every wallet balance still equals the sum of its ledger');

console.log(`\nAll ${passed} checks passed.`);
