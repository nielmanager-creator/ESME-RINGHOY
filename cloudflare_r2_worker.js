// Cloudflare R2 Upload Worker for LUX VOICE CHAT ROOM (v121)
// Setup:
// 1. Cloudflare Dashboard -> R2 -> Create bucket (e.g. "lux-voice-media")
// 2. Enable Public Development URL (https://pub-xxxx.r2.dev) or bind a custom domain
// 3. Workers & Pages -> Create Worker -> paste this code -> Settings -> Bindings -> add R2 bucket as R2_BUCKET
// 4. Optional: add Environment Variable PUBLIC_BASE_URL (https://pub-xxxx.r2.dev) and UPLOAD_TOKEN
// 5. Paste the Worker URL into LUX VOICE CHAT ROOM -> CEO Command Center -> Cloudflare R2 / S3 Media Storage

const MAX_BYTES = 10 * 1024 * 1024; // 10 MB cap
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Lux-Key',
};

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS });
    }
    if (request.method !== 'POST') {
      return new Response(JSON.stringify({ error: 'Method not allowed' }), {
        status: 405,
        headers: { ...CORS, 'Content-Type': 'application/json' },
      });
    }

    if (env.UPLOAD_TOKEN) {
      const auth = request.headers.get('Authorization') || '';
      if (auth !== `Bearer ${env.UPLOAD_TOKEN}`) {
        return new Response(JSON.stringify({ error: 'Unauthorized' }), {
          status: 401,
          headers: { ...CORS, 'Content-Type': 'application/json' },
        });
      }
    }

    const contentType = request.headers.get('Content-Type') || 'image/webp';
    if (!contentType.startsWith('image/')) {
      return new Response(JSON.stringify({ error: 'Only image uploads allowed' }), {
        status: 400,
        headers: { ...CORS, 'Content-Type': 'application/json' },
      });
    }

    const url = new URL(request.url);
    const rawKey = url.searchParams.get('key') || request.headers.get('X-Lux-Key') || `uploads/lux_${Date.now()}.webp`;
    const key = rawKey.replace(/[^a-zA-Z0-9/._-]/g, '_').replace(/^\/+/, '');

    const buf = await request.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > MAX_BYTES) {
      return new Response(JSON.stringify({ error: 'File empty or exceeds 10 MB' }), {
        status: 413,
        headers: { ...CORS, 'Content-Type': 'application/json' },
      });
    }

    await env.R2_BUCKET.put(key, buf, {
      httpMetadata: { contentType, cacheControl: 'public, max-age=31536000, immutable' },
    });

    const base = String(env.PUBLIC_BASE_URL || 'https://pub-6db2d214ed2f4bf6b458c4bfc02e71de.r2.dev').replace(/\/+$/, '');
    const publicUrl = base ? `${base}/${key}` : '';
    return new Response(JSON.stringify({ ok: true, key, url: publicUrl }), {
      status: 200,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    });
  },
};
