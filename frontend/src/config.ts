export const GATEWAY_URL =
  import.meta.env.VITE_GATEWAY_URL ?? 'http://localhost:3001'
export const RPC_URL =
  import.meta.env.VITE_RPC_URL ?? 'https://rpc-test.qday.info'
export const ROUTER_ADDRESS = (import.meta.env.VITE_ROUTER_ADDRESS ?? '') as `0x${string}` | ''
export const POLICY_ADDRESS = (import.meta.env.VITE_POLICY_ADDRESS ?? '') as `0x${string}` | ''
export const TUSD8 =
  (import.meta.env.VITE_TUSD8 ??
    '0x456569838f1d43009A91ebA4263147Afd7233483') as `0x${string}`
export const CHAIN_ID = Number(import.meta.env.VITE_CHAIN_ID ?? 44005)
export const DEMO_MODE = import.meta.env.VITE_DEMO_MODE === 'true'
export const EXPLORER_TX = 'https://explorer-test.qday.info/tx/'
export const EXPLORER_ADDR = 'https://explorer-test.qday.info/address/'
