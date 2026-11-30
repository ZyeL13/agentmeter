import { createPublicClient, http, keccak256, toHex } from 'viem'
import type { Abi } from 'viem'
import { CHAIN_ID, POLICY_ADDRESS, RPC_URL, ROUTER_ADDRESS } from './config'
import policyAbi from '../../contracts/abi/AgentSpendingPolicy.json'
import routerAbi from '../../contracts/abi/AgentPaymentRouter.json'

export const aevumTestnet = {
  id: CHAIN_ID,
  name: 'QDay Aevum Testnet',
  nativeCurrency: { name: 'tQDAY', symbol: 'tQDAY', decimals: 18 },
  rpcUrls: { default: { http: [RPC_URL] } },
  blockExplorers: { default: { name: 'Aevum Explorer', url: 'https://explorer-test.qday.info' } }
} as const

export const publicClient = createPublicClient({
  chain: aevumTestnet,
  transport: http(RPC_URL)
})

export const policyAbiTyped = policyAbi as unknown as Abi
export const routerAbiTyped = routerAbi as unknown as Abi

export const SERVICE_NAMES = ['market-snapshot', 'research', 'compute'] as const
export type ServiceName = (typeof SERVICE_NAMES)[number]

export const SERVICE_PRICES: Record<ServiceName, bigint> = {
  'market-snapshot': 10_000n, // 0.01 tUSD8 (6 decimals)
  research: 50_000n, // 0.05 tUSD8
  compute: 20_000n // 0.02 tUSD8
}

export function serviceId(name: string): `0x${string}` {
  return keccak256(toHex(name))
}

export async function readPolicy(agent: `0x${string}`) {
  if (!POLICY_ADDRESS) throw new Error('VITE_POLICY_ADDRESS is not set — on-chain reads are disabled.')
  const policyAddr = POLICY_ADDRESS as `0x${string}`
  const [policy, usage] = await Promise.all([
    publicClient.readContract({
      address: policyAddr,
      abi: policyAbiTyped,
      functionName: 'getPolicy',
      args: [agent]
    }) as Promise<{
      agent: string
      owner: string
      maxPerTx: bigint
      maxPerDay: bigint
      token: string
      expiresAt: number
      active: boolean
    }>,
    publicClient.readContract({
      address: policyAddr,
      abi: policyAbiTyped,
      functionName: 'usage',
      args: [agent]
    }) as Promise<[bigint, bigint, bigint]>
  ])
  return { policy, day: usage[0], spentToday: usage[1], maxPerDay: usage[2] }
}

export async function checkAllowances(
  agent: `0x${string}`,
  provider: `0x${string}`
) {
  if (!POLICY_ADDRESS) throw new Error('VITE_POLICY_ADDRESS is not set — on-chain reads are disabled.')
  const policyAddr = POLICY_ADDRESS as `0x${string}`
  const rows = await Promise.all(
    SERVICE_NAMES.map(async (name) => {
      const allowed = (await publicClient.readContract({
        address: policyAddr,
        abi: policyAbiTyped,
        functionName: 'isServiceAllowed',
        args: [agent, serviceId(name)]
      })) as boolean
      return { name, serviceId: serviceId(name), allowed }
    })
  )
  const providerAllowed = (await publicClient.readContract({
    address: policyAddr,
    abi: policyAbiTyped,
    functionName: 'isProviderAllowed',
    args: [agent, provider]
  })) as boolean
  return { services: rows, providerAllowed }
}

export async function isSettled(paymentId: `0x${string}`): Promise<boolean> {
  if (!ROUTER_ADDRESS) throw new Error('VITE_ROUTER_ADDRESS is not set — on-chain reads are disabled.')
  return (await publicClient.readContract({
    address: ROUTER_ADDRESS as `0x${string}`,
    abi: routerAbiTyped,
    functionName: 'isSettled',
    args: [paymentId]
  })) as boolean
}
