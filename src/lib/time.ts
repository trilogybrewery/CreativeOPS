import { WORK, SLA, TIMEZONE } from './config';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const DOW = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];

/*
 * Semua hitungan waktu memakai jam WIB (UTC+7, tanpa DST), tidak bergantung zona server.
 * Di Cloudflare Workers jam server selalu UTC, jadi tanggal digeser manual:
 * wall(d) = Date yang field UTC-nya berisi jam dinding WIB; real(w) = kebalikannya.
 */
const OFF = 7 * 3600e3;
const wall = (d: Date) => new Date(d.getTime() + OFF);
const real = (w: Date) => new Date(w.getTime() - OFF);
const ymdW = (w: Date) => `${w.getUTCFullYear()}-${pad(w.getUTCMonth() + 1)}-${pad(w.getUTCDate())}`;

export function pad(n: number) {
  return n < 10 ? '0' + n : '' + n;
}
/** Tanggal WIB (YYYY-MM-DD) dari sebuah waktu. */
export function ymd(d: Date) {
  return ymdW(wall(d));
}
export function today() {
  return ymd(new Date());
}
/** Waktu tepat tengah malam WIB untuk tanggal YYYY-MM-DD. */
export function parseYmd(s: string) {
  const [y, m, d] = s.split('-').map(Number);
  return real(new Date(Date.UTC(y, m - 1, d)));
}
/** Jam tertentu (WIB) pada tanggal YYYY-MM-DD. */
export function atWib(s: string, hour: number, minute = 0) {
  return new Date(parseYmd(s).getTime() + (hour * 60 + minute) * 60000);
}
export function addDays(d: Date, n: number) {
  return new Date(d.getTime() + n * 864e5);
}
/** Hari (0 = Minggu) dan jam WIB dari sebuah waktu. */
export function wibParts(d: Date) {
  const w = wall(d);
  return { dow: w.getUTCDay(), hour: w.getUTCHours(), minute: w.getUTCMinutes(), hm: w.getUTCHours() * 60 + w.getUTCMinutes() };
}
/** Nilai untuk <input type="datetime-local"> dalam jam WIB, dan kebalikannya. */
export function toLocalInput(s?: string | null) {
  if (!s) return '';
  return wall(new Date(s)).toISOString().slice(0, 16);
}
export function fromLocalInput(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(s || '');
  if (!m) return null;
  return real(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])));
}
export function fmtDate(s?: string | null) {
  if (!s) return '—';
  const w = wall(s.length <= 10 ? parseYmd(s) : new Date(s));
  return `${w.getUTCDate()} ${MON[w.getUTCMonth()]}`;
}
export function fmtDateTime(s?: string | null) {
  if (!s) return '—';
  const w = wall(new Date(s));
  return `${DOW[w.getUTCDay()]} ${w.getUTCDate()} ${MON[w.getUTCMonth()]}, ${pad(w.getUTCHours())}.${pad(w.getUTCMinutes())}`;
}
export function fmtYm(ym: string) {
  const [y, m] = ym.split('-');
  return `${MON[+m - 1]} ${y}`;
}
export function daysLate(dateStr: string) {
  return Math.round((parseYmd(today()).getTime() - parseYmd(dateStr.slice(0, 10)).getTime()) / 864e5);
}

/* ---------- jam kerja (semua helper di bawah bekerja pada jam dinding WIB) ---------- */
function isWorkdayW(w: Date) {
  return WORK.days.includes(w.getUTCDay());
}
function nextWorkStartW(w: Date) {
  const n = new Date(w);
  n.setUTCDate(n.getUTCDate() + 1);
  n.setUTCHours(WORK.startHour, 0, 0, 0);
  while (!isWorkdayW(n)) n.setUTCDate(n.getUTCDate() + 1);
  return n;
}
function clampToWorkW(w: Date) {
  const n = new Date(w);
  if (!isWorkdayW(n)) {
    n.setUTCHours(WORK.startHour, 0, 0, 0);
    while (!isWorkdayW(n)) n.setUTCDate(n.getUTCDate() + 1);
    return n;
  }
  if (n.getUTCHours() < WORK.startHour) {
    n.setUTCHours(WORK.startHour, 0, 0, 0);
    return n;
  }
  if (n.getUTCHours() >= WORK.endHour) return nextWorkStartW(n);
  return n;
}
/** Akhir jam kerja (WIB) pada hari kerja ke-n sebelum tanggal YYYY-MM-DD. */
export function workdaysBefore(s: string, n: number) {
  const w = wall(parseYmd(s));
  for (let left = n; left > 0; ) {
    w.setUTCDate(w.getUTCDate() - 1);
    if (isWorkdayW(w)) left--;
  }
  w.setUTCHours(WORK.endHour, 0, 0, 0);
  return real(w);
}
/** Tambah N jam kerja ke sebuah waktu, melompati malam dan akhir pekan. */
export function addWorkHours(from: Date, hours: number): Date {
  let d = clampToWorkW(wall(from));
  let left = Math.max(0, hours) * 60;
  for (let guard = 0; guard < 400; guard++) {
    const end = new Date(d);
    end.setUTCHours(WORK.endHour, 0, 0, 0);
    const avail = (end.getTime() - d.getTime()) / 60000;
    if (left <= avail) return real(new Date(d.getTime() + left * 60000));
    left -= avail;
    d = nextWorkStartW(d);
  }
  return real(d);
}
export function workdaysBetween(a: string, b: string) {
  const d = wall(parseYmd(a));
  const e = wall(parseYmd(b));
  let n = 0;
  while (d <= e) {
    if (isWorkdayW(d)) n++;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return n;
}

/* ---------- siklus mingguan ---------- */
/** Senin 00.00 WIB dari minggu sebuah waktu. */
export function mondayOf(d: Date) {
  const n = wall(d);
  n.setUTCHours(0, 0, 0, 0);
  const dow = n.getUTCDay() === 0 ? 7 : n.getUTCDay();
  n.setUTCDate(n.getUTCDate() - (dow - 1));
  return real(n);
}
function slot(monday: Date, s: { dow: number; hour: number; minute: number }) {
  const n = wall(monday);
  n.setUTCDate(n.getUTCDate() + (s.dow - 1));
  n.setUTCHours(s.hour, s.minute, 0, 0);
  return real(n);
}
/** Batas request minggu ini (Kamis 15.00). */
export function requestCutoff(now = new Date()) {
  return slot(mondayOf(now), SLA.request);
}
export function nextMonday(now = new Date()) {
  return addDays(mondayOf(now), 7);
}
/** Jadwal baku tahap 1–4 untuk sebuah siklus (cycle = tanggal Senin, YYYY-MM-DD). */
export function standardDue(cycle: string, stage: number): Date | null {
  const m = parseYmd(cycle);
  if (stage === 1) return slot(m, SLA.request);
  if (stage === 2) return slot(m, SLA.alignment);
  if (stage === 3) return slot(m, SLA.brief);
  if (stage === 4) return slot(m, SLA.setup);
  return null;
}

/* ---------- minggu dalam bulan (untuk report) ---------- */
export type Week = { name: string; start: string; end: string; workdays: number };
export function weeksOf(ym: string): Week[] {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const out: Week[] = [];
  let d = 1;
  while (d <= last) {
    const s = new Date(Date.UTC(y, m - 1, d));
    const dow = s.getUTCDay();
    const e = Math.min(last, d + (dow === 0 ? 0 : 7 - dow));
    out.push({ name: '', start: ymdW(s), end: ymdW(new Date(Date.UTC(y, m - 1, e))), workdays: 0 });
    d = e + 1;
  }
  out.forEach((w) => (w.workdays = workdaysBetween(w.start, w.end)));
  for (let i = 0; i < out.length; i++) {
    if (out[i].workdays === 0 && out.length > 1) {
      if (i < out.length - 1) out[i + 1].start = out[i].start;
      else out[i - 1].end = out[i].end;
      out.splice(i, 1);
      i--;
    }
  }
  out.forEach((w, i) => {
    w.workdays = workdaysBetween(w.start, w.end);
    w.name = 'Week ' + (i + 1);
  });
  return out;
}
export function lastWorkdayOfMonth(d: Date) {
  const w = wall(d);
  const n = new Date(Date.UTC(w.getUTCFullYear(), w.getUTCMonth() + 1, 0));
  while (!isWorkdayW(n)) n.setUTCDate(n.getUTCDate() - 1);
  return ymdW(n);
}
export { TIMEZONE };
