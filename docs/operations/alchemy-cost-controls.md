# Alchemy cost controls

TL;DR: Keep free gas sponsorship paused at Alchemy. Application guards are a second layer; browser-visible API keys and policy IDs can be used directly against the provider.

## Runtime policy

- Production Platform API gates cannot be disabled by a missing or false `PLATFORM_API_ACCESS_ENABLED` flag.
- First-party browser hints must be accompanied by a human BotID Basic result. Same-site headers, verified crawler status, and production firewall bypass results do not grant free API access.
- Server-only admin or named internal credentials permit our services, subject to rate limits. External partner credentials still require payment.
- External callers use x402 v2 `PAYMENT-SIGNATURE` authorizations on Base USDC. The server verifies and settles exclusively through Coinbase's hosted CDP facilitator, reserves each authorization before settlement, and returns `PAYMENT-REQUIRED` / `PAYMENT-RESPONSE` headers. Old `X-Payment-Proof` / `X-PAYMENT` headers do not grant Platform API access.
- Payment does not replace wallet/session/owner authorization enforced by handlers. Webhooks and cron jobs keep their machine-specific authentication.
- Both public and internal playback aliases use the same gate. The shared route inventory also configures matching Basic BotID client instrumentation and payment CORS preflights.

## Gas switches

`NEXT_PUBLIC_GAS_SPONSORSHIP_ENABLED` defaults off unless exactly `true`. MeToken creation, attestations, Story gas contexts, wallet call capabilities and swap quotes respect this switch. The hard-coded attestation policy fallback was removed.

`NEXT_PUBLIC_USDC_GAS_PAYMENTS_ENABLED` independently controls token-paid gas. Leave it off until provider token rules, recipient, reimbursement and spend caps have been reviewed. With both switches off, user wallet transactions require native gas funds.

`ALCHEMY_SERVER_SWAPS_ENABLED` defaults off. Even when enabled, `/api/swap/execute` requires an admin key because it spends from the server-held wallet. Ordinary users must execute swaps from their own wallets.

Browser environment switches are compiled into the client build. Changing them requires a deployment. Pausing an Alchemy policy also protects against old clients and direct calls, subject to already-approved/in-flight operations.

## Shared rate limits

Set server-only `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` to use atomic counters across Vercel instances. Set `RATE_LIMIT_REQUIRE_SHARED_STORE=true` after configuration to reject requests if shared storage is absent. A configured store failure always fails closed; it does not silently fall back to per-instance limits. Without shared-store configuration, local counters are only a best-effort layer, not a global spending cap.

Default buckets separate routes and normalize the guarded dynamic route patterns so changing token addresses does not reset a bucket. Internal/admin keys have separate bounded buckets. Invalid payment proof traffic is limited before receipt RPC verification. Malformed/oversized proofs are rejected locally.

## Production rollout

1. Keep the live Creative TV free gas policy inactive. On November 22, 2026 its provider state was changed from Active to Inactive and visibly verified. The existing USDC-paid policy was left active. This does not pause other apps' policies in the shared Alchemy account.
2. Set policy-side total, per-wallet and per-operation caps; inspect other apps contributing to the shared gas balance. Do not infer bot abuse from an invoice alone.
3. Restrict browser and server API keys separately at Alchemy. Origin allowlists are one layer and do not authenticate an arbitrary HTTP client. Keep private keys server-side and use provider method/network restrictions where available.
4. Configure named internal service keys (`CREATIVE_PLATFORM_INTERNAL_API_KEYS=id:secret`) privately on both caller and server. Never ship these keys in a browser bundle. Existing external partner keys no longer receive a free exemption.
5. Verify the Base USDC recipient, resource prices, receipt table's transaction-hash uniqueness, and shared rate store in the deployment environment.
6. Carry this patch onto the reviewed release revision, preserving unrelated workspace changes. Check TypeScript, tests, production compilation and preview behavior before rollout. This checkout was an older branch with unrelated uncommitted work; it was not deployed by this task.
7. Preview smoke: ordinary browser playback/membership/session flows; unpaid machine gets 402 before upstream work; spoofed browser bot has no free bypass; internal bot succeeds only with its secret; paid proof works once; replay is denied; expensive Story RPC methods are blocked. Check mobile browsers and embeds for BotID compatibility.
8. Verify provider metrics after release. Already incurred or in-flight gas can still settle after pausing. Record a rollback deployment, but do not reactivate free sponsorship as part of an application rollback.

No production application deployment, database migration apply, secret rotation, provider allowlist change, or new paid service provisioning was performed by this task. Provider-wide spend attribution and live paid-request E2E verification remain separate from local tests.

## Coinbase facilitator and Hermes gateway release gates

G2 selected the Hermes Safe treasury `0xf46F1BA19A9280F752a451d0973b047D81c63D70` for Creative TV payments. Local server configuration and browser feature-payment recipients now match it. Update the production `X402_API_RECIPIENT` to this exact address before releasing; stale recipients fail closed.

G2 selected Coinbase's hosted facilitator instead of operating a mainnet gas wallet. Set `X402_FACILITATOR_URL=https://api.cdp.coinbase.com/platform/v2/x402`, `CDP_API_KEY_ID`, and `CDP_API_KEY_SECRET` on the server. The existing Coinbase SDK generates separate short-lived JWTs scoped to the method, host and path for `/supported`, `/verify`, and `/settle`. No alternate provider fallback is allowed. Do not put credentials in browser variables. The previous custom-facilitator bearer token is no longer used.

The authenticated Coinbase `/supported` read on November 22 confirmed x402 v2 exact Base mainnet support. No self-hosted signer funding or mainnet upgrade is required. Coinbase's published facilitator fee is free for the first 1,000 onchain transactions per month and $0.001 per additional transaction; gas is covered by that fee. Track merchant settlement fees as well as AI/hosting costs, and retain the app's rate limits. This is not a configured account-wide spending cap.

The live Hermes gateway at `https://hermes-x402-gateway-1037240986506.us-central1.run.app` already reports Coinbase settlement, Base mainnet, and the approved Safe. Its discovery manifest does not advertise a Creative TV agent skill. Preserve the existing direct authenticated Creative TV AI adapter until a compatible authenticated/internal and paid gateway route has been implemented and verified; a gateway base URL alone is not a compatible chat endpoint. No gateway deployment or AI routing switch was performed here.

The connected Creative TV database did not contain `public.platform_api_payment_receipts` at the read-only catalog check. Review and apply `20261122165401_secure_x402_payment_receipts.sql` after the applicable backup/approval gate. It creates the ledger, enables RLS, and revokes public/client access. No payment can proceed if replay reservation storage fails. Never delete reservations automatically after ambiguous settlement timeouts. Such outcomes need reconciliation rather than resubmission.

`pnpm exec tsx scripts/check-x402-readiness.ts` makes read-only checks of facilitator networks, receipt-store availability, and Hermes health/discovery. It fails until these release gates are met. It does not submit a transaction or spend funds.

Feature payments now use `/api/payments/x402`, which enforces service prices and the Safe recipient server-side. The browser signs from its connected funding wallet; that address needs Base USDC. It does not automatically move tokens from the smart account or spend from a server-held payer key. Feature receipt redemption is one-use. Review smart-account funding UX in staging before release.
