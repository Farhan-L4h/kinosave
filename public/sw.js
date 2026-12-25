// Service worker minimal agar KinoSave bisa dipasang sebagai PWA (share target).
// Tidak menyimpan cache: semua permintaan selalu langsung ke jaringan.
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return
  event.respondWith(fetch(event.request))
})
