import type { Campaign } from "./comments.ts";
import type { Env, Settings } from "./env.ts";
import { icon } from "./icons.ts";
import type { Connection, Media } from "./meta.ts";

export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const number = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, ".");

function ago(at: number, now: number): string {
  const min = Math.round((now - at) / 60_000);
  const text = min < 1 ? "recién" : min < 60 ? `hace ${min} min` : min < 1440 ? `hace ${Math.round(min / 60)} h` : `hace ${Math.round(min / 1440)} d`;
  return `<time datetime="${new Date(at).toISOString()}" title="${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC">${text}</time>`;
}

const html = (title: string, body: string, status = 200) =>
  new Response(
    `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)} · Playin DM</title><link rel="icon" href="/logo.svg" type="image/svg+xml"><link rel="preload" href="/fonts/geist-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/panel.css"><script src="/panel.js" defer></script></head><body>${body}</body></html>`,
    {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'none'; style-src 'self'; script-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        "Referrer-Policy": "same-origin",
        "X-Content-Type-Options": "nosniff",
      },
    },
  );

// Página suelta, sin menú. `body` ya tiene que venir escapado.
export const page = (title: string, body: string, status = 200) => html(title, `<article class="doc"><img src="/logo.svg" alt="Playin"><h1>${esc(title)}</h1>${body}</article>`, status);

export const loginPage = (error = "") =>
  html(
    "Entrar",
    `<div class="login"><form method="post" action="/login" class="panel in">
      <div><img src="/logo.svg" alt="Playin"><h1>Bienvenido de nuevo</h1><p>Ingresá para manejar los DMs automáticos.</p></div>
      <div><label for="p">Contraseña</label><div class="withicon">${icon("lock", 17)}<input id="p" name="password" type="password" autocomplete="current-password" required autofocus></div></div>
      ${error ? `<p class="note bad" role="alert">${esc(error)}</p>` : ""}
      <button class="btn primary">Ingresar ${icon("arrow", 16)}</button></form></div>`,
    error ? 401 : 200,
  );

// ---------- Estructura común ----------

const NAV = [
  { path: "/admin", label: "Campañas", icon: "campaigns" },
  { path: "/admin/comentarios", label: "Comentarios", icon: "comments" },
  { path: "/admin/conexion", label: "Conexión", icon: "connection" },
] as const;
type Section = (typeof NAV)[number]["path"];

const BRAND = `<div class="brand"><img src="/logo.svg" alt=""><div><b>Playin</b><span>DMs automáticos</span></div></div>`;

export interface Shell {
  settings: Settings;
  conn: Connection | null;
  now: number;
}

function menu(d: Shell, at: Section): string {
  const name = d.conn ? `@${d.conn.username}` : "Sin conectar";
  return `<div class="menu">${BRAND}<nav aria-label="Secciones">${NAV.map(
    (n, i) => `<a href="${n.path}"${n.path === at ? ' aria-current="page"' : ""}>${icon(n.path === at ? `${n.icon}On` : n.icon, 19)}<span>${n.label}</span><kbd>${i + 1}</kbd></a>`,
  ).join("")}</nav>
  <div class="who"><div class="face">${d.conn ? esc(d.conn.username.charAt(0)) : icon("instagram")}</div><div><p>${esc(name)}</p><p>Instagram</p></div>
  <form method="post" action="/logout"><button class="iconbtn" aria-label="Cerrar sesión" title="Cerrar sesión">${icon("signOut")}</button></form></div></div>`;
}

const layout = (d: Shell, at: Section, title: string, body: string, status = 200) =>
  html(
    title,
    `<aside class="side">${menu(d, at)}</aside>
     <div class="top">${BRAND}<details><summary class="iconbtn" aria-label="Menú">${icon("menu")}</summary><div class="drawer">${menu(d, at)}</div></details></div>
     <main><div class="wrap">${body}</div></main>`,
    status,
  );

const head = (title: string, subtitle: string, action = "") => `<header class="head"><div><h1>${title}</h1><p>${subtitle}</p></div>${action}</header>`;

function problems(d: Shell): string[] {
  const s = d.settings;
  if (!d.conn) return [];
  const out: string[] = [];
  if (Number(s.hold_until ?? 0) > d.now) out.push(`Los envíos están en pausa y siguen solos en ${Math.ceil((Number(s.hold_until) - d.now) / 60_000)} min. Meta respondió: ${esc(s.hold_reason)}`);
  if (s.subscribe_error) out.push(`Los avisos de Meta no quedaron activados: ${esc(s.subscribe_error)}`);
  if (!d.conn.page) out.push("Falta compartir la página de Facebook vinculada. Sin ella Meta puede limitar mucho los envíos. Volvé a conectar y elegila.");
  return out;
}

// ---------- Campañas ----------

export type Counted = Campaign & { sent: number; waiting: number; failed: number };

export function campaignsPage(d: Shell & { campaigns: Counted[] }): Response {
  const sum = (k: "sent" | "clicks" | "waiting" | "failed") => d.campaigns.reduce((n, c) => n + c[k], 0);
  const stat = (label: string, n: number, tone = "") => `<div class="panel"><p>${label}</p><strong class="${n ? tone : ""}">${number(n)}</strong></div>`;
  const create = `<a class="btn primary" href="/admin/campana">${icon("plus", 15)} Nueva campaña</a>`;
  const rows = d.campaigns
    .map(
      (c) => `<li><div class="info"><p class="title">${esc(c.name)} <span class="badge ${c.enabled ? "brand-t" : ""}">${c.enabled ? "Activa" : "Pausada"}</span></p>
        <p class="muted">${esc(c.keywords)} · ${c.media_id ? "Un post" : "Todos los posts"}</p></div>
        <dl class="nums"><div><dt>Enviados</dt><dd>${number(c.sent)}</dd></div><div><dt>Clics</dt><dd>${number(c.clicks)}</dd></div>
        <div><dt>En cola</dt><dd class="${c.waiting ? "warntext" : ""}">${number(c.waiting)}</dd></div><div><dt>Fallidos</dt><dd class="${c.failed ? "badtext" : ""}">${number(c.failed)}</dd></div></dl>
        <div class="acts"><a class="iconbtn" href="/admin/campana?id=${c.id}" aria-label="Editar ${esc(c.name)}" title="Editar">${icon("edit")}</a>
        <form method="post" action="/admin/toggle"><input type="hidden" name="id" value="${c.id}"><button class="switch" role="switch" aria-checked="${Boolean(c.enabled)}" aria-label="${esc(c.name)} activa" title="${c.enabled ? "Pausar" : "Activar"}"></button></form></div></li>`,
    )
    .join("");
  const issues = problems(d);
  return layout(
    d,
    "/admin",
    "Campañas",
    `${head("Campañas", "Alguien comenta la palabra clave y recibe tu DM.", create)}
     ${d.conn ? "" : `<p class="note">Todavía no hay una cuenta de Instagram conectada, así que no se manda nada. <a href="/admin/conexion">Conectar Instagram</a></p>`}
     ${issues.map((p) => `<p class="note bad">${p}</p>`).join("")}
     <section class="stats in" aria-label="Totales">${stat("DMs enviados", sum("sent"), "brandtext")}${stat("Clics", sum("clicks"))}${stat("En cola", sum("waiting"), "warntext")}${stat("Fallidos", sum("failed"), "badtext")}</section>
     <section class="panel in">${rows ? `<ul class="camps">${rows}</ul>` : `<div class="empty">${icon("empty", 32)}<p>Todavía no hay campañas</p><p class="muted">Elegí una palabra clave y escribí el DM que querés mandar.</p>${create}</div>`}</section>`,
  );
}

const mediaName = (m: Media) => `${(m.timestamp ?? "").slice(0, 10)} · ${(m.caption ?? "Sin texto").replace(/\s+/g, " ").slice(0, 60)}`;

export function campaignPage(d: Shell & { campaign: Partial<Campaign>; media: Media[]; mediaError: string; error: string }): Response {
  const e = d.campaign;
  const options = d.media.map((m) => ({ id: m.id, label: mediaName(m) }));
  if (e.media_id && !options.some((o) => o.id === e.media_id)) options.unshift({ id: e.media_id, label: `Post ${e.media_id}` });
  const input = (id: keyof Campaign, label: string, attrs: string, hint = "") =>
    `<div><label for="${id}">${label}</label><input id="${id}" name="${id}" value="${esc(e[id])}" ${attrs}>${hint && `<p class="small muted">${hint}</p>`}</div>`;
  return layout(
    d,
    "/admin",
    e.id ? "Editar campaña" : "Nueva campaña",
    `${head(e.id ? "Editar campaña" : "Nueva campaña", "Definí qué palabra buscar y qué DM mandar.")}
     ${d.error ? `<p class="note bad" role="alert">${esc(d.error)}</p>` : ""}
     <div class="split"><form method="post" action="/admin/save" class="panel pad fields in"><input type="hidden" name="id" value="${esc(e.id)}">
     ${input("name", "Nombre", 'required maxlength="80" placeholder="Guía de saque"', "Solo lo ves vos.")}
     <div class="two">${input("keywords", "Palabras clave", 'required maxlength="200" placeholder="guia, info"', "Separadas por coma. No importan mayúsculas ni acentos.")}
     <div><label for="media_id">Post</label><select id="media_id" name="media_id"><option value="">Todos los posts</option>${options.map((o) => `<option value="${esc(o.id)}"${o.id === e.media_id ? " selected" : ""}>${esc(o.label)}</option>`).join("")}</select>
     ${d.mediaError ? `<p class="small badtext">No se pudieron traer tus posts: ${esc(d.mediaError)}</p>` : ""}</div></div>
     <div><label for="dm_text">Mensaje del DM</label><textarea id="dm_text" name="dm_text" required maxlength="640" rows="4">${esc(e.dm_text)}</textarea></div>
     <div class="two">${input("button_title", "Texto del botón", 'required maxlength="20" placeholder="Ver la guía"', "Hasta 20 caracteres.")}
     ${input("button_url", "Link del botón", 'type="url" required maxlength="1000" placeholder="https://"')}</div>
     <div><label for="public_reply">Respuesta pública (opcional)</label><textarea id="public_reply" name="public_reply" maxlength="1000" rows="3" placeholder="¡Te lo mandé por DM!">${esc(e.public_reply)}</textarea><p class="small muted">Una por línea: se elige una al azar.</p></div>
     <div class="end"><button class="btn primary">${e.id ? "Guardar cambios" : "Crear campaña"}</button><a class="btn quiet" href="/admin">Cancelar</a></div></form>
     <aside class="fields preview"><section class="panel pad"><h2>Así lo recibe la persona</h2><p>Vista aproximada</p>
     <div class="chat"><p class="said">Comentó: <span data-from="keywords" data-empty="palabra clave">${esc((e.keywords ?? "").split(",")[0] || "palabra clave")}</span></p>
     <div class="dm"><p data-from="dm_text" data-empty="Tu mensaje">${esc(e.dm_text || "Tu mensaje")}</p><span data-from="button_title" data-empty="Botón">${esc(e.button_title || "Botón")}</span></div></div></section>
     ${e.id ? `<details class="panel pad"><summary>Borrar campaña</summary><form method="post" action="/admin/delete"><input type="hidden" name="id" value="${e.id}"><p class="small muted">No se puede deshacer. Los links de los DMs que ya mandaste dejan de funcionar.</p><p class="end"><button class="btn danger">Borrar definitivamente</button></p></form></details>` : ""}</aside></div>`,
    d.error ? 400 : 200,
  );
}

// ---------- Comentarios ----------

export interface Recent {
  username: string | null;
  text: string;
  status: string;
  error: string | null;
  created_at: number;
  campaign: string | null;
}

const STATUS: Record<string, [label: string, tone: string]> = {
  queued: ["En cola", "warn"],
  sending: ["Enviando", "info"],
  sent: ["DM enviado", "brand-t"],
  ignored: ["Sin campaña", ""],
  failed: ["Falló", "bad"],
  expired: ["Venció", ""],
};

export const FILTERS: Record<string, { label: string; statuses: string[] }> = {
  todos: { label: "Todos", statuses: Object.keys(STATUS) },
  enviados: { label: "Enviados", statuses: ["sent"] },
  cola: { label: "En cola", statuses: ["queued", "sending"] },
  fallidos: { label: "Fallidos", statuses: ["failed", "expired"] },
  otros: { label: "Sin campaña", statuses: ["ignored"] },
};
export const PAGE_SIZE = 25;

export function commentsPage(d: Shell & { rows: Recent[]; counts: Record<string, number>; filter: string; at: number }): Response {
  const count = (f: string) => FILTERS[f].statuses.reduce((n, s) => n + (d.counts[s] ?? 0), 0);
  const total = count(d.filter);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const link = (at: number) => `/admin/comentarios?ver=${d.filter}&pagina=${at}`;
  const rows = d.rows
    .map((r) => {
      const [label, tone] = STATUS[r.status] ?? [r.status, ""];
      return `<tr><td>${r.username ? `@${esc(r.username)}` : "Sin nombre"}</td><td>${esc(r.text)}</td><td class="muted">${esc(r.campaign ?? "Ninguna")}</td>
        <td><span class="badge ${tone}">${esc(label)}</span>${r.error ? `<p class="small muted">${esc(r.error)}</p>` : ""}</td><td class="muted nowrap">${ago(r.created_at, d.now)}</td></tr>`;
    })
    .join("");
  return layout(
    d,
    "/admin/comentarios",
    "Comentarios",
    `${head("Comentarios", "Los de los últimos 90 días y qué pasó con cada uno.")}
     <nav class="tabs" aria-label="Filtros">${Object.entries(FILTERS)
       .map(([k, f]) => `<a href="/admin/comentarios?ver=${k}"${k === d.filter ? ' aria-current="page"' : ""}>${f.label}<span>${number(count(k))}</span></a>`)
       .join("")}</nav>
     <section class="panel in">${
       rows
         ? `<table><thead><tr><th>Persona</th><th>Comentario</th><th>Campaña</th><th>Estado</th><th>Cuándo</th></tr></thead><tbody>${rows}</tbody></table>`
         : `<div class="empty">${icon("empty", 32)}<p>No hay comentarios acá</p><p class="muted">Aparecen cuando alguien comenta tus posts.</p></div>`
     }
     ${pages > 1 ? `<div class="pager">${d.at > 1 ? `<a href="${link(d.at - 1)}">Anterior</a>` : "<span></span>"}<span class="mono muted">${d.at} de ${pages}</span>${d.at < pages ? `<a href="${link(d.at + 1)}">Siguiente</a>` : "<span></span>"}</div>` : ""}</section>`,
  );
}

// ---------- Conexión ----------

export function connectionPage(d: Shell): Response {
  const { conn, settings: s } = d;
  const fact = (k: string, v: string) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
  const badge = (ok: boolean, yes: string, no: string) => `<span class="badge ${ok ? "brand-t" : "bad"}">${ok ? yes : no}</span>`;
  const held = Number(s.hold_until ?? 0) > d.now;
  return layout(
    d,
    "/admin/conexion",
    "Conexión",
    `${head("Conexión", "La cuenta de Instagram que manda los DMs.")}
     ${problems(d).map((p) => `<p class="note bad">${p}</p>`).join("")}
     <section class="panel pad in">${
       conn
         ? `<div class="head"><div><h2>@${esc(conn.username)}</h2><p>Conectada ${ago(Number(s.connected_at ?? d.now), d.now)}</p></div><a class="btn quiet" href="/auth/start">Volver a conectar</a></div>
            <dl class="facts">${fact("Página de Facebook", badge(Boolean(conn.page), "Compartida", "Falta"))}
            ${fact("Avisos de Meta", badge(!s.subscribe_error, "Activados", "Con error"))}
            ${fact("Último aviso", s.last_webhook ? ago(Number(s.last_webhook), d.now) : "Ninguno. Comentá un post desde otra cuenta para probar.")}
            ${fact("Envíos", badge(!held, "Funcionando", "En pausa"))}</dl>`
         : `<div class="empty">${icon("instagram", 32)}<p>Conectá tu Instagram</p><p class="muted">Vas a pasar por Facebook para dar el permiso. Elegí también la página vinculada.</p><a class="btn primary" href="/auth/start">Conectar Instagram</a></div>`
     }</section>`,
  );
}

// ---------- Páginas públicas ----------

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
  return page(...text[path]);
}
