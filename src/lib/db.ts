import { getCloudflareContext } from '@opennextjs/cloudflare';
import crypto from 'node:crypto';
import { BREAKDOWN_SEED, PRE_SEED } from './config';

/*
 * Lapisan database untuk Cloudflare: data di D1 (SQLite), file di R2.
 * Semua query async. Dipakai lewat get / all / run / batch di bawah.
 */
export type Row = Record<string, any>;
type Bind = string | number | null | undefined | boolean;

function env() {
  return getCloudflareContext().env as unknown as { DB: D1Database; FILES: R2Bucket };
}
/** Bucket R2 tempat file ticket disimpan. */
export function bucket(): R2Bucket {
  return env().FILES;
}
/** Jalankan pekerjaan setelah respons terkirim (misalnya kirim push) tanpa diputus oleh Workers. */
export function later(p: Promise<unknown>) {
  const safe = p.catch((e) => console.error('[later]', e));
  try {
    getCloudflareContext().ctx.waitUntil(safe);
  } catch {}
}

const SCHEMA_VERSION = '1';
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
  role TEXT NOT NULL, division TEXT DEFAULT '', job TEXT DEFAULT '',
  pass TEXT NOT NULL, must_change INTEGER DEFAULT 1, active INTEGER DEFAULT 1,
  producer INTEGER DEFAULT 0, created_at TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS production_types(name TEXT PRIMARY KEY, track TEXT, base_hours REAL, rev_hours REAL, sort INTEGER);
CREATE TABLE IF NOT EXISTS tickets(
  id INTEGER PRIMARY KEY, title TEXT NOT NULL, brief TEXT DEFAULT '', creative_brief TEXT DEFAULT '',
  division TEXT DEFAULT '', requester_id INTEGER, project TEXT DEFAULT '', type TEXT DEFAULT '', type_raw TEXT DEFAULT '',
  qty REAL DEFAULT 1, actual_qty REAL, priority TEXT DEFAULT '', deadline TEXT DEFAULT '',
  stage INTEGER NOT NULL DEFAULT 1, done INTEGER DEFAULT 0, pic_id INTEGER,
  cycle TEXT, urgent TEXT DEFAULT '', returned INTEGER DEFAULT 0, return_reason TEXT DEFAULT '',
  stage_due TEXT, stage_at TEXT, rev_count INTEGER DEFAULT 0,
  approve_cd_at TEXT, approve_brand_at TEXT, approve_brand_by INTEGER, publish_date TEXT DEFAULT '',
  created_at TEXT, done_at TEXT, imported INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS tickets_stage ON tickets(stage, done);
CREATE INDEX IF NOT EXISTS tickets_pic ON tickets(pic_id);
CREATE INDEX IF NOT EXISTS tickets_deadline ON tickets(deadline);
CREATE TABLE IF NOT EXISTS stage_log(
  id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL, stage INTEGER NOT NULL,
  entered_at TEXT NOT NULL, due_at TEXT, left_at TEXT, forward INTEGER);
CREATE INDEX IF NOT EXISTS stage_log_ticket ON stage_log(ticket_id);
CREATE TABLE IF NOT EXISTS events(
  id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL, user_id INTEGER, kind TEXT NOT NULL,
  issue TEXT DEFAULT '', text TEXT DEFAULT '', at TEXT NOT NULL, reply_to INTEGER);
CREATE INDEX IF NOT EXISTS events_ticket ON events(ticket_id);
CREATE TABLE IF NOT EXISTS files(
  id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL, category TEXT NOT NULL, name TEXT NOT NULL,
  path TEXT, url TEXT, size INTEGER DEFAULT 0, mime TEXT DEFAULT '', round INTEGER DEFAULT 1,
  user_id INTEGER, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS files_ticket ON files(ticket_id);
CREATE TABLE IF NOT EXISTS notifications(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, ticket_id INTEGER, text TEXT NOT NULL,
  at TEXT NOT NULL, read_at TEXT, dedupe TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS notif_dedupe ON notifications(user_id, dedupe) WHERE dedupe IS NOT NULL;
CREATE INDEX IF NOT EXISTS notif_user ON notifications(user_id, read_at);
CREATE TABLE IF NOT EXISTS push_subs(endpoint TEXT PRIMARY KEY, user_id INTEGER NOT NULL, data TEXT NOT NULL, at TEXT);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS production_breakdown(
  id INTEGER PRIMARY KEY, category TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, stage TEXT NOT NULL,
  easy_min REAL NOT NULL DEFAULT 0, hard_min REAL NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS notes(period TEXT NOT NULL, k TEXT NOT NULL, v TEXT, PRIMARY KEY(period, k))
`;

export function hashPassword(pw: string) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
export function verifyPassword(pw: string, stored: string) {
  const [salt, hash] = (stored || '').split(':');
  if (!salt || !hash) return false;
  const test = crypto.scryptSync(pw, salt, 64);
  const ref = Buffer.from(hash, 'hex');
  return test.length === ref.length && crypto.timingSafeEqual(test, ref);
}

/** Isi awal database: production type, akun, histori tracker 2026, dan rincian tahap. */
async function seedStatements(d: D1Database): Promise<D1PreparedStatement[]> {
  const now = new Date().toISOString();
  const src: any = (await import('../../seed/tracker-2026.json')).default;
  const out: D1PreparedStatement[] = [];
  // Baris pertama gagal kalau instance lain sudah mengisi, sehingga seluruh batch dibatalkan.
  out.push(d.prepare("INSERT INTO settings(k, v) VALUES ('seeded', ?)").bind(now));

  const insType = d.prepare('INSERT OR IGNORE INTO production_types(name, track, base_hours, rev_hours, sort) VALUES (?,?,?,?,?)');
  Object.entries(src.types as Record<string, [string, number, number]>).forEach(([name, v], i) => out.push(insType.bind(name, v[0], v[1], v[2], i)));

  // Akun awal. Password awal sama untuk semua dan wajib diganti saat login pertama.
  const pass = hashPassword(process.env.INITIAL_PASSWORD || 'trilogy-2026');
  const insUser = d.prepare(
    'INSERT INTO users(id, username, name, role, division, job, pass, must_change, active, producer, created_at) VALUES (?,?,?,?,?,?,?,1,?,?,?)'
  );
  const people: [string, string, string, string, string, number, number][] = [
    ['admin', 'Admin', 'admin', '', 'Admin sistem', 1, 0],
    ['dewa', 'Dewa', 'cd', '', 'Creative Director', 1, 0],
    ['david', 'David', 'ad', '', 'Art Director', 1, 1],
    ['ilham', 'Ilham', 'production', '', 'Multimedia Designer', 1, 1],
    ['ryan', 'Ryan', 'production', '', 'Desainer grafis', 1, 1],
    ['riziq', 'Riziq', 'production', '', 'Multimedia Designer', 1, 1],
    ['deny', 'Deny', 'production', '', 'Editor video & 3D (nonaktif)', 0, 1],
    ['brand', 'Requester Brand', 'requester', 'Brand', 'Brand', 1, 0],
    ['sales', 'Requester Sales', 'requester', 'Sales', 'Sales', 1, 0],
    ['digital', 'Requester Digital', 'requester', 'Digital Marketing', 'Digital Marketing', 1, 0],
    ['bod', 'BOD', 'viewer', '', 'Hanya lihat', 1, 0],
  ];
  const ids: Record<string, number> = {};
  people.forEach((p, i) => {
    ids[p[1].toLowerCase()] = i + 1;
    out.push(insUser.bind(i + 1, p[0], p[1], p[2], p[3], p[4], pass, p[5], p[6], now));
  });

  // Histori dari TRACKER_CREATIVE_2026. Semua dianggap sudah selesai (dikonfirmasi tim, 26 Nov 2026).
  const insTicket = d.prepare(`INSERT INTO tickets(title, brief, division, project, type, type_raw, qty, actual_qty, priority, deadline,
    stage, done, pic_id, created_at, done_at, stage_at, imported) VALUES (?,?,?,?,?,?,?,?,?,?,8,1,?,?,?,?,1)`);
  const divMap: Record<string, string> = { Digital: 'Digital Marketing' };
  for (const t of src.tasks as any[]) {
    const brief = String(t.brief || '');
    const firstLine = brief.split('\n').map((s: string) => s.trim()).filter(Boolean)[0] || t.typeRaw || 'Tanpa judul';
    const title = firstLine.length > 90 ? firstLine.slice(0, 89) + '…' : firstLine;
    const created = (t.active || t.deadline || now.slice(0, 10)) + 'T10:00:00';
    out.push(
      insTicket.bind(
        title, brief, divMap[t.div] || t.div || 'Brand', t.project || '', t.type || '', t.typeRaw || '',
        t.qty || 0, t.actual ?? t.qty ?? null, t.prio || '', t.deadline || '',
        ids[String(t.pic || '').toLowerCase()] || null, created, t.done || t.deadline || now.slice(0, 10), created
      )
    );
  }

  const insBd = d.prepare('INSERT INTO production_breakdown(category, sort, stage, easy_min, hard_min) VALUES (?,?,?,?,?)');
  for (const seed of [BREAKDOWN_SEED, PRE_SEED]) {
    for (const [cat, rows] of Object.entries(seed)) rows.forEach((r, i) => out.push(insBd.bind(cat, i, r[0], r[1], r[2])));
  }
  return out;
}

async function init(d: D1Database) {
  let version: string | null = null;
  try {
    version = await d.prepare("SELECT v FROM settings WHERE k = 'schema'").first<string>('v');
  } catch {}
  if (version === SCHEMA_VERSION) return;
  await d.batch(SCHEMA.split(';').map((s) => s.trim()).filter(Boolean).map((s) => d.prepare(s)));
  const seeded = await d.prepare("SELECT 1 AS x FROM settings WHERE k = 'seeded'").first();
  if (!seeded) {
    try {
      await d.batch(await seedStatements(d));
    } catch (e) {
      // Instance lain sudah mengisi lebih dulu: aman diabaikan. Selain itu, lempar.
      if (!(await d.prepare("SELECT 1 AS x FROM settings WHERE k = 'seeded'").first())) throw e;
    }
  }
  await d.prepare("INSERT INTO settings(k, v) VALUES ('schema', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(SCHEMA_VERSION).run();
}

const g = globalThis as unknown as { __coReady?: Promise<void> };
/** Database siap pakai. Skema dan data awal dipasang sekali; setelah itu hanya satu cek ringan per instance. */
async function conn(): Promise<D1Database> {
  const d = env().DB;
  if (!g.__coReady) {
    g.__coReady = init(d).catch((e) => {
      g.__coReady = undefined;
      throw e;
    });
  }
  await g.__coReady;
  return d;
}
const clean = (p: Bind[]) => p.map((x) => (x === undefined ? null : x));

export async function get(sql: string, ...p: Bind[]): Promise<Row | undefined> {
  const r = await (await conn()).prepare(sql).bind(...clean(p)).first<Row>();
  return r ?? undefined;
}
export async function all(sql: string, ...p: Bind[]): Promise<Row[]> {
  return ((await (await conn()).prepare(sql).bind(...clean(p)).all<Row>()).results || []) as Row[];
}
export async function run(sql: string, ...p: Bind[]): Promise<{ changes: number; lastInsertRowid: number }> {
  const r = await (await conn()).prepare(sql).bind(...clean(p)).run();
  return { changes: Number(r.meta.changes) || 0, lastInsertRowid: Number(r.meta.last_row_id) || 0 };
}
/** Beberapa perintah tulis sekaligus, atomik (semua jadi atau semua batal). */
export async function batch(list: [string, ...Bind[]][]) {
  if (!list.length) return;
  const d = await conn();
  await d.batch(list.map(([sql, ...p]) => d.prepare(sql).bind(...clean(p))));
}

export async function getSetting(k: string): Promise<string | null> {
  const r = await get('SELECT v FROM settings WHERE k = ?', k);
  return r ? r.v : null;
}
export async function setSetting(k: string, v: string) {
  await run('INSERT INTO settings(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v);
}
