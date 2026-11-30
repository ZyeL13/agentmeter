/**
 * EIP-3009 ReceiveWithAuthorization signing helpers.
 *
 * The signed nonce MUST equal keccak256(abi.encode(paymentId)) — the same
 * binding the AgentPaymentRouter enforces on-chain — so one signature can
 * settle exactly one paymentId, and only the router (the `to`) can pull
 * the funds.
 */
import { keccak256, parseSignature, type Hex, type TypedDataDomain } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";

export function authorizationNonce(paymentId: Hex): Hex {
  // abi.encode(bytes32) is the 32 bytes themselves.
  return keccak256(paymentId);
}

export const RECEIVE_WITH_AUTHORIZATION_TYPES = {
  ReceiveWithAuthorization: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "validAfter", type: "uint256" },
    { name: "validBefore", type: "uint256" },
    { name: "nonce", type: "bytes32" },
  ],
} as const;

export interface AuthorizationMessage {
  from: Hex;
  to: Hex;
  value: bigint;
  validAfter: bigint;
  validBefore: bigint;
  nonce: Hex;
}

export interface SignedAuthorization {
  v: number;
  r: Hex;
  s: Hex;
  signature: Hex;
}

/** Sign a ReceiveWithAuthorization with a viem local account. */
export async function signReceiveAuthorization(
  account: PrivateKeyAccount,
  domain: TypedDataDomain,
  message: AuthorizationMessage,
): Promise<SignedAuthorization> {
  const signature = await account.signTypedData({
    domain,
    types: RECEIVE_WITH_AUTHORIZATION_TYPES,
    primaryType: "ReceiveWithAuthorization",
    message,
  });
  const { v, r, s } = parseSignature(signature);
  return { v: Number(v), r, s, signature };
}
