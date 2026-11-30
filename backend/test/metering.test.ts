import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MeteringStore, type MeteringRecord } from "../src/metering.js";

function record(overrides: Partial<MeteringRecord> = {}): MeteringRecord {
  return {
    agent: "0xAgent",
    provider: "0xProvider",
    serviceId: "market-snapshot",
    paymentId: "0xPay",
    amount: "10000",
    token: "0xToken",
    timestamp: "2026-11-30T10:00:00.000Z",
    status: "settled",
    txHash: "0xTx",
    httpStatus: 200,
    mode: "live",
    ...overrides,
  };
}

describe("MeteringStore", () => {
  it("records JSONL and aggregates demo and live SEPARATELY", () => {
    const dir = mkdtempSync(join(tmpdir(), "agentmeter-metering-"));
    const store = new MeteringStore(join(dir, "metering.jsonl"));
    store.record(record({ paymentId: "0x1", amount: "10000", serviceId: "market-snapshot", mode: "live" }));
    store.record(record({ paymentId: "0x2", amount: "50000", serviceId: "research", mode: "live" }));
    store.record(record({ paymentId: "0x3", amount: "10000", serviceId: "market-snapshot", mode: "demo" }));
    store.record(
      record({ paymentId: "0x4", amount: "20000", serviceId: "compute", mode: "live", status: "failed", httpStatus: 402 }),
    );

    const summary = store.summary();
    expect(summary.live.totalPayments).toBe(3);
    expect(summary.demo.totalPayments).toBe(1);
    // Live volume counts settled only: 10000 + 50000 (failed compute excluded).
    expect(summary.live.totalVolumeByToken["0xToken"]).toBe("60000");
    expect(summary.demo.totalVolumeByToken["0xToken"]).toBe("10000");
    expect(summary.live.countByService["market-snapshot"]).toBe(1);
    expect(summary.live.countByService["research"]).toBe(1);
    expect(summary.live.countByService["compute"]).toBe(1);
    expect(summary.live.recent).toHaveLength(3);
    expect(summary.demo.recent).toHaveLength(1);
    // Demo volume never leaks into live.
    expect(summary.live.totalVolumeByToken["0xToken"]).not.toBe("70000");
  });

  it("returns empty summaries when no records exist", () => {
    const dir = mkdtempSync(join(tmpdir(), "agentmeter-metering-"));
    const store = new MeteringStore(join(dir, "metering.jsonl"));
    const summary = store.summary();
    expect(summary.live.totalPayments).toBe(0);
    expect(summary.demo.totalPayments).toBe(0);
    expect(summary.live.recent).toEqual([]);
  });
});
