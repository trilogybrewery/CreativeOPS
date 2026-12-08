import { bucket, Row } from './db';

// Nama folder per kategori di bucket R2, supaya rapi kalau dibuka dari dashboard.
export const CATEGORY_DIR: Record<string, string> = {
  reference: '1-referensi',
  preview: '2-preview',
  fa: '3-final-artwork',
};
export const CATEGORY_LABEL: Record<string, string> = {
  reference: 'Referensi',
  preview: 'Preview hasil',
  fa: 'File FA (final artwork)',
};

function slug(s: string) {
  return (
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'ticket'
  );
}
export function safeName(name: string) {
  const base = String(name || 'file').split(/[\\/]/).pop()!.replace(/[\u0000-\u001f<>:"/\\|?*]+/g, '_').trim();
  return (base || 'file').slice(0, 180);
}
function extOf(name: string) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i) : '';
}

/** Kunci R2 baru yang belum dipakai: <tahun>/<id>-<judul>/<kategori>/<nama file>. */
export async function newFileKey(t: Row, category: string, name: string): Promise<{ key: string; name: string }> {
  const year = String(t.created_at || new Date().toISOString()).slice(0, 4);
  const dir = `${year}/${String(t.id).padStart(5, '0')}-${slug(t.title)}/${CATEGORY_DIR[category]}`;
  const clean = safeName(name);
  const ext = extOf(clean);
  const stem = clean.slice(0, clean.length - ext.length);
  let candidate = clean;
  for (let i = 2; await bucket().head(`${dir}/${candidate}`); i++) candidate = `${stem} (${i})${ext}`;
  return { key: `${dir}/${candidate}`, name: candidate };
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', m4v: 'video/x-m4v',
  pdf: 'application/pdf',
};
export function mimeOf(name: string) {
  const ext = extOf(name).slice(1).toLowerCase();
  return MIME[ext] || 'application/octet-stream';
}
export function kindOf(name: string): 'image' | 'video' | 'pdf' | 'file' {
  const m = mimeOf(name);
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('video/')) return 'video';
  if (m === 'application/pdf') return 'pdf';
  return 'file';
}
export function fmtSize(n: number) {
  if (n >= 1073741824) return (n / 1073741824).toFixed(1) + ' GB';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  return Math.max(1, Math.round(n / 1024)) + ' KB';
}
/** Batas ukuran upload. Cloudflare membatasi body request 100 MB, jadi tidak bisa lebih dari itu. */
export const MAX_UPLOAD_MB = Math.min(Number(process.env.MAX_UPLOAD_MB) || 95, 95);

/*
 * File dikirim ke browser lewat Worker, dan file besar menghabiskan jatah CPU Cloudflare free plan.
 * Karena itu thumbnail hanya dimuat otomatis untuk gambar kecil, dan preview di dalam halaman
 * hanya untuk file sampai PREVIEW_MAX_MB; di atas itu file hanya bisa diunduh.
 */
export const THUMB_MAX_MB = 2;
export const PREVIEW_MAX_MB = 10;
const MB = 1024 * 1024;
export const canThumb = (size: number) => size > 0 && size <= THUMB_MAX_MB * MB;
export const canPreview = (size: number) => size > 0 && size <= PREVIEW_MAX_MB * MB;
