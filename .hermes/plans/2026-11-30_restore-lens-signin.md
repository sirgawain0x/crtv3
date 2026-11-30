# Restore Lens Sign-in on Creative TV — Implementation Plan

**Goal:** Replace the legacy Orb QR sign-in flow with a direct **Connect Lens** flow that authenticates through the Lens SDK using the user’s embedded or an external wallet, links the verified Lens profile server-side, and powers all social write actions.

**Architecture:**
- A new in-memory `LensSessionContext` owns one browser-memory Lens `SessionClient`, the selected signer wallet, and the chosen Lens account.
- A new `/api/creator-profiles/link-lens` endpoint verifies the Lens access token via the authenticated `me` query, checks wallet proof, and persists the link in Supabase while keeping refresh tokens out of logs.
- Existing `useLensOrbWrite` and all Songchain / Song Cup / live-chat write hooks are retargeted to the shared Lens session.
- The legacy Orb QR path, `/api/creator-profiles/link-orb`, and `OrbSessionContext` are hidden/retired but left readable so verified profile links are preserved.

**Tech Stack:** Next.js 16 (App Router), React 19, TypeScript, `@lens-protocol/client` canary, `@privy-io/react-auth` / `@account-kit/react`, `viem`/`wagmi`, Supabase/PostgreSQL.

---

## Decisions Made

- Lens session is **browser-memory only** (React Context state). It is cleared on logout, wallet disconnect, or identity change. Re-authentication is required after refresh.
- The Creative TV wallet (Privy / Account Kit smart wallet) is **not replaced** when an external wallet is chosen for Lens; the external wallet is only used as the Lens signer.
- Profile link fields (`lens_account_id`, `lens_handle`, `lens_avatar_uri`, `orb_account_id`) remain reserved for verified server writes.
- A **case-insensitive unique index** on `lens_account_id` prevents duplicate claims. Existing duplicates, if any, are preserved for manual review rather than deleted.

---

## Phase 1 — Database & Server Link Route

### Task 1.1: Add case-insensitive unique index for Lens addresses

**Files:**
- Create: `supabase/migrations/20261130000000_add_lens_address_unique_index.sql`
- Modify: `scripts/add-orb-lens-columns-to-creator-profiles.sql`

**Steps:**
1. Write a migration that adds the index only when no duplicates exist.
2. If duplicates exist, create a review table `creator_profiles_lens_duplicates` and copy them without applying the unique index.
3. Update the standalone script with the same logic.

```sql
-- supabase/migrations/20261130000000_add_lens_address_unique_index.sql
DO $$
DECLARE
  dup_count INT;
BEGIN
  SELECT COUNT(*) INTO dup_count
  FROM (
    SELECT LOWER(lens_account_id)
    FROM public.creator_profiles
    WHERE lens_account_id IS NOT NULL
    GROUP BY LOWER(lens_account_id)
    HAVING COUNT(*) > 1
  ) d;

  IF dup_count > 0 THEN
    CREATE TABLE IF NOT EXISTS public.creator_profiles_lens_duplicates AS
    SELECT * FROM public.creator_profiles WHERE FALSE;

    INSERT INTO public.creator_profiles_lens_duplicates
    SELECT *
    FROM public.creator_profiles
    WHERE LOWER(lens_account_id) IN (
      SELECT LOWER(lens_account_id)
      FROM public.creator_profiles
      WHERE lens_account_id IS NOT NULL
      GROUP BY LOWER(lens_account_id)
      HAVING COUNT(*) > 1
    );
  ELSE
    CREATE UNIQUE INDEX IF NOT EXISTS creator_profiles_lens_account_id_key
      ON public.creator_profiles (LOWER(lens_account_id))
      WHERE lens_account_id IS NOT NULL;
  END IF;
END $$;
```

### Task 1.2: Build server-side Lens `me` verifier

**Files:**
- Create: `lib/sdk/lens/server/me.ts`

**Steps:**
1. Use `PublicClient.create({ environment, apiKey })` server-side with `LENS_API_KEY`.
2. Call `client.me()` with the provided access token (via authorization header or arg).
3. Return the account address, handle, avatar, and role (owner/manager) or null.

```typescript
// lib/sdk/lens/server/me.ts
import { PublicClient } from '@lens-protocol/client';
import { getLensSdkEnvironment } from '@/lib/sdk/lens/create-client';

export type LensMeResult = {
  address: string;
  handle: string | null;
  avatarUri: string | null;
  role: 'owner' | 'manager' | null;
};

export async function fetchLensMe(accessToken: string): Promise<LensMeResult | null> {
  const apiKey = process.env.LENS_API_KEY;
  if (!apiKey) throw new Error('LENS_API_KEY is not configured');

  const client = PublicClient.create({
    environment: getLensSdkEnvironment(),
    apiKey,
  });

  const result = await client.me({
    headers: { authorization: `Bearer ${accessToken}` },
  });

  if (result.isErr()) {
    if (isStaleSessionError(result.error)) return null;
    throw new Error(result.error.message);
  }

  const account = result.value;
  return {
    address: account.address.toLowerCase(),
    handle: account.handle?.localName ?? null,
    avatarUri: account.metadata?.picture?.__typename === 'ImageMetadata' ? account.metadata.picture.image.raw.uri : null,
    role: account.role ?? 'owner',
  };
}
```

### Task 1.3: Create `POST /api/creator-profiles/link-lens`

**Files:**
- Create: `app/api/creator-profiles/link-lens/route.ts`
- Create: `app/api/creator-profiles/link-lens/route.test.ts`

**Steps:**
1. Validate body: `accessToken`, `lensAccountId` (optional), `owner_address`.
2. Bot guard + rate limit.
3. Call `fetchLensMe(accessToken)` to verify the token and derive the Lens account.
4. `requireWalletAuthFor(request, owner_address)` to prove Creative TV wallet ownership.
5. Check for existing links with different owners; if found, return `409` and preserve both records.
6. Upsert on `owner_address` with `lens_account_id`, `lens_handle`, `lens_avatar_uri`, `updated_at`.
7. Do NOT store or log `accessToken` or refresh token.
8. Return `{ success: true, data }` with saved profile fields.

### Task 1.4: Write route tests

**Test cases:**
- Missing access token → 400.
- Invalid/expired Lens token → 401.
- Wallet signature mismatch → 401/403.
- Successful link with derived handle/avatar.
- Reconnecting same profile → 200.
- Competing link (different owner already has lens_account_id) → 409, both records preserved.

---

## Phase 2 — Lens Session Context & Wallet Selection

### Task 2.1: Create `lib/sdk/lens/session.ts` utilities

**Files:**
- Create: `lib/sdk/lens/session.ts`

**Responsibilities:**
- `authenticateWithSigner(signer: WalletClient, account: Address)` → `Promise<SessionClient>` using `PublicClient.challenge` + `authenticate`.
- `fetchManagedAccounts(client: SessionClient)` → list of accounts owned/managed by the signer.
- `isValidLensSession(client: SessionClient)` → boolean check helper.
- `clearLensSession()` helper.

### Task 2.2: Create `context/LensSessionContext.tsx`

**Files:**
- Create: `context/LensSessionContext.tsx`

**State:**
- `sessionClient: SessionClient | null`
- `selectedAccount: { address, handle, avatarUri, role } | null`
- `availableAccounts: LensAccount[]`
- `isAuthenticated`, `isConnecting`, `connectError`, `isLoginModalOpen`
- `selectedSigner: WalletClient | null` and `selectedWalletType: 'embedded' | 'external'`

**Methods:**
- `openConnectModal()`
- `closeConnectModal()`
- `connectEmbeddedWallet()` — uses the active Account Kit signer without changing the app wallet.
- `connectExternalWallet(connector)` — uses wagmi to connect an external signer for Lens only.
- `selectAccount(account)` — confirms which Lens account to use.
- `authenticate()` — challenge + sign + authenticate.
- `disconnect()` — clears session.
- `syncSession()` — refreshes if expired.

**Effects:**
- Clear session on `useUnifiedLogout` or when Creative TV wallet address changes.
- Re-authenticate when a Lens call returns an expired/revoked session error.

### Task 2.3: Build `components/auth/ConnectLensModal.tsx`

**Files:**
- Create: `components/auth/ConnectLensModal.tsx`

**UI states:**
1. Choose wallet: **Use Creative TV wallet** (embedded) or **Connect external wallet**.
2. If external, show wagmi connector list.
3. Show available Lens accounts (owner/manager) with saved profile preferred.
4. Confirm button triggers signature and authenticate.
5. Error state: no eligible account → show **Connect another wallet**.

---

## Phase 3 — Refactor Social Write Layer

### Task 3.1: Rewrite `hooks/useLensOrbWrite.ts` → `hooks/useLensWrite.ts`

**Files:**
- Create: `hooks/useLensWrite.ts`
- Modify callers of `useLensOrbWrite`.

**New API:**
- `canWrite`, `needsConnect`, `needsReauth`, `lensAccount`, `getSessionClient`, `promptWriteAccess`.
- Internally reads `LensSessionContext`.

### Task 3.2: Update all Songchain / live-chat / Song Cup write hooks

**Files:**
- Modify: `hooks/useSongchainPost.ts`
- Modify: `hooks/useSongchainFollow.ts`
- Modify: `hooks/useSongchainBookmarks.ts`
- Modify: `hooks/useSongchainGroupMembership.ts`
- Modify: `hooks/useLensRewards.ts`
- Modify: `components/Live/LensLiveChat.tsx`
- Modify: `lib/hooks/song-cup/useSongCupOrbPollCreate.ts`
- Modify: `lib/hooks/song-cup/useSongCupSubmitPrefill.ts`

**Changes:**
- Replace `useLensOrbWrite` with `useLensWrite`.
- Update copy from “Orb” to “Lens” in user-facing strings.
- Keep contract targets (feed, graph, group, poll) unchanged.
- For transactions, use the Lens session client and follow SDK sponsored/user-funded path.

### Task 3.3: Update `useLens.ts`

**Files:**
- Modify: `hooks/useLens.ts`

**Changes:**
- Remove Orb fallback path.
- Use `LensSessionContext` session client for `createPost`.
- `login()` opens the Connect Lens modal.

---

## Phase 4 — UI & Legacy Retirement

### Task 4.1: Replace Link Orb UI with Connect Lens

**Files:**
- Modify: `components/account-dropdown/AccountDropdown.tsx`
- Modify: `components/account-dropdown/MobileOrbSection.tsx` → rename to `MobileLensSection.tsx`
- Modify: `components/songchain/SongchainOrbConnect.tsx` → rename to `SongchainLensConnect.tsx`

**Changes:**
- Replace “Orb / Lens” labels with “Lens”.
- Replace `openOrbLogin` / `linkProfile` flows with `openConnectModal` / `connect` from `LensSessionContext`.
- Hide legacy `OrbLoginModal` and `OrbLinkingOverlay`.

### Task 4.2: Retire legacy Orb endpoints

**Files:**
- Modify: `app/api/creator-profiles/link-orb/route.ts` → return `410 Gone` or redirect to `link-lens`.
- Remove or disable legacy QR/profile-link routes (search for `orbapi.xyz` direct website endpoints).

### Task 4.3: Update providers

**Files:**
- Modify: `app/providers.tsx`

**Changes:**
- Wrap app with `LensSessionProvider`.
- Keep `OrbSessionProvider` during cutover, or replace if fully retired.

### Task 4.4: Song Cup public-data guard

**Files:**
- Modify: `app/api/song-cup/orb-event/games/route.ts`

**Changes:**
- Make `accessToken` optional.
- If upstream Orb API requires a token for public data, return a feature-specific error instead of a generic 502.

---

## Phase 5 — Tests, Type Check & Build

### Task 5.1: Unit tests

- `lib/sdk/lens/session.test.ts` — challenge/auth flow with mocked Lens client.
- `context/LensSessionContext.test.tsx` — connect, select account, disconnect, identity-change clear.
- Update `lib/sdk/lens/orb-session-client.test.ts` if still needed.

### Task 5.2: Route tests

- Complete `app/api/creator-profiles/link-lens/route.test.ts`.

### Task 5.3: Run gates

```bash
cd /Users/sirgawain/Developer/crtv3
pnpm install
pnpm test --run
pnpm lint
pnpm knip
pnpm build
```

---

## Risks & Open Questions

1. **External wallet vs. app wallet isolation.** Need to verify wagmi can be used without disturbing the Account Kit global wallet state. If not, we may need a separate wagmi config for the modal.
2. **Lens `me` query shape in canary SDK.** The exact field names (`handle.localName`, `metadata.picture`, `role`) must be verified against the installed package source before finalizing `fetchLensMe`.
3. **Manager accounts.** Need to confirm the Lens SDK query returns managed accounts and how role is encoded.
4. **Sponsored transactions.** Need to confirm the app ID and sponsorship config in the Lens dashboard match the SDK environment.
5. **Case-insensitive index.** If duplicates exist, the migration intentionally does not apply the index; manual cleanup is required.

---

## Verification Checklist

- [ ] Migration runs without error and index is applied only when no duplicates exist.
- [ ] `POST /api/creator-profiles/link-lens` returns 200 with derived handle/avatar.
- [ ] Reconnecting same profile returns 200.
- [ ] Competing link returns 409 and preserves both rows.
- [ ] Embedded wallet path authenticates with Lens and stores session in memory.
- [ ] External wallet path authenticates without changing the Creative TV wallet.
- [ ] No eligible account shows “Connect another wallet”.
- [ ] Social actions (post, follow, bookmark, group join, live chat, Song Cup poll) use the Lens session.
- [ ] Public feeds and playback work while signed out.
- [ ] Session clears on logout, wallet disconnect, and identity change.
- [ ] `pnpm test`, `pnpm lint`, `pnpm build` pass.
