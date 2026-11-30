import { useCallback, useEffect, useMemo, useState } from 'react'
import { encodeFunctionData, formatUnits, isAddress } from 'viem'
import './styles.css'
import {
  CHAIN_ID,
  DEMO_MODE,
  EXPLORER_TX,
  POLICY_ADDRESS,
  ROUTER_ADDRESS,
  TUSD8
} from './config'
import {
  checkAllowances,
  isSettled,
  policyAbiTyped,
  readPolicy,
  SERVICE_NAMES,
  SERVICE_PRICES,
  serviceId
} from './chain'
import {
  fetchHealth,
  fetchServices,
  fetchSummary,
  fmtAmount,
  fmtTime,
  shortAddr,
  tryService,
  type MeteringSummary,
  type PaymentRecord,
  type Service
} from './api'

type Tab = 'overview' | 'agent' | 'marketplace' | 'provider' | 'explorer' | 'policy'

const TABS: { id: Tab; label: string }[] = [
  { id: 'overview', label: 'Overview' },
  { id: 'agent', label: 'Agent Dashboard' },
  { id: 'marketplace', label: 'Service Marketplace' },
  { id: 'provider', label: 'Provider Dashboard' },
  { id: 'explorer', label: 'Transaction Explorer' },
  { id: 'policy', label: 'Policy Manager' }
]

function useSummary() {
  const [summary, setSummary] = useState<MeteringSummary | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const load = useCallback(async () => {
    setLoading(true)
    try {
      const s = await fetchSummary()
      setSummary(s)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setSummary(null)
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => {
    void load()
  }, [load])
  return { summary, error, loading, reload: load }
}

function totalsOf(s: MeteringSummary | null) {
  if (!s) return { volume: '—', txCount: '—', requests: '—' }
  const t = s.totals ?? {}
  const volume = t.volume ?? s.totalVolume ?? '—'
  const txCount = t.txCount ?? s.txCount ?? '—'
  const requests = t.requests ?? s.totalRequests ?? '—'
  return {
    // Volumes arrive as base-unit strings from the gateway ("20000" = 0.02
    // tUSD8 at 6dp); format them, don't print the raw string.
    volume: fmtAmount(volume),
    txCount: String(txCount),
    requests: String(requests)
  }
}

function modeOf(s: MeteringSummary | null): string {
  if (DEMO_MODE) return 'demo'
  return (s?.mode ?? 'live').toLowerCase()
}

function PaymentsTable({ payments, showMode }: { payments: PaymentRecord[]; showMode?: boolean }) {
  if (!payments.length) return <p className="muted">No payments recorded yet.</p>
  return (
    <div style={{ overflowX: 'auto' }}>
      <table>
        <thead>
          <tr>
            <th>Payment ID</th>
            <th>Agent</th>
            <th>Provider</th>
            <th>Service</th>
            <th>Amount</th>
            <th>Tx hash</th>
            <th>Status</th>
            {showMode && <th>Mode</th>}
            <th>Time</th>
          </tr>
        </thead>
        <tbody>
          {payments.map((p) => (
            <tr key={p.paymentId}>
              <td className="mono">{shortAddr(p.paymentId)}</td>
              <td className="mono">{shortAddr(p.agent)}</td>
              <td className="mono">{shortAddr(p.provider)}</td>
              <td>{p.serviceId}</td>
              <td>
                {fmtAmount(p.amount)} <span className="muted">tUSD8</span>
              </td>
              <td className="mono">
                {p.txHash && p.mode === 'live' ? (
                  <a href={`${EXPLORER_TX}${p.txHash}`} target="_blank" rel="noreferrer">
                    {shortAddr(p.txHash)}
                  </a>
                ) : (
                  (p.txHash ? shortAddr(p.txHash) : '—')
                )}
              </td>
              <td>
                <span className={`badge ${p.status === 'settled' ? 'settled' : p.status === 'failed' ? 'failed' : 'pending'}`}>
                  {p.status}
                </span>
              </td>
              {showMode && (
                <td>
                  <span className={`badge ${p.mode === 'live' ? 'live' : 'demo'}`}>{p.mode ?? '—'}</span>
                </td>
              )}
              <td className="small">{fmtTime(p.timestamp)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Overview({ summary, error, loading }: ReturnType<typeof useSummary>) {
  const mode = modeOf(summary)
  const t = totalsOf(summary)
  const live = (summary?.recent ?? []).filter((p) => (p.mode ?? 'live') === 'live')
  const demo = (summary?.recent ?? []).filter((p) => p.mode === 'demo')
  const liveVolume = live.reduce((a, p) => a + Number(p.amount ?? 0), 0)
  const demoVolume = demo.reduce((a, p) => a + Number(p.amount ?? 0), 0)
  return (
    <section>
      <h1>Overview</h1>
      <p className="muted">
        Metered x402 payments on QDay Aevum Testnet (chain {CHAIN_ID}). Live and demo
        figures are kept separate — demo volume is simulated and never counts toward live totals.
      </p>
      {loading && <p className="muted">Loading metering summary…</p>}
      {error && (
        <div className="error">
          Backend unreachable: {error}. Is the gateway running on{' '}
          <code>http://localhost:3001</code>? Start it with <code>npm run dev</code> in{' '}
          <code>backend/</code>. This page shows nothing rather than fake numbers.
        </div>
      )}
      {summary && (
        <>
          <div className="grid">
            <div className="card live-total">
              <div className="label">Live volume (tUSD8)</div>
              <div className="value">{mode === 'demo' ? fmtAmount(liveVolume) : t.volume}</div>
              <div className="sub">on-chain settled payments only</div>
            </div>
            <div className="card demo-total">
              <div className="label">Demo volume (tUSD8)</div>
              <div className="value">{mode === 'demo' ? t.volume : fmtAmount(demoVolume)}</div>
              <div className="sub">simulated — not on-chain volume</div>
            </div>
            <div className="card">
              <div className="label">Transactions</div>
              <div className="value">{t.txCount}</div>
              <div className="sub">settled payments recorded</div>
            </div>
            <div className="card">
              <div className="label">Active agents</div>
              <div className="value">{summary.activeAgents ?? '—'}</div>
              <div className="sub">agents with payments</div>
            </div>
            <div className="card">
              <div className="label">Registered providers</div>
              <div className="value">{summary.registeredProviders ?? '—'}</div>
              <div className="sub">providers offering services</div>
            </div>
            <div className="card">
              <div className="label">Total API requests</div>
              <div className="value">{t.requests}</div>
              <div className="sub">paid + unpaid attempts</div>
            </div>
          </div>
          <h2>Recent payments</h2>
          <PaymentsTable payments={summary.recent ?? []} showMode />
          <h2>By service</h2>
          {summary.byService && Object.keys(summary.byService).length > 0 ? (
            <table>
              <thead>
                <tr><th>Service</th><th>Requests</th><th>Volume (tUSD8)</th></tr>
              </thead>
              <tbody>
                {Object.entries(summary.byService).map(([k, v]) => (
                  <tr key={k}>
                    <td>{k}</td>
                    <td>{v.count ?? v.requests ?? '—'}</td>
                    <td>{fmtAmount(v.volume ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted">No per-service breakdown reported by the gateway.</p>
          )}
        </>
      )}
    </section>
  )
}

function AgentDashboard({ summary }: { summary: MeteringSummary | null }) {
  const [agent, setAgent] = useState('')
  const [provider, setProvider] = useState('')
  const [result, setResult] = useState<Awaited<ReturnType<typeof readPolicy>> | null>(null)
  const [allow, setAllow] = useState<Awaited<ReturnType<typeof checkAllowances>> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  const load = async () => {
    if (!isAddress(agent)) {
      setError('Enter a valid agent address (0x…).')
      return
    }
    setError(null)
    setLoading(true)
    try {
      const r = await readPolicy(agent as `0x${string}`)
      setResult(r)
      if (provider && isAddress(provider)) {
        setAllow(await checkAllowances(agent as `0x${string}`, provider as `0x${string}`))
      } else {
        setAllow(null)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setResult(null)
    } finally {
      setLoading(false)
    }
  }

  const mine = useMemo(
    () =>
      (summary?.recent ?? []).filter(
        (p) => agent && p.agent.toLowerCase() === agent.toLowerCase()
      ),
    [summary, agent]
  )
  const remaining =
    result ? result.policy.maxPerDay - result.spentToday : 0n
  const pct =
    result && result.policy.maxPerDay > 0n
      ? Number((result.spentToday * 100n) / result.policy.maxPerDay)
      : 0

  return (
    <section>
      <h1>Agent Dashboard</h1>
      <p className="muted">
        Reads the agent&apos;s spending policy directly from the AgentSpendingPolicy contract
        on Aevum testnet via RPC. No backend involved in these reads.
      </p>
      {!POLICY_ADDRESS && (
        <div className="warn">
          VITE_POLICY_ADDRESS is not set — on-chain policy reads are disabled until the
          contract is deployed and the address is added to <code>frontend/.env</code>.
        </div>
      )}
      <div className="form-row">
        <div>
          <label>Agent address</label>
          <input value={agent} onChange={(e) => setAgent(e.target.value)} placeholder="0x…" />
        </div>
        <div>
          <label>Provider address (optional, for allowlist check)</label>
          <input value={provider} onChange={(e) => setProvider(e.target.value)} placeholder="0x…" />
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button className="btn" onClick={() => void load()} disabled={loading || !POLICY_ADDRESS}>
            {loading ? 'Reading…' : 'Read policy'}
          </button>
        </div>
      </div>
      {error && <div className="error">{error}</div>}
      {result && (
        <>
          <h2>Policy</h2>
          <div className="grid">
            <div className="card">
              <div className="label">Status</div>
              <div className="value" style={{ fontSize: 18 }}>
                {result.policy.active ? 'Active' : 'Inactive / none'}
              </div>
              <div className="sub">
                owner {shortAddr(result.policy.owner)} · expires{' '}
                {result.policy.expiresAt
                  ? new Date(Number(result.policy.expiresAt) * 1000).toLocaleString()
                  : 'never'}
              </div>
            </div>
            <div className="card">
              <div className="label">Remaining today (tUSD8)</div>
              <div className="value">{formatUnits(remaining > 0n ? remaining : 0n, 6)}</div>
              <div className="sub">
                {formatUnits(result.spentToday, 6)} spent of{' '}
                {formatUnits(result.policy.maxPerDay, 6)} daily cap
              </div>
              <div className={`progress ${pct >= 100 ? 'over' : ''}`}>
                <div style={{ width: `${Math.min(pct, 100)}%` }} />
              </div>
            </div>
            <div className="card">
              <div className="label">Max per transaction (tUSD8)</div>
              <div className="value">{formatUnits(result.policy.maxPerTx, 6)}</div>
              <div className="sub">token {shortAddr(result.policy.token)}</div>
            </div>
            <div className="card">
              <div className="label">UTC day (on-chain)</div>
              <div className="value">{result.day.toString()}</div>
              <div className="sub">block.timestamp / 86400</div>
            </div>
          </div>
          <h2>Known services</h2>
          <p className="muted small">
            Provider/service allowlists are on-chain mappings with no enumeration, so the UI
            checks the 3 known services. A service not listed here may still be allowed —
            check it by service ID on-chain.
          </p>
          <table>
            <thead>
              <tr><th>Service</th><th>Service ID (keccak256)</th><th>Price (tUSD8)</th><th>Allowed</th></tr>
            </thead>
            <tbody>
              {SERVICE_NAMES.map((name) => (
                <tr key={name}>
                  <td>{name}</td>
                  <td className="mono">{serviceId(name)}</td>
                  <td>{formatUnits(SERVICE_PRICES[name], 6)}</td>
                  <td>
                    {allow
                      ? allow.services.find((s) => s.name === name)?.allowed
                        ? <span className="badge settled">allowed</span>
                        : <span className="badge failed">not allowed</span>
                      : <span className="muted">— enter a provider to check</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {allow && (
            <p style={{ marginTop: 10 }}>
              Provider {shortAddr(provider)}:{' '}
              {allow.providerAllowed ? (
                <span className="badge settled">allowed</span>
              ) : (
                <span className="badge failed">not allowed</span>
              )}
            </p>
          )}
          <h2>Recent payments for this agent</h2>
          <PaymentsTable payments={mine} showMode />
        </>
      )}
    </section>
  )
}

function Marketplace() {
  const [services, setServices] = useState<Service[]>([])
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [trying, setTrying] = useState<string | null>(null)
  const [tryResult, setTryResult] = useState<{ id: string; status: number; body: unknown } | null>(null)

  useEffect(() => {
    fetchServices()
      .then((s) => {
        setServices(s)
        setError(null)
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false))
  }, [])

  const tryIt = async (svc: Service) => {
    setTrying(svc.id)
    setTryResult(null)
    const path =
      svc.id === 'market-snapshot'
        ? `/api/services/market-snapshot?symbol=BTC`
        : `/api/services/${svc.id}`
    const method = svc.id === 'market-snapshot' ? 'GET' : 'POST'
    try {
      const r = await tryService(path, method, method === 'POST' ? {} : undefined)
      setTryResult({ id: svc.id, status: r.status, body: r.body })
    } catch (e) {
      setTryResult({
        id: svc.id,
        status: 0,
        body: { error: e instanceof Error ? e.message : String(e) }
      })
    } finally {
      setTrying(null)
    }
  }

  const fallback: Service[] = SERVICE_NAMES.map((name) => ({
    id: name,
    provider: '—',
    description: 'Known service (gateway did not return a listing).',
    price: SERVICE_PRICES[name].toString(),
    token: TUSD8,
    available: false
  }))

  const list = services.length ? services : fallback

  return (
    <section>
      <h1>Service Marketplace</h1>
      <p className="muted">
        Services an agent can buy with x402 payments. &ldquo;Try it&rdquo; calls the endpoint
        without a payment first — the gateway answers <strong>402 Payment Required</strong>{' '}
        with the exact payment requirement JSON. That 402 is the honest, expected result.
      </p>
      {loading && <p className="muted">Loading services…</p>}
      {error && (
        <div className="error">
          Backend unreachable: {error}. Showing the 3 known services from the contract
          price table instead — availability and provider are unverified until the gateway is up.
        </div>
      )}
      <div className="grid">
        {list.map((svc) => (
          <div className="card" key={svc.id}>
            <h3>{svc.id}</h3>
            <p className="muted small">{svc.description}</p>
            <dl className="kv">
              <dt>Provider</dt>
              <dd>{svc.provider ? shortAddr(svc.provider) : '—'}</dd>
              <dt>Price</dt>
              <dd>{fmtAmount(svc.price)} tUSD8</dd>
              <dt>Token</dt>
              <dd>{shortAddr(svc.token)}</dd>
              <dt>Available</dt>
              <dd>{svc.available ? 'yes' : 'no / unknown'}</dd>
              {svc.requests !== undefined && (
                <>
                  <dt>Requests</dt>
                  <dd>{svc.requests}</dd>
                </>
              )}
            </dl>
            <button
              className="btn secondary"
              style={{ marginTop: 10 }}
              disabled={trying === svc.id}
              onClick={() => void tryIt(svc)}
            >
              {trying === svc.id ? 'Calling…' : 'Try it (expect 402)'}
            </button>
          </div>
        ))}
      </div>
      {tryResult && (
        <div style={{ marginTop: 16 }}>
          <h2>
            Response for <code>{tryResult.id}</code> — HTTP {tryResult.status}{' '}
            {tryResult.status === 402 && <span className="badge violet">402 Payment Required</span>}
          </h2>
          <p className="muted small">
            {tryResult.status === 402
              ? 'This is the x402 payment requirement. A client would now sign an EIP-3009 authorization for this amount and retry with a PAYMENT-SIGNATURE header.'
              : tryResult.status === 0
                ? 'The gateway did not respond at all.'
                : 'Unexpected status — the gateway should return 402 for an unpaid request.'}
          </p>
          <pre className="json">{JSON.stringify(tryResult.body, null, 2)}</pre>
        </div>
      )}
    </section>
  )
}

function ProviderDashboard({ summary }: { summary: MeteringSummary | null }) {
  const byProvider = summary?.byProvider ?? {}
  const entries = Object.entries(byProvider)
  return (
    <section>
      <h1>Provider Dashboard</h1>
      <p className="muted">
        Revenue and request volume per provider, from the gateway metering summary.
        Figures are split by live/demo mode in the recent-payments table below.
      </p>
      {!summary && <p className="muted">No metering data — start the backend gateway first.</p>}
      {entries.length === 0 && summary && <p className="muted">No providers have recorded payments yet.</p>}
      {entries.length > 0 && (
        <>
          <div className="grid">
            {entries.map(([addr, v]) => (
              <div className="card" key={addr}>
                <div className="label">Provider</div>
                <div className="value mono" style={{ fontSize: 15 }}>{shortAddr(addr)}</div>
                <div className="sub">
                  revenue {fmtAmount(v.revenue ?? v.volume ?? 0)} tUSD8 ·{' '}
                  {v.count ?? v.requests ?? 0} payments
                </div>
              </div>
            ))}
          </div>
          <h2>Payment history (by provider)</h2>
          <table>
            <thead>
              <tr><th>Provider</th><th>Payments</th><th>Requests</th><th>Volume (tUSD8)</th></tr>
            </thead>
            <tbody>
              {entries.map(([addr, v]) => (
                <tr key={addr}>
                  <td className="mono">{addr}</td>
                  <td>{v.count ?? '—'}</td>
                  <td>{v.requests ?? '—'}</td>
                  <td>{fmtAmount(v.volume ?? 0)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <h2>Recent payments</h2>
      <PaymentsTable payments={summary?.recent ?? []} showMode />
    </section>
  )
}

function Explorer({ summary }: { summary: MeteringSummary | null }) {
  const [query, setQuery] = useState('')
  const [settled, setSettled] = useState<string | null>(null)
  const [settleError, setSettleError] = useState<string | null>(null)
  const payments = summary?.recent ?? []
  const filtered = query
    ? payments.filter((p) =>
        [p.paymentId, p.agent, p.provider, p.serviceId, p.txHash ?? '']
          .join(' ')
          .toLowerCase()
          .includes(query.toLowerCase())
      )
    : payments

  const verifyOnChain = async (paymentId: string) => {
    setSettled(null)
    setSettleError(null)
    try {
      const ok = await isSettled(paymentId as `0x${string}`)
      setSettled(`${paymentId}: ${ok ? 'SETTLED on-chain' : 'NOT settled on-chain'}`)
    } catch (e) {
      setSettleError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <section>
      <h1>Transaction Explorer</h1>
      <p className="muted">
        Settled payments from the gateway metering feed. A tx-hash link goes to the Aevum
        explorer only for live-mode payments; demo payments have no on-chain transaction.
        &ldquo;Verify on-chain&rdquo; checks <code>isSettled(paymentId)</code> on the router
        directly via RPC.
      </p>
      <div className="form-row">
        <div>
          <label>Filter by payment ID, agent, provider, service, or tx hash</label>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="0x… or market-snapshot" />
        </div>
      </div>
      <PaymentsTable payments={filtered} showMode />
      <h2>Verify a payment on-chain</h2>
      {!ROUTER_ADDRESS && (
        <div className="warn">VITE_ROUTER_ADDRESS is not set — on-chain verification is disabled.</div>
      )}
      <div className="form-row">
        <div>
          <label>Payment ID (bytes32)</label>
          <input id="verify-payment-id" placeholder="0x…" />
        </div>
        <div style={{ flex: '0 0 auto' }}>
          <button
            className="btn secondary"
            disabled={!ROUTER_ADDRESS}
            onClick={() => {
              const el = document.getElementById('verify-payment-id') as HTMLInputElement | null
              if (el?.value) void verifyOnChain(el.value)
            }}
          >
            Verify on-chain
          </button>
        </div>
      </div>
      {settled && <div className="note">{settled}</div>}
      {settleError && <div className="error">{settleError}</div>}
    </section>
  )
}

function PolicyManager() {
  const [agent, setAgent] = useState('')
  const [maxPerTx, setMaxPerTx] = useState('1')
  const [maxPerDay, setMaxPerDay] = useState('5')
  const [provider, setProvider] = useState('')
  const [action, setAction] = useState<'update' | 'addProvider' | 'removeProvider' | 'revoke'>('update')
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [hasWallet, setHasWallet] = useState(false)

  useEffect(() => {
    setHasWallet(typeof (window as unknown as { ethereum?: unknown }).ethereum !== 'undefined')
  }, [])

  const buildCalldata = (): { to: string; data: `0x${string}`; fn: string } | null => {
    if (!POLICY_ADDRESS || !isAddress(agent)) return null
    const toTusd8 = (v: string) => BigInt(Math.round(Number(v) * 1e6))
    switch (action) {
      case 'update':
        return {
          to: POLICY_ADDRESS,
          fn: 'updatePolicy(address,uint256,uint256,uint64)',
          data: encodeFunctionData({
            abi: policyAbiTyped,
            functionName: 'updatePolicy',
            args: [agent as `0x${string}`, toTusd8(maxPerTx), toTusd8(maxPerDay), 0n]
          })
        }
      case 'addProvider':
        if (!isAddress(provider)) return null
        return {
          to: POLICY_ADDRESS,
          fn: 'authorizeProvider(address,address)',
          data: encodeFunctionData({
            abi: policyAbiTyped,
            functionName: 'authorizeProvider',
            args: [agent as `0x${string}`, provider as `0x${string}`]
          })
        }
      case 'removeProvider':
        if (!isAddress(provider)) return null
        return {
          to: POLICY_ADDRESS,
          fn: 'removeProvider(address,address)',
          data: encodeFunctionData({
            abi: policyAbiTyped,
            functionName: 'removeProvider',
            args: [agent as `0x${string}`, provider as `0x${string}`]
          })
        }
      case 'revoke':
        return {
          to: POLICY_ADDRESS,
          fn: 'revokePolicy(address)',
          data: encodeFunctionData({
            abi: policyAbiTyped,
            functionName: 'revokePolicy',
            args: [agent as `0x${string}`]
          })
        }
    }
  }

  const call = buildCalldata()

  const sendViaWallet = async () => {
    setError(null)
    setResult(null)
    if (!call) {
      setError('Fill in valid addresses first.')
      return
    }
    const eth = (window as unknown as { ethereum?: { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> } }).ethereum
    if (!eth) {
      setError('No injected wallet (window.ethereum) found.')
      return
    }
    try {
      const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[]
      const from = accounts[0]
      const hash = (await eth.request({
        method: 'eth_sendTransaction',
        params: [{ from, to: call.to, data: call.data, chainId: `0x${CHAIN_ID.toString(16)}` }]
      })) as string
      setResult(`Transaction submitted: ${hash}. This only proves submission — confirm it on the explorer before treating the policy as changed.`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <section>
      <h1>Policy Manager</h1>
      <p className="muted">
        Policy changes are <strong>on-chain transactions</strong> on the AgentSpendingPolicy
        contract. This page prepares the exact calldata; nothing is sent until you confirm
        in your wallet. Read-only by default — no fake success states.
      </p>
      <div className="warn">
        ⚠ This sends an on-chain transaction on Aevum testnet (chain {CHAIN_ID}). It costs
        tQDAY gas and changes a live spending policy. Only the policy owner (or contract
        owner, per the contract) can call these functions — a reverted transaction still costs gas.
      </div>
      {!POLICY_ADDRESS && (
        <div className="warn">
          VITE_POLICY_ADDRESS is not set — calldata cannot be prepared until the contract is
          deployed and the address is added to <code>frontend/.env</code>.
        </div>
      )}
      {!hasWallet && (
        <div className="note">
          No injected wallet detected (window.ethereum is absent). You can still copy the
          prepared calldata below and send it from any wallet/CLI that can target{' '}
          <code>{POLICY_ADDRESS || 'the policy contract'}</code> on chain {CHAIN_ID} with a
          legacy (type 0) transaction.
        </div>
      )}
      <div className="form-row">
        <div>
          <label>Agent address</label>
          <input value={agent} onChange={(e) => setAgent(e.target.value)} placeholder="0x…" />
        </div>
        <div>
          <label>Action</label>
          <select value={action} onChange={(e) => setAction(e.target.value as typeof action)}>
            <option value="update">Set max per-tx / per-day</option>
            <option value="addProvider">Authorize provider</option>
            <option value="removeProvider">Remove provider</option>
            <option value="revoke">Revoke policy</option>
          </select>
        </div>
      </div>
      {action === 'update' && (
        <div className="form-row">
          <div>
            <label>Max per transaction (tUSD8)</label>
            <input value={maxPerTx} onChange={(e) => setMaxPerTx(e.target.value)} placeholder="1" />
          </div>
          <div>
            <label>Max per day (tUSD8)</label>
            <input value={maxPerDay} onChange={(e) => setMaxPerDay(e.target.value)} placeholder="5" />
          </div>
        </div>
      )}
      {(action === 'addProvider' || action === 'removeProvider') && (
        <div className="form-row">
          <div>
            <label>Provider address</label>
            <input value={provider} onChange={(e) => setProvider(e.target.value)} placeholder="0x…" />
          </div>
        </div>
      )}
      {action === 'revoke' && (
        <div className="warn">
          Revoking disables the policy immediately. The agent can no longer pay through the
          router until a new policy is created.
        </div>
      )}
      {call && (
        <>
          <h2>Prepared transaction</h2>
          <dl className="kv">
            <dt>To (policy contract)</dt>
            <dd>{call.to}</dd>
            <dt>Function</dt>
            <dd>{call.fn}</dd>
            <dt>Chain</dt>
            <dd>{CHAIN_ID} (Aevum testnet) — legacy type-0 tx, ~1 gwei</dd>
          </dl>
          <label>Calldata</label>
          <pre className="json">{call.data}</pre>
          <div className="pill-row">
            <button className="btn secondary" onClick={() => void navigator.clipboard.writeText(call.data)}>
              Copy calldata
            </button>
            <button className="btn" disabled={!hasWallet} onClick={() => void sendViaWallet()}>
              {hasWallet ? 'Send via injected wallet' : 'No wallet detected'}
            </button>
          </div>
        </>
      )}
      {result && <div className="note">{result}</div>}
      {error && <div className="error">{error}</div>}
      <div className="note">
        Note: <code>createPolicy</code> (first-time policy creation, with provider/service
        allowlists) is intentionally not in this form — it takes array arguments and an expiry.
        Use the contract directly (Foundry cast / a script) until the form is added.
      </div>
    </section>
  )
}

export default function App() {
  const [tab, setTab] = useState<Tab>('overview')
  const summaryHook = useSummary()
  const [health, setHealth] = useState<string>('checking…')
  const mode = modeOf(summaryHook.summary)

  useEffect(() => {
    fetchHealth()
      .then(() => setHealth('reachable'))
      .catch(() => setHealth('unreachable'))
  }, [])

  return (
    <div className="app">
      <header className="top">
        <div className="logo">
          Agent<span>Meter</span>
        </div>
        <div className="tagline">Metered x402 payments for autonomous agents</div>
        <div className="net">
          QDay Aevum Testnet · chain <b>{CHAIN_ID}</b>
          <br />
          gateway: {health} · token: tUSD8 (6 dp)
        </div>
      </header>

      {DEMO_MODE || mode === 'demo' ? (
        <div className="banner demo">
          <strong>DEMO MODE — simulated data, not on-chain volume.</strong> Payments shown
          in demo mode are fabricated for demonstration and are never counted in live totals.
        </div>
      ) : (
        <div className="banner live">
          <strong>LIVE MODE.</strong> Figures come from the gateway metering feed; on-chain
          reads go to Aevum testnet RPC. Nothing here is simulated.
        </div>
      )}

      <nav className="tabs">
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? 'active' : ''} onClick={() => setTab(t.id)}>
            {t.label}
          </button>
        ))}
      </nav>

      <main style={{ marginTop: 8 }}>
        {tab === 'overview' && <Overview {...summaryHook} />}
        {tab === 'agent' && <AgentDashboard summary={summaryHook.summary} />}
        {tab === 'marketplace' && <Marketplace />}
        {tab === 'provider' && <ProviderDashboard summary={summaryHook.summary} />}
        {tab === 'explorer' && <Explorer summary={summaryHook.summary} />}
        {tab === 'policy' && <PolicyManager />}
      </main>

      <footer>
        AgentMeter · QDay Aevum Testnet (chain {CHAIN_ID}) · tUSD8{' '}
        <code>{TUSD8}</code> · explorer{' '}
        <a href="https://explorer-test.qday.info" target="_blank" rel="noreferrer">
          explorer-test.qday.info
        </a>
        <br />
        x402 v2 wire format with direct on-chain verification. No public x402 facilitator
        endpoint exists for Aevum testnet — facilitator verification is not integrated.
      </footer>
    </div>
  )
}

