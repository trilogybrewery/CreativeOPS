import { bucket, env } from '@/lib/db';

export const dynamic = 'force-dynamic';

/*
 * Halaman diagnosa: buka /api/health di browser. Menampilkan apakah database (D1) dan
 * penyimpanan file (R2) menjawab, beserta pesan error aslinya kalau tidak. Tidak memuat data.
 */
export async function GET() {
  const out: Record<string, string> = { waktu: new Date().toISOString() };
  const check = async (name: string, fn: () => Promise<unknown>) => {
    const t = Date.now();
    try {
      await fn();
      out[name] = `OK (${Date.now() - t} ms)`;
    } catch (e: any) {
      out[name] = `ERROR: ${String(e?.message || e).slice(0, 400)}`;
    }
  };
  await check('database_baca', () => env().DB.prepare('SELECT COUNT(*) AS n FROM tickets').first());
  await check('database_tulis', () => env().DB.prepare("INSERT INTO settings(k, v) VALUES ('health', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(out.waktu).run());
  await check('file', () => bucket().head('health-check'));
  const bad = Object.values(out).some((v) => v.startsWith('ERROR'));
  return Response.json(out, { status: bad ? 503 : 200, headers: { 'Cache-Control': 'no-store' } });
}
