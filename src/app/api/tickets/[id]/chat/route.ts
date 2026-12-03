import { NextRequest } from 'next/server';
import { currentUser } from '@/lib/auth';
import { canView, chatMessages, getTicket, markChatRead } from '@/lib/tickets';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Pesan chat baru setelah id tertentu. Dipanggil berkala oleh panel chat di halaman ticket. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const u = await currentUser();
  if (!u) return Response.json({ error: 'Sesi habis.' }, { status: 401 });
  const { id } = await ctx.params;
  const t = await getTicket(Number(id));
  if (!t || !canView(u, t)) return Response.json({ error: 'Ticket tidak ditemukan.' }, { status: 404 });
  const after = Number(req.nextUrl.searchParams.get('after')) || 0;
  const messages = await chatMessages(t.id, after);
  if (messages.length) await markChatRead(u, t.id);
  return Response.json({ messages }, { headers: { 'Cache-Control': 'no-store' } });
}
