#!/usr/bin/env bash
# AgentMeter end-to-end demo (LOCAL ONLY — anvil + MockUSD8, no live network).
#
# Flow: start anvil -> forge script DeployLocal (MockUSD8 + Policy + Router,
# mint 10 tUSD8 to each demo agent, main policy maxPerTx 0.05, tight policy
# maxPerTx 0.03) -> start backend on :3001 -> run the autonomous agent twice:
#   phase 1: backend WITH relayer  -> EIP-3009 (payWithAuthorization) path
#   phase 2: backend WITHOUT relayer -> direct router pay() fallback path
# Each phase runs the success case (market-snapshot BTC) and the rejected
# case (research with the tight policy, stops without signing).
#
# Usage: bash scripts/demo.sh
# Logs: demo-anvil.log, demo-deploy.log, demo-backend.log,
#       demo-agent-phase1.log, demo-agent-phase2.log (all under the repo root).
set -euo pipefail

export TMPDIR="${TMPDIR:-$HOME/workspace/.tmp-foundry}"
mkdir -p "$TMPDIR"
export PATH="$HOME/.foundry/bin:$PATH"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

ANVIL_PORT=8545
BACKEND_PORT=3001
GATEWAY_URL="http://127.0.0.1:${BACKEND_PORT}"
RPC_URL="http://127.0.0.1:${ANVIL_PORT}"

# Fixed TEST KEY for the tight-policy demo agent (local only, never on live).
# Address (verified): 0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A.
# The tight agent never sends a transaction, so it needs no ETH.
TIGHT_KEY="0x1111111111111111111111111111111111111111111111111111111111111111"

ANVIL_PGID=""
BACKEND_PGID=""

cleanup() {
  if [ -n "${BACKEND_PGID}" ]; then kill -- "-${BACKEND_PGID}" 2>/dev/null || true; fi
  if [ -n "${ANVIL_PGID}" ]; then kill -- "-${ANVIL_PGID}" 2>/dev/null || true; fi
}
trap cleanup EXIT

die() { echo "[demo] ERROR: $*" >&2; exit 1; }

# --- 0. Pre-checks -----------------------------------------------------------
command -v anvil >/dev/null || die "anvil not found (expected in ~/.foundry/bin)"
command -v forge >/dev/null || die "forge not found (expected in ~/.foundry/bin)"
command -v cast >/dev/null || die "cast not found (expected in ~/.foundry/bin)"
command -v node >/dev/null || die "node not found"
[ -d backend/node_modules ] || die "backend/node_modules missing — run 'npm install' in backend/ first"
[ -d examples/autonomous-agent/node_modules ] || die "agent node_modules missing — run 'npm install' in examples/autonomous-agent/ first"
if curl -s -m 2 "${GATEWAY_URL}/health" >/dev/null 2>&1; then
  die "something is already listening on ${GATEWAY_URL} — stop it before running the demo"
fi

# --- 1. Start anvil ----------------------------------------------------------
echo "[demo] starting anvil (chain 31337, shanghai) ..."
setsid anvil --hardfork shanghai --chain-id 31337 --port "${ANVIL_PORT}" > demo-anvil.log 2>&1 &
ANVIL_PGID=$!

echo "[demo] waiting for anvil RPC ..."
for _ in $(seq 1 30); do
  if cast block-number --rpc-url "${RPC_URL}" >/dev/null 2>&1; then break; fi
  sleep 1
done
cast block-number --rpc-url "${RPC_URL}" >/dev/null 2>&1 || die "anvil did not come up (see demo-anvil.log)"

# Parse the REAL anvil keys/addresses from anvil's own startup log
# (never hardcode them — a misremembered key silently points at the wrong account).
DEPLOYER_KEY="$(grep -A 12 'Private Keys' demo-anvil.log | grep -oE '0x[0-9a-fA-F]{64}' | sed -n '1p')"
RELAYER_KEY="$(grep -A 12 'Private Keys' demo-anvil.log | grep -oE '0x[0-9a-fA-F]{64}' | sed -n '2p')"
AGENT_ADDR="$(grep -A 12 'Available Accounts' demo-anvil.log | grep -oE '0x[0-9a-fA-F]{40}' | sed -n '1p')"
PROVIDER_ADDR="$(grep -A 12 'Available Accounts' demo-anvil.log | grep -oE '0x[0-9a-fA-F]{40}' | sed -n '2p')"
[ -n "${DEPLOYER_KEY}" ] && [ -n "${RELAYER_KEY}" ] && [ -n "${AGENT_ADDR}" ] && [ -n "${PROVIDER_ADDR}" ] \
  || die "could not parse anvil accounts from demo-anvil.log"
TIGHT_ADDR="$(cast wallet address --private-key "${TIGHT_KEY}")"
echo "[demo] agent=${AGENT_ADDR} provider=${PROVIDER_ADDR} tight=${TIGHT_ADDR}"

# --- 2. Deploy contracts -----------------------------------------------------
echo "[demo] deploying MockUSD8 + Policy + Router ..."
AGENT="${AGENT_ADDR}" PROVIDER="${PROVIDER_ADDR}" TIGHT_AGENT="${TIGHT_ADDR}" \
  forge script contracts/script/DeployLocal.s.sol \
    --root contracts \
    --rpc-url "${RPC_URL}" --broadcast --legacy \
    --private-key "${DEPLOYER_KEY}" > demo-deploy.log 2>&1 \
  || { cat demo-deploy.log; die "forge script DeployLocal failed"; }

parse_addr() { # parse_addr <label> <file>
  sed -n "s/.*$1: \(0x[0-9a-fA-F]*\).*/\1/p" "$2" | head -1
}
TUSD8_ADDR="$(parse_addr 'MockUSD8' demo-deploy.log)"
POLICY_ADDR="$(parse_addr 'AgentSpendingPolicy' demo-deploy.log)"
ROUTER_ADDR="$(parse_addr 'AgentPaymentRouter' demo-deploy.log)"
[ -n "${TUSD8_ADDR}" ] && [ -n "${POLICY_ADDR}" ] && [ -n "${ROUTER_ADDR}" ] \
  || { cat demo-deploy.log; die "could not parse deployed addresses from demo-deploy.log"; }
echo "[demo] MockUSD8=${TUSD8_ADDR}"
echo "[demo] Policy=${POLICY_ADDR}"
echo "[demo] Router=${ROUTER_ADDR}"

cat > backend/.env.demo <<EOF
DEMO_MODE=true
RPC_URL=${RPC_URL}
CHAIN_ID=31337
TUSD8=${TUSD8_ADDR}
ROUTER_ADDRESS=${ROUTER_ADDR}
POLICY_ADDRESS=${POLICY_ADDR}
PROVIDER_ADDRESS=${PROVIDER_ADDR}
RELAYER_PRIVATE_KEY=${RELAYER_KEY}
PORT=${BACKEND_PORT}
METERING_FILE=data/metering.jsonl
EOF
chmod 600 backend/.env.demo
# Phase-2 variant without a relayer (forces the direct-pay fallback).
grep -v '^RELAYER_PRIVATE_KEY=' backend/.env.demo > backend/.env.demo-norelayer
chmod 600 backend/.env.demo-norelayer

start_backend() { # start_backend <env-file>
  echo "[demo] starting backend (env: $1) ..."
  setsid bash -c "cd '$ROOT/backend' && set -a && source '.env.$1' && set +a && exec npx tsx src/server.ts" > demo-backend.log 2>&1 &
  BACKEND_PGID=$!
  echo "[demo] waiting for ${GATEWAY_URL}/health ..."
  for _ in $(seq 1 60); do
    if curl -s -m 2 "${GATEWAY_URL}/health" >/dev/null 2>&1; then
      echo "[demo] backend healthy"
      return 0
    fi
    sleep 1
  done
  cat demo-backend.log
  die "backend did not become healthy (see demo-backend.log)"
}

stop_backend() {
  if [ -n "${BACKEND_PGID:-}" ]; then
    kill -- "-${BACKEND_PGID}" 2>/dev/null || true
    sleep 1
    BACKEND_PGID=""
  fi
}

run_agent() { # run_agent <log-file>
  echo "[demo] running autonomous agent (log: $1) ..."
  ( cd examples/autonomous-agent && \
    DEMO_MODE=true GATEWAY_URL="${GATEWAY_URL}" RPC_URL="${RPC_URL}" CHAIN_ID=31337 \
    ROUTER_ADDRESS="${ROUTER_ADDR}" POLICY_ADDRESS="${POLICY_ADDR}" \
    PROVIDER_ADDRESS="${PROVIDER_ADDR}" TUSD8="${TUSD8_ADDR}" \
    AGENT_PRIVATE_KEY="${DEPLOYER_KEY}" TIGHT_AGENT_PRIVATE_KEY="${TIGHT_KEY}" \
    npx tsx src/agent.ts ) 2>&1 | tee "$1"
}

# --- 3. Phase 1: relayer on -> EIP-3009 path ---------------------------------
start_backend demo
run_agent demo-agent-phase1.log
stop_backend

# --- 4. Phase 2: no relayer -> direct pay() fallback -------------------------
start_backend demo-norelayer
run_agent demo-agent-phase2.log
stop_backend

# --- 5. Summary --------------------------------------------------------------
echo ""
echo "[demo] ================= SUMMARY =================="
echo "[demo] phase 1 (relayer / EIP-3009) success lines:"
grep -E 'SUCCESS|POLICY REJECTED|DEMO SUMMARY' demo-agent-phase1.log || true
echo "[demo] phase 2 (no relayer / direct pay) success lines:"
grep -E 'SUCCESS|POLICY REJECTED|DEMO SUMMARY|falling back' demo-agent-phase2.log || true
echo "[demo] metering records (backend/data/metering.jsonl):"
cat backend/data/metering.jsonl 2>/dev/null || echo "(no metering file)"
echo ""
echo "[demo] DONE. Logs: demo-anvil.log demo-deploy.log demo-backend.log demo-agent-phase1.log demo-agent-phase2.log"
