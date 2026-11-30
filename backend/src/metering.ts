/**
 * Metering: append-only JSONL records + aggregation.
 *
 * Demo and live payments are counted SEPARATELY — the summary returns
 * per-mode buckets and never mixes demo volume into live volume.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

export type MeteringMode = "live" | "demo";

export interface MeteringRecord {
  agent: string;
  provider: string;
  serviceId: string;
  paymentId: string;
  amount: string; // base units, decimal string
  token: string;
  timestamp: string; // ISO
  status: "settled" | "failed";
  txHash?: string;
  httpStatus: number;
  mode: MeteringMode;
}

export interface ModeSummary {
  mode: MeteringMode;
  totalPayments: number;
  /** Total settled volume per token address (base units, decimal strings). */
  totalVolumeByToken: Record<string, string>;
  countByService: Record<string, number>;
  volumeByService: Record<string, string>;
  countByAgent: Record<string, number>;
  countByProvider: Record<string, number>;
  countByDay: Record<string, number>;
  recent: MeteringRecord[];
}

export interface MeteringSummary {
  live: ModeSummary;
  demo: ModeSummary;
}

const emptySummary = (mode: MeteringMode): ModeSummary => ({
  mode,
  totalPayments: 0,
  totalVolumeByToken: {},
  countByService: {},
  volumeByService: {},
  countByAgent: {},
  countByProvider: {},
  countByDay: {},
  recent: [],
});

export class MeteringStore {
  readonly filePath: string;

  constructor(filePath: string) {
    this.filePath = resolve(filePath);
    mkdirSync(dirname(this.filePath), { recursive: true });
  }

  record(rec: MeteringRecord): void {
    appendFileSync(this.filePath, `${JSON.stringify(rec)}\n`, "utf8");
  }

  readAll(): MeteringRecord[] {
    if (!existsSync(this.filePath)) return [];
    const raw = readFileSync(this.filePath, "utf8").trim();
    if (!raw) return [];
    const out: MeteringRecord[] = [];
    for (const line of raw.split("\n")) {
      try {
        out.push(JSON.parse(line) as MeteringRecord);
      } catch {
        // Skip a corrupt line rather than losing the whole file.
      }
    }
    return out;
  }

  summarizeMode(mode: MeteringMode, recentLimit = 20): ModeSummary {
    const s = emptySummary(mode);
    const records = this.readAll().filter((r) => r.mode === mode);
    s.totalPayments = records.length;
    for (const r of records) {
      if (r.status === "settled") {
        s.totalVolumeByToken[r.token] = (
          BigInt(s.totalVolumeByToken[r.token] ?? "0") + BigInt(r.amount)
        ).toString();
        s.volumeByService[r.serviceId] = (
          BigInt(s.volumeByService[r.serviceId] ?? "0") + BigInt(r.amount)
        ).toString();
      }
      s.countByService[r.serviceId] = (s.countByService[r.serviceId] ?? 0) + 1;
      s.countByAgent[r.agent] = (s.countByAgent[r.agent] ?? 0) + 1;
      s.countByProvider[r.provider] = (s.countByProvider[r.provider] ?? 0) + 1;
      const day = r.timestamp.slice(0, 10);
      s.countByDay[day] = (s.countByDay[day] ?? 0) + 1;
    }
    s.recent = [...records].sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1)).slice(0, recentLimit);
    return s;
  }

  summary(recentLimit = 20): MeteringSummary {
    return {
      live: this.summarizeMode("live", recentLimit),
      demo: this.summarizeMode("demo", recentLimit),
    };
  }
}
