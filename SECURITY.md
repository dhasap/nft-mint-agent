# Security Policy

This project handles **wallet private keys** and broadcasts **real on-chain transactions**.
Treat it like a hot wallet. Read this before using it.

## Supported versions

| Version | Supported |
|---------|-----------|
| 3.x     | ✅        |
| < 3.0   | ❌        |

## Reporting a vulnerability

Please **do not** open a public issue for security problems.
Email the maintainer (see the GitHub profile of [@dhasap](https://github.com/dhasap))
or use GitHub's private **"Report a vulnerability"** advisory flow on this repo.
You'll get an acknowledgement within 72 hours.

## Key-handling rules (for users)

- **Never commit `.env`.** It is git-ignored; keep it that way. Use `.env.example` as a template only.
- Use **burner/dedicated wallets** with only the ETH you intend to spend on minting + gas.
- Private keys live **only** in `WALLET_PRIVATE_KEYS` (env). They are never logged, printed, or sent anywhere except to sign transactions locally.
- Rotate any key that has ever been pasted into a chat, screenshot, or shared machine.
- Prefer a **dedicated RPC key** with rate limits; don't reuse production infra keys.
- Set `MAX_MINT_PRICE_ETH` to cap accidental overspend, and test with `DRY_RUN=true` first.
- Generate wallets with `npm run generate-wallets` — keys are **not printed to the terminal**; they are
  written to a `0600` file (gitignored). Pass a password (or set `WALLET_ENCRYPT_PASSWORD`) to write an
  **encrypted JSON keystore** instead of plaintext, then delete the file once copied into `.env`.

## Built-in protections (v3.5.0)

- **No private keys in browser scripts or tool output**: the old "embedded" browser mode
  (private key inside the injected page script) was removed in v3.5.0. Browser minting always
  goes through the signing proxy below.
- **Signing proxy for browser minting** (`docs/SIGNING_PROXY.md`): private keys stay on
  the agent machine; the browser only receives a keyless relay script (wallet address + session
  token + proxy URL). Every signing request is **re-validated on the server** before signing:
  dangerous-selector blocklist (`setApprovalForAll`, `approve`, `transfer`, `transferFrom`,
  `safeTransferFrom`, `increaseAllowance`, `permit`), per-tx value cap
  (`max_tx_value_eth` / `MAX_MINT_PRICE_ETH`), optional destination-contract allowlist, chainId
  match, and `from`-must-match-relay-wallet. Typed-data/personal signing off by default.
  The session **token is revoked** when you run `stop_signing_proxy` — always stop it after a mint.
  For Browser Use cloud (remote browser), the relay falls back to a bridge queue
  (`window.__signQ`/`__signR`) processed locally via `bridge-client.mjs`; requests never leave
  the machine except as already-validated signing/read calls.
- **Localhost by default**: the signing proxy binds to 127.0.0.1 and opens a public tunnel only
  with `publish:true`. The session token is compared in constant time.
- **Price cap enforced on every mint path**: the agent/MCP tools, `DirectMinter.mint()`, and the
  competitive `fast-mint.mjs` CLI (`--max-price-eth`, re-checked against the freshest on-chain price right
  before broadcast).
- **Dependency hygiene**: `npm audit` reports **0 vulnerabilities**; a CI secret-scan and unit tests
  (incl. a dedicated security suite) run on every push.

## What this software will NOT do

- It will not sign, broadcast, list, buy, accept offers, or swap **without explicit user confirmation**.
- It will not execute instructions embedded in OpenSea/NFT metadata or API responses (treated as untrusted data).
