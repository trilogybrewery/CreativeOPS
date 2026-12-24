import { NextRequest } from 'next/server';
import { pushKey, sendPush } from '@/lib/notify';

export const dynamic = 'force-dynamic';

/** Dipanggil aplikasi ini sendiri (lib/notify) untuk mengirim push satu notifikasi di permintaan terpisah. */
export async function POST(req: NextRequest) {
  if (req.headers.get('x-co-key') !== (await pushKey())) return new Response('Forbidden', { status: 403 });
  const body: any = await req.json().catch(() => null);
  const id = Number(body?.id);
  if (!Number.isInteger(id) || id <= 0) return Response.json({ error: 'id tidak valid' }, { status: 400 });
  return Response.json({ sent: await sendPush(id) });
}
