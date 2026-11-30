# AgentMeter — Metered x402 Payments for Autonomous Agents

> **Aevum Builder Challenge #1** — deadline **11 Dec 2026, 16:00 HKT**.
> Built for QDay Aevum Testnet (chain 44005).

An autonomous agent should be able to buy API services with stablecoins —
but only within a budget its owner set, only from providers its owner
approved, and with every payment metered and verifiable on-chain.

AgentMeter is that layer: an on-chain spending policy + payment router, an
x402 (v2) gateway, a demo agent client, and a dashboard — on QDay Aevum
Testnet, paying in tUSD8.

## Problem

Autonomous agents that pay for services need three things that don't exist
together today:

1. **A budget that actually binds** — per-transaction and daily caps enforced
   on-chain, not just in the agent's prompt.
2. **Pay-per-use without a facilitator dependency** — x402 payments that
   settle and verify directly on-chain.
3. **Metering you can trust** — live volume and demo volume kept strictly
   separate, every payment traceable to a settlement transaction.

## Architecture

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
    │                  ├──Execute────────────────►│ Service handler
    │                  │  PAYMENT-RESPONSE + tx   │
    │                  │                          │
    │                  └──Meter──────────────────►│ /api/metering/summary
    │                     (live vs demo split)    │
    │                                             │
    └─────────────── Dashboard (frontend) ◄───────┘
```

- **Contracts** (`contracts/`): `AgentSpendingPolicy` (per-agent budget +
  allowlists, UTC-day accounting) and `AgentPaymentRouter` (settlement via
  `pay` and gasless `payWithAuthorization`, paymentId-bound nonces).
- **Gateway** (`backend/`): service endpoints, x402 v2 402 requirements,
  EIP-3009 verification, on-chain settlement + RPC confirmation, metering.
- **Agent** (`examples/autonomous-agent/`): discovers services, validates
  402 requirements against its policy, signs exact-amount authorizations.
- **Frontend** (`frontend/`): Overview, Agent Dashboard, Service
  Marketplace, Provider Dashboard, Transaction Explorer, Policy Manager.

Full detail: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).
Recon: [docs/TECHNICAL_RECONNAISSANCE.md](docs/TECHNICAL_RECONNAISSANCE.md).
Threat model: [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).
Deployment: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Quickstart

```bash
# Contracts — Foundry (solc 0.8.24, EVM Shanghai)
cd contracts
forge test            # 29/29 pass

# Backend — gateway on http://localhost:3001
cd backend
npm install
npm run dev

# Frontend — dashboard on http://localhost:5173
cd frontend
npm install
npm run dev           # production build: npm run build

# Demo — the 8-step end-to-end flow
bash scripts/demo.sh
```

Copy `.env.example` files to `.env` in each package and fill in deployed
addresses (see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)).

## Demo flow (the 8-step centerpiece)

1. **Fund** — agent wallet funded from the Aevum faucet (1 tQDAY + 5 tUSD8).
2. **Create policy** — owner sets maxPerTx / maxPerDay and authorizes the
   provider + services for the agent.
3. **Discover** — agent lists services from `GET /api/services`.
4. **Request** — agent calls `market-snapshot`; gateway answers **402** with
   the x402 payment requirement.
5. **Validate** — agent checks the requirement against its policy (provider,
   service, amount, deadline) before signing anything.
6. **Pay** — agent signs an exact-amount EIP-3009 authorization; gateway
   settles via the router and confirms the receipt on-chain via RPC.
7. **Execute** — gateway returns the service result with a `PAYMENT-RESPONSE`
   header carrying the settlement tx hash.
8. **Meter** — the payment appears in the dashboard; live and demo volumes
   are shown in separate, explicitly labelled counters.

## Services & prices (tUSD8, 6 decimals)

| Service | Service ID | Price |
| --- | --- | --- |
| market-snapshot | `keccak256("market-snapshot")` | 0.01 tUSD8 (`10_000`) |
| research | `keccak256("research")` | 0.05 tUSD8 (`50_000`) |
| compute | `keccak256("compute")` | 0.02 tUSD8 (`20_000`) |

## Environment variables

See root [.env.example](.env.example) and per-package `.env.example` files.
Key values: `VITE_GATEWAY_URL`, `VITE_RPC_URL`
(`https://rpc-test.qday.info`), `VITE_ROUTER_ADDRESS`,
`VITE_POLICY_ADDRESS`, `VITE_TUSD8`
(`0x456569838f1d43009A91ebA4263147Afd7233483`), `VITE_CHAIN_ID=44005`.

## Test commands

```bash
cd contracts && forge test        # 29/29 Foundry tests
cd backend && npm test             # gateway tests (if present)
cd frontend && npm run build       # tsc + vite build (verified passing)
```

## Honest status

| Item | Implemented | Locally tested | Testnet verified | Not implemented |
| --- | --- | --- | --- | --- |
| Contracts (Policy + Router) | ✅ | ✅ 29/29 forge tests | ✅ deployed 30 Nov 2026: Policy `0x455a…7e2D`, Router `0xEd2E…6C1e` | — |
| x402 v2 wire format (402 / PAYMENT-SIGNATURE / PAYMENT-RESPONSE) | ✅ | ✅ (backend) | ✅ live 402 → pay → 200 + PAYMENT-RESPONSE, tx `0x3169390e…a2cd` | — |
| On-chain verification adapter (signature + router + RPC confirm) | ✅ | ✅ (backend) | ✅ settlement receipt verified on-chain (status `0x1`, block 4499985) | — |
| Direct `pay` + gasless `payWithAuthorization` | ✅ | ✅ forge tests | ✅ `payWithAuthorization` settled live via relayer | — |
| Metering API + frontend dashboards | ✅ | ✅ frontend build | ✅ live metering: 2 payments / 20,000 volume (0.02 tUSD8), demo 0 | — |
| Live RPC / tUSD8 reads (chain 44005, decimals 6) | ✅ | ✅ 30 Nov 2026 | ✅ read-only | — |
| Testnet deployment (contracts live) | ✅ | ✅ | ✅ deployed 30 Nov 2026, block 4499837 | — |
| x402 facilitator integration | ❌ | — | ❌ | ✅ not integrated — no public facilitator endpoint published; adapter-ready |
| ERC-8004 registry | ❌ | — | ❌ | ✅ registry is internal-only; mapping lives in our contracts |
| Explorer contract verification | ❌ | — | ❌ | ✅ explorer verification is broken; share addresses + commit instead |

"Testnet verified" means observed live on Aevum testnet. Contracts deployed
30 Nov 2026 (block 4499837) and two payments have settled live on testnet
(settlement txs `0x3169390e…a2cd` and `0x2111b767…bd76`); the live demo is at
https://agentmeter-one.vercel.app. Nothing here claims more than that.

## Credits

- The nonce-bound `receiveWithAuthorization` settlement pattern is adapted
  from the [aevum-starter-kit](https://github.com/qday-io/aevum-starter-kit)
  (`Checkout.sol` + pay-gasless example, MIT). The kit was not cloned; the
  pattern is credited here and in
  [docs/TECHNICAL_RECONNAISSANCE.md](docs/TECHNICAL_RECONNAISSANCE.md).
- Built on QDay Aevum Testnet — docs at `docs.qday.info`.

## License

MIT — see [LICENSE](LICENSE).
