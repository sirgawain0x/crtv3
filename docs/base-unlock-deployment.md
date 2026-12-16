# Sovereign Unlock Protocol Deployment on Base

## Why We Migrated
On December 1, 2026, Unlock Protocol's DAO-governed Base deployment (`0xc0b4159e91e1f9f8adf1d3a9dd1d672c9d0c3f5f`) was compromised via a malicious governance proposal that seized Base `ProxyAdmin` upgrade keys, followed by Unlock Labs announcing it was ceasing operations.

Creative TV's previous Base locks (`0xf7c4...`, `0x13b8...`, `0x9c37...`) were proxies controlled by that compromised Base `ProxyAdmin`. Membership checkout (`MEMBERSHIP_CHECKOUT_ENABLED`) and legacy lookups (`LEGACY_MEMBERSHIP_LOOKUP_ENABLED`) remain paused while we deploy our own sovereign Unlock stack.

## Architecture
- **Immutable `UnlockV14` Factory (`ERC1967Proxy`)**: Deploys `UnlockV14` implementation (`UnlockV14.sol`) wrapped in OpenZeppelin `ERC1967Proxy` (so `Unlock.initialize(...)` executes inside the proxy constructor and has no external upgrade admin). The bare `UnlockV14` implementation has `__initializeOwnable(BASE_SAFE)` locked immediately.
- **`PublicLockV15` Template**: Registered at version `15` on our `Unlock` factory (`protocolFee = 0`, `globalTokenSymbol = "CRTV"`, `globalBaseTokenURI = "https://tv.creativeplatform.xyz/api/membership/metadata/"`).
- **3 Fresh Creative Pass Locks (Base USDC, 30-day duration, `maxKeysPerAddress = 4`)**:
  - `Creative Creator Pass` (`CRTV-CREATOR`): `10_000_000` (10 USDC)
  - `Creative Professional Pass` (`CRTV-PRO`): `100_000_000` (100 USDC)
  - `Creative Brand Pass` (`CRTV-BRAND`): `1_000_000_000` (1,000 USDC)
- **Zero-Privilege Deployer Handoff**: Every lock grants `LOCK_MANAGER_ROLE` + `KEY_GRANTER_ROLE` + ERC-173 `owner()` to our Base Safe (`0xf46F1BA19A9280F752a451d0973b047D81c63D70`), then the deployer EOA renounces `KEY_GRANTER_ROLE` and `LOCK_MANAGER_ROLE`. `Unlock.transferOwnership(BASE_SAFE)` completes the handoff.
- **Self-Hosted Metadata**: Served directly from Creative TV at `/api/membership/metadata/[lockAddress]/[tokenId]` with public read-only CORS and zero dependency on `unlock-protocol.com`.

---

## 1. Pre-Flight Tests & Fork Dry-Run

Run offline Foundry tests:
```bash
forge test -vv
```

Run tests against a live Base mainnet fork (real Base USDC `0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`):
```bash
set -a && source .env.local && set +a
forge test --match-contract BaseUnlockDeploymentTest \
  --fork-url "https://base-mainnet.g.alchemy.com/v2/${ALCHEMY_API_KEY}" -vv
```

Run a `forge script` dry-run on the Base mainnet fork (**does not broadcast**):
```bash
set -a && source .env.local && set +a
SKIP_WRITE_DEPLOYMENT=true UNLOCK_DEPLOYER_ADDRESS=0x000000000000000000000000000000000000dEaD \
  forge script script/DeployBaseUnlock.s.sol:DeployBaseUnlock \
  --fork-url "https://base-mainnet.g.alchemy.com/v2/${ALCHEMY_API_KEY}" -vv
```

---

## 2. Broadcast Deployment to Base Mainnet (8453)

Ensure `DEPLOYER_PRIVATE_KEY` (funded with Base ETH for gas) and `ALCHEMY_API_KEY` are set in `.env.local`, then broadcast:

```bash
set -a && source .env.local && set +a
forge script script/DeployBaseUnlock.s.sol:DeployBaseUnlock \
  --rpc-url "https://base-mainnet.g.alchemy.com/v2/${ALCHEMY_API_KEY}" \
  --broadcast -vv
```

This writes `deployments/base-unlock-8453.json` with all deployed contract addresses.

---

## 3. Verify Contracts on Basescan

```bash
./scripts/unlock/verify-base-unlock.sh
```

(Uses `BASESCAN_API_KEY`, or falls back to `ETHERSCAN_API_KEY` for Etherscan V2 unified Base verification.)

---

## 4. Configure Vercel Environment Variables

Copy the addresses from `deployments/base-unlock-8453.json` into Vercel (Production & Preview) and `.env.local`:

```bash
NEXT_PUBLIC_BASE_UNLOCK_FACTORY_ADDRESS=<unlock>
NEXT_PUBLIC_BASE_CREATOR_LOCK_ADDRESS=<locks.creator>
NEXT_PUBLIC_BASE_PRO_LOCK_ADDRESS=<locks.pro>
NEXT_PUBLIC_BASE_BRAND_LOCK_ADDRESS=<locks.brand>
```

---

## 5. Safe Re-Enable Checklist

Only after confirming on-chain state, Basescan verification, Safe ownership, and `/api/membership/metadata/<lock>/1`:
1. Confirm `isSovereignUnlockConfigured()` returns `true` (all 4 env vars set and none of the 3 locks match the compromised legacy Base addresses).
2. Test a real 10 USDC purchase on `Creative Creator Pass` using the new contract address and verify `Safe.withdraw(...)`.
3. Set `MEMBERSHIP_CHECKOUT_ENABLED = true` in `lib/access/membership-checkout.ts`.
4. Decide whether `LEGACY_MEMBERSHIP_LOOKUP_ENABLED` in `lib/access/legacy-membership-lookup.ts` should be enabled for the new sovereign locks (`true`) or remain paused.
5. Update `lib/access/membership-checkout.test.ts` and `lib/utils/unlock.test.ts` to reflect live checkout enabled.
