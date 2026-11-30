/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_GATEWAY_URL?: string
  readonly VITE_RPC_URL?: string
  readonly VITE_ROUTER_ADDRESS?: string
  readonly VITE_POLICY_ADDRESS?: string
  readonly VITE_TUSD8?: string
  readonly VITE_CHAIN_ID?: string
  readonly VITE_DEMO_MODE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
