'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';

type Item = { href: string; label: string; group?: string };

export default function NavLinks({ items, unread }: { items: Item[]; unread: number }) {
  const path = usePathname();
  const [count, setCount] = useState(unread);
  useEffect(() => setCount(unread), [unread]);
  // Angka lonceng disegarkan tiap 45 detik tanpa perlu reload halaman.
  useEffect(() => {
    const id = setInterval(() => {
      fetch('/api/notifications')
        .then((r) => (r.ok ? r.json() : null))
        .then((j: any) => j && setCount(j.unread))
        .catch(() => {});
    }, 45000);
    return () => clearInterval(id);
  }, []);
  // Segarkan juga saat aplikasi dibuka lagi dari latar belakang.
  useEffect(() => {
    const onVis = () => {
      if (document.hidden) return;
      fetch('/api/notifications')
        .then((r) => (r.ok ? r.json() : null))
        .then((j: any) => j && setCount(j.unread))
        .catch(() => {});
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  // Angka merah di ikon aplikasi (kalau web sudah dipasang ke layar HP / desktop).
  useEffect(() => {
    const nav = navigator as any;
    if (!nav.setAppBadge) return;
    (count > 0 ? nav.setAppBadge(count) : nav.clearAppBadge()).catch(() => {});
  }, [count]);
  // Perangkat ini sudah menyalakan push: pastikan push-nya terikat ke akun yang sedang login.
  useEffect(() => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => {
        if (sub) fetch('/api/push', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: sub.toJSON() }) }).catch(() => {});
      })
      .catch(() => {});
  }, []);
  let lastGroup = '';
  return (
    <nav className="nav" aria-label="Menu utama">
      {items.map((it) => {
        const head = it.group && it.group !== lastGroup ? <div className="nav-label" key={'g' + it.group}>{it.group}</div> : null;
        if (it.group) lastGroup = it.group;
        const active = path === it.href || (it.href !== '/' && path.startsWith(it.href + '/'));
        return [
          head,
          <Link prefetch={false} key={it.href} href={it.href} aria-current={active ? 'page' : undefined}>
            <span>{it.label}</span>
            {it.href === '/notifications' && count > 0 ? <span className="badge">{count > 99 ? '99+' : count}</span> : null}
          </Link>,
        ];
      })}
    </nav>
  );
}
