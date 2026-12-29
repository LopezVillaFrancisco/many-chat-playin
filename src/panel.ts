import type { Campaign } from "./comments.ts";
import type { Env, Settings } from "./env.ts";
import type { Connection, Media } from "./meta.ts";

export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const CSS = `
:root{color-scheme:light dark;--bg:#f6f6f3;--card:#fff;--ink:#1c1d1a;--soft:#62645c;--line:#dcdcd4;--accent:#1d6b45;--on:#fff;--bad:#a8321f}
@media(prefers-color-scheme:dark){:root{--bg:#161714;--card:#20211d;--ink:#ecece6;--soft:#a5a79d;--line:#383a33;--accent:#6fcf9b;--on:#10291c;--bad:#f0927f}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{max-width:860px;margin:0 auto;padding:24px 16px 64px}h1{font-size:24px;margin:0}h2{font-size:18px;margin:36px 0 12px}
header{display:flex;justify-content:space-between;align-items:center;gap:16px}p{margin:8px 0}.soft{color:var(--soft);font-size:14px}.bad{color:var(--bad)}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin:12px 0}
.row{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;justify-content:space-between}.row form,.acts{display:flex;gap:8px;align-items:center}
label{display:block;margin:14px 0 4px;font-weight:600}input,select,textarea{width:100%;padding:10px;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:inherit;font:inherit}
button,.btn{display:inline-block;padding:9px 16px;border:1px solid var(--accent);border-radius:8px;background:var(--accent);color:var(--on);font:inherit;font-weight:600;text-decoration:none;cursor:pointer}
.plain{background:none;color:var(--ink);border-color:var(--line);font-weight:400}a{color:var(--accent)}a.btn{color:var(--on)}a.plain{color:var(--ink)}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse;font-size:14px}
th,td{text-align:left;padding:8px 12px 8px 0;border-bottom:1px solid var(--line);vertical-align:top}td{overflow-wrap:anywhere}`;

export const page = (title: string, body: string, status = 200) =>
  new Response(
    `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body><main>${body}</main></body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        "Referrer-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );

export const loginPage = (error = "") =>
  page(
    "Entrar",
    `<h1>Entrar al panel</h1><form method="post" action="/login" class="card"><label for="p">Contraseña</label>
     <input id="p" name="password" type="password" autocomplete="current-password" required autofocus>
     ${error ? `<p class="bad" role="alert">${esc(error)}</p>` : ""}<p><button>Entrar</button></p></form>`,
    error ? 401 : 200,
  );

const STATUS: Record<string, string> = {
  queued: "En cola",
  sending: "Enviando",
  sent: "DM enviado",
  ignored: "Sin campaña",
  failed: "Falló",
  expired: "Venció",
};

export type Counted = Campaign & { sent: number; waiting: number; failed: number };
export interface Recent {
  username: string | null;
  text: string;
  status: string;
  error: string | null;
  created_at: number;
  campaign: string | null;
}

const mediaName = (m: Media) => `${(m.timestamp ?? "").slice(0, 10)} · ${(m.caption ?? "Sin texto").replace(/\s+/g, " ").slice(0, 60)}`;

export function panel(d: {
  settings: Settings;
  conn: Connection | null;
  campaigns: Counted[];
  recent: Recent[];
  media: Media[];
  mediaError: string;
  editing: Partial<Campaign> | null;
  error: string;
  now: number;
}): Response {
  const { conn, settings: s, editing: e } = d;
  const time = (t: number) => new Date(t).toISOString().slice(0, 16).replace("T", " ");
  const held = Number(s.hold_until ?? 0) > d.now;

  const status = conn
    ? `<div class="card"><div class="row"><span>Conectado a <b>@${esc(conn.username)}</b></span><a class="btn plain" href="/auth/start">Volver a conectar</a></div>
       <p class="soft">${s.last_webhook ? `Último aviso de Meta: ${time(Number(s.last_webhook))} UTC` : "Meta todavía no mandó ningún aviso. Comentá un post desde otra cuenta para probar."}</p>
       ${conn.page ? "" : `<p class="bad">Falta compartir la página de Facebook vinculada. Sin ella Meta puede limitar mucho los envíos. Volvé a conectar y elegila.</p>`}
       ${s.subscribe_error ? `<p class="bad">Los avisos no quedaron activados: ${esc(s.subscribe_error)}</p>` : ""}
       ${held ? `<p class="bad">Envíos en pausa hasta ${time(Number(s.hold_until))} UTC: ${esc(s.hold_reason)}</p>` : ""}</div>`
    : `<div class="card"><p>Todavía no hay una cuenta de Instagram conectada.</p><p><a class="btn" href="/auth/start">Conectar Instagram</a></p></div>`;

  const list = d.campaigns
    .map(
      (c) => `<div class="card"><div class="row"><div><b>${esc(c.name)}</b> <span class="soft">${c.enabled ? "Activa" : "Pausada"}</span>
        <div class="soft">Palabras: ${esc(c.keywords)} · ${c.media_id ? "Un post" : "Todos los posts"}</div>
        <div class="soft">${c.sent} enviados · ${c.clicks} clics · ${c.waiting} en cola · ${c.failed} fallidos</div></div>
        <div class="acts"><a class="btn plain" href="/admin?edit=${c.id}#form">Editar</a>
        <form method="post" action="/admin/toggle"><input type="hidden" name="id" value="${c.id}"><button class="plain">${c.enabled ? "Pausar" : "Activar"}</button></form></div></div>
        <details class="soft"><summary>Borrar</summary><form method="post" action="/admin/delete"><input type="hidden" name="id" value="${c.id}"><p>No se puede deshacer. <button class="plain">Borrar campaña</button></p></form></details></div>`,
    )
    .join("");

  const options = d.media.map((m) => ({ id: m.id, label: mediaName(m) }));
  if (e?.media_id && !options.some((o) => o.id === e.media_id)) options.unshift({ id: e.media_id, label: `Post ${e.media_id}` });
  const form = `<form method="post" action="/admin/save" class="card" id="form">
    ${d.error ? `<p class="bad" role="alert">${esc(d.error)}</p>` : ""}<input type="hidden" name="id" value="${esc(e?.id)}">
    <label for="name">Nombre</label><input id="name" name="name" required maxlength="80" value="${esc(e?.name)}">
    <label for="keywords">Palabras clave</label><input id="keywords" name="keywords" required maxlength="200" placeholder="guia, info" value="${esc(e?.keywords)}">
    <p class="soft">Separadas por coma. No importan mayúsculas ni acentos.</p>
    <label for="media_id">Post</label><select id="media_id" name="media_id"><option value="">Todos los posts</option>
    ${options.map((o) => `<option value="${esc(o.id)}"${o.id === e?.media_id ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select>
    ${d.mediaError ? `<p class="bad">No se pudieron traer tus posts: ${esc(d.mediaError)}</p>` : ""}
    <label for="dm_text">Mensaje del DM</label><textarea id="dm_text" name="dm_text" required maxlength="640" rows="4">${esc(e?.dm_text)}</textarea>
    <label for="button_title">Texto del botón</label><input id="button_title" name="button_title" required maxlength="20" value="${esc(e?.button_title)}">
    <label for="button_url">Link del botón</label><input id="button_url" name="button_url" type="url" required maxlength="1000" placeholder="https://" value="${esc(e?.button_url)}">
    <label for="public_reply">Respuesta pública (opcional)</label><textarea id="public_reply" name="public_reply" maxlength="1000" rows="3">${esc(e?.public_reply)}</textarea>
    <p class="soft">Una por línea: se elige una al azar.</p>
    <p><button>${e?.id ? "Guardar cambios" : "Crear campaña"}</button>${e?.id ? ` <a class="btn plain" href="/admin">Cancelar</a>` : ""}</p></form>`;

  const recent = d.recent
    .map(
      (r) => `<tr><td>${time(r.created_at)}</td><td>${r.username ? `@${esc(r.username)}` : "—"}</td><td>${esc(r.text)}</td>
      <td>${esc(r.campaign ?? "—")}</td><td>${esc(STATUS[r.status] ?? r.status)}${r.error ? `<div class="soft">${esc(r.error)}</div>` : ""}</td></tr>`,
    )
    .join("");

  return page(
    "Panel",
    `<header><h1>Comentarios a DM</h1><form method="post" action="/logout"><button class="plain">Salir</button></form></header>${status}
     <h2>Campañas</h2>${list || `<p class="soft">Todavía no hay campañas. Creá la primera acá abajo.</p>`}
     <h2>${e?.id ? "Editar campaña" : "Nueva campaña"}</h2>${form}
     <h2>Últimos comentarios</h2>${recent ? `<div class="scroll"><table><thead><tr><th>Fecha (UTC)</th><th>Persona</th><th>Comentario</th><th>Campaña</th><th>Estado</th></tr></thead><tbody>${recent}</tbody></table></div>` : `<p class="soft">Van a aparecer acá cuando alguien comente.</p>`}`,
    d.error ? 400 : 200,
  );
}

export function legal(path: string, env: Env): Response {
  const contact = env.CONTACT_EMAIL ? `Escribinos a ${esc(env.CONTACT_EMAIL)}` : "Escribinos por mensaje directo a nuestra cuenta de Instagram";
  const text: Record<string, [string, string]> = {
    "/privacy": [
      "Política de privacidad",
      `<p>Cuando comentás una publicación nuestra, guardamos tu usuario, el identificador que nos da Instagram, el texto del comentario y si te enviamos el mensaje. Lo usamos solo para mandarte lo que pediste y evitar repetirlo.</p>
       <p>También contamos cuántas veces se abre cada link, sin registrar quién lo abrió.</p><p>No vendemos ni compartimos estos datos. Se guardan en Cloudflare y se borran a los 90 días.</p><p>${contact} para pedir que los borremos antes.</p>`,
    ],
    "/terms": ["Términos de uso", `<p>Este servicio responde de forma automática a comentarios en nuestras publicaciones de Instagram. Si no querés recibir mensajes, no uses la palabra clave de la publicación.</p><p>${contact} por cualquier consulta.</p>`],
    "/data-deletion": ["Cómo borrar tus datos", `<p>${contact} con tu usuario de Instagram y pedí que borremos tus datos. Si no lo pedís, se borran solos a los 90 días.</p>`],
  };
  const [title, body] = text[path];
  return page(title, `<h1>${title}</h1>${body}`);
}
