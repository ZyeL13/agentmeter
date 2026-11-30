import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keccak256, toHex, type Address, type Hex } from "viem";
import { loadConfig, serviceById } from "../src/config.js";
import { MeteringStore } from "../src/metering.js";
import { createServer, type PaymentVerifier } from "../src/server.js";
import type { PaymentSignature } from "../src/x402.js";

const ROUTER = "0x1111111111111111111111111111111111111111" as Address;
const TOKEN = "0x2222222222222222222222222222222222222222" as Address;
const PROVIDER = "0x5555555555555555555555555555555555555555" as Address;
const AGENT = "0x3333333333333333333333333333333333333333" as Address;
const TX_HASH = keccak256(toHex("tx-1"));

function testConfig() {
  return loadConfig({
    DEMO_MODE: "true",
    CHAIN_ID: "31337",
    RPC_URL: "http://127.0.0.1:8545",
    TUSD8: TOKEN,
    ROUTER_ADDRESS: ROUTER,
    POLICY_ADDRESS: "0x4444444444444444444444444444444444444444",
    PROVIDER_ADDRESS: PROVIDER,
    PORT: "3001",
  });
}

function makeVerifier(overrides: Partial<PaymentVerifier> = {}): PaymentVerifier & { calls: number } {
  const v: PaymentVerifier & { calls: number } = {
    calls: 0,
    verifyDirect: async () => {
      v.calls += 1;
      return { ok: true, txHash: TX_HASH, agent: AGENT };
    },
    settleEip3009: async () => {
      v.calls += 1;
      return { ok: true, txHash: TX_HASH, agent: AGENT };
    },
    isSettled: async () => false,
    ...overrides,
  };
  return v;
}

async function startTestServer(verifier: PaymentVerifier) {
  const dir = mkdtempSync(join(tmpdir(), "agentmeter-server-"));
  const metering = new MeteringStore(join(dir, "metering.jsonl"));
  const server = createServer(testConfig(), { verifier, metering });
  await new Promise<void>((resolveListen) => server.listen(0, resolveListen));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return { server, metering, base: `http://127.0.0.1:${port}` };
}

function sigHeader(sig: PaymentSignature): string {
  return Buffer.from(JSON.stringify(sig)).toString("base64");
}

async function get402(base: string): Promise<{ paymentId: Hex; body: Record<string, unknown> }> {
  const res = await fetch(`${base}/api/services/market-snapshot?symbol=BTC`);
  expect(res.status).toBe(402);
  const header = res.headers.get("PAYMENT-REQUIRED");
  expect(header).not.toBeNull();
  const body = (await res.json()) as Record<string, unknown>;
  expect(body.x402Version).toBe(2);
  const accepts = body.accepts as Array<Record<string, unknown>>;
  expect(accepts[0].scheme).toBe("exact");
  expect(accepts[0].network).toBe("eip155:31337");
  expect(accepts[0].amount).toBe("10000");
  expect(accepts[0].asset).toBe(TOKEN);
  expect(accepts[0].payTo).toBe(ROUTER);
  expect(JSON.parse(header!).x402Version).toBe(2);
  const extra = accepts[0].extra as Record<string, unknown>;
  return { paymentId: extra.paymentId as Hex, body };
}

describe("server routes", () => {
  let base: string;
  let verifier: ReturnType<typeof makeVerifier>;
  let server: ReturnType<typeof createServer>;
  let metering: MeteringStore;

  beforeAll(async () => {
    verifier = makeVerifier();
    const started = await startTestServer(verifier);
    server = started.server;
    metering = started.metering;
    base = started.base;
  });

  afterAll(async () => {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  });

  it("GET /health reports demo mode and chain 31337", async () => {
    const res = await fetch(`${base}/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe("ok");
    expect(body.mode).toBe("demo");
    expect(body.chainId).toBe(31337);
  });

  it("GET /api/services lists 3 services with prices", async () => {
    const res = await fetch(`${base}/api/services`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { services: Array<Record<string, unknown>> };
    expect(body.services).toHaveLength(3);
    const snap = body.services.find((s) => s.id === "market-snapshot")!;
    expect(snap.price).toBe("10000");
    expect(snap.priceHuman).toBe("0.01");
    expect(snap.serviceId).toBe(serviceById("market-snapshot")!.serviceId);
  });

  it("unpaid market-snapshot returns 402 with a PAYMENT-REQUIRED header", async () => {
    await get402(base);
  });

  it("paid retry (direct) returns 200 + PAYMENT-RESPONSE + fixture data", async () => {
    const { paymentId } = await get402(base);
    const cfg = testConfig();
    const sig: PaymentSignature = {
      x402Version: 2,
      scheme: "exact",
      network: "eip155:31337",
      payload: {
        type: "direct",
        paymentId,
        serviceId: serviceById("market-snapshot")!.serviceId,
        amount: "10000",
        asset: cfg.tokenAddress,
        payTo: cfg.routerAddress,
        from: AGENT,
        expiresAt: Math.floor(Date.now() / 1000) + 300,
        txHash: TX_HASH,
      },
    };
    const res = await fetch(`${base}/api/services/market-snapshot?symbol=BTC`, {
      headers: { "PAYMENT-SIGNATURE": sigHeader(sig) },
    });
    expect(res.status).toBe(200);
    const paymentResponse = res.headers.get("PAYMENT-RESPONSE");
    expect(paymentResponse).not.toBeNull();
    expect(JSON.parse(paymentResponse!)).toEqual({ success: true, txHash: TX_HASH, paymentId });
    const body = (await res.json()) as Record<string, unknown>;
    const data = body.data as Record<string, unknown>;
    expect(data.symbol).toBe("BTC");
    expect(data.priceUsd).toBe(97432.1);
    expect(data.source).toBe("fixture");
  });

  it("idempotency: same paymentId + same requestHash returns cached data without re-verifying", async () => {
    const callsBefore = verifier.calls;
    const { paymentId } = await get402(base);
    const cfg = testConfig();
    const sig: PaymentSignature = {
      x402Version: 2,
      scheme: "exact",
      network: "eip155:31337",
      payload: {
        type: "direct",
        paymentId,
        serviceId: serviceById("market-snapshot")!.serviceId,
        amount: "10000",
        asset: cfg.tokenAddress,
        payTo: cfg.routerAddress,
        from: AGENT,
        expiresAt: Math.floor(Date.now() / 1000) + 300,
        txHash: TX_HASH,
      },
    };
    const headers = { "PAYMENT-SIGNATURE": sigHeader(sig) };
    const first = await fetch(`${base}/api/services/market-snapshot?symbol=BTC`, { headers });
    expect(first.status).toBe(200);
    const callsAfterFirst = verifier.calls;
    expect(callsAfterFirst).toBe(callsBefore + 1);
    const second = await fetch(`${base}/api/services/market-snapshot?symbol=BTC`, { headers });
    expect(second.status).toBe(200);
    expect(verifier.calls).toBe(callsAfterFirst); // no second verification
    const body = (await second.json()) as Record<string, unknown>;
    expect((body.data as Record<string, unknown>).symbol).toBe("BTC");
  });

  it("direct paid retry still succeeds when the paymentId is already settled on-chain", async () => {
    // Regression test: the direct-pay retry IS the proof of a settled
    // payment, so the duplicate-paymentId check must not reject it.
    const settledVerifier = makeVerifier({ isSettled: async () => true });
    const { server: srv, base: b2 } = await startTestServer(settledVerifier);
    try {
      const res402 = await fetch(`${b2}/api/services/market-snapshot?symbol=BTC`);
      expect(res402.status).toBe(402);
      const body402 = (await res402.json()) as Record<string, unknown>;
      const paymentId = (body402.accepts as Array<Record<string, unknown>>)[0].extra as Record<
        string,
        unknown
      >;
      const cfg = testConfig();
      const sig: PaymentSignature = {
        x402Version: 2,
        scheme: "exact",
        network: "eip155:31337",
        payload: {
          type: "direct",
          paymentId: paymentId.paymentId as Hex,
          serviceId: serviceById("market-snapshot")!.serviceId,
          amount: "10000",
          asset: cfg.tokenAddress,
          payTo: cfg.routerAddress,
          from: AGENT,
          expiresAt: Math.floor(Date.now() / 1000) + 300,
          txHash: TX_HASH,
        },
      };
      const res = await fetch(`${b2}/api/services/market-snapshot?symbol=BTC`, {
        headers: { "PAYMENT-SIGNATURE": sigHeader(sig) },
      });
      expect(res.status).toBe(200);
    } finally {
      await new Promise<void>((resolveClose) => srv.close(() => resolveClose()));
    }
  });

  it("wrong amount is rejected with 402", async () => {
    const { paymentId } = await get402(base);
    const cfg = testConfig();
    const sig: PaymentSignature = {
      x402Version: 2,
      scheme: "exact",
      network: "eip155:31337",
      payload: {
        type: "direct",
        paymentId,
        serviceId: serviceById("market-snapshot")!.serviceId,
        amount: "9999",
        asset: cfg.tokenAddress,
        payTo: cfg.routerAddress,
        from: AGENT,
        expiresAt: Math.floor(Date.now() / 1000) + 300,
        txHash: TX_HASH,
      },
    };
    const res = await fetch(`${base}/api/services/market-snapshot?symbol=BTC`, {
      headers: { "PAYMENT-SIGNATURE": sigHeader(sig) },
    });
    expect(res.status).toBe(402);
    const body = (await res.json()) as Record<string, unknown>;
    expect(String(body.error)).toMatch(/wrong amount/);
  });

  it("malformed inputs return 400 (unknown symbol, bad research body, empty dataset)", async () => {
    expect((await fetch(`${base}/api/services/market-snapshot?symbol=DOGE`)).status).toBe(400);
    const badResearch = await fetch(`${base}/api/services/research`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ asset: "BTC" }),
    });
    expect(badResearch.status).toBe(400);
    const badCompute = await fetch(`${base}/api/services/compute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dataset: [], operation: "sum" }),
    });
    expect(badCompute.status).toBe(400);
  });

  it("eip3009 paid retry settles via the relayer adapter and returns data", async () => {
    const res402 = await fetch(`${base}/api/services/research`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ topic: "rollups", asset: "ETH", depth: "short" }),
    });
    expect(res402.status).toBe(402);
    const body402 = (await res402.json()) as Record<string, unknown>;
    const paymentId = (body402.accepts as Array<Record<string, unknown>>)[0].extra as Record<string, unknown>;
    const cfg = testConfig();
    const sig: PaymentSignature = {
      x402Version: 2,
      scheme: "exact",
      network: "eip155:31337",
      payload: {
        type: "eip3009",
        paymentId: paymentId.paymentId as Hex,
        serviceId: serviceById("research")!.serviceId,
        amount: "50000",
        asset: cfg.tokenAddress,
        payTo: cfg.routerAddress,
        from: AGENT,
        expiresAt: Math.floor(Date.now() / 1000) + 300,
        validAfter: 0,
        validBefore: Math.floor(Date.now() / 1000) + 300,
        v: 27,
        r: keccak256(toHex("r")),
        s: keccak256(toHex("s")),
      },
    };
    const res = await fetch(`${base}/api/services/research`, {
      method: "POST",
      headers: { "content-type": "application/json", "PAYMENT-SIGNATURE": sigHeader(sig) },
      body: JSON.stringify({ topic: "rollups", asset: "ETH", depth: "short" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect((body.data as Record<string, unknown>).asset).toBe("ETH");
  });

  it("GET /api/metering/summary separates demo from live", async () => {
    const res = await fetch(`${base}/api/metering/summary`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, { totalPayments: number }>;
    expect(body.demo.totalPayments).toBeGreaterThan(0);
    expect(body.live.totalPayments).toBe(0);
    expect(metering.readAll().every((r) => r.mode === "demo")).toBe(true);
  });
});

describe("server without a relayer", () => {
  it("eip3009 returns 502 NO_RELAYER so the client can fall back to direct pay", async () => {
    const noRelayer = makeVerifier({
      settleEip3009: async () => ({
        ok: false,
        reason: "no relayer configured — pay directly via router pay() and resubmit txHash",
      }),
    });
    const { server: srv, base } = await startTestServer(noRelayer);
    try {
      const res402 = await fetch(`${base}/api/services/research`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ topic: "t", asset: "BTC", depth: "short" }),
      });
      expect(res402.status).toBe(402);
      const body402 = (await res402.json()) as Record<string, unknown>;
      const extra = (body402.accepts as Array<Record<string, unknown>>)[0].extra as Record<string, unknown>;
      const cfg = testConfig();
      const sig: PaymentSignature = {
        x402Version: 2,
        scheme: "exact",
        network: "eip155:31337",
        payload: {
          type: "eip3009",
          paymentId: extra.paymentId as Hex,
          serviceId: serviceById("research")!.serviceId,
          amount: "50000",
          asset: cfg.tokenAddress,
          payTo: cfg.routerAddress,
          from: AGENT,
          expiresAt: Math.floor(Date.now() / 1000) + 300,
          validAfter: 0,
          validBefore: Math.floor(Date.now() / 1000) + 300,
          v: 27,
          r: keccak256(toHex("r")),
          s: keccak256(toHex("s")),
        },
      };
      const res = await fetch(`${base}/api/services/research`, {
        method: "POST",
        headers: { "content-type": "application/json", "PAYMENT-SIGNATURE": sigHeader(sig) },
        body: JSON.stringify({ topic: "t", asset: "BTC", depth: "short" }),
      });
      expect(res.status).toBe(502);
      const body = (await res.json()) as Record<string, unknown>;
      expect(body.code).toBe("NO_RELAYER");
    } finally {
      await new Promise<void>((resolveClose) => srv.close(() => resolveClose()));
    }
  });
});
