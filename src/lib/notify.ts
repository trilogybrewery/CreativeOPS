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

/**
 * Kirim notifikasi ke daftar user: masuk ke lonceng di aplikasi dan, kalau user
 * sudah mengizinkan, jadi push notif. `dedupe` mencegah pesan terjadwal terkirim dua kali.
 * Push dikirim setelah respons selesai, supaya aksi user tidak menunggu.
 */
export async function notify(userIds: (number | null | undefined)[], text: string, ticketId?: number | null, dedupe?: string | null) {
  const ids = Array.from(new Set(userIds.filter((x): x is number => !!x)));
  const at = new Date().toISOString();
  for (const id of ids) {
    const r = await run('INSERT OR IGNORE INTO notifications(user_id, ticket_id, text, at, dedupe) VALUES (?,?,?,?,?)', id, ticketId ?? null, text, at, dedupe ?? null);
    if (r.changes) later(pushTo(id, text, ticketId));
  }
}
