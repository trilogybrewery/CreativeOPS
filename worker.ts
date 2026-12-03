// Entry Worker: aplikasi Next.js (hasil build OpenNext) + Cron Trigger untuk reminder terjadwal.
// @ts-ignore file ini dibuat saat build
import handler from './.open-next/worker.js';

export default {
  fetch: handler.fetch,
  async scheduled(_event: ScheduledController, env: CloudflareEnv, ctx: ExecutionContext) {
    ctx.waitUntil(handler.fetch(new Request('https://cron.internal/api/cron', { method: 'POST' }), env, ctx));
  },
} satisfies ExportedHandler<CloudflareEnv>;
