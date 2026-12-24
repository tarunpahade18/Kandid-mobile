/**
 * Composio Gmail — OPTIONAL, opt-in only.
 *
 * The app works fully without Gmail: if a hiring site asks for an email OTP
 * and Gmail isn't connected, the worker pauses the application
 * (status=awaiting_otp) and the user types the code in the Agent tab.
 * Connecting Gmail (Profile tab) just lets the worker fetch that code itself.
 *
 * REST (no SDK — @composio/core wants zod v4, this repo is on zod v3):
 *   POST {base}/tool_router/session            → session for this user
 *   POST {base}/tool_router/session/{id}/link  → { redirect_url } connect link
 *   GET  {base}/connected_accounts?user_ids=…  → find ACTIVE gmail connection
 *   DELETE {base}/connected_accounts/{id}      → disconnect
 * Header: x-api-key: COMPOSIO_API_KEY. Base: COMPOSIO_BASE_URL
 * (default https://backend.composio.dev/api/v3.1).
 *
 * Not yet exercised against a live Composio account (no key in dev) —
 * response parsing is deliberately tolerant of field-name variants.
 */

const BASE = (process.env.COMPOSIO_BASE_URL ?? "https://backend.composio.dev/api/v3.1").replace(/\/$/, "");

export function composioConfigured(): boolean {
  return Boolean(process.env.COMPOSIO_API_KEY);
}

async function composio(path: string, init: RequestInit = {}): Promise<any> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { "x-api-key": process.env.COMPOSIO_API_KEY ?? "", "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Composio ${path} → ${res.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

/** Create the hosted connect link the user opens to authorise Gmail (read). */
export async function createGmailConnectLink(userId: string): Promise<string> {
  const session = await composio("/tool_router/session", {
    method: "POST",
    body: JSON.stringify({ user_id: userId, toolkits: ["gmail"] }),
  });
  const sessionId = session.session_id ?? session.id ?? session.sessionId;
  if (!sessionId) throw new Error("Composio session response had no session id");
  const link = await composio(`/tool_router/session/${sessionId}/link`, {
    method: "POST",
    body: JSON.stringify({ toolkit: "gmail" }),
  });
  const url = link.redirect_url ?? link.redirectUrl ?? link.url;
  if (!url) throw new Error("Composio link response had no redirect_url");
  return url;
}

export interface GmailConnection {
  connectionId: string;
  status: string;
}

/** The user's ACTIVE Gmail connection, if they opted in and finished OAuth. */
export async function findGmailConnection(userId: string): Promise<GmailConnection | null> {
  const data = await composio(`/connected_accounts?user_ids=${encodeURIComponent(userId)}&limit=50`);
  const items: any[] = data.items ?? data.connected_accounts ?? data.data ?? [];
  const gmail = items.find((i) => {
    const toolkit = String(i.toolkit?.slug ?? i.toolkit ?? i.appName ?? "").toLowerCase();
    const status = String(i.status ?? "").toUpperCase();
    return toolkit.includes("gmail") && status === "ACTIVE";
  });
  return gmail ? { connectionId: String(gmail.id), status: String(gmail.status) } : null;
}

export async function disconnectGmail(connectionId: string): Promise<void> {
  await composio(`/connected_accounts/${encodeURIComponent(connectionId)}?revoke_on_delete=true`, { method: "DELETE" });
}
