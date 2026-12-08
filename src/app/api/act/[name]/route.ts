import { NextRequest } from 'next/server';
import * as A from '@/app/actions';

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

export async function POST(req: NextRequest, ctx: { params: Promise<{ name: string }> }) {
  if (!sameOrigin(req)) return new Response('Forbidden', { status: 403 });
  const { name } = await ctx.params;
  const fn = (A as unknown as Record<string, unknown>)[name];
  if (!name.endsWith('Action') || NOT_FORMS.has(name) || typeof fn !== 'function') return new Response('Not found', { status: 404 });
  const fd = await req.formData();
  try {
    await (fn as (fd: FormData) => Promise<unknown>)(fd);
  } catch (e) {
    const to = redirectTarget(e);
    if (to) return go(to);
    throw e;
  }
  // Action tanpa redirect: kembali ke halaman asal form.
  let back = '/board';
  try {
    const r = new URL(req.headers.get('referer') || '');
    back = r.pathname + r.search;
  } catch {}
  return go(back);
}
