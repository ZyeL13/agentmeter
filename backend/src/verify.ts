/**
 * On-chain payment verification / settlement (viem).
 *
 * NEVER accept a client txHash without RPC verification. Direct payments
 * are verified by: transaction receipt success + sender == agent +
 * router.settlementOf(paymentId) settled with matching fields +
 * PaymentSettled event in the logs (chunked getLogs, max 1000 blocks/window).
 *
 * EIP-3009 payments are settled by the relayer submitting
 * router.payWithAuthorization() as a LEGACY transaction, then verified the
 * same way. Without a relayer key the adapter refuses and tells the client
 * to pay directly via router.pay() and resubmit the txHash.
 */
import {
  decodeEventLog,
  keccak256,
  parseAbi,
  toHex,
  type Address,
  type Hex,
  type Log,
} from "viem";
import type { AppConfig } from "./config.js";
import type { PaymentPayload } from "./x402.js";

export interface ExpectedPayment {
  paymentId: Hex;
  agent: Address;
  provider: Address;
  serviceId: Hex;
  token: Address;
  amount: bigint;
  requestHash: Hex;
}

export interface VerifyResult {
  ok: boolean;
  reason?: string;
  txHash?: Hex;
  agent?: Address;
}

export interface FacilitatorAdapter {
  verify(txHash: Hex, expected: ExpectedPayment): Promise<VerifyResult>;
  settle(payload: PaymentPayload, expected: ExpectedPayment): Promise<VerifyResult>;
}

/** No public QDay facilitator endpoint is published — this stub always refuses. */
export class NotConfiguredFacilitator implements FacilitatorAdapter {
  async verify(): Promise<VerifyResult> {
    throw new Error("not configured — no public QDay facilitator endpoint published");
  }
  async settle(): Promise<VerifyResult> {
    throw new Error("not configured — no public QDay facilitator endpoint published");
  }
}

export const ROUTER_ABI = parseAbi([
  "function authorizationNonce(bytes32 paymentId) view returns (bytes32)",
  "function isSettled(bytes32 paymentId) view returns (bool)",
  "function settlementOf(bytes32 paymentId) view returns (address agent, address provider, bytes32 serviceId, address token, uint256 amount, bytes32 requestHash, uint256 timestamp, bool settled)",
  "function pay(bytes32 paymentId, address provider, bytes32 serviceId, address token, uint256 amount, bytes32 requestHash, uint256 deadline)",
  "function payWithAuthorization(bytes32 paymentId, address provider, bytes32 serviceId, address token, uint256 amount, bytes32 requestHash, uint256 deadline, (address from, uint256 validAfter, uint256 validBefore, uint8 v, bytes32 r, bytes32 s) auth)",
  "event PaymentSettled(bytes32 indexed paymentId, address indexed agent, address indexed provider, bytes32 serviceId, address token, uint256 amount, bytes32 requestHash, uint256 timestamp)",
]);

export const PAYMENT_SETTLED_TOPIC = keccak256(toHex("PaymentSettled(bytes32,address,address,bytes32,address,uint256,bytes32,uint256)"));

/** Deterministic EIP-3009 nonce bound to a paymentId (mirrors the router). */
export function authorizationNonce(paymentId: Hex): Hex {
  // abi.encode(bytes32) is just the 32 bytes themselves.
  return keccak256(paymentId);
}

const MAX_LOG_WINDOW = 1000n;

/** Minimal structural interface over the viem clients the adapter needs (fakes welcome in tests). */
export interface ChainClientLike {
  getTransactionReceipt(args: { hash: Hex }): Promise<{
    status: string;
    from: Address;
    blockNumber: bigint;
    logs: Log[];
  } | null>;
  readContract(args: {
    address: Address;
    abi: unknown;
    functionName: string;
    args: readonly unknown[];
  }): Promise<unknown>;
  getLogs(args: {
    address?: Address;
    fromBlock: bigint;
    toBlock: bigint;
    topics?: unknown[];
  }): Promise<Log[]>;
  getBlockNumber?(): Promise<bigint>;
  waitForTransactionReceipt(args: { hash: Hex }): Promise<{ status: string }>;
}

export interface WalletClientLike {
  writeContract(args: {
    address: Address;
    abi: unknown;
    functionName: string;
    args: readonly unknown[];
    type?: string;
    gasPrice?: bigint;
  }): Promise<Hex>;
  getGasPrice?(): Promise<bigint>;
}

export class OnChainAdapter {
  constructor(
    private readonly client: ChainClientLike,
    private readonly cfg: AppConfig,
    private readonly wallet: WalletClientLike | null = null,
  ) {}

  async isSettled(paymentId: Hex): Promise<boolean> {
    const settled = await this.client.readContract({
      address: this.cfg.routerAddress,
      abi: ROUTER_ABI,
      functionName: "isSettled",
      args: [paymentId],
    });
    return settled as boolean;
  }

  /**
   * Chunked search for the PaymentSettled event of a paymentId.
   * Reads at most 1000 blocks per getLogs call.
   */
  async findPaymentSettledEvent(
    paymentId: Hex,
    fromBlock: bigint,
    toBlock: bigint,
  ): Promise<Log | null> {
    let from = fromBlock;
    while (from <= toBlock) {
      const to = from + MAX_LOG_WINDOW - 1n <= toBlock ? from + MAX_LOG_WINDOW - 1n : toBlock;
      const logs = await this.client.getLogs({
        address: this.cfg.routerAddress,
        fromBlock: from,
        toBlock: to,
        topics: [PAYMENT_SETTLED_TOPIC],
      });
      for (const log of logs) {
        try {
          const decoded = decodeEventLog({
            abi: ROUTER_ABI,
            data: log.data,
            topics: log.topics,
          });
          if (
            decoded.eventName === "PaymentSettled" &&
            (decoded.args as { paymentId: Hex }).paymentId.toLowerCase() === paymentId.toLowerCase()
          ) {
            return log;
          }
        } catch {
          // Not our event — ignore this log.
        }
      }
      from = to + 1n;
    }
    return null;
  }

  /** Verify a direct router.pay() transaction hash against the chain. */
  async verifyDirect(txHash: Hex, expected: ExpectedPayment): Promise<VerifyResult> {
    return this.verifySettlement(txHash, expected, true);
  }

  /**
   * Verify a relayer-submitted payWithAuthorization tx. Same checks as a
   * direct payment EXCEPT the sender: the tx sender is the relayer, not
   * the agent. The agent is bound by the on-chain settlement record (the
   * token contract recovered the EIP-3009 signature against `from`).
   */
  async verifyRelayerTx(txHash: Hex, expected: ExpectedPayment): Promise<VerifyResult> {
    return this.verifySettlement(txHash, expected, false);
  }

  private async verifySettlement(
    txHash: Hex,
    expected: ExpectedPayment,
    checkSender: boolean,
  ): Promise<VerifyResult> {
    const receipt = await this.client.getTransactionReceipt({ hash: txHash });
    if (!receipt) return { ok: false, reason: `transaction not found: ${txHash}` };
    if (receipt.status !== "success") {
      return { ok: false, reason: `transaction reverted: ${txHash}` };
    }
    if (checkSender && receipt.from.toLowerCase() !== expected.agent.toLowerCase()) {
      return {
        ok: false,
        reason: `tx sender ${receipt.from} is not the agent ${expected.agent}`,
      };
    }
    // NOTE: viem returns struct results as a positional tuple (no named
    // fields), so destructure by position: agent, provider, serviceId,
    // token, amount, requestHash, timestamp, settled.
    const [sAgent, sProvider, sServiceId, sToken, sAmount, sRequestHash, , sSettled] = (await this.client.readContract({
      address: this.cfg.routerAddress,
      abi: ROUTER_ABI,
      functionName: "settlementOf",
      args: [expected.paymentId],
    })) as [Address, Address, Hex, Address, bigint, Hex, bigint, boolean];
    const settlement = {
      agent: sAgent,
      provider: sProvider,
      serviceId: sServiceId,
      token: sToken,
      amount: sAmount,
      requestHash: sRequestHash,
      settled: sSettled,
    };
    if (!settlement.settled) {
      return { ok: false, reason: `paymentId ${expected.paymentId} is not settled on-chain` };
    }
    const mismatch =
      settlement.agent.toLowerCase() !== expected.agent.toLowerCase() ||
      settlement.provider.toLowerCase() !== expected.provider.toLowerCase() ||
      settlement.serviceId.toLowerCase() !== expected.serviceId.toLowerCase() ||
      settlement.token.toLowerCase() !== expected.token.toLowerCase() ||
      settlement.amount !== expected.amount ||
      settlement.requestHash.toLowerCase() !== expected.requestHash.toLowerCase();
    if (mismatch) {
      return { ok: false, reason: "on-chain settlement fields do not match the payment" };
    }
    // PaymentSettled event: check receipt logs first, then a chunked getLogs
    // over the receipt's block as a second source.
    const eventInReceipt = receipt.logs.some((log) => {
      try {
        const decoded = decodeEventLog({ abi: ROUTER_ABI, data: log.data, topics: log.topics });
        return (
          decoded.eventName === "PaymentSettled" &&
          (decoded.args as { paymentId: Hex; amount: bigint }).paymentId.toLowerCase() ===
            expected.paymentId.toLowerCase() &&
          (decoded.args as { paymentId: Hex; amount: bigint }).amount === expected.amount
        );
      } catch {
        return false;
      }
    });
    if (!eventInReceipt) {
      const event = await this.findPaymentSettledEvent(
        expected.paymentId,
        receipt.blockNumber,
        receipt.blockNumber,
      );
      if (!event) {
        return { ok: false, reason: "PaymentSettled event not found in logs" };
      }
    }
    return { ok: true, txHash, agent: expected.agent };
  }

  /**
   * Settle an EIP-3009 authorization via the relayer, then verify on-chain.
   * Returns {ok:false} (not a throw) when no relayer is configured so the
   * server can tell the client to pay directly instead.
   */
  async settleEip3009(
    payload: Extract<PaymentPayload, { type: "eip3009" }>,
    expected: ExpectedPayment,
  ): Promise<VerifyResult> {
    if (!this.wallet) {
      return {
        ok: false,
        reason:
          "no relayer configured — pay directly via router pay() and resubmit txHash",
      };
    }
    const gasPrice = this.wallet.getGasPrice ? await this.wallet.getGasPrice() : undefined;
    const hash = await this.wallet.writeContract({
      address: this.cfg.routerAddress,
      abi: ROUTER_ABI,
      functionName: "payWithAuthorization",
      args: [
        expected.paymentId,
        expected.provider,
        expected.serviceId,
        expected.token,
        expected.amount,
        expected.requestHash,
        BigInt(payload.validBefore),
        {
          from: payload.from,
          validAfter: BigInt(payload.validAfter),
          validBefore: BigInt(payload.validBefore),
          v: payload.v,
          r: payload.r,
          s: payload.s,
        },
      ],
      // Aevum is legacy-only (type 0); anvil accepts legacy too.
      type: "legacy",
      ...(gasPrice !== undefined ? { gasPrice } : {}),
    });
    // waitForTransactionReceipt is a *public* action in viem 2.x — the
    // wallet client does not expose it.
    const receipt = await this.client.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      return { ok: false, reason: `relayer settlement tx reverted: ${hash}` };
    }
    return this.verifyRelayerTx(hash, expected);
  }
}
