'use client';

import { useEffect, useState } from 'react';

type Kind = 'image' | 'video' | 'pdf';

/*
 * Tombol pembuka preview penuh. Membungkus thumbnail atau nama file: diklik, file tampil
 * besar di atas halaman (foto, video yang bisa diputar, atau PDF). Tutup dengan Esc,
 * tombol ✕, atau klik area gelap.
 */
export default function FilePreview({ src, name, kind, className, children }: { src: string; name: string; kind: Kind; className?: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open]);

  return (
    <>
      <button type="button" className={`pv-open${className ? ' ' + className : ''}`} onClick={() => setOpen(true)} title={`Lihat ${name}`}>
        {children}
      </button>
      {open ? (
        <div className="pv" role="dialog" aria-modal="true" aria-label={name} onClick={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="pv-bar">
            <span className="pv-name">{name}</span>
            <a className="btn sm" href={`${src}?dl=1`}>Unduh</a>
            <button type="button" className="btn sm" onClick={() => setOpen(false)} aria-label="Tutup preview" autoFocus>✕</button>
          </div>
          <div className="pv-body" onClick={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
            {kind === 'image' ? <img src={src} alt={name} /> : null}
            {kind === 'video' ? <video src={src} controls autoPlay playsInline /> : null}
            {kind === 'pdf' ? <iframe src={src} title={name} /> : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
