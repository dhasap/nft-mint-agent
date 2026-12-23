import { describe, it, expect } from 'vitest';
import { ethers } from 'ethers';
import { generateBrowserMintScripts } from '../src/browser/inject';
import { WalletManager } from '../src/wallet';
import { DirectMinter } from '../src/mint/direct';
import type { Config } from '../src/config';

const MINT_CONTRACT = '0x1111111111111111111111111111111111111111';

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    rpcUrl: 'http://127.0.0.1:8545',
    rpcWsUrl: '',
    chain: 'ethereum',
    walletPrivateKeys: [ethers.Wallet.createRandom().privateKey],
    maxGasPriceGwei: 100,
    priorityFeeGwei: 2,
    gasLimitMultiplier: 1.2,
    defaultMintQuantity: 1,
    maxMintPriceEth: 0.5,
    openseaApiKey: '',
    dryRun: true,
    gasMode: 'normal',
    customGasMultiplier: 1,
    ...overrides,
  };
}

describe('browser minting — no embedded private keys', () => {
  it('refuses to generate scripts without a signing proxy (embedded mode was removed)', () => {
    const config = makeConfig();
    const wm = new WalletManager(config);
    expect(() =>
      generateBrowserMintScripts(config, wm, { url: 'https://example.com/mint' } as any),
    ).toThrow(/signing proxy/);
  });
});

describe('DirectMinter — MAX_MINT_PRICE_ETH enforcement (defense-in-depth)', () => {
  it('refuses to mint when the per-unit price exceeds the cap, before any network call', async () => {
    const config = makeConfig({ maxMintPriceEth: 0.5 });
    const wm = new WalletManager(config);
    const minter = new DirectMinter(config, wm);

    const results = await minter.mint({
      contractAddress: MINT_CONTRACT,
      mintFunction: 'mint(uint256)', // explicit → skips on-chain detection
      quantity: 1,
      mintPrice: '1.0', // above the 0.5 cap
    });

    expect(results).toHaveLength(1);
    expect(results[0].success).toBe(false);
    expect(results[0].error).toMatch(/exceeds MAX_MINT_PRICE_ETH/);
    expect(results[0].txHash).toBeNull();
  });
});

describe('fast-mint CLI — price cap regression guard', () => {
  it('still contains the MAX_MINT_PRICE_ETH guard in the source', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const src = fs.readFileSync(path.join(__dirname, '..', 'fast-mint.mjs'), 'utf-8');
    expect(src).toContain('maxPriceWei');
    expect(src).toContain('livePrice > maxPriceWei');
    expect(src).toMatch(/MAX_MINT_PRICE_ETH/);
  });
});
