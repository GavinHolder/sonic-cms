/**
 * Read a request or response body as text without ever holding more than
 * `maxBytes` of it. Server only. Used for the upstream status feed and for the
 * small JSON bodies of the status notice routes.
 */

export interface BodySource {
  headers: Headers;
  body: ReadableStream<Uint8Array> | null;
}

/**
 * The body as UTF-8 text, or null when it is larger than `maxBytes` (by its
 * declared Content-Length, checked before anything is read, or by what actually
 * arrives) or cannot be read. A body with no stream reads as an empty string
 * only when `allowEmpty` is set.
 */
export async function readCappedText(source: BodySource, maxBytes: number, allowEmpty = false): Promise<string | null> {
  const declared = Number(source.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  const reader = source.body?.getReader();
  if (!reader) return allowEmpty ? "" : null;

  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf-8");
}
