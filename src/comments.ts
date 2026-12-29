// De comentario a DM: guardar, elegir campaña, encolar, enviar y reintentar.
import { dropSetting, putSetting, readSettings } from "./env.ts";
import { commentsSince, connectionOf, MetaError, recentMedia, replyPublicly, sendPrivateReply, type NewComment } from "./meta.ts";

export interface Campaign {
  id: number;
  name: string;
  keywords: string;
  media_id: string | null;
  dm_text: string;
  button_title: string;
  button_url: string;
  public_reply: string | null;
  enabled: number;
  clicks: number;
  created_at: number;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const HOURLY_LIMIT = 700; // Meta permite 750 respuestas privadas por hora: queda margen
export const BATCH = 15; // por ejecución, para entrar en los topes del plan gratis de Cloudflare
const REPLY_WINDOW = 7 * DAY;
const MAX_ATTEMPTS = 10;
const KEEP = 90 * DAY;
const SYNC_EVERY = 3 * MIN;
const SYNC_POSTS = 10;

// Sin mayúsculas, acentos ni signos, y con espacios alrededor para comparar palabras enteras.
const words = (s: string) =>
  ` ${s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

export const matches = (keywords: string, text: string) =>
  keywords.split(",").some((k) => words(k).trim() !== "" && words(text).includes(words(k)));

// Las campañas de un post puntual ganan sobre las de "todos los posts".
export const pickCampaign = (all: Campaign[], c: { media_id: string | null; text: string }) => {
  const hits = all.filter((x) => (x.media_id === null || x.media_id === c.media_id) && matches(x.keywords, c.text));
  return hits.find((x) => x.media_id !== null) ?? hits[0] ?? null;
};

// Guarda los comentarios nuevos. Los repetidos (mismo comentario, o misma persona y campaña) los descarta la base.
export async function ingest(db: D1Database, list: NewComment[], now: number): Promise<number> {
  if (!list.length) return 0;
  const { results: campaigns } = await db.prepare("SELECT * FROM campaigns WHERE enabled = 1 ORDER BY id").all<Campaign>();
  const rows = list.map((c) => {
    const campaign = pickCampaign(campaigns, c);
    return { ...c, campaign: campaign?.id ?? null, status: campaign ? "queued" : "ignored" };
  });
  const r = await db
    .prepare(
      `INSERT OR IGNORE INTO comments (comment_id, user_id, username, media_id, text, campaign_id, status, retry_at, created_at)
       SELECT value ->> 'comment_id', value ->> 'user_id', value ->> 'username', value ->> 'media_id', value ->> 'text',
              value ->> 'campaign', value ->> 'status', ?2, value ->> 'at'
       FROM json_each(?1)`,
    )
    .bind(JSON.stringify(rows), now)
    .run();
  return r.meta.changes;
}

// Topes de uso de Meta: todo envío espera. 368 = bloqueo temporal por políticas; 190 = hay que volver a conectar.
const RATE = new Set([4, 17, 32, 613, 80002, 80006]);
const PRIVATE_REPLY_LIMIT = 2534040;
const TOO_MANY_NEW_CHATS = 2534001;
const ALREADY_REPLIED = 2534023;

function plan(e: MetaError): { retry: boolean; wait?: number; hold?: number } {
  if (e.code === 190) return { retry: true, hold: HOUR };
  if (e.code === 368) return { retry: true, hold: DAY };
  if (RATE.has(e.code) || e.subcode === PRIVATE_REPLY_LIMIT) return { retry: true, hold: 15 * MIN };
  if (e.subcode === TOO_MANY_NEW_CHATS) return { retry: true, wait: HOUR };
  return { retry: e.status === 0 || e.status >= 500 || e.code === 1 || e.code === 2 };
}

type Job = Campaign & { comment_id: string; attempts: number; commented_at: number };

export async function sendQueued(db: D1Database, origin: string, now: number): Promise<number> {
  const s = await readSettings(db);
  const conn = connectionOf(s);
  if (!conn || Number(s.hold_until ?? 0) > now) return 0;

  const [, , , counted, queue] = await db.batch<Record<string, unknown>>([
    // Un envío cortado a la mitad vuelve a la cola: Meta acepta uno solo por comentario, así que no se duplica.
    db.prepare("UPDATE comments SET status = 'queued', retry_at = ?1 WHERE status = 'sending' AND claimed_at < ?2").bind(now, now - 5 * MIN),
    db.prepare("UPDATE comments SET status = 'expired' WHERE status = 'queued' AND created_at < ?1").bind(now - REPLY_WINDOW),
    // Campaña pausada o borrada: lo pendiente no se manda.
    db.prepare("UPDATE comments SET status = 'ignored' WHERE status = 'queued' AND campaign_id NOT IN (SELECT id FROM campaigns WHERE enabled = 1)"),
    db.prepare("SELECT COUNT(*) n FROM comments WHERE sent_at > ?1").bind(now - HOUR),
    db
      .prepare(
        `SELECT g.*, c.comment_id, c.attempts, c.created_at commented_at FROM comments c JOIN campaigns g ON g.id = c.campaign_id
         WHERE c.status = 'queued' AND c.retry_at <= ?1 ORDER BY c.created_at LIMIT ?2`,
      )
      .bind(now, BATCH),
  ]);
  const room = HOURLY_LIMIT - Number(counted.results[0].n);
  let sent = 0;
  for (const job of (queue.results as unknown as Job[]).slice(0, Math.max(0, room))) {
    // Solo una ejecución se queda con cada comentario.
    const claim = await db.prepare("UPDATE comments SET status = 'sending', claimed_at = ?2 WHERE comment_id = ?1 AND status = 'queued'").bind(job.comment_id, now).run();
    if (!claim.meta.changes) continue;
    let note: string | null = null;
    try {
      await sendPrivateReply(conn, job.comment_id, { text: job.dm_text, buttonTitle: job.button_title, buttonUrl: `${origin}/r/${job.id}` });
    } catch (err) {
      const e = err instanceof MetaError ? err : new MetaError(String(err));
      if (e.subcode === ALREADY_REPLIED) {
        note = "Este comentario ya tenía su DM";
      } else {
        const p = plan(e);
        const attempts = job.attempts + (p.hold ? 0 : 1); // una pausa general no le gasta intentos al comentario
        const again = p.retry && attempts < MAX_ATTEMPTS;
        const wait = p.hold ?? p.wait ?? Math.min(HOUR, 2 ** attempts * MIN);
        const detail = `${e.message}${e.code ? ` (código ${e.code}${e.subcode ? `/${e.subcode}` : ""})` : ""}`;
        const save = [
          db
            .prepare("UPDATE comments SET status = ?2, attempts = ?3, retry_at = ?4, error = ?5 WHERE comment_id = ?1")
            .bind(job.comment_id, again ? "queued" : "failed", attempts, again ? now + wait : null, detail),
        ];
        if (p.hold) save.push(putSetting(db, "hold_until", String(now + p.hold)), putSetting(db, "hold_reason", detail));
        await db.batch(save);
        if (p.hold) break;
        continue;
      }
    }
    // El DM ya salió: se anota antes de la respuesta pública, que si falla no repite nada.
    await db.prepare("UPDATE comments SET status = 'sent', sent_at = ?2, error = ?3 WHERE comment_id = ?1").bind(job.comment_id, now, note).run();
    sent++;
    const options = (job.public_reply ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
    if (options.length && !note) {
      await replyPublicly(conn, job.comment_id, options[Math.floor(Math.random() * options.length)]).catch((e) =>
        db.prepare("UPDATE comments SET error = ?2 WHERE comment_id = ?1").bind(job.comment_id, `DM enviado, falló la respuesta pública: ${e.message}`).run(),
      );
    }
  }
  return sent;
}

// Cada 3 minutos relee los comentarios recientes, por si Meta no avisó de alguno.
export async function syncMissed(db: D1Database, now: number): Promise<number> {
  const s = await readSettings(db);
  const conn = connectionOf(s);
  const last = Number(s.sync_at ?? 0);
  if (!conn || Number(s.hold_until ?? 0) > now || now - last < SYNC_EVERY) return 0;
  const { results } = await db.prepare("SELECT media_id FROM campaigns WHERE enabled = 1 ORDER BY id DESC").all<{ media_id: string | null }>();
  const posts = new Set(results.flatMap((r) => r.media_id ?? []));
  if (results.some((r) => r.media_id === null)) for (const m of await recentMedia(conn, SYNC_POSTS)) posts.add(m.id);
  // La primera vez arranca desde que se conectó la cuenta: nunca escribe por comentarios anteriores.
  const since = Math.max(Number(s.connected_at ?? now), (last || now) - 10 * MIN);
  const found: NewComment[] = [];
  for (const id of [...posts].slice(0, SYNC_POSTS)) found.push(...(await commentsSince(conn, id, since)));
  const added = await ingest(db, found, now);
  await putSetting(db, "sync_at", String(now)).run(); // solo si todo salió bien: si no, el próximo minuto lo reintenta
  return added;
}

export async function cleanUp(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM comments WHERE created_at < ?1").bind(now - KEEP),
    db.prepare("DELETE FROM settings WHERE key IN ('hold_until', 'hold_reason') AND (SELECT CAST(value AS INTEGER) FROM settings WHERE key = 'hold_until') < ?1").bind(now),
  ]);
}

export const clearHold = (db: D1Database) => [dropSetting(db, "hold_until"), dropSetting(db, "hold_reason")];
