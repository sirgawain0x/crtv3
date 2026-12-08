import "server-only";

export class PlaybackIdBindingConflictError extends Error {
  readonly code = "PLAYBACK_ID_CONFLICT" as const;

  constructor(message = "Playback ID is already bound to a different asset") {
    super(message);
    this.name = "PlaybackIdBindingConflictError";
  }
}

export class LivepeerCatalogAssetNotFoundError extends Error {
  readonly code = "LIVEPEER_ASSET_NOT_FOUND" as const;

  constructor(message = "Livepeer asset not found") {
    super(message);
    this.name = "LivepeerCatalogAssetNotFoundError";
  }
}

export class LivepeerCatalogForbiddenError extends Error {
  readonly code = "LIVEPEER_CATALOG_FORBIDDEN" as const;

  constructor(message = "Not allowed to catalog this Livepeer asset") {
    super(message);
    this.name = "LivepeerCatalogForbiddenError";
  }
}

export function isPostgresUniqueViolation(
  error: unknown,
): error is { code: string; message?: string } {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code: string }).code === "23505"
  );
}