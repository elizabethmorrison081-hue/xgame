// Keys from the deposit seed (BIP-39 phrase, BIP-44 paths, the same ones TronLink, Trust Wallet and
// MetaMask use, so the phrase can be restored in a wallet app if ever needed):
//   player n's deposit address   TRON m/44'/195'/0'/0/n   BNB Smart Chain m/44'/60'/0'/0/n
//   the payout wallet            TRON m/44'/195'/1'/0/0   BNB Smart Chain m/44'/60'/1'/0/0
// The owner's own wallet (where swept USDT goes) is never derived here: its keys stay with them.

import { createHash } from 'node:crypto';
import { getAddress, HDNodeWallet, Mnemonic } from 'ethers';
import { TronWeb } from 'tronweb';
import type { Keys, Network } from './types.ts';

const COIN: Record<Network, number> = { TRC20: 195, BEP20: 60 };

/** A TRON base58 address for an EVM-style 0x address (same key, same 20 bytes). */
export const tronAddress = (evmAddress: string) => TronWeb.address.fromHex(`41${evmAddress.slice(2).toLowerCase()}`);

export type Wallets = {
  deposit(network: Network, index: number): Keys;
  hot(network: Network): Keys;
};

const cache = new Map<string, Wallets>();

/** Wallets for a phrase. Throws when the phrase isn't a valid BIP-39 phrase. */
export function walletsFrom(phrase: string): Wallets {
  const normalized = phrase.trim().toLowerCase().split(/\s+/).join(' ');
  const cacheKey = createHash('sha256').update(normalized).digest('hex');
  const cached = cache.get(cacheKey);
  if (cached) return cached;

  const root = HDNodeWallet.fromSeed(Mnemonic.fromPhrase(normalized).computeSeed());
  const accounts = new Map<string, HDNodeWallet>();
  const account = (network: Network, n: 0 | 1) => {
    const key = `${network}:${n}`;
    let node = accounts.get(key);
    if (!node) {
      node = root.derivePath(`m/44'/${COIN[network]}'/${n}'/0`);
      accounts.set(key, node);
    }
    return node;
  };
  const keysOf = (network: Network, node: HDNodeWallet): Keys => ({
    address: network === 'TRC20' ? tronAddress(node.address) : getAddress(node.address),
    // TronWeb wants the key without 0x; ethers takes either.
    privateKey: node.privateKey.slice(2),
  });

  const wallets: Wallets = {
    deposit(network, index) {
      if (!Number.isInteger(index) || index < 1 || index >= 2 ** 31) throw new Error('bad deposit index');
      return keysOf(network, account(network, 0).deriveChild(index));
    },
    hot(network) {
      return keysOf(network, account(network, 1).deriveChild(0));
    },
  };
  cache.set(cacheKey, wallets);
  return wallets;
}

export const validPhrase = (phrase: string) => {
  try {
    Mnemonic.fromPhrase(phrase.trim().toLowerCase().split(/\s+/).join(' '));
    return true;
  } catch {
    return false;
  }
};
