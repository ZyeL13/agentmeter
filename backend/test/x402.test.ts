import { describe, expect, it } from "vitest";
import { keccak256, toHex, type Hex } from "viem";
import { loadConfig, serviceById } from "../src/config.js";
import {
  buildPaymentRequired,
  parsePaymentSignature,
  validateRequirement,
  type PaymentRequirement,
  type PaymentSignature,
} from "../src/x402.js";

const ROUTER = "0x1111111111111111111111111111111111111111";
const TOKEN = "0x2222222222222222222222222222222222222222";
const AGENT = "0x3333333333333333333333333333333333333333";

function testConfig() {
  return loadConfig({
    DEMO_MODE: "true",
    CHAIN_ID: "31337",
    RPC_URL: "http://127.0.0.1:8545",
    TUSD8: TOKEN,
    ROUTER_ADDRESS: ROUTER,
    POLICY_ADDRESS: "0x4444444444444444444444444444444444444444",
    PROVIDER_ADDRESS: "0x5555555555555555555555555555555555555555",
    PORT: "3001",
  });
}

function issuedFor(serviceId: string, paymentId: Hex, now: number): PaymentRequirement {
  const cfg = testConfig();
  const service = serviceById(serviceId)!;
  return buildPaymentRequired(service, paymentId, cfg, now).accepts[0];
}

function sigFor(paymentId: Hex, overrides: Record<string, unknown> = {}): PaymentSignature {
  const cfg = testConfig();
  const service = serviceById("market-snapshot")!;
  const now = Math.floor(Date.now() / 1000);
  return {
    x402Version: 2,
    scheme: "exact",
    network: `eip155:${cfg.chainId}`,
    payload: {
      type: "direct",
      paymentId,
      serviceId: service.serviceId,
      amount: service.price.toString(),
      asset: cfg.tokenAddress,
      payTo: cfg.routerAddress,
      from: AGENT as Hex,
      expiresAt: now + 300,
      txHash: keccak256(toHex("tx")),
      ...overrides,
    },
  } as PaymentSignature;
}

const PAYMENT_ID = keccak256(toHex("payment-1"));
const NOW = Math.floor(Date.now() / 1000);

describe("buildPaymentRequired (402 shape)", () => {
  it("returns x402 v2 with an exact/eip155:31337 requirement for the service price", () => {
    const cfg = testConfig();
    const service = serviceById("market-snapshot")!;
    const body = buildPaymentRequired(service, PAYMENT_ID, cfg, NOW);
    expect(body.x402Version).toBe(2);
    expect(body.accepts).toHaveLength(1);
    const req = body.accepts[0];
    expect(req.scheme).toBe("exact");
    expect(req.network).toBe("eip155:31337");
    expect(req.amount).toBe("10000");
    expect(req.asset.toLowerCase()).toBe(TOKEN.toLowerCase());
    expect(req.payTo.toLowerCase()).toBe(ROUTER.toLowerCase());
    expect(req.maxTimeoutSeconds).toBe(300);
    expect(req.extra.serviceId).toBe("market-snapshot");
    expect(req.extra.paymentId).toBe(PAYMENT_ID);
    expect(req.extra.expiresAt).toBe(NOW + 300);
  });

  it("research costs 50000 and compute costs 20000 base units", () => {
    const cfg = testConfig();
    expect(buildPaymentRequired(serviceById("research")!, PAYMENT_ID, cfg, NOW).accepts[0].amount).toBe("50000");
    expect(buildPaymentRequired(serviceById("compute")!, PAYMENT_ID, cfg, NOW).accepts[0].amount).toBe("20000");
  });
});

describe("parsePaymentSignature", () => {
  it("round-trips a valid base64 signature header", () => {
    const sig = sigFor(PAYMENT_ID);
    const header = Buffer.from(JSON.stringify(sig)).toString("base64");
    expect(parsePaymentSignature(header)).toEqual(sig);
  });

  it("rejects missing, non-base64 and wrong-version headers", () => {
    expect(() => parsePaymentSignature(null)).toThrow("missing PAYMENT-SIGNATURE");
    expect(() => parsePaymentSignature("!!!not-base64-json!!!")).toThrow();
    const bad = Buffer.from(JSON.stringify({ ...sigFor(PAYMENT_ID), x402Version: 1 })).toString("base64");
    expect(() => parsePaymentSignature(bad)).toThrow("unsupported x402Version");
  });

  it("rejects an eip3009 payload missing v/r/s", () => {
    const sig = sigFor(PAYMENT_ID, { type: "eip3009" });
    const header = Buffer.from(JSON.stringify(sig)).toString("base64");
    expect(() => parsePaymentSignature(header)).toThrow("eip3009 payload needs");
  });
});

describe("validateRequirement", () => {
  it("accepts a correct direct payment", async () => {
    const cfg = testConfig();
    const res = await validateRequirement(sigFor(PAYMENT_ID), cfg, issuedFor("market-snapshot", PAYMENT_ID, NOW), {
      isSettled: async () => false,
    });
    expect(res.ok).toBe(true);
  });

  it("rejects wrong amount", async () => {
    const cfg = testConfig();
    const res = await validateRequirement(
      sigFor(PAYMENT_ID, { amount: "9999" }),
      cfg,
      issuedFor("market-snapshot", PAYMENT_ID, NOW),
    );
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/wrong amount/);
  });

  it("rejects wrong token", async () => {
    const cfg = testConfig();
    const res = await validateRequirement(
      sigFor(PAYMENT_ID, { asset: "0x9999999999999999999999999999999999999999" }),
      cfg,
      issuedFor("market-snapshot", PAYMENT_ID, NOW),
    );
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/wrong token/);
  });

  it("rejects wrong payTo (provider/router mismatch)", async () => {
    const cfg = testConfig();
    const res = await validateRequirement(
      sigFor(PAYMENT_ID, { payTo: "0x9999999999999999999999999999999999999999" }),
      cfg,
      issuedFor("market-snapshot", PAYMENT_ID, NOW),
    );
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/wrong payTo/);
  });

  it("rejects wrong chain/network", async () => {
    const cfg = testConfig();
    const sig = sigFor(PAYMENT_ID);
    sig.network = "eip155:44005";
    const res = await validateRequirement(sig, cfg, issuedFor("market-snapshot", PAYMENT_ID, NOW));
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/wrong network/);
  });

  it("rejects an expired requirement", async () => {
    const cfg = testConfig();
    const res = await validateRequirement(
      sigFor(PAYMENT_ID, { expiresAt: NOW - 10 }),
      cfg,
      issuedFor("market-snapshot", PAYMENT_ID, NOW),
    );
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/expired/);
  });

  it("rejects an unknown serviceId", async () => {
    const cfg = testConfig();
    const res = await validateRequirement(
      sigFor(PAYMENT_ID, { serviceId: keccak256(toHex("nope")) }),
      cfg,
      issuedFor("market-snapshot", PAYMENT_ID, NOW),
    );
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/unknown serviceId/);
  });

  it("rejects a duplicate (already settled) paymentId", async () => {
    const cfg = testConfig();
    const res = await validateRequirement(sigFor(PAYMENT_ID), cfg, issuedFor("market-snapshot", PAYMENT_ID, NOW), {
      isSettled: async () => true,
    });
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/already settled/);
  });

  it("rejects a paymentId that does not match the issued requirement", async () => {
    const cfg = testConfig();
    const otherId = keccak256(toHex("payment-2"));
    const res = await validateRequirement(
      sigFor(otherId),
      cfg,
      issuedFor("market-snapshot", PAYMENT_ID, NOW),
    );
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/does not match/);
  });
});
