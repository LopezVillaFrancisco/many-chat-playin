export interface Env {
  DB: D1Database;
  META_APP_ID: string;
  META_CONFIG_ID: string;
  IG_USERNAME: string;
  CONTACT_EMAIL: string;
  ADMIN_PASSWORD: string;
  META_APP_SECRET: string;
  META_VERIFY_TOKEN: string;
}

export type Settings = Record<string, string | undefined>;

export async function readSettings(db: D1Database): Promise<Settings> {
  const { results } = await db.prepare("SELECT key, value FROM settings").all<{ key: string; value: string }>();
  return Object.fromEntries(results.map((r) => [r.key, r.value]));
}

export const putSetting = (db: D1Database, key: string, value: string) =>
  db.prepare("INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(key, value);

export const dropSetting = (db: D1Database, key: string) => db.prepare("DELETE FROM settings WHERE key = ?1").bind(key);
