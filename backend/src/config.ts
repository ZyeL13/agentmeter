/**
 * AgentMeter backend configuration.
 *
 * Env vars (see backend/.env.example). Demo mode = local anvil chain 31337
 * + MockUSD8; live mode = QDay Aevum testnet (chain 44005) + tUSD8.
 * RELAYER_PRIVATE_KEY is optional and is NEVER logged.
 */
import { isAddress, keccak256, toHex, type Address, type Hex } from "viem";

export const TUSD8_LIVE_ADDRESS =
  "0x456569838f1d43009A91ebA4263147Afd7233483" as Address;
export const AEVUM_RPC_URL = "https://rpc-test.qday.info";
export const AEVUM_CHAIN_ID = 44005;
export const ANVIL_CHAIN_ID = 31337;
export const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

export interface ServiceDef {
  id: string;
  name: string;
  description: string;
  /** Price in token base units (tUSD8 / MockUSD8 have 6 decimals). */
  price: bigint;
  serviceId: Hex;
}

export function serviceIdOf(name: string): Hex {
  return keccak256(toHex(name));
}

export const SERVICES: ServiceDef[] = [
  {
    id: "market-snapshot",
    name: "Market Snapshot",
    description: "Latest price, 24h change and 24h volume for a crypto asset (fixture data).",
    price: 10_000n, // 0.01 tUSD8
    serviceId: serviceIdOf("market-snapshot"),
  },
  {
    id: "research",
    name: "Research Brief",
    description: "Templated structured research summary for a topic/asset (no LLM).",
    price: 50_000n, // 0.05 tUSD8
    serviceId: serviceIdOf("research"),
  },
  {
    id: "compute",
    name: "Compute",
    description: "Real arithmetic over a dataset: sum, mean, min, max, volatility (stddev).",
    price: 20_000n, // 0.02 tUSD8
    serviceId: serviceIdOf("compute"),
  },
];

export function serviceById(id: string): ServiceDef | undefined {
  return SERVICES.find((s) => s.id === id);
}

export function serviceByServiceId(serviceId: string): ServiceDef | undefined {
  return SERVICES.find((s) => s.serviceId.toLowerCase() === serviceId.toLowerCase());
}

export interface AppConfig {
  rpcUrl: string;
  chainId: number;
  tokenAddress: Address;
  tokenName: string;
  tokenVersion: string;
  routerAddress: Address;
  policyAddress: Address;
  providerAddress: Address;
  relayerPrivateKey?: Hex;
  port: number;
  demoMode: boolean;
  meteringFile: string;
}

function envAddress(env: NodeJS.ProcessEnv, key: string, fallback: Address): Address {
  const raw = env[key];
  if (!raw) return fallback;
  if (!isAddress(raw)) throw new Error(`Invalid address in ${key}: ${raw}`);
  return raw as Address;
}

function envInt(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const raw = env[key];
  if (!raw) return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n)) throw new Error(`Invalid integer in ${key}: ${raw}`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const demoMode = (env.DEMO_MODE ?? "false").toLowerCase() === "true";
  const chainId = envInt(env, "CHAIN_ID", demoMode ? ANVIL_CHAIN_ID : AEVUM_CHAIN_ID);
  const relayerKey = env.RELAYER_PRIVATE_KEY;
  if (relayerKey && !/^0x[0-9a-fA-F]{64}$/.test(relayerKey)) {
    throw new Error("RELAYER_PRIVATE_KEY must be a 0x-prefixed 32-byte hex private key");
  }
  return {
    rpcUrl: env.RPC_URL ?? (demoMode ? "http://127.0.0.1:8545" : AEVUM_RPC_URL),
    chainId,
    tokenAddress: envAddress(env, "TUSD8", TUSD8_LIVE_ADDRESS),
    // EIP-712 domain of the token: MockUSD8 v"1" in demo, tUSD8 v"2" live.
    tokenName: env.TOKEN_NAME ?? (demoMode ? "MockUSD8" : "tUSD8"),
    tokenVersion: env.TOKEN_VERSION ?? (demoMode ? "1" : "2"),
    routerAddress: envAddress(env, "ROUTER_ADDRESS", ZERO_ADDRESS),
    policyAddress: envAddress(env, "POLICY_ADDRESS", ZERO_ADDRESS),
    providerAddress: envAddress(env, "PROVIDER_ADDRESS", ZERO_ADDRESS),
    relayerPrivateKey: relayerKey as Hex | undefined,
    port: envInt(env, "PORT", 3001),
    demoMode,
    meteringFile: env.METERING_FILE ?? "data/metering.jsonl",
  };
}

/** Human-readable price: base units (6 decimals) -> "0.01". */
export function humanPrice(baseUnits: bigint): string {
  const whole = baseUnits / 1_000_000n;
  const frac = baseUnits % 1_000_000n;
  return `${whole}.${frac.toString().padStart(6, "0").replace(/0+$/, "") || "0"}`;
}
