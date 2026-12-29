import assert from "node:assert/strict";
import { test } from "node:test";
import { BATCH, cleanUp, HOURLY_LIMIT, ingest, matches, pickCampaign, sendQueued, syncMissed, type Campaign } from "../src/comments.ts";
import type { NewComment } from "../src/meta.ts";
import { addCampaign, connected, fakeMeta, metaError } from "./helpers.ts";

const NOW = 1_800_000_000_000;
const MIN = 60_000;
const comment = (id: string, over: Partial<NewComment> = {}): NewComment => ({ comment_id: id, user_id: `u${id}`, username: "ana", media_id: "p1", text: "quiero la GUÍA!!", at: NOW, ...over });
const rows = (sql: any) => sql.prepare("SELECT * FROM comments ORDER BY comment_id").all() as any[];
const dms = (calls: any[]) => calls.filter((c) => c.path.endsWith("/messages"));

test("palabras clave: enteras, sin importar mayúsculas, acentos ni signos", () => {
  assert.ok(matches("guia, info", "Quiero la GUÍA!!"));
  assert.ok(matches("quiero info", "hola, QUIERO  info."));
  assert.ok(!matches("guia", "guias"));
  assert.ok(!matches(" , ", "hola"));
});

test("la campaña de un post gana sobre la general", () => {
  const c = (id: number, media_id: string | null) => ({ id, media_id, keywords: "info" }) as Campaign;
  assert.equal(pickCampaign([c(1, null), c(2, "p1")], { media_id: "p1", text: "info" })?.id, 2);
  assert.equal(pickCampaign([c(1, null), c(2, "p1")], { media_id: "p2", text: "info" })?.id, 1);
  assert.equal(pickCampaign([c(2, "p1")], { media_id: "p2", text: "info" }), null);
});

test("envía un DM con botón por la página y una respuesta pública", async () => {
  const { sql, db } = connected();
  addCampaign(sql);
  const calls = fakeMeta();
  await ingest(db, [comment("1"), comment("2", { text: "lindo!" })], NOW);
  assert.equal(await sendQueued(db, "https://bot.test", NOW), 1);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].path, "/77/messages");
  assert.equal(calls[0].token, "EAApage");
  assert.deepEqual(calls[0].body.recipient, { comment_id: "1" });
  assert.deepEqual(calls[0].body.message.attachment.payload.buttons, [{ type: "web_url", url: "https://bot.test/r/1", title: "Abrir" }]);
  assert.equal(calls[1].path, "/1/replies");
  assert.deepEqual(rows(sql).map((r) => r.status), ["sent", "ignored"]);
});

test("nunca manda dos DMs: aviso repetido, misma persona o ejecuciones simultáneas", async () => {
  const { sql, db } = connected();
  addCampaign(sql);
  const calls = fakeMeta();
  await ingest(db, [comment("1"), comment("1"), comment("2", { user_id: "u1" })], NOW);
  await Promise.all([sendQueued(db, "https://bot.test", NOW), sendQueued(db, "https://bot.test", NOW)]);
  await ingest(db, [comment("1"), comment("3", { user_id: "u1" })], NOW + MIN);
  await sendQueued(db, "https://bot.test", NOW + MIN);
  assert.equal(dms(calls).length, 1);
});

test("límite de Meta: pausa todo sin gastar intentos y después sigue", async () => {
  const { sql, db } = connected();
  addCampaign(sql);
  let blocked = true;
  const calls = fakeMeta(() => (blocked ? metaError(613) : undefined));
  await ingest(db, [comment("1"), comment("2")], NOW);
  await sendQueued(db, "https://bot.test", NOW);
  await sendQueued(db, "https://bot.test", NOW + MIN);
  assert.equal(calls.length, 1);
  assert.deepEqual(rows(sql).map((r) => [r.status, r.attempts]), [["queued", 0], ["queued", 0]]);
  blocked = false;
  await cleanUp(db, NOW + 16 * MIN);
  assert.equal(sql.prepare("SELECT COUNT(*) n FROM settings WHERE key LIKE 'hold%'").get()!.n, 0);
  assert.equal(await sendQueued(db, "https://bot.test", NOW + 16 * MIN), 2);
});

test("errores: reintenta los pasajeros, descarta los definitivos", async () => {
  const { sql, db } = connected();
  addCampaign(sql);
  fakeMeta((c) => (c.body.recipient.comment_id === "1" ? metaError(2, 0, 500) : c.body.recipient.comment_id === "2" ? metaError(100, 2534001) : metaError(551)));
  await ingest(db, [comment("1"), comment("2"), comment("3")], NOW);
  await sendQueued(db, "https://bot.test", NOW);
  assert.deepEqual(rows(sql).map((r) => [r.status, r.retry_at && (r.retry_at - NOW) / MIN]), [["queued", 2], ["queued", 60], ["failed", null]]);
});

test("si Meta rechaza el botón, manda el link escrito", async () => {
  const { sql, db } = connected();
  addCampaign(sql, { public_reply: null });
  const calls = fakeMeta((c) => (c.body.message.attachment ? metaError(100) : undefined));
  await ingest(db, [comment("1")], NOW);
  assert.equal(await sendQueued(db, "https://bot.test", NOW), 1);
  assert.equal(calls[1].body.message.text, "Acá va\n\nhttps://bot.test/r/1");
});

test("si falla la respuesta pública, el DM no se repite", async () => {
  const { sql, db } = connected();
  addCampaign(sql);
  const calls = fakeMeta((c) => (c.path.endsWith("/replies") ? metaError(2, 0, 500) : undefined));
  await ingest(db, [comment("1")], NOW);
  await sendQueued(db, "https://bot.test", NOW);
  await sendQueued(db, "https://bot.test", NOW + 60 * MIN);
  assert.equal(dms(calls).length, 1);
  assert.match(rows(sql)[0].error, /falló la respuesta pública/);
});

test("respeta el tope por hora y el tamaño de tanda", async () => {
  const { sql, db } = connected();
  addCampaign(sql, { public_reply: null });
  const old = sql.prepare("INSERT INTO comments (comment_id, user_id, text, status, sent_at, created_at) VALUES (?, ?, '', 'sent', ?, ?)");
  for (let i = 0; i < HOURLY_LIMIT - 20; i++) old.run(`v${i}`, `v${i}`, NOW - MIN, NOW - MIN);
  fakeMeta();
  await ingest(db, Array.from({ length: 40 }, (_, i) => comment(String(i))), NOW);
  assert.equal(await sendQueued(db, "https://bot.test", NOW), BATCH);
  assert.equal(await sendQueued(db, "https://bot.test", NOW), 20 - BATCH);
  assert.equal(await sendQueued(db, "https://bot.test", NOW), 0);
});

test("vence a los 7 días y no manda campañas pausadas", async () => {
  const { sql, db } = connected();
  addCampaign(sql);
  const calls = fakeMeta();
  await ingest(db, [comment("1", { at: NOW - 8 * 24 * 60 * MIN })], NOW);
  await sendQueued(db, "https://bot.test", NOW);
  await ingest(db, [comment("2")], NOW);
  sql.exec("UPDATE campaigns SET enabled = 0");
  await sendQueued(db, "https://bot.test", NOW);
  assert.equal(calls.length, 0);
  assert.deepEqual(rows(sql).map((r) => r.status), ["expired", "ignored"]);
});

test("un envío cortado a la mitad vuelve a la cola", async () => {
  const { sql, db } = connected();
  addCampaign(sql);
  fakeMeta();
  await ingest(db, [comment("1")], NOW);
  sql.exec(`UPDATE comments SET status = 'sending', claimed_at = ${NOW}`);
  assert.equal(await sendQueued(db, "https://bot.test", NOW + MIN), 0);
  assert.equal(await sendQueued(db, "https://bot.test", NOW + 6 * MIN), 1);
});

test("recupera comentarios perdidos, sin los viejos ni los propios", async () => {
  const { sql, db } = connected();
  addCampaign(sql, { media_id: "p1" });
  sql.prepare("UPDATE settings SET value = ? WHERE key = 'connected_at'").run(String(NOW - 5 * MIN));
  const at = (m: number) => new Date(NOW - m * MIN).toISOString();
  const calls = fakeMeta(() => [200, { data: [
    { id: "a", text: "info", timestamp: at(1), from: { id: "u1", username: "ana" } },
    { id: "b", text: "info", timestamp: at(2), from: { id: "900" } },
    { id: "c", text: "info", timestamp: at(6), from: { id: "u2" } },
  ] }]);
  assert.equal(await syncMissed(db, NOW), 1);
  assert.equal(await syncMissed(db, NOW + MIN), 0);
  assert.equal(calls.length, 1);
  assert.deepEqual(rows(sql).map((r) => [r.comment_id, r.status]), [["a", "queued"]]);
});
