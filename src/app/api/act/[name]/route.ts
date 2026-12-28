import { NextRequest } from 'next/server';
import * as A from '@/app/actions';
import { run } from '@/lib/db';

export const dynamic = 'force-dynamic';

/*
 * Semua form aplikasi dikirim ke sini (POST /api/act/<namaAction>), bukan sebagai server action.
 * Server action yang berakhir dengan redirect ikut merender halaman tujuan dalam permintaan yang
 * sama; lewat route ini pekerjaan action dan render halaman jadi dua permintaan terpisah, supaya
 * masing-masing muat di batas CPU 10 ms Cloudflare free plan.
 */
const NOT_FORMS = new Set(['moveTicketAction', 'sendChatAction']); // dipanggil langsung dari komponen client

const go = (to: string) => new Response(null, { status: 303, headers: { Location: to } });

/** redirect() dari next/navigation melempar error ber-digest "NEXT_REDIRECT;<tipe>;<url>;<status>;". */
function redirectTarget(e: unknown): string | null {
  const d = (e as { digest?: unknown } | null)?.digest;
  if (typeof d !== 'string' || !d.startsWith('NEXT_REDIRECT;')) return null;
  const parts = d.split(';');
  return parts.slice(2, -2).join(';') || '/';
}

/** Form hanya boleh dikirim dari halaman aplikasi ini sendiri. */
function sameOrigin(req: NextRequest) {
  const hosts = [req.headers.get('host'), req.headers.get('x-forwarded-host')].filter(Boolean);
  const from = req.headers.get('origin') || req.headers.get('referer');
  if (!from) return req.headers.get('sec-fetch-site') === 'same-origin';
  try {
    return hosts.includes(new URL(from).host);
  } catch {
    return false;
  }
}

/** Error tak terduga: tampilkan pesannya, supaya bisa dilaporkan apa adanya (bukan hanya "Internal Server Error"). */
function failPage(name: string, e: unknown) {
  console.error('[act]', name, e);
  const esc = (x: string) => x.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
  const msg = esc(String((e as Error)?.message || e).slice(0, 600));
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Gagal</title>
<body style="font: 15px/1.5 system-ui, sans-serif; max-width: 620px; margin: 48px auto; padding: 0 16px">
<h2>Aksi tidak berhasil</h2>
<p>Server gagal menjalankan <b>${esc(name)}</b>. Perubahanmu mungkin belum tersimpan: kembali, muat ulang, lalu cek dulu sebelum mengulang.</p>
<pre style="white-space: pre-wrap; background: #f3f3f3; color: #111; padding: 12px; border-radius: 8px">${msg}</pre>
<p style="color: #666">${new Date().toISOString()}</p>
<p><a href="javascript:history.back()">← Kembali</a></p></body>`;
  return new Response(html, { status: 500, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

/** Percobaan yang sama sudah pernah diterima: jangan jalankan dua kali, minta pengguna mengecek. */
function repeatPage() {
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Cek dulu</title>
<body style="font: 15px/1.5 system-ui, sans-serif; max-width: 620px; margin: 48px auto; padding: 0 16px">
<h2>Server sempat sibuk</h2>
<p>Perubahanmu <b>mungkin sudah tersimpan</b>. Supaya tidak tersimpan dobel, sistem tidak mengulanginya otomatis.</p>
<p>Kembali ke halaman sebelumnya, muat ulang, lalu cek dulu. Kalau belum masuk, ulangi sekali lagi.</p>
<p><a href="javascript:history.back()">← Kembali</a></p></body>`;
  return new Response(html, { status: 409, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

export async function POST(req: NextRequest, ctx: { params: Promise<{ name: string }> }) {
  if (!sameOrigin(req)) return new Response('Forbidden', { status: 403 });
  const { name } = await ctx.params;
  const fn = (A as unknown as Record<string, unknown>)[name];
  if (!name.endsWith('Action') || NOT_FORMS.has(name) || typeof fn !== 'function') return new Response('Not found', { status: 404 });
  // Pengulangan otomatis (service worker) memakai nomor percobaan. Nomor dicatat sebelum action jalan:
  // kalau nomor yang sama datang lagi, percobaan pertama sudah sempat sampai sini dan mungkin sudah
  // tersimpan, jadi tidak dijalankan ulang. Kalau percobaan pertama gagal sebelum sampai sini
  // (server baru bangun lalu kena batas CPU), nomornya belum tercatat dan aman dijalankan.
  let fd: FormData;
  try {
    const attempt = req.headers.get('x-co-attempt') || '';
    if (/^[\w-]{16,64}$/.test(attempt)) {
      const r = await run('INSERT OR IGNORE INTO attempts(id, at) VALUES (?, ?)', attempt, new Date().toISOString());
      if (!r.changes) return repeatPage();
    }
    fd = await req.formData();
  } catch (e) {
    return failPage(name, e);
  }
  try {
    await (fn as (fd: FormData) => Promise<unknown>)(fd);
  } catch (e) {
    const to = redirectTarget(e);
    if (to) return go(to);
    return failPage(name, e);
  }
  // Action tanpa redirect: kembali ke halaman asal form.
  let back = '/board';
  try {
    const r = new URL(req.headers.get('referer') || '');
    back = r.pathname + r.search;
  } catch {}
  return go(back);
}
