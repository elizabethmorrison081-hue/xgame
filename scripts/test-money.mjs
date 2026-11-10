// Amounts in each player's own currency (src/lib/currency.ts). Run with `npm run test:money`;
// add `-- --live` to also read today's rates from the free sources.
import assert from 'node:assert/strict';
import { currencyOf, freshRates, makeMoney } from '../src/lib/currency.ts';

let passed = 0;
const ok = (name) => {
  passed++;
  console.log('  ✓', name);
};
const FX = 14.6; // GHS per USD, the platform's own rate (fx_ghs_per_usd)
const RATES = { USD: 1, NGN: 1342, KES: 129.9, EUR: 0.92, ZAR: 18.1, XOF: 603, UGX: 3700, GBP: 0.79 };

assert.deepEqual(['GH', 'NG', 'KE', 'CI', 'SN', 'US', 'GB', 'DE', 'BG', 'HR', 'ZW', 'gh'].map(currencyOf),
  ['GHS', 'NGN', 'KES', 'XOF', 'XOF', 'USD', 'GBP', 'EUR', 'EUR', 'EUR', 'USD', 'GHS']);
assert.equal(currencyOf('ZZ'), 'USD');
assert.equal(currencyOf(null), 'USD');
ok('each country maps to its currency (unknown: US dollars)');

const ghs = makeMoney('GHS', FX, null);
assert.deepEqual([ghs.code, ghs.local, ghs.rate, ghs.decimals], ['GHS', false, 1, 2]);
assert.equal(ghs.format(1234.5), '1,234.50 GHS');
assert.equal(ghs.toGhs(12.345), 12.35);
assert.equal(ghs.nice(7), 7, 'cedis stay as they are');
ok('Ghana sees cedis, unchanged');

const ngn = makeMoney('NGN', FX, RATES);
// 146 GHS is 10 USDT at the platform rate: 13,420 naira.
assert.equal(ngn.format(146), '13,420 NGN');
assert.equal(ngn.number(146), '13,420');
assert.equal(ngn.decimals, 0, 'naira in whole numbers');
assert.equal(ngn.symbol, '₦');
assert.equal(ngn.nice(1), 100, 'a 1 cedi step becomes 100 naira');
assert.deepEqual([1, 2, 5, 10].map(ngn.nice), [100, 200, 500, 1000]);
assert.deepEqual([50, 100, 250, 500].map(ngn.nice), [5000, 10000, 25000, 50000], 'withdrawal quick picks stay distinct');
assert.equal(ngn.toGhs(13420), 146);
for (const local of [100, 250, 500, 1000, 1838, 5000, 99999]) {
  // Typed, sent in cedis (to the pesewa), shown again: the same whole naira.
  assert.equal(Math.round(ngn.of(ngn.toGhs(local))), local, String(local));
}
ok('a Nigerian sees the USDT value in naira (10 USDT = 13,420 NGN) and types naira back exactly');

const usd = makeMoney('USD', FX, null);
assert.equal(usd.format(146), '10.00 USD');
assert.equal(usd.toGhs(1), 14.6);
const noRate = makeMoney('KES', FX, null);
assert.deepEqual([noRate.code, noRate.format(146)], ['USD', '10.00 USD'], 'no rate yet: the USDT value in dollars');
const unknownRate = makeMoney('XYZ', FX, RATES);
assert.equal(unknownRate.code, 'USD');
ok('US players, and anyone until today\'s rate is in, see the USDT value in dollars');

const eur = makeMoney('EUR', FX, RATES);
assert.equal(eur.format(146), '9.20 EUR');
assert.equal(eur.decimals, 2);
for (const local of [1, 5, 9.99, 20, 123.45]) assert.equal(Number(eur.of(eur.toGhs(local)).toFixed(2)), local, String(local));
assert.deepEqual([1, 2, 5, 10].map(eur.nice), [0.1, 0.2, 0.5, 1]);
const xof = makeMoney('XOF', FX, RATES);
assert.equal(xof.format(146), '6,030 XOF');
const ugx = makeMoney('UGX', FX, RATES);
assert.equal(ugx.format(1), '253 UGX');
ok('euros keep cents; CFA francs and shillings show whole numbers');

assert.ok(ngn.toGhs(ngn.nice(20)) >= 20, 'a round amount is never below the cedi amount it stands for');
assert.equal(makeMoney('NGN', 0, RATES).code, 'GHS', 'without the platform rate: cedis');
ok('round amounts never fall below the limit they stand for');

if (process.argv.includes('--live')) {
  console.log('\nLive');
  // In Node there is no localStorage: each call reads the sources again.
  const rates = await freshRates();
  assert.ok(rates && rates.USD === 1 && rates.NGN > 100 && rates.GHS > 1 && Object.keys(rates).length > 100);
  const live = makeMoney('NGN', FX, rates);
  console.log(`    10 USDT (146 GHS) shows as ${live.format(146)} today; 1 GHS = ${(rates.GHS).toFixed(2)} per USD on the market`);
  ok("today's rates are read from the free sources");
}

console.log(`\nAll ${passed} money checks passed.`);
