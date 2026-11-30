/**
 * Pure policy validation for the autonomous agent.
 *
 * Mirrors the on-chain AgentSpendingPolicy.canSpend checks, plus the
 * agent-side balance check, so the agent can refuse a payment BEFORE
 * signing anything. No RPC calls here — fully unit-testable.
 */
import type { Address, Hex } from "viem";

export interface PolicyView {
  agent: Address;
  owner: Address;
  maxPerTx: bigint;
  maxPerDay: bigint;
  token: Address;
  expiresAt: bigint;
  active: boolean;
  allowedProviders: Set<string>; // lowercase addresses
  allowedServices: Set<string>; // lowercase serviceId hex
}

export interface RequirementView {
  amount: bigint;
  token: Address;
  provider: Address;
  serviceId: Hex;
  expiresAt: number;
}

export type PolicyCheck = { ok: true } | { ok: false; reason: string };

export function validateAgainstPolicy(
  policy: PolicyView,
  req: RequirementView,
  spentToday: bigint,
  balance: bigint,
  nowSeconds: number,
): PolicyCheck {
  if (!policy.active) return { ok: false, reason: "no active policy" };
  if (Number(policy.expiresAt) <= nowSeconds) return { ok: false, reason: "policy expired" };
  if (req.expiresAt <= nowSeconds) return { ok: false, reason: "payment requirement expired" };
  if (req.token.toLowerCase() !== policy.token.toLowerCase()) {
    return { ok: false, reason: `token not allowed: ${req.token}` };
  }
  if (!policy.allowedProviders.has(req.provider.toLowerCase())) {
    return { ok: false, reason: `provider not allowed: ${req.provider}` };
  }
  if (!policy.allowedServices.has(req.serviceId.toLowerCase())) {
    return { ok: false, reason: `service not allowed: ${req.serviceId}` };
  }
  if (req.amount === 0n || req.amount > policy.maxPerTx) {
    return {
      ok: false,
      reason: `exceeds per-transaction limit: ${req.amount} > maxPerTx ${policy.maxPerTx}`,
    };
  }
  if (spentToday + req.amount > policy.maxPerDay) {
    return {
      ok: false,
      reason: `exceeds daily limit: spent ${spentToday} + ${req.amount} > maxPerDay ${policy.maxPerDay}`,
    };
  }
  if (balance < req.amount) {
    return { ok: false, reason: `insufficient funds: balance ${balance} < amount ${req.amount}` };
  }
  return { ok: true };
}
