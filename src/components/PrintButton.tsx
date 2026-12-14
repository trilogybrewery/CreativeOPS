'use client';

/** Membuka dialog cetak browser; di sana pilih "Simpan sebagai PDF". */
export default function PrintButton({ label }: { label: string }) {
  return <button className="btn pri" onClick={() => window.print()}>{label}</button>;
}
