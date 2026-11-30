import { GATEWAY_URL } from './config'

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
  return getJson<MeteringSummary>('/api/metering/summary')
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
