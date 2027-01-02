import 'server-only';
import { HERMES_X402_GATEWAY_URL } from '@/lib/payments/x402-config';

export type CreativeTvMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

export type ClientChatMessage = {
  role: 'user' | 'assistant';
  content: string;
};

export type CreativeTvTask = 'show_notes' | 'curation' | 'thumbnail_tags' | 'chat';

export interface CreativeTvChatResult {
  content: string;
  model: string;
  usage?: Record<string, unknown>;
}

export const MAX_AGENT_MESSAGES = 24;
export const MAX_AGENT_MESSAGE_CHARS = 4000;

const WALLET_ADDRESS_RE = /^0x[0-9a-f]{40}$/;

/**
 * Strips any client-supplied non-conversational roles (`system`, `developer`,
 * `tool`, etc.), trims empties, enforces per-message length caps, and retains
 * only the most recent MAX_AGENT_MESSAGES entries.
 */
export function sanitizeClientMessages(raw: unknown): ClientChatMessage[] {
  if (!Array.isArray(raw)) return [];

  const sanitized: ClientChatMessage[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const role = (item as { role?: unknown }).role;
    const content = (item as { content?: unknown }).content;
    if (role !== 'user' && role !== 'assistant') continue;
    if (typeof content !== 'string') continue;
    const trimmed = content.trim();
    if (!trimmed) continue;
    sanitized.push({
      role,
      content: trimmed.slice(0, MAX_AGENT_MESSAGE_CHARS),
    });
  }

  return sanitized.slice(-MAX_AGENT_MESSAGES);
}

/**
 * Produces the canonical Hermes user/memory scope bound strictly to a
 * cryptographically verified wallet address.
 */
export function scopeCreativeTvUser(verifiedWalletAddress: string): string {
  const normalized = verifiedWalletAddress.trim().toLowerCase();
  if (!WALLET_ADDRESS_RE.test(normalized)) {
    throw new Error('Verified wallet address is required to scope Hermes memory');
  }
  return `crtv:wallet:${normalized}`;
}

export function getHermesGatewayUrl(): string {
  return (process.env.HERMES_X402_GATEWAY_URL?.trim() || HERMES_X402_GATEWAY_URL).replace(
    /\/+$/,
    '',
  );
}

export function isHermesCreativeTvConfigured(): boolean {
  return Boolean(process.env.HERMES_GATEWAY_API_KEY?.trim());
}

export const MAX_HERMES_REQUEST_TIMEOUT_MS = 90_000;

export async function chatWithCreativeTv(
  messages: CreativeTvMessage[],
  options: { user: string; signal?: AbortSignal; timeoutMs?: number },
): Promise<CreativeTvChatResult> {
  const apiKey = process.env.HERMES_GATEWAY_API_KEY?.trim();
  if (!apiKey) {
    throw new Error('HERMES_GATEWAY_API_KEY is not configured');
  }

  const effectiveTimeoutMs = Math.max(
    1_000,
    Math.min(options.timeoutMs ?? MAX_HERMES_REQUEST_TIMEOUT_MS, MAX_HERMES_REQUEST_TIMEOUT_MS),
  );
  const scopedUser = scopeCreativeTvUser(options.user);
  const endpoint = `${getHermesGatewayUrl()}/v1/internal/creative-tv`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messages,
      user: scopedUser,
    }),
    signal: options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(effectiveTimeoutMs)])
      : AbortSignal.timeout(effectiveTimeoutMs),
  });

  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Creative TV gateway returned HTTP ${response.status}`);
  }

  const parsed = JSON.parse(text) as {
    model?: string;
    usage?: Record<string, unknown>;
    choices?: Array<{ message?: { content?: string } }>;
  };

  const rawContent = parsed.choices?.[0]?.message?.content;
  const content = typeof rawContent === 'string' ? rawContent.trim() : '';
  if (!content) {
    throw new Error('creative-tv profile returned an empty response');
  }

  return {
    content,
    model: parsed.model || 'creative-tv',
    ...(parsed.usage ? { usage: parsed.usage } : {}),
  };
}

export async function runCreativeTvWorkflow(input: {
  task: CreativeTvTask;
  title?: string;
  description?: string;
  transcript?: string;
  videoUrl?: string;
  tags?: string[];
  messages?: unknown;
  user: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{
  ok: true;
  model: string;
  task: CreativeTvTask;
  content: string;
  usage?: Record<string, unknown>;
}> {
  const clientMessages = sanitizeClientMessages(input.messages);

  if (input.task === 'chat' && clientMessages.length > 0) {
    const res = await chatWithCreativeTv(clientMessages, {
      user: input.user,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });
    return {
      ok: true,
      model: res.model,
      task: input.task,
      content: res.content,
      usage: res.usage,
    };
  }

  const taskInstructions: Record<Exclude<CreativeTvTask, 'chat'>, string> = {
    show_notes:
      'Generate concise Creative TV show notes, chapter timestamps if transcript cues exist, and creator takeaways.',
    curation:
      'Recommend Creative TV channel placement, audience positioning, and token/MeToken viewer engagement hooks.',
    thumbnail_tags:
      'Suggest high-contrast thumbnail visual direction and discoverability tags for Creative TV.',
  };

  const metadataLines = [
    input.title?.trim() ? `Title: ${input.title.trim()}` : '',
    input.description?.trim() ? `Description: ${input.description.trim()}` : '',
    input.videoUrl?.trim() ? `Video URL: ${input.videoUrl.trim()}` : '',
    input.tags?.length ? `Existing Tags: ${input.tags.join(', ')}` : '',
    input.transcript?.trim() ? `Transcript / Notes:\n${input.transcript.trim()}` : '',
  ].filter(Boolean);

  const userMessages: ClientChatMessage[] =
    clientMessages.length > 0
      ? clientMessages
      : [{ role: 'user', content: metadataLines.join('\n\n') }];

  const result = await chatWithCreativeTv(
    [
      {
        role: 'system',
        content: taskInstructions[input.task === 'chat' ? 'curation' : input.task],
      },
      ...userMessages,
    ],
    { user: input.user, signal: input.signal, timeoutMs: input.timeoutMs },
  );

  return {
    ok: true,
    model: result.model,
    task: input.task,
    content: result.content,
    ...(result.usage ? { usage: result.usage } : {}),
  };
}
