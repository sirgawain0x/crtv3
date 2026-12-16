#!/bin/bash
set -euo pipefail

# Verify Creative TV's sovereign UnlockV14 + PublicLockV15 + ERC1967Proxy deployment on Basescan.
#
# Usage:
#   ./scripts/unlock/verify-base-unlock.sh
#   NETWORK=sepolia ./scripts/unlock/verify-base-unlock.sh
#
# Reads addresses from deployments/base-unlock-<chainId>.json unless overridden via env.

if [ -f .env.local ]; then
  set -a
  # shellcheck disable=SC1091
  source .env.local
  set +a
fi

NETWORK="${NETWORK:-mainnet}"
if [ "$NETWORK" = "mainnet" ]; then
  CHAIN_ID=8453
  EXPLORER_BASE="https://basescan.org"
elif [ "$NETWORK" = "sepolia" ]; then
  CHAIN_ID=84532
  EXPLORER_BASE="https://sepolia.basescan.org"
else
  echo "Unsupported NETWORK='$NETWORK' (expected 'mainnet' or 'sepolia')" >&2
  exit 1
fi

MANIFEST="deployments/base-unlock-${CHAIN_ID}.json"
API_KEY="${BASESCAN_API_KEY:-${ETHERSCAN_API_KEY:-}}"

if [ -z "$API_KEY" ]; then
  echo "Missing BASESCAN_API_KEY or ETHERSCAN_API_KEY in environment / .env.local" >&2
  exit 1
fi

if [ ! -f "$MANIFEST" ]; then
  echo "Deployment manifest not found: $MANIFEST" >&2
  echo "Run the Foundry deployment script first to generate $MANIFEST." >&2
  exit 1
fi

read_manifest() {
  node -e 'const m = require("./" + process.argv[1]); const parts = process.argv[2].split("."); let v = m; for (const p of parts) v = v?.[p]; if (!v) process.exit(1); console.log(v);' "$MANIFEST" "$1"
}

DEPLOYER="${UNLOCK_DEPLOYER_ADDRESS:-$(read_manifest deployer)}"
UNLOCK_PROXY="${UNLOCK_ADDRESS:-$(read_manifest unlock)}"
UNLOCK_IMPL="${UNLOCK_IMPL_ADDRESS:-$(read_manifest unlockImpl)}"
PROXY_ADMIN="${PROXY_ADMIN_ADDRESS:-$(read_manifest proxyAdmin)}"
PUBLIC_LOCK_IMPL="${PUBLIC_LOCK_IMPL_ADDRESS:-$(read_manifest publicLockImpl)}"
CREATOR_LOCK="${CREATOR_LOCK_ADDRESS:-$(read_manifest locks.creator)}"
PRO_LOCK="${PRO_LOCK_ADDRESS:-$(read_manifest locks.pro)}"
BRAND_LOCK="${BRAND_LOCK_ADDRESS:-$(read_manifest locks.brand)}"

verify_single_file() {
  local address="$1"
  local contract_name="$2"
  local source_path="$3"
  local strip_context_init="${4:-}"

  CHAIN_ID="$CHAIN_ID" API_KEY="$API_KEY" node - "$address" "$contract_name" "$source_path" "$strip_context_init" <<'NODE'
const fs = require("fs");

const [address, contractName, sourcePath, stripFlag] = process.argv.slice(2);
const chainId = process.env.CHAIN_ID;
const apiKey = process.env.API_KEY;
const baseUrl = `https://api.etherscan.io/v2/api?chainid=${chainId}&apikey=${apiKey}`;

async function main() {
  const checkRes = await fetch(`${baseUrl}&module=contract&action=getsourcecode&address=${address}`);
  const checkData = await checkRes.json();
  const existing = checkData?.result?.[0]?.ContractName;
  if (existing) {
    console.log(`Already verified (${existing}) at ${address}`);
    return;
  }

  let source = fs.readFileSync(sourcePath, "utf8");
  if (stripFlag === "strip_context_init") {
    source = source.replace("UnlockContextUpgradeable.__Context_init();", "");
  }

  const body = new URLSearchParams({
    module: "contract",
    action: "verifysourcecode",
    contractaddress: address,
    sourceCode: source,
    codeformat: "solidity-single-file",
    contractname: contractName,
    compilerversion: "v0.8.21+commit.d9974bed",
    optimizationUsed: "1",
    runs: "80",
    evmversion: "shanghai",
    licenseType: "3",
  });

  const submitRes = await fetch(baseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  const submitData = await submitRes.json();
  if (submitData.status !== "1") {
    if (String(submitData.result || "").toLowerCase().includes("already verified")) {
      console.log(`Already verified at ${address}`);
      return;
    }
    console.error("Verification submission failed:", submitData);
    process.exit(1);
  }

  const guid = submitData.result;
  console.log(`Submitted ${contractName} (${address}), GUID=${guid}`);

  for (let i = 0; i < 24; i++) {
    await new Promise((r) => setTimeout(r, 5000));
    const statusRes = await fetch(`${baseUrl}&module=contract&action=checkverifystatus&guid=${guid}`);
    const statusData = await statusRes.json();
    const msg = String(statusData.result || "");
    if (statusData.status === "1" || msg.toLowerCase().includes("already verified")) {
      console.log(`Verified ${contractName} (${address}): ${msg}`);
      return;
    }
    if (!msg.toLowerCase().includes("pending")) {
      console.error(`Verification failed for ${contractName} (${address}):`, statusData);
      process.exit(1);
    }
    console.log(`Pending (${i + 1}/24)...`);
  }

  console.error(`Timed out waiting for verification of ${contractName} (${address})`);
  process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
NODE
}

echo "Verifying sovereign Unlock deployment on Base ($NETWORK, chainId=$CHAIN_ID)..."

echo "1/3 Verifying UnlockV14 implementation ($UNLOCK_IMPL)..."
verify_single_file \
  "$UNLOCK_IMPL" \
  "Unlock" \
  "node_modules/@unlock-protocol/contracts/dist/Unlock/UnlockV14.sol" \
  "strip_context_init"

echo "2/3 Verifying PublicLockV15 implementation ($PUBLIC_LOCK_IMPL)..."
verify_single_file \
  "$PUBLIC_LOCK_IMPL" \
  "PublicLock" \
  "node_modules/@unlock-protocol/contracts/dist/PublicLock/PublicLockV15.sol" \
  ""

echo "3/3 Verifying Unlock ERC1967Proxy ($UNLOCK_PROXY)..."
INIT_DATA=$(cast calldata "initialize(address)" "$DEPLOYER")
CONSTRUCTOR_ARGS=$(cast abi-encode "constructor(address,bytes)" "$UNLOCK_IMPL" "$INIT_DATA")
forge verify-contract \
  --chain "$CHAIN_ID" \
  --verifier etherscan \
  --etherscan-api-key "$API_KEY" \
  --compiler-version v0.8.20+commit.a1b79de6 \
  --via-ir \
  --num-of-optimizations 1 \
  --evm-version shanghai \
  --constructor-args "$CONSTRUCTOR_ARGS" \
  --watch \
  "$UNLOCK_PROXY" \
  node_modules/@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol:ERC1967Proxy

echo ""
echo "Verification complete. Basescan links:"
echo "  Unlock Proxy (Factory):  ${EXPLORER_BASE}/address/${UNLOCK_PROXY}"
echo "  UnlockV14 Impl:          ${EXPLORER_BASE}/address/${UNLOCK_IMPL}"
echo "  Lock ProxyAdmin:         ${EXPLORER_BASE}/address/${PROXY_ADMIN}"
echo "  PublicLockV15 Impl:      ${EXPLORER_BASE}/address/${PUBLIC_LOCK_IMPL}"
echo "  Creator Pass Lock (\$10): ${EXPLORER_BASE}/address/${CREATOR_LOCK}"
echo "  Pro Pass Lock (\$100):    ${EXPLORER_BASE}/address/${PRO_LOCK}"
echo "  Brand Pass Lock (\$1000): ${EXPLORER_BASE}/address/${BRAND_LOCK}"
echo ""
echo "Note: For the Unlock proxy and the 3 TransparentUpgradeableProxy locks, if Basescan"
echo "does not auto-link proxy ABIs, click 'More Options -> Is this a proxy?' on Basescan."
