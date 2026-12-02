# AgentMeter — Metered x402 Payments for Autonomous Agents

**Track: Decentralized Payments · Aevum Builder Challenge #1 · QDay Aevum Testnet (chain 44005)**

An autonomous agent should be able to buy API services with stablecoins — but only within a budget its owner set, only from providers its owner approved, and with every payment metered and verifiable on-chain. AgentMeter is that layer: an on-chain spending policy + payment router, an x402 (v2) gateway, a demo agent client, and a dashboard — live on QDay Aevum Testnet, paying in tUSD8.

- **Live demo:** https://agentmeter-one.vercel.app
- **Demo video (60s, recorded from the live site, with English narration):** https://www.youtube.com/watch?v=uc7bvXRG9Xo
- **Repo:** https://github.com/ZyeL13/agentmeter

## The problem

Autonomous agents that pay for services need three things that don't exist together today:

1. **A budget that actually binds** — per-transaction and daily caps enforced on-chain, not just in the agent's prompt.
2. **Pay-per-use without a facilitator dependency** — x402 payments that settle and verify directly on-chain.
3. **Metering you can trust** — live volume and demo volume kept strictly separate, every payment traceable to a settlement transaction.

## How it works

1. **Fund** — the agent wallet holds tQDAY (gas) + tUSD8.
2. **Create policy** — the owner sets maxPerTx / maxPerDay and authorizes the provider + services for the agent, on-chain in `AgentSpendingPolicy`.
3. **Discover** — the agent lists services from `GET /api/services`.
4. **Request** — the agent calls `market-snapshot`; the gateway answers **402** with the x402 v2 payment requirement.
5. **Validate** — the agent checks the requirement against its policy (provider, service, amount, deadline) *before* signing anything. An over-budget request stops here, without a signature.
6. **Pay** — the agent signs an exact-amount EIP-3009 authorization; the gateway settles via `AgentPaymentRouter.payWithAuthorization` and confirms the receipt on-chain via RPC.
7. **Execute** — the gateway returns the service result with a `PAYMENT-RESPONSE` header carrying the settlement tx hash.
8. **Meter** — the payment appears in the dashboard; live and demo volumes are shown in separate, explicitly labelled counters.

## What's in the repo

- **Contracts** (`contracts/`, Foundry, solc 0.8.24, EVM Shanghai): `AgentSpendingPolicy` (per-agent budget + allowlists, UTC-day accounting) and `AgentPaymentRouter` (settlement via `pay` and gasless `payWithAuthorization`, paymentId-bound nonces, exactly-once settlement). **29/29 forge tests pass.**
- **Gateway** (`backend/`, TypeScript/viem): service endpoints, x402 v2 402 requirements, EIP-3009 verification, on-chain settlement + RPC confirmation, metering with live/demo split. **47/47 vitest tests pass.**
- **Agent** (`examples/autonomous-agent/`): discovers services, validates 402 requirements against its policy, signs exact-amount authorizations. **10/10 vitest tests pass.**
- **Frontend** (`frontend/`, React + Vite): Overview, Agent Dashboard, Service Marketplace, Provider Dashboard, Transaction Explorer, Policy Manager.

Three paid services: `market-snapshot` 0.01 tUSD8, `compute` 0.02 tUSD8, `research` 0.05 tUSD8.

## Live proof on Aevum testnet (30 Nov 2026)

- **AgentSpendingPolicy:** `0x455a6AF9CCE490905cD2FE41CBE14AA247Ea7e2D` — [explorer](https://explorer-test.qday.info/address/0x455a6AF9CCE490905cD2FE41CBE14AA247Ea7e2D)
- **AgentPaymentRouter:** `0xEd2E4fD93a0A966cb537A58B3fE1EcC0e6ef6C1e` — [explorer](https://explorer-test.qday.info/address/0xEd2E4fD93a0A966cb537A58B3fE1EcC0e6ef6C1e)
- Deployed block 4499837. tUSD8: `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals).
- **Settled payment #1:** agent bought `market-snapshot` (0.01 tUSD8), tx [`0x3169390e1e215e28672cd2333e8e6cf74706ed02954066ea480be66ca109a2cd`](https://explorer-test.qday.info/tx/0x3169390e1e215e28672cd2333e8e6cf74706ed02954066ea480be66ca109a2cd) (block 4499985, status 0x1).
- **Settled payment #2:** same service via the public VPS gateway, tx [`0x2111b767d2575aafce55f563afd99713f910cbb2299b45bd0b57d298a686bd76`](https://explorer-test.qday.info/tx/0x2111b767d2575aafce55f563afd99713f910cbb2299b45bd0b57d298a686bd76) (block 4502901, status 0x1).
- **Live metering: 2 payments, 0.02 tUSD8 total. Demo volume: 0.** The dashboard shows both, separately labelled, at the live demo link above.
- A tight-policy agent (maxPerTx 0.03) requesting `research` (0.05) is rejected by policy *before* signing — verified in the same run.

## Honest limits (what this is NOT)

- **No x402 facilitator integration.** QDay's docs say the facilitator is live but publish no public endpoint anywhere, so there is nothing to integrate with. AgentMeter uses the x402 v2 wire format (402 / PAYMENT-SIGNATURE / PAYMENT-RESPONSE) with a direct on-chain verification adapter; the facilitator adapter is an honest stub, ready to wire in when an endpoint is published.
- **No ERC-8004 registry** — the registry is internal-testing only; agent identity/allowlists live in our own policy contract instead.
- **No ERC-4337 / session keys** — the allowance + router model is used instead, and the code says so.
- **Explorer contract verification is broken** on the Aevum testnet explorer, so we share addresses + commit instead of verification links.
- The demo shows two real testnet settlements. That is the entire on-chain volume — nothing here is presented as production usage.

## Run it yourself

```bash
# Contracts
cd contracts && forge test            # 29/29 pass
# Gateway (http://localhost:3001)
cd backend && npm install && npm run dev
# Frontend (http://localhost:5173)
cd frontend && npm install && npm run dev
# Demo — the 8-step end-to-end flow on a local chain
bash scripts/demo.sh
```

Full detail: `docs/ARCHITECTURE.md`, `docs/THREAT_MODEL.md`, `docs/DEPLOYMENT.md`, `docs/FINAL_ENGINEERING_REPORT.md`, `docs/TECHNICAL_RECONNAISSANCE.md`.

## Credits

The nonce-bound `receiveWithAuthorization` settlement pattern is adapted from the [aevum-starter-kit](https://github.com/qday-io/aevum-starter-kit) (`Checkout.sol` + pay-gasless example, MIT). Built on QDay Aevum Testnet — docs at `docs.qday.info`.

## Team

Solo builder — zyel. Experience level: Junior (1-2 years).
