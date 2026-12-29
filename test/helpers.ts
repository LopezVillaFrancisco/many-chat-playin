import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { Env } from "../src/env.ts";

// La base D1 de Cloudflare es SQLite: acá se imita con el SQLite de Node y la misma migración.
export function fakeDb() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(readFileSync("migrations/0001_init.sql", "utf8"));
  const prepare = (q: string, args: unknown[] = []) => {
    const named = () => Object.fromEntries(args.map((a, i) => [`?${i + 1}`, a])) as Record<string, string>;
    const exec = () => {
      const st = sql.prepare(q);
      if (/^\s*SELECT/i.test(q)) return { results: args.length ? st.all(named()) : st.all(), meta: { changes: 0 } };
      const r = args.length ? st.run(named()) : st.run();
      return { results: [], meta: { changes: Number(r.changes) } };
    };
    return { bind: (...a: unknown[]) => prepare(q, a), run: async () => exec(), all: async () => exec(), first: async () => exec().results[0] ?? null, exec };
  };
  const db = {
    prepare,
    batch: async (list: { exec: () => unknown }[]) => {
      sql.exec("BEGIN");
      try {
        const out = list.map((x) => x.exec());
        sql.exec("COMMIT");
        return out;
      } catch (e) {
        sql.exec("ROLLBACK");
        throw e;
      }
    },
  };
  return { sql, db: db as unknown as D1Database };
}

export const env = (db: D1Database): Env => ({
  DB: db,
  META_APP_ID: "111",
  META_CONFIG_ID: "222",
  IG_USERNAME: "",
  CONTACT_EMAIL: "",
  ADMIN_PASSWORD: "una-clave-de-prueba-larga",
  META_APP_SECRET: "secreto",
  META_VERIFY_TOKEN: "verificar",
});

export function connected() {
  const f = fakeDb();
  const set = f.sql.prepare("INSERT INTO settings VALUES (?, ?)");
  for (const [k, v] of Object.entries({ ig_id: "900", ig_username: "yo", ig_token: "EAAtoken", page_id: "77", page_token: "EAApage", origin: "https://bot.test", connected_at: "1000" })) set.run(k, v);
  return f;
}

export function addCampaign(sql: DatabaseSync, over: Record<string, string | number | null> = {}) {
  const c = { name: "Guía", keywords: "guia, info", media_id: null, dm_text: "Acá va", button_title: "Abrir", button_url: "https://ejemplo.com/guia", public_reply: "Listo", enabled: 1, created_at: 0, ...over };
  const keys = Object.keys(c);
  sql.prepare(`INSERT INTO campaigns (${keys.join()}) VALUES (${keys.map(() => "?").join()})`).run(...Object.values(c));
}

export interface Call { method: string; path: string; token: string; body: any }

// Reemplaza la red: ninguna prueba sale a internet.
export function fakeMeta(answer: (c: Call) => [number, unknown] | undefined = () => undefined) {
  const calls: Call[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const c = { method: init.method ?? "GET", path: String(url).replace(/^https:\/\/graph\.facebook\.com\/v[\d.]+/, ""), token: new Headers(init.headers).get("Authorization")?.slice(7) ?? "", body: init.body ? JSON.parse(String(init.body)) : null };
    calls.push(c);
    const [status, body] = answer(c) ?? [200, { data: [], message_id: "m", id: "x", success: true }];
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
  return calls;
}
export const metaError = (code: number, sub = 0, status = 400): [number, unknown] => [status, { error: { message: `error ${code}`, code, error_subcode: sub } }];
