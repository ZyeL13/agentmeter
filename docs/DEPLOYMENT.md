# Deployment Guide — AgentMeter on QDay Aevum Testnet

## 1. Target chain

| Item | Value |
| --- | --- |
| Network | QDay Aevum Testnet |
| Chain ID | 44005 (`0xABE5`) |
| RPC | `https://rpc-test.qday.info` (HTTPS only, no WebSocket) |
| Explorer | `https://explorer-test.qday.info` |
| Gas token | tQDAY, ~1 gwei |
| Transaction type | **Legacy (type 0)** — always pass `--legacy` to forge/cast |
| EVM | Shanghai (no Cancun opcodes) |

## 2. Deployer

- **Deployer address:** `0xb00c88AD1A484DBbDA775808CeBAB684b24298e9`
- **Status: FUNDED + DEPLOYED 30 Nov 2026 ~15:17 WIB.** Faucet claimed via
  Discord `/faucet`: 1 tQDAY (tx
  `0x57b903dd9c58a99c5bca86197fdc3dd4fd47b875475fede3a984d31c814cb535`)
  + 5 tUSD8 (tx
  `0xcc32e314d472f8cd529c2b31bc864cba170ead25cf76860fd0722c58fe5597d6`),
  both status `0x1`, block `0x44a93b`. Balances verified on-chain before
  deploy: 1 tQDAY + 5,000,000 base units tUSD8. After deploy + funding the
  demo agent, deployer holds ~0.94 tQDAY + 4,010,000 base units tUSD8.
- **The private key is NOT stored in this repo** (operator keystore at
  `~/.aevum-deployer.key`, mode 600, outside the repo). NOTE: an earlier
  draft address `0xd408…0706` was discarded — its key was ephemeral and
  never stored, so it can never deploy; use `0xb00c…98e9` only.
- Get test funds: web faucet `faucet.qday.info` or Discord `/faucet`
  (1 tQDAY + 5 tUSD8, once per Discord account + once per address, Verified role required).

## 3. Pre-deploy checklist

```bash
cd contracts
forge test            # 29/29 must pass
forge build           # solc 0.8.24, evm shanghai
cast chain-id --rpc-url https://rpc-test.qday.info   # expect 44005
cast balance 0xb00c88AD1A484DBbDA775808CeBAB684b24298e9 --rpc-url https://rpc-test.qday.info
```

## 4. Deployment commands

```bash
cd contracts

# Deploy both contracts (script deploys AgentSpendingPolicy, then
# AgentPaymentRouter wired to it, and allowlists tUSD8).
forge script script/Deploy.s.sol:Deploy \
  --rpc-url https://rpc-test.qday.info \
  --broadcast \
  --legacy \
  --gas-price 1000000000

# Verify the deployment on-chain (do NOT use the explorer's verification UI —
# contract verification on explorer-test.qday.info is BROKEN).
cast call <POLICY_ADDRESS> "owner()" --rpc-url https://rpc-test.qday.info
cast call <ROUTER_ADDRESS> "policy()" --rpc-url https://rpc-test.qday.info
cast call <ROUTER_ADDRESS> "allowedTokens(address)(bool)" 0x456569838f1d43009A91ebA4263147Afd7233483 \
  --rpc-url https://rpc-test.qday.info
```

> The deploy script is expected at `contracts/script/Deploy.s.sol`. If it is
> not present yet, deploy with `forge create` per contract and wire them with
> `setRouter` / `setTokenAllowed` via cast (legacy txs), then record the
> addresses below.

## 5. Deployed contract addresses

**DEPLOYED 30 Nov 2026 ~15:17 WIB** (`forge script script/Deploy.s.sol`,
`--broadcast --legacy`, chain 44005; all three txs status `0x1`, block
4499837; total gas 2,958,043, ~0.003 tQDAY).

| Contract | Address | Deploy tx hash | Block |
| --- | --- | --- | --- |
| AgentSpendingPolicy | `0x455a6AF9CCE490905cD2FE41CBE14AA247Ea7e2D` | `0xc4ca4bf8a3a500236113730e79a41f65001763873e70b26311ace9c0c1ba8ad9` | 4499837 |
| AgentPaymentRouter | `0xEd2E4fD93a0A966cb537A58B3fE1EcC0e6ef6C1e` | `0x1ca5ebff037decf5852a0ae4f9849e7649d0d7a879b803d1066c45470305c563` | 4499837 |
| MockUSD8 (test-only) | _not deployed on testnet — local tests only_ | — | — |

Wiring call `policy.setRouter(router)`:
`0x767a35201a0bb77b9f2823c28acf8858171767104e4e054f701f9db7b682c1d9`
(status `0x1`, block 4499837). Verified on-chain afterwards:
`router.token()` = tUSD8, `router.policy()` = Policy,
`policy.router()` = Router, `policy.owner()` = deployer.

Explorer links:
- Policy: https://explorer-test.qday.info/address/0x455a6AF9CCE490905cD2FE41CBE14AA247Ea7e2D
- Router: https://explorer-test.qday.info/address/0xEd2E4fD93a0A966cb537A58B3fE1EcC0e6ef6C1e
- Settlement tx: https://explorer-test.qday.info/tx/0x3169390e1e215e28672cd2333e8e6cf74706ed02954066ea480be66ca109a2cd

## 5b. Live end-to-end payment (verified 30 Nov 2026 ~15:18 WIB)

Demo agent `0x75476bA07017987Be408F45133f54a5eAD55f3Cb` (key in
`~/.agentmeter-agent.key`, mode 600, outside repo) funded with 1 tUSD8
(tx `0xed80936d99eb8b4a143cf843ee0fbc8b925215aa3667358c003db06824fe7c9b`)
+ 0.05 tQDAY (tx
`0xa4d87d5b1620641c190f4b075b7124b4dbb18484dc6707f88bbca5f813a11af4`).
Policy created for it (maxPerTx 50,000 / maxPerDay 500,000, provider =
deployer, all 3 services, 30-day expiry) — tx
`0xb47055f8ebbd7074c926664d1ca7fd802c55658df9745a594af68a4e23291e51`,
block 4499915; `canSpend(market-snapshot, 10000)` = `true` on-chain.

Tight-policy agent `0x0A5195393D4d92da024A86847Ee1fF70A89A9b20` (key in
`~/.agentmeter-tight-agent.key`) got maxPerTx 30,000 — tx
`0x556f95799cdc1cd94e3ce6b8efdaac3d010fa8381d3277e4377a265ba41ff00d`.

Live run (`DEMO_MODE=false`, gateway :3001, relayer = deployer):
discover → 402 (market-snapshot, 10,000 base units, paymentId
`0x6e5e99ea23db4f7cf1a48d6512a98a2cc7bc4da8eeed10babf54575160fa8ff8`)
→ policy OK → EIP-3009 authorization signed → settled tx
`0x3169390e1e215e28672cd2333e8e6cf74706ed02954066ea480be66ca109a2cd`
(status `0x1`, block 4499985, gas 337,868; logs: 2× tUSD8 `Transfer`
of 10,000, Policy `SpendRecorded`, Router `PaymentSettled`) →
`PAYMENT-RESPONSE` + BTC fixture data returned. Tight agent's research
(50,000 > maxPerTx 30,000) was **POLICY REJECTED without signing**.

Post-payment on-chain state: agent tUSD8 990,000; provider tUSD8
4,010,000; `usage(agent)` = spentToday 10,000 / maxPerDay 500,000.
Metering `/api/metering/summary`: live = 1 payment / 10,000 volume,
demo = 0.

## 6. Post-deploy wiring

1. Copy the deployed addresses into:
   - `backend/.env` → `ROUTER_ADDRESS`, `POLICY_ADDRESS`
   - `frontend/.env` → `VITE_ROUTER_ADDRESS`, `VITE_POLICY_ADDRESS`
   - `examples/autonomous-agent/.env` → `ROUTER_ADDRESS`, `POLICY_ADDRESS`
2. Restart the backend gateway and the frontend dev server.
3. Fund the demo agent wallets (agent: 1 tUSD8 + 0.05 tQDAY from the
   deployer; see §5b for the exact txs).
4. Create policies with `script/Configure.s.sol` (env: `POLICY_CONTRACT`,
   `AGENT`, `PROVIDER`, `MAX_PER_TX`, `MAX_PER_DAY`), then run the live
   agent demo (see `docs/FINAL_ENGINEERING_REPORT.md` §13 for the exact
   commands — `DEMO_MODE=false`, gateway :3001, relayer = deployer key).
5. Record the deploy + settlement tx hashes in the table above and in the
   repo README status table.

## 7. Frontend / backend deployment (live)

Public demo (live since 30 Nov 2026 ~16:05 WIB):

- **Frontend:** https://agentmeter-one.vercel.app (Vercel project `agentmeter`, team `zyels-projects`; deploy with `vercel --prod` from `frontend/`). `vercel.json` rewrites `/api/*` and `/health` to the VPS gateway so the https site never calls plain http directly (no mixed content).
- **Gateway:** http://43.156.211.27:3001 on the operator VPS, systemd unit `agentmeter-gateway` (`/opt/agentmeter-backend`, `systemctl restart agentmeter-gateway`). Mode live, chain 44005, relayer = dedicated low-funds key `0x23a595Ed0a6b4F3010E433fDB5587C407Cf9Cb87` (funded 0.05 tQDAY, tx `0xbd5bc4ddc69533e11b64a35dfe69fed0aae4f3e41e52329535f69d34fd907a17`) — the deployer key is NOT on the VPS.
- **Health:** `curl https://agentmeter-one.vercel.app/health` → `{"status":"ok","mode":"live",...}`.
- **ABIs are vendored** in `frontend/src/abi/` (the frontend used to import `../../contracts/abi/*.json`, which Vercel cannot resolve — the remote build failed on it 30 Nov, fixed in commit `9601854`).
- **Vercel env:** `frontend/.env.production` ships with the deploy (public addresses only; `VITE_GATEWAY_URL` empty = same-origin `/api`).

Local demo still works as before:

```bash
# Backend
cd backend && npm install && npm run dev      # http://localhost:3001

# Frontend
cd frontend && npm install && npm run dev     # http://localhost:5173
```

Do not deploy to any live/main network.

## 8. Known deployment gotchas

- **Legacy txs only.** Forgetting `--legacy` produces a type-2 tx the chain rejects.
- **Explorer verification is broken.** Share addresses + the source commit instead of a verification link.
- **`eth_getLogs` max range 1000 blocks.** Event indexing must paginate.
- **No WebSocket RPC.** Poll for receipts/confirmations; do not open WS subscriptions.
- **Faucet is once-per-address.** A drained deployer address cannot be refilled from the faucet; keep the funded key safe.
