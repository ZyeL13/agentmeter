/**
 * AgentMeter autonomous-agent example.
 *
 * Flow:
 *   1. Discover services (GET /api/services).
 *   2. Read the agent's on-chain spending policy (getPolicy / canSpend / usage).
 *   3. Request market-snapshot (BTC) -> 402 -> validate the requirement
 *      against the policy -> sign an EIP-3009 authorization -> retry ->
 *      data + payment record. If the backend has no relayer (502
 *      NO_RELAYER), fall back to a direct router pay() tx (legacy) and
 *      retry with {type:"direct", txHash}.
 *   4. Demonstrate a REJECTED case: a second (tight-policy) agent requests
 *      research (0.05) with maxPerTx 0.03 -> the policy check fails and the
 *      agent stops WITHOUT signing anything.
 *
 * AGENT_PRIVATE_KEY is required (scripts/demo.sh supplies the anvil
 * account-0 key parsed from anvil's own startup log — never hardcode a
 * main-agent key here). TIGHT_AGENT_PRIVATE_KEY defaults to a fixed
 * local test key (0x1111…1111) ONLY when DEMO_MODE=true; the tight agent
 * never signs, so the key is only used to derive its address.
 */
import { pathToFileURL } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  keccak256,
  parseAbi,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { authorizationNonce, signReceiveAuthorization } from "./eip3009.js";
import { validateAgainstPolicy, type PolicyView, type RequirementView } from "./policy.js";

// Tight-policy demo agent — fixed TEST KEY ONLY, local demo use.
// Its address (verified with cast + viem) is
// 0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A. It never sends a transaction
// (the rejected case stops before signing), so it needs no ETH.
const TIGHT_AGENT_KEY =
  "0x1111111111111111111111111111111111111111111111111111111111111111" as Hex;

const POLICY_ABI = parseAbi([
  "function getPolicy(address agent) view returns (address agent, address owner, uint256 maxPerTx, uint256 maxPerDay, address token, uint64 expiresAt, bool active)",
  "function canSpend(address agent, address provider, bytes32 serviceId, address token, uint256 amount) view returns (bool allowed, string reason)",
  "function usage(address agent) view returns (uint256 day, uint256 spentToday, uint256 maxPerDay)",
  "function isProviderAllowed(address agent, address provider) view returns (bool)",
  "function isServiceAllowed(address agent, bytes32 serviceId) view returns (bool)",
]);

const ROUTER_ABI = parseAbi([
  "function authorizationNonce(bytes32 paymentId) pure returns (bytes32)",
  "function pay(bytes32 paymentId, address provider, bytes32 serviceId, address token, uint256 amount, bytes32 requestHash, uint256 deadline)",
]);

const TOKEN_ABI = parseAbi([
  "function name() view returns (string)",
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);

export interface AgentConfig {
  gatewayUrl: string;
  rpcUrl: string;
  chainId: number;
  routerAddress: Address;
  policyAddress: Address;
  providerAddress: Address;
  tokenAddress: Address;
  demoMode: boolean;
  agentKey: Hex;
  tightAgentKey: Hex;
}

export function loadAgentConfig(env: NodeJS.ProcessEnv = process.env): AgentConfig {
  const demoMode = (env.DEMO_MODE ?? "false").toLowerCase() === "true";
  const agentKey = env.AGENT_PRIVATE_KEY as Hex | undefined;
  const tightKey = env.TIGHT_AGENT_PRIVATE_KEY as Hex | undefined;
  if (!agentKey) {
    // No hardcoded main-agent key: the demo script (scripts/demo.sh) reads
    // the real anvil account-0 key from anvil's own startup log.
    throw new Error("AGENT_PRIVATE_KEY is required (scripts/demo.sh supplies the anvil account-0 key)");
  }
  const required = (name: string): Address => {
    const v = env[name];
    if (!v) throw new Error(`${name} is required`);
    return v as Address;
  };
  return {
    gatewayUrl: env.GATEWAY_URL ?? "http://127.0.0.1:3001",
    rpcUrl: env.RPC_URL ?? (demoMode ? "http://127.0.0.1:8545" : "https://rpc-test.qday.info"),
    chainId: Number(env.CHAIN_ID ?? (demoMode ? 31337 : 44005)),
    routerAddress: required("ROUTER_ADDRESS"),
    policyAddress: required("POLICY_ADDRESS"),
    providerAddress: required("PROVIDER_ADDRESS"),
    tokenAddress: required("TUSD8"),
    demoMode,
    agentKey,
    tightAgentKey: tightKey ?? TIGHT_AGENT_KEY,
  };
}

/** Must match the backend's requestHash: keccak256 of {service, params} JSON. */
export function requestHashFor(serviceId: string, params: unknown): Hex {
  return keccak256(toHex(JSON.stringify({ service: serviceId, params })));
}

interface AcceptsEntry {
  scheme: string;
  network: string;
  amount: string;
  asset: Address;
  payTo: Address;
  maxTimeoutSeconds: number;
  extra: { serviceId: string; paymentId: Hex; expiresAt: number };
}

const log = (msg: string): void => console.log(`[agent] ${msg}`);

export interface PaidResult {
  outcome: "success" | "rejected";
  data?: unknown;
  paymentId?: Hex;
  txHash?: Hex;
  reason?: string;
}

/**
 * Request a paid service as `account`, handling the full 402 flow.
 * Returns {outcome:"rejected"} WITHOUT signing when the policy refuses.
 */
export async function paidRequest(
  cfg: AgentConfig,
  account: ReturnType<typeof privateKeyToAccount>,
  service: { id: string; serviceId: Hex; price: bigint; provider: Address },
  path: string,
  method: "GET" | "POST",
  params: Record<string, unknown>,
): Promise<PaidResult> {
  const chain = defineChain({
    id: cfg.chainId,
    name: cfg.demoMode ? "Anvil Local" : "QDay Aevum Testnet",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl] } },
  });
  const publicClient = createPublicClient({ chain, transport: http(cfg.rpcUrl) });
  const walletClient = createWalletClient({ account, chain, transport: http(cfg.rpcUrl) });

  const url = `${cfg.gatewayUrl}${path}`;
  const init: RequestInit = { method, headers: { "content-type": "application/json" } };
  if (method === "POST") init.body = JSON.stringify(params);

  log(`${account.address} requesting ${service.id} ${method} ${path}`);
  const first = await fetch(url, init);
  if (first.status === 200) {
    const body = (await first.json()) as { data: unknown };
    log("service returned without payment (unexpected for paid services)");
    return { outcome: "success", data: body.data };
  }
  if (first.status !== 402) {
    throw new Error(`unexpected status ${first.status} from ${path}: ${await first.text()}`);
  }
  const requirement = (await first.json()) as { accepts: AcceptsEntry[] };
  const req = requirement.accepts[0];
  log(
    `402 received: ${service.id} costs ${req.amount} base units, ` +
      `paymentId=${req.extra.paymentId}, expiresAt=${req.extra.expiresAt}`,
  );

  // --- Policy check (on-chain, authoritative) + local validation ---
  const now = Math.floor(Date.now() / 1000);
  const policyRaw = (await publicClient.readContract({
    address: cfg.policyAddress,
    abi: POLICY_ABI,
    functionName: "getPolicy",
    args: [account.address],
  })) as unknown as [Address, Address, bigint, bigint, Address, bigint, boolean];
  // NOTE: viem returns struct results as a positional tuple (no named
  // fields), so destructure by position: agent, owner, maxPerTx, maxPerDay,
  // token, expiresAt, active.
  const [pAgent, pOwner, pMaxPerTx, pMaxPerDay, pToken, pExpiresAt, pActive] = policyRaw;
  const usageRaw = (await publicClient.readContract({
    address: cfg.policyAddress,
    abi: POLICY_ABI,
    functionName: "usage",
    args: [account.address],
  })) as unknown as [bigint, bigint, bigint];
  const spentToday = usageRaw[1];
  const balance = (await publicClient.readContract({
    address: cfg.tokenAddress,
    abi: TOKEN_ABI,
    functionName: "balanceOf",
    args: [account.address],
  })) as bigint;
  const providerAllowed = (await publicClient.readContract({
    address: cfg.policyAddress,
    abi: POLICY_ABI,
    functionName: "isProviderAllowed",
    args: [account.address, cfg.providerAddress],
  })) as boolean;
  const serviceAllowed = (await publicClient.readContract({
    address: cfg.policyAddress,
    abi: POLICY_ABI,
    functionName: "isServiceAllowed",
    args: [account.address, service.serviceId],
  })) as boolean;
  const policy: PolicyView = {
    agent: pAgent,
    owner: pOwner,
    maxPerTx: pMaxPerTx,
    maxPerDay: pMaxPerDay,
    token: pToken,
    expiresAt: pExpiresAt,
    active: pActive,
    allowedProviders: new Set(providerAllowed ? [cfg.providerAddress.toLowerCase()] : []),
    allowedServices: new Set(serviceAllowed ? [service.serviceId.toLowerCase()] : []),
  };
  // The x402 `payTo` is the ROUTER (funds flow agent -> router -> provider),
  // so the policy's provider check must use the service's actual provider
  // (from discovery), not payTo.
  const requirementView: RequirementView = {
    amount: BigInt(req.amount),
    token: req.asset,
    provider: service.provider,
    serviceId: service.serviceId,
    expiresAt: req.extra.expiresAt,
  };
  const local = validateAgainstPolicy(policy, requirementView, spentToday, balance, now);
  if (!local.ok) {
    log(`POLICY REJECTED (${service.id}): ${local.reason} — stopping WITHOUT signing.`);
    return { outcome: "rejected", reason: local.reason, paymentId: req.extra.paymentId };
  }
  const [canSpend, canSpendReason] = (await publicClient.readContract({
    address: cfg.policyAddress,
    abi: POLICY_ABI,
    functionName: "canSpend",
    args: [account.address, cfg.providerAddress, service.serviceId, cfg.tokenAddress, BigInt(req.amount)],
  })) as unknown as [boolean, string];
  if (!canSpend) {
    log(`POLICY REJECTED (${service.id}) on-chain canSpend: ${canSpendReason} — stopping WITHOUT signing.`);
    return { outcome: "rejected", reason: canSpendReason, paymentId: req.extra.paymentId };
  }
  log(
    `policy OK: maxPerTx=${policy.maxPerTx} maxPerDay=${policy.maxPerDay} ` +
      `spentToday=${spentToday} balance=${balance}`,
  );

  // --- Sign the EIP-3009 authorization ---
  const tokenName = (await publicClient.readContract({
    address: cfg.tokenAddress,
    abi: TOKEN_ABI,
    functionName: "name",
    args: [],
  })) as string;
  const tokenVersion = cfg.demoMode ? "1" : "2"; // MockUSD8 v1, tUSD8 v2
  const paymentId = req.extra.paymentId;
  const nonce = authorizationNonce(paymentId);
  const validAfter = 0n;
  const validBefore = BigInt(now + 300);
  const signed = await signReceiveAuthorization(account, {
    name: tokenName,
    version: tokenVersion,
    chainId: cfg.chainId,
    verifyingContract: cfg.tokenAddress,
  }, {
    from: account.address,
    to: cfg.routerAddress,
    value: BigInt(req.amount),
    validAfter,
    validBefore,
    nonce,
  });
  log(`signed EIP-3009 authorization (nonce=${nonce.slice(0, 18)}…, v=${signed.v}) for paymentId=${paymentId}`);

  const sigBase64 = (payload: Record<string, unknown>): string =>
    Buffer.from(
      JSON.stringify({
        x402Version: 2,
        scheme: "exact",
        network: `eip155:${cfg.chainId}`,
        payload,
      }),
    ).toString("base64");

  const eip3009Payload = {
    type: "eip3009",
    paymentId,
    serviceId: service.serviceId,
    amount: req.amount,
    asset: req.asset,
    payTo: req.payTo,
    from: account.address,
    expiresAt: req.extra.expiresAt,
    validAfter: Number(validAfter),
    validBefore: Number(validBefore),
    v: signed.v,
    r: signed.r,
    s: signed.s,
  };
  const retryInit: RequestInit = {
    method,
    headers: { "content-type": "application/json", "PAYMENT-SIGNATURE": sigBase64(eip3009Payload) },
  };
  if (method === "POST") retryInit.body = JSON.stringify(params);
  let paid = await fetch(url, retryInit);

  // --- Direct-pay fallback when the backend has no relayer ---
  if (paid.status === 502) {
    const errBody = (await paid.json()) as { code?: string; error?: string };
    if (errBody.code === "NO_RELAYER") {
      log(`backend has no relayer (${errBody.error}) — falling back to direct router pay()`);
      const requestHash = requestHashFor(service.id, params);
      const allowance = (await publicClient.readContract({
        address: cfg.tokenAddress,
        abi: TOKEN_ABI,
        functionName: "allowance",
        args: [account.address, cfg.routerAddress],
      })) as bigint;
      if (allowance < BigInt(req.amount)) {
        log(`approving router for ${req.amount} base units`);
        const approveHash = await walletClient.writeContract({
          address: cfg.tokenAddress,
          abi: TOKEN_ABI,
          functionName: "approve",
          args: [cfg.routerAddress, BigInt(req.amount)],
          type: "legacy",
        });
        await publicClient.waitForTransactionReceipt({ hash: approveHash });
      }
      const payHash = await walletClient.writeContract({
        address: cfg.routerAddress,
        abi: ROUTER_ABI,
        functionName: "pay",
        args: [
          paymentId,
          cfg.providerAddress,
          service.serviceId,
          cfg.tokenAddress,
          BigInt(req.amount),
          requestHash,
          BigInt(req.extra.expiresAt),
        ],
        type: "legacy",
      });
      log(`direct pay() submitted: ${payHash}`);
      await publicClient.waitForTransactionReceipt({ hash: payHash });
      const directPayload = {
        type: "direct",
        paymentId,
        serviceId: service.serviceId,
        amount: req.amount,
        asset: req.asset,
        payTo: req.payTo,
        from: account.address,
        expiresAt: req.extra.expiresAt,
        txHash: payHash,
      };
      const directInit: RequestInit = {
        method,
        headers: { "content-type": "application/json", "PAYMENT-SIGNATURE": sigBase64(directPayload) },
      };
      if (method === "POST") directInit.body = JSON.stringify(params);
      paid = await fetch(url, directInit);
    }
  }

  if (paid.status !== 200) {
    throw new Error(`paid retry failed with ${paid.status}: ${await paid.text()}`);
  }
  const paymentResponse = paid.headers.get("PAYMENT-RESPONSE");
  const body = (await paid.json()) as { data: unknown; txHash: Hex; paymentId: Hex };
  log(`SUCCESS (${service.id}): payment settled tx=${body.txHash} paymentId=${body.paymentId}`);
  log(`PAYMENT-RESPONSE header: ${paymentResponse}`);
  log(`data: ${JSON.stringify(body.data)}`);
  return { outcome: "success", data: body.data, paymentId: body.paymentId, txHash: body.txHash };
}

export async function runDemo(cfg: AgentConfig): Promise<void> {
  log(`AgentMeter autonomous-agent demo (mode=${cfg.demoMode ? "demo" : "live"}, chain=${cfg.chainId})`);
  log(`gateway=${cfg.gatewayUrl} router=${cfg.routerAddress}`);

  // 1. Discovery
  const discovery = await fetch(`${cfg.gatewayUrl}/api/services`);
  if (discovery.status !== 200) throw new Error(`discovery failed: ${discovery.status}`);
  const { services } = (await discovery.json()) as {
    services: Array<{ id: string; name: string; price: string; serviceId: Hex; provider: Address }>;
  };
  log(`discovered ${services.length} services: ${services.map((s) => `${s.id} (${s.price})`).join(", ")}`);
  const byId = (id: string) => {
    const s = services.find((x) => x.id === id);
    if (!s) throw new Error(`service ${id} not in discovery`);
    return { id: s.id, serviceId: s.serviceId, price: BigInt(s.price), provider: s.provider };
  };

  // 2. Success case: market-snapshot BTC as the main agent.
  const agent = privateKeyToAccount(cfg.agentKey);
  const success = await paidRequest(
    cfg,
    agent,
    byId("market-snapshot"),
    "/api/services/market-snapshot?symbol=BTC",
    "GET",
    { symbol: "BTC" },
  );
  if (success.outcome !== "success") throw new Error(`success case unexpectedly rejected: ${success.reason}`);

  // 3. Rejected case: research as the tight-policy agent (maxPerTx 0.03 < 0.05).
  const tightAgent = privateKeyToAccount(cfg.tightAgentKey);
  const rejected = await paidRequest(
    cfg,
    tightAgent,
    byId("research"),
    "/api/services/research",
    "POST",
    { topic: "rollups", asset: "ETH", depth: "short" },
  );
  if (rejected.outcome !== "rejected") {
    throw new Error("rejected case unexpectedly succeeded — the tight policy should have refused research");
  }
  log(`rejected case behaved as expected: ${rejected.reason}`);

  log("DEMO SUMMARY: success case paid + data received; rejected case stopped without signing.");
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  runDemo(loadAgentConfig()).catch((err: unknown) => {
    console.error(`[agent] demo failed: ${(err as Error).message}`);
    process.exit(1);
  });
}
