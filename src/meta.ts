// Todo lo que habla con la API oficial de Meta (apps con "Unified login", graph.facebook.com).
import type { Env, Settings } from "./env.ts";

const VERSION = "v26.0";
const GRAPH = `https://graph.facebook.com/${VERSION}`;

export class MetaError extends Error {
  status: number;
  code: number;
  subcode: number;
  constructor(message: string, status = 0, code = 0, subcode = 0) {
    super(message);
    this.status = status;
    this.code = code;
    this.subcode = subcode;
  }
}

export interface Connection {
  igId: string;
  username: string;
  token: string;
  page: { id: string; token: string } | null;
}

export function connectionOf(s: Settings): Connection | null {
  if (!s.ig_id || !s.ig_token) return null;
  return {
    igId: s.ig_id,
    username: s.ig_username ?? "",
    token: s.ig_token,
    page: s.page_id && s.page_token ? { id: s.page_id, token: s.page_token } : null,
  };
}

async function call<T>(path: string, token: string | null, post?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (post !== undefined) headers["Content-Type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(`${GRAPH}${path}`, {
      method: post === undefined ? "GET" : "POST",
      headers,
      body: post === undefined ? undefined : JSON.stringify(post),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new MetaError("No se pudo conectar con Meta");
  }
  const body = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number; error_subcode?: number } };
  if (!res.ok || body.error) {
    const e = body.error;
    throw new MetaError(e?.message ?? `Meta respondió ${res.status}`, res.status, e?.code ?? 0, e?.error_subcode ?? 0);
  }
  return body;
}

// ---------- Conectar la cuenta ----------

export const loginUrl = (env: Env, redirect: string, state: string) =>
  `https://www.facebook.com/${VERSION}/dialog/oauth?${new URLSearchParams({
    client_id: env.META_APP_ID,
    config_id: env.META_CONFIG_ID,
    redirect_uri: redirect,
    response_type: "code",
    state,
  })}`;

export async function connect(env: Env, redirect: string, code: string): Promise<Connection> {
  const { access_token: token } = await call<{ access_token: string }>("/oauth/access_token", null, {
    client_id: env.META_APP_ID,
    client_secret: env.META_APP_SECRET,
    redirect_uri: redirect,
    code,
  });
  const { data } = await call<{ data: { id: string; username?: string }[] }>("/me/assigned_instagram_accounts?fields=id,username", token);
  const wanted = env.IG_USERNAME.replace(/^@/, "").toLowerCase();
  const matching = wanted ? data.filter((a) => a.username?.toLowerCase() === wanted) : data;
  if (matching.length !== 1) {
    const seen = data.map((a) => `@${a.username ?? a.id}`).join(", ") || "ninguna";
    throw new MetaError(`Hace falta exactamente una cuenta de Instagram. Meta compartió: ${seen}. Revisá IG_USERNAME y volvé a conectar.`);
  }
  const ig = matching[0];
  const pages = await call<{ data: { id: string; access_token?: string; instagram_business_account?: { id: string } }[] }>(
    "/me/assigned_pages?fields=id,access_token,instagram_business_account&limit=100",
    token,
  );
  const page = pages.data.find((p) => p.instagram_business_account?.id === ig.id);
  return { igId: ig.id, username: ig.username ?? "", token, page: page?.access_token ? { id: page.id, token: page.access_token } : null };
}

// Le dice a Meta a dónde mandar los avisos, y que incluya los comentarios de esta cuenta.
export async function subscribe(env: Env, c: Connection, callback: string): Promise<void> {
  await call(`/${env.META_APP_ID}/subscriptions`, `${env.META_APP_ID}|${env.META_APP_SECRET}`, {
    object: "instagram",
    callback_url: callback,
    verify_token: env.META_VERIFY_TOKEN,
    fields: "comments",
    include_values: true,
  });
  await call(`/${c.igId}/subscribed_apps`, c.token, { subscribed_fields: "comments" });
}

// ---------- Mensajes ----------

export interface Dm {
  text: string;
  buttonTitle: string;
  buttonUrl: string;
}

const NO_PERMISSION = new Set([10, 190, 200]);

// Respuesta privada: el único DM que Meta permite por comentario, hasta 7 días después.
export async function sendPrivateReply(c: Connection, commentId: string, dm: Dm): Promise<void> {
  const send = async (message: unknown) => {
    const body = { recipient: { comment_id: commentId }, message };
    if (c.page) {
      try {
        return await call(`/${c.page.id}/messages`, c.page.token, body);
      } catch (e) {
        if (!(e instanceof MetaError && NO_PERMISSION.has(e.code))) throw e;
      }
    }
    return call(`/${c.igId}/messages`, c.token, body);
  };
  try {
    await send({
      attachment: {
        type: "template",
        payload: { template_type: "button", text: dm.text, buttons: [{ type: "web_url", url: dm.buttonUrl, title: dm.buttonTitle }] },
      },
    });
  } catch (e) {
    // Código 100 sin subcódigo = Meta no aceptó el formato con botón: va el mismo mensaje con el link escrito.
    if (!(e instanceof MetaError && e.code === 100 && !e.subcode)) throw e;
    await send({ text: `${dm.text}\n\n${dm.buttonUrl}` });
  }
}

export const replyPublicly = (c: Connection, commentId: string, message: string) => call(`/${commentId}/replies`, c.token, { message });

// ---------- Lecturas ----------

export interface Media {
  id: string;
  caption?: string;
  timestamp?: string;
}

export const recentMedia = async (c: Connection, limit: number) =>
  (await call<{ data: Media[] }>(`/${c.igId}/media?fields=id,caption,timestamp&limit=${limit}`, c.token)).data;

export interface NewComment {
  comment_id: string;
  user_id: string;
  username: string | null;
  media_id: string | null;
  text: string;
  at: number;
}

// Comentarios de un post posteriores a `since`; Meta los da del más nuevo al más viejo.
export async function commentsSince(c: Connection, mediaId: string, since: number): Promise<NewComment[]> {
  const out: NewComment[] = [];
  let after = "";
  for (let page = 0; page < 3; page++) {
    const res = await call<{
      data: { id: string; text?: string; timestamp?: string; from?: { id?: string; username?: string } }[];
      paging?: { next?: string; cursors?: { after?: string } };
    }>(`/${mediaId}/comments?fields=id,text,timestamp,from&limit=50${after}`, c.token);
    let reachedOld = false;
    for (const x of res.data) {
      const at = Date.parse(x.timestamp ?? "");
      if (!(at >= since)) {
        reachedOld = true;
        continue;
      }
      if (!x.from?.id || !x.text || x.from.id === c.igId) continue;
      out.push({ comment_id: x.id, user_id: x.from.id, username: x.from.username ?? null, media_id: mediaId, text: x.text, at });
    }
    const cursor = res.paging?.next && res.paging.cursors?.after;
    if (reachedOld || !cursor) break;
    after = `&after=${encodeURIComponent(cursor)}`;
  }
  return out;
}

// Comentarios de un aviso de Meta, sin los de la propia cuenta (incluye nuestras respuestas públicas).
export function parseWebhook(payload: unknown, igId: string, now: number): NewComment[] {
  type Value = { id?: string; comment_id?: string; text?: string; from?: { id?: string; username?: string; self_ig_scoped_id?: string }; media?: { id?: string } };
  type Change = { field?: string; value?: Value };
  const p = payload as { object?: string; entry?: (Change & { id?: string; time?: number; changes?: Change[] })[] } | null;
  if (p?.object !== "instagram" || !Array.isArray(p.entry)) return [];
  const out: NewComment[] = [];
  for (const entry of p.entry) {
    if (String(entry.id) !== igId) continue;
    const time = Number(entry.time) || 0;
    const at = Math.min(now, time > 1e12 ? time : time * 1000 || now);
    // La documentación muestra el cambio dentro de "changes" o directo en "entry", según el tipo de login.
    for (const ch of entry.changes ?? [entry]) {
      const v = ch.value;
      const id = v?.comment_id ?? v?.id;
      if (ch.field !== "comments" || !id || !v?.from?.id || !v.text) continue;
      if (v.from.id === igId || v.from.self_ig_scoped_id) continue;
      out.push({ comment_id: id, user_id: v.from.id, username: v.from.username ?? null, media_id: v.media?.id ?? null, text: v.text, at });
    }
  }
  return out;
}
