# AgentMeter — Final Engineering Report

**Aevum Builder Challenge #1 (QDay) — deadline 11 Dec 2026, 16:00 HKT**
**Report date:** 30 Nov 2026, ~15:15 WIB. Repo: `~/workspace/agentmeter/` (git, MIT).
**Status snapshot:** locally complete and verified. **Testnet deployment NOT done — blocked on faucet funding** (see §8).

## 1. Product overview

AgentMeter is a programmable payment and usage-metering layer for autonomous
AI agents on QDay Aevum Testnet. An agent discovers a service, gets an HTTP
402 with an x402 v2 payment requirement, validates it against its on-chain
spending policy, pays in tUSD8, and receives the service only after the
provider independently verifies settlement on-chain. Every payment is metered.

Services (demo prices, configurable): market-snapshot 0.01 tUSD8, compute
0.02 tUSD8, research 0.05 tUSD8.

## 2. Architecture

```
Agent → GET /api/services → request service → 402 PaymentRequired (x402 v2)
  → policy check (token, provider, serviceId, amount, expiry, daily budget)
  → sign EIP-3009 authorization (or direct router pay)
  → retry with PAYMENT-SIGNATURE
  → gateway verifies signature + policy, settles via AgentPaymentRouter
  → RPC receipt confirmation → service executes → PAYMENT-RESPONSE + tx hash
  → metering recorded (live and demo counters kept separate)
```

- `contracts/src/AgentSpendingPolicy.sol` — per-agent policy: owner, agent,
  maxPerTx, maxPerDay (UTC-day accounting), provider + service allowlists,
  token, expiry, active/revoked. `canSpend` view, `recordSpend` (router only).
- `contracts/src/AgentPaymentRouter.sol` — `pay` (allowance pull) and
  `payWithAuthorization` (EIP-3009 `receiveWithAuthorization`, nonce bound to
  `paymentId` so a signature cannot be reused for another payment).
  Exactly-once settlement per `paymentId`, ReentrancyGuard, Pausable.
  Only allowlisted tokens (tUSD8 by default).
- `contracts/src/MockUSD8.sol` — test-only 6-decimal ERC-20 with permit +
  EIP-3009, for local tests only.
- `backend/src/` — gateway (`server.ts`, `x402.ts`), on-chain verification
  adapter (`verify.ts`), services (`services.ts`), metering (`metering.ts`).
- `examples/autonomous-agent/src/` — discovery, policy read, 402 handling,
  pre-payment validation, EIP-3009 signing, retry, rejection path.
- `frontend/src/` — 6 pages (Overview, Agent, Marketplace, Provider,
  Explorer, Policy Manager), dark fintech theme, demo mode explicitly labeled.

Full detail: `docs/ARCHITECTURE.md`, `docs/TECHNICAL_RECONNAISSANCE.md`,
`docs/THREAT_MODEL.md`, `README.md`.

## 3. Repository structure

```
agentmeter/
  contracts/   src/{AgentSpendingPolicy,AgentPaymentRouter,MockUSD8}.sol
               test/AgentMeter.t.sol  script/{Deploy,Configure,DeployLocal}.s.sol
               foundry.toml (solc 0.8.24, evm_version shanghai)
  backend/     src/{server,x402,verify,services,metering,config}.ts  test/ (5 files)
  examples/autonomous-agent/  src/{agent,policy,eip3009}.ts  test/agent.test.ts
  frontend/    src/{App,api,chain,config}.tsx/ts  (Vite + React, proxy /api → :3001)
  docs/        TECHNICAL_RECONNAISSANCE.md  THREAT_MODEL.md  ARCHITECTURE.md
               DEPLOYMENT.md  FINAL_ENGINEERING_REPORT.md (this file)
  scripts/demo.sh  README.md  LICENSE (MIT)  .env.example
```

## 4. Contract test results — verified by main-agent re-run, 30 Nov 15:10 WIB

`cd contracts && forge test` → **29 passed, 0 failed, 0 skipped** (re-run by
the main agent, not taken from a builder report). `forge fmt --check` clean.
Coverage includes: create/update/revoke policy, authorized vs unauthorized
provider/service, per-tx limit, daily cap + day rollover, expired policy,
revoked policy, duplicate `paymentId`, EIP-3009 replay (same nonce twice),
wrong token, unauthorized caller (`recordSpend` router-only), settlement
balances, reentrancy attempt, paused router.

## 5. Backend test results — verified by main-agent re-run, 30 Nov 15:10 WIB

`cd backend && npm test` (vitest, 5 files) → **47 passed, 0 failed**.
Covers: 402 response shape, valid payment verification, invalid payment
rejection (wrong amount / token / provider / chain / expired / duplicate tx),
idempotency, retry behavior.

## 6. Agent + frontend results — verified by main-agent re-run, 30 Nov 15:11 WIB

- `examples/autonomous-agent`: vitest **10 passed, 0 failed** (success,
  budget exceeded, provider not allowed, invalid requirement, expired
  requirement, insufficient funds).
- `frontend`: `npm run build` **passes** (tsc + vite, 374 modules).
- `bash scripts/demo.sh` (anvil fork e2e, builder-run, exit 0): Phase 1
  relayer/EIP-3009 — BTC snapshot paid 10,000 base units, settled tx
  `0xba8818e0…104e2`, data returned with `PAYMENT-RESPONSE`. Phase 2 direct
  router `pay()` — settled tx `0x5fb368a5…56cbf`. Rejected case in both
  phases: research 50,000 vs policy maxPerTx 30,000 → stopped WITHOUT signing.

## 7. x402 integration details

- Wire format: x402 v2 — `402` + `PAYMENT-REQUIRED` header carrying
  `PaymentRequired` JSON (`x402Version: 2`, `scheme: "exact"`,
  `network: "eip155:44005"`, `asset` = tUSD8, amount in 6-decimal base
  units, `payTo` = router/provider, `maxTimeoutSeconds: 300`,
  `extra: {serviceId, paymentId, expiresAt}`); paid retry via
  `PAYMENT-SIGNATURE` header (EIP-3009 authorization); success returns
  `PAYMENT-RESPONSE` with the settlement tx hash.
- Settlement: EIP-3009 `receiveWithAuthorization` (not
  `transferWithAuthorization`, so only the router can pull the funds),
  nonce = `keccak256(paymentId)`.
- Verification: the gateway verifies the signature, the policy, and the
  on-chain receipt via RPC before releasing the response. A client-provided
  tx hash is never trusted on its own.
- **Facilitator: NOT integrated.** QDay's docs state an x402 facilitator is
  "live on Aevum testnet", but no public facilitator endpoint URL is
  published anywhere (docs say step-by-step endpoints "will be published").
  `verify.ts` ships an `OnChainAdapter` (live path) and a
  `FacilitatorAdapter` stub that throws "not configured — no public QDay
  facilitator endpoint published". No facilitator integration is claimed.

## 8. QDay deployment evidence

| Item | Value / status |
|---|---|
| Network (verified live 30 Nov) | Aevum Testnet, chain ID 44005 (`0xabe5`), RPC `https://rpc-test.qday.info`, block ~4,497,456 at check, gas ~1 gwei |
| tUSD8 (verified live) | `0x456569838f1d43009A91ebA4263147Afd7233483`, `decimals()` = 6, code present |
| Explorer | `https://explorer-test.qday.info` (HTTP 200; contract verification on the explorer is broken — share addresses + commit instead) |
| Deployer | `0xb00c88AD1A484DBbDA775808CeBAB684b24298e9`, key in `~/.aevum-deployer.key` (mode 600, outside repo, never committed) |
| Faucet (claimed 30 Nov ~15:16 WIB) | Discord `/faucet`: 1 tQDAY tx `0x57b903dd9c58a99c5bca86197fdc3dd4fd47b875475fede3a984d31c814cb535` + 5 tUSD8 tx `0xcc32e314d472f8cd529c2b31bc864cba170ead25cf76860fd0722c58fe5597d6`, both status `0x1`, block `0x44a93b` |
| AgentSpendingPolicy | `0x455a6AF9CCE490905cD2FE41CBE14AA247Ea7e2D`, deploy tx `0xc4ca4bf8a3a500236113730e79a41f65001763873e70b26311ace9c0c1ba8ad9`, block 4499837 |
| AgentPaymentRouter | `0xEd2E4fD93a0A966cb537A58B3fE1EcC0e6ef6C1e`, deploy tx `0x1ca5ebff037decf5852a0ae4f9849e7649d0d7a879b803d1066c45470305c563`, block 4499837 |
| Wiring `setRouter` | tx `0x767a35201a0bb77b9f2823c28acf8858171767104e4e054f701f9db7b682c1d9`, status `0x1`, block 4499837; verified: `router.token()` = tUSD8, `router.policy()` = Policy, `policy.router()` = Router, `policy.owner()` = deployer |
| Live settlement tx | `0x3169390e1e215e28672cd2333e8e6cf74706ed02954066ea480be66ca109a2cd`, status `0x1`, block 4499985, gas 337,868 — see §9 |
| Deploy command used | `cd contracts && forge script script/Deploy.s.sol --rpc-url https://rpc-test.qday.info --broadcast --legacy` (first attempt failed with "Failed to decode private key" — env-prefix form; retry with `K=$(cat key)` + `--private-key "$K"` succeeded) |

An earlier draft deployer address `0xd408…0706` was discarded — its key was
ephemeral and never stored, so it can never deploy. Use `0xb00c…98e9` only.

## 9. End-to-end demonstration results

- Local (anvil fork): full flow green, both settlement paths, plus the
  policy-rejection case — see §6.
- **Testnet (30 Nov 2026 ~15:18 WIB, VERIFIED live):** demo agent
  `0x75476bA07017987Be408F45133f54a5eAD55f3Cb` (funded 1 tUSD8 + 0.05
  tQDAY) with policy maxPerTx 50,000 / maxPerDay 500,000 discovered 3
  services → 402 for market-snapshot (10,000 base units, paymentId
  `0x6e5e99ea…fa8ff8`) → policy OK → signed EIP-3009 authorization →
  gateway settled via router `payWithAuthorization` → tx
  `0x3169390e1e215e28672cd2333e8e6cf74706ed02954066ea480be66ca109a2cd`
  (status `0x1`, block 4499985; logs: 2× tUSD8 `Transfer` 10,000, Policy
  `SpendRecorded`, Router `PaymentSettled`) → `PAYMENT-RESPONSE` +
  BTC fixture data returned. Tight agent
  `0x0A5195393D4d92da024A86847Ee1fF70A89A9b20` (maxPerTx 30,000) requesting
  research (50,000) was **POLICY REJECTED without signing**. Post-payment
  on-chain state independently re-checked: agent tUSD8 990,000, provider
  4,010,000, `usage(agent)` spentToday 10,000 / 500,000. Metering:
  live 1 payment / 10,000 volume, demo 0.

## 10. Frontend deployment URL

None. The frontend builds and runs locally (`npm run dev`, :5173, proxy to
backend :3001). No public deployment has been made.

## 11. Security findings

See `docs/THREAT_MODEL.md`. Headline mitigations, all implemented and
tested: on-chain per-tx + daily caps, provider/service allowlists, expiry +
revocation, exactly-once `paymentId` settlement, payment-bound EIP-3009
nonces, ReentrancyGuard, SafeERC20, minimal exact-amount approvals,
idempotency keys, rate limiting, RPC receipt confirmation before delivery,
demo/live metering separation, no secrets in repo (grep-checked; only
well-known public anvil test keys appear in tests).

Residual risks (honest): deployer key is a single operator key (transfer
ownership to a safer key after deployment); relayer key, if configured, pays
gas for `payWithAuthorization` calls and needs its own caps; the gateway's
in-memory rate-limit/idempotency state does not survive a restart on a
multi-instance deployment (move to a shared store for production).

## 12. Known limitations

1. No QDay facilitator integration (no public endpoint published) — §7.
2. No ERC-8004 agent-identity registry (internal testing only per QDay) —
   name-to-address mapping lives in our own contracts.
3. No ERC-4337 / session keys — deliberately not faked; enforcement is via
   the allowance + router model.
4. No public frontend deployment; no DoraHacks submission yet.
5. Market data is deterministic fixtures (live adapter is a future option);
   research is templated, no LLM dependency.
6. Demo-mode payments are simulated and never counted as on-chain volume.

## 13. Reproduction instructions

```bash
cd ~/workspace/agentmeter
export PATH="$HOME/.foundry/bin:$PATH" TMPDIR=~/workspace/.tmp-foundry
bash scripts/demo.sh   # anvil 31337 + deploy + backend :3001 + agent phases 1 & 2
# contracts: cd contracts && forge test        # expect 29/29
# backend:   cd backend && npm install && npm test && npm run build   # expect 47/47
# agent:     cd examples/autonomous-agent && npm install && npm test  # expect 10/10
# frontend:  cd frontend && npm install && npm run build && npm run dev  # :5173
```

Live run against the deployed testnet contracts (keys in `~/.aevum-deployer.key`,
`~/.agentmeter-agent.key`, `~/.agentmeter-tight-agent.key` — mode 600, never
in the repo):

```bash
# backend (live gateway, relayer = deployer)
cd backend && DEMO_MODE=false RPC_URL=https://rpc-test.qday.info \
  ROUTER_ADDRESS=0xEd2E4fD93a0A966cb537A58B3fE1EcC0e6ef6C1e \
  POLICY_ADDRESS=0x455a6AF9CCE490905cD2FE41CBE14AA247Ea7e2D \
  PROVIDER_ADDRESS=0xb00c88AD1A484DBbDA775808CeBAB684b24298e9 \
  RELAYER_PRIVATE_KEY=$(cat ~/.aevum-deployer.key) PORT=3001 \
  METERING_FILE=data/metering-live.jsonl npm run start
# agent (live demo: success + policy-reject)
cd examples/autonomous-agent && DEMO_MODE=false GATEWAY_URL=http://127.0.0.1:3001 \
  RPC_URL=https://rpc-test.qday.info \
  ROUTER_ADDRESS=0xEd2E4fD93a0A966cb537A58B3fE1EcC0e6ef6C1e \
  POLICY_ADDRESS=0x455a6AF9CCE490905cD2FE41CBE14AA247Ea7e2D \
  PROVIDER_ADDRESS=0xb00c88AD1A484DBbDA775808CeBAB684b24298e9 \
  TUSD8=0x456569838f1d43009A91ebA4263147Afd7233483 \
  AGENT_PRIVATE_KEY=$(cat ~/.agentmeter-agent.key) \
  TIGHT_AGENT_PRIVATE_KEY=$(cat ~/.agentmeter-tight-agent.key) npm run demo
```

Notes: Foundry 1.10.1 at `~/.foundry/bin`; `/tmp` on this VM is a 512 MB
tmpfs, so set `TMPDIR=~/workspace/.tmp-foundry` for foundry runs. No Docker.

## 14. Status table

| Area | Status |
|---|---|
| Technical reconnaissance | Implemented (docs/TECHNICAL_RECONNAISSANCE.md; RPC/token verified live) |
| Spending policy contract | Implemented + locally tested (29/29) |
| Payment router (pay + payWithAuthorization) | Implemented + locally tested |
| x402 v2 gateway + on-chain verification | Implemented + locally tested (47/47) |
| 3 paid services + metering | Implemented + locally tested |
| Autonomous agent (success + rejection) | Implemented + locally tested (10/10) |
| Frontend (6 pages) | Implemented; production build passes |
| Threat model + architecture + deployment docs | Implemented |
| Testnet deployment (contracts on Aevum) | **Testnet verified 30 Nov 2026** — Policy `0x455a…7e2D`, Router `0xEd2E…6C1e`, block 4499837 |
| Testnet end-to-end payment | **Testnet verified 30 Nov 2026** — settled tx `0x3169390e…a2cd`, block 4499985; rejection case also verified live |
| Public frontend deployment | Not implemented |
| QDay facilitator integration | Not implemented (no public endpoint; adapter-ready) |
| ERC-8004 / ERC-4337 session keys | Not implemented (not faked) |
| DoraHacks submission | Not submitted |

## 15. Recommended next steps

1. Push the repo to a public GitHub repository (zyel's account) — DoraHacks
   requires a public repo; no secrets are in it (keys live outside the repo).
2. Deploy the frontend publicly (e.g. Vercel) pointed at the live gateway,
   or record a demo video of the local frontend + live gateway.
3. Submit to DoraHacks before 11 Dec 2026 16:00 HKT with repo link, contract
   addresses, tx hashes, and demo video.
4. Optional: run the direct-`pay()` path live too (anvil demo covered it;
   live run used the relayer/`payWithAuthorization` path only).
