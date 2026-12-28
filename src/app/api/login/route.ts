import { NextRequest } from 'next/server';
import { createSession, loginBlocked, loginFailed, loginOk } from '@/lib/auth';
import { get, verifyPassword, Row } from '@/lib/db';

export const dynamic = 'force-dynamic';

const go = (to: string) => new Response(null, { status: 303, headers: { Location: to } });

/*
 * Login lewat route biasa, bukan server action: server action yang berakhir dengan redirect
 * ikut merender halaman tujuan dalam permintaan yang sama. Dengan cara ini cek password dan
 * render Board jadi dua permintaan terpisah, supaya muat di batas CPU Cloudflare free plan.
 */
export async function POST(req: NextRequest) {
  // Form hanya boleh dikirim dari halaman aplikasi ini sendiri.
  const origin = req.headers.get('origin');
  if (origin && (URL.canParse(origin) ? new URL(origin).host : '') !== req.headers.get('host')) return go('/login');

  const fd = await req.formData();
  const username = String(fd.get('username') ?? '').trim().toLowerCase();
  const password = String(fd.get('password') ?? '');
  if (loginBlocked(username)) return go('/login?e=locked');
  const u = await get('SELECT id, pass FROM users WHERE username = ? AND active = 1', username) as Row | undefined;
  if (!u || !await verifyPassword(password, u.pass)) {
    loginFailed(username);
    return go('/login?e=wrong');
  }
  loginOk(username);
  await createSession(u.id);
  return go('/board');
}
