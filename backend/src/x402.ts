/**
 * x402 v2 wire format helpers (AgentMeter flavour).
 *
 * Unpaid -> HTTP 402 with a PAYMENT-REQUIRED header (JSON) and a JSON body:
 *   { x402Version: 2, accepts: [{ scheme: "exact", network: "eip155:44005",
 *     amount: "<base units>", asset: "<token>", payTo: "<router>",
 *     maxTimeoutSeconds: 300,
 *     extra: { serviceId, paymentId, expiresAt } }] }
 *
 * Paid retry -> PAYMENT-SIGNATURE header = base64 JSON:
 *   { x402Version: 2, scheme: "exact", network: "eip155:44005",
 *     payload: { type: "eip3009" | "direct", paymentId, serviceId, amount,
 *                asset, payTo, from, expiresAt, ... } }
 */
import { isAddress, type Address, type Hex } from "viem";
import { serviceById, serviceByServiceId, type AppConfig, type ServiceDef } from "./config.js";

export const X402_VERSION = 2 as const;
export const PAYMENT_TIMEOUT_SECONDS = 300;

export interface PaymentRequirement {
  scheme: "exact";
  network: string;
  amount: string;
  asset: Address;
  payTo: Address;
  maxTimeoutSeconds: number;
  extra: { serviceId: string; paymentId: Hex; expiresAt: number };
}

export interface PaymentRequiredBody {
  x402Version: 2;
  accepts: PaymentRequirement[];
}

export type PaymentPayload =
  | {
      type: "eip3009";
      paymentId: Hex;
      serviceId: Hex;
      amount: string;
      asset: Address;
      payTo: Address;
      from: Address;
      expiresAt: number;
      validAfter: number;
      validBefore: number;
      v: number;
      r: Hex;
      s: Hex;
    }
  | {
      type: "direct";
      paymentId: Hex;
      serviceId: Hex;
      amount: string;
      asset: Address;
      payTo: Address;
      from: Address;
      expiresAt: number;
      txHash: Hex;
    };

export interface PaymentSignature {
  x402Version: 2;
  scheme: "exact";
  network: string;
  payload: PaymentPayload;
}

export function buildPaymentRequired(
  service: ServiceDef,
  paymentId: Hex,
  cfg: AppConfig,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): PaymentRequiredBody {
  return {
    x402Version: X402_VERSION,
    accepts: [
      {
        scheme: "exact",
        network: `eip155:${cfg.chainId}`,
        amount: service.price.toString(),
        asset: cfg.tokenAddress,
        payTo: cfg.routerAddress,
        maxTimeoutSeconds: PAYMENT_TIMEOUT_SECONDS,
        extra: {
          serviceId: service.id,
          paymentId,
          expiresAt: nowSeconds + PAYMENT_TIMEOUT_SECONDS,
        },
      },
    ],
  };
}

/** Decode and shape-check a PAYMENT-SIGNATURE header value. Throws on malformed input. */
export function parsePaymentSignature(header: string | null | undefined): PaymentSignature {
  if (!header) throw new Error("missing PAYMENT-SIGNATURE header");
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
  } catch {
    throw new Error("PAYMENT-SIGNATURE is not valid base64 JSON");
  }
  if (typeof json !== "object" || json === null) throw new Error("PAYMENT-SIGNATURE must be a JSON object");
  const sig = json as Record<string, unknown>;
  if (sig.x402Version !== 2) throw new Error("unsupported x402Version (expected 2)");
  if (sig.scheme !== "exact") throw new Error("unsupported scheme (expected exact)");
  if (typeof sig.network !== "string") throw new Error("missing network");
  const p = sig.payload as Record<string, unknown> | undefined;
  if (typeof p !== "object" || p === null) throw new Error("missing payload");
  const hex = (v: unknown): v is Hex => typeof v === "string" && /^0x[0-9a-fA-F]+$/.test(v);
  if (!hex(p.paymentId) || !hex(p.serviceId)) throw new Error("payload paymentId/serviceId must be 0x hex");
  if (!isAddress(p.asset as string) || !isAddress(p.payTo as string) || !isAddress(p.from as string)) {
    throw new Error("payload asset/payTo/from must be addresses");
  }
  if (typeof p.amount !== "string" || !/^\d+$/.test(p.amount)) throw new Error("payload amount must be a decimal string");
  if (typeof p.expiresAt !== "number") throw new Error("payload expiresAt must be a unix timestamp");
  if (p.type === "eip3009") {
    if (
      typeof p.validAfter !== "number" ||
      typeof p.validBefore !== "number" ||
      typeof p.v !== "number" ||
      !hex(p.r) ||
      !hex(p.s)
    ) {
      throw new Error("eip3009 payload needs validAfter/validBefore/v/r/s");
    }
  } else if (p.type === "direct") {
    if (!hex(p.txHash)) throw new Error("direct payload needs txHash");
  } else {
    throw new Error('payload type must be "eip3009" or "direct"');
  }
  return sig as unknown as PaymentSignature;
}

export interface ValidateOptions {
  nowSeconds?: number;
  /** Async check: has this paymentId already settled on-chain? */
  isSettled?: (paymentId: Hex) => Promise<boolean>;
}

export type ValidateResult =
  | { ok: true; service: ServiceDef }
  | { ok: false; reason: string };

/**
 * Validate a parsed payment signature against the requirement the server
 * issued for this paymentId. `issued` is the requirement from
 * buildPaymentRequired (kept in the server's in-memory requirement store);
 * when omitted, the issued-requirement cross-check is skipped (unit tests).
 */
export async function validateRequirement(
  sig: PaymentSignature,
  cfg: AppConfig,
  issued: PaymentRequirement | undefined,
  opts: ValidateOptions = {},
): Promise<ValidateResult> {
  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  const payload = sig.payload;
  if (sig.network !== `eip155:${cfg.chainId}`) {
    return { ok: false, reason: `wrong network: ${sig.network} (expected eip155:${cfg.chainId})` };
  }
  const service = serviceByServiceId(payload.serviceId);
  if (!service) return { ok: false, reason: `unknown serviceId: ${payload.serviceId}` };
  if (issued && issued.extra.serviceId !== service.id) {
    return { ok: false, reason: "serviceId does not match the issued requirement" };
  }
  if (issued && issued.extra.paymentId.toLowerCase() !== payload.paymentId.toLowerCase()) {
    return { ok: false, reason: "paymentId does not match the issued requirement" };
  }
  if (payload.asset.toLowerCase() !== cfg.tokenAddress.toLowerCase()) {
    return { ok: false, reason: `wrong token: ${payload.asset} (expected ${cfg.tokenAddress})` };
  }
  if (payload.payTo.toLowerCase() !== cfg.routerAddress.toLowerCase()) {
    return { ok: false, reason: `wrong payTo: ${payload.payTo} (expected ${cfg.routerAddress})` };
  }
  if (payload.amount !== service.price.toString()) {
    return { ok: false, reason: `wrong amount: ${payload.amount} (expected ${service.price})` };
  }
  if (payload.expiresAt <= now) return { ok: false, reason: "payment requirement expired" };
  if (payload.type === "eip3009" && payload.validBefore <= now) {
    return { ok: false, reason: "EIP-3009 authorization expired (validBefore in the past)" };
  }
  if (opts.isSettled && (await opts.isSettled(payload.paymentId))) {
    return { ok: false, reason: "paymentId already settled" };
  }
  return { ok: true, service };
}

/** Re-export for callers that resolve a service by its string id. */
export { serviceById };
