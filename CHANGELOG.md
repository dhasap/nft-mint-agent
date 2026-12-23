# Changelog

All notable changes to this project are documented here.
Format based on [Keep a Changelog](https://keepachangelog.com/); versioning follows [SemVer](https://semver.org/).

## [Unreleased]

## [3.5.0] - 2026-12-23

### Security
- **Removed the "embedded" browser mode.** It put raw private keys into the injected page
  script, which was also returned in tool output (and so in agent transcripts/logs).
  `browser_mint` now always uses the signing proxy; `generateBrowserMintScripts` throws
  without one. The unused in-page guard, the ethers CDN loader and the dead
  `generateMintDetectionScript` (which used the contract address as an RPC URL) are gone.
- **Signing proxy is localhost-only by default.** `start_signing_proxy` / `browser_mint`
  open a public cloudflared tunnel only with `publish:true` (was on by default). Cloud
  browsers use the bridge flow. Token check is now constant-time.
- `bridge-client.mjs` URL-encodes the token and can read it from `data/signing_proxy.json`
  (no need to pass it on the command line).

### Fixed
- **Listing (Seaport):** signed orders were always invalid. Now uses the Seaport 1.6
  address, includes `counter` in the EIP-712 type (read via `getCounter`), adds the
  collection's required fees, approves the OpenSea conduit instead of Seaport, and posts to
  `POST /api/v2/orders/{chain}/seaport/listings` with `protocol_address`.
- **fast-mint RBF:** tracks every broadcast hash for the nonce, so an earlier version that
  mines is reported as success; stops RBF when the gas cap leaves no room for a valid
  (>=10%) replacement; a plain "transaction underpriced" is no longer treated as success;
  a benign RPC answer no longer hides a real acceptance from another RPC.
- **fast-mint `--qty max`:** a wallet that already hit its per-wallet limit is skipped
  instead of aborting every wallet.
- fast-mint warns when the max-fee cap is at/below the base fee (tx could never be included).
- fast-mint: the old positional form (always failed for lack of a contract) now gives a
  clear usage error.
- Scheduler: `saleStartTime()` / `mintStart()` probes now work (were missing from the ABI);
  jobs left in `executing` after a crash are marked failed; job and proxy state files are
  resolved from the package root instead of `process.cwd()`.
- Signing proxy launcher uses the package root and the current Node binary.
- `mint_nft`: priority fee is capped at the (possibly user-capped) max fee.
- Retry helper: numeric `err.code` no longer throws; HTTP status codes match as whole numbers.
- `browser_mint` message pointed at the wrong script index when `wallet_indices` was not 0-based.
- `mcp-hermes.mjs` works on Windows (`pathToFileURL`); `mcp.json` points at `mcp-server.mjs`.
- `src/test.ts`: stray label removed; exits non-zero on failure.

### Changed
- Scraper and fast-mint identify as `nft-mint-agent` instead of a fake desktop Chrome user agent.
- Removed "bot" keywords and "competitive" wording; added a **Fair use** section and agent
  rules: respect each drop's per-wallet limits, allowlists and site protections.
- Removed one-off personal files (`plop-auto-mint.mjs`, `launch-mints.sh`) and internal
  workflow notes; replaced hardcoded `/root/...` paths.

### Added
- **Signing proxy for browser minting** — private keys NEVER enter the browser.
  `start_signing_proxy` / `stop_signing_proxy` / `get_signing_proxy_status` tools plus
  `browser_mint` `signing:"proxy"` mode. A local WebSocket signing server
  (`src/browser/proxy-server.ts`) re-validates every request server-side
  (dangerous-selector blocklist, per-tx value cap, contract allowlist, chainId,
  from-mismatch) before signing and broadcasting. Relay scripts are keyless and use
  **dual transport**: WebSocket for local browsers, automatic **bridge fallback**
  (`window.__signQ`/`__signR` + `bridge-client.mjs`) for Browser Use cloud where the
  page cannot reach 127.0.0.1. Embedded (legacy) mode unchanged. Tool count 16 → 19.
  Full guide: [`docs/SIGNING_PROXY.md`](docs/SIGNING_PROXY.md).
- **Robinhood Chain support** (chainId 4663): OpenSea/SeaDrop V1
  (`0x00005EA00Ac477B1030CE78506496e8C2dE24bf5`) verified deployed on-chain; explorer
  `robinhoodchain.blockscout.com`; RPC via GetBlock/public/sequencer.
  Listing (Seaport) not yet available on this chain (not deployed).
  Reference: [`references/robinhood-chain.md`](references/robinhood-chain.md).
- 9 new unit tests for the proxy path (keyless relay, bridge fallback, server-side
  `validateTxRequest`) — **52 tests total**, all passing.

### Fixed
- `MintScheduler` logs now go to **stderr**. Previously `console.log` polluted
  runner.mjs stdout and corrupted JSON tool output whenever pending scheduled jobs
  existed on disk.
- Infura WebSocket endpoint: correct URL is `wss://mainnet.infura.io/ws/v3/<KEY>`
  (the `/v3/` path answers HTTP 200 instead of a WS upgrade).
- Signing proxy tunnel handling: cloudflared quick tunnels return 404 from
  datacenter IPs — the bridge fallback makes the flow egress-independent; tunnel
  PID is now captured so `stop_signing_proxy` cleans it up.

## [3.4.0] - 2026-06-22

### Security
- **Browser injected provider hardened** (`src/browser/inject.ts`). The injected EIP-1193 provider previously signed/sent *any* request from the page. It now:
  - blocks asset-moving selectors (`setApprovalForAll`, `approve`, `transfer`, `transferFrom`, `safeTransferFrom`, `increaseAllowance`, `permit`) — common wallet-drain vectors;
  - enforces a per-tx **value cap** (defaults to `MAX_MINT_PRICE_ETH`);
  - supports an optional **destination contract allowlist**;
  - **disables typed-data signing by default** (Seaport orders/permits can authorize transfers) — opt in via `allowOrderSigning`;
  - loads `ethers` from a **pinned CDN with Subresource Integrity (SRI)** instead of an unpinned URL.
- **`fast-mint.mjs` now enforces `MAX_MINT_PRICE_ETH`** (new `--max-price-eth` flag), checked at startup and again against the freshest on-chain price right before broadcast. Previously the competitive CLI had no price cap.
- **`DirectMinter.mint()`** enforces the price cap internally (defense-in-depth) instead of relying solely on the tool layer.
- **Wallet generation** (`src/wallet/generate.ts`) no longer prints private keys to stdout, writes output with `0600` permissions, and supports an **encrypted JSON keystore** (password via arg or `WALLET_ENCRYPT_PASSWORD`).
- **Dependencies**: upgraded to clear all advisories (`ws`, `form-data`, and dev-chain `esbuild`/`vite`/`vitest`). `npm audit` now reports **0 vulnerabilities**.

### Added
- 15 new security unit tests (`tests/security.test.ts`) executing the actual injected guard logic, the `DirectMinter` price cap, and a `fast-mint` cap regression check (43 tests total).

### Changed
- **Docs consolidated** — removed 4 redundant/duplicate agent-instruction files (`AGENT.md`, `AGENT_HERMES.md` (byte-identical), `AGENT_CLAUDE_CODE.md`, `AGENT_GENERIC.md`) and a stale root reference stub. Agents now read one router ([`AGENTS.md`](AGENTS.md)) plus the authoritative [`SKILL.md`](SKILL.md). Added a documentation map to the README.
- **CI** now tests on Node 20 & 22 (dropped EOL Node 18); added `engines: ">=20"`. `vitest@4` requires Node 20+.

## [3.3.0] - 2026-06-22

### Added
- **MCP server** (`mcp-server.mjs`, `npm run mcp`) exposing the tools over the Model Context Protocol with validated JSON Schemas, **per-tool safety annotations** (`readOnlyHint`/`destructiveHint`), and an opt-in **`MCP_READONLY`** mode that hides execution tools. See [`docs/MCP.md`](docs/MCP.md).
- Argument **validation in `runner.mjs`** — required-param checks, type checks, unknown-param detection, and self-correcting error output for agents.
- **Test suite (Vitest)** with 28 unit tests covering gas params, RBF bump (>=10% replacement), `defaultGasLimit`, the URL parser, concurrency/retry utils, and config — wired into CI via `npm test`.
- Extracted pure gas helpers into `lib/fastmint-gas.mjs` (unit-testable).
- **Opt-in WebSocket block-active trigger** for `fast-mint` (`--ws-active`, needs `RPC_WS_URL`) that fires the instant a block timestamp shows the drop is active — avoids both `NotActive` reverts and lateness. Default stays the proven timer path. Persistent socket warmer keeps broadcast RPC connections hot during the wait.
- Security automation: **Dependabot** (npm + actions) and a **Gitleaks** CI job, plus a targeted private-key/mnemonic scan and `npm audit`.
- Professional repo scaffolding: `LICENSE` (MIT), `SECURITY.md`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `AGENTS.md`, GitHub issue/PR templates, and CI.
- `docs/QUICKSTART.md` agent cheat sheet and a hardened decision tree in `SKILL.md`.

### Fixed
- Stale `v2.1` banner in `src/index.ts` → `v3.3`.
- CI secret-scan false positives on legitimate 64-hex constants (`zoneHash`, `conduitKey`, test tx hash) — scan now targets real key/mnemonic assignments.

### Changed
- `fast-mint.mjs` low-latency rewrite (see 3.2.x perf notes): parallel pre-signing, multi-RPC fan-out with keep-alive socket pre-warm, raw `eth_sendRawTransaction`, RBF auto re-broadcast, clock calibration, and a higher mode-scaled priority fee (aggressive default 2 → 5 gwei).
- Synced all docs to the new fast-mint flags and priority defaults.

## [3.2.0] - 2026-06-08
- Hardened SeaDrop fast minting; OpenSea read-only discovery lessons; SEO README.

## [3.0.0] - 2026-06-03
- 25 bug fixes + PRD optimizations.

## [2.1.0] - 2026-05-19
- Browser-based minting (2 new tools), scheduled auto-minting (4 new tools).

## [1.0.0] - 2026-05-19
- Initial release: NFT minting Hermes skill.
