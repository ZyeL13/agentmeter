# Threat Model — AgentMeter

Scope: the on-chain contracts (`AgentSpendingPolicy`, `AgentPaymentRouter`),
the x402 gateway (backend), the autonomous-agent client, and the frontend.
Assumes Aevum testnet, tUSD8 (6 decimals), legacy transactions, ~1 gwei gas.

## 1. Spending abuse (agent overspends its budget)

| Attack | Mitigation as implemented | Residual risk |
| --- | --- | --- |
| Per-transaction overspend (amount > maxPerTx) | Router calls `policy.canSpend(...)` before every settlement; reverts with `SpendDenied` reason. | None on the router path. A policy does **not** stop an EOA from sending ERC-20 directly — it gates only router settlement. Documented, not hidden. |
| Daily overspend (sum > maxPerDay) | `dailySpent` keyed by UTC day; `recordSpend` updates it atomically in the same tx as settlement. | Same EOA caveat as above. |
| Unauthorized provider | `isProviderAllowed` mapping checked in `canSpend`. | Allowlist is per-agent; a misconfigured policy (wrong provider address) is an operator error. Frontend shows the allowlist check explicitly. |
| Unauthorized service | `isServiceAllowed` mapping checked in `canSpend`. | Same as above. Service IDs are hashes — a typo'd service name yields a different ID and is denied by default. |
| Expired policy | `expiresAt` checked in `canSpend`; expired policies deny. | Clock is `block.timestamp`; a policy expiring mid-day stops further spend. No grace period — by design. |
| Revoked policy | `revokePolicy` sets `active=false`; `canSpend` denies. | Revocation is on-chain and immediate, but in-flight settlements already mined cannot be undone. |

## 2. Payment attacks (x402 / settlement)

| Attack | Mitigation as implemented | Residual risk |
| --- | --- | --- |
| Replay (same authorization used twice) | EIP-3009 `receiveWithAuthorization` consumes the authorization nonce on-chain; the router also marks `paymentId` settled and rejects duplicates (`isSettled` check). | None if the token contract enforces nonce consumption (standard EIP-3009 behaviour — verified against the tUSD8 interface, not yet live-tested on testnet). |
| Duplicate settlement (same paymentId, second call) | `isSettled(paymentId)` guard in the router; second `pay`/`payWithAuthorization` reverts. | None on-chain. Backend must also treat a duplicate `paymentId` as already-settled, not as a new charge. |
| Fake tx hash (client claims payment with a hash it never made) | Gateway never trusts a client-provided hash: it verifies the settlement independently via RPC (`eth_getTransactionReceipt` + router `isSettled`) before releasing the response. | A hash for a *different* payment (wrong paymentId/amount) fails the receipt/settlement cross-check. |
| Wrong token | Router checks `allowedTokens[token]`; only tUSD8 is allowlisted. | Token allowlist is owner-controlled; a mistaken owner update could allowlist a malicious token. Owner is the deployer; keep the key offline. |
| Wrong chain | EIP-712 domain and x402 `network: "eip155:44005"` pin the chain; signatures for another chain do not verify. | A client that signs on the wrong chain gets a rejected payment, not a loss — verification fails closed. |
| Wrong provider / amount | `paymentId` binds provider, serviceId, token, amount, requestHash and deadline; any mismatch fails validation and the EIP-3009 authorization (which encodes amount + recipient) will not match. | None if the gateway compares the requirement it issued with the settlement it observes — it does. |
| Expired requirement | `deadline` / `validBefore` checked on-chain and by the gateway before settlement. | Clock skew between gateway and chain is bounded by block time; deadlines should include a margin (recommended ≥ 60 s). |

## 3. Backend attacks

| Attack | Mitigation as implemented | Residual risk |
| --- | --- | --- |
| Malformed request (bad JSON, huge body, bad symbol) | Input validation on every endpoint; bounded body parsing; `symbol` allowlisted/validated before any pricing. | Validation rules are per-endpoint; a new endpoint must add its own — no global schema enforcement yet. |
| Provider impersonation (attacker claims to be a registered provider) | Provider identity is the on-chain address in the settlement; the gateway pays the provider recorded in the settled payment, not a self-asserted name. | Provider *metadata* (display name, description) is self-asserted and untrusted — shown as such. |
| Unauthorized verification (attacker calls the verify/settle path directly) | Verification/settlement is server-side only; the client never decides whether a payment is valid. | The gateway's own key/operator credentials are the trust root — standard server-side secret handling applies. |
| Double delivery (service delivered twice for one payment) | `paymentId` is idempotency key end-to-end: one settlement → one delivery; replays return the cached result, not a second delivery. | Requires the backend to persist the paymentId→result mapping; if that store is lost, a replay could re-deliver. |
| Payment-success / service-failure (paid, then the service errors) | Settlement and delivery are ordered so a failed delivery is recorded against the settled paymentId; refunds are out of scope for the challenge (testnet, tiny amounts) and must be handled manually by the provider. | **Residual: no automated refund path.** A paid-but-failed request loses the (small) fee unless the provider refunds manually. Documented in the demo flow. |
| Settlement race (two settlements for one paymentId concurrently) | On-chain `isSettled` guard is atomic — only the first mined settlement succeeds; the second reverts. The gateway serializes by paymentId. | A race between two gateways (not deployed) is not covered. Single-gateway deployment only. |

## 4. Wallet safety (operator / agent keys)

| Attack / risk | Mitigation as implemented | Residual risk |
| --- | --- | --- |
| Key leakage (deployer / agent private key) | No private key is stored in the repo. The deployer key is generated by the operator at deploy time. Agent keys live only in the operator's environment. | Operator key management is out of scope for the code; a leaked deployer key = owner control of both contracts. Use a throwaway deployer (as specified) and transfer ownership to a safer key after deployment. |
| Unlimited approval (agent approves router for `type(uint256).max`) | Frontend and agent client recommend **exact-amount approvals** per payment (EIP-3009 authorization is inherently exact-amount + expiry-bounded). The router never requests unlimited allowance. | An operator who manually grants unlimited allowance bypasses the per-tx cap *for token movement* — the policy still caps router settlement, but a compromised router owner could pull up to the allowance. Exact-amount approval is the defence; it is a recommendation, not enforceable in code. |
| Malicious token (fake tUSD8) | Token address is pinned to `0x456569838f1d43009A91ebA4263147Afd7233483` in config and the router allowlist; the frontend displays it. | A user who edits their local config to a different token address is on their own — config is not attested. |
| Untrusted payment requirement (phishing 402 from a malicious gateway) | The agent client validates the requirement before signing: network `eip155:44005`, asset = pinned tUSD8, amount ≤ policy maxPerTx, provider/service allowlisted, deadline sane. It never signs a requirement that fails policy. | A requirement that passes all checks but comes from a malicious provider still pays that provider — the policy is the last line, and it is only as good as the allowlist the owner set. |
| Unauthorized signing (agent signs something it should not) | The agent signs only EIP-3009 authorizations for validated requirements, with `validBefore` bounded and `from` = its own address. It never signs blind hashes or arbitrary messages. | The agent's key, if exfiltrated, can sign anything — same as any EOA. Keep the agent key in the operator's environment, never in the repo. |

## 5. Honest limits of the allowance model

- The policy gates **router settlement only**. It cannot prevent the agent EOA
  from transferring tUSD8 directly, approving another contract, or interacting
  with other protocols. The policy is a budget control on the metered-payment
  path, not a wallet lockdown.
- Exact-amount approvals are recommended but not enforceable on-chain by the
  router; the defence is operational (agent client + docs), not cryptographic.
- There is **no automated refund path** for paid-but-failed service delivery
  (see §3).
- The x402 facilitator is not integrated (no public endpoint); verification is
  direct on-chain. A future facilitator integration must preserve the
  independent-RPC-confirmation rule — never trust a facilitator's word alone
  about settlement.
