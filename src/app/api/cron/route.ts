import { tick } from '@/lib/scheduler';

export const dynamic = 'force-dynamic';

/** Dipanggil Cron Trigger (worker.ts). Aman kalau terpanggil dari luar: hanya jalan sekali per menit dan tiap pesan punya dedupe. */
export async function POST() {
  return Response.json(await tick());
}
