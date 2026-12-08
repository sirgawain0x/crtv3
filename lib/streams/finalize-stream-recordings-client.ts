export type FinalizeStreamRecordingsClientResult =
  | { ok: true }
  | { ok: false; status: number; message: string };

export async function requestFinalizeStreamRecordings(
  streamId: string,
  authHeaders: Record<string, string>,
): Promise<FinalizeStreamRecordingsClientResult> {
  const res = await fetch("/api/streams/recordings/finalize", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders,
    },
    body: JSON.stringify({ streamId }),
  });

  if (res.ok) {
    return { ok: true };
  }

  let message = res.statusText || "Finalize failed";
  try {
    const body = (await res.json()) as { error?: string };
    if (typeof body.error === "string" && body.error.trim()) {
      message = body.error.trim();
    }
  } catch {
    // ignore non-JSON bodies
  }

  return { ok: false, status: res.status, message };
}