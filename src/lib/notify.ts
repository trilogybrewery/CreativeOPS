import { buildPushPayload } from '@block65/webcrypto-web-push';
import { all, get, getSetting, later, run, setSetting } from './db';
import { APP_NAME } from './config';

const b64u = (b: ArrayBuffer | Uint8Array) => Buffer.from(b as ArrayBuffer).toString('base64url');

/** Kunci VAPID untuk push notif. Dibuat sekali (WebCrypto, P-256) dan disimpan di tabel settings. */
export async function vapidKeys() {
  let pub = await getSetting('vapid_public');
  let priv = await getSetting('vapid_private');
  if (!pub || !priv) {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
    pub = b64u((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
    priv = ((await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey).d!;
    await setSetting('vapid_public', pub);
    await setSetting('vapid_private', priv);
  }
  return { publicKey: pub, privateKey: priv };
}

async function pushTo(userId: number, text: string, ticketId?: number | null) {
  const subs = await all('SELECT endpoint, data FROM push_subs WHERE user_id = ?', userId);
  if (!subs.length) return;
  const keys = await vapidKeys();
  const subject = process.env.VAPID_SUBJECT || process.env.APP_URL || 'mailto:admin@localhost.localdomain';
  const unread = ((await get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL', userId))?.n as number) || 0;
  const data = { title: APP_NAME, body: text, url: ticketId ? `/tickets/${ticketId}` : '/notifications', unread };
  await Promise.all(
    subs.map(async (s) => {
      try {
        const sub = JSON.parse(s.data);
        const req = await buildPushPayload({ data, options: { ttl: 3600 } }, sub, { subject, ...keys });
        const r = await fetch(sub.endpoint, req as RequestInit);
        // Langganan sudah mati (izin dicabut / aplikasi dihapus): buang.
        if (r.status === 404 || r.status === 410) await run('DELETE FROM push_subs WHERE endpoint = ?', s.endpoint);
        else if (!r.ok) console.error('[push]', r.status);
      } catch (e: any) {
        console.error('[push]', e?.message || e);
      }
    })
  );
}

/*
 * Push dikirim di permintaan TERPISAH (POST /api/push/send), bukan di permintaan aksi user.
 * Enkripsi push memakan CPU; kalau ikut di permintaan aksi, aksi itu bisa melewati batas CPU
 * 10 ms paket gratis Cloudflare dan gagal (Error 1102). Dengan dipisah, yang paling buruk
 * hanya satu push yang tidak terkirim, sedangkan aksi user tetap berhasil.
 */
let originSeen = '';
async function appOrigin() {
  try {
    const { headers } = await import('next/headers');
    const h = await headers();
    const host = h.get('x-forwarded-host') || h.get('host');
    if (host && !host.endsWith('.internal')) {
      const proto = /^(localhost|127\.)/.test(host) ? 'http' : 'https';
      const o = `${proto}://${host}`;
      if (o !== originSeen) {
        originSeen = o;
        if ((await getSetting('app_origin')) !== o) await setSetting('app_origin', o);
      }
      return o;
    }
  } catch {}
  return originSeen || (await getSetting('app_origin')) || '';
}
export async function pushKey() {
  let k = await getSetting('push_key');
  if (!k) {
    k = b64u(crypto.getRandomValues(new Uint8Array(24)));
    await setSetting('push_key', k);
  }
  return k;
}
/** Kirim push satu notifikasi. Hanya sekali: baris ditandai dulu, baru dikirim. */
export async function sendPush(id: number) {
  const r = await run('UPDATE notifications SET pushed = 1 WHERE id = ? AND pushed = 0', id);
  if (!r.changes) return false;
  const n = await get('SELECT user_id, ticket_id, text FROM notifications WHERE id = ?', id);
  if (n) await pushTo(n.user_id as number, n.text as string, n.ticket_id as number | null);
  return true;
}
/** Minta permintaan terpisah mengirim push-nya; kalau tidak bisa, kirim langsung di sini (cara lama). */
export async function dispatchPush(ids: number[]) {
  if (!ids.length) return;
  const origin = await appOrigin();
  const key = origin ? await pushKey() : '';
  await Promise.all(ids.map(async (id) => {
    try {
      if (!origin) throw new Error('alamat aplikasi belum diketahui');
      const r = await fetch(`${origin}/api/push/send`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-co-key': key }, body: JSON.stringify({ id }) });
      if (!r.ok) throw new Error(`status ${r.status}`);
    } catch (e: any) {
      console.error('[push] kirim terpisah gagal, kirim langsung:', e?.message || e);
      await sendPush(id);
    }
  }));
}
/** Push yang belum terkirim (misalnya permintaan pengirimnya terputus): dicoba lagi dari cron. */
export async function flushPushes() {
  const now = Date.now();
  const rows = await all('SELECT id FROM notifications WHERE pushed = 0 AND at < ? AND at > ? ORDER BY id LIMIT 5', new Date(now - 60_000).toISOString(), new Date(now - 6 * 3600_000).toISOString());
  await dispatchPush(rows.map((x) => x.id as number));
}

/**
 * Kirim notifikasi ke daftar user: masuk ke lonceng di aplikasi dan, kalau user
 * sudah mengizinkan, jadi push notif. `dedupe` mencegah pesan terjadwal terkirim dua kali.
 * Push dikirim setelah respons selesai dan di permintaan terpisah, supaya aksi user tidak terbebani.
 */
export async function notify(userIds: (number | null | undefined)[], text: string, ticketId?: number | null, dedupe?: string | null) {
  const ids = Array.from(new Set(userIds.filter((x): x is number => !!x)));
  const at = new Date().toISOString();
  const made: number[] = [];
  for (const id of ids) {
    const r = await run('INSERT OR IGNORE INTO notifications(user_id, ticket_id, text, at, dedupe, pushed) VALUES (?,?,?,?,?,0)', id, ticketId ?? null, text, at, dedupe ?? null);
    if (r.changes) made.push(r.lastInsertRowid);
  }
  if (made.length) later(dispatchPush(made));
}
