// Checks how a visitor's country is read from headers and addresses (src/lib/geo/ip-country.ts).
// Run with `npm run test:geo`; add `-- --live` to also ask both lookup services about known addresses.
import assert from 'node:assert/strict';
import { countryCode, countryFromHeaders, isLocalIp, lookupUrls, readLookup } from '../src/lib/geo/ip-country.ts';

let passed = 0;
const check = (name, fn) => {
  fn();
  passed++;
  console.log('  ✓', name);
};
const headers = (h) => (name) => h[name] ?? null;

check('country codes are tidied, and "unknown" / Tor placeholders are dropped', () => {
  assert.equal(countryCode(' gh '), 'GH');
  for (const bad of ['XX', 'T1', 'ZZ', '', 'GHA', 'G', null, undefined, 233]) assert.equal(countryCode(bad), null, String(bad));
});

check('platform headers are read in order, skipping placeholders', () => {
  assert.equal(countryFromHeaders(headers({ 'cf-ipcountry': 'GH' })), 'GH');
  assert.equal(countryFromHeaders(headers({ 'x-vercel-ip-country': 'XX', 'cf-ipcountry': 'NG' })), 'NG');
  assert.equal(countryFromHeaders(headers({})), null);
});

check('on Vercel only Vercel’s own header counts (anyone can send the others)', () => {
  assert.equal(countryFromHeaders(headers({ 'cf-ipcountry': 'US' }), { vercel: true }), null);
  assert.equal(countryFromHeaders(headers({ 'x-vercel-ip-country': 'GH', 'cf-ipcountry': 'US' }), { vercel: true }), 'GH');
});

check('CLIENT_COUNTRY_HEADER pins the one header to trust', () => {
  assert.equal(countryFromHeaders(headers({ 'x-geo': 'KE', 'cf-ipcountry': 'US' }), { pinned: 'X-Geo' }), 'KE');
  assert.equal(countryFromHeaders(headers({ 'cf-ipcountry': 'US' }), { pinned: 'x-geo', vercel: true }), null);
});

check('local addresses (this computer, Wi-Fi, carrier NAT) are recognised', () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.5', '169.254.1.1', '100.64.0.1',
    '100.127.255.255', '0.0.0.0', '::1', '::', 'fd12:3456:789a::1', 'fc00::1', 'FE80::1', 'febf::1']) {
    assert.equal(isLocalIp(ip), true, ip);
  }
});

check('public addresses are looked up', () => {
  for (const ip of ['154.163.171.30', '102.176.95.239', '8.8.8.8', '172.32.0.1', '100.128.0.1', '192.169.1.1',
    '2001:4860:4860::8888', 'fd::1', 'fec0::1', '2c0f:f4c0::1']) {
    assert.equal(isLocalIp(ip), false, ip);
  }
});

check('lookup addresses and answers', () => {
  assert.deepEqual(lookupUrls('8.8.8.8'), ['https://get.geojs.io/v1/ip/country/8.8.8.8.json', 'https://api.country.is/8.8.8.8']);
  assert.deepEqual(lookupUrls(null), ['https://get.geojs.io/v1/ip/country.json', 'https://api.country.is/']);
  assert.equal(readLookup({ country: 'gh', name: 'Ghana' }), 'GH');
  assert.equal(readLookup({ country: 'GH', source: 'header' }), 'GH');
  for (const bad of [{ country: null }, { country: 'XX' }, null, 'GH', []]) assert.equal(readLookup(bad), null, JSON.stringify(bad));
});

if (process.argv.includes('--live')) {
  const known = { '8.8.8.8': 'US', '2001:4860:4860::8888': 'US', '154.163.171.30': 'GH', '102.176.95.239': 'GH' };
  for (const [ip, expected] of Object.entries(known)) {
    for (const url of lookupUrls(ip)) {
      const answer = readLookup(await (await fetch(url, { signal: AbortSignal.timeout(8000) })).json());
      assert.equal(answer, expected, `${url} said ${answer}`);
    }
  }
  passed++;
  console.log('  ✓ both lookup services place known addresses correctly (live)');
}

console.log(`All ${passed} location checks passed.`);
