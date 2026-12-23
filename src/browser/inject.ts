/**
 * Browser minting scripts (signing-proxy only)
 *
 * Generates JavaScript that an agent runs in a browser page. The script
 * installs a MetaMask-compatible window.ethereum that RELAYS every request to
 * the local signing proxy (src/browser/proxy-server.ts). Private keys never
 * enter the browser and never appear in any generated script or tool output.
 *
 * The old "embedded" mode (private key inside the page script) was removed:
 * it put raw keys into tool output, agent transcripts and browser memory.
 */

import { Config } from '../config';
import { WalletManager } from '../wallet';

/**
 * SECURITY (signing-proxy guard):
 * Function selectors that can move or approve assets OUT of the wallet. The
 * signing proxy refuses to sign/send these so a malicious or compromised
 * minting page (or an XSS / CDN compromise) cannot drain the wallet. A normal
 * mint never needs any of these.
 */
export const DANGEROUS_SELECTORS: Record<string, string> = {
  '0xa22cb465': 'setApprovalForAll',
  '0x095ea7b3': 'approve',
  '0xa9059cbb': 'transfer',
  '0x23b872dd': 'transferFrom',
  '0x42842e0e': 'safeTransferFrom',
  '0xb88d4fde': 'safeTransferFrom(bytes)',
  '0x39509351': 'increaseAllowance',
  '0xd505accf': 'permit',
};

// --- Result Types ---

export interface BrowserMintResult {
  url: string;
  walletScripts: WalletScript[];
  multiWalletScript: string;
  autoClickScript: string;
  stepByStepGuide: string[];
  warnings: string[];
}

export interface WalletScript {
  walletIndex: number;
  address: string;
  injectScript: string;
}

/**
 * Generate all browser minting scripts (signing-proxy mode only).
 *
 * The generated scripts contain only wallet ADDRESSES, the proxy URL and the
 * session token — never a private key. The safety guard (selector blocklist,
 * value cap, contract allowlist, typed-data switch) is enforced server-side by
 * the signing proxy, which is started with those settings.
 */
export function generateBrowserMintScripts(
  config: Config,
  walletManager: WalletManager,
  options: {
    url: string;
    walletIndices?: number[];
    /** Signing proxy endpoint + token (required). Start it with startSigningProxy(). */
    proxy: { wsUrl: string; token: string };
    /** Informational only: the guard values the proxy was started with. */
    allowedContracts?: string[];
    maxTxValueEth?: number;
    allowOrderSigning?: boolean;
  }
): BrowserMintResult {
  if (!options.proxy || !options.proxy.wsUrl || !options.proxy.token) {
    throw new Error('Browser minting requires a running signing proxy (wsUrl + token). Private keys are never embedded in browser scripts.');
  }
  const wallets = walletManager.getAllWallets();
  const chainId = walletManager.getChainId();
  const chainIdHex = '0x' + chainId.toString(16);
  const indicesToUse = options.walletIndices && options.walletIndices.length
    ? options.walletIndices
    : wallets.map(w => w.index);

  const allowedTo = (options.allowedContracts || []).filter(a => /^0x[a-fA-F0-9]{40}$/.test(a));
  const maxTxValueEth = options.maxTxValueEth ?? config.maxMintPriceEth;
  const allowOrderSigning = options.allowOrderSigning === true;

  const result: BrowserMintResult = {
    url: options.url,
    walletScripts: [],
    multiWalletScript: '',
    autoClickScript: '',
    stepByStepGuide: [],
    warnings: [
      'Signing proxy mode: PRIVATE KEYS NEVER ENTER THE BROWSER.',
      `Signing happens on the agent machine (${options.proxy.wsUrl}).`,
      'Browser holds only the wallet address + a session token (revoked on stop).',
      'Stop the signing proxy after minting: stop_signing_proxy.',
      'Browser minting is SEQUENTIAL (one wallet at a time), slower than direct mint.',
    ],
  };

  const selected = wallets.filter(w => indicesToUse.includes(w.index));
  for (const wallet of selected) {
    result.walletScripts.push({
      walletIndex: wallet.index,
      address: wallet.address,
      injectScript: generateProxyRelayScript({
        wsUrl: options.proxy.wsUrl,
        token: options.proxy.token,
        address: wallet.address,
        chainId,
        chainIdHex,
      }),
    });
  }

  result.multiWalletScript = generateProxyMultiWalletScript(
    selected,
    options.proxy.wsUrl,
    options.proxy.token,
    chainId,
    chainIdHex,
  );

  result.warnings.push(
    allowedTo.length
      ? `Signing proxy restricted to contracts: ${allowedTo.join(', ')}.`
      : 'Signing proxy allows any destination, but blocks approval/transfer selectors and caps tx value.',
    `Per-tx value cap: ${maxTxValueEth} ETH. Typed-data (order) signing: ${allowOrderSigning ? 'ENABLED' : 'disabled'}.`,
  );

  result.autoClickScript = generateAutoClickScript();
  result.stepByStepGuide = generateStepByStepGuide(options.url, result.walletScripts, {
    wsUrl: options.proxy.wsUrl,
  });

  return result;
}

/**
 * Generate auto-click script for Connect Wallet / Mint buttons
 */
function generateAutoClickScript(): string {
  return `// === Auto-Click Script ===
// Jalankan SETELAH wallet injection untuk auto-click Connect/Mint buttons
//
// Cara pakai:
// 1. Setelah inject wallet, jalankan script ini via browser_console()
// 2. Script akan cari dan klik tombol Connect Wallet / Mint otomatis

(function() {
  // Find Connect Wallet button
  function findConnectButton() {
    const patterns = [/connect/i, /wallet/i, /sign.in/i, /log.in/i, /link.wallet/i];
    const buttons = document.querySelectorAll('button, a, [role="button"], [class*="btn"]');

    for (const btn of buttons) {
      const text = (btn.textContent || '').trim();
      const ariaLabel = btn.getAttribute('aria-label') || '';
      const testId = btn.getAttribute('data-testid') || '';

      for (const p of patterns) {
        if (p.test(text) || p.test(ariaLabel) || p.test(testId)) {
          return { element: btn, text: text.slice(0, 50) };
        }
      }
    }
    return null;
  }

  // Find Mint button
  function findMintButton() {
    const patterns = [/mint/i, /claim/i, /buy.now/i, /purchase/i];
    const buttons = document.querySelectorAll('button, a, [role="button"], [class*="btn"]');

    for (const btn of buttons) {
      const text = (btn.textContent || '').trim();
      const ariaLabel = btn.getAttribute('aria-label') || '';
      const testId = btn.getAttribute('data-testid') || '';

      for (const p of patterns) {
        if (p.test(text) || p.test(ariaLabel) || p.test(testId)) {
          return { element: btn, text: text.slice(0, 50) };
        }
      }
    }
    return null;
  }

  // Find quantity input
  function findQuantityInput() {
    const inputs = document.querySelectorAll('input[type="number"], input[type="text"]');
    for (const input of inputs) {
      const name = (input.getAttribute('name') || '').toLowerCase();
      const placeholder = (input.getAttribute('placeholder') || '').toLowerCase();
      const label = input.getAttribute('aria-label') || '';

      if (/quantity|amount|qty|how.many|number/i.test(name + placeholder + label)) {
        return input;
      }
    }
    return null;
  }

  const connect = findConnectButton();
  const mint = findMintButton();
  const qtyInput = findQuantityInput();

  const result = {
    connectButton: connect ? { text: connect.text, found: true } : { found: false },
    mintButton: mint ? { text: mint.text, found: true } : { found: false },
    quantityInput: qtyInput ? { found: true } : { found: false },
  };

  console.log('[AutoClick] Buttons found:', JSON.stringify(result, null, 2));

  return JSON.stringify(result, null, 2);
})()

// --- Individual click functions ---
// Run these separately after checking which buttons exist:

// Click Connect Wallet:
// findConnectButton()?.element?.click()

// Set quantity to 1:
// findQuantityInput() && (findQuantityInput().value = '1') && findQuantityInput().dispatchEvent(new Event('input', { bubbles: true }))

// Click Mint:
// findMintButton()?.element?.click()`;
}

/**
 * Generate step-by-step guide for the agent
 */
/**
 * Generate step-by-step guide for the agent
 * Works on BOTH Browser Use cloud (js() — the modern Hermes browser) and
 * local browsers (paste into DevTools console).
 */
function generateStepByStepGuide(
  url: string,
  walletScripts: WalletScript[],
  opts: { wsUrl?: string } = {},
): string[] {
  const steps: string[] = [];

  steps.push('=== BROWSER MINTING - STEP BY STEP ===');
  steps.push('');
  steps.push(`Website: ${url}`);
  steps.push(`Wallets: ${walletScripts.length} wallet(s)`);
  steps.push('Signing mode: PROXY (private keys stay on the agent)');
  if (opts.wsUrl) steps.push(`Signing proxy: ${opts.wsUrl}`);
  steps.push('');
  steps.push('Runner: Hermes browser (Browser Use cloud) -> gunakan js(); browser lokal -> paste di DevTools console.');

  steps.push('');
  steps.push('--- STEP 1: Navigate to website ---');
  steps.push('Hermes (Browser Use):  new_tab(url) / goto_url, lalu wait_for_load()');
  steps.push('Lokal:                 buka URL di browser, tekan F12 -> Console');
  steps.push('');

  steps.push('--- STEP 2: Inject Wallet 0 ---');
  steps.push('Hermes (Browser Use):  js(<WALLET_0_INJECT_SCRIPT>) - script dari walletScripts[0].injectScript');
  steps.push('Lokal:                 tempel script utuh di Console, Enter');
  steps.push('Praktek terbaik: untuk Browser Use, daftarkan script via Page.addScriptToEvaluateOnNewDocument SEBELUM navigasi supaya window.ethereum sudah ada dari awal.');
  steps.push('');

  steps.push('--- STEP 3: Wait for wallet to initialize ---');
  steps.push('Tunggu ~3-5 detik sampai koneksi WebSocket ke signing proxy siap.');
  steps.push('');

  steps.push('--- STEP 4: Click Connect Wallet ---');
  steps.push('Hermes: js("document.querySelector(\'button\')?.click()") atau pakai autoClickScript');
  steps.push('Lokal: klik tombol di halaman (atau jalankan autoClickScript di console)');
  steps.push('');

  steps.push('--- STEP 5: Wait for connection ---');
  steps.push('Tunggu ~3 detik, lalu verifikasi: js("window.ethereum.request({method:\'eth_requestAccounts\'})")');
  steps.push('');

  steps.push('--- STEP 6: Click Mint ---');
  steps.push('Hermes: js("document.querySelector(\'[class*=mint]\')?.click()") atau autoClickScript');
  steps.push('Lokal: klik tombol Mint di halaman');
  steps.push('');

  steps.push('--- STEP 7: Wait for TX confirmation ---');
  steps.push('Tunggu 10-30 detik. Verifikasi: eth_getTransactionReceipt via js() atau get_mint_status.');
  steps.push('');

  if (walletScripts.length > 1) {
    steps.push('--- STEP 8+: Repeat for other wallets ---');
    steps.push('For each additional wallet:');
    steps.push('  a. Inject next wallet script (overwrites window.ethereum)');
    steps.push('  b. Wait 3 seconds');
    steps.push('  c. Page may auto-detect wallet change, or reload page');
    steps.push('  d. Click Connect Wallet again');
    steps.push('  e. Click Mint');
    steps.push('  f. Wait for TX');
    steps.push('');
    steps.push('💡 Atau gunakan multiWalletScript untuk rotation otomatis');
  }

  steps.push('');
  steps.push('--- BRIDGE MODE (Browser Use cloud — WS lokal tidak reachable) ---');
  steps.push('Relay otomatis fallback ke antrian window.__signQ/__signR. Agent memproses tiap request:');
  steps.push('  1. js("window.__signQ && window.__signQ.length ? JSON.stringify(window.__signQ.shift()) : \'null\'")');
  steps.push('  2. node bridge-client.mjs --req \'<json dari langkah 1>\' --token <TOKEN> (token di data/signing_proxy.json)');
  steps.push('  3. js("window.__signR[" + id + "] = " + JSON.stringify({result: <hasil>}))  — atau {error:{message}} untuk error');
  steps.push('Ulangi sampai antrian kosong (biasanya flow: eth_requestAccounts -> eth_estimateGas -> eth_sendTransaction).');
  steps.push('');

  steps.push('--- CLEANUP ---');
  steps.push('Proxy mode: STOP signing proxy setelah minting (stop_signing_proxy) - token langsung mati.');
  steps.push('Tutup browser sesi (Hermes: cdp("Browser.close")) - provider tidak pegang key, tapi tetap rapi.');

  return steps;
}

/**
 * Generate a proxy-mode wallet relay script (NO private key inside).
 * window.ethereum relays JSON-RPC over WebSocket to the signing proxy
 * (keys stay on the agent machine). Works in Browser Use cloud (via js())
 * and local browsers (DevTools console). Safe to install BEFORE page
 * scripts via Page.addScriptToEvaluateOnNewDocument.
 */
export function generateProxyRelayScript(opts: {
  wsUrl: string;
  token: string;
  address: string;
  chainId: number;
  chainIdHex: string;
}): string {
  const wsWithToken = opts.wsUrl
    .replace('https://', 'wss://')
    .replace('http://', 'ws://')
    + (opts.wsUrl.includes('?') ? '&' : '?') + 'token=' + opts.token;
  return `// === Wallet Relay Script (PROXY MODE) - Wallet: ${opts.address} ===
// PRIVATE KEY TIDAK ADA DI SCRIPT INI. Signing via WebSocket ke signing proxy.
// Browser Use: js(<script>) | Lokal: paste di DevTools console.

(() => {
  const __WS = ${JSON.stringify(wsWithToken)};
  const __ADDR = ${JSON.stringify(opts.address)};
  const __CHAIN_ID = ${JSON.stringify(opts.chainIdHex)};
  let __sock = null;
  let __queue = [];
  let __id = 0;
  const __pending = new Map();

  const __send = (msg) => {
    if (__sock && __sock.readyState === 1) __sock.send(JSON.stringify(msg));
    else __queue.push(msg);
  };
  const __wsCall = (method, params) => new Promise((resolve, reject) => {
    const id = ++__id;
    __pending.set(id, { resolve, reject });
    __send({ id, method, params: params || [], __addr: __ADDR });
    setTimeout(() => {
      if (__pending.has(id)) { __pending.delete(id); reject(new Error('signing proxy timeout')); }
    }, 45000);
  });

  // Bridge fallback: dipakai kalau WebSocket tidak reachable (browser cloud).
  // Agent membaca window.__signQ, memproses via signing proxy lokal, lalu
  // menulis hasil ke window.__signR[id].
  if (!window.__signQ) window.__signQ = [];
  if (!window.__signR) window.__signR = {};
  const __bridgeCall = (method, params) => new Promise((resolve, reject) => {
    const id = ++__id;
    window.__signQ.push({ id, method, params: params || [], __addr: __ADDR });
    const t0 = Date.now();
    const iv = setInterval(() => {
      const r = window.__signR[id];
      if (r !== undefined) {
        clearInterval(iv); delete window.__signR[id];
        if (r && r.error) reject(new Error(String(r.error.message || 'proxy error')));
        else resolve(r && r.result);
      } else if (Date.now() - t0 > 45000) {
        clearInterval(iv); delete window.__signR[id];
        reject(new Error('signing bridge timeout'));
      }
    }, 250);
  });

  const __call = (method, params) =>
    (__sock && __sock.readyState === 1) ? __wsCall(method, params) : __bridgeCall(method, params);

  try {
    __sock = new WebSocket(__WS);
    __sock.onopen = () => { while (__queue.length) { __sock.send(JSON.stringify(__queue.shift())); } };
    __sock.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      const p = __pending.get(m.id);
      if (!p) return;
      __pending.delete(m.id);
      if (m.error) p.reject(new Error(String(m.error.message || 'proxy error')));
      else p.resolve(m.result);
    };
    __sock.onclose = () => { __sock = null; };
    __sock.onerror = () => {};
  } catch (e) {
    console.error('[WalletRelay] WS gagal:', e);
  }

  const provider = {
    isMetaMask: true,
    isConnected: () => true,
    selectedAddress: __ADDR,
    chainId: __CHAIN_ID,
    _state: { accounts: [__ADDR], isConnected: true, isUnlocked: true, initialized: true },
    request: (req) => __call((req || {}).method, (req || {}).params),
    sendAsync: (payload, cb) => {
      __call(payload.method, payload.params || [])
        .then(r => cb(null, { jsonrpc: '2.0', id: payload.id, result: r }))
        .catch(e => cb(e, null));
    },
    on: () => {},
    removeListener: () => {},
    removeAllListeners: () => {},
  };
  window.ethereum = provider;
  try { window.dispatchEvent(new Event('ethereum#initialized')); } catch {}
  return 'relay installed: ' + __ADDR;
})()`;
}

/**
 * Multi-wallet rotation for proxy mode: installs each wallet relay in turn.
 * Page interaction (connect/mint) is agent-driven between rotations.
 */
export function generateProxyMultiWalletScript(
  wallets: { index: number; address: string }[],
  wsUrl: string,
  token: string,
  chainId: number,
  chainIdHex: string,
): string {
  const relays = wallets.map(w =>
    `    { address: '${w.address}', script: ${JSON.stringify(generateProxyRelayScript({ wsUrl, token, address: w.address, chainId, chainIdHex }))} },`
  ).join('\n');
  return `// === Multi-Wallet Relay Rotation (PROXY MODE) ===
// Install relai wallet satu per satu; interaksi halaman dilakukan agent di antara rotasi.

(async () => {
  const relays = [
${relays}
  ];
  const out = [];
  for (const r of relays) {
    (0, eval)(r.script);
    out.push({ address: r.address, installed: true });
  }
  return JSON.stringify(out, null, 2);
})()`;
}
