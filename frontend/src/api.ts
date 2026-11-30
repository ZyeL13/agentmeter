import { DEMO_MODE, GATEWAY_URL } from './config'

export interface Service {
  id: string
  provider: string
  description: string
  price: number | string
  token: string
  available: boolean
  requests?: number
  revenue?: number | string
}

export interface PaymentRecord {
  paymentId: string
  agent: string
  provider: string
  serviceId: string
  amount: number | string
  token: string
  timestamp: string | number
  status: string
  txHash?: string | null
  mode?: string
}

export interface MeteringSummary {
  mode?: string
  totals?: { volume?: number | string; txCount?: number; requests?: number }
  totalVolume?: number | string
  txCount?: number
  totalRequests?: number
  activeAgents?: number
  registeredProviders?: number
  byAgent?: Record<string, { volume?: number | string; count?: number; requests?: number }>
  byProvider?: Record<string, { volume?: number | string; count?: number; requests?: number; revenue?: number | string }>
  byService?: Record<string, { volume?: number | string; count?: number; requests?: number }>
  byDay?: Record<string, { volume?: number | string; count?: number }>
  byToken?: Record<string, { volume?: number | string; count?: number }>
  recent?: PaymentRecord[]
}

/**
 * Raw shape returned by the gateway: per-mode buckets, never mixed.
 * The UI's flat MeteringSummary is built from these by fetchSummary().
 * (Found 30 Nov 2026: the UI used to read the raw shape as if it were flat,
 * so every card showed "—" / "No payments recorded yet" on the live site
 * even though the gateway returned real payments.)
 */
export interface RawModeSummary {
  mode: 'live' | 'demo'
  totalPayments: number
  totalVolumeByToken: Record<string, string>
  countByService: Record<string, number>
  volumeByService: Record<string, string>
  countByAgent: Record<string, number>
  countByProvider: Record<string, number>
  countByDay: Record<string, number>
  recent: PaymentRecord[]
}

export interface RawMeteringSummary {
  live: RawModeSummary
  demo: RawModeSummary
}

const emptyMode = (mode: 'live' | 'demo'): RawModeSummary => ({
  mode,
  totalPayments: 0,
  totalVolumeByToken: {},
  countByService: {},
  volumeByService: {},
  countByAgent: {},
  countByProvider: {},
  countByDay: {},
  recent: []
})

function sumBaseUnits(values: Record<string, string | number>): string {
  let total = 0n
  for (const v of Object.values(values)) {
    try {
      total += BigInt(String(v))
    } catch {
      total += BigInt(Math.trunc(Number(v) || 0))
    }
  }
  return total.toString()
}

function mergeCounts(a: Record<string, number>, b: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = { ...a }
  for (const [k, v] of Object.entries(b)) out[k] = (out[k] ?? 0) + v
  return out
}

function mergeVolumes(a: Record<string, string>, b: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = { ...a }
  for (const [k, v] of Object.entries(b)) out[k] = sumBaseUnits({ a: out[k] ?? '0', b: v })
  return out
}

function normalizeSummary(raw: RawMeteringSummary, activeMode: 'live' | 'demo'): MeteringSummary {
  const live = raw.live ?? emptyMode('live')
  const demo = raw.demo ?? emptyMode('demo')
  const active = activeMode === 'demo' ? demo : live
  const countByService = mergeCounts(live.countByService, demo.countByService)
  const volumeByService = mergeVolumes(live.volumeByService, demo.volumeByService)
  const byService: NonNullable<MeteringSummary['byService']> = {}
  for (const [k, count] of Object.entries(countByService)) {
    byService[k] = {
      count,
      volume: volumeByService[k] ?? '0',
      requests: count
    }
  }
  const counts = (r: Record<string, number>): Record<string, { volume?: string; count?: number; requests?: number }> =>
    Object.fromEntries(Object.entries(r).map(([k, count]) => [k, { volume: '0', count, requests: count }]))
  const totalVolumeByToken = mergeVolumes(live.totalVolumeByToken, demo.totalVolumeByToken)
  return {
    mode: active.mode,
    totalVolume: sumBaseUnits(active.totalVolumeByToken),
    txCount: active.totalPayments,
    activeAgents: Object.keys(active.countByAgent).length,
    registeredProviders: Object.keys(active.countByProvider).length,
    byAgent: counts(mergeCounts(live.countByAgent, demo.countByAgent)),
    byProvider: counts(mergeCounts(live.countByProvider, demo.countByProvider)),
    byService,
    byDay: counts(mergeCounts(live.countByDay, demo.countByDay)),
    byToken: Object.fromEntries(
      Object.entries(totalVolumeByToken).map(([k, v]) => [
        k, { volume: v, count: live.totalPayments + demo.totalPayments }
      ])
    ),
    recent: [...(live.recent ?? []), ...(demo.recent ?? [])].sort((a, b) =>
      String(a.timestamp) < String(b.timestamp) ? 1 : -1
    )
  }
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${GATEWAY_URL}${path}`)
  const text = await res.text()
  let body: unknown = text
  try {
    body = JSON.parse(text)
  } catch {
    // keep raw text
  }
  if (!res.ok) {
    const err = new Error(`GET ${path} failed: HTTP ${res.status}`) as Error & { status: number; body: unknown }
    err.status = res.status
    err.body = body
    throw err
  }
  return body as T
}

export async function fetchServices(): Promise<Service[]> {
  const data = await getJson<Service[] | { services: Service[] }>('/api/services')
  return Array.isArray(data) ? data : data.services ?? []
}

export async function fetchSummary(): Promise<MeteringSummary> {
  const raw = await getJson<RawMeteringSummary>('/api/metering/summary')
  return normalizeSummary(raw, DEMO_MODE ? 'demo' : 'live')
}

export async function fetchHealth(): Promise<unknown> {
  return getJson<unknown>('/health')
}

/** Raw request used by "Try it": returns status + parsed/raw body so a 402 is shown honestly. */
export async function tryService(
  path: string,
  method: 'GET' | 'POST',
  body?: unknown
): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${GATEWAY_URL}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined
  })
  const text = await res.text()
  let parsed: unknown = text
  try {
    parsed = JSON.parse(text)
  } catch {
    // raw text
  }
  return { status: res.status, body: parsed }
}

export function fmtAmount(amount: number | string | bigint, decimals = 6): string {
  if (typeof amount === 'bigint') {
    const s = amount.toString().padStart(decimals + 1, '0')
    return `${s.slice(0, -decimals)}.${s.slice(-decimals)}`.replace(/\.?0+$/, '')
  }
  const n = Number(amount)
  if (!Number.isFinite(n)) return String(amount)
  return (n / 10 ** decimals).toFixed(decimals).replace(/\.?0+$/, '')
}

export function fmtTime(ts: string | number): string {
  const d = new Date(typeof ts === 'number' && ts < 1e12 ? ts * 1000 : ts)
  return Number.isNaN(d.getTime()) ? String(ts) : d.toLocaleString()
}

export function shortAddr(addr: string): string {
  return addr.length > 13 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr
}
