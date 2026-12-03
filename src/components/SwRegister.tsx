'use client';

import { useEffect } from 'react';

/** Daftarkan service worker (dipakai untuk push notif dan supaya web bisa dipasang ke layar HP). */
export default function SwRegister() {
  useEffect(() => {
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
    // Di halaman login belum ada akun: angka di ikon aplikasi dikosongkan.
    const nav = navigator as any;
    if (location.pathname.startsWith('/login') && nav.clearAppBadge) nav.clearAppBadge().catch(() => {});
  }, []);
  return null;
}
