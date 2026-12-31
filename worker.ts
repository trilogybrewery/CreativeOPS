// Entry Worker: aplikasi Next.js (hasil build OpenNext) + Cron Trigger untuk reminder terjadwal.
// @ts-ignore file ini dibuat saat build
import handler from './.open-next/worker.js';

// Pesan error terakhir dari aplikasi (console.error), disimpan di memori untuk ditampilkan di halaman gangguan.
const recent: string[] = [];
const origError = console.error.bind(console);
console.error = (...a: unknown[]) => {
  try {
    const line = a.map((x) => (x instanceof Error ? `${x.name}: ${x.message}\n${(x.stack || '').split('\n').slice(1, 4).join('\n')}` : typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
    recent.push(`${new Date().toISOString().slice(11, 19)} ${line.slice(0, 500)}`);
    if (recent.length > 6) recent.shift();
  } catch {}
  origError(...a);
};

const esc = (x: string) => x.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);

/*
 * Next.js menjawab kegagalan tak terduga dengan teks polos "Internal Server Error" tanpa keterangan.
 * Di sini jawaban itu diganti halaman yang menyebut penyebab yang bisa dikenali (database menolak,
 * kuota harian habis, dll.), supaya bisa dilaporkan apa adanya. Permintaan API (bukan halaman) tidak diubah.
 */
async function explain(req: Request, res: Response, env: CloudflareEnv, thrown?: unknown): Promise<Response> {
  let db = 'OK';
  try {
    await env.DB.prepare('SELECT 1 AS x').first();
  } catch (e: any) {
    db = String(e?.message || e).slice(0, 400);
  }
  const quota = /limit|quota|exceeded/i.test(db);
  const why = db !== 'OK'
    ? (quota ? 'Kuota harian database paket gratis sudah habis. Biasanya pulih sendiri pukul 07.00 WIB.' : 'Database sedang tidak bisa dihubungi. Biasanya pulih sendiri dalam beberapa menit.')
    : 'Server gagal memproses permintaan ini. Database dalam keadaan baik.';
  const detail = [`database: ${db}`, thrown ? `error: ${String((thrown as Error)?.message || thrown).slice(0, 400)}` : '', `${req.method} ${new URL(req.url).pathname}`, new Date().toISOString(), recent.length ? `\ncatatan error terakhir:\n${recent.join('\n')}` : 'catatan error: (kosong)'].filter(Boolean).join('\n');
  console.error('[500]', detail);
  const html = `<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Gangguan server</title>
<body style="font: 15px/1.5 system-ui, sans-serif; max-width: 620px; margin: 48px auto; padding: 0 16px">
<h2>Gangguan server</h2><p>${esc(why)}</p>
<p>Kalau baru saja menyimpan sesuatu, muat ulang halaman sebelumnya dan cek dulu sebelum mengulang.</p>
<pre style="white-space: pre-wrap; background: #f3f3f3; color: #111; padding: 12px; border-radius: 8px">${esc(detail)}</pre>
<p><a href="javascript:location.reload()">Coba lagi</a> · <a href="javascript:history.back()">Kembali</a></p></body></html>`;
  return new Response(html, { status: res.status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}

export default {
  async fetch(req: Request, env: CloudflareEnv, ctx: ExecutionContext) {
    const wantsPage = (req.headers.get('accept') || '').includes('text/html');
    const isGet = req.method === 'GET' || req.method === 'HEAD';
    // Halaman error buatan aplikasi sendiri (HTML) dibiarkan; yang ditangani hanya jawaban 500 polos / kosong.
    const plain500 = (r: Response) => r.status === 500 && !(r.headers.get('content-type') || '').includes('text/html');
    let res: Response | undefined;
    let thrown: unknown;
    // Membuka halaman (GET) aman diulang: kalau gagal, dicoba sekali lagi sebelum menampilkan gangguan.
    for (let i = 0; i < (wantsPage && isGet ? 2 : 1); i++) {
      if (i) await new Promise((r) => setTimeout(r, 300));
      try {
        thrown = undefined;
        const r: Response = await handler.fetch(isGet ? req.clone() : req, env, ctx);
        if (!plain500(r)) return r;
        res = r;
      } catch (e) {
        thrown = e;
        res = undefined;
      }
    }
    if (!wantsPage) {
      if (thrown) throw thrown;
      return res!;
    }
    return explain(req, res || new Response(null, { status: 500 }), env, thrown);
  },
  async scheduled(_event: ScheduledController, env: CloudflareEnv, ctx: ExecutionContext) {
    ctx.waitUntil(handler.fetch(new Request('https://cron.internal/api/cron', { method: 'POST' }), env, ctx));
  },
} satisfies ExportedHandler<CloudflareEnv>;
