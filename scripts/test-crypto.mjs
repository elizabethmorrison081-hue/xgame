// Automatic USDT: the server code (src/lib/server/crypto) against the real migrations in an
// in-process Postgres and a simulated blockchain. Run with `npm run test:crypto`.
// `npm run test:crypto -- --live` also reads the real TRON and BNB Smart Chain networks (no
// transaction is ever sent).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { HDNodeWallet, JsonRpcProvider, Transaction, Wallet, dataSlice, getAddress, id } from 'ethers';
import { TronWeb, Trx } from 'tronweb';
import { as, createDb } from '../supabase/tests/harness.mjs';
import { openAddresses, scanUser, tick } from '../src/lib/server/crypto/engine.ts';
import { BroadcastRejected } from '../src/lib/server/crypto/types.ts';
import { fromMicro, toMicro } from '../src/lib/server/crypto/units.ts';
import { tronAddress, walletsFrom } from '../src/lib/server/crypto/wallets.ts';
import { checkTronGridKey, checkTrxTransfer, checkUsdtTransfer, createTron, TRON_USDT, transferData } from '../src/lib/server/crypto/tron.ts';
import { BSC_USDT, DEFAULT_BSC_LOGS_RPC, createBsc } from '../src/lib/server/crypto/bsc.ts';

let passed = 0;
const ok = (name) => {
  passed++;
  console.log('  ✓', name);
};
const LIVE = process.argv.includes('--live');
// The BIP-39 test phrase (24 words). Never use it for real money.
const PHRASE = `${'abandon '.repeat(23)}art`;
const OTHER = `${'zoo '.repeat(23)}vote`;
const hex = (n = 32) => crypto.randomBytes(n).toString('hex');

console.log('Units and keys');
assert.equal(toMicro('12.3456789'), 12345678n);
assert.equal(toMicro(0.1), 100000n);
assert.equal(fromMicro(12345678n), '12.345678');
assert.equal(fromMicro(5n), '0.000005');
assert.throws(() => toMicro('1e5'));
ok('USDT amounts convert to 6-decimal integers and back, dropping (never rounding up) extra decimals');

const w = walletsFrom(PHRASE);
assert.equal(w.deposit('TRC20', 1).address, TronWeb.fromMnemonic(PHRASE, "m/44'/195'/0'/0/1").address);
assert.equal(w.deposit('BEP20', 1).address, HDNodeWallet.fromPhrase(PHRASE, undefined, "m/44'/60'/0'/0/1").address);
assert.equal(w.hot('TRC20').address, TronWeb.fromMnemonic(PHRASE, "m/44'/195'/1'/0/0").address);
assert.equal(w.hot('BEP20').address, HDNodeWallet.fromPhrase(PHRASE, undefined, "m/44'/60'/1'/0/0").address);
assert.notEqual(w.deposit('TRC20', 2).address, w.deposit('TRC20', 1).address);
assert.equal(new Wallet(`0x${w.deposit('BEP20', 7).privateKey}`).address, w.deposit('BEP20', 7).address);
assert.equal(TronWeb.address.fromPrivateKey(w.deposit('TRC20', 7).privateKey), w.deposit('TRC20', 7).address);
assert.equal(walletsFrom(` ${PHRASE.toUpperCase()} `).hot('BEP20').address, w.hot('BEP20').address);
assert.throws(() => w.deposit('TRC20', 0));
assert.throws(() => walletsFrom('not a valid phrase'));
ok('player n gets m/44\'/195\'/0\'/0/n and m/44\'/60\'/0\'/0/n, the payout wallet account 1 (as wallet apps derive them)');

const to = tronAddress(Wallet.createRandom().address);
assert.equal(transferData(to, 1_500_000n).length, 8 + 64 + 64);
const owner = w.hot('TRC20').address;
const good = {
  txID: hex(),
  raw_data: { fee_limit: 60_000_000, contract: [{ type: 'TriggerSmartContract', parameter: { value: {
    owner_address: TronWeb.address.toHex(owner), contract_address: TronWeb.address.toHex(TRON_USDT), data: transferData(to, 1_500_000n) } } }] },
};
checkUsdtTransfer(good, owner, to, 1_500_000n);
const tampered = (patch) => JSON.parse(JSON.stringify(good), (k, v) => (k in patch ? patch[k] : v));
for (const bad of [
  tampered({ data: transferData(tronAddress(Wallet.createRandom().address), 1_500_000n) }),
  tampered({ data: transferData(to, 15_000_000n) }),
  tampered({ contract_address: TronWeb.address.toHex(to) }),
  tampered({ owner_address: TronWeb.address.toHex(to) }),
  tampered({ type: 'TransferContract' }),
  tampered({ fee_limit: 1_000_000_000 }),
  tampered({ fee_limit: undefined }),
  { ...good, raw_data: { ...good.raw_data, contract: [...good.raw_data.contract, ...good.raw_data.contract] } },
]) {
  assert.throws(() => checkUsdtTransfer(bad, owner, to, 1_500_000n), /different transaction/);
}
const trx = { txID: hex(), raw_data: { contract: [{ type: 'TransferContract', parameter: { value: {
  owner_address: TronWeb.address.toHex(owner), to_address: TronWeb.address.toHex(to), amount: 13_000_000 } } }] } };
checkTrxTransfer(trx, owner, to, 13_000_000n);
assert.throws(() => checkTrxTransfer(trx, owner, to, 130_000_000n));
ok('a TRON transaction built by the node is refused unless it is exactly the transfer asked for, burning at most 100 TRX');

const tron = createTron();
const bsc = createBsc();
assert.equal(tron.normalize(TRON_USDT), TRON_USDT);
assert.equal(tron.normalize('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6u'), null);
assert.equal(bsc.normalize(BSC_USDT.toLowerCase()), BSC_USDT);
assert.equal(bsc.normalize('0x55d398326f99059fF775485246999027B3197956'), null, 'a mixed-case address with a bad checksum');
assert.equal(bsc.normalize(`0x${'0'.repeat(40)}`), null);
ok('addresses are checked on both networks (TRON checksum, BNB Smart Chain EIP-55 when mixed case)');

// ---------------------------------------------------------------------------------------------
// A simulated chain: balances, signed transactions that land when looked at, incoming transfers.
function fakeChain(network, { fee, topUpFee }) {
  const usdt = new Map();
  const gas = new Map();
  const txs = new Map();
  const incoming = [];
  let block = 5_000;
  const control = { broadcast: null, sent: [] };
  const get = (m, a) => m.get(a) ?? 0n;
  const land = (t) => {
    const r = JSON.parse(t.raw);
    const amount = BigInt(r.amount);
    if (r.kind === 'usdt') {
      if (get(usdt, r.from) >= amount && get(gas, r.from) >= fee) {
        usdt.set(r.from, get(usdt, r.from) - amount);
        usdt.set(r.to, get(usdt, r.to) + amount);
        gas.set(r.from, get(gas, r.from) - fee);
        t.state = 'success';
      } else t.state = 'failed';
    } else if (get(gas, r.from) >= amount + topUpFee) {
      gas.set(r.from, get(gas, r.from) - amount - topUpFee);
      gas.set(r.to, get(gas, r.to) + amount);
      t.state = 'success';
    } else t.state = 'failed';
  };
  const prepare = (kind, keys, dest, amount) => {
    const txid = network === 'BEP20' ? `0x${hex()}` : hex();
    const expiresAt = Date.now() + 60_000;
    const raw = JSON.stringify({ kind, from: keys.address, to: dest, amount: amount.toString(), exp: expiresAt });
    txs.set(txid, { state: 'signed', raw });
    return { txid, raw, expiresAt };
  };
  const chain = {
    network,
    sequential: network === 'BEP20',
    replaceDead: network === 'TRC20',
    normalize: network === 'TRC20' ? (a) => (TronWeb.isAddress(a) && a.startsWith('T') ? a : null) : (a) => {
      try { return getAddress(a); } catch { return null; }
    },
    usdtBalance: async (a) => get(usdt, a),
    gasBalance: async (a) => get(gas, a),
    usdtFee: async () => fee,
    gasTransferFee: async () => topUpFee,
    prepareUsdt: async (keys, dest, amount) => prepare('usdt', keys, dest, amount),
    prepareGas: async (keys, dest, amount) => prepare('gas', keys, dest, amount),
    async broadcast({ txid, raw }) {
      const mode = control.broadcast?.(txid);
      if (mode === 'reject') throw new BroadcastRejected('REFUSED: test');
      if (mode === 'lost') throw new Error('timeout');
      if (!txs.has(txid)) txs.set(txid, { state: 'signed', raw });
      const t = txs.get(txid);
      if (t.state === 'signed') {
        t.state = 'pending';
        control.sent.push(txid);
      }
    },
    async status(txid, raw) {
      const t = txs.get(txid);
      if (!t || t.state === 'signed') {
        const exp = JSON.parse(raw ?? t?.raw ?? '{}').exp;
        return exp && Date.now() > exp + 10 * 60_000 ? 'dead' : 'missing';
      }
      if (t.state === 'pending') land(t);
      return t.state;
    },
    startCursor: async () => (network === 'BEP20' ? block : null),
    async scan(targets) {
      const transfers = [];
      const cursors = {};
      for (const target of targets) {
        // TRON reads by time, from 10 minutes before the cursor (so it sees some transfers again);
        // BNB Smart Chain by block.
        const fresh = network === 'TRC20'
          ? (i) => i.time >= (target.cursor ?? Date.now() - 3_600_000) - 600_000
          : (i) => i.block > (target.cursor ?? 0);
        for (const i of incoming) if (i.to === target.address && fresh(i)) transfers.push({ ...i, block: network === 'TRC20' ? null : i.block });
        cursors[target.address] = network === 'TRC20' ? Date.now() : block;
      }
      return { transfers, cursors };
    },
    explorer: (t) => t,
  };
  const sim = {
    deposit(dest, amount) {
      const micro = toMicro(amount);
      usdt.set(dest, get(usdt, dest) + micro);
      incoming.push({ txid: network === 'BEP20' ? `0x${hex()}` : hex(), idx: 0, to: dest, from: null, micro, block: ++block, time: Date.now() });
    },
    setGas: (a, v) => gas.set(a, v),
    setUsdt: (a, v) => usdt.set(a, v),
    usdt: (a) => get(usdt, a),
    expire(txid) {
      const t = txs.get(txid);
      const r = JSON.parse(t.raw);
      r.exp = Date.now() - 20 * 60_000;
      t.raw = JSON.stringify(r);
      return t.raw;
    },
    control,
  };
  return { chain, sim };
}

console.log('\nThe jobs, against the migrations and a simulated chain');
const db = await createDb();
const SERVICE = { role: 'service_role' };
const call = async (who, fn, args = {}) => {
  const keys = Object.keys(args);
  const [{ r }] = await as(db, who, `select public.${fn}(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) as r`, keys.map((k) => args[k]));
  return r;
};
const q = async (sql, params) => (await db.query(sql, params)).rows;
async function signup(name, phone, ip) {
  const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
  const did = crypto.randomUUID();
  const [fp, hw] = [sha(crypto.randomUUID()), sha(crypto.randomUUID())];
  const [{ device_reserve_signup: r }] = await as(db, SERVICE, `select public.device_reserve_signup($1, $2, $3, $4, $5, $6)`, [[did], fp, hw, ip, 'test', '{}']);
  const id = crypto.randomUUID();
  await db.query(`insert into auth.users (id, email, phone) values ($1, $2, $3)`, [id, `${phone.slice(1)}@phone.apex.invalid`, phone]);
  await as(db, SERVICE, `select public.complete_signup($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [id, r.reservation, name, phone, 'GH', 'Africa/Accra', null, [did], fp, hw, ip, 'test', '{}']);
  const session = crypto.randomUUID();
  await as(db, SERVICE, `select public.device_verify_session($1, $2, $3, $4, $5, $6, $7, $8)`, [id, session, [did], fp, hw, ip, 'test', '{}']);
  return { id, session, role: 'authenticated' };
}
const balanceOf = async (u) => Number((await call(u, 'me')).balance);
// The jobs look at an address at most once a minute; the test runs faster than that.
const minuteLater = () => db.query(`update public.deposit_addresses set next_scan_at = now() - interval '1 second', last_scanned_at = now() - interval '1 minute'`);

const fx = 14.6;
const T = fakeChain('TRC20', { fee: 13_000_000n, topUpFee: 1_400_000n });
const B = fakeChain('BEP20', { fee: 6_000_000_000_000n, topUpFee: 1_000_000_000_000n });
const dbAdapter = { rpc: (fn, args) => call(SERVICE, fn, args) };
const engine = (over = {}) => ({
  db: dbAdapter,
  chains: { TRC20: T.chain, BEP20: B.chain },
  wallets: w,
  cold: { TRC20: tronAddress(Wallet.createRandom().address), BEP20: Wallet.createRandom().address },
  limits: { maxPayout: toMicro(500), dailyPayout: toMicro(1000), hotTarget: toMicro(200) },
  deadline: Date.now() + 60_000,
  sleep: async () => {},
  ...over,
});
const E = engine();
await db.query(`update public.app_settings set value = jsonb_set(value, '{payout_hour}', '0') where key = 'crypto_auto'`);
await db.query(`update public.app_settings set value = jsonb_set(value, '{networks}', '{"TRC20": true, "BEP20": true}') where key = 'crypto_auto'`);
await db.query(`update public.app_settings set value = '{"start": 0, "end": 24}' where key = 'withdraw_hours'`);

const dep = await signup('Ama Depositor', '+233245590001', '41.80.0.1');
const addr = await openAddresses(E, dep.id);
assert.deepEqual(addr, { TRC20: w.deposit('TRC20', 1).address, BEP20: w.deposit('BEP20', 1).address });
assert.deepEqual(await openAddresses(E, dep.id), addr);
ok('a player\'s deposit addresses come from the seed and stay the same');

T.sim.deposit(addr.TRC20, 25);
B.sim.deposit(addr.BEP20, 3);
let report = await tick(E);
assert.equal(report.ok, true, JSON.stringify(report));
assert.equal(await balanceOf(dep), 25 * fx);
assert.equal(Number((await q(`select coalesce(sum(amount), 0) as s from public.crypto_transfers where status = 'pending'`))[0].s), 3);
B.sim.deposit(addr.BEP20, 8);
// The run just looked at these addresses; a player's screen may look again 10 seconds later.
await db.query(`update public.deposit_addresses set last_scanned_at = now() - interval '11 seconds'`);
await scanUser(engine(), dep.id, ['TRC20', 'BEP20']);
assert.equal(await balanceOf(dep), (25 + 11) * fx);
ok('deposits are credited once confirmed: 25 USDT at once, 3 + 8 USDT once they reach the 10 USDT minimum');

// Collecting waits until an address holds 50 USDT (the default): BEP-20's 11 USDT stays put...
const hotB = w.hot('BEP20').address;
const hotT = w.hot('TRC20').address;
B.sim.setGas(hotB, 10n ** 17n);
T.sim.setGas(hotT, 200_000_000n);
await tick(engine());
assert.equal((await q(`select count(*)::int as n from public.crypto_sweeps`))[0].n, 0, 'nothing is moved below 50 USDT');
// ...unless the admin lowers it (2 here): the fee goes to the address first, then the USDT moves.
await db.query(`update public.app_settings set value = jsonb_set(value, '{sweep_min,BEP20}', '2') where key = 'crypto_rules'`);
await tick(engine());
let [sweep] = await q(`select state, dest_kind, amount::float as amount from public.crypto_sweeps where network = 'BEP20'`);
assert.deepEqual(sweep, { state: 'funding', dest_kind: 'hot', amount: 11 });
await tick(engine());
[sweep] = await q(`select state from public.crypto_sweeps where network = 'BEP20'`);
assert.equal(sweep.state, 'sending');
await tick(engine());
[sweep] = await q(`select state from public.crypto_sweeps where network = 'BEP20'`);
assert.equal(sweep.state, 'done');
assert.equal(B.sim.usdt(hotB), toMicro(11));
assert.equal(B.sim.usdt(addr.BEP20), 0n);
assert.equal((await q(`select count(*)::int as n from public.crypto_sweeps where network = 'TRC20'`))[0].n, 0, 'TRON 25 USDT stays below its 50 USDT minimum');
ok('deposits stay on their address until it holds the minimum (50 USDT by default); then it gets its fee and its USDT moves (funding -> sending -> done)');

// Over the payout wallet's float, deposits go to the owner's wallet.
T.sim.deposit(addr.TRC20, 40);
const Ecold = engine({ limits: { maxPayout: toMicro(500), dailyPayout: toMicro(1000), hotTarget: toMicro(30) } });
for (let i = 0; i < 4; i++) {
  await minuteLater();
  await tick({ ...Ecold, deadline: Date.now() + 60_000 });
}
const [tsweep] = await q(`select state, dest_kind, destination, amount::float as amount from public.crypto_sweeps where network = 'TRC20'`);
assert.deepEqual([tsweep.state, tsweep.dest_kind, tsweep.destination, tsweep.amount], ['done', 'cold', Ecold.cold.TRC20, 65]);
assert.equal(T.sim.usdt(Ecold.cold.TRC20), toMicro(65));
ok('above the payout wallet\'s float (30 USDT here), collected USDT goes to the owner\'s own wallet');

// Payouts.
const payee = await signup('Kofi Payee', '+233245590002', '41.80.0.2');
await db.query(`select public.wallet_apply($1, 2000, 'adjustment', 'test')`, [payee.id]);
await db.query(`insert into public.deposits (reference, user_id, method, amount, status) values ('DEP-CRYPTOTEST', $1, 'mtn', 10, 'completed')`, [payee.id]);
const payeeAddr = Wallet.createRandom().address;
await call(payee, 'set_payout_account', { p_method: 'usdt_bep20', p_destination: payeeAddr, p_name: 'Kofi Payee' });
await db.query(`update public.profiles set payout_updated_at = now() - interval '3 days' where id = $1`, [payee.id]);
const boss = await signup('Boss Admin', '+233245590009', '41.80.0.9');
await db.query(`update public.profiles set role = 'admin' where id = $1`, [boss.id]);
const approve = (...ids) => call(boss, 'admin_approve_withdrawals', { p_ids: ids });
const w1 = await call(payee, 'request_withdrawal', { p_amount: 100 });
await db.query(`update public.withdrawals set created_at = now() - interval '1 hour' where id = $1`, [w1.id]);
await db.query(`update public.app_settings set value = jsonb_set(value, '{payout_hour}', to_jsonb(extract(hour from now() at time zone 'Africa/Accra')::int)) where key = 'crypto_auto'`);
await tick(engine());
let [wd] = await q(`select status, crypto_state, payout_reference from public.withdrawals where id = $1`, [w1.id]);
assert.deepEqual([wd.status, wd.crypto_state], ['pending', 'review'], 'not paid before an admin approves it');
assert.equal(B.sim.usdt(payeeAddr), 0n);
await approve(w1.id);
report = await tick(engine());
[wd] = await q(`select status, crypto_state, payout_reference from public.withdrawals where id = $1`, [w1.id]);
assert.equal(wd.status, 'paid', JSON.stringify(report.networks.BEP20));
assert.equal(B.sim.usdt(payeeAddr), toMicro(w1.crypto_amount));
assert.equal(B.sim.control.sent.filter((t) => t === wd.payout_reference).length, 1);
ok(`a withdrawal requested before the payout time waits for the admin, then is paid at once: ${Number(w1.crypto_amount)} USDT to the saved address, once`);

// A broadcast whose outcome is unknown stays on its way; the next run sends the same transaction.
const w2 = await call(payee, 'request_withdrawal', { p_amount: 50 });
await db.query(`update public.withdrawals set created_at = now() - interval '1 hour' where id = $1`, [w2.id]);
await approve(w2.id);
B.sim.control.broadcast = () => 'lost';
await tick(engine());
[wd] = await q(`select status, crypto_state, crypto_txid from public.withdrawals where id = $1`, [w2.id]);
assert.deepEqual([wd.status, wd.crypto_state], ['pending', 'sending']);
B.sim.control.broadcast = null;
await tick(engine());
assert.deepEqual(B.sim.control.sent.filter((t) => t === wd.crypto_txid), [wd.crypto_txid], 'the next run sends the same transaction again');
// Turned off meanwhile: nothing new starts, but what is on its way is still seen through.
await db.query(`update public.app_settings set value = jsonb_set(value, '{networks,BEP20}', 'false') where key = 'crypto_auto'`);
const offReport = await tick(engine());
await db.query(`update public.app_settings set value = jsonb_set(value, '{networks,BEP20}', 'true') where key = 'crypto_auto'`);
assert.equal(offReport.networks.BEP20.paid, 1, JSON.stringify(offReport.networks.BEP20));
const [w2row] = await q(`select status, payout_reference from public.withdrawals where id = $1`, [w2.id]);
assert.deepEqual([w2row.status, w2row.payout_reference], ['paid', wd.crypto_txid], 'paid with the very same transaction');
assert.equal(B.sim.usdt(payeeAddr), toMicro(w1.crypto_amount) + toMicro(w2.crypto_amount));
ok('when a broadcast\'s outcome is unknown, the same signed transaction is sent again: paid exactly once (even with the network turned off meanwhile)');

// A TRON payout that never reached the chain and expired is safely replaced.
const tPayee = await signup('Esi Tron', '+233245590003', '41.80.0.3');
await db.query(`select public.wallet_apply($1, 2000, 'adjustment', 'test')`, [tPayee.id]);
await db.query(`insert into public.deposits (reference, user_id, method, amount, status) values ('DEP-CRYPTOTEST2', $1, 'mtn', 10, 'completed')`, [tPayee.id]);
const tDest = tronAddress(Wallet.createRandom().address);
await call(tPayee, 'set_payout_account', { p_method: 'usdt_trc20', p_destination: tDest, p_name: 'Esi Tron' });
await db.query(`update public.profiles set payout_updated_at = now() - interval '3 days' where id = $1`, [tPayee.id]);
T.sim.setUsdt(hotT, toMicro(100));
const w3 = await call(tPayee, 'request_withdrawal', { p_amount: 300 });
await db.query(`update public.withdrawals set created_at = now() - interval '1 hour' where id = $1`, [w3.id]);
await approve(w3.id);
T.sim.control.broadcast = () => 'reject';
await tick(engine());
[wd] = await q(`select crypto_state, crypto_txid from public.withdrawals where id = $1`, [w3.id]);
assert.equal(wd.crypto_state, 'sending', 'a refused one is kept as sent until it can provably never land');
T.sim.control.broadcast = null;
const deadRaw = T.sim.expire(wd.crypto_txid);
await db.query(`update public.withdrawals set crypto_raw = $2 where id = $1`, [w3.id, deadRaw]);
await tick(engine());
[wd] = await q(`select crypto_state from public.withdrawals where id = $1`, [w3.id]);
assert.equal(wd.crypto_state, 'sending', 'not replaced within 10 minutes of sending, however sure the chain looks');
await db.query(`update public.withdrawals set crypto_sent_at = now() - interval '20 minutes' where id = $1`, [w3.id]);
const deadTxid = wd.crypto_txid;
await tick(engine());
[wd] = await q(`select status, crypto_state, crypto_txid from public.withdrawals where id = $1`, [w3.id]);
assert.deepEqual([wd.status, wd.crypto_state], ['pending', 'sending'], 'expired unseen: back in the queue and sent again in the same run');
assert.notEqual(wd.crypto_txid, deadTxid);
await tick(engine());
[wd] = await q(`select status, payout_reference from public.withdrawals where id = $1`, [w3.id]);
assert.equal(wd.status, 'paid');
assert.notEqual(wd.payout_reference, deadTxid);
assert.equal(T.sim.usdt(tDest), toMicro(w3.crypto_amount), 'paid once, not twice');
await tick(engine());
assert.equal(T.sim.usdt(tDest), toMicro(w3.crypto_amount));
ok('a TRON payout refused and expired is replaced only once it can never land, so it is paid once');

// Limits.
const w4 = await call(payee, 'request_withdrawal', { p_amount: 1000 });
await db.query(`update public.withdrawals set created_at = now() - interval '1 hour' where id = $1`, [w4.id]);
await approve(w4.id);
await tick(engine({ limits: { maxPayout: toMicro(20), dailyPayout: toMicro(1000), hotTarget: toMicro(200) } }));
[wd] = await q(`select crypto_state, crypto_hold from public.withdrawals where id = $1`, [w4.id]);
assert.deepEqual(wd, { crypto_state: 'held', crypto_hold: "Above the server's automatic payout limit: pay it by hand" });
assert.deepEqual(await approve(w4.id), { approved: 1, skipped: 0 }, 'approved again (as if the limit were raised)');
report = await tick(engine({ limits: { maxPayout: toMicro(500), dailyPayout: toMicro(20), hotTarget: toMicro(200) } }));
assert.ok(report.networks.BEP20.notes.some((n) => /24-hour payout limit/.test(n)), JSON.stringify(report.networks.BEP20));
report = await tick(engine());
assert.ok(report.networks.BEP20.notes.some((n) => /short of USDT/.test(n)), JSON.stringify(report.networks.BEP20));
[wd] = await q(`select status, crypto_state from public.withdrawals where id = $1`, [w4.id]);
assert.deepEqual([wd.status, wd.crypto_state], ['pending', 'queued']);
ok('the server\'s limits hold: a payout over the single limit waits for an admin; the 24-hour limit and an empty payout wallet stop the run');

const wrong = engine({ wallets: walletsFrom(OTHER) });
report = await tick(wrong);
assert.deepEqual([report.ok, report.error], [false, 'keys_changed']);
await assert.rejects(openAddresses(wrong, dep.id), /keys_changed/);
ok('a different deposit seed stops every job');

const [{ bad }] = await q(`select count(*)::int as bad from public.wallets w
  where w.balance <> coalesce((select sum(amount) from public.wallet_transactions t where t.user_id = w.user_id), 0)`);
assert.equal(bad, 0);
ok('every wallet balance equals its ledger');

// ---------------------------------------------------------------------------------------------
if (LIVE) {
  console.log('\nLive, read-only (nothing is sent)');
  // A real, recent confirmed USDT transfer on TRON, and its recipient: the scan must find it.
  const events = await (await fetch(`https://api.trongrid.io/v1/contracts/${TRON_USDT}/events?event_name=Transfer&only_confirmed=true&limit=20`)).json();
  const event = events.data.find((x) => /^0x[0-9a-f]{40}$/i.test(x.result?.to ?? '') && BigInt(x.result.value) >= 10_000n);
  assert.ok(event, 'a recent USDT transfer on TRON');
  const recipient = TronWeb.address.fromHex(`41${event.result.to.slice(2)}`);
  const scanned = await tron.scan([{ address: recipient, cursor: event.block_timestamp + 5 * 60_000 }]);
  const found = scanned.transfers.find((t) => t.txid === event.transaction_id);
  assert.ok(found, `the scan finds ${event.transaction_id} into ${recipient}`);
  assert.equal(found.micro, BigInt(event.result.value));
  assert.ok(scanned.cursors[recipient] > Date.now() - 4 * 60_000);
  const tBalance = await tron.usdtBalance(recipient);
  const fresh = w.deposit('TRC20', 999_999);
  assert.equal(await tron.usdtBalance(fresh.address), 0n, 'an address never used holds nothing (and reading it works)');
  const tFee = await tron.usdtFee(recipient, w.hot('TRC20').address, 1_000_000n);
  console.log(`    TRON: found ${fromMicro(found.micro)} USDT into ${recipient} (holds ${fromMicro(tBalance)}); a USDT transfer costs about ${Number(tFee) / 1e6} TRX now`);
  const prepared = await tron.prepareUsdt(w.hot('TRC20'), fresh.address, 1_000_000n).catch((e) => e);
  if (prepared instanceof Error) {
    console.log(`    TRON: the node would not build a transfer from the test wallet (${prepared.message})`);
  } else {
    const signed = JSON.parse(prepared.raw);
    assert.equal(Trx.ecRecover(signed), w.hot('TRC20').address);
    checkUsdtTransfer(signed, w.hot('TRC20').address, fresh.address, 1_000_000n);
    assert.equal(await tron.status(prepared.txid, prepared.raw), 'missing', 'never sent');
    console.log('    TRON: a transfer built by TronGrid was checked and signed here (not sent); its signature is the payout wallet\'s');
  }
  assert.equal(await checkTronGridKey('00000000-0000-4000-8000-000000000000'), 'invalid', 'a made-up TronGrid key is caught');
  ok('TRON: confirmed USDT transfers, balances and fees read from TronGrid; a wrong API key is caught');

  // The same on BNB Smart Chain: a recent USDT transfer, safely behind the head.
  const rpc = new JsonRpcProvider(DEFAULT_BSC_LOGS_RPC, 56, { staticNetwork: true });
  const head = await bsc.startCursor();
  const logs = await rpc.getLogs({ address: BSC_USDT, topics: [id('Transfer(address,address,uint256)')], fromBlock: head - 60, toBlock: head - 40 });
  const log = logs.find((l) => BigInt(l.data) >= 10n ** 13n);
  assert.ok(log, 'a recent USDT transfer on BNB Smart Chain');
  const to = getAddress(dataSlice(log.topics[2], 12));
  const bScan = await bsc.scan([{ address: to, cursor: log.blockNumber - 1 }]);
  const bFound = bScan.transfers.find((t) => t.txid === log.transactionHash && t.idx === log.index);
  assert.ok(bFound, `the scan finds ${log.transactionHash} into ${to}`);
  assert.equal(bFound.micro, BigInt(log.data) / 10n ** 12n);
  // An address not read for a week doesn't hold up one read a minute ago.
  const stale = { address: Wallet.createRandom().address, cursor: head - 800_000 };
  const recent = { address: Wallet.createRandom().address, cursor: head - 100 };
  const both = await bsc.scan([stale, recent]);
  assert.ok(both.cursors[recent.address] >= head - 20, 'the recent address is read up to the head');
  assert.ok(both.cursors[stale.address] > stale.cursor + 5_000 && both.cursors[stale.address] <= stale.cursor + 50_000, 'the stale one catches up on its own, in big steps');
  console.log(`    BNB Smart Chain: a week-old address caught up ${both.cursors[stale.address] - stale.cursor} blocks in one read; a recent one read to the head`);
  const bPrepared = await bsc.prepareUsdt(w.hot('BEP20'), to, 1_000_000n);
  const parsed = Transaction.from(bPrepared.raw);
  assert.deepEqual([parsed.from, parsed.to, parsed.chainId], [w.hot('BEP20').address, BSC_USDT, 56n]);
  const bFee = await bsc.usdtFee(w.hot('BEP20').address, to, 1_000_000n);
  assert.equal(await bsc.status(bPrepared.txid, bPrepared.raw), 'missing', 'never sent');
  console.log(`    BNB Smart Chain: found ${fromMicro(bFound.micro)} USDT into ${to}; signed (not sent) nonce ${parsed.nonce}; a USDT transfer costs about ${Number(bFee) / 1e18} BNB`);
  ok('BNB Smart Chain: USDT Transfer logs, balances and fees read from the node; transactions signed here');
}

console.log(`\nAll ${passed} checks passed.`);
