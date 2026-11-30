/**
 * AgentMeter backend HTTP server (plain Node http, no framework).
 *
 * Routes:
 *   GET  /health
 *   GET  /api/services
 *   GET  /api/services/market-snapshot?symbol=BTC        (x402 paid)
 *   POST /api/services/research   {topic, asset, depth}   (x402 paid)
 *   POST /api/services/compute    {dataset, operation}    (x402 paid)
 *   GET  /api/metering/summary[?mode=live|demo]
 *
 * Paid flow: no PAYMENT-SIGNATURE -> 402 + PAYMENT-REQUIRED header.
 * Paid retry -> validate requirement -> verify/settle on-chain ->
 * execute service -> record metering -> 200 + PAYMENT-RESPONSE header.
 * Idempotency: same paymentId + same requestHash returns the cached
 * response without re-charging. Input is validated BEFORE any payment
 * is requested, so a client never pays for a malformed request.
 *
 * No secrets are logged (no headers, no keys, no signatures).
 */
import { randomBytes } from "node:crypto";
import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { pathToFileURL } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  keccak256,
  toHex,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  humanPrice,
  loadConfig,
  serviceById,
  SERVICES,
  type AppConfig,
  type ServiceDef,
} from "./config.js";
import { MeteringStore, type MeteringMode } from "./metering.js";
import { computeStats, marketSnapshot, researchBrief } from "./services.js";
import { OnChainAdapter, type ChainClientLike, type ExpectedPayment, type VerifyResult, type WalletClientLike } from "./verify.js";
import {
  buildPaymentRequired,
  parsePaymentSignature,
  validateRequirement,
  type PaymentPayload,
  type PaymentRequirement,
} from "./x402.js";

export interface PaymentVerifier {
  verifyDirect(txHash: Hex, expected: ExpectedPayment): Promise<VerifyResult>;
  settleEip3009(
    payload: Extract<PaymentPayload, { type: "eip3009" }>,
    expected: ExpectedPayment,
  ): Promise<VerifyResult>;
  isSettled(paymentId: Hex): Promise<boolean>;
}

export interface ServerDeps {
  verifier: PaymentVerifier;
  metering: MeteringStore;
}

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 60;
const MAX_BODY_BYTES = 1_000_000;

interface CachedResponse {
  requestHash: Hex;
  status: number;
  body: unknown;
  paymentResponse: { success: true; txHash: Hex; paymentId: Hex };
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  extraHeaders: Record<string, string> = {},
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", ...extraHeaders });
  res.end(payload);
}

function requestHashFor(serviceId: string, params: unknown): Hex {
  return keccak256(toHex(JSON.stringify({ service: serviceId, params })));
}

export function createServer(cfg: AppConfig, deps: ServerDeps): Server {
  const mode: MeteringMode = cfg.demoMode ? "demo" : "live";
  const issuedRequirements = new Map<string, PaymentRequirement>();
  const idempotency = new Map<string, CachedResponse>();
  const rateLimit = new Map<string, number[]>();

  function rateLimited(key: string): boolean {
    const now = Date.now();
    const hits = (rateLimit.get(key) ?? []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
    hits.push(now);
    rateLimit.set(key, hits);
    return hits.length > RATE_LIMIT_MAX;
  }

  function issue402(res: ServerResponse, service: ServiceDef, error?: string): void {
    const paymentId = `0x${randomBytes(32).toString("hex")}` as Hex;
    const body = buildPaymentRequired(service, paymentId, cfg);
    issuedRequirements.set(paymentId.toLowerCase(), body.accepts[0]);
    sendJson(
      res,
      402,
      error ? { ...body, error } : body,
      { "PAYMENT-REQUIRED": JSON.stringify(body) },
    );
  }

  async function readBody(req: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) throw new Error("request body too large");
      chunks.push(chunk as Buffer);
    }
    const text = Buffer.concat(chunks).toString("utf8");
    if (!text) return {};
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("invalid JSON body");
    }
  }

  /** Shared paid-service flow. `execute` runs only after payment settles. */
  async function handlePaidService(
    req: IncomingMessage,
    res: ServerResponse,
    service: ServiceDef,
    params: unknown,
  ): Promise<void> {
    const requestHash = requestHashFor(service.id, params);
    const sigHeader = req.headers["payment-signature"];
    if (!sigHeader || typeof sigHeader !== "string") {
      issue402(res, service);
      return;
    }
    let sig;
    try {
      sig = parsePaymentSignature(sigHeader);
    } catch (err) {
      sendJson(res, 400, { error: `malformed PAYMENT-SIGNATURE: ${(err as Error).message}` });
      return;
    }
    const paymentId = sig.payload.paymentId;
    const payload = sig.payload;
    const cachedByPayment = idempotency.get(paymentId.toLowerCase());
    if (cachedByPayment) {
      if (cachedByPayment.requestHash !== requestHash) {
        sendJson(res, 409, {
          error: "paymentId already used for a different request (requestHash mismatch)",
        });
        return;
      }
      sendJson(res, cachedByPayment.status, cachedByPayment.body, {
        "PAYMENT-RESPONSE": JSON.stringify(cachedByPayment.paymentResponse),
      });
      return;
    }
    const issued = issuedRequirements.get(paymentId.toLowerCase());
    if (!issued) {
      issue402(res, service, "unknown paymentId — request the service first to receive a payment requirement");
      return;
    }
    // Duplicate-paymentId check: for eip3009 the backend settles the payment,
    // so a settled paymentId here means reuse and must be refused. For a
    // DIRECT payment the settled state is EXPECTED — the agent just paid on
    // chain and this retry is how it proves it; verifyDirect below checks
    // the settlement record (incl. requestHash) instead.
    const validation = await validateRequirement(sig, cfg, issued, {
      isSettled:
        payload.type === "eip3009" ? (id) => deps.verifier.isSettled(id) : undefined,
    });
    if (!validation.ok) {
      issue402(res, service, validation.reason);
      return;
    }
    const expected: ExpectedPayment = {
      paymentId,
      agent: payload.from,
      provider: cfg.providerAddress,
      serviceId: service.serviceId,
      token: cfg.tokenAddress,
      amount: service.price,
      requestHash,
    };
    let result: VerifyResult;
    if (payload.type === "eip3009") {
      result = await deps.verifier.settleEip3009(payload, expected);
      if (!result.ok) {
        deps.metering.record({
          agent: payload.from,
          provider: cfg.providerAddress,
          serviceId: service.id,
          paymentId,
          amount: service.price.toString(),
          token: cfg.tokenAddress,
          timestamp: new Date().toISOString(),
          status: "failed",
          httpStatus: result.reason?.startsWith("no relayer") ? 502 : 402,
          mode,
        });
        if (result.reason?.startsWith("no relayer")) {
          sendJson(res, 502, {
            error: result.reason,
            code: "NO_RELAYER",
            hint: "pay directly via router pay() and resubmit with {type:'direct', txHash}",
          });
          return;
        }
        issue402(res, service, result.reason);
        return;
      }
    } else {
      result = await deps.verifier.verifyDirect(payload.txHash, expected);
      if (!result.ok) {
        deps.metering.record({
          agent: payload.from,
          provider: cfg.providerAddress,
          serviceId: service.id,
          paymentId,
          amount: service.price.toString(),
          token: cfg.tokenAddress,
          timestamp: new Date().toISOString(),
          status: "failed",
          httpStatus: 402,
          mode,
        });
        issue402(res, service, result.reason);
        return;
      }
    }
    const txHash = result.txHash ?? (payload.type === "direct" ? payload.txHash : "0x");
    // Payment settled — execute the service.
    const data = executeService(service, params);
    const body = { service: service.id, paymentId, txHash, data };
    const paymentResponse = { success: true as const, txHash, paymentId };
    idempotency.set(paymentId.toLowerCase(), {
      requestHash,
      status: 200,
      body,
      paymentResponse,
    });
    deps.metering.record({
      agent: payload.from,
      provider: cfg.providerAddress,
      serviceId: service.id,
      paymentId,
      amount: service.price.toString(),
      token: cfg.tokenAddress,
      timestamp: new Date().toISOString(),
      status: "settled",
      txHash,
      httpStatus: 200,
      mode,
    });
    sendJson(res, 200, body, { "PAYMENT-RESPONSE": JSON.stringify(paymentResponse) });
  }

  const server = createHttpServer(async (req, res) => {
    const started = Date.now();
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const ip = (req.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim()
        ?? req.socket.remoteAddress ?? "unknown";
      if (rateLimited(`ip:${ip}`)) {
        sendJson(res, 429, { error: "rate limited (60 req/min per IP)" });
        return;
      }
      const agentHeader = req.headers["x-agent-address"];
      if (typeof agentHeader === "string" && agentHeader && rateLimited(`agent:${agentHeader.toLowerCase()}`)) {
        sendJson(res, 429, { error: "rate limited (60 req/min per agent)" });
        return;
      }

      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, {
          status: "ok",
          mode,
          chainId: cfg.chainId,
          rpcUrl: cfg.rpcUrl,
          token: cfg.tokenAddress,
          router: cfg.routerAddress,
          policy: cfg.policyAddress,
          provider: cfg.providerAddress,
          relayerConfigured: Boolean(cfg.relayerPrivateKey),
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/services") {
        sendJson(res, 200, {
          services: SERVICES.map((s) => ({
            id: s.id,
            name: s.name,
            description: s.description,
            price: s.price.toString(),
            priceHuman: humanPrice(s.price),
            token: cfg.tokenAddress,
            provider: cfg.providerAddress,
            serviceId: s.serviceId,
          })),
        });
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/metering/summary") {
        const modeParam = url.searchParams.get("mode");
        if (modeParam === "live" || modeParam === "demo") {
          sendJson(res, 200, deps.metering.summarizeMode(modeParam));
          return;
        }
        sendJson(res, 200, deps.metering.summary());
        return;
      }

      if (req.method === "GET" && url.pathname === "/api/services/market-snapshot") {
        const symbol = (url.searchParams.get("symbol") ?? "BTC").toUpperCase();
        if (!/^[A-Z0-9]{1,10}$/.test(symbol)) {
          sendJson(res, 400, { error: "invalid symbol" });
          return;
        }
        const service = serviceById("market-snapshot")!;
        const snapshot = marketSnapshot(symbol);
        if (!snapshot) {
          sendJson(res, 400, { error: `unknown symbol: ${symbol} (fixtures: BTC, ETH, SOL)` });
          return;
        }
        await handlePaidService(req, res, service, { symbol });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/services/research") {
        let body: unknown;
        try {
          body = await readBody(req);
        } catch (err) {
          sendJson(res, 400, { error: (err as Error).message });
          return;
        }
        const b = body as Record<string, unknown>;
        const topic = b.topic;
        const asset = b.asset;
        const depth = b.depth ?? "standard";
        if (typeof topic !== "string" || !topic.trim() || topic.length > 500) {
          sendJson(res, 400, { error: "topic must be a non-empty string (max 500 chars)" });
          return;
        }
        if (typeof asset !== "string" || !/^[A-Za-z0-9]{1,10}$/.test(asset)) {
          sendJson(res, 400, { error: "asset must be a short ticker string" });
          return;
        }
        if (depth !== "short" && depth !== "standard" && depth !== "deep") {
          sendJson(res, 400, { error: 'depth must be "short", "standard" or "deep"' });
          return;
        }
        await handlePaidService(req, res, serviceById("research")!, {
          topic: topic.trim(),
          asset: asset.toUpperCase(),
          depth,
        });
        return;
      }

      if (req.method === "POST" && url.pathname === "/api/services/compute") {
        let body: unknown;
        try {
          body = await readBody(req);
        } catch (err) {
          sendJson(res, 400, { error: (err as Error).message });
          return;
        }
        const b = body as Record<string, unknown>;
        const dataset = b.dataset;
        const operation = b.operation;
        if (
          !Array.isArray(dataset) ||
          dataset.length === 0 ||
          dataset.length > 10_000 ||
          !dataset.every((n) => typeof n === "number" && Number.isFinite(n))
        ) {
          sendJson(res, 400, { error: "dataset must be a non-empty array of finite numbers (max 10000)" });
          return;
        }
        if (operation !== "sum" && operation !== "mean" && operation !== "volatility" && operation !== "summary") {
          sendJson(res, 400, { error: 'operation must be "sum", "mean", "volatility" or "summary"' });
          return;
        }
        await handlePaidService(req, res, serviceById("compute")!, { dataset, operation });
        return;
      }

      sendJson(res, 404, { error: "not found" });
    } catch (err) {
      console.error(
        `[server] ${req.method} ${req.url} -> 500 (${Date.now() - started}ms): ${(err as Error).message}`,
      );
      if (!res.headersSent) sendJson(res, 500, { error: "internal server error" });
    } finally {
      if (res.statusCode < 500) {
        console.log(`[server] ${req.method} ${req.url} -> ${res.statusCode} (${Date.now() - started}ms)`);
      }
    }
  });

  return server;
}

/** Execute a service after payment. Params were already validated by the route. */
export function executeService(service: ServiceDef, params: unknown): unknown {
  const p = params as Record<string, unknown>;
  if (service.id === "market-snapshot") {
    return marketSnapshot(p.symbol as string);
  }
  if (service.id === "research") {
    return researchBrief(
      p.topic as string,
      p.asset as string,
      p.depth as "short" | "standard" | "deep",
    );
  }
  if (service.id === "compute") {
    return computeStats(
      p.dataset as number[],
      p.operation as "sum" | "mean" | "volatility" | "summary",
    );
  }
  throw new Error(`unknown service: ${service.id}`);
}

export async function startServer(): Promise<Server> {
  const cfg = loadConfig();
  const chain = defineChain({
    id: cfg.chainId,
    name: cfg.demoMode ? "Anvil Local" : "QDay Aevum Testnet",
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl] } },
  });
  const publicClient = createPublicClient({ chain, transport: http(cfg.rpcUrl) });
  let walletClient: WalletClientLike | null = null;
  if (cfg.relayerPrivateKey) {
    const account = privateKeyToAccount(cfg.relayerPrivateKey as Hex);
    walletClient = createWalletClient({ account, chain, transport: http(cfg.rpcUrl) }) as unknown as WalletClientLike;
    // Relayer address is intentionally not logged.
  }
  const verifier = new OnChainAdapter(
    publicClient as unknown as ChainClientLike,
    cfg,
    walletClient,
  );
  const metering = new MeteringStore(cfg.meteringFile);
  const server = createServer(cfg, { verifier, metering });
  await new Promise<void>((resolveListen) => {
    server.listen(cfg.port, () => {
      console.log(
        `[server] AgentMeter backend listening on :${cfg.port} mode=${cfg.demoMode ? "demo" : "live"} chain=${cfg.chainId} relayer=${Boolean(cfg.relayerPrivateKey)}`,
      );
      resolveListen();
    });
  });
  return server;
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  startServer().catch((err: unknown) => {
    console.error("[server] failed to start:", (err as Error).message);
    process.exit(1);
  });
}
