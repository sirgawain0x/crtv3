import 'server-only';

import { supabaseService } from '@/lib/sdk/supabase/service';
import { serverLogger } from '@/lib/utils/logger';

export type StockVaultInviteStatus =
  | 'requested'
  | 'approved'
  | 'rejected'
  | 'revoked';

export type StockVaultAdminDecisionStatus =
  | 'approved'
  | 'rejected'
  | 'revoked';

export interface StockVaultPilotInviteRecord {
  privy_user_id: string;
  status: StockVaultInviteStatus;
  requested_country: string | null;
  wallet_address: string | null;
  me_token_address: string | null;
  note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface RequestPilotInviteResult {
  invite: Pick<
    StockVaultPilotInviteRecord,
    | 'privy_user_id'
    | 'status'
    | 'requested_country'
    | 'wallet_address'
    | 'me_token_address'
  >;
  created: boolean;
}

export const PRIVY_USER_ID_PATTERN = /^did:privy:[a-z0-9]+$/;

const INVITE_SELECT_COLUMNS =
  'privy_user_id, status, requested_country, wallet_address, me_token_address, note, reviewed_by, reviewed_at, created_at, updated_at';

export function isValidPrivyUserId(value: unknown): value is string {
  return typeof value === 'string' && PRIVY_USER_ID_PATTERN.test(value.trim());
}

export function isPilotInviteStoreConfigured(): boolean {
  return Boolean(supabaseService);
}

function requireServiceClient() {
  if (!supabaseService) {
    throw new Error('Supabase service role client is not configured.');
  }
  return supabaseService;
}

export async function getPilotInvite(
  privyUserId: string
): Promise<StockVaultPilotInviteRecord | null> {
  const client = requireServiceClient();
  const { data, error } = await client
    .from('stock_vault_pilot_invites')
    .select(INVITE_SELECT_COLUMNS)
    .eq('privy_user_id', privyUserId)
    .maybeSingle();

  if (error) {
    serverLogger.error('[StockVaultPilotInvites] Failed to read invite:', error.code ?? error.message);
    throw new Error('Pilot invite store read failed.');
  }

  return (data as StockVaultPilotInviteRecord | null) ?? null;
}

export async function requestPilotInvite(params: {
  privyUserId: string;
  requestedCountry: string;
  walletAddress?: string | null;
  meTokenAddress?: string | null;
}): Promise<RequestPilotInviteResult> {
  const client = requireServiceClient();
  const { data, error } = await client.rpc('request_stock_vault_pilot_invite', {
    p_privy_user_id: params.privyUserId,
    p_requested_country: params.requestedCountry.toUpperCase(),
    p_wallet_address: params.walletAddress ? params.walletAddress.toLowerCase() : null,
    p_me_token_address: params.meTokenAddress ? params.meTokenAddress.toLowerCase() : null,
  });

  if (error) {
    serverLogger.error('[StockVaultPilotInvites] Failed to record request:', error.code ?? error.message);
    throw new Error('Pilot invite request failed.');
  }

  const row = (Array.isArray(data) ? data[0] : data) as
    | {
        privy_user_id: string;
        status: StockVaultInviteStatus;
        requested_country: string | null;
        wallet_address: string | null;
        me_token_address: string | null;
        created: boolean;
      }
    | null
    | undefined;

  if (!row || !row.privy_user_id || !row.status) {
    throw new Error('Pilot invite request returned an empty result.');
  }

  return {
    invite: {
      privy_user_id: row.privy_user_id,
      status: row.status,
      requested_country: row.requested_country ?? null,
      wallet_address: row.wallet_address ?? null,
      me_token_address: row.me_token_address ?? null,
    },
    created: Boolean(row.created),
  };
}

export async function listPilotInvites(
  status?: StockVaultInviteStatus
): Promise<StockVaultPilotInviteRecord[]> {
  const client = requireServiceClient();
  let query = client
    .from('stock_vault_pilot_invites')
    .select(INVITE_SELECT_COLUMNS)
    .order('created_at', { ascending: false })
    .limit(200);

  if (status) {
    query = query.eq('status', status);
  }

  const { data, error } = await query;
  if (error) {
    serverLogger.error('[StockVaultPilotInvites] Failed to list invites:', error.code ?? error.message);
    throw new Error('Pilot invite list failed.');
  }

  return (data as StockVaultPilotInviteRecord[] | null) ?? [];
}

export async function updatePilotInviteStatusAsAdmin(params: {
  privyUserId: string;
  status: StockVaultAdminDecisionStatus;
  note?: string | null;
  reviewedBy: string;
}): Promise<StockVaultPilotInviteRecord | null> {
  const client = requireServiceClient();
  const now = new Date().toISOString();
  const patch: Record<string, unknown> = {
    status: params.status,
    reviewed_by: params.reviewedBy.toLowerCase(),
    reviewed_at: now,
    updated_at: now,
  };
  if (params.note !== undefined) {
    patch.note = params.note;
  }

  const { data, error } = await client
    .from('stock_vault_pilot_invites')
    .update(patch)
    .eq('privy_user_id', params.privyUserId)
    .select(INVITE_SELECT_COLUMNS)
    .maybeSingle();

  if (error) {
    serverLogger.error('[StockVaultPilotInvites] Failed to update invite:', error.code ?? error.message);
    throw new Error('Pilot invite update failed.');
  }

  return (data as StockVaultPilotInviteRecord | null) ?? null;
}

export async function preInvitePilotUserAsAdmin(params: {
  privyUserId: string;
  walletAddress?: string | null;
  note?: string | null;
  reviewedBy: string;
}): Promise<StockVaultPilotInviteRecord> {
  const client = requireServiceClient();
  const now = new Date().toISOString();
  const payload: Record<string, unknown> = {
    privy_user_id: params.privyUserId,
    status: 'approved',
    reviewed_by: params.reviewedBy.toLowerCase(),
    reviewed_at: now,
    updated_at: now,
  };
  if (params.walletAddress !== undefined) {
    payload.wallet_address = params.walletAddress
      ? params.walletAddress.toLowerCase()
      : null;
  }
  if (params.note !== undefined) {
    payload.note = params.note;
  }

  const { data, error } = await client
    .from('stock_vault_pilot_invites')
    .upsert(payload, { onConflict: 'privy_user_id' })
    .select(INVITE_SELECT_COLUMNS)
    .single();

  if (error || !data) {
    serverLogger.error('[StockVaultPilotInvites] Failed to pre-invite user:', error?.code ?? error?.message);
    throw new Error('Pilot pre-invite failed.');
  }

  return data as StockVaultPilotInviteRecord;
}
