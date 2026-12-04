'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { batch, bucket, get, run, hashPassword, verifyPassword, Row } from '@/lib/db';
import { createSession, destroySession, LOGIN_REQUIRED, loginBlocked, loginFailed, loginOk, requireUser, setActingUser, User } from '@/lib/auth';
import * as T from '@/lib/tickets';
import { BREAKDOWN_CATEGORIES, DIVISIONS, PRE_CATEGORIES, ROLES } from '@/lib/config';

const str = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();
function safeBack(fd: FormData, fallback: string) {
  const b = str(fd, 'back');
  return b.startsWith('/') && !b.startsWith('//') ? b : fallback;
}

/* ---------- login ---------- */
export async function loginAction(fd: FormData) {
  const username = str(fd, 'username').toLowerCase();
  const password = String(fd.get('password') ?? '');
  if (loginBlocked(username)) redirect('/login?e=locked');
  const u = await get('SELECT id, pass FROM users WHERE username = ? AND active = 1', username) as Row | undefined;
  if (!u || !await verifyPassword(password, u.pass)) {
    loginFailed(username);
    redirect('/login?e=wrong');
  }
  loginOk(username);
  await createSession(u.id);
  redirect('/board');
}
export async function switchUserAction(fd: FormData) {
  if (LOGIN_REQUIRED) redirect('/login');
  const username = str(fd, 'username').toLowerCase();
  const u = await get('SELECT id FROM users WHERE username = ? AND active = 1', username) as Row | undefined;
  if (u) await setActingUser(username);
  redirect('/board');
}
export async function logoutAction() {
  await destroySession();
  redirect('/login');
}
export async function changePasswordAction(fd: FormData) {
  const u = await requireUser();
  const current = String(fd.get('current') ?? '');
  const next = String(fd.get('next') ?? '');
  const row = await get('SELECT pass FROM users WHERE id = ?', u.id) as Row;
  if (!await verifyPassword(current, row.pass)) redirect('/account?e=wrong');
  if (next.length < 8) redirect('/account?e=short');
  if (next === current) redirect('/account?e=same');
  await run('UPDATE users SET pass = ?, must_change = 0 WHERE id = ?', await hashPassword(next), u.id);
  revalidatePath('/', 'layout');
  redirect('/account?ok=1');
}

/* ---------- ticket ---------- */
async function onTicket(fd: FormData, fn: (u: User, t: T.Ticket) => unknown) {
  const u = await requireUser();
  const id = Number(fd.get('id'));
  const t = await T.getTicket(id);
  if (!t || !T.canView(u, t)) redirect('/board');
  let err = '';
  try {
    await fn(u, t);
  } catch (e) {
    if (e instanceof T.Refused) err = e.message;
    else throw e;
  }
  revalidatePath('/', 'layout');
  redirect(err ? `/tickets/${id}?err=${encodeURIComponent(err)}` : safeBack(fd, `/tickets/${id}`));
}

export async function createTicketAction(fd: FormData) {
  const u = await requireUser();
  let id = 0;
  let err = '';
  try {
    id = await T.createTicket(u, {
      title: str(fd, 'title'),
      brief: str(fd, 'brief'),
      division: DIVISIONS.includes(str(fd, 'division')) ? str(fd, 'division') : 'Brand',
      project: str(fd, 'project'),
      type: str(fd, 'type'),
      qty: Number(fd.get('qty')) || 1,
      deadline: str(fd, 'deadline'),
      priority: str(fd, 'priority'),
      late: str(fd, 'late'),
    });
  } catch (e) {
    if (e instanceof T.Refused) err = e.message;
    else throw e;
  }
  revalidatePath('/', 'layout');
  redirect(err ? `/tickets/new?err=${encodeURIComponent(err)}` : `/tickets/${id}?new=1`);
}
export async function updateTicketAction(fd: FormData) {
  await onTicket(fd, async (u, t) => {
    const x: Record<string, string> = {};
    for (const k of ['title', 'brief', 'creative_brief', 'project', 'deadline', 'priority', 'qty', 'type']) {
      if (fd.has(k)) x[k] = String(fd.get(k) ?? '');
    }
    await T.updateTicket(u, t, x);
  });
}
export async function deleteTicketAction(fd: FormData) {
  const u = await requireUser();
  const id = Number(fd.get('id'));
  const t = await T.getTicket(id);
  if (!t || !T.canView(u, t)) redirect('/board');
  let err = '';
  try {
    await T.deleteTicket(u, t);
  } catch (e) {
    if (e instanceof T.Refused) err = e.message;
    else throw e;
  }
  revalidatePath('/', 'layout');
  redirect(err ? `/tickets/${id}?err=${encodeURIComponent(err)}` : `/board?deleted=${id}`);
}
/** Drag & drop di Board: tidak redirect, mengembalikan pesan error kalau ditolak. */
export async function moveTicketAction(id: number, stage: number, picId: number | null): Promise<{ error?: string }> {
  const u = await requireUser();
  const t = await T.getTicket(Number(id));
  if (!t || !T.canView(u, t)) return { error: 'Ticket tidak ditemukan.' };
  try {
    await T.moveOnBoard(u, t, Number(stage), picId ? Number(picId) : null);
  } catch (e) {
    if (e instanceof T.Refused) return { error: e.message };
    throw e;
  }
  revalidatePath('/', 'layout');
  return {};
}
export async function advanceAction(fd: FormData) {
  await onTicket(fd, (u, t) => T.advance(u, t));
}
export async function backToAlignmentAction(fd: FormData) {
  await onTicket(fd, (u, t) => T.backToAlignment(u, t));
}
export async function returnAction(fd: FormData) {
  await onTicket(fd, (u, t) => T.returnToRequester(u, t, str(fd, 'note') || str(fd, 'reason')));
}
export async function resubmitAction(fd: FormData) {
  await onTicket(fd, (u, t) => T.resubmit(u, t));
}
export async function urgentAction(fd: FormData) {
  await onTicket(fd, (u, t) => T.decideUrgent(u, t, str(fd, 'decision') === 'approve'));
}
export async function setupAction(fd: FormData) {
  await onTicket(fd, (u, t) =>
    T.setup(u, t, {
      picId: Number(fd.get('pic')),
      type: str(fd, 'type'),
      qty: Number(fd.get('qty')) || 0,
      due: str(fd, 'due'),
      go: str(fd, 'go') === '1',
    })
  );
}
export async function submitQCAction(fd: FormData) {
  await onTicket(fd, (u, t) => T.submitToQC(u, t));
}
export async function qcPassAction(fd: FormData) {
  await onTicket(fd, (u, t) => T.qcPass(u, t));
}
export async function reviseAction(fd: FormData) {
  await onTicket(fd, (u, t) => T.revise(u, t, str(fd, 'issue'), str(fd, 'note')));
}
export async function approveAction(fd: FormData) {
  await onTicket(fd, (u, t) => T.approve(u, t, str(fd, 'side')));
}
export async function publishDateAction(fd: FormData) {
  await onTicket(fd, (u, t) => T.setPublishDate(u, t, str(fd, 'date')));
}
export async function publishAction(fd: FormData) {
  await onTicket(fd, (u, t) => T.publish(u, t, Number(fd.get('actual')) || 0));
}
/** Chat di ticket: dikirim tanpa reload halaman. */
export async function sendChatAction(id: number, text: string, replyTo: number | null = null): Promise<{ error?: string; id?: number }> {
  const u = await requireUser();
  const t = await T.getTicket(Number(id));
  if (!t || !T.canView(u, t)) return { error: 'Ticket tidak ditemukan.' };
  try {
    return { id: await T.addComment(u, t, String(text ?? ''), replyTo ? Number(replyTo) : null) };
  } catch (e) {
    if (e instanceof T.Refused) return { error: e.message };
    throw e;
  }
}
export async function commentAction(fd: FormData) {
  await onTicket(fd, (u, t) => T.addComment(u, t, str(fd, 'text')));
}
export async function addLinkAction(fd: FormData) {
  await onTicket(fd, async (u, t) => {
    const category = str(fd, 'category');
    const url = str(fd, 'url');
    if (!T.canUpload(u, t, category)) throw new T.Refused('Kamu tidak bisa menambah file di bagian ini.');
    if (!/^https?:\/\/\S+$/i.test(url)) throw new T.Refused('Link harus diawali http:// atau https://');
    await run('INSERT INTO files(ticket_id, category, name, url, round, user_id, at) VALUES (?,?,?,?,?,?,?)', t.id, category, url, url, (t.rev_count || 0) + 1, u.id, new Date().toISOString());
    if (category === 'fa') await T.afterFaUpload(t, u);
  });
}
export async function deleteFileAction(fd: FormData) {
  await onTicket(fd, async (u, t) => {
    const f = await get('SELECT * FROM files WHERE id = ? AND ticket_id = ?', Number(fd.get('file')), t.id) as Row | undefined;
    if (!f) return;
    if (!T.canDeleteFile(u, t, f)) throw new T.Refused('Kamu tidak bisa menghapus file ini.');
    if (f.path) await bucket().delete(f.path);
    await run('DELETE FROM files WHERE id = ?', f.id);
  });
}

/* ---------- notifikasi ---------- */
export async function markAllReadAction() {
  const u = await requireUser();
  await run('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL', new Date().toISOString(), u.id);
  revalidatePath('/', 'layout');
}

/* ---------- report CD ---------- */
export async function saveNotesAction(fd: FormData) {
  const u = await requireUser();
  if (u.role !== 'cd' && u.role !== 'admin') redirect('/monthly');
  const period = str(fd, 'period');
  if (!/^\d{4}-\d{2}$/.test(period)) redirect('/monthly');
  await batch(['decisions', 'risks', 'next'].map((k) => ['INSERT INTO notes(period, k, v) VALUES (?,?,?) ON CONFLICT(period, k) DO UPDATE SET v = excluded.v', period, k, str(fd, k)]));
  revalidatePath('/monthly');
  redirect(`/monthly?m=${period}&saved=1`);
}

/* ---------- admin ---------- */
async function requireAdmin() {
  const u = await requireUser();
  if (u.role !== 'admin') redirect('/board');
  return u;
}
export async function saveUserAction(fd: FormData) {
  await requireAdmin();
  const id = Number(fd.get('uid')) || 0;
  const username = str(fd, 'username').toLowerCase();
  const name = str(fd, 'name');
  const role = str(fd, 'role');
  const division = role === 'requester' ? str(fd, 'division') : '';
  const job = str(fd, 'job');
  const producer = fd.get('producer') ? 1 : 0;
  const active = fd.get('active') ? 1 : 0;
  if (!/^[a-z0-9._-]{2,30}$/.test(username) || !name || !ROLES[role] || (role === 'requester' && !DIVISIONS.includes(division))) {
    redirect('/admin?e=invalid');
  }
  const clash = await get('SELECT id FROM users WHERE username = ? AND id <> ?', username, id);
  if (clash) redirect('/admin?e=taken');
  if (id) {
    await run('UPDATE users SET username = ?, name = ?, role = ?, division = ?, job = ?, producer = ?, active = ? WHERE id = ?', username, name, role, division, job, producer, active, id);
    if (!active) await run('DELETE FROM sessions WHERE user_id = ?', id);
  } else {
    const pw = String(fd.get('password') ?? '');
    if (pw.length < 8) redirect('/admin?e=short');
    await run('INSERT INTO users(username, name, role, division, job, pass, must_change, active, producer, created_at) VALUES (?,?,?,?,?,?,1,1,?,?)', username, name, role, division, job, await hashPassword(pw), producer, new Date().toISOString());
  }
  revalidatePath('/', 'layout');
  redirect('/admin?ok=1');
}
export async function resetPasswordAction(fd: FormData) {
  await requireAdmin();
  const id = Number(fd.get('uid'));
  const pw = String(fd.get('password') ?? '');
  if (pw.length < 8) redirect('/admin?e=short');
  await run('UPDATE users SET pass = ?, must_change = 1 WHERE id = ?', await hashPassword(pw), id);
  await run('DELETE FROM sessions WHERE user_id = ?', id);
  redirect('/admin?ok=1');
}
export async function saveTypeAction(fd: FormData) {
  await requireAdmin();
  const name = str(fd, 'name');
  // Durasi dan revisi diisi dalam menit di halaman Admin, disimpan dalam jam.
  const base = Number(fd.get('base_min')) / 60;
  const rev = Number(fd.get('rev_min')) / 60;
  if (!name || !(base > 0) || !(rev >= 0)) redirect('/admin?e=invalid');
  await run(`INSERT INTO production_types(name, track, base_hours, rev_hours, sort) VALUES (?,?,?,?, (SELECT COALESCE(MAX(sort), 0) + 1 FROM production_types))
              ON CONFLICT(name) DO UPDATE SET track = excluded.track, base_hours = excluded.base_hours, rev_hours = excluded.rev_hours`, name, str(fd, 'track') || 'Production', base, rev);
  revalidatePath('/', 'layout');
  redirect('/admin?ok=1');
}
/* ---------- rincian tahap produksi ---------- */
/** Total menit Easy / Hard tiap kategori disalin ke durasi production type terkait. */
async function syncBreakdownTotals(category: string) {
  const cat = BREAKDOWN_CATEGORIES.find((c) => c.key === category);
  if (!cat) return;
  const t = await get('SELECT COALESCE(SUM(easy_min), 0) AS e, COALESCE(SUM(hard_min), 0) AS h FROM production_breakdown WHERE category = ?', category) as Row;
  const up = 'UPDATE production_types SET base_hours = ? WHERE name = ?';
  if (t.e > 0) await run(up, t.e / 60, cat.easy);
  if (t.h > 0) await run(up, t.h / 60, cat.hard);
}
export async function saveBreakdownAction(fd: FormData) {
  await requireAdmin();
  const category = str(fd, 'category');
  if (![...BREAKDOWN_CATEGORIES, ...PRE_CATEGORIES].some((c) => c.key === category)) redirect('/admin?e=invalid');
  const id = Number(fd.get('id')) || 0;
  const stage = str(fd, 'stage');
  const easy = Number(fd.get('easy'));
  const hard = Number(fd.get('hard'));
  if (str(fd, 'delete') === '1' && id) {
    await run('DELETE FROM production_breakdown WHERE id = ? AND category = ?', id, category);
  } else {
    if (!stage || !(easy >= 0) || !(hard >= 0)) redirect('/admin?e=invalid#rincian');
    if (id) {
      await run('UPDATE production_breakdown SET stage = ?, easy_min = ?, hard_min = ? WHERE id = ? AND category = ?', stage, easy, hard, id, category);
    } else {
      await run('INSERT INTO production_breakdown(category, sort, stage, easy_min, hard_min) VALUES (?, (SELECT COALESCE(MAX(sort), -1) + 1 FROM production_breakdown WHERE category = ?), ?, ?, ?)', category, category, stage, easy, hard);
    }
  }
  await syncBreakdownTotals(category);
  revalidatePath('/', 'layout');
  redirect(`/admin?ok=1#rincian-${category}`);
}
export async function mergeProjectAction(fd: FormData) {
  const u = await requireUser();
  if (u.role !== 'admin' && u.role !== 'cd') redirect('/board');
  const from = str(fd, 'from');
  const to = str(fd, 'to');
  if (from && to && from !== to) await run('UPDATE tickets SET project = ? WHERE project = ?', to, from);
  revalidatePath('/', 'layout');
  redirect(u.role === 'admin' ? '/admin?ok=1' : '/monthly');
}
