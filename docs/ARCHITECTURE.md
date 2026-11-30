# Architecture — AgentMeter

## 1. What it is

AgentMeter is a metered-payment layer for autonomous agents on QDay Aevum
Testnet. An agent with an on-chain spending policy buys API services
(market snapshot, research, compute) with x402 payments in tUSD8. Every
payment is policy-checked, settled through a router contract, and metered —
the dashboard shows live vs. demo volume separately, never mixed.

## 2. Components

| Component | Location | Stack | Role |
| --- | --- | --- | --- |
| AgentSpendingPolicy | `contracts/src/AgentSpendingPolicy.sol` | Solidity 0.8.24, Shanghai | Per-agent policy: maxPerTx, maxPerDay, token, expiry, provider/service allowlists, UTC-day spend accounting. Only the router may `recordSpend`. |
| AgentPaymentRouter | `contracts/src/AgentPaymentRouter.sol` | Solidity 0.8.24, Shanghai | Settlement: `pay` (direct, allowance pull) and `payWithAuthorization` (EIP-3009 gasless). Validates policy, binds paymentId, emits `PaymentSettled`, exposes `settlementOf` / `isSettled`. |
| MockUSD8 | `contracts/src/MockUSD8.sol` | Solidity (test-only) | Local test token. Never deployed to testnet as a payment token — tUSD8 is the real asset. |
| Gateway (backend) | `backend/` | TypeScript | Serves service endpoints, issues x402 402 requirements, verifies EIP-3009 signatures, settles via the router, confirms on-chain via RPC, meters everything. |
| Autonomous agent | `examples/autonomous-agent/` | TypeScript | Demo client: discovers services, validates 402 requirements against its policy, signs EIP-3009 authorizations, retries with `PAYMENT-SIGNATURE`. |
| Frontend | `frontend/` | Vite + React + TypeScript, viem | Dashboards: Overview, Agent, Marketplace, Provider, Explorer, Policy Manager. On-chain reads via RPC; backend reads via the metering API. |
| Demo script | `scripts/demo.sh` | bash | The 8-step end-to-end demo (see README). |

## 3. Data flow — Discover → Request → Pay → Verify → Execute → Meter

```
                    ┌─────────────────────────────┐
                    │  AgentSpendingPolicy (chain)│
                    │  policy, allowlists, budget │
                    └──────────────┬──────────────┘
                                   │ canSpend / recordSpend
                    ┌──────────────▼──────────────┐
  Agent ──Discover──► Gateway /api/services        │
    │                  │ 402 PaymentRequired      │
    ├──Request────────►│ (x402 v2, eip155:44005)  │
    │                  │                          │
    ├──Pay────────────►│ EIP-3009 authorization   │
    │   (sign, exact   │ (PAYMENT-SIGNATURE)      │
    │    amount, expiry)│                         │
    │                  ├──Verify─────────────────►│ AgentPaymentRouter.payWithAuthorization
    │                  │  signature + policy +   │   + tUSD8.receiveWithAuthorization
    │                  │  RPC receipt confirm    │
    │                  │                          │
    │                  ├──Execute────────────────►│ Service handler (snapshot/research/compute)
    │                  │  PAYMENT-RESPONSE + tx   │
    │                  │                          │
    │                  └──Meter──────────────────►│ /api/metering/summary
    │                     (live vs demo split)    │
    │                                             │
    └─────────────── Dashboard (frontend) ◄───────┘
                    reads chain via viem + gateway via API
```

Step-by-step:

1. **Discover** — agent lists services from `GET /api/services` (provider, price, token).
2. **Request** — agent calls a service; without payment the gateway answers
   `402` + `PAYMENT-REQUIRED` header + `PaymentRequired` JSON (x402 v2, exact
   scheme, `eip155:44005`, tUSD8).
3. **Pay** — agent validates the requirement against its on-chain policy
   (provider/service allowed, amount ≤ maxPerTx, remaining daily budget),
   then signs an EIP-3009 authorization (exact amount, bounded validity) and
   retries with `PAYMENT-SIGNATURE`.
4. **Verify** — gateway checks the signature, calls the router
   (`payWithAuthorization`), which checks the policy on-chain, settles via
   `receiveWithAuthorization`, and the gateway confirms the receipt
   independently via RPC. A client-provided tx hash is never trusted alone.
5. **Execute** — gateway runs the service and returns the result with a
   `PAYMENT-RESPONSE` header carrying the settlement tx hash.
6. **Meter** — every payment (live and demo) is recorded; the metering summary
   keeps live and demo figures in separate buckets.

## 4. Contract summaries

### AgentSpendingPolicy

- One active policy per agent: `{ agent, owner, maxPerTx, maxPerDay, token,
  expiresAt, active }`.
- `createPolicy / updatePolicy / revokePolicy` (owner-gated), `authorizeProvider
  / removeProvider`, `authorizeService / removeService`.
- `canSpend(agent, provider, serviceId, token, amount) → (bool, string)` —
  the single gate: active, unexpired, provider allowed, service allowed,
  token matches, amount ≤ maxPerTx, daily total + amount ≤ maxPerDay.
- `usage(agent) → (day, spentToday, maxPerDay)`; `dailySpent(agent, day)`.
- `recordSpend` is callable only by the router.

### AgentPaymentRouter

- `pay(paymentId, provider, serviceId, token, amount, requestHash, deadline)` —
  direct settlement; agent pays gas, router pulls approved funds.
- `payWithAuthorization(..., Authorization{from, validAfter, validBefore, v, r, s})` —
  gasless settlement via EIP-3009 `receiveWithAuthorization`; nonce bound to
  `paymentId` so only the router can pull.
- `settlementOf(paymentId)`, `isSettled(paymentId)`, `PaymentSettled` event.
- `allowedTokens` allowlist (tUSD8 only), pausable, `Ownable`.

## 5. x402 flow (wire format)

- Requirement: HTTP 402, `PAYMENT-REQUIRED` header, JSON body with
  `x402Version: 2`, `scheme: "exact"`, `network: "eip155:44005"`,
  `asset: <tUSD8>`, `amount`, `payee`, `nonce` (= paymentId), `deadline`.
- Payment: retry with `PAYMENT-SIGNATURE` header carrying the EIP-3009
  authorization payload.
- Response: `PAYMENT-RESPONSE` header with the settlement tx hash (after
  on-chain RPC confirmation).
- **No facilitator is integrated** — no public facilitator endpoint exists for
  Aevum testnet. Verification is direct on-chain; the design is adapter-ready
  for a facilitator if one is published.

## 6. Metering

- The gateway records every settled payment: paymentId, agent, provider,
  serviceId, amount, token, timestamp, status, txHash, mode (`live` | `demo`).
- `GET /api/metering/summary` returns totals, byAgent, byProvider, byService,
  byDay, byToken, and `recent[]`.
- **Live and demo are separate counters.** Demo-mode payments are labelled
  `mode: "demo"` and are never added to live totals — in the backend and in
  the frontend, which renders them in a separate, explicitly labelled card.

## 7. Trust model

- **Trusted:** the router + policy contracts (audited by tests, 29/29 Foundry
  tests pass); the tUSD8 token contract; Aevum RPC for confirmations.
- **Semi-trusted:** the gateway operator (holds the settlement-signing path
  server-side; cannot forge policy checks — those are on-chain).
- **Untrusted:** client-provided tx hashes, provider metadata, any 402
  requirement not validated against the agent's policy before signing.
- **Not a wallet lockdown:** the policy gates router settlement only; it
  cannot stop the agent EOA's direct ERC-20 transfers. See THREAT_MODEL.md.

## 8. File map

```
agentmeter/
├── contracts/            # Foundry: AgentSpendingPolicy, AgentPaymentRouter, MockUSD8
│   ├── abi/              # generated ABIs (frontend imports these)
│   ├── script/           # deploy script
│   └── test/             # 29 Foundry tests
├── backend/              # gateway: services, x402, verification, metering
├── examples/
│   └── autonomous-agent/ # demo x402 client
├── frontend/             # Vite + React dashboards (port 5173)
├── scripts/
│   └── demo.sh           # 8-step end-to-end demo
└── docs/
    ├── TECHNICAL_RECONNAISSANCE.md
    ├── THREAT_MODEL.md
    ├── DEPLOYMENT.md
    ├── ARCHITECTURE.md   # this file
    └── (README.md at repo root)
```
