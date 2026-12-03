import { fetchWithRefresh } from "@/lib/fetch-with-refresh";

export type NoticeSendResult = { ok: true } | { ok: false; message: string };

/** Call one of the /api/status-notices write routes. Never throws. */
export async function sendNotice(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown): Promise<NoticeSendResult> {
  try {
    const res = await fetchWithRefresh(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    if (res.ok) return { ok: true };
    const json: unknown = await res.json().catch(() => null);
    const message =
      typeof json === "object" && json !== null && "error" in json &&
      typeof (json as { error?: { message?: unknown } }).error?.message === "string"
        ? (json as { error: { message: string } }).error.message
        : res.status === 403 ? "You do not have permission to do that."
        : "That did not work. Try again.";
    return { ok: false, message };
  } catch {
    return { ok: false, message: "The server could not be reached. Check your connection and try again." };
  }
}

export interface PlaceChoice { id: string; name: string }
export interface PlaceChoices {
  /** Fibre areas with their provider ("" when none is set), in the order the server sent. */
  fibre: Array<PlaceChoice & { group: string }>;
  towers: PlaceChoice[];
}

function readChoices(raw: unknown): Array<PlaceChoice & { group: string }> {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const o = typeof item === "object" && item !== null ? (item as { id?: unknown; name?: unknown; group?: unknown }) : {};
    return typeof o.id === "string" && o.id !== "" && typeof o.name === "string" && o.name !== ""
      ? [{ id: o.id, name: o.name, group: typeof o.group === "string" ? o.group : "" }]
      : [];
  });
}

/** The fibre areas and towers on the coverage map (GET /api/status-notices/areas). Null when they could not be loaded. Never throws. */
export async function fetchPlaceChoices(): Promise<PlaceChoices | null> {
  try {
    const res = await fetchWithRefresh("/api/status-notices/areas");
    if (!res.ok) return null;
    const json: unknown = await res.json();
    const data = typeof json === "object" && json !== null ? (json as { data?: unknown }).data : null;
    if (typeof data !== "object" || data === null) return null;
    const { fibre, towers } = data as { fibre?: unknown; towers?: unknown };
    return { fibre: readChoices(fibre), towers: readChoices(towers).map(({ id, name }) => ({ id, name })) };
  } catch {
    return null;
  }
}

/** Value of a datetime-local input (the user's own time zone) → ISO UTC, or null when empty or unreadable. */
export function localInputToIso(value: string): string | null {
  if (value.trim() === "") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** ISO UTC → value for a datetime-local input in the user's own time zone. */
export function isoToLocalInput(iso: string | null): string {
  if (iso === null) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
