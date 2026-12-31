// Service worker: mengulang otomatis permintaan yang kena Error 1102, menerima push notif, dan membuka ticket saat notif diklik.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

/*
 * Error 1102 (batas CPU paket gratis Cloudflare) biasanya hanya kena di permintaan pertama saat server
 * baru "bangun". Permintaan baca (GET) yang kena error itu diulang otomatis di sini, supaya pengguna
 * tidak melihat halaman error. Permintaan simpan (POST) tidak diulang agar tidak tersimpan dobel.
 */
const RETRY_WAIT = [400, 900, 1800];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function isLimitError(res) {
  if (res.status < 400 || !(res.headers.get('content-type') || '').includes('text/html')) return false;
  try {
    const t = await res.clone().text();
    return t.includes('exceeded resource limits') || t.includes('<title>Gangguan server</title>') || /cf-error-code[^>]*>\s*1102/.test(t) || t.includes('Error 1102');
  } catch (e) {
    return false;
  }
}

const BUSY_PAGE = `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Server sedang sibuk</title><style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f6f7f9;color:#1f2328}
div{max-width:360px;padding:24px;text-align:center}button{margin-top:14px;padding:9px 16px;border:0;border-radius:8px;background:#4f46e5;color:#fff;font-size:14px}</style></head>
<body><div><h2>Server sedang sibuk</h2><p id="m">Mencoba membuka lagi…</p><button onclick="location.reload()">Coba lagi sekarang</button></div>
<script>var k='co_busy',n=+(sessionStorage.getItem(k)||0);if(n<3){sessionStorage.setItem(k,n+1);setTimeout(function(){location.reload()},3000)}
else{sessionStorage.removeItem(k);document.getElementById('m').textContent='Masih belum bisa. Tunggu sebentar lalu klik Coba lagi. Data tidak ada yang hilang.'}</script></body></html>`;

async function fetchWithRetry(req) {
  let res = await fetch(req.clone());
  for (const ms of RETRY_WAIT) {
    if (!(await isLimitError(res))) return res;
    await wait(ms);
    res = await fetch(req.clone());
  }
  if (req.mode === 'navigate' && (await isLimitError(res))) {
    return new Response(BUSY_PAGE, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }
  return res;
}

/*
 * Kirim form (POST /api/act/..., bukan unggah file): tiap kiriman diberi nomor percobaan. Server
 * mencatat nomor itu sebelum menjalankan aksinya, jadi kalau kiriman pertama gagal sebelum sempat
 * diproses, pengulangan dengan nomor yang sama aman dijalankan; kalau sudah sempat diproses,
 * server menolak pengulangan dan meminta pengguna mengecek (tidak tersimpan dobel).
 */
const SAVE_FAIL_PAGE = `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Belum tersimpan</title></head><body style="font:15px/1.5 system-ui,sans-serif;max-width:620px;margin:48px auto;padding:0 16px">
<h2>Server sedang sibuk</h2><p>Perubahan terakhir <b>kemungkinan belum tersimpan</b>. Kembali ke halaman sebelumnya, muat ulang, cek dulu, lalu ulangi kalau belum masuk.</p>
<p><a href="javascript:history.back()">← Kembali</a></p></body></html>`;

async function postWithRetry(req) {
  const body = await req.arrayBuffer();
  const headers = new Headers(req.headers);
  headers.set('x-co-attempt', self.crypto.randomUUID());
  const send = () => fetch(req.url, { method: 'POST', headers, body, redirect: 'manual', credentials: 'same-origin', referrer: req.referrer });
  let res = await send();
  for (const ms of RETRY_WAIT) {
    if (!(await isLimitError(res))) return res;
    await wait(ms);
    res = await send();
  }
  if (await isLimitError(res)) {
    return new Response(SAVE_FAIL_PAGE, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method === 'POST' && new URL(req.url).origin === self.location.origin && new URL(req.url).pathname.startsWith('/api/act/')
    && (req.headers.get('content-type') || '').includes('application/x-www-form-urlencoded')) {
    event.respondWith(postWithRetry(req));
    return;
  }
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  // File statis dan unduhan file tidak lewat sini: tidak pernah kena error ini dan bisa berukuran besar.
  const path = new URL(req.url).pathname;
  if (path.startsWith('/_next/') || path.startsWith('/api/files/') || /\.(png|ico|js|css|json|webmanifest)$/.test(path)) return;
  event.respondWith(fetchWithRetry(req));
});

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: event.data ? event.data.text() : '' };
  }
  const jobs = [
    self.registration.showNotification(data.title || 'Creative Ops', {
      body: data.body || '',
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: data.url || '/notifications' },
    }),
  ];
  // Angka merah di ikon aplikasi = jumlah notifikasi belum dibaca milik akun ini.
  if (typeof data.unread === 'number' && self.navigator && self.navigator.setAppBadge) {
    jobs.push((data.unread > 0 ? self.navigator.setAppBadge(data.unread) : self.navigator.clearAppBadge()).catch(() => {}));
  }
  event.waitUntil(Promise.all(jobs));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('focus' in c) {
          c.navigate(url);
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    })
  );
});
