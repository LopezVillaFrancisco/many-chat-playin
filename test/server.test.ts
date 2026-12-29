import assert from "node:assert/strict";
import { test } from "node:test";
import { hmacHex } from "../src/crypto.ts";
import worker from "../src/index.ts";
import { addCampaign, connected, env, fakeDb, fakeMeta } from "./helpers.ts";

const O = "https://bot.test";
function app(db: D1Database, over = {}) {
  const waiting: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => waiting.push(p), passThroughOnException() {} } as unknown as ExecutionContext;
  const e = { ...env(db), ...over };
  const send = async (path: string, init: RequestInit = {}) => {
    const r = await worker.fetch(new Request(O + path, init) as any, e, ctx);
    await Promise.all(waiting.splice(0));
    return r;
  };
  const post = (path: string, data: Record<string, string>, headers: Record<string, string> = {}) => send(path, { method: "POST", body: new URLSearchParams(data), headers: { Origin: O, ...headers } });
  const login = async () => (await post("/login", { password: e.ADMIN_PASSWORD })).headers.get("Set-Cookie")!.split(";")[0];
  return { send, post, login, e };
}
const event = (value: object) => JSON.stringify({ object: "instagram", entry: [{ id: "900", time: Math.floor(Date.now() / 1000), changes: [{ field: "comments", value }] }] });
const good = { comment_id: "c1", text: "info", from: { id: "u1", username: "ana" }, media: { id: "p1" } };
const hook = async (a: ReturnType<typeof app>, body: string, secret = "secreto") => a.send("/webhook", { method: "POST", body, headers: { "X-Hub-Signature-256": `sha256=${await hmacHex(secret, body)}` } });

test("verificación del webhook", async () => {
  const a = app(connected().db);
  assert.equal(await (await a.send("/webhook?hub.mode=subscribe&hub.verify_token=verificar&hub.challenge=42")).text(), "42");
  assert.equal((await a.send("/webhook?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=42")).status, 403);
  assert.equal((await app(connected().db, { META_VERIFY_TOKEN: "" }).send("/webhook?hub.mode=subscribe&hub.verify_token=")).status, 403);
});

test("un aviso firmado manda el DM; uno falso no hace nada", async () => {
  const { sql, db } = connected();
  addCampaign(sql, { public_reply: null });
  const calls = fakeMeta();
  const a = app(db);
  assert.equal((await hook(a, event(good), "clave-falsa")).status, 401);
  assert.equal((await a.send("/webhook", { method: "POST", body: event(good) })).status, 401);
  assert.equal(calls.length, 0);
  assert.equal((await hook(a, event(good))).status, 200);
  assert.equal((await hook(a, event(good))).status, 200);
  assert.equal(calls.length, 1);
});

test("ignora comentarios propios y acepta el otro formato de aviso", async () => {
  const { sql, db } = connected();
  addCampaign(sql, { public_reply: null });
  const calls = fakeMeta();
  const a = app(db);
  await hook(a, event({ ...good, from: { id: "900" } }));
  await hook(a, event({ ...good, from: { id: "z", self_ig_scoped_id: "z" } }));
  assert.equal(calls.length, 0);
  await hook(a, JSON.stringify({ object: "instagram", entry: [{ id: "900", time: 1, field: "comments", value: { ...good, comment_id: undefined, id: "c9" } }] }));
  assert.equal(sql.prepare("SELECT comment_id FROM comments").get()!.comment_id, "c9");
});

test("el panel exige contraseña y rechaza formularios de otros sitios", async () => {
  const { sql, db } = connected();
  fakeMeta();
  const a = app(db);
  for (const p of ["/admin", "/admin/comentarios", "/admin/conexion", "/admin/campana", "/auth/start", "/auth/callback?code=x"]) assert.equal((await a.send(p)).headers.get("Location"), "/login");
  assert.equal((await a.post("/admin/save", { name: "x" })).headers.get("Location"), "/login");
  assert.equal((await a.post("/login", { password: "mal" })).status, 401);
  const Cookie = await a.login();
  assert.equal((await a.send("/admin", { headers: { Cookie } })).status, 200);
  assert.equal((await a.send("/admin", { headers: { Cookie: Cookie.replace(/=(\d+)\./, (_, t) => `=${Number(t) + 1}.`) } })).status, 303);
  assert.equal((await a.post("/admin/save", {}, { Cookie, Origin: "https://malo.test" })).status, 403);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM campaigns").get()!.n, 0);
  const weak = app(db, { ADMIN_PASSWORD: "" });
  assert.equal((await weak.post("/login", { password: "" })).status, 401);
});

test("crear, editar, pausar y borrar campañas; valida el link y escapa HTML", async () => {
  const { sql, db } = connected();
  fakeMeta();
  const a = app(db);
  const h = { Cookie: await a.login() };
  const c = { name: "<script>x</script>", keywords: "info", dm_text: "hola", button_title: "Ver", button_url: "https://a.com/x" };
  assert.equal((await a.post("/admin/save", { ...c, button_url: "javascript:alert(1)" }, h)).status, 400);
  assert.equal((await a.post("/admin/save", { ...c, keywords: "!!" }, h)).status, 400);
  await a.post("/admin/save", c, h);
  const html = await (await a.send("/admin", { headers: h })).text();
  assert.ok(!html.includes("<script>") && html.includes("&#60;script&#62;"));
  await a.post("/admin/save", { ...c, id: "1", name: "Nueva" }, h);
  await a.post("/admin/toggle", { id: "1" }, h);
  assert.deepEqual({ ...sql.prepare("SELECT name, enabled FROM campaigns").get() }, { name: "Nueva", enabled: 0 });
  await a.post("/admin/delete", { id: "1" }, h);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM campaigns").get()!.n, 0);
});

test("el link del botón redirige y cuenta el clic", async () => {
  const { sql, db } = connected();
  addCampaign(sql);
  const r = await app(db).send("/r/1");
  assert.equal(r.headers.get("Location"), "https://ejemplo.com/guia");
  assert.equal(sql.prepare("SELECT clicks FROM campaigns").get()!.clicks, 1);
  assert.equal((await app(db).send("/r/99")).status, 404);
});

test("conectar Instagram: guarda la cuenta, activa los avisos y exige el state", async () => {
  const { sql, db } = fakeDb();
  const calls = fakeMeta((c) => {
    if (c.path.startsWith("/oauth")) return [200, { access_token: "EAAnuevo" }];
    if (c.path.startsWith("/me/assigned_instagram")) return [200, { data: [{ id: "900", username: "yo" }] }];
    if (c.path.startsWith("/me/assigned_pages")) return [200, { data: [{ id: "77", access_token: "EAApage", instagram_business_account: { id: "900" } }] }];
  });
  const a = app(db);
  const session = await a.login();
  const start = await a.send("/auth/start", { headers: { Cookie: session } });
  const state = new URL(start.headers.get("Location")!).searchParams.get("state")!;
  assert.equal((await a.send("/auth/callback?code=x&state=otro-state-cualquiera", { headers: { Cookie: session } })).status, 400);
  assert.equal(calls.length, 0);
  const done = await a.send(`/auth/callback?code=x&state=${state}`, { headers: { Cookie: `${session}; ${start.headers.get("Set-Cookie")!.split(";")[0]}` } });
  assert.equal(done.headers.get("Location"), "/admin/conexion");
  const s = Object.fromEntries(sql.prepare("SELECT key, value FROM settings").all().map((r: any) => [r.key, r.value]));
  assert.deepEqual([s.ig_id, s.page_id, s.origin, s.subscribe_error], ["900", "77", O, ""]);
  assert.deepEqual(calls.slice(-2).map((c) => c.path), ["/111/subscriptions", "/900/subscribed_apps"]);
  assert.equal(calls.at(-2)!.body.callback_url, `${O}/webhook`);
});

test("comentarios: filtra, pagina y tolera parámetros raros", async () => {
  const { sql, db } = connected();
  const add = sql.prepare("INSERT INTO comments (comment_id, user_id, username, text, status, created_at) VALUES (?, ?, ?, ?, ?, ?)");
  for (let i = 0; i < 30; i++) add.run(`c${i}`, `u${i}`, `persona${i}`, "<b>hola</b>", i ? "sent" : "failed", i);
  const a = app(db);
  const h = { headers: { Cookie: await a.login() } };
  const get = async (q: string) => (await a.send(`/admin/comentarios${q}`, h)).text();
  const rows = (s: string) => s.split("<tr>").length - 2;
  assert.equal(rows(await get("")), 25);
  assert.equal(rows(await get("?pagina=2")), 5);
  assert.equal(rows(await get("?ver=fallidos")), 1);
  assert.equal(rows(await get("?ver=constructor&pagina=-3")), 25);
  assert.ok(!(await get("")).includes("<b>hola"));
});

test("editar: carga la campaña y vuelve al listado si no existe", async () => {
  const { sql, db } = connected();
  addCampaign(sql);
  fakeMeta();
  const a = app(db);
  const h = { headers: { Cookie: await a.login() } };
  assert.match(await (await a.send("/admin/campana?id=1", h)).text(), /value="guia, info"/);
  assert.equal((await a.send("/admin/campana?id=9", h)).headers.get("Location"), "/admin");
});
