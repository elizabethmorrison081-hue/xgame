// Automatic USDT setup: makes the deposit seed and the scheduler secret, shows the payout wallet
// addresses to fund, and checks the settings. Run it on your own computer:
//
//   npm run crypto:setup              a new deposit seed (24 words) and scheduler secret
//   npm run crypto:setup -- --show    the payout wallet addresses of the seed in CRYPTO_MNEMONIC
//   npm run crypto:setup -- --check   checks every setting in .env.local (or the environment)
//
// --show and --check read the settings from the environment, else from .env.local, and never
// print the seed, the secret or the key. Anyone with the 24 words controls every player's deposit
// address and the payout wallet.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAddress, isAddress, Mnemonic } from 'ethers';
import { TronWeb } from 'tronweb';
import { checkTronGridKey } from '../src/lib/server/crypto/tron.ts';
import { validPhrase, walletsFrom } from '../src/lib/server/crypto/wallets.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localFile = path.join(root, '.env.local');
const localLines = fs.existsSync(localFile) ? fs.readFileSync(localFile, 'utf8').split(/\r?\n/) : [];

/** A setting from the environment, else from .env.local ('' when not set). */
function setting(name) {
  if (process.env[name]?.trim()) return process.env[name].trim();
  const line = localLines.find((l) => new RegExp(`^\\s*${name}\\s*=`).test(l));
  return line ? line.replace(new RegExp(`^\\s*${name}\\s*=\\s*`), '').trim().replace(/^(['"])(.*)\1$/, '$2').trim() : '';
}

function payoutWallets(phrase) {
  const wallets = walletsFrom(phrase);
  return { tron: wallets.hot('TRC20').address, bsc: wallets.hot('BEP20').address };
}

function fundingNote({ tron, bsc }) {
  return [
    'The payout wallet (the server pays withdrawals and fees from it, and keeps only a small float):',
    `  TRON:            ${tron}`,
    '                   send TRX for fees (each USDT transfer burns about 13 to 27 TRX; 300 TRX lasts a while)',
    "                   and the USDT the day's payouts need",
    `  BNB Smart Chain: ${bsc}`,
    '                   send a little BNB for fees (0.01 BNB is thousands of transfers) and USDT for payouts',
  ].join('\n');
}

const seedOk = (phrase) => validPhrase(phrase) && phrase.trim().split(/\s+/).length === 24;

if (process.argv.includes('--show')) {
  const phrase = setting('CRYPTO_MNEMONIC');
  if (!phrase) {
    console.error('CRYPTO_MNEMONIC is not set (in the environment or .env.local).');
    process.exit(1);
  }
  if (!seedOk(phrase)) {
    console.error('CRYPTO_MNEMONIC is not a valid 24-word seed.');
    process.exit(1);
  }
  console.log(fundingNote(payoutWallets(phrase)));
  process.exit(0);
}

if (process.argv.includes('--check')) {
  const TEST_SEED = `${'abandon '.repeat(23)}art`;
  const USDT = ['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', '0x55d398326f99059ff775485246999027b3197955'];
  const rows = [];
  let failed = false;
  const row = (good, name, text) => {
    if (good === false) failed = true;
    rows.push(`  ${good === true ? '✓' : good === false ? '✗' : '–'} ${name.padEnd(20)} ${text}`);
  };

  const phrase = setting('CRYPTO_MNEMONIC');
  let payout = null;
  if (!phrase) row(false, 'CRYPTO_MNEMONIC', 'not set: run `npm run crypto:setup` and copy the CRYPTO_MNEMONIC line');
  else if (!seedOk(phrase)) row(false, 'CRYPTO_MNEMONIC', 'not a valid 24-word seed (check every word and the spaces)');
  else if (phrase.trim().toLowerCase().split(/\s+/).join(' ') === TEST_SEED) {
    row(false, 'CRYPTO_MNEMONIC', 'this is a public test seed: anyone could take the funds. Make a new one');
  } else {
    payout = payoutWallets(phrase);
    row(true, 'CRYPTO_MNEMONIC', `a valid 24-word seed; payout wallet ${payout.tron} / ${payout.bsc}`);
  }

  const secret = setting('CRYPTO_CRON_SECRET');
  const secretOk = /^[A-Za-z0-9_-]{24,128}$/.test(secret);
  if (!secret) row(false, 'CRYPTO_CRON_SECRET', 'not set: run `npm run crypto:setup` and copy the CRYPTO_CRON_SECRET line');
  else row(secretOk, 'CRYPTO_CRON_SECRET', secretOk ? 'set' : 'use 24 or more letters, digits, - or _ only');

  const key = setting('TRONGRID_API_KEY');
  if (!key) row(null, 'TRONGRID_API_KEY', 'not set (optional, but strongly recommended: a free key from trongrid.io)');
  else {
    const status = await checkTronGridKey(key);
    if (status === 'ok') row(true, 'TRONGRID_API_KEY', 'working');
    else if (status === 'invalid') row(false, 'TRONGRID_API_KEY', 'TronGrid refuses this key: copy it again from trongrid.io');
    else row(null, 'TRONGRID_API_KEY', 'set, but TronGrid could not be reached to check it');
  }

  const coldTron = setting('CRYPTO_COLD_TRON');
  if (!coldTron) row(false, 'CRYPTO_COLD_TRON', 'not set: your own USDT TRC-20 address (starts with T)');
  else if (!/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(coldTron) || !TronWeb.isAddress(coldTron)) {
    row(false, 'CRYPTO_COLD_TRON', 'not a valid TRON address (copy it again from your wallet)');
  } else if (USDT.includes(coldTron)) row(false, 'CRYPTO_COLD_TRON', 'that is the USDT contract, not a wallet');
  else if (payout && coldTron === payout.tron) row(false, 'CRYPTO_COLD_TRON', 'that is the payout wallet the server holds: use a wallet only you hold');
  else row(true, 'CRYPTO_COLD_TRON', coldTron);

  const coldBsc = setting('CRYPTO_COLD_BSC');
  let bsc = null;
  try {
    bsc = /^0x[0-9a-fA-F]{40}$/.test(coldBsc) && isAddress(coldBsc) ? getAddress(coldBsc) : null;
  } catch {
    bsc = null;
  }
  if (!coldBsc) row(false, 'CRYPTO_COLD_BSC', 'not set: your own USDT BEP-20 address (starts with 0x)');
  else if (!bsc || /^0x0{40}$/i.test(bsc)) row(false, 'CRYPTO_COLD_BSC', 'not a valid BNB Smart Chain address (copy it again from your wallet)');
  else if (USDT.includes(bsc.toLowerCase())) row(false, 'CRYPTO_COLD_BSC', 'that is the USDT contract, not a wallet');
  else if (payout && bsc === payout.bsc) row(false, 'CRYPTO_COLD_BSC', 'that is the payout wallet the server holds: use a wallet only you hold');
  else row(true, 'CRYPTO_COLD_BSC', bsc);

  for (const name of ['CRYPTO_MAX_PAYOUT_USD', 'CRYPTO_DAILY_PAYOUT_USD', 'CRYPTO_HOT_TARGET_USD']) {
    const value = setting(name);
    if (value) row(Number(value) > 0, name, Number(value) > 0 ? `${Number(value)} USD` : 'must be a number above 0');
  }

  console.log(`Automatic USDT settings (values are not shown):\n${rows.join('\n')}\n`);
  console.log(failed ? 'Fix the ✗ lines, then run this again.' : 'All set. Put the same values on the host too, and restart `npm run dev` here.');
  process.exit(failed ? 1 : 0);
}

// 256 bits from the operating system's secure random source: 24 words.
const phrase = Mnemonic.fromEntropy(crypto.randomBytes(32)).phrase;
const secret = crypto.randomBytes(32).toString('base64url');
if (!validPhrase(phrase) || phrase.split(' ').length !== 24) throw new Error('Could not make a valid seed');

console.log(`
XGAME automatic USDT: new keys
==============================

1. The deposit seed. Write the 24 words on paper and keep them offline. Anyone who has them controls
   every player's deposit address and the payout wallet, and they can't be changed later without
   giving every player a new address. Never paste them into a chat, an email, a screenshot, a
   document or the database.

   CRYPTO_MNEMONIC="${phrase}"

2. The scheduler secret. Put the same value in Admin > Crypto wallets > Scheduler.

   CRYPTO_CRON_SECRET=${secret}

3. Add both where the app is hosted (e.g. Vercel > Project > Settings > Environment Variables), with:

   CRYPTO_COLD_TRON=      your own TRON address (from a wallet only you hold the keys to)
   CRYPTO_COLD_BSC=       your own BNB Smart Chain address (same)
   TRONGRID_API_KEY=      a free key from https://www.trongrid.io

   then redeploy.

4. ${fundingNote(payoutWallets(phrase))}

Close this window (or clear the terminal) once the seed is written down and saved on the host.
`);
