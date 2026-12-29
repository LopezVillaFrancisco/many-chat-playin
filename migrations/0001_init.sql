CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE campaigns (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  keywords TEXT NOT NULL,          -- separadas por coma
  media_id TEXT,                   -- NULL = todos los posts
  dm_text TEXT NOT NULL,
  button_title TEXT NOT NULL,
  button_url TEXT NOT NULL,
  public_reply TEXT,               -- una variante por línea
  enabled INTEGER NOT NULL DEFAULT 1,
  clicks INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE comments (
  comment_id TEXT PRIMARY KEY,     -- un aviso repetido de Meta no se guarda dos veces
  user_id TEXT NOT NULL,
  username TEXT,
  media_id TEXT,
  text TEXT NOT NULL,
  campaign_id INTEGER,
  status TEXT NOT NULL,            -- queued | sending | sent | ignored | failed | expired
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER,
  claimed_at INTEGER,
  sent_at INTEGER,
  error TEXT,
  created_at INTEGER NOT NULL      -- cuándo comentó la persona
);

-- Un solo DM por persona y campaña, garantizado por la base aunque lleguen dos comentarios a la vez.
CREATE UNIQUE INDEX comments_one_dm ON comments (campaign_id, user_id)
  WHERE status IN ('queued', 'sending', 'sent');
CREATE INDEX comments_queue ON comments (status, retry_at);
CREATE INDEX comments_sent ON comments (sent_at);
CREATE INDEX comments_created ON comments (created_at);
