// Storage. Locally: a SQLite file (built into Node 22+). In production on Google Cloud:
// PostgreSQL (Cloud SQL) when DATABASE_URL is set. Same SQL for both ("?" placeholders).
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (
     id TEXT PRIMARY KEY, username TEXT NOT NULL, username_lower TEXT UNIQUE NOT NULL,
     pass_hash TEXT NOT NULL, created_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (
     token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS games (
     id TEXT PRIMARY KEY, name TEXT NOT NULL, host_id TEXT NOT NULL, status TEXT NOT NULL,
     settings TEXT NOT NULL, turn INTEGER NOT NULL DEFAULT 0, deadline BIGINT,
     secret TEXT NOT NULL, winner TEXT, created_at BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS seats (
     game_id TEXT NOT NULL, seat INTEGER NOT NULL, user_id TEXT, gov TEXT NOT NULL,
     country_name TEXT NOT NULL, is_bot INTEGER NOT NULL DEFAULT 0, paid INTEGER NOT NULL DEFAULT 0,
     PRIMARY KEY (game_id, seat))`,
  // Full game state after every turn (turn 0 = starting position) + what happened that turn
  `CREATE TABLE IF NOT EXISTS snapshots (
     game_id TEXT NOT NULL, turn INTEGER NOT NULL, state TEXT NOT NULL, report TEXT,
     created_at BIGINT NOT NULL, PRIMARY KEY (game_id, turn))`,
  // Every country's orders for every turn (humans and computer)
  `CREATE TABLE IF NOT EXISTS orders (
     game_id TEXT NOT NULL, turn INTEGER NOT NULL, country_id INTEGER NOT NULL, orders TEXT NOT NULL,
     ready INTEGER NOT NULL DEFAULT 0, submitted_at BIGINT NOT NULL,
     PRIMARY KEY (game_id, turn, country_id))`,
];

export async function openDb() {
  if (process.env.DATABASE_URL) {
    const pg = (await import('pg')).default;
    pg.types.setTypeParser(20, v => parseInt(v, 10)); // BIGINT -> number
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
    const conv = sql => { let i = 0; return sql.replace(/\?/g, () => '$' + (++i)); };
    const wrap = c => ({
      async run(sql, p = []) { const r = await c.query(conv(sql), p); return { changes: r.rowCount }; },
      async get(sql, p = []) { return (await c.query(conv(sql), p)).rows[0]; },
      async all(sql, p = []) { return (await c.query(conv(sql), p)).rows; },
    });
    const db = wrap(pool);
    db.tx = async fn => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const r = await fn(wrap(client));
        await client.query('COMMIT');
        return r;
      } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
    };
    for (const s of SCHEMA) await db.run(s);
    db.kind = 'postgres';
    return db;
  }

  const { DatabaseSync } = await import('node:sqlite');
  const file = process.env.SQLITE_FILE || path.join(process.cwd(), 'data', 'game.db');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const sdb = new DatabaseSync(file);
  sdb.exec('PRAGMA journal_mode=WAL');
  const db = {
    async run(sql, p = []) { const r = sdb.prepare(sql).run(...p); return { changes: Number(r.changes) }; },
    async get(sql, p = []) { return sdb.prepare(sql).get(...p); },
    async all(sql, p = []) { return sdb.prepare(sql).all(...p); },
  };
  // Transaction bodies must only await db calls (they resolve synchronously here).
  db.tx = async fn => {
    sdb.exec('BEGIN');
    try { const r = await fn(db); sdb.exec('COMMIT'); return r; } catch (e) { sdb.exec('ROLLBACK'); throw e; }
  };
  for (const s of SCHEMA) sdb.exec(s);
  db.kind = 'sqlite';
  return db;
}
