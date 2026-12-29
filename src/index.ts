import { clearHold, cleanUp, ingest, sendQueued, syncMissed, type Campaign } from "./comments.ts";
import { hmacHex, sameText, validSignature } from "./crypto.ts";
import { dropSetting, putSetting, readSettings, type Env } from "./env.ts";
import { connect, connectionOf, loginUrl, parseWebhook, recentMedia, subscribe, type Media } from "./meta.ts";
import { campaignPage, campaignsPage, commentsPage, connectionPage, esc, FILTERS, legal, loginPage, page, PAGE_SIZE, type Counted, type Recent, type Shell } from "./panel.ts";

const SESSION = "__Host-panel";
const STATE = "__Host-state";
const SESSION_MS = 30 * 24 * 60 * 60_000;
const COOKIE = "Path=/; HttpOnly; Secure; SameSite=Lax";

const cookie = (req: Request, name: string) =>
  (req.headers.get("Cookie") ?? "")
    .split(/;\s*/)
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1) ?? "";

const go = (path: string, setCookie?: string) =>
  new Response(null, { status: 303, headers: { Location: path, "Cache-Control": "no-store", ...(setCookie ? { "Set-Cookie": setCookie } : {}) } });

// La sesión se firma con la contraseña: al cambiarla, todas las sesiones dejan de valer.
const passwordOk = (env: Env) => (env.ADMIN_PASSWORD ?? "").length >= 16;
const signSession = async (env: Env, until: string) => `${until}.${await hmacHex(env.ADMIN_PASSWORD, `panel:${until}`)}`;
async function isAdmin(req: Request, env: Env): Promise<boolean> {
  const value = cookie(req, SESSION);
  const until = value.split(".")[0];
  return passwordOk(env) && Number(until) > Date.now() && sameText(value, await signSession(env, until));
}

async function receive(req: Request, env: Env, ctx: ExecutionContext, origin: string): Promise<Response> {
  const body = await req.arrayBuffer();
  if (!(await validSignature(env.META_APP_SECRET, body, req.headers.get("X-Hub-Signature-256")))) return new Response("Firma inválida", { status: 401 });
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return new Response("No es JSON", { status: 400 });
  }
  const now = Date.now();
  const s = await readSettings(env.DB);
  if (!s.ig_id) return new Response("ok");
  // Se guarda antes de contestar: si la base falla, Meta recibe un error y vuelve a avisar.
  await putSetting(env.DB, "last_webhook", String(now)).run();
  if (await ingest(env.DB, parseWebhook(payload, s.ig_id, now), now)) ctx.waitUntil(sendQueued(env.DB, s.origin ?? origin, now));
  return new Response("ok");
}

async function shell(env: Env): Promise<Shell> {
  const settings = await readSettings(env.DB);
  return { settings, conn: connectionOf(settings), now: Date.now() };
}

async function showCampaigns(env: Env): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT g.*, COUNT(CASE WHEN c.status = 'sent' THEN 1 END) sent, COUNT(CASE WHEN c.status IN ('queued', 'sending') THEN 1 END) waiting,
            COUNT(CASE WHEN c.status IN ('failed', 'expired') THEN 1 END) failed
     FROM campaigns g LEFT JOIN comments c ON c.campaign_id = g.id GROUP BY g.id ORDER BY g.id DESC`,
  ).all<Counted>();
  return campaignsPage({ ...(await shell(env)), campaigns: results });
}

async function showCampaign(env: Env, campaign: Partial<Campaign>, error = ""): Promise<Response> {
  const d = await shell(env);
  let media: Media[] = [];
  let mediaError = "";
  if (d.conn) {
    try {
      media = await recentMedia(d.conn, 25);
    } catch (e) {
      mediaError = (e as Error).message;
    }
  }
  return campaignPage({ ...d, campaign, media, mediaError, error });
}

async function showComments(env: Env, q: URLSearchParams): Promise<Response> {
  const filter = Object.hasOwn(FILTERS, q.get("ver") ?? "") ? q.get("ver")! : "todos";
  const at = Math.min(10_000, Math.max(1, Math.trunc(Number(q.get("pagina"))) || 1));
  const [counted, rows] = await env.DB.batch([
    env.DB.prepare("SELECT status, COUNT(*) n FROM comments GROUP BY status"),
    env.DB.prepare(
      `SELECT c.username, c.text, c.status, c.error, c.created_at, g.name campaign FROM comments c LEFT JOIN campaigns g ON g.id = c.campaign_id
       WHERE c.status IN (SELECT value FROM json_each(?1)) ORDER BY c.created_at DESC LIMIT ?2 OFFSET ?3`,
    ).bind(JSON.stringify(FILTERS[filter].statuses), PAGE_SIZE, (at - 1) * PAGE_SIZE),
  ]);
  const counts = Object.fromEntries((counted.results as { status: string; n: number }[]).map((r) => [r.status, r.n]));
  return commentsPage({ ...(await shell(env)), rows: rows.results as unknown as Recent[], counts, filter, at });
}

async function save(form: FormData, env: Env): Promise<Response> {
  const f = (k: string) => String(form.get(k) ?? "").replace(/\r\n/g, "\n").trim();
  const c = {
    id: Number(f("id")) || undefined,
    name: f("name"),
    keywords: f("keywords"),
    media_id: f("media_id") || null,
    dm_text: f("dm_text"),
    button_title: f("button_title"),
    button_url: f("button_url"),
    public_reply: f("public_reply") || null,
  };
  let error = "";
  if (!c.name || !c.dm_text || !c.button_title) error = "Completá el nombre, el mensaje y el texto del botón.";
  else if (!/[\p{L}\p{N}]/u.test(c.keywords)) error = "Escribí al menos una palabra clave.";
  else if (c.dm_text.length > 640) error = "El mensaje puede tener hasta 640 caracteres.";
  else if (c.button_title.length > 20) error = "El texto del botón puede tener hasta 20 caracteres.";
  else if (!URL.canParse(c.button_url) || new URL(c.button_url).protocol !== "https:") error = "El link tiene que empezar con https://";
  if (error) return showCampaign(env, c, error);
  const values = [c.name, c.keywords, c.media_id, c.dm_text, c.button_title, new URL(c.button_url).href, c.public_reply];
  await (c.id
    ? env.DB.prepare("UPDATE campaigns SET name = ?1, keywords = ?2, media_id = ?3, dm_text = ?4, button_title = ?5, button_url = ?6, public_reply = ?7 WHERE id = ?8").bind(...values, c.id)
    : env.DB.prepare("INSERT INTO campaigns (name, keywords, media_id, dm_text, button_title, button_url, public_reply, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)").bind(...values, Date.now())
  ).run();
  return go("/admin");
}

async function finishLogin(req: Request, env: Env, url: URL): Promise<Response> {
  const fail = (why: string) => page("No se pudo conectar", `<p>${esc(why)}</p><p><a class="btn primary" href="/auth/start">Probar de nuevo</a></p>`, 400);
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code");
  if (!code || state.length < 16 || !sameText(state, cookie(req, STATE))) return fail("El permiso se canceló o venció.");
  try {
    const c = await connect(env, `${url.origin}/auth/callback`, code);
    const db = env.DB;
    await db.batch([
      putSetting(db, "ig_id", c.igId),
      putSetting(db, "ig_username", c.username),
      putSetting(db, "ig_token", c.token),
      putSetting(db, "page_id", c.page?.id ?? ""),
      putSetting(db, "page_token", c.page?.token ?? ""),
      putSetting(db, "origin", url.origin), // para los links que arma la tarea de cada minuto
      putSetting(db, "connected_at", String(Date.now())),
      dropSetting(db, "sync_at"),
      ...clearHold(db),
    ]);
    const problem = await subscribe(env, c, `${url.origin}/webhook`).then(
      () => "",
      (e: Error) => e.message,
    );
    await putSetting(db, "subscribe_error", problem).run();
    return go("/admin/conexion", `${STATE}=; Max-Age=0; ${COOKIE}`);
  } catch (e) {
    return fail((e as Error).message);
  }
}

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const post = req.method === "POST";
  if (!post && req.method !== "GET" && req.method !== "HEAD") return new Response("Método no permitido", { status: 405 });

  if (path === "/webhook") {
    if (post) return receive(req, env, ctx, url.origin);
    const q = url.searchParams;
    const ok = env.META_VERIFY_TOKEN && q.get("hub.mode") === "subscribe" && sameText(q.get("hub.verify_token") ?? "", env.META_VERIFY_TOKEN);
    return ok ? new Response(q.get("hub.challenge") ?? "", { headers: { "Content-Type": "text/plain" } }) : new Response("No autorizado", { status: 403 });
  }
  const click = path.match(/^\/r\/(\d{1,12})$/);
  if (click && !post) {
    const c = await env.DB.prepare("SELECT button_url FROM campaigns WHERE id = ?1").bind(Number(click[1])).first<{ button_url: string }>();
    if (!c) return new Response("Este link ya no existe", { status: 404 });
    if (req.method === "GET") ctx.waitUntil(env.DB.prepare("UPDATE campaigns SET clicks = clicks + 1 WHERE id = ?1").bind(Number(click[1])).run());
    return new Response(null, { status: 302, headers: { Location: c.button_url, "Cache-Control": "no-store" } });
  }
  if (path === "/privacy" || path === "/terms" || path === "/data-deletion") return legal(path, env);

  // De acá en adelante, el panel. Un formulario enviado desde otro sitio se rechaza.
  if (post && req.headers.get("Origin") !== url.origin) return new Response("Origen no permitido", { status: 403 });
  if (path === "/login") {
    if (!passwordOk(env)) return loginPage("Falta configurar ADMIN_PASSWORD con 16 caracteres o más.");
    if (!post) return loginPage();
    const given = String((await req.formData()).get("password") ?? "");
    if (!sameText(await hmacHex(env.ADMIN_PASSWORD, given), await hmacHex(env.ADMIN_PASSWORD, env.ADMIN_PASSWORD))) return loginPage("La contraseña no es correcta.");
    return go("/admin", `${SESSION}=${await signSession(env, String(Date.now() + SESSION_MS))}; Max-Age=${SESSION_MS / 1000}; ${COOKIE}`);
  }
  if (path === "/") return go("/admin");
  if (!path.startsWith("/admin") && !path.startsWith("/auth/") && path !== "/logout") return new Response("No existe", { status: 404 });
  if (!(await isAdmin(req, env))) return go("/login");

  if (post) {
    if (path === "/logout") return go("/login", `${SESSION}=; Max-Age=0; ${COOKIE}`);
    const form = await req.formData();
    const id = Number(form.get("id"));
    if (path === "/admin/save") return save(form, env);
    if (path === "/admin/toggle") {
      await env.DB.prepare("UPDATE campaigns SET enabled = 1 - enabled WHERE id = ?1").bind(id).run();
      return go("/admin");
    }
    if (path === "/admin/delete") {
      await env.DB.prepare("DELETE FROM campaigns WHERE id = ?1").bind(id).run();
      return go("/admin");
    }
  } else if (path === "/admin") return showCampaigns(env);
  else if (path === "/admin/comentarios") return showComments(env, url.searchParams);
  else if (path === "/admin/conexion") return connectionPage(await shell(env));
  else if (path === "/admin/campana") {
    const id = Number(url.searchParams.get("id"));
    const campaign = id ? await env.DB.prepare("SELECT * FROM campaigns WHERE id = ?1").bind(id).first<Campaign>() : {};
    return campaign ? showCampaign(env, campaign) : go("/admin");
  } else if (path === "/auth/start") {
    const missing = (["META_APP_ID", "META_CONFIG_ID", "META_APP_SECRET", "META_VERIFY_TOKEN"] as const).filter((k) => !env[k]);
    if (missing.length) return page("Falta configurar", `<p>Completá ${missing.join(", ")}. Los pasos están en docs/CONFIGURAR.md.</p><p><a class="btn quiet" href="/admin/conexion">Volver</a></p>`, 400);
    const state = crypto.randomUUID();
    return go(loginUrl(env, `${url.origin}/auth/callback`, state), `${STATE}=${state}; Max-Age=600; ${COOKIE}`);
  } else if (path === "/auth/callback") return finishLogin(req, env, url);
  return new Response("No existe", { status: 404 });
}

export default {
  async fetch(req, env, ctx) {
    try {
      return await route(req, env, ctx);
    } catch (e) {
      console.error(e);
      return new Response("Algo falló", { status: 500 });
    }
  },
  async scheduled(_event, env) {
    const now = Date.now();
    const s = await readSettings(env.DB);
    if (!s.origin) return;
    await cleanUp(env.DB, now);
    // Si releer comentarios falla, la cola se manda igual.
    await syncMissed(env.DB, now).catch((e) => console.error("sync", e));
    await sendQueued(env.DB, s.origin, now);
  },
} satisfies ExportedHandler<Env>;
