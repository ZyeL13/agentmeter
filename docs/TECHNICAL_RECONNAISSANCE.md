# Technical Reconnaissance — AgentMeter on QDay Aevum Testnet

> All network facts below were verified live on 30 Nov 2026 unless marked
> **unverified**. Nothing in this document invents an endpoint, address, or
> capability that was not observed or published.

## 1. Network configuration (verified)

| Item | Value | How verified |
| --- | --- | --- |
| Network | QDay Aevum Testnet | docs.qday.info |
| Chain ID | 44005 (`0xABE5`) | live `eth_chainId` → `0xabe5`, 30 Nov 2026 |
| RPC (HTTPS) | `https://rpc-test.qday.info` | live calls, 30 Nov 2026 |
| WebSocket | **none** — HTTPS only | QDay docs; no WS endpoint published. Poll, do not subscribe. |
| Explorer | `https://explorer-test.qday.info` (Blockscout) | live, stats page up |
| Gas token | tQDAY, ~1 gwei | live explorer stats: gas 1.0 gwei, 30 Nov 2026 |
| EVM version | Shanghai | QDay docs. **No Cancun opcodes** (no `PUSH0`/`MCOPY`/transient storage). |
| Transaction type | Legacy (type 0) | QDay docs / starter kit. Do not send type-2 txs. |
| `eth_getLogs` range | max 1000 blocks per call | QDay docs. Paginate event scans. |
| Block height (30 Nov 2026) | ~4,497,456 | live RPC |
| Addresses on chain (30 Nov 2026) | ~13,448 | live explorer stats |
| Multicall3 | `0xcA11bde05977b3631167028862bE2a173976CA11` | canonical Multicall3 deployment address |

## 2. tUSD8 (payment token, verified live)

| Item | Value |
| --- | --- |
| Address | `0x456569838f1d43009A91ebA4263147Afd7233483` |
| Decimals | 6 (`decimals()` → 6, live) |
| Code | present on-chain (live `eth_getCode`) |
| Standard | USDC-style: ERC-20 + EIP-2612 `permit` + EIP-3009 `transferWithAuthorization` / `receiveWithAuthorization` |
| EIP-712 domain | name `"tUSD8"`, version `"2"` |
| Faucet | web `faucet.qday.info` and Discord `/faucet`: 1 tQDAY + 5 tUSD8, once per Discord account + once per address, requires Verified role |
| Faucet contract | `0xE5074CBbd046AFb491EB8692abD6cF7ECCC6dEE5` |

## 3. x402 — actual integration flow

### What the standard says vs. what exists

The QDay wiki states an x402 facilitator is "live on Aevum testnet", but **no
public facilitator endpoint URL is published anywhere** (docs say endpoints
"will be published"). No facilitator URL could be found in the QDay docs, the
wiki, or the starter kit as of 30 Nov 2026.

**AgentMeter therefore does NOT integrate a facilitator.** The implementation
uses:

1. **x402 v2 wire format** (client ↔ gateway, no facilitator):
   - Unpaid request → HTTP `402` + `PAYMENT-REQUIRED` header + `PaymentRequired`
     JSON body (`x402Version: 2`, `scheme: "exact"`, `network: "eip155:44005"`,
     asset = tUSD8, amount, payee, nonce/paymentId, deadline).
   - Client signs an EIP-3009 authorization and retries with a
     `PAYMENT-SIGNATURE` header.
   - Gateway verifies the signature, settles via `receiveWithAuthorization`
     through the AgentPaymentRouter, confirms receipt **on-chain via RPC**
     before releasing the response, and returns a `PAYMENT-RESPONSE` header
     with the settlement tx hash.
2. **Direct on-chain verification adapter** (the live path): signature check +
   router settlement + independent RPC confirmation of the settlement tx.
   A client-provided tx hash is **never** accepted without independent RPC
   verification.

### Facilitator status

- **Not integrated.** The codebase is adapter-ready: a facilitator client can
  be added behind the verification interface when QDay publishes an endpoint,
  without changing the wire format or the router.
- Do not invent or hard-code a facilitator URL.

## 4. Contract design constraints

- **Solidity 0.8.24, EVM Shanghai.** OpenZeppelin 5.4.0 with the
  **storage-based** `ReentrancyGuard` — transient-storage contracts
  (`ReentrancyGuardTransient`, `TransientSlot`) are forbidden on Shanghai.
- **Allowance / router-pull model.** The agent approves the router (exact
  amounts recommended); the router pulls funds via `transferFrom` /
  `receiveWithAuthorization`. Policy enforcement happens in the router before
  settlement — the policy gates the only settlement path; it does not (and
  cannot) control an EOA's arbitrary ERC-20 transfers.
- **Nonce binding.** Each payment is bound to a unique `paymentId` (nonce);
  `receiveWithAuthorization` is used, not `transferWithAuthorization`, so only
  the router can pull the authorized funds (starter-kit pattern).
- **Service IDs** are `keccak256("market-snapshot" | "research" | "compute")`.
- **Prices (tUSD8 base units, 6 decimals):** market-snapshot `10_000`
  (0.01), research `50_000` (0.05), compute `20_000` (0.02).
- **Daily accounting** is keyed by UTC day (`block.timestamp / 86400`).

## 5. Available official tooling

- **Foundry** (forge/cast) — contracts built and tested with it: 29/29 tests pass.
- **viem** — used by the frontend for on-chain reads and calldata encoding.
- **aevum-starter-kit** (MIT, <https://github.com/qday-io/aevum-starter-kit>) —
  `Checkout.sol` + pay-gasless example; the nonce-bound
  `receiveWithAuthorization` pattern is adapted from it and credited in the
  README. The whole kit was **not** cloned.

## 6. Unavailable / not-open features

| Feature | Status |
| --- | --- |
| ERC-8004 agent registry | In internal testing, **not open** for this challenge. Name→address mapping lives in AgentMeter's own contracts. |
| Public x402 facilitator endpoint | Not published (see §3). Not integrated. |
| Explorer contract verification | **Broken** on `explorer-test.qday.info` — do not attempt. Share contract addresses + source commit instead. |
| QDay SDK | Not generally available as of 30 Nov 2026. |
| ERC-4337 session keys / paymaster | Exist on testnet, but AgentMeter does **not** fake them. Policy enforcement is via the router allowance model. |
| WebSocket RPC | Not available (see §1). |

## 7. Unverified assumptions (explicitly marked)

- **Facilitator URL / behaviour** — unverified; no public endpoint exists to test against.
- **Paymaster / session-key behaviour on Aevum** — unverified; not used by this project.
- **Backend metering endpoints** — specified by internal API contract
  (`GET /api/metering/summary` etc.); live behaviour unverified until the
  backend is running against the gateway.
- **Faucet rate limits beyond the published ones** — the "once per Discord
  account + once per address" rule is as published; actual enforcement
  behaviour has not been tested by this project.
- **Any mainnet behaviour** — this project targets Aevum testnet only; nothing
  here has been verified on any mainnet.

## Sources

- QDay docs: `docs.qday.info` (chain config, Shanghai, legacy txs, log range, faucets)
- QDay wiki / `qday.info` (x402 facilitator status — "live" claimed, no URL published)
- aevum-starter-kit: <https://github.com/qday-io/aevum-starter-kit> (Checkout.sol, pay-gasless)
- Live RPC checks 30 Nov 2026: `eth_chainId` → `0xabe5`, block ~4,497,456,
  `decimals()` → 6, code present at the tUSD8 address, explorer stats
  (gas 1.0 gwei, ~13,448 addresses)
