import crypto from "node:crypto";
import net from "node:net";
import { isVideoAssetId } from "../asset-id";
import { bunnyStreamCdnHostname, bunnyStreamTokenKey } from "../config";
import {
  buildBunnyThumbnailUrl,
  isBunnyPlaybackUrl,
  normalizeBunnyHostname,
} from "./url";

export { buildBunnyThumbnailUrl, isBunnyPlaybackUrl };

export type BunnyTusHeaders = {
  AuthorizationSignature: string;
  AuthorizationExpire: string;
  VideoId: string;
  LibraryId: string;
};

/**
 * Generate server-side pre-signed TUS upload headers for Bunny Stream.
 * Formula: SHA256(library_id + api_key + expiration_time + video_id) hex-encoded.
 */
export function signBunnyTusUpload(input: {
  libraryId: string | number;
  apiKey: string;
  videoId: string;
  expiresInSeconds?: number;
  expiresAt?: number;
}): BunnyTusHeaders {
  const libraryId = String(input.libraryId).trim();
  const apiKey = input.apiKey.trim();
  const videoId = input.videoId.trim();

  if (!libraryId) throw new Error("Bunny libraryId is required");
  if (!apiKey) throw new Error("Bunny apiKey is required");
  if (!videoId) throw new Error("Bunny videoId is required");

  const expires =
    input.expiresAt != null
      ? Math.floor(input.expiresAt)
      : Math.floor(Date.now() / 1000) + (input.expiresInSeconds ?? 7200);

  const signature = crypto
    .createHash("sha256")
    .update(`${libraryId}${apiKey}${expires}${videoId}`)
    .digest("hex");

  return {
    AuthorizationSignature: signature,
    AuthorizationExpire: String(expires),
    VideoId: videoId,
    LibraryId: libraryId,
  };
}

function userIpToBytes(userIp: string): Buffer {
  const family = net.isIP(userIp);
  if (family === 4) {
    const parts = userIp.split(".");
    if (parts.length !== 4) {
      throw new Error(`Invalid IPv4 address: ${userIp}`);
    }
    const buf = Buffer.alloc(4);
    for (let i = 0; i < 4; i++) {
      const n = Number(parts[i]);
      if (!Number.isInteger(n) || n < 0 || n > 255) {
        throw new Error(`Invalid IPv4 address: ${userIp}`);
      }
      buf[i] = n;
    }
    return buf;
  }
  if (family === 6) {
    let str = userIp;
    let trailingV4: number[] | null = null;
    const lastColon = str.lastIndexOf(":");
    if (lastColon !== -1 && str.indexOf(".") > lastColon) {
      const tail = str.slice(lastColon + 1);
      if (net.isIP(tail) !== 4) {
        throw new Error(`Invalid IPv6 address: ${userIp}`);
      }
      trailingV4 = tail.split(".").map(Number);
      str = `${str.slice(0, lastColon)}:0:0`;
    }
    const halves = str.split("::");
    if (halves.length > 2) throw new Error(`Invalid IPv6 address: ${userIp}`);
    const left = halves[0] === "" ? [] : halves[0].split(":");
    const right = halves.length === 2 && halves[1] !== "" ? halves[1].split(":") : [];
    const totalGiven = left.length + right.length;
    if (halves.length === 1 && totalGiven !== 8) {
      throw new Error(`Invalid IPv6 address: ${userIp}`);
    }
    if (halves.length === 2 && totalGiven > 7) {
      throw new Error(`Invalid IPv6 address: ${userIp}`);
    }
    const fillCount = halves.length === 2 ? 8 - totalGiven : 0;
    const hextets = [...left, ...Array<string>(fillCount).fill("0"), ...right];
    const buf = Buffer.alloc(16);
    for (let i = 0; i < 8; i++) {
      const n = parseInt(hextets[i], 16);
      buf[i * 2] = (n >>> 8) & 0xff;
      buf[i * 2 + 1] = n & 0xff;
    }
    if (trailingV4) {
      for (let i = 0; i < 4; i++) buf[12 + i] = trailingV4[i];
    }
    // Bunny masks IPv6 to /64 prefix.
    buf.fill(0, 8);
    return buf;
  }
  throw new Error(`Invalid IP address: ${userIp}`);
}

export type SignBunnyCdnUrlOptions = {
  isDirectory?: boolean;
  pathAllowed?: string;
  expirationSeconds?: number;
  expiresAt?: number | null;
  userIp?: string;
};

/**
 * Sign a Bunny CDN URL using the official BunnyWay/BunnyCDN.TokenAuthentication
 * V2 HMAC-SHA256 algorithm (HS256- prefix, directory token path for HLS).
 */
export function signBunnyCdnUrl(
  rawUrl: string,
  securityKey: string,
  opts: SignBunnyCdnUrlOptions = {},
): string {
  if (!securityKey) {
    throw new Error("securityKey must not be empty");
  }
  const expirationSeconds = opts.expirationSeconds ?? 3600;
  if (expirationSeconds < 0) {
    throw new Error("expirationSeconds must be non-negative");
  }

  const isDirectory = opts.isDirectory ?? true;
  const pathAllowed = opts.pathAllowed ?? "";
  const userIp = opts.userIp ?? "";
  const parsed = new URL(rawUrl);

  const queryParams: Record<string, string> = {};
  for (const [key, value] of parsed.searchParams) {
    if (Object.prototype.hasOwnProperty.call(queryParams, key)) {
      throw new Error(`Duplicate query parameter "${key}" is not supported`);
    }
    queryParams[key] = value;
  }
  for (const key of [
    "token",
    "expires",
    "token_path",
    "token_countries",
    "token_countries_blocked",
    "token_referer",
    "token_ignore_params",
    "limit",
  ]) {
    delete queryParams[key];
  }

  if (isDirectory && Object.keys(queryParams).length > 0) {
    throw new Error("Directory tokens do not support URL query parameters");
  }

  const expires =
    opts.expiresAt != null
      ? String(Math.floor(opts.expiresAt))
      : String(Math.floor(Date.now() / 1000) + expirationSeconds);

  const parameters: Record<string, string> = { ...queryParams };
  if (pathAllowed) {
    parameters.token_path = pathAllowed;
  }

  const sortedEntries = Object.entries(parameters).sort(([a], [b]) =>
    a.localeCompare(b),
  );
  const signaturePath = pathAllowed || parsed.pathname;
  const signingData = sortedEntries.map(([k, v]) => `${k}=${v}`).join("&");
  const urlData = sortedEntries
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join("&");

  const hasIp = Boolean(userIp);
  const ipBytes = hasIp ? userIpToBytes(userIp) : Buffer.alloc(0);
  const flagsPrefix = hasIp ? "1-" : "";

  const hmac = crypto.createHmac("sha256", securityKey);
  hmac.update(signaturePath);
  hmac.update(expires);
  hmac.update(ipBytes);
  hmac.update(signingData);
  const digest = hmac.digest();

  const token =
    "HS256-" +
    flagsPrefix +
    digest
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

  const base = `${parsed.protocol}//${parsed.host}`;
  const tail = urlData ? `&${urlData}` : "";

  if (isDirectory) {
    return `${base}/bcdn_token=${token}${tail}&expires=${expires}${parsed.pathname}`;
  }
  return `${base}${parsed.pathname}?token=${token}${tail}&expires=${expires}`;
}

export function buildBunnyPlaylistUrl(
  videoId: string,
  opts?: {
    expiresInSeconds?: number;
    expiresAt?: number | null;
    cdnHostname?: string;
    tokenKey?: string;
    requireSigned?: boolean;
  },
): string {
  const id = videoId.trim();
  if (!isVideoAssetId(id)) {
    throw new Error("Invalid Bunny video identity");
  }
  const host = normalizeBunnyHostname(opts?.cdnHostname ?? bunnyStreamCdnHostname());
  if (!host) {
    throw new Error("BUNNY_NOT_CONFIGURED");
  }
  const baseUrl = `https://${host}/${encodeURIComponent(id)}/playlist.m3u8`;
  const tokenKey = opts?.tokenKey ?? bunnyStreamTokenKey();
  if (!tokenKey) {
    if (opts?.requireSigned) {
      throw new Error("BUNNY_TOKEN_KEY_MISSING");
    }
    return baseUrl;
  }
  return signBunnyCdnUrl(baseUrl, tokenKey, {
    isDirectory: true,
    pathAllowed: `/${id}/`,
    expirationSeconds: opts?.expiresInSeconds ?? 3600,
    expiresAt: opts?.expiresAt,
  });
}

const SAFE_THUMBNAIL_FILENAME_REGEX = /^[A-Za-z0-9._-]+\.(?:jpe?g|png|webp|avif)$/i;

/**
 * Verify that a Bunny CDN thumbnail URL is an HTTPS image directly under the
 * expected video's directory (`/<expectedVideoId>/<image>.{jpg|jpeg|png|webp|avif}`)
 * on the configured Pull Zone host. Rejects playlists, segments, MP4s, nested
 * directories, encoded slashes, path traversal, and mismatched video IDs.
 */
export function isSafeBunnyThumbnailUrlForVideo(
  rawUrl: string,
  expectedVideoId: string,
  cdnHostname?: string,
): boolean {
  const expectedId = expectedVideoId?.trim();
  if (!expectedId || !isVideoAssetId(expectedId)) return false;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== "https:") return false;

  const host = parsed.hostname.toLowerCase();
  const configuredHost = normalizeBunnyHostname(
    cdnHostname ?? bunnyStreamCdnHostname(),
  );
  if (configuredHost) {
    if (host !== configuredHost) return false;
  } else if (!host.endsWith(".b-cdn.net")) {
    return false;
  }

  const rawPath = parsed.pathname;
  if (/%2f|%5c|\\|\.\./i.test(rawPath)) {
    return false;
  }

  const match = /^\/([^/]+)\/([^/]+)$/.exec(rawPath);
  if (!match) return false;

  let segment1: string;
  let segment2: string;
  try {
    segment1 = decodeURIComponent(match[1]);
    segment2 = decodeURIComponent(match[2]);
  } catch {
    return false;
  }

  if (segment1 !== expectedId) return false;
  if (segment2.includes("..") || !SAFE_THUMBNAIL_FILENAME_REGEX.test(segment2)) {
    return false;
  }

  return true;
}

/**
 * Sign a verified Bunny CDN thumbnail URL belonging to `expectedVideoId` with
 * a file-scoped token (no `token_path` directory scope) so a thumbnail token
 * cannot unlock HLS playlists or segments.
 */
export function signBunnyThumbnailUrl(
  rawUrl: string,
  expectedVideoId: string,
  opts?: {
    expiresInSeconds?: number;
    expiresAt?: number | null;
    cdnHostname?: string;
    tokenKey?: string;
  },
): string {
  if (!isSafeBunnyThumbnailUrlForVideo(rawUrl, expectedVideoId, opts?.cdnHostname)) {
    throw new Error("Unsafe Bunny thumbnail URL");
  }
  const tokenKey = opts?.tokenKey ?? bunnyStreamTokenKey();
  if (!tokenKey) {
    return rawUrl;
  }
  return signBunnyCdnUrl(rawUrl, tokenKey, {
    isDirectory: false,
    expirationSeconds: opts?.expiresInSeconds ?? 3600,
    expiresAt: opts?.expiresAt,
  });
}

/**
 * Sign a thumbnail URL only if it points to a verified Bunny CDN image path
 * belonging to `opts.expectedVideoId`. Non-Bunny URLs (IPFS, Grove, Pinata)
 * are returned unchanged; unverified/mismatched Bunny CDN URLs return `null`
 * so arbitrary Bunny media paths are never signed.
 */
export function signBunnyAssetThumbnailIfNeeded(
  thumbnailUrl: string | null | undefined,
  opts?: {
    expectedVideoId?: string | null;
    expiresInSeconds?: number;
    expiresAt?: number | null;
    cdnHostname?: string;
    tokenKey?: string;
  },
): string | null {
  const trimmed = thumbnailUrl?.trim();
  if (!trimmed) return null;
  const host = normalizeBunnyHostname(opts?.cdnHostname ?? bunnyStreamCdnHostname());
  if (!isBunnyPlaybackUrl(trimmed, host)) {
    return trimmed;
  }
  const expectedVideoId = opts?.expectedVideoId?.trim();
  if (!expectedVideoId || !isSafeBunnyThumbnailUrlForVideo(trimmed, expectedVideoId, host)) {
    return null;
  }
  const tokenKey = opts?.tokenKey ?? bunnyStreamTokenKey();
  if (!tokenKey) {
    return trimmed;
  }
  return signBunnyThumbnailUrl(trimmed, expectedVideoId, {
    expiresInSeconds: opts?.expiresInSeconds,
    expiresAt: opts?.expiresAt,
    cdnHostname: host,
    tokenKey,
  });
}
