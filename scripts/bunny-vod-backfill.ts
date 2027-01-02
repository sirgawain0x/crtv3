/**
 * Resumable Bunny Stream VOD catalog recovery & backfill CLI.
 *
 * Dry-run by default: verifies local archive files, SHA-256 checksums, and
 * Supabase `video_assets` matches with zero network writes.
 *
 * Usage:
 *   npx tsx scripts/bunny-vod-backfill.ts \
 *     --archive-root /path/to/mega-archive \
 *     --manifest /path/to/livepeer-archive-manifest.json \
 *     [--file-map /path/to/post-migration-files.json] \
 *     [--ledger ./bunny-backfill-ledger.json] \
 *     [--only <video_assets.id or asset_id>] \
 *     [--upload-only] \
 *     [--apply]
 */
import crypto from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { archivedSourcesFromManifests, type ArchivedSource } from "../lib/video-provider/migration/archive";
import {
  BUNNY_REST_VIDEO_STATUS,
  createBunnyVideo,
  getBunnyVideo,
} from "../lib/video-provider/bunny/api";
import {
  bunnyStreamApiKey,
  bunnyStreamLibraryId,
} from "../lib/video-provider/config";

type VideoAssetRow = {
  id: number;
  title: string;
  asset_id: string;
  playback_id: string | null;
  livepeer_asset_id: string | null;
  livepeer_playback_id: string | null;
  provider: string | null;
  bunny_video_id: string | null;
  status: string;
  duration: number | null;
};

type LedgerEntry = {
  videoAssetDbId: number;
  assetId: string;
  bunnyVideoId: string;
  previousProvider: string | null;
  previousPlaybackId: string | null;
  sha256: string;
  sizeBytes: number;
  uploadedAt: string;
  ready: boolean;
  dbUpdated: boolean;
};

type Ledger = Record<string, LedgerEntry>;

type CliOptions = {
  manifests: string[];
  archiveRoot?: string;
  fileMapPath?: string;
  ledgerPath: string;
  only?: string;
  apply: boolean;
  uploadOnly: boolean;
  rollback: boolean;
  poll: boolean;
};

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    manifests: [],
    ledgerPath: "./bunny-backfill-ledger.json",
    apply: false,
    uploadOnly: false,
    rollback: false,
    poll: true,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[++i];
      if (!value || value.startsWith("--")) {
        throw new Error(`Missing value for ${arg}`);
      }
      return value;
    };
    switch (arg) {
      case "--manifest":
        opts.manifests.push(next());
        break;
      case "--archive-root":
        opts.archiveRoot = next();
        break;
      case "--file-map":
        opts.fileMapPath = next();
        break;
      case "--ledger":
        opts.ledgerPath = next();
        break;
      case "--only":
        opts.only = next();
        break;
      case "--apply":
        opts.apply = true;
        break;
      case "--upload-only":
        opts.uploadOnly = true;
        break;
      case "--rollback":
        opts.rollback = true;
        break;
      case "--no-poll":
        opts.poll = false;
        break;
      default:
        throw new Error(
          `Unknown option: ${arg}. Supported: --manifest, --archive-root, --file-map, --ledger, --only, --upload-only, --rollback, --no-poll, --apply`,
        );
    }
  }
  return opts;
}

async function computeSha256(filePath: string): Promise<{ sha256: string; sizeBytes: number }> {
  const info = await stat(filePath);
  const hash = crypto.createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve());
    stream.on("error", reject);
  });
  return { sha256: hash.digest("hex"), sizeBytes: info.size };
}

async function collectFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(full)));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

async function loadLedger(ledgerPath: string): Promise<Ledger> {
  if (!existsSync(ledgerPath)) return {};
  const raw = await readFile(ledgerPath, "utf8");
  return JSON.parse(raw) as Ledger;
}

async function saveLedger(ledgerPath: string, ledger: Ledger): Promise<void> {
  const tmpPath = `${ledgerPath}.tmp`;
  await writeFile(tmpPath, JSON.stringify(ledger, null, 2) + "\n", "utf8");
  await rename(tmpPath, ledgerPath);
}

async function uploadFileToBunny(
  libraryId: string,
  apiKey: string,
  videoGuid: string,
  filePath: string,
  sizeBytes: number,
): Promise<void> {
  const stream = createReadStream(filePath);
  const res = await fetch(
    `https://video.bunnycdn.com/library/${encodeURIComponent(libraryId)}/videos/${encodeURIComponent(videoGuid)}`,
    {
      method: "PUT",
      headers: {
        AccessKey: apiKey,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(sizeBytes),
      },
      // Node 20+ fetch accepts a ReadableStream/ReadStream with duplex: "half".
      body: stream as unknown as BodyInit,
      duplex: "half",
    } as RequestInit,
  );
  if (!res.ok) {
    throw new Error(`Bunny Stream upload PUT failed for ${videoGuid} (HTTP ${res.status})`);
  }
}

export function canSwitchCatalogRowToBunny(
  entry: { ready: boolean; dbUpdated: boolean },
  opts: { uploadOnly: boolean },
): boolean {
  return !opts.uploadOnly && !entry.dbUpdated && entry.ready === true;
}

async function pollUntilReady(
  videoGuid: string,
  timeoutMs = 15 * 60 * 1000,
  intervalMs = 5_000,
): Promise<{ ready: boolean; duration?: number }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const video = await getBunnyVideo(videoGuid);
    // REST API status codes: 3 = Transcoding, 4 = Finished, 5 = Error, 6 = UploadFailed.
    if (video?.status === BUNNY_REST_VIDEO_STATUS.FINISHED) {
      return {
        ready: true,
        duration:
          typeof video.length === "number" && video.length > 0
            ? Math.round(video.length)
            : undefined,
      };
    }
    if (
      video?.status === BUNNY_REST_VIDEO_STATUS.ERROR ||
      video?.status === BUNNY_REST_VIDEO_STATUS.UPLOAD_FAILED
    ) {
      throw new Error(`Bunny Stream processing failed for ${videoGuid} (rest_status=${video.status})`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return { ready: false };
}

function createDbClient(): SupabaseClient {
  const url =
    process.env.SUPABASE_URL?.trim() || process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) {
    throw new Error("SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY are required");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

type PlanItem = {
  row: VideoAssetRow;
  filePath: string;
  expectedSha256?: string;
  expectedSizeBytes?: number;
  sourceKind: "file-map" | "manifest";
};

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const db = createDbClient();
  const ledger = await loadLedger(opts.ledgerPath);

  if (opts.rollback) {
    const entries = Object.values(ledger).filter((entry) => {
      if (!entry.dbUpdated) return false;
      if (!opts.only) return true;
      return String(entry.videoAssetDbId) === opts.only || entry.assetId === opts.only;
    });
    console.log(
      JSON.stringify(
        {
          mode: opts.apply ? "rollback-apply" : "rollback-dry-run",
          matchedRows: entries.length,
        },
        null,
        2,
      ),
    );
    for (const entry of entries) {
      const targetProvider = entry.previousProvider ?? "frameworks";
      if (!opts.apply) {
        console.log(
          JSON.stringify({
            rowId: entry.videoAssetDbId,
            assetId: entry.assetId,
            restoreProvider: targetProvider,
            preservedPlaybackId: entry.previousPlaybackId,
            bunnyVideoIdKept: entry.bunnyVideoId,
          }),
        );
        continue;
      }
      const { error: rollbackError } = await db
        .from("video_assets")
        .update({
          provider: targetProvider,
          updated_at: new Date().toISOString(),
        })
        .eq("id", entry.videoAssetDbId);
      if (rollbackError) {
        throw new Error(
          `Failed to roll back video_assets row ${entry.videoAssetDbId}: ${rollbackError.message}`,
        );
      }
      entry.dbUpdated = false;
      await saveLedger(opts.ledgerPath, ledger);
      console.log(
        `[rollback] restored row ${entry.videoAssetDbId} -> provider=${targetProvider} (bunny_video_id=${entry.bunnyVideoId} kept)`,
      );
    }
    return;
  }

  const { data: rows, error } = await db
    .from("video_assets")
    .select(
      "id, title, asset_id, playback_id, livepeer_asset_id, livepeer_playback_id, provider, bunny_video_id, status, duration",
    )
    .in("status", ["published", "minted"])
    .order("id", { ascending: true });

  if (error) {
    throw new Error(`Failed to fetch video_assets: ${error.message}`);
  }

  const allRows = (rows ?? []) as VideoAssetRow[];
  const byId = new Map<string, VideoAssetRow>();
  const byAssetId = new Map<string, VideoAssetRow>();
  const byLivepeerAssetId = new Map<string, VideoAssetRow>();
  for (const row of allRows) {
    byId.set(String(row.id), row);
    byAssetId.set(row.asset_id, row);
    if (row.livepeer_asset_id) {
      byLivepeerAssetId.set(row.livepeer_asset_id.toLowerCase(), row);
    }
  }

  const plan: PlanItem[] = [];
  const plannedRowIds = new Set<number>();

  if (opts.fileMapPath) {
    const fileMap = JSON.parse(await readFile(opts.fileMapPath, "utf8")) as Record<
      string,
      string
    >;
    for (const [key, filePath] of Object.entries(fileMap)) {
      const row = byId.get(key) ?? byAssetId.get(key);
      if (!row) {
        console.warn(`[warn] file-map entry "${key}" did not match any published/minted video_assets row`);
        continue;
      }
      if (!existsSync(filePath)) {
        throw new Error(`file-map path does not exist for row ${row.id}: ${filePath}`);
      }
      plan.push({ row, filePath, sourceKind: "file-map" });
      plannedRowIds.add(row.id);
    }
  }

  if (opts.manifests.length > 0 && opts.archiveRoot) {
    const parsedManifests = await Promise.all(
      opts.manifests.map(async (p) => JSON.parse(await readFile(p, "utf8"))),
    );
    const archived: ArchivedSource[] = archivedSourcesFromManifests(parsedManifests);
    const files = await collectFiles(opts.archiveRoot);

    for (const src of archived) {
      const row =
        byLivepeerAssetId.get(src.assetId.toLowerCase()) ??
        byAssetId.get(src.assetId);
      if (!row || plannedRowIds.has(row.id)) continue;

      const match = files.find((f) => {
        const base = path.basename(f).toLowerCase();
        return (
          base.includes(src.assetId.toLowerCase()) ||
          (src.playbackId ? base.includes(src.playbackId.toLowerCase()) : false)
        );
      });
      if (!match) {
        console.warn(`[warn] no local file in archive-root matched row ${row.id} (${src.assetId})`);
        continue;
      }
      plan.push({
        row,
        filePath: match,
        expectedSha256: src.sha256,
        expectedSizeBytes: src.sizeBytes,
        sourceKind: "manifest",
      });
      plannedRowIds.add(row.id);
    }
  }

  const filteredPlan = opts.only
    ? plan.filter(
        (item) =>
          String(item.row.id) === opts.only || item.row.asset_id === opts.only,
      )
    : plan;

  const mode = opts.apply ? (opts.uploadOnly ? "apply-upload-only" : "apply") : "dry-run";
  console.log(
    JSON.stringify(
      {
        mode,
        matchedRows: filteredPlan.length,
        totalPublishedRows: allRows.length,
        unmatchedPublishedIds: allRows
          .filter((r) => !plannedRowIds.has(r.id) && !r.bunny_video_id)
          .map((r) => ({ id: r.id, asset_id: r.asset_id, title: r.title })),
      },
      null,
      2,
    ),
  );

  if (opts.apply) {
    const libraryId = bunnyStreamLibraryId();
    const apiKey = bunnyStreamApiKey();
    if (!libraryId || !apiKey) {
      throw new Error("BUNNY_STREAM_LIBRARY_ID and BUNNY_STREAM_API_KEY are required for --apply");
    }

    let incompleteCount = 0;

    for (const item of filteredPlan) {
      const ledgerKey = String(item.row.id);
      const { sha256, sizeBytes } = await computeSha256(item.filePath);

      if (item.expectedSha256 && sha256 !== item.expectedSha256) {
        throw new Error(
          `SHA-256 mismatch for row ${item.row.id} (${item.filePath}): expected ${item.expectedSha256}, got ${sha256}`,
        );
      }
      if (item.expectedSizeBytes && sizeBytes !== item.expectedSizeBytes) {
        throw new Error(
          `Size mismatch for row ${item.row.id} (${item.filePath}): expected ${item.expectedSizeBytes}, got ${sizeBytes}`,
        );
      }

      let entry = ledger[ledgerKey];
      if (!entry) {
        console.log(`[upload] creating Bunny video for row ${item.row.id}: ${item.row.title}`);
        const video = await createBunnyVideo(item.row.title || item.row.asset_id);
        await uploadFileToBunny(libraryId, apiKey, video.guid, item.filePath, sizeBytes);
        entry = {
          videoAssetDbId: item.row.id,
          assetId: item.row.asset_id,
          bunnyVideoId: video.guid,
          previousProvider: item.row.provider ?? null,
          previousPlaybackId: item.row.playback_id ?? null,
          sha256,
          sizeBytes,
          uploadedAt: new Date().toISOString(),
          ready: false,
          dbUpdated: false,
        };
        ledger[ledgerKey] = entry;
        await saveLedger(opts.ledgerPath, ledger);
      } else {
        console.log(`[resume] row ${item.row.id} already uploaded as ${entry.bunnyVideoId}`);
      }

      let duration: number | undefined;
      if (!entry.ready) {
        if (opts.poll) {
          const pollResult = await pollUntilReady(entry.bunnyVideoId);
          entry.ready = pollResult.ready;
          duration = pollResult.duration;
        } else {
          const video = await getBunnyVideo(entry.bunnyVideoId);
          entry.ready = video?.status === BUNNY_REST_VIDEO_STATUS.FINISHED;
          if (entry.ready && typeof video?.length === "number" && video.length > 0) {
            duration = Math.round(video.length);
          }
        }
        await saveLedger(opts.ledgerPath, ledger);
      }

      if (!opts.uploadOnly && !entry.dbUpdated) {
        if (!canSwitchCatalogRowToBunny(entry, opts)) {
          incompleteCount += 1;
          console.warn(
            `[skip-db] row ${item.row.id} (${entry.bunnyVideoId}) transcoding not confirmed complete; leaving existing playback/provider intact`,
          );
          continue;
        }
        // Preserve existing playback_id / asset_id for rollback and legacy references.
        const updatePayload: Record<string, unknown> = {
          provider: "bunny",
          bunny_video_id: entry.bunnyVideoId,
          updated_at: new Date().toISOString(),
        };
        if (duration && !item.row.duration) {
          updatePayload.duration = duration;
        }
        const { error: updateError } = await db
          .from("video_assets")
          .update(updatePayload)
          .eq("id", item.row.id);
        if (updateError) {
          throw new Error(`Failed to update video_assets row ${item.row.id}: ${updateError.message}`);
        }
        entry.dbUpdated = true;
        await saveLedger(opts.ledgerPath, ledger);
        console.log(`[db] updated row ${item.row.id} -> bunny_video_id=${entry.bunnyVideoId}`);
      }
    }
    if (incompleteCount > 0 && !opts.uploadOnly) {
      console.error(
        `[incomplete] ${incompleteCount} video(s) did not finish transcoding; existing catalog playback was left unchanged.`,
      );
      process.exitCode = 1;
    }
    return;
  }

  for (const item of filteredPlan) {
    const { sha256, sizeBytes } = await computeSha256(item.filePath);
    const shaOk = item.expectedSha256 ? sha256 === item.expectedSha256 : null;
    const sizeOk = item.expectedSizeBytes ? sizeBytes === item.expectedSizeBytes : null;
    console.log(
      JSON.stringify({
        rowId: item.row.id,
        assetId: item.row.asset_id,
        title: item.row.title,
        sourceKind: item.sourceKind,
        filePath: item.filePath,
        sizeBytes,
        sha256,
        shaOk,
        sizeOk,
        alreadyInLedger: Boolean(ledger[String(item.row.id)]),
      }),
    );
  }
}

const isMainEntry =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainEntry) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
