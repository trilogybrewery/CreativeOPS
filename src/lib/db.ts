import { getCloudflareContext } from '@opennextjs/cloudflare';
import nodeCrypto from 'node:crypto';
import { BREAKDOWN_SEED, PRE_SEED, SLA } from './config';
import { atWib } from './time';

/*
 * Lapisan database untuk Cloudflare: data di D1 (SQLite), file di R2.
 * Semua query async. Dipakai lewat get / all / run / batch di bawah.
 */
export type Row = Record<string, any>;
type Bind = string | number | null | undefined | boolean;

export function env() {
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

const SCHEMA_VERSION = '12';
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
  created_at TEXT, done_at TEXT, imported INTEGER DEFAULT 0, actual_hours REAL);
CREATE INDEX IF NOT EXISTS tickets_stage ON tickets(stage, done);
CREATE INDEX IF NOT EXISTS tickets_pic ON tickets(pic_id);
CREATE INDEX IF NOT EXISTS tickets_deadline ON tickets(deadline);
CREATE INDEX IF NOT EXISTS tickets_done ON tickets(done, stage);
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
  at TEXT NOT NULL, read_at TEXT, dedupe TEXT, pushed INTEGER NOT NULL DEFAULT 1);
CREATE UNIQUE INDEX IF NOT EXISTS notif_dedupe ON notifications(user_id, dedupe) WHERE dedupe IS NOT NULL;
CREATE INDEX IF NOT EXISTS notif_user ON notifications(user_id, read_at);
CREATE TABLE IF NOT EXISTS push_subs(endpoint TEXT PRIMARY KEY, user_id INTEGER NOT NULL, data TEXT NOT NULL, at TEXT);
CREATE TABLE IF NOT EXISTS settings(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS production_breakdown(
  id INTEGER PRIMARY KEY, category TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0, stage TEXT NOT NULL,
  easy_min REAL NOT NULL DEFAULT 0, hard_min REAL NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS notes(period TEXT NOT NULL, k TEXT NOT NULL, v TEXT, PRIMARY KEY(period, k))
`;

/*
 * Password di-hash dengan PBKDF2-SHA256 (WebCrypto). Jumlah iterasinya sengaja 50.000 supaya
 * muat di batas CPU 10 ms Cloudflare free plan; naikkan PBKDF2_ITER kalau pindah ke Workers Paid.
 * Format: pbkdf2$<iterasi>$<salt hex>$<hash hex>. Hash scrypt lama (salt:hash) masih dikenali.
 */
const PBKDF2_ITER = 50000;
const hex = (b: ArrayBuffer | Uint8Array) => Buffer.from(b as ArrayBuffer).toString('hex');
async function pbkdf2(pw: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations }, key, 256));
}
function sameBytes(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}
export async function hashPassword(pw: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ITER}$${hex(salt)}$${hex(await pbkdf2(pw, salt, PBKDF2_ITER))}`;
}
export async function verifyPassword(pw: string, stored: string) {
  const s = stored || '';
  if (s.startsWith('pbkdf2$')) {
    const [, iter, salt, hash] = s.split('$');
    if (!Number(iter) || !salt || !hash) return false;
    return sameBytes(await pbkdf2(pw, new Uint8Array(Buffer.from(salt, 'hex')), Number(iter)), new Uint8Array(Buffer.from(hash, 'hex')));
  }
  const [salt, hash] = s.split(':');
  if (!salt || !hash) return false;
  return sameBytes(new Uint8Array(nodeCrypto.scryptSync(pw, salt, 64)), new Uint8Array(Buffer.from(hash, 'hex')));
}

/*
 * Password awal per akun (3 Des 2026), dipasang sekali saat login dinyalakan. Yang disimpan
 * di sini hanya hash-nya; tiap akun wajib ganti password saat login pertama.
 */
const INITIAL_HASHES: Record<string, string> = {
  "admin": "pbkdf2$50000$3aa08a94da7c3de968127136c4db5596$b4608d813e0ea53ff7c38d23ee1d8d7dff092574fa9130923a18a8fbb57688cd",
  "dewa": "pbkdf2$50000$1551454a19c190269689ddfc82738e0d$d9c82cdd335f633117480338a4dc872feec12d3bcc0feee0e054c0bf4f2c38d9",
  "david": "pbkdf2$50000$fe1f4515420ccfd012e271b7c8c18d4a$2ed79c45d03c54c892cccfb384e8717b027f6be2cb40d908dece66dc81999f57",
  "ilham": "pbkdf2$50000$8fcf1fcb6243c5ed7f325e977e55a0d0$a3d9d2bc027a1ff7771d3f8ee5fc46d23a1e20b03e38b0215fd29e016e31a11e",
  "ryan": "pbkdf2$50000$5e4c2ea0a2f48d609987e44b4ba5c0eb$0c4fd8c4204ea0762be813e7b0910d62988593adb95419470936982b1cfcb533",
  "riziq": "pbkdf2$50000$de6b6cb87bb4787c7ca0810bf1c97080$0146c7db701ce1d50465a4b50f95a5badec690e2d677ed1be2ffabe76c8e2a1e",
  "deny": "pbkdf2$50000$238b96c879874c13824b9e87785f547c$b4d783cae42283479357ceeb619724ecd640d276c90ac3bcf2ee237e1e1776f8",
  "brand": "pbkdf2$50000$28ba6a696ca2d72baf49c4dc6fe9267f$d1b9ffc22a6872e4e13a0565b2760c34fd74565e688c02a76979f8a0e57ff1ac",
  "sales": "pbkdf2$50000$48a4ab3221b5e20ded7d6fd6d020fd21$b99b765f082602387e1ab5800c2c59b2f6707974f47f176d26a5703c13d9fd52",
  "digital": "pbkdf2$50000$819cbefc35f8d115a13f8c3d2c3de488$3172b44fa24db8ef24a165e53c64e5ed82df445f52011dc4e26934ef679ac5d6",
  "bod": "pbkdf2$50000$b53cf65d759c5ad1e2df3ef9adb2209c$0607d8f60a91d9bd09fd3943acf50438306baed616073b21e4c9b08595ed9004"
};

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
  const pass = await hashPassword(process.env.INITIAL_PASSWORD || 'trilogy-2026');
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
  // Skema 6: jam kerja aktual per ticket (diisi PIC saat submit ke QC). Database lama belum punya kolomnya.
  try {
    await d.prepare('ALTER TABLE tickets ADD COLUMN actual_hours REAL').run();
  } catch (e: any) {
    if (!/duplicate column/i.test(String(e?.message || e))) throw e;
  }
  // Skema 11: push notif dikirim di permintaan terpisah; pushed = 0 berarti push-nya belum dikirim.
  try {
    await d.prepare('ALTER TABLE notifications ADD COLUMN pushed INTEGER NOT NULL DEFAULT 1').run();
  } catch (e: any) {
    if (!/duplicate column/i.test(String(e?.message || e))) throw e;
  }
  // Skema 12: cron mencari push yang belum terkirim tiap beberapa menit; indeks ini membuatnya tidak membaca seluruh tabel.
  await d.prepare('CREATE INDEX IF NOT EXISTS notif_unpushed ON notifications(pushed) WHERE pushed = 0').run();
  const seeded = await d.prepare("SELECT 1 AS x FROM settings WHERE k = 'seeded'").first();
  if (!seeded) {
    try {
      await d.batch(await seedStatements(d));
    } catch (e) {
      // Instance lain sudah mengisi lebih dulu: aman diabaikan. Selain itu, lempar.
      if (!(await d.prepare("SELECT 1 AS x FROM settings WHERE k = 'seeded'").first())) throw e;
    }
  }
  // Password awal per akun: sekali saja, dan sesi lama dihapus supaya semua login ulang.
  if (!(await d.prepare("SELECT 1 AS x FROM settings WHERE k = 'migr_passwords_20261203'").first())) {
    try {
      await d.batch([
        d.prepare("INSERT INTO settings(k, v) VALUES ('migr_passwords_20261203', '1')"),
        ...Object.entries(INITIAL_HASHES).map(([u, h]) => d.prepare('UPDATE users SET pass = ?, must_change = 1 WHERE username = ?').bind(h, u)),
        d.prepare('DELETE FROM sessions'),
      ]);
    } catch (e) {
      if (!(await d.prepare("SELECT 1 AS x FROM settings WHERE k = 'migr_passwords_20261203'").first())) throw e;
    }
  }
  // Skema 8–9: target produksi = tanggal deadline akhir (skema 8: 19.00, skema 9: 16.30 WIB). Semua ticket yang sedang di Production disesuaikan sekali.
  const inProd = (await d.prepare("SELECT id, deadline, stage_due FROM tickets WHERE done = 0 AND stage = 5 AND deadline IS NOT NULL AND deadline <> ''").all<Row>()).results || [];
  const moved: D1PreparedStatement[] = [];
  for (const t of inProd) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t.deadline)) continue;
    const lead = atWib(t.deadline, SLA.productionTargetHour, SLA.productionTargetMinute).toISOString();
    if (t.stage_due === lead) continue;
    moved.push(d.prepare('UPDATE tickets SET stage_due = ? WHERE id = ? AND stage = 5').bind(lead, t.id));
    moved.push(d.prepare('UPDATE stage_log SET due_at = ? WHERE ticket_id = ? AND stage = 5 AND left_at IS NULL').bind(lead, t.id));
  }
  if (moved.length) await d.batch(moved);
  // Skema 7: tahap 1–4 tidak lagi punya SLA. Hapus batas waktu yang sudah terlanjur terpasang.
  await d.batch([
    d.prepare('UPDATE tickets SET stage_due = NULL WHERE done = 0 AND stage <= 4 AND stage_due IS NOT NULL'),
    d.prepare('UPDATE stage_log SET due_at = NULL WHERE stage <= 4 AND left_at IS NULL AND due_at IS NOT NULL'),
  ]);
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

/** Gangguan sesaat di sisi database (bukan salah query): aman dicoba lagi untuk perintah BACA. */
const TRANSIENT = /network connection lost|connection (was )?(reset|closed)|storage (caused object to be )?reset|internal error|overloaded|timed? ?out|cannot resolve d1/i;
async function reading<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e: any) {
    if (!TRANSIENT.test(String(e?.message || e))) throw e;
    console.error('[db] gangguan sesaat, coba lagi:', e?.message || e);
    await new Promise((r) => setTimeout(r, 200));
    return fn();
  }
}
export async function get(sql: string, ...p: Bind[]): Promise<Row | undefined> {
  const r = await reading(async () => (await conn()).prepare(sql).bind(...clean(p)).first<Row>());
  return r ?? undefined;
}
export async function all(sql: string, ...p: Bind[]): Promise<Row[]> {
  return ((await reading(async () => (await conn()).prepare(sql).bind(...clean(p)).all<Row>())).results || []) as Row[];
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
