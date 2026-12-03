import { initOpenNextCloudflareForDev } from '@opennextjs/cloudflare';

/** @type {import('next').NextConfig} */
const nextConfig = {};

export default nextConfig;

// Supaya `next dev` bisa memakai D1 dan R2 versi lokal (lihat wrangler.jsonc).
initOpenNextCloudflareForDev();
