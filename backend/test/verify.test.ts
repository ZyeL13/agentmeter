import { describe, expect, it, vi } from "vitest";
import {
  encodeAbiParameters,
  keccak256,
  pad,
  parseSignature,
  toHex,
  verifyTypedData,
  type Address,
  type Hex,
  type Log,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { loadConfig, serviceById } from "../src/config.js";
import {
  authorizationNonce,
  NotConfiguredFacilitator,
  OnChainAdapter,
  PAYMENT_SETTLED_TOPIC,
  ROUTER_ABI,
  type ChainClientLike,
  type ExpectedPayment,
  type WalletClientLike,
} from "../src/verify.js";

// Anvil account 0 — TEST KEY ONLY, never used on a live network.
const TEST_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f3ff80" as Hex;
const AGENT = privateKeyToAccount(TEST_KEY).address;
const PROVIDER = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" as Address;
const ROUTER = "0x1111111111111111111111111111111111111111" as Address;
const TOKEN = "0x2222222222222222222222222222222222222222" as Address;

const PAYMENT_ID = keccak256(toHex("payment-1"));
const REQUEST_HASH = keccak256(toHex("request-1"));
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

function expected(): ExpectedPayment {
  return {
    paymentId: PAYMENT_ID,
    agent: AGENT,
    provider: PROVIDER,
    serviceId: serviceById("market-snapshot")!.serviceId,
    token: TOKEN,
    amount: 10_000n,
    requestHash: REQUEST_HASH,
  };
}

function settledEventLog(): Log {
  // Build the PaymentSettled log by hand (viem 2.38 does not export
  // encodeEventLog from the root): topic[0] = event signature, topics
  // 1-3 = indexed paymentId/agent/provider, data = non-indexed fields.
  const data = encodeAbiParameters(
    [
      { name: "serviceId", type: "bytes32" },
      { name: "token", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "requestHash", type: "bytes32" },
      { name: "timestamp", type: "uint256" },
    ],
    [expected().serviceId, TOKEN, 10_000n, REQUEST_HASH, 1_700_000_000n],
  );
  return {
    address: ROUTER,
    blockHash: keccak256(toHex("block")),
    blockNumber: 100n,
    data,
    logIndex: 0,
    removed: false,
    topics: [
      PAYMENT_SETTLED_TOPIC,
      pad(PAYMENT_ID),
      pad(AGENT),
      pad(PROVIDER),
    ],
    transactionHash: TX_HASH,
    transactionIndex: 0,
  } as unknown as Log;
}

interface FakeOpts {
  receipt?: unknown;
  settlement?: unknown;
  getLogsResult?: Log[];
}

function fakeClient(opts: FakeOpts = {}): ChainClientLike & { getLogsCalls: Array<[bigint, bigint]> } {
  const getLogsCalls: Array<[bigint, bigint]> = [];
  const settlement = (opts.settlement ?? [
    AGENT,
    PROVIDER,
    expected().serviceId,
    TOKEN,
    10_000n,
    REQUEST_HASH,
    1_700_000_000n,
    true,
  ]) as never;
  return {
    getLogsCalls,
    async getTransactionReceipt() {
      // NB: `receipt: null` is a deliberate "not found" case — check key
      // presence instead of `??`, which would swallow the null.
      return ("receipt" in opts ? opts.receipt : {
        status: "success",
        from: AGENT,
        blockNumber: 100n,
        logs: [settledEventLog()],
      }) as never;
    },
    async readContract({ functionName }: { functionName: string }) {
      if (functionName === "settlementOf") return settlement;
      if (functionName === "isSettled") return (settlement as unknown[])[7];
      throw new Error(`unexpected readContract ${functionName}`);
    },
    async getLogs({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) {
      getLogsCalls.push([fromBlock, toBlock]);
      return opts.getLogsResult ?? [];
    },
    async waitForTransactionReceipt() {
      return { status: "success" };
    },
  };
}

describe("OnChainAdapter.verifyDirect (fake RPC client — no live RPC)", () => {
  it("accepts a receipt + matching settlement + PaymentSettled event", async () => {
    const adapter = new OnChainAdapter(fakeClient(), testConfig());
    const res = await adapter.verifyDirect(TX_HASH, expected());
    expect(res.ok).toBe(true);
    expect(res.txHash).toBe(TX_HASH);
    expect(res.agent).toBe(AGENT);
  });

  it("rejects a missing transaction", async () => {
    const adapter = new OnChainAdapter(fakeClient({ receipt: null }), testConfig());
    const res = await adapter.verifyDirect(TX_HASH, expected());
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/not found/);
  });

  it("rejects a reverted transaction", async () => {
    const adapter = new OnChainAdapter(
      fakeClient({
        receipt: { status: "reverted", from: AGENT, blockNumber: 100n, logs: [] },
      }),
      testConfig(),
    );
    const res = await adapter.verifyDirect(TX_HASH, expected());
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/reverted/);
  });

  it("rejects a tx whose sender is not the agent", async () => {
    const adapter = new OnChainAdapter(
      fakeClient({
        receipt: { status: "success", from: PROVIDER, blockNumber: 100n, logs: [settledEventLog()] },
      }),
      testConfig(),
    );
    const res = await adapter.verifyDirect(TX_HASH, expected());
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/not the agent/);
  });

  it("rejects when the paymentId is not settled on-chain", async () => {
    const unsettled = [
      AGENT,
      PROVIDER,
      expected().serviceId,
      TOKEN,
      10_000n,
      REQUEST_HASH,
      0n,
      false,
    ];
    const adapter2 = new OnChainAdapter(fakeClient({ settlement: unsettled }), testConfig());
    const res = await adapter2.verifyDirect(TX_HASH, expected());
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/not settled/);
  });

  it("rejects when on-chain settlement fields do not match (amount)", async () => {
    const wrong = [
      AGENT,
      PROVIDER,
      expected().serviceId,
      TOKEN,
      9999n,
      REQUEST_HASH,
      1_700_000_000n,
      true,
    ];
    const adapter = new OnChainAdapter(fakeClient({ settlement: wrong }), testConfig());
    const res = await adapter.verifyDirect(TX_HASH, expected());
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/do not match/);
  });

  it("rejects when no PaymentSettled event is found in receipt or logs", async () => {
    const adapter = new OnChainAdapter(
      fakeClient({
        receipt: { status: "success", from: AGENT, blockNumber: 100n, logs: [] },
        getLogsResult: [],
      }),
      testConfig(),
    );
    const res = await adapter.verifyDirect(TX_HASH, expected());
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/event not found/);
  });

  it("finds the event via chunked getLogs (max 1000 blocks per window)", async () => {
    const client = fakeClient({ getLogsResult: [] });
    const adapter = new OnChainAdapter(client, testConfig());
    // Event only in the third window.
    const calls = vi.fn(async ({ fromBlock }: { fromBlock: bigint }) =>
      fromBlock === 2000n ? [settledEventLog()] : [],
    );
    client.getLogs = calls as never;
    const found = await adapter.findPaymentSettledEvent(PAYMENT_ID, 0n, 2500n);
    expect(found).not.toBeNull();
    expect(calls).toHaveBeenCalledTimes(3);
    expect(calls.mock.calls[0][0].fromBlock).toBe(0n);
    expect(calls.mock.calls[0][0].toBlock).toBe(999n);
    expect(calls.mock.calls[1][0].fromBlock).toBe(1000n);
    expect(calls.mock.calls[2][0].fromBlock).toBe(2000n);
    expect(calls.mock.calls[2][0].toBlock).toBe(2500n);
  });
});

describe("OnChainAdapter.settleEip3009", () => {
  it("refuses without a relayer key and tells the client to pay directly", async () => {
    const adapter = new OnChainAdapter(fakeClient(), testConfig(), null);
    const res = await adapter.settleEip3009(
      {
        type: "eip3009",
        paymentId: PAYMENT_ID,
        serviceId: expected().serviceId,
        amount: "10000",
        asset: TOKEN,
        payTo: ROUTER,
        from: AGENT,
        expiresAt: 1_800_000_000,
        validAfter: 0,
        validBefore: 1_800_000_000,
        v: 27,
        r: keccak256(toHex("r")),
        s: keccak256(toHex("s")),
      },
      expected(),
    );
    expect(res.ok).toBe(false);
    expect(res.reason).toMatch(/no relayer configured/);
    expect(res.reason).toMatch(/pay directly via router pay\(\)/);
  });

  it("submits payWithAuthorization as a legacy tx via the relayer wallet, then verifies", async () => {
    const writeContract = vi.fn(async () => TX_HASH);
    const wallet: WalletClientLike = {
      writeContract: writeContract as never,
      getGasPrice: async () => 1_000_000_000n,
    };
    const adapter = new OnChainAdapter(fakeClient(), testConfig(), wallet);
    const res = await adapter.settleEip3009(
      {
        type: "eip3009",
        paymentId: PAYMENT_ID,
        serviceId: expected().serviceId,
        amount: "10000",
        asset: TOKEN,
        payTo: ROUTER,
        from: AGENT,
        expiresAt: 1_800_000_000,
        validAfter: 0,
        validBefore: 1_800_000_000,
        v: 27,
        r: keccak256(toHex("r")),
        s: keccak256(toHex("s")),
      },
      expected(),
    );
    expect(res.ok).toBe(true);
    expect(writeContract).toHaveBeenCalledTimes(1);
    const call = writeContract.mock.calls[0][0] as Record<string, unknown>;
    expect(call.functionName).toBe("payWithAuthorization");
    expect(call.type).toBe("legacy");
    expect(call.address).toBe(ROUTER);
  });

  it("verifies a relayer-submitted tx even though the sender is the relayer, not the agent", async () => {
    const relayerReceiptClient = fakeClient({
      receipt: { status: "success", from: PROVIDER, blockNumber: 100n, logs: [settledEventLog()] },
    });
    const wallet: WalletClientLike = {
      writeContract: async () => TX_HASH,
      getGasPrice: async () => 1_000_000_000n,
    };
    const adapter = new OnChainAdapter(relayerReceiptClient, testConfig(), wallet);
    const res = await adapter.settleEip3009(
      {
        type: "eip3009",
        paymentId: PAYMENT_ID,
        serviceId: expected().serviceId,
        amount: "10000",
        asset: TOKEN,
        payTo: ROUTER,
        from: AGENT,
        expiresAt: 1_800_000_000,
        validAfter: 0,
        validBefore: 1_800_000_000,
        v: 27,
        r: keccak256(toHex("r")),
        s: keccak256(toHex("s")),
      },
      expected(),
    );
    expect(res.ok).toBe(true);
    // ...while a DIRECT payment from the relayer address must still be refused.
    const direct = await adapter.verifyDirect(TX_HASH, expected());
    expect(direct.ok).toBe(false);
    expect(direct.reason).toMatch(/not the agent/);
  });
});

describe("EIP-3009 signing (MockUSD8 domain)", () => {
  it("signs ReceiveWithAuthorization and recovers the agent address; nonce binds to paymentId", async () => {
    const account = privateKeyToAccount(TEST_KEY);
    const domain = {
      name: "MockUSD8",
      version: "1",
      chainId: 31337,
      verifyingContract: TOKEN,
    } as const;
    const types = {
      ReceiveWithAuthorization: [
        { name: "from", type: "address" },
        { name: "to", type: "address" },
        { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" },
        { name: "nonce", type: "bytes32" },
      ],
    } as const;
    const nonce = authorizationNonce(PAYMENT_ID);
    // abi.encode(bytes32) is the 32 bytes themselves, so the nonce is just
    // keccak256 of the raw paymentId bytes — an independent check of the binding.
    expect(nonce).toBe(keccak256(PAYMENT_ID));
    expect(authorizationNonce(keccak256(toHex("payment-2")))).not.toBe(nonce);

    const message = {
      from: account.address,
      to: ROUTER,
      value: 10_000n,
      validAfter: 0n,
      validBefore: 1_800_000_000n,
      nonce,
    } as const;
    const signature = await account.signTypedData({ domain, types, primaryType: "ReceiveWithAuthorization", message });
    const recovered = await verifyTypedData({
      address: account.address,
      domain,
      types,
      primaryType: "ReceiveWithAuthorization",
      message,
      signature,
    });
    expect(recovered).toBe(true);
    const { v, r, s } = parseSignature(signature);
    expect(typeof v).toBe("bigint");
    expect(r.startsWith("0x")).toBe(true);
    expect(s.startsWith("0x")).toBe(true);
  });
});

describe("NotConfiguredFacilitator", () => {
  it("throws 'not configured' on verify and settle", async () => {
    const f = new NotConfiguredFacilitator();
    await expect(f.verify(TX_HASH, expected())).rejects.toThrow(/not configured/);
    await expect(f.settle({ type: "direct", paymentId: PAYMENT_ID } as never, expected())).rejects.toThrow(
      /not configured/,
    );
  });
});
