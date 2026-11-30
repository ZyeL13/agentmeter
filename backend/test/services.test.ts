import { describe, expect, it } from "vitest";
import { computeStats, marketSnapshot, researchBrief } from "../src/services.js";

describe("marketSnapshot fixtures", () => {
  it("returns the BTC fixture with fixed price/change/volume and a fixture label", () => {
    const snap = marketSnapshot("BTC");
    expect(snap).not.toBeNull();
    expect(snap!.symbol).toBe("BTC");
    expect(snap!.priceUsd).toBe(97432.1);
    expect(snap!.change24hPct).toBe(2.31);
    expect(snap!.volume24hUsd).toBe(28_400_000_000);
    expect(snap!.source).toBe("fixture");
    expect(snap!.timestamp).toBe("2026-11-30T00:00:00.000Z");
  });

  it("is case-insensitive and covers ETH and SOL", () => {
    expect(marketSnapshot("eth")!.priceUsd).toBe(3412.55);
    expect(marketSnapshot("Sol")!.change24hPct).toBe(-0.64);
  });

  it("returns null for an unknown symbol", () => {
    expect(marketSnapshot("DOGE")).toBeNull();
  });
});

describe("researchBrief", () => {
  it("templates a structured summary from topic/asset/depth", () => {
    const brief = researchBrief("layer-2 scaling", "eth", "deep");
    expect(brief.asset).toBe("ETH");
    expect(brief.depth).toBe("deep");
    expect(brief.summary).toContain("layer-2 scaling");
    expect(brief.summary).toContain("ETH");
    expect(brief.source).toBe("template");
    expect(brief.bullets.length).toBeGreaterThanOrEqual(4);
  });
});

describe("computeStats (real arithmetic)", () => {
  it("computes sum/mean/min/max/population stddev for [1,2,3,4,5]", () => {
    const r = computeStats([1, 2, 3, 4, 5], "summary");
    expect(r.count).toBe(5);
    expect(r.sum).toBe(15);
    expect(r.mean).toBe(3);
    expect(r.min).toBe(1);
    expect(r.max).toBe(5);
    expect(r.stddev).toBeCloseTo(Math.sqrt(2), 10);
    expect(r.value).toBe(3);
  });

  it("returns the requested operation as value", () => {
    expect(computeStats([2, 4], "sum").value).toBe(6);
    expect(computeStats([2, 4], "mean").value).toBe(3);
    expect(computeStats([2, 4], "volatility").value).toBeCloseTo(1, 10);
  });

  it("rejects empty and non-finite datasets", () => {
    expect(() => computeStats([], "sum")).toThrow("non-empty");
    expect(() => computeStats([1, Number.NaN], "sum")).toThrow("finite");
    expect(() => computeStats([1, Number.POSITIVE_INFINITY], "sum")).toThrow("finite");
  });
});
