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
// Sign-up helper: what /api/auth/signup does with the service key.
async function signup({ name, phone, country = 'GH', did = uuid(), fp = sha(uuid()), hw = sha(uuid()), ip = '41.66.1.10', ref = null }) {
  const [{ device_reserve_signup: r }] = await as(db, SERVICE,
    `select public.device_reserve_signup($1, $2, $3, $4, $5, $6)`,
    [[did], fp, hw, ip, 'Mozilla/5.0 test', JSON.stringify({ test: true })]);
  if (!r.ok) return { blocked: r.reason };
  const id = uuid();
  await db.query(`insert into auth.users (id, email, phone) values ($1, $2, $3)`, [id, `${phone.slice(1)}@phone.apex.invalid`, phone]);
  const [{ complete_signup: c }] = await as(db, SERVICE,
    `select public.complete_signup($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [id, r.reservation, name, phone, country, 'Africa/Accra', ref, [did], fp, hw, ip, 'Mozilla/5.0 test', '{}']);
  const session = uuid();
  const [{ device_verify_session: v }] = await as(db, SERVICE,
    `select public.device_verify_session($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, session, [did], fp, hw, ip, 'Mozilla/5.0 test', '{}']);
  assert.equal(v.ok, true, 'fresh device verifies');
  return { id, session, did, fp, hw, ip, role: 'authenticated', code: c.referral_code };
}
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
  wins += play.won ? 1 : 0;
}
let after = Number((await rpc(ama, 'me')).balance);
assert.equal(after, before - 5 + wins * 2);
const rb = await rpc(ama, 'rb_state');
assert.equal(rb.deck_left, 47);
assert.equal(rb.recent.length, 5);
assert.equal(rb.stats.played, 5);
ok(`rounds settle on the server (${wins}/5 won), deck shrinks, stats tracked`);

// Deck: 52 unique cards, reshuffles when empty
const [{ cards }] = await q(`select cards from public.rb_decks where user_id = $1`, [ama.id]);
assert.equal(new Set(cards).size, 52);
await db.query(`update public.rb_decks set position = 52 where user_id = $1`, [ama.id]);
const play = await rpc(ama, 'rb_play', { p_stake: 1, p_pick: 'black' });
assert.equal(play.deck_left, 51);
ok('deck holds 52 distinct cards and reshuffles when empty');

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
before = Number((await rpc(ama, 'me')).balance);
res = await rpc(SERVICE, 'bottle_flip_settle', { p_user: ama.id, p_session: ama.session, p_stake: 2, p_won: true, p_detail: '{}' });
assert.equal(Number(res.balance), before + 2);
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

// Withdrawals
await expectError(rpc(p3, 'request_withdrawal', { p_method: 'mtn', p_destination: '0501234561', p_amount: 20 }), 'deposit_required');
await expectError(rpc(ama, 'request_withdrawal', { p_method: 'mtn', p_destination: '12345', p_amount: 50 }), 'invalid_destination');
await expectError(rpc(ama, 'request_withdrawal', { p_method: 'mtn', p_destination: '0241234567', p_amount: 10 }), 'amount_out_of_range');
before = Number((await rpc(ama, 'me')).balance);
let wd = await rpc(ama, 'request_withdrawal', { p_method: 'mtn', p_destination: '024 123 4567', p_amount: 100 });
assert.equal(Number(wd.fee), 1);
assert.equal(Number(wd.net_amount), 99);
assert.equal(Number(wd.balance), before - 100);
wd = await rpc(ama, 'cancel_withdrawal', { p_withdrawal: wd.id });
assert.equal(Number(wd.balance), before);
const wd2 = await rpc(ama, 'request_withdrawal', { p_method: 'usdt_trc20', p_destination: 'TYD3v7Nk9vLQ9R4qWp7sVfXp6jFwR2tM1a', p_amount: 50 });
await rpc(admin, 'admin_review_withdrawal', { p_withdrawal: wd2.id, p_paid: false, p_note: 'Wrong address' });
assert.equal(Number((await rpc(ama, 'me')).balance), before);
const wd3 = await rpc(ama, 'request_withdrawal', { p_method: 'mtn', p_destination: '0241234567', p_amount: 30 });
await rpc(admin, 'admin_review_withdrawal', { p_withdrawal: wd3.id, p_paid: true, p_payout_reference: 'MOMO-1' });
assert.equal(Number((await rpc(ama, 'me')).balance), before - 30);
await expectError(db.query(`update public.withdrawals set status = 'rejected' where id = $1`, [wd3.id]), 'withdrawal_finalized');
ok('withdrawals hold funds, refund on cancel/reject, and lock once paid');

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

// Crash-point distribution sanity: ~2% instant crashes, median ~2x
const [{ instant, median }] = await q(`
  with s as (select public.aviator_crash_point() as c from generate_series(1, 20000))
  select avg((c = 1)::int)::float as instant, percentile_cont(0.5) within group (order by c) as median from s`);
// Rounding down to cents: P(1.00x) = 1 - 0.99 / 1.01 ≈ 1.98%.
assert.ok(instant > 0.015 && instant < 0.025, `instant ${instant}`);
assert.ok(median > 1.85 && median < 2.15, `median ${median}`);
ok(`crash points: ${(instant * 100).toFixed(2)}% instant, median ${Number(median).toFixed(2)}x`);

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

console.log(`\nAll ${passed} checks passed.`);
