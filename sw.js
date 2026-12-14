const CACHE_NAME = 'luxvoice-online-only-v15';
self.addEventListener('install', () => {
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request, { cache: 'no-store' }).catch(() => {
      return new Response(
        '<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline Not Supported</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0c14;color:#fde68a;font-family:sans-serif;text-align:center;padding:24px}.card{max-width:340px;padding:28px 22px;border-radius:24px;border:1px solid rgba(212,175,55,0.45);background:#121420}</style></head><body><div class="card"><h2>📡 Internet Connection Required</h2><p style="color:#cbd5e1;font-size:13px;line-height:1.5">LUX VOICE CHAT ROOM is not supported offline. Please connect to Wi-Fi or mobile data and try again.</p><button onclick="location.reload()" style="margin-top:14px;padding:10px 20px;border-radius:999px;border:none;background:linear-gradient(135deg,#f5d061,#d4af37);color:#140e02;font-weight:800;cursor:pointer">Retry Connection</button></div></body></html>',
        { status: 503, statusText: 'Offline Not Supported', headers: { 'Content-Type': 'text/html; charset=utf-8' } }
      );
    })
  );
});
