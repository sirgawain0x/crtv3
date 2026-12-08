"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/components/ui/use-toast";
import { usePlatformAdmin } from "@/lib/hooks/admin/usePlatformAdmin";
import { usePlatformAdminWalletAuth } from "@/lib/hooks/admin/usePlatformAdminWalletAuth";

type InviteStatus = "requested" | "approved" | "rejected" | "revoked";
type StatusFilter = "all" | InviteStatus;

interface PilotInviteRow {
  privy_user_id: string;
  status: InviteStatus;
  requested_country: string | null;
  wallet_address: string | null;
  me_token_address: string | null;
  note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
}

const FILTER_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "requested", label: "Requested" },
  { value: "approved", label: "Approved" },
  { value: "rejected", label: "Rejected" },
  { value: "revoked", label: "Revoked" },
];

export function StockVaultPilotInvitesAdminPanel() {
  const { toast } = useToast();
  const { adminAuthAddress } = usePlatformAdmin();
  const { getAuthHeaders, isReady } =
    usePlatformAdminWalletAuth(adminAuthAddress);

  const [filter, setFilter] = useState<StatusFilter>("requested");
  const [invites, setInvites] = useState<PilotInviteRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [preInviteDid, setPreInviteDid] = useState("");
  const [preInviteNote, setPreInviteNote] = useState("");
  const [preInviting, setPreInviting] = useState(false);
  const [decisionNote, setDecisionNote] = useState<Record<string, string>>({});

  const loadInvites = useCallback(
    async (statusFilter: StatusFilter) => {
      if (!isReady) return;
      setLoading(true);
      try {
        const authHeaders = await getAuthHeaders();
        const query =
          statusFilter === "all"
            ? ""
            : `?status=${encodeURIComponent(statusFilter)}`;
        const res = await fetch(`/api/metokens/stock-vault/admin/invites${query}`, {
          headers: authHeaders,
          cache: "no-store",
        });
        const json = await res.json();
        if (!res.ok) {
          throw new Error(json.error || "Failed to load invites");
        }
        setInvites(Array.isArray(json.invites) ? json.invites : []);
      } catch (error) {
        toast({
          variant: "destructive",
          title: "Load failed",
          description:
            error instanceof Error ? error.message : "Failed to load invites",
        });
      } finally {
        setLoading(false);
      }
    },
    [getAuthHeaders, isReady, toast]
  );

  useEffect(() => {
    if (isReady) {
      void loadInvites(filter);
    }
  }, [filter, isReady, loadInvites]);

  const handleDecision = async (
    privyUserId: string,
    status: "approved" | "rejected" | "revoked",
    options?: { confirmRestore?: boolean }
  ) => {
    if (!isReady) return;
    setSubmittingId(privyUserId);
    try {
      const authHeaders = await getAuthHeaders();
      const note = decisionNote[privyUserId]?.trim();
      const res = await fetch("/api/metokens/stock-vault/admin/invites", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          ...authHeaders,
        },
        body: JSON.stringify({
          privy_user_id: privyUserId,
          status,
          ...(note ? { note } : {}),
          ...(options?.confirmRestore ? { confirm_restore: true } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Update failed");
      }
      toast({
        title: `Invite ${status}`,
        description: privyUserId,
      });
      await loadInvites(filter);
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Update failed",
        description: error instanceof Error ? error.message : "Unknown error",
      });
    } finally {
      setSubmittingId(null);
    }
  };

  const handlePreInvite = async () => {
    const trimmed = preInviteDid.trim();
    if (!trimmed) {
      toast({
        variant: "destructive",
        title: "Privy DID required",
      });
      return;
    }
    if (!isReady) return;

    setPreInviting(true);
    try {
      const authHeaders = await getAuthHeaders();
      const res = await fetch("/api/metokens/stock-vault/admin/invites", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...authHeaders,
        },
        body: JSON.stringify({
          privy_user_id: trimmed,
          ...(preInviteNote.trim() ? { note: preInviteNote.trim() } : {}),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Pre-invite failed");
      }
      toast({
        title: "Privy account verified & approved",
        description: trimmed,
      });
      setPreInviteDid("");
      setPreInviteNote("");
      await loadInvites(filter);
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Pre-invite failed",
        description: error instanceof Error ? error.message : "Unknown error",
      });
    } finally {
      setPreInviting(false);
    }
  };

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold">
          Stock Vault Pilot Invites (Admin)
        </h1>
        <p className="text-sm text-muted-foreground mt-1">
          Approve, reject, revoke, or pre-invite verified Privy DIDs for Stock
          Vault pilot access. Non-US country checks remain enforced at request
          time, and withdrawals/recovery remain open regardless of pilot status.
        </p>
      </div>

      {/* Pre-invite verified Privy DID */}
      <div className="rounded-lg border p-4 space-y-3">
        <h2 className="text-sm font-medium">Pre-invite Privy account</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="preinvite_did">Privy User ID (did:privy:...)</Label>
            <Input
              id="preinvite_did"
              placeholder="did:privy:..."
              value={preInviteDid}
              onChange={(e) => setPreInviteDid(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="preinvite_note">Note (optional)</Label>
            <Input
              id="preinvite_note"
              placeholder="Creator / country context"
              value={preInviteNote}
              onChange={(e) => setPreInviteNote(e.target.value)}
            />
          </div>
        </div>
        <Button
          type="button"
          onClick={() => void handlePreInvite()}
          disabled={!isReady || preInviting}
        >
          {preInviting ? "Verifying & Approving…" : "Verify & Approve"}
        </Button>
      </div>

      {/* Filter bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {FILTER_OPTIONS.map((opt) => (
            <Button
              key={opt.value}
              type="button"
              size="sm"
              variant={filter === opt.value ? "default" : "outline"}
              onClick={() => setFilter(opt.value)}
            >
              {opt.label}
            </Button>
          ))}
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!isReady || loading}
          onClick={() => void loadInvites(filter)}
        >
          {loading ? "Loading…" : "Refresh"}
        </Button>
      </div>

      {/* Invite rows */}
      {invites.length === 0 ? (
        <div className="rounded-lg border p-6 text-sm text-muted-foreground">
          {loading
            ? "Loading pilot invites…"
            : "No pilot invite records for this filter."}
        </div>
      ) : (
        <div className="space-y-3">
          {invites.map((row) => {
            const busy = submittingId === row.privy_user_id;
            return (
              <div
                key={row.privy_user_id}
                className="rounded-lg border p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-0.5">
                    <p className="font-mono text-sm font-medium break-all">
                      {row.privy_user_id}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Country: {row.requested_country ?? "—"} · Wallet:{" "}
                      {row.wallet_address ?? "—"} · MeToken:{" "}
                      {row.me_token_address ?? "—"}
                    </p>
                  </div>
                  <Badge
                    variant={
                      row.status === "approved"
                        ? "default"
                        : row.status === "requested"
                          ? "secondary"
                          : "destructive"
                    }
                  >
                    {row.status}
                  </Badge>
                </div>

                {row.reviewed_by && (
                  <p className="text-xs text-muted-foreground">
                    Reviewed by {row.reviewed_by} at{" "}
                    {row.reviewed_at ?? row.updated_at}
                  </p>
                )}

                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    className="max-w-xs h-8 text-xs"
                    placeholder={row.note ?? "Optional decision note"}
                    value={decisionNote[row.privy_user_id] ?? ""}
                    onChange={(e) =>
                      setDecisionNote((prev) => ({
                        ...prev,
                        [row.privy_user_id]: e.target.value,
                      }))
                    }
                  />
                  {row.status === "requested" && (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        void handleDecision(row.privy_user_id, "approved")
                      }
                    >
                      Approve
                    </Button>
                  )}
                  {(row.status === "revoked" || row.status === "rejected") && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        if (
                          typeof window !== "undefined" &&
                          !window.confirm(
                            `Restore Stock Vault pilot access for ${row.privy_user_id}? This account was previously ${row.status}.`
                          )
                        ) {
                          return;
                        }
                        void handleDecision(row.privy_user_id, "approved", {
                          confirmRestore: true,
                        });
                      }}
                    >
                      Restore access
                    </Button>
                  )}
                  {row.status === "requested" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void handleDecision(row.privy_user_id, "rejected")
                      }
                    >
                      Reject
                    </Button>
                  )}
                  {row.status === "approved" && (
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      disabled={busy}
                      onClick={() =>
                        void handleDecision(row.privy_user_id, "revoked")
                      }
                    >
                      Revoke
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
