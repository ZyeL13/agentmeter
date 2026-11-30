/**
 * Deterministic service implementations.
 *
 * market-snapshot and research are FIXTURE / templated data — they are
 * clearly labeled as such and never presented as live market data.
 * compute does real arithmetic over the caller's dataset.
 */

export interface MarketSnapshot {
  symbol: string;
  priceUsd: number;
  change24hPct: number;
  volume24hUsd: number;
  /** Fixed fixture timestamp (not a live quote). */
  timestamp: string;
  source: "fixture";
  note: string;
}

const FIXTURE_TIMESTAMP = "2026-11-30T00:00:00.000Z";

const MARKET_FIXTURES: Record<string, Omit<MarketSnapshot, "symbol">> = {
  BTC: {
    priceUsd: 97432.1,
    change24hPct: 2.31,
    volume24hUsd: 28_400_000_000,
    timestamp: FIXTURE_TIMESTAMP,
    source: "fixture",
    note: "Fixture data for demo purposes — not a live market quote.",
  },
  ETH: {
    priceUsd: 3412.55,
    change24hPct: 1.08,
    volume24hUsd: 15_200_000_000,
    timestamp: FIXTURE_TIMESTAMP,
    source: "fixture",
    note: "Fixture data for demo purposes — not a live market quote.",
  },
  SOL: {
    priceUsd: 214.87,
    change24hPct: -0.64,
    volume24hUsd: 3_100_000_000,
    timestamp: FIXTURE_TIMESTAMP,
    source: "fixture",
    note: "Fixture data for demo purposes — not a live market quote.",
  },
};

export function marketSnapshot(symbol: string): MarketSnapshot | null {
  const fixture = MARKET_FIXTURES[symbol.toUpperCase()];
  if (!fixture) return null;
  return { symbol: symbol.toUpperCase(), ...fixture };
}

export interface ResearchBrief {
  topic: string;
  asset: string;
  depth: "short" | "standard" | "deep";
  summary: string;
  bullets: string[];
  source: "template";
  note: string;
}

export function researchBrief(
  topic: string,
  asset: string,
  depth: "short" | "standard" | "deep",
): ResearchBrief {
  const bullets = [
    `${asset} is the subject asset for the requested topic: ${topic}.`,
    `Depth "${depth}" brief: key facts are templated from the request, not fetched from a live source.`,
    `No price prediction is made; this brief is a structured summary only.`,
  ];
  if (depth === "deep") {
    bullets.push(
      `Deep brief adds context: consider liquidity, recent volatility and counterparty risk before acting on ${asset}.`,
      `Verify any figure in this brief against a primary source before using it in a decision.`,
    );
  }
  return {
    topic,
    asset: asset.toUpperCase(),
    depth,
    summary:
      `Research brief (${depth}) on "${topic}" for ${asset.toUpperCase()}: ` +
      `a templated, deterministic summary generated from the request parameters. ` +
      `No LLM and no live data source were used.`,
    bullets,
    source: "template",
    note: "Templated fixture data — not live research.",
  };
}

export interface ComputeResult {
  operation: "sum" | "mean" | "volatility" | "summary";
  count: number;
  sum: number;
  mean: number;
  min: number;
  max: number;
  /** Population standard deviation. */
  stddev: number;
  /** The value of the requested operation (sum/mean/stddev; summary returns the mean). */
  value: number;
}

export function computeStats(
  dataset: number[],
  operation: "sum" | "mean" | "volatility" | "summary",
): ComputeResult {
  if (!Array.isArray(dataset) || dataset.length === 0) {
    throw new Error("dataset must be a non-empty array of numbers");
  }
  if (!dataset.every((n) => typeof n === "number" && Number.isFinite(n))) {
    throw new Error("dataset must contain only finite numbers");
  }
  const count = dataset.length;
  const sum = dataset.reduce((a, b) => a + b, 0);
  const mean = sum / count;
  const min = Math.min(...dataset);
  const max = Math.max(...dataset);
  const variance = dataset.reduce((acc, n) => acc + (n - mean) ** 2, 0) / count;
  const stddev = Math.sqrt(variance);
  const value =
    operation === "sum" ? sum : operation === "mean" ? mean : operation === "volatility" ? stddev : mean;
  return { operation, count, sum, mean, min, max, stddev, value };
}
