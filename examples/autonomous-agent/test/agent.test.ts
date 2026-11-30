import { describe, expect, it } from "vitest";
import { keccak256, toHex, verifyTypedData, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { authorizationNonce, signReceiveAuthorization } from "../src/eip3009.js";
import { validateAgainstPolicy, type PolicyView, type RequirementView } from "../src/policy.js";

// Anvil account 0 — TEST KEY ONLY, never used on a live network.
const TEST_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f3ff80" as Hex;
const TOKEN = "0x2222222222222222222222222222222222222222" as Hex;
const PROVIDER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as Hex;
const ROUTER = "0x1111111111111111111111111111111111111111" as Hex;

const SERVICE_MARKET = keccak256(toHex("market-snapshot"));
const SERVICE_RESEARCH = keccak256(toHex("research"));

function policy(overrides: Partial<PolicyView> = {}): PolicyView {
  return {
    agent: privateKeyToAccount(TEST_KEY).address,
    owner: privateKeyToAccount(TEST_KEY).address,
    maxPerTx: 50_000n,
    maxPerDay: 500_000n,
    token: TOKEN,
    expiresAt: BigInt(Math.floor(Date.now() / 1000) + 30 * 86400),
    active: true,
    allowedProviders: new Set([PROVIDER.toLowerCase()]),
    allowedServices: new Set([SERVICE_MARKET.toLowerCase(), SERVICE_RESEARCH.toLowerCase()]),
    ...overrides,
  };
}

function req(overrides: Partial<RequirementView> = {}): RequirementView {
  return {
    amount: 10_000n,
    token: TOKEN,
    provider: PROVIDER,
    serviceId: SERVICE_MARKET,
    expiresAt: Math.floor(Date.now() / 1000) + 300,
    ...overrides,
  };
}

const NOW = Math.floor(Date.now() / 1000);

describe("validateAgainstPolicy", () => {
  it("success path: market-snapshot 0.01 within a 0.05 maxPerTx policy", () => {
    expect(validateAgainstPolicy(policy(), req(), 0n, 10_000_000n, NOW)).toEqual({ ok: true });
  });

  it("budget exceeded: research 0.05 > maxPerTx 0.03 (tight policy)", () => {
    const res = validateAgainstPolicy(
      policy({ maxPerTx: 30_000n }),
      req({ amount: 50_000n, serviceId: SERVICE_RESEARCH }),
      0n,
      10_000_000n,
      NOW,
    );
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/exceeds per-transaction limit/);
  });

  it("daily limit exceeded: spentToday + amount > maxPerDay", () => {
    const res = validateAgainstPolicy(policy(), req(), 495_000n, 10_000_000n, NOW);
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/exceeds daily limit/);
  });

  it("provider not allowed", () => {
    const res = validateAgainstPolicy(
      policy({ allowedProviders: new Set() }),
      req(),
      0n,
      10_000_000n,
      NOW,
    );
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/provider not allowed/);
  });

  it("service not allowed", () => {
    const res = validateAgainstPolicy(
      policy({ allowedServices: new Set([SERVICE_MARKET.toLowerCase()]) }),
      req({ serviceId: SERVICE_RESEARCH }),
      0n,
      10_000_000n,
      NOW,
    );
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/service not allowed/);
  });

  it("invalid requirement: wrong token", () => {
    const res = validateAgainstPolicy(
      policy(),
      req({ token: "0x9999999999999999999999999999999999999999" as Hex }),
      0n,
      10_000_000n,
      NOW,
    );
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/token not allowed/);
  });

  it("invalid requirement: expired requirement", () => {
    const res = validateAgainstPolicy(policy(), req({ expiresAt: NOW - 5 }), 0n, 10_000_000n, NOW);
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/expired/);
  });

  it("insufficient funds: balance below amount", () => {
    const res = validateAgainstPolicy(policy(), req(), 0n, 5_000n, NOW);
    expect(res.ok).toBe(false);
    expect((res as { reason: string }).reason).toMatch(/insufficient funds/);
  });

  it("inactive and expired policies are refused", () => {
    expect(validateAgainstPolicy(policy({ active: false }), req(), 0n, 10_000_000n, NOW).ok).toBe(false);
    expect(
      validateAgainstPolicy(policy({ expiresAt: BigInt(NOW - 1) }), req(), 0n, 10_000_000n, NOW).ok,
    ).toBe(false);
  });
});

describe("EIP-3009 signing (agent side)", () => {
  it("signs ReceiveWithAuthorization and recovers the agent address", async () => {
    const account = privateKeyToAccount(TEST_KEY);
    const paymentId = keccak256(toHex("payment-1"));
    const nonce = authorizationNonce(paymentId);
    expect(nonce).toBe(keccak256(paymentId)); // nonce is bound to the paymentId
    const domain = { name: "MockUSD8", version: "1", chainId: 31337, verifyingContract: TOKEN } as const;
    const message = {
      from: account.address,
      to: ROUTER,
      value: 10_000n,
      validAfter: 0n,
      validBefore: 1_800_000_000n,
      nonce,
    } as const;
    const signed = await signReceiveAuthorization(account, domain, message);
    expect(signed.v).toBeGreaterThanOrEqual(27);
    const recovered = await verifyTypedData({
      address: account.address,
      domain,
      types: {
        ReceiveWithAuthorization: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "validAfter", type: "uint256" },
          { name: "validBefore", type: "uint256" },
          { name: "nonce", type: "bytes32" },
        ],
      },
      primaryType: "ReceiveWithAuthorization",
      message,
      signature: signed.signature,
    });
    expect(recovered).toBe(true);
  });
});
