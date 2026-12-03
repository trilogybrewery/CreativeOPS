import { NextRequest } from 'next/server';
import { currentUser } from '@/lib/auth';
import { bucket, run } from '@/lib/db';
import { afterFaUpload, canUpload, canView, getTicket } from '@/lib/tickets';
import { CATEGORY_DIR, MAX_UPLOAD_MB, mimeOf, newFileKey } from '@/lib/files';

export const dynamic = 'force-dynamic';

function sameOrigin(req: NextRequest) {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  let host = '';
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  const own = (req.headers.get('x-forwarded-host') || req.headers.get('host') || '').split(',')[0].trim();
  const extra = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return host === own || extra.includes(host);
}

/** Upload satu file. Isi file dikirim mentah di body dan dialirkan ke R2. */
export async function PUT(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!sameOrigin(req)) return Response.json({ error: 'Origin tidak dikenal.' }, { status: 403 });
  const u = await currentUser();
  if (!u) return Response.json({ error: 'Sesi habis. Login lagi.' }, { status: 401 });
  const { id } = await ctx.params;
  const t = await getTicket(Number(id));
  if (!t || !canView(u, t)) return Response.json({ error: 'Ticket tidak ditemukan.' }, { status: 404 });
  const category = req.nextUrl.searchParams.get('category') || '';
  const name = req.nextUrl.searchParams.get('name') || 'file';
  if (!CATEGORY_DIR[category] || !canUpload(u, t, category)) {
    return Response.json({ error: 'Kamu tidak bisa upload di bagian ini pada tahap sekarang.' }, { status: 403 });
  }
  const maxMb = MAX_UPLOAD_MB;
  const max = maxMb * 1048576;
  const declared = Number(req.headers.get('content-length') || 0);
  if (declared > max) return Response.json({ error: `File lebih besar dari batas ${maxMb} MB.` }, { status: 413 });
  if (!req.body) return Response.json({ error: 'File kosong.' }, { status: 400 });

  const { key, name: stored } = await newFileKey(t, category, name);
  let size = 0;
  try {
    // R2 butuh panjang isi yang pasti. Kalau browser mengirim Content-Length, isi dialirkan
    // langsung ke R2 tanpa ditampung di memori; kalau tidak, ditampung dulu.
    const Fixed = (globalThis as any).FixedLengthStream;
    if (declared > 0 && Fixed) {
      const obj = await bucket().put(key, (req.body as any).pipeThrough(new Fixed(declared)), { httpMetadata: { contentType: mimeOf(name) } });
      size = obj.size;
    } else {
      const buf = await req.arrayBuffer();
      if (buf.byteLength > max) return Response.json({ error: `File lebih besar dari batas ${maxMb} MB.` }, { status: 413 });
      size = buf.byteLength;
      if (size) await bucket().put(key, buf, { httpMetadata: { contentType: mimeOf(name) } });
    }
  } catch (e) {
    console.error('[upload]', e);
    await bucket().delete(key).catch(() => {});
    return Response.json({ error: 'Upload terputus. Coba lagi.' }, { status: 500 });
  }
  if (!size) {
    await bucket().delete(key).catch(() => {});
    return Response.json({ error: 'File kosong.' }, { status: 400 });
  }
  await run('INSERT INTO files(ticket_id, category, name, path, size, mime, round, user_id, at) VALUES (?,?,?,?,?,?,?,?,?)',
    t.id, category, stored, key, size, mimeOf(name), (t.rev_count || 0) + 1, u.id, new Date().toISOString());
  if (category === 'fa') await afterFaUpload(t, u);
  return Response.json({ ok: true });
}
