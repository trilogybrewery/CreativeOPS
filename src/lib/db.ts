import { BREAKDOWN_SEED, PRE_SEED } from './config';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export type Row = Record<string, any>;

// Di Vercel disk aplikasi read-only, jadi data ditaruh di /tmp. Isinya TIDAK permanen:
// bisa hilang kapan saja dan tiap instance punya salinan sendiri. Hanya untuk demo.
export const DATA_DIR =
  process.env.DATA_DIR ||
  (process.env.VERCEL ? '/tmp/creative-ops' : path.join(/*turbopackIgnore: true*/ process.cwd(), 'data'));
export const FILES_DIR = path.join(/*turbopackIgnore: true*/ DATA_DIR, 'files');

const g = globalThis as unknown as { __coDb?: Database.Database };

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
  issue TEXT DEFAULT '', text TEXT DEFAULT '', at TEXT NOT NULL);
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
CREATE TABLE IF NOT EXISTS notes(period TEXT NOT NULL, k TEXT NOT NULL, v TEXT, PRIMARY KEY(period, k));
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

function seed(d: Database.Database) {
  const now = new Date().toISOString();
  const seedPath = path.join(/*turbopackIgnore: true*/ process.cwd(), 'seed', 'tracker-2026.json');
  const src: any = fs.existsSync(seedPath) ? JSON.parse(fs.readFileSync(seedPath, 'utf8')) : { types: {}, tasks: [] };

  // Production type resmi (durasi dalam jam).
  const insType = d.prepare('INSERT OR IGNORE INTO production_types(name, track, base_hours, rev_hours, sort) VALUES (?,?,?,?,?)');
  const defaults: Record<string, [string, number, number]> = Object.keys(src.types).length
    ? src.types
    : { 'Grafis Easy': ['Production', 1, 0.3], 'Video Easy': ['Craft', 3, 1] };
  Object.entries(defaults).forEach(([name, v], i) => insType.run(name, v[0], v[1], v[2], i));

  // Akun awal. Password awal sama untuk semua dan wajib diganti saat login pertama.
  const initial = process.env.INITIAL_PASSWORD || 'trilogy-2026';
  const insUser = d.prepare(
    'INSERT INTO users(username, name, role, division, job, pass, must_change, active, producer, created_at) VALUES (?,?,?,?,?,?,1,?,?,?)'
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
  for (const p of people) {
    const r = insUser.run(p[0], p[1], p[2], p[3], p[4], hashPassword(initial), p[5], p[6], now);
    ids[p[1].toLowerCase()] = Number(r.lastInsertRowid);
  }

  // Histori dari TRACKER_CREATIVE_2026.
  const insTicket = d.prepare(`INSERT INTO tickets(title, brief, division, project, type, type_raw, qty, actual_qty, priority, deadline,
    stage, done, pic_id, created_at, done_at, stage_at, imported) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)`);
  const divMap: Record<string, string> = { Digital: 'Digital Marketing' };
  for (const t of src.tasks as any[]) {
    const brief = String(t.brief || '');
    const firstLine = brief.split('\n').map((s: string) => s.trim()).filter(Boolean)[0] || t.typeRaw || 'Tanpa judul';
    const title = firstLine.length > 90 ? firstLine.slice(0, 89) + '…' : firstLine;
    // Semua histori tracker dianggap sudah selesai (dikonfirmasi tim, 26 Nov 2026).
    // Ticket yang belum ditandai "Selesai" di tracker memakai deadline-nya sebagai tanggal selesai.
    const done = 1;
    const created = (t.active || t.deadline || now.slice(0, 10)) + 'T10:00:00';
    insTicket.run(
      title, brief, divMap[t.div] || t.div || 'Brand', t.project || '', t.type || '', t.typeRaw || '',
      t.qty || 0, t.actual ?? t.qty ?? null, t.prio || '', t.deadline || '', done ? 8 : t.stage, done,
      ids[String(t.pic || '').toLowerCase()] || null, created,
      done ? (t.done || t.deadline || now.slice(0, 10)) : null, created
    );
  }
}

/*
 * Penutupan massal satu kali (26 Nov 2026): semua ticket yang masih terbuka sebenarnya
 * sudah selesai. Berlaku untuk database yang sudah ada (misalnya di NAS); ditandai di
 * tabel settings supaya hanya jalan sekali dan tidak menutup ticket baru setelahnya.
 */
function closeAllOnce(d: Database.Database) {
  const key = 'migr_close_all_20261126';
  if (d.prepare('SELECT 1 FROM settings WHERE k = ?').get(key)) return;
  const now = new Date().toISOString();
  d.transaction(() => {
    const open = d.prepare('SELECT id, deadline, qty, actual_qty FROM tickets WHERE done = 0').all() as Row[];
    const up = d.prepare('UPDATE tickets SET done = 1, stage = 8, done_at = ?, actual_qty = ?, stage_due = NULL WHERE id = ?');
    const ev = d.prepare("INSERT INTO events(ticket_id, user_id, kind, text, at) VALUES (?, NULL, 'done', 'Ditutup massal: sudah selesai', ?)");
    for (const t of open) {
      const doneAt = t.deadline && t.deadline < now.slice(0, 10) ? `${t.deadline}T10:00:00` : now;
      up.run(doneAt, t.actual_qty ?? t.qty, t.id);
      ev.run(t.id, now);
    }
    d.prepare('UPDATE stage_log SET left_at = ?, forward = 1 WHERE left_at IS NULL').run(now);
    d.prepare('INSERT INTO settings(k, v) VALUES (?, ?)').run(key, String(open.length));
  })();
}

/*
 * Update durasi production type (2 Des 2026) ke tabel terbaru dari tim: durasi produksi
 * dalam menit dan revisi per round. Diambil dari seed/tracker-2026.json, jalan sekali.
 */
function updateTypesOnce(d: Database.Database) {
  const key = 'migr_types_20261202';
  if (d.prepare('SELECT 1 FROM settings WHERE k = ?').get(key)) return;
  const seedPath = path.join(/*turbopackIgnore: true*/ process.cwd(), 'seed', 'tracker-2026.json');
  if (!fs.existsSync(seedPath)) return;
  const types: Record<string, [string, number, number]> = JSON.parse(fs.readFileSync(seedPath, 'utf8')).types || {};
  const up = d.prepare(`INSERT INTO production_types(name, track, base_hours, rev_hours, sort) VALUES (?,?,?,?,?)
    ON CONFLICT(name) DO UPDATE SET track = excluded.track, base_hours = excluded.base_hours, rev_hours = excluded.rev_hours, sort = excluded.sort`);
  d.transaction(() => {
    Object.entries(types).forEach(([name, v], i) => up.run(name, v[0], v[1], v[2], i));
    d.prepare('INSERT INTO settings(k, v) VALUES (?, ?)').run(key, String(Object.keys(types).length));
  })();
}

/* Koreksi 3 Des 2026: Production Shot Easy 240 menit (4 jam), revisi 2 jam. Hanya baris ini, jalan sekali. */
function fixProductionShotEasyOnce(d: Database.Database) {
  const key = 'migr_type_pse_20261203';
  if (d.prepare('SELECT 1 FROM settings WHERE k = ?').get(key)) return;
  d.transaction(() => {
    d.prepare("UPDATE production_types SET base_hours = 4, rev_hours = 2 WHERE name = 'Production Shot Easy'").run();
    d.prepare("INSERT INTO settings(k, v) VALUES (?, '1')").run(key);
  })();
}

/* Rincian tahap produksi (3 Des 2026): isi awal dari BREAKDOWN_SEED, jalan sekali. */
function seedBreakdownOnce(d: Database.Database) {
  const key = 'migr_breakdown_20261203';
  if (d.prepare('SELECT 1 FROM settings WHERE k = ?').get(key)) return;
  const ins = d.prepare('INSERT INTO production_breakdown(category, sort, stage, easy_min, hard_min) VALUES (?,?,?,?,?)');
  d.transaction(() => {
    for (const [cat, rows] of Object.entries(BREAKDOWN_SEED)) rows.forEach((r, i) => ins.run(cat, i, r[0], r[1], r[2]));
    d.prepare("INSERT INTO settings(k, v) VALUES (?, '1')").run(key);
  })();
}

/* Rincian tahap pra-produksi 01–04 (3 Des 2026): isi awal dari PRE_SEED, jalan sekali. */
function seedPreOnce(d: Database.Database) {
  const key = 'migr_pre_breakdown_20261203';
  if (d.prepare('SELECT 1 FROM settings WHERE k = ?').get(key)) return;
  const ins = d.prepare('INSERT INTO production_breakdown(category, sort, stage, easy_min, hard_min) VALUES (?,?,?,?,?)');
  d.transaction(() => {
    for (const [cat, rows] of Object.entries(PRE_SEED)) rows.forEach((r, i) => ins.run(cat, i, r[0], r[1], r[2]));
    d.prepare("INSERT INTO settings(k, v) VALUES (?, '1')").run(key);
  })();
}

export function db(): Database.Database {
  if (g.__coDb) return g.__coDb;
  fs.mkdirSync(FILES_DIR, { recursive: true });
  const d = new Database(path.join(/*turbopackIgnore: true*/ DATA_DIR, 'creative-ops.db'));
  d.pragma('journal_mode = WAL');
  d.pragma('foreign_keys = ON');
  d.exec(SCHEMA);
  // Kolom tambahan untuk database lama.
  const cols = (d.prepare('PRAGMA table_info(events)').all() as Row[]).map((c) => c.name);
  if (!cols.includes('reply_to')) d.exec('ALTER TABLE events ADD COLUMN reply_to INTEGER');
  const n = d.prepare('SELECT COUNT(*) AS n FROM users').get() as Row;
  if (!n.n) d.transaction(() => seed(d))();
  closeAllOnce(d);
  updateTypesOnce(d);
  fixProductionShotEasyOnce(d);
  seedBreakdownOnce(d);
  seedPreOnce(d);
  g.__coDb = d;
  return d;
}

export function getSetting(k: string): string | null {
  const r = db().prepare('SELECT v FROM settings WHERE k = ?').get(k) as Row | undefined;
  return r ? r.v : null;
}
export function setSetting(k: string, v: string) {
  db().prepare('INSERT INTO settings(k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v);
}
