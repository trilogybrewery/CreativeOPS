import { all, get, getSetting, later, run, setSetting, Row } from './db';
import { STAGES, WORK } from './config';
import { flushPushes, notify } from './notify';
import { adIds, brandIds, cdIds, ownersOf, requesterIds } from './tickets';
import { lastWorkdayOfMonth, today, fmtYm, wibParts, ymd } from './time';

/**
 * Reminder terjadwal. Dipanggil Cron Trigger Cloudflare tiap beberapa menit (lihat worker.ts
 * dan /api/cron). Aman dipanggil berulang karena tiap pesan punya kunci dedupe.
 */
export async function tick() {
  const now = new Date();
  // Jangan jalan lebih dari sekali per menit, siapa pun yang memanggil.
  const last = Number(await getSetting('last_tick')) || 0;
  if (now.getTime() - last < 55_000) return { skipped: true };
  await setSetting('last_tick', String(now.getTime()));

  const iso = now.toISOString();
  later(flushPushes());
  // Catatan percobaan kirim form (untuk pengulangan otomatis yang aman) cukup disimpan sehari.
  await run('DELETE FROM attempts WHERE at < ?', new Date(now.getTime() - 864e5).toISOString());
  const day = today();
  const { dow, hm, minute } = wibParts(now);
  const workday = WORK.days.includes(dow);

  // 1. Lewat SLA tahap: ke pemegang tahapnya (sekali per tahap per ticket).
  const overdue = await all('SELECT * FROM tickets WHERE done = 0 AND stage_due IS NOT NULL AND stage_due < ?', iso);
  for (const t of overdue) {
    const who = t.stage === 1 && t.returned ? await requesterIds(t) : await ownersOf(t, t.stage);
    await notify(who, t.stage === 5 ? `Lewat target produksi: #${t.id} ${t.title}` : `Lewat SLA ${STAGES[t.stage - 1]}: #${t.id} ${t.title}`, t.id, `sla:${t.id}:${t.stage}:${t.stage_due}`);
  }
  // Bersih-bersih sesi kedaluwarsa (sekali per jam).
  if (minute < 5) await run('DELETE FROM sessions WHERE expires_at < ?', iso);
  if (!workday) return { ok: true };

  // 2. Ringkasan pagi (jam masuk kerja).
  if (hm >= WORK.startHour * 60) {
    const prod = await all('SELECT id, name FROM users WHERE producer = 1 AND active = 1');
    for (const p of prod) {
      const mine = await all('SELECT stage_due, deadline FROM tickets WHERE done = 0 AND stage = 5 AND pic_id = ?', p.id);
      const dueToday = mine.filter((t) => (t.stage_due && ymd(new Date(t.stage_due)) === day) || t.deadline === day).length;
      const late = mine.filter((t) => (t.stage_due && t.stage_due < iso) || (t.deadline && t.deadline < day)).length;
      if (mine.length) {
        await notify([p.id], `Pagi ${p.name}. Kamu pegang ${mine.length} ticket di Production: ${dueToday} jatuh tempo hari ini, ${late} sudah lewat.`, null, `digest:${day}`);
      }
    }
    const count = async (sql: string) => ((await get(`SELECT COUNT(*) AS n FROM tickets WHERE done = 0 AND ${sql}`)) as Row).n as number;
    const cd = await count('stage <= 3 AND returned = 0');
    const qc = await count('stage = 6');
    if (cd || qc) await notify(await cdIds(), `${cd} ticket nunggu kamu di Request, Alignment, dan Creative Brief, ${qc} nunggu QC.`, null, `digest:${day}`);
    const setup = await count('stage = 4');
    if (setup || qc) await notify(await adIds(), `${setup} ticket nunggu Production Setup, ${qc} nunggu QC.`, null, `digest:${day}`);
    const fa = await count('stage = 7 AND approve_brand_at IS NULL');
    const pub = await count('stage = 8');
    if (fa || pub) await notify(await brandIds(), `${fa} ticket nunggu approval Brand, ${pub} siap publish.`, null, `digest:${day}`);
  }

  // 3. Kamis siang: pengingat batas request 15.00.
  if (dow === 4 && hm >= 13 * 60 && hm < 15 * 60) {
    const req = (await all("SELECT id FROM users WHERE active = 1 AND role = 'requester'")).map((r) => r.id);
    await notify(req, 'Batas request minggu ini hari ini jam 15.00. Setelah itu masuk siklus minggu depan, kecuali urgent yang di-approve CD.', null, `cutoff:${day}`);
  }

  // 4. Jumat sore: weekly report siap.
  if (dow === 5 && hm >= 16 * 60) {
    await notify([...(await adIds()), ...(await cdIds())], 'Weekly report minggu ini sudah tersusun. Buka menu Weekly AD.', null, `weekly:${day}`);
  }

  // 5. Hari kerja terakhir bulan ini: monthly report siap.
  if (day === lastWorkdayOfMonth(now) && hm >= 16 * 60) {
    await notify(await cdIds(), `Draft monthly report ${fmtYm(day.slice(0, 7))} siap. Tinggal isi key decisions, risiko, dan next period.`, null, `monthly:${day.slice(0, 7)}`);
  }
  return { ok: true };
}
