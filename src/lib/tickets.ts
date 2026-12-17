import { all, batch, bucket, get, run, Row } from './db';
import { ISSUES, SLA, STAGES, STAGE_OWNER_LABEL, VIEWER_CHAT_STAGES } from './config';
import { addWorkHours, requestCutoff, mondayOf, nextMonday, ymd, parseYmd, fmtDateTime, fmtDate, atWib, addDays, fromLocalInput, workdaysBefore } from './time';
import { notify } from './notify';
import type { User } from './auth';

export type Ticket = Row;
export class Refused extends Error {}

const SELECT = `SELECT t.*, p.name AS pic_name, r.name AS requester_name
  FROM tickets t LEFT JOIN users p ON p.id = t.pic_id LEFT JOIN users r ON r.id = t.requester_id`;

/* ---------- production type & jam ---------- */
export type TypeMap = Record<string, { base: number; rev: number; track: string }>;
export async function typesMap(): Promise<TypeMap> {
  const out: TypeMap = {};
  for (const r of await all('SELECT * FROM production_types ORDER BY sort') as Row[]) {
    out[r.name] = { base: r.base_hours, rev: r.rev_hours, track: r.track };
  }
  return out;
}
export function hoursOf(t: Row, types: TypeMap) {
  const ty = types[t.type];
  return ty ? (Number(t.qty) || 0) * ty.base + (Number(t.rev_count) || 0) * ty.rev : 0;
}

/* ---------- siapa boleh lihat apa ---------- */
export const isStaff = (u: User) => u.role === 'admin' || u.role === 'cd' || u.role === 'ad';
export const isBrand = (u: User) => u.role === 'requester' && u.division === 'Brand';
export const seesAll = (u: User) => isStaff(u) || u.role === 'viewer' || isBrand(u);
export const seesReports = (u: User) => isStaff(u) || u.role === 'viewer';
/**
 * Pemegang tahap 1–3 (boleh meneruskan ticket):
 * 1 Request: CD + requester divisi ticket itu (Brand, Sales, Digital Marketing)
 * 2 Alignment: CD + Brand
 * 3 Creative Brief: CD + AD
 */
export function holdsStage(u: User, t: Ticket, stage = t.stage) {
  if (u.role === 'admin' || u.role === 'cd') return stage >= 1 && stage <= 3;
  if (stage === 1) return u.role === 'requester' && u.division === t.division;
  if (stage === 2) return isBrand(u);
  if (stage === 3) return u.role === 'ad';
  return false;
}
/** Tahap 6 QC & Revision dipegang AD + CD. */
export const canQC = (u: User) => u.role === 'ad' || u.role === 'cd' || u.role === 'admin';
/** Boleh mengirim chat: semua kecuali Viewer; Viewer (BOD) hanya di tahap 1, 2, 6, 7. */
export function canChat(u: User, t: Ticket) {
  if (!canView(u, t)) return false;
  if (u.role !== 'viewer') return true;
  return !t.done && VIEWER_CHAT_STAGES.includes(t.stage);
}
export const canCreate = (u: User) => u.role === 'requester' || u.role === 'cd' || u.role === 'admin';

export function visibility(u: User): { where: string; params: any[] } {
  if (seesAll(u)) return { where: '1=1', params: [] };
  if (u.role === 'requester') return { where: '(t.division = ? OR t.requester_id = ?)', params: [u.division, u.id] };
  return { where: 't.pic_id = ?', params: [u.id] }; // tim produksi: hanya ticket miliknya
}
export function canView(u: User, t: Ticket) {
  if (seesAll(u)) return true;
  if (u.role === 'requester') return t.division === u.division || t.requester_id === u.id;
  return t.pic_id === u.id;
}
export async function getTicket(id: number): Promise<Ticket | undefined> {
  return await get(`${SELECT} WHERE t.id = ?`, id) as Ticket | undefined;
}
export async function listTickets(u: User, extra = '', params: any[] = []): Promise<Ticket[]> {
  const v = visibility(u);
  return await all(`${SELECT} WHERE ${v.where} ${extra}`, ...v.params, ...params) as Ticket[];
}

/* ---------- siapa pemegang tiap tahap ---------- */
async function idsWhere(where: string, ...p: any[]): Promise<number[]> {
  return (await all(`SELECT id FROM users WHERE active = 1 AND ${where}`, ...p) as Row[]).map((r) => r.id);
}
export const cdIds = () => idsWhere("role = 'cd'");
export const adIds = () => idsWhere("role = 'ad'");
export const brandIds = () => idsWhere("role = 'requester' AND division = 'Brand'");
export async function requesterIds(t: Ticket): Promise<number[]> {
  if (t.requester_id) return [t.requester_id];
  return await idsWhere("role = 'requester' AND division = ?", t.division);
}
export async function ownersOf(t: Ticket, stage: number): Promise<number[]> {
  if (stage === 1) return [...await cdIds(), ...await requesterIds(t)];
  if (stage === 2) return [...await cdIds(), ...await brandIds()];
  if (stage === 3) return [...await cdIds(), ...await adIds()];
  if (stage === 4) return await adIds();
  if (stage === 6) return [...await adIds(), ...await cdIds()];
  if (stage === 5) return t.pic_id ? [t.pic_id] : await adIds();
  if (stage === 7) return [...await cdIds(), ...await brandIds()];
  return await brandIds();
}

/* ---------- SLA ---------- */
export async function estimateProductionDue(t: Ticket, picId: number | null, now: Date) {
  const types = await typesMap();
  let total = hoursOf(t, types);
  if (picId) {
    const queue = await all('SELECT qty, type, rev_count FROM tickets WHERE stage = 5 AND done = 0 AND imported = 0 AND pic_id = ? AND id <> ?', picId, t.id) as Row[];
    for (const q of queue) total += hoursOf(q, types);
  }
  return addWorkHours(now, Math.max(total, 1));
}
/** Target selesai produksi untuk sebuah tanggal deadline: 16.30 WIB di hari itu. */
export const productionDeadline = (ymd: string) => atWib(ymd, SLA.productionTargetHour, SLA.productionTargetMinute);
const hasDeadline = (t: Row) => /^\d{4}-\d{2}-\d{2}$/.test(t.deadline || '');
/**
 * Target selesai produksi = tanggal deadline akhir ticket, pukul 16.30 WIB.
 * Hanya ticket tanpa deadline yang memakai target isian AD atau estimasi jam kerja dari sekarang.
 */
async function productionTarget(t: Ticket, now: Date, given?: Date | null) {
  if (hasDeadline(t)) return productionDeadline(t.deadline);
  return given || await estimateProductionDue(t, t.pic_id, now);
}
async function computeDue(t: Ticket, stage: number, now: Date, given?: Date | null): Promise<Date | null> {
  // SLA baru berjalan setelah ticket di-assign ke tim produksi: tahap 1–4 tidak punya batas waktu tahap.
  if (stage <= 4) return null;
  if (stage === 5) return productionTarget(t, now, given);
  if (stage === 6) return addWorkHours(now, SLA.qcWorkHours);
  if (stage === 7) return addWorkHours(now, SLA.approvalWorkHours);
  if (t.publish_date) {
    return atWib(t.publish_date, 19);
  }
  return null;
}
async function logEvent(ticketId: number, userId: number | null, kind: string, text = '', issue = '') {
  await run('INSERT INTO events(ticket_id, user_id, kind, issue, text, at) VALUES (?,?,?,?,?,?)', ticketId, userId, kind, issue, text, new Date().toISOString());
}
async function enterStage(t: Ticket, stage: number, u: User | null, opts: { due?: Date | null; forward?: boolean } = {}) {
  const now = new Date();
  const iso = now.toISOString();
  const forward = opts.forward ?? stage > t.stage;
  await run('UPDATE stage_log SET left_at = ?, forward = ? WHERE ticket_id = ? AND left_at IS NULL', iso, forward ? 1 : 0, t.id);
  const fresh = (await getTicket(t.id))!;
  const due = await computeDue(fresh, stage, now, opts.due);
  const dueIso = due ? due.toISOString() : null;
  // Tiga tulisan ini satu paket: pindah tahap, log tahap, dan catatan aktivitas.
  await batch([
    ['UPDATE tickets SET stage = ?, stage_at = ?, stage_due = ? WHERE id = ?', stage, iso, dueIso, t.id],
    ['INSERT INTO stage_log(ticket_id, stage, entered_at, due_at) VALUES (?,?,?,?)', t.id, stage, iso, dueIso],
    ['INSERT INTO events(ticket_id, user_id, kind, issue, text, at) VALUES (?,?,?,?,?,?)', t.id, u ? u.id : null, 'move', '', `${forward ? 'Lanjut' : 'Balik'} ke ${stage}. ${STAGES[stage - 1]}`, iso],
  ]);
}
async function refreshDue(t: Ticket) {
  const fresh = (await getTicket(t.id))!;
  const due = await computeDue(fresh, fresh.stage, new Date());
  const iso = due ? due.toISOString() : null;
  await run('UPDATE tickets SET stage_due = ? WHERE id = ?', iso, t.id);
  await run('UPDATE stage_log SET due_at = ? WHERE ticket_id = ? AND left_at IS NULL', iso, t.id);
}
const label = (t: Ticket) => `#${t.id} ${t.title}`;
function need(cond: any, msg: string): asserts cond {
  if (!cond) throw new Refused(msg);
}

/* ---------- aksi ---------- */
export type NewTicket = {
  title: string; brief: string; division: string; project: string; type: string;
  qty: number; deadline: string; priority: string; late?: string;
};
export async function createTicket(u: User, x: NewTicket): Promise<number> {
  need(canCreate(u), 'Kamu tidak punya akses membuat ticket.');
  need(x.title.trim(), 'Judul wajib diisi.');
  need(x.brief.trim(), 'Brief wajib diisi.');
  need(/^\d{4}-\d{2}-\d{2}$/.test(x.deadline), 'Deadline wajib diisi.');
  const now = new Date();
  const late = now.getTime() > requestCutoff(now).getTime();
  let cycle = ymd(mondayOf(now));
  let urgent = '';
  if (late) {
    if (x.late === 'urgent') urgent = u.role === 'cd' || u.role === 'admin' ? 'approved' : 'pending';
    else cycle = ymd(nextMonday(now));
  }
  const division = u.role === 'requester' ? u.division : x.division;
  const iso = now.toISOString();
  const r = await run(`INSERT INTO tickets(title, brief, division, requester_id, project, type, qty, priority, deadline, stage, cycle, urgent, created_at, stage_at)
      VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?,?)`, x.title.trim(), x.brief.trim(), division, u.id, x.project.trim(), x.type, x.qty || 1, x.priority, x.deadline, cycle, urgent, iso, iso);
  const id = Number(r.lastInsertRowid);
  const t = (await getTicket(id))!;
  const due = await computeDue(t, 1, now);
  await run('UPDATE tickets SET stage_due = ? WHERE id = ?', due ? due.toISOString() : null, id);
  await run('INSERT INTO stage_log(ticket_id, stage, entered_at, due_at) VALUES (?,1,?,?)', id, iso, due ? due.toISOString() : null);
  await logEvent(id, u.id, 'create', urgent ? 'Request urgent (lewat batas Kamis 15.00)' : 'Request dibuat');
  await notify(await cdIds(), `${urgent === 'pending' ? 'Request URGENT perlu approve' : 'Request baru'} dari ${division}: ${label(t)}`, id);
  return id;
}

export async function updateTicket(u: User, t: Ticket, x: Record<string, string>) {
  need(!t.done, 'Ticket sudah selesai.');
  const staff = isStaff(u);
  const mine = u.role === 'requester' && canView(u, t) && t.stage <= 2;
  need(staff || mine, 'Kamu tidak bisa mengubah ticket ini di tahap sekarang.');
  const set: string[] = [];
  const val: any[] = [];
  const put = (k: string, v: any) => { set.push(`${k} = ?`); val.push(v); };
  if (x.title !== undefined && x.title.trim()) put('title', x.title.trim());
  if (x.brief !== undefined) put('brief', x.brief.trim());
  if (x.project !== undefined) put('project', x.project.trim());
  if (x.deadline !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(x.deadline)) put('deadline', x.deadline);
  if (x.priority !== undefined) put('priority', x.priority);
  if (x.qty !== undefined && Number(x.qty) > 0) put('qty', Number(x.qty));
  if (staff && x.creative_brief !== undefined) put('creative_brief', x.creative_brief.trim());
  if (staff && x.type !== undefined && x.type) put('type', x.type);
  // Koreksi total jam kerja aktual (misalnya PIC salah isi saat submit).
  if (staff && x.actual_hours !== undefined && x.actual_hours.trim() !== '') {
    const h = Number(x.actual_hours.replace(',', '.'));
    if (h >= 0 && h <= 2000) put('actual_hours', h || null);
  }
  if (!set.length) return;
  await run(`UPDATE tickets SET ${set.join(', ')} WHERE id = ?`, ...val, t.id);
  // Target produksi selalu mengikuti deadline: kalau deadline diubah saat ticket di Production, target ikut pindah.
  const fresh = (await getTicket(t.id))!;
  if (fresh.stage === 5 && hasDeadline(fresh) && fresh.deadline !== t.deadline) {
    const due = productionDeadline(fresh.deadline).toISOString();
    await run('UPDATE tickets SET stage_due = ? WHERE id = ?', due, t.id);
    await run('UPDATE stage_log SET due_at = ? WHERE ticket_id = ? AND stage = 5 AND left_at IS NULL', due, t.id);
  }
  await logEvent(t.id, u.id, 'edit', 'Brief / detail diperbarui');
}

export async function decideUrgent(u: User, t: Ticket, approve: boolean) {
  need(u.role === 'cd' || u.role === 'admin', 'Hanya CD yang bisa memutuskan request urgent.');
  need(t.urgent === 'pending', 'Tidak ada permintaan urgent yang menunggu.');
  if (approve) {
    await run("UPDATE tickets SET urgent = 'approved' WHERE id = ?", t.id);
    await logEvent(t.id, u.id, 'urgent', 'Urgent disetujui, masuk siklus minggu ini');
    await notify(await requesterIds(t), `Request urgent disetujui: ${label(t)}`, t.id);
  } else {
    const next = addDays(parseYmd(t.cycle), 7);
    await run("UPDATE tickets SET urgent = 'rejected', cycle = ? WHERE id = ?", ymd(next), t.id);
    await logEvent(t.id, u.id, 'urgent', 'Urgent ditolak, masuk siklus minggu depan');
    await notify(await requesterIds(t), `Request urgent ditolak, masuk siklus minggu depan: ${label(t)}`, t.id);
  }
  await refreshDue(t);
}

/** CD meneruskan ticket di tahap 1–3. */
export async function advance(u: User, t: Ticket) {
  need(t.stage >= 1 && t.stage <= 3 && !t.done, 'Ticket tidak berada di tahap 1–3.');
  need(holdsStage(u, t), `Tahap ini dipegang ${STAGE_OWNER_LABEL[t.stage - 1]}.`);
  need(!t.returned, 'Ticket sedang dikembalikan ke requester. Tunggu dikirim ulang.');
  need(t.urgent !== 'pending', 'Putuskan dulu permintaan urgent-nya.');
  const next = t.stage + 1;
  await enterStage(t, next, u);
  const to = (ids: number[]) => [...new Set(ids)].filter((id) => id !== u.id);
  if (next === 2) await notify(to([...await ownersOf(t, 2), ...await requesterIds(t)]), `Masuk Alignment: ${label(t)}`, t.id);
  if (next === 3) await notify(to(await ownersOf(t, 3)), `Masuk Creative Brief: ${label(t)}`, t.id);
  if (next === 4) await notify(to(await adIds()), `Siap Production Setup, assign PIC-nya: ${label(t)}`, t.id);
}
export async function backToAlignment(u: User, t: Ticket) {
  need(t.stage === 3, 'Hanya dari Creative Brief.');
  need(holdsStage(u, t), `Tahap ini dipegang ${STAGE_OWNER_LABEL[2]}.`);
  await enterStage(t, 2, u, { forward: false });
}
export async function returnToRequester(u: User, t: Ticket, reason: string) {
  need(holdsStage(u, t) && u.role !== 'requester', 'Hanya pemegang tahap ini (selain requester) yang bisa mengembalikan request.');
  need(t.stage <= 3 && !t.done, 'Hanya bisa dikembalikan dari tahap 1–3.');
  need(reason.trim(), 'Alasan wajib diisi.');
  await run('UPDATE tickets SET returned = 1, return_reason = ? WHERE id = ?', reason.trim(), t.id);
  if (t.stage !== 1) await enterStage(t, 1, u, { forward: false });
  await logEvent(t.id, u.id, 'return', reason.trim());
  await notify(await requesterIds(t), `Request dikembalikan (${reason.trim()}): ${label(t)}. Lengkapi lalu kirim ulang.`, t.id);
}
export async function resubmit(u: User, t: Ticket) {
  need((u.role === 'requester' && canView(u, t)) || u.role === 'admin' || u.role === 'cd', 'Hanya requester yang bisa mengirim ulang.');
  need(t.stage === 1 && t.returned, 'Ticket tidak sedang dikembalikan.');
  await run("UPDATE tickets SET returned = 0, return_reason = '' WHERE id = ?", t.id);
  await logEvent(t.id, u.id, 'resubmit', 'Request dikirim ulang');
  await refreshDue(t);
  await notify(await cdIds(), `Request dikirim ulang: ${label(t)}`, t.id);
}

/** AD: assign PIC di Production Setup, opsional langsung mulai produksi. */
/**
 * Target selesai produksi (SLA tahap 5) jatuh setelah deadline akhir ticket.
 * Deadline akhir dihitung sampai akhir jam kerja hari itu (19.00 WIB).
 */
export function targetPastDeadline(t: Row) {
  if (t.done || t.stage !== 5 || !t.stage_due || !t.deadline) return false;
  return new Date(t.stage_due).getTime() > atWib(t.deadline, 19).getTime();
}
/** Beri tahu CD + AD kalau target produksi melewati deadline akhir (sekali per target). */
async function warnTargetPastDeadline(t: Ticket) {
  const fresh = (await getTicket(t.id))!;
  if (!targetPastDeadline(fresh)) return;
  await notify([...await cdIds(), ...await adIds()], `Target produksi lewat deadline akhir: ${label(fresh)} (target ${fmtDateTime(fresh.stage_due)}, deadline ${fmtDate(fresh.deadline)}). Pilih PIC lain atau atur ulang target.`, fresh.id, `target:${fresh.id}:${fresh.stage_due}`);
}

export async function setup(u: User, t: Ticket, x: { picId: number; type: string; qty: number; due: string; go: boolean }) {
  need(u.role === 'ad' || u.role === 'admin', 'Production Setup teritori AD.');
  need(t.stage === 4 || t.stage === 5, 'Ticket tidak berada di Production Setup / Production.');
  const pic = await get('SELECT id, name FROM users WHERE id = ? AND active = 1 AND producer = 1', x.picId) as Row | undefined;
  need(pic, 'Pilih PIC dari tim produksi.');
  need((await typesMap())[x.type], 'Pilih production type.');
  need(x.qty > 0, 'Jumlah harus lebih dari 0.');
  const changedPic = t.pic_id !== pic.id;
  await run('UPDATE tickets SET pic_id = ?, type = ?, qty = ? WHERE id = ?', pic.id, x.type, x.qty, t.id);
  if (changedPic) await logEvent(t.id, u.id, 'assign', `Di-assign ke ${pic.name}`);
  const given = x.due ? fromLocalInput(x.due) : null;
  if (t.stage === 4 && x.go) {
    await enterStage((await getTicket(t.id))!, 5, u, { due: given && !isNaN(given.getTime()) ? given : null });
    const fresh = (await getTicket(t.id))!;
    await notify([pic.id], `Ticket baru untuk kamu: ${label(t)}. Target selesai ${fmtDateTime(fresh.stage_due)}.`, t.id);
  } else if (t.stage === 5) {
    if (!hasDeadline(t) && given && !isNaN(given.getTime())) {
      await run('UPDATE tickets SET stage_due = ? WHERE id = ?', given.toISOString(), t.id);
      await run('UPDATE stage_log SET due_at = ? WHERE ticket_id = ? AND left_at IS NULL', given.toISOString(), t.id);
    }
    if (changedPic) await notify([pic.id], `Ticket dipindahkan ke kamu: ${label(t)}`, t.id);
  }
  await warnTargetPastDeadline(t);
}

/** Jam kerja aktual wajib diisi tiap submit; dijumlahkan dengan putaran sebelumnya (revisi). */
export const MAX_ROUND_HOURS = 200;
export async function submitToQC(u: User, t: Ticket, hours: number) {
  need(t.stage === 5 && !t.done, 'Ticket tidak berada di Production.');
  need(t.pic_id === u.id || u.role === 'ad' || u.role === 'admin', 'Hanya PIC ticket ini yang bisa submit.');
  const round = (t.rev_count || 0) + 1;
  const n = await get("SELECT COUNT(*) AS n FROM files WHERE ticket_id = ? AND category = 'preview' AND round = ?", t.id, round) as Row;
  need(n.n > 0, round > 1 ? 'Upload dulu hasil revisinya sebelum submit ke QC.' : 'Upload dulu preview hasilnya sebelum submit ke QC.');
  need(hours > 0 && hours <= MAX_ROUND_HOURS, 'Isi jam kerja aktual untuk pengerjaan ini (boleh pecahan, misalnya 1,5).');
  const h = Math.round(hours * 100) / 100;
  await run('UPDATE tickets SET actual_hours = COALESCE(actual_hours, 0) + ? WHERE id = ?', h, t.id);
  await logEvent(t.id, u.id, 'hours', `${round > 1 ? `Revisi ke-${round - 1}` : 'Pengerjaan awal'}: ${String(h).replace('.', ',')} jam kerja`);
  await enterStage(t, 6, u);
  await notify([...await adIds(), ...await cdIds()].filter((id) => id !== u.id), `Nunggu QC (maksimal ${SLA.qcWorkHours} jam kerja): ${label(t)}`, t.id);
}
export async function qcPass(u: User, t: Ticket) {
  need(canQC(u), 'QC dipegang AD + CD.');
  need(t.stage === 6, 'Ticket tidak berada di QC.');
  await run('UPDATE tickets SET approve_cd_at = NULL, approve_brand_at = NULL, approve_brand_by = NULL WHERE id = ?', t.id);
  await enterStage(t, 7, u);
  await notify([...await cdIds(), ...await brandIds()], `Lolos QC, nunggu Final Approval: ${label(t)}`, t.id);
}
export async function revise(u: User, t: Ticket, issue: string, note: string) {
  const def = ISSUES[issue];
  need(def, 'Pilih jenis revisi.');
  const okQC = t.stage === 6 && canQC(u);
  const okFA = t.stage === 7 && (u.role === 'cd' || u.role === 'admin' || isBrand(u));
  need(okQC || okFA, 'Kamu tidak bisa meminta revisi di tahap ini.');
  await run('UPDATE tickets SET rev_count = rev_count + 1, approve_cd_at = NULL, approve_brand_at = NULL, approve_brand_by = NULL WHERE id = ?', t.id);
  await logEvent(t.id, u.id, 'revision', note.trim(), issue);
  await enterStage((await getTicket(t.id))!, def.back, u, { forward: false });
  const fresh = (await getTicket(t.id))!;
  const who = def.back === 5 ? [fresh.pic_id, ...await adIds()] : await cdIds();
  await notify(who.filter((id) => id !== u.id), `${def.label}, revisi ke-${fresh.rev_count}${note.trim() ? ` (${note.trim()})` : ''}: ${label(t)}`, t.id);
}

async function finishApproval(t: Ticket, u: User | null) {
  const f = (await getTicket(t.id))!;
  if (f.stage !== 7 || !f.approve_cd_at || !f.approve_brand_at) return;
  const fa = await get("SELECT COUNT(*) AS n FROM files WHERE ticket_id = ? AND category = 'fa'", t.id) as Row;
  if (fa.n > 0) {
    await enterStage(f, 8, u);
    await notify([...await requesterIds(f), ...await brandIds()], `Disetujui dan file FA sudah ada, siap publish: ${label(f)}`, f.id);
  } else {
    await notify([f.pic_id, ...await adIds()], `Sudah di-approve CD dan Brand. Upload file FA-nya: ${label(f)}`, f.id, `needfa:${f.id}:${f.rev_count}`);
  }
}
export async function approve(u: User, t: Ticket, side: string) {
  need(t.stage === 7, 'Ticket tidak berada di Final Approval.');
  if (side === 'cd') {
    need(u.role === 'cd' || u.role === 'admin', 'Approval ini milik CD.');
    await run('UPDATE tickets SET approve_cd_at = ? WHERE id = ?', new Date().toISOString(), t.id);
    await logEvent(t.id, u.id, 'approve', 'Approve dari CD');
  } else {
    need(isBrand(u) || u.role === 'admin', 'Approval ini milik Brand.');
    await run('UPDATE tickets SET approve_brand_at = ?, approve_brand_by = ? WHERE id = ?', new Date().toISOString(), u.id, t.id);
    await logEvent(t.id, u.id, 'approve', 'Approve dari Brand');
  }
  await finishApproval(t, u);
}
/** Dipanggil setelah file FA di-upload: kalau dua approval sudah ada, ticket lanjut. */
export async function afterFaUpload(t: Ticket, u: User) {
  await finishApproval(t, u);
}

export async function setPublishDate(u: User, t: Ticket, date: string) {
  need(isBrand(u) || isStaff(u), 'Hanya Brand yang bisa mengatur jadwal publish.');
  need(/^\d{4}-\d{2}-\d{2}$/.test(date), 'Tanggal tidak valid.');
  await run('UPDATE tickets SET publish_date = ? WHERE id = ?', date, t.id);
  if (t.stage === 8) await refreshDue(t);
}
export async function publish(u: User, t: Ticket, actual: number) {
  need(t.stage === 8 && !t.done, 'Ticket tidak berada di Output & Publish.');
  need(isBrand(u) || u.role === 'cd' || u.role === 'admin', 'Output & Publish teritori Brand.');
  const iso = new Date().toISOString();
  await run('UPDATE tickets SET done = 1, done_at = ?, actual_qty = ? WHERE id = ?', iso, actual > 0 ? actual : t.qty, t.id);
  await run('UPDATE stage_log SET left_at = ?, forward = 1 WHERE ticket_id = ? AND left_at IS NULL', iso, t.id);
  await logEvent(t.id, u.id, 'done', 'Selesai / published');
  await notify([...await requesterIds(t), t.pic_id].filter((id) => id !== u.id), `Selesai dan published: ${label(t)}`, t.id);
}
/* ---------- chat di ticket ---------- */
export const CHAT_MAX = 4000;
/**
 * Kirim pesan chat. Disimpan sebagai event 'comment', jadi komentar lama ikut tampil di chat.
 * Penerima notifikasi: pemegang tahap, requester, PIC, dan semua yang pernah ikut chat.
 * Supaya tidak banjir notifikasi, orang yang masih punya notifikasi chat belum dibaca
 * untuk ticket ini tidak dikirimi lagi sampai dia membuka ticket-nya.
 */
export async function addComment(u: User, t: Ticket, text: string, replyTo: number | null = null): Promise<number> {
  need(canView(u, t), 'Tidak ada akses.');
  need(canChat(u, t), 'BOD hanya bisa ikut chat di tahap Request, Alignment, QC & Revision, dan Final Approval.');
  const msg = text.trim();
  need(msg, 'Pesan kosong.');
  need(msg.length <= CHAT_MAX, `Pesan maksimal ${CHAT_MAX} karakter.`);
  if (replyTo) {
    const parent = await get("SELECT id FROM events WHERE id = ? AND ticket_id = ? AND kind = 'comment'", replyTo, t.id);
    need(parent, 'Pesan yang dibalas tidak ditemukan.');
  }
  const r = await run("INSERT INTO events(ticket_id, user_id, kind, issue, text, at, reply_to) VALUES (?, ?, 'comment', '', ?, ?, ?)", t.id, u.id, msg, new Date().toISOString(), replyTo || null);
  const who = new Set<number>([...await ownersOf(t, t.stage), ...await requesterIds(t)]);
  if (t.pic_id) who.add(t.pic_id);
  for (const x of await all("SELECT DISTINCT user_id FROM events WHERE ticket_id = ? AND kind = 'comment' AND user_id IS NOT NULL", t.id) as Row[]) who.add(x.user_id);
  who.delete(u.id);
  const pending = new Set(
    (await all("SELECT DISTINCT user_id FROM notifications WHERE ticket_id = ? AND read_at IS NULL AND dedupe LIKE 'chat:%'", t.id) as Row[]).map((x) => x.user_id)
  );
  // Yang dibalas selalu diberi tahu.
  const replied = replyTo ? (await get('SELECT user_id FROM events WHERE id = ?', replyTo) as Row | undefined)?.user_id : null;
  if (replied && replied !== u.id) {
    pending.delete(replied);
    who.add(replied);
  }
  const fresh = [...who].filter((id) => !pending.has(id));
  if (fresh.length) await notify(fresh, `${u.name} di chat ${label(t)}: ${msg.slice(0, 120)}`, t.id, `chat:${t.id}:${r.lastInsertRowid}`);
  return Number(r.lastInsertRowid);
}
export async function chatMessages(ticketId: number, afterId = 0): Promise<Row[]> {
  return await all(`SELECT e.id, e.user_id, e.text, e.at, u.name AS user_name, u.role AS user_role,
         e.reply_to, p.text AS reply_text, pu.name AS reply_name
       FROM events e LEFT JOIN users u ON u.id = e.user_id
       LEFT JOIN events p ON p.id = e.reply_to
       LEFT JOIN users pu ON pu.id = p.user_id
       WHERE e.ticket_id = ? AND e.kind = 'comment' AND e.id > ? ORDER BY e.id`, ticketId, afterId) as Row[];
}
/** Tandai notifikasi chat ticket ini sudah dibaca (dipanggil saat chat dibuka). */
export async function markChatRead(u: User, ticketId: number) {
  await run("UPDATE notifications SET read_at = ? WHERE user_id = ? AND ticket_id = ? AND read_at IS NULL AND dedupe LIKE 'chat:%'", new Date().toISOString(), u.id, ticketId);
}

/* ---------- hapus ticket ---------- */
/** Ticket hanya bisa dihapus selama masih di tahap 1 Request atau 2 Alignment: oleh Admin, CD, atau pembuatnya. */
export function canDeleteTicket(u: User, t: Ticket) {
  if (t.done || t.stage > 2 || !canView(u, t)) return false;
  return u.role === 'admin' || u.role === 'cd' || t.requester_id === u.id;
}
/** Menghapus ticket beserta file, chat, riwayat, dan notifikasinya. Tidak bisa dibatalkan. */
export async function deleteTicket(u: User, t: Ticket) {
  if (!canDeleteTicket(u, t)) throw new Refused('Ticket hanya bisa dihapus di tahap Request atau Alignment, oleh Admin, CD, atau pembuatnya.');
  const keys = (await all('SELECT path FROM files WHERE ticket_id = ?', t.id) as Row[]).map((f) => f.path).filter(Boolean);
  // Syarat tahap diulang di SQL: kalau ticket baru saja dipindah orang lain, tidak ada yang terhapus.
  const res = await run('DELETE FROM tickets WHERE id = ? AND done = 0 AND stage <= 2', t.id);
  if (!res.changes) throw new Refused('Ticket sudah pindah tahap, jadi tidak dihapus.');
  await batch([
    ['DELETE FROM files WHERE ticket_id = ?', t.id],
    ['DELETE FROM events WHERE ticket_id = ?', t.id],
    ['DELETE FROM stage_log WHERE ticket_id = ?', t.id],
    ['DELETE FROM notifications WHERE ticket_id = ?', t.id],
  ]);
  if (keys.length) await bucket().delete(keys);
}

/* ---------- file ---------- */
export function canUpload(u: User, t: Ticket, category: string) {
  if (u.role === 'viewer' || !canView(u, t) || t.done) return false;
  if (category === 'reference') return true;
  // PIC, AD, CD, dan Admin boleh mengisi preview dan file FA (upload atau link).
  const maker = t.pic_id === u.id || u.role === 'ad' || u.role === 'cd' || u.role === 'admin';
  if (category === 'preview') return maker && (t.stage === 5 || t.stage === 6);
  if (category === 'fa') return maker && t.stage >= 6;
  return false;
}
export function canDeleteFile(u: User, t: Ticket, f: Row) {
  if (u.role === 'viewer' || t.done) return false;
  return f.user_id === u.id || isStaff(u);
}
export async function ticketFiles(id: number): Promise<Row[]> {
  return await all('SELECT f.*, u.name AS user_name FROM files f LEFT JOIN users u ON u.id = f.user_id WHERE f.ticket_id = ? ORDER BY f.id', id) as Row[];
}
export async function ticketEvents(id: number): Promise<Row[]> {
  return await all('SELECT e.*, u.name AS user_name FROM events e LEFT JOIN users u ON u.id = e.user_id WHERE e.ticket_id = ? ORDER BY e.id DESC', id) as Row[];
}
export async function producers(): Promise<Row[]> {
  return await all('SELECT id, name, job, active FROM users WHERE producer = 1 ORDER BY active DESC, id') as Row[];
}
export async function projectNames(): Promise<string[]> {
  return (await all("SELECT project, COUNT(*) AS n FROM tickets WHERE project <> '' GROUP BY project ORDER BY n DESC") as Row[]).map((r) => r.project);
}
export { fmtDate };

/**
 * Drag & drop di Board. Tiap perpindahan diterjemahkan ke aksi workflow yang sudah ada,
 * jadi hak akses, SLA, log, dan notifikasi tetap sama dengan tombol di halaman ticket.
 * Perpindahan yang butuh isian (alasan, jenis revisi, approval) ditolak dengan petunjuk.
 */
export async function moveOnBoard(u: User, t: Ticket, to: number, picId: number | null) {
  need(!t.done, 'Ticket sudah selesai.');
  need(u.role !== 'viewer', 'Viewer hanya bisa melihat.');
  const from = t.stage;
  if (from === to) {
    need(to === 5 && picId && picId !== t.pic_id, 'Ticket sudah di tahap ini.');
    need(t.type, 'Isi production type dulu di halaman ticket.');
    return await setup(u, t, { picId: picId!, type: t.type, qty: Number(t.qty) || 1, due: '', go: false });
  }
  if (to === from + 1 && from <= 3) return await advance(u, t);
  if (from === 3 && to === 2) return await backToAlignment(u, t);
  if (from === 4 && to === 5) {
    const pic = picId || t.pic_id;
    need(pic, 'Taruh ticket di lajur PIC yang dituju.');
    need(t.type, 'Isi production type dulu di halaman ticket (Production Setup).');
    return await setup(u, t, { picId: pic, type: t.type, qty: Number(t.qty) || 1, due: '', go: true });
  }
  if (from === 5 && to === 6) throw new Refused('Submit ke QC perlu jam kerja aktual: buka ticket-nya, isi jamnya, lalu klik Submit ke QC.');
  if (from === 6 && to === 7) return await qcPass(u, t);
  if (from === 7 && to === 8) throw new Refused('Final Approval lanjut otomatis setelah CD dan Brand approve dan file FA di-upload. Buka ticket untuk approve.');
  if (from <= 3 && to < from) throw new Refused('Untuk mengembalikan ke requester, buka ticket dan isi alasannya.');
  if ((from === 6 || from === 7) && to < from) throw new Refused('Revisi butuh jenis revisi. Buka ticket lalu pilih Minta revisi.');
  throw new Refused(`Ticket tidak bisa dipindah dari tahap ${from} ke tahap ${to}. Tahap tidak boleh dilompati.`);
}
