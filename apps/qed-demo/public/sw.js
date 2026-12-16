/*
 * QED's service worker (R17 platform lane). It makes QED installable and gives it an offline shell, and it does nothing else.
 *
 * THE RULE: it never touches an /api/ answer, and never keeps anything that shows money. It does not decide that by looking for
 * "/api/" and "money": it keeps only what is on one short ALLOW-LIST of files that are the same for everyone and carry no
 * account data (the built scripts and styles in /assets/, the fonts, the icons, and its own offline page). Everything else (a
 * page, an API answer, the event stream, a POST, another site's file) is left alone: the worker does not even answer it, the
 * browser fetches it as if no worker existed. A page is fetched from the network every time; only if the network itself is
 * down does the worker show /offline.html, a page that holds no account, balance or record.
 *
 * Update flow: a new worker installs beside the old one and WAITS; nothing changes under a person mid-task. The page learns of it
 * (the registration line in src/main.tsx raises the event "qed:update-ready", whose detail.apply() asks this worker to take over
 * and reloads once it has). Old caches are deleted when the new worker activates.
 */
// One cache per release: scripts/lib/stamp-sw.ts replaces the placeholder with a hash of the built files when the app is built
// (vite.config.ts), so a new release never reads an old release's cache and activation deletes the old one.
const VERSION = 'qed-shell-__QED_BUILD__'
// KILL SWITCH: ship this file with KILL = true (and nothing else changed) and every browser that updates to it clears every cache,
// unregisters the worker and reloads its pages, leaving QED exactly as if it had no worker. Then remove the registration line.
const KILL = false
const SHELL = ['/offline.html', '/offline.css', '/favicon.svg', '/icons/icon-192.png', '/icons/mark.svg']
// The ONLY paths this worker will keep. One pattern, no wildcard over folders that could hold data.
const KEEP = /^\/(assets\/[A-Za-z0-9._-]+|fonts\/[A-Za-z0-9._-]+|icons\/[A-Za-z0-9._-]+|favicon\.svg|offline\.html|offline\.css)$/

self.addEventListener('install', (event) => {
  if (KILL) { self.skipWaiting(); return } // the one case that does not wait: a kill must reach people at once
  // No skipWaiting here: the update waits for a person (the "message" handler below).
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)))
})

self.addEventListener('activate', (event) => {
  if (KILL) {
    event.waitUntil(caches.keys().then((names) => Promise.all(names.map((n) => caches.delete(n)))).then(() => self.registration.unregister()).then(() => self.clients.matchAll({ type: 'window' })).then((cs) => Promise.all(cs.map((c) => c.navigate(c.url)))))
    return
  }
  event.waitUntil(caches.keys().then((names) => Promise.all(names.filter((n) => n !== VERSION).map((n) => caches.delete(n)))))
})

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting()
})

/** A response is kept only if it is a plain, successful, same-origin answer that did not say it must not be stored. */
function keepable(res) {
  if (!res || res.status !== 200 || res.type !== 'basic') return false
  const cc = (res.headers.get('cache-control') || '').toLowerCase()
  return !cc.includes('no-store') && !cc.includes('private')
}

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (KILL) return
  // An address of the service (an API answer opened as a page, a provider's callback) is never ours, even as a page load.
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/hooks/')) return
  if (req.mode === 'navigate') {
    // A page: always the network's. Only a network that is down shows the offline page. An HTTP error is the server's answer and is shown.
    event.respondWith(fetch(req).catch(() => caches.match('/offline.html').then((r) => r || Response.error())))
    return
  }
  if (!KEEP.test(url.pathname)) return // not ours to answer: the browser's own fetch, with no worker in the way
  if (!url.pathname.startsWith('/assets/')) {
    // Icons, the favicon and the offline page: the server says "no-cache" (always check), so the network is asked first; the kept copy answers only when it cannot be reached.
    event.respondWith(caches.open(VERSION).then((cache) => fetch(req).then((res) => { if (keepable(res)) cache.put(req, res.clone()); return res }).catch(() => cache.match(req).then((hit) => hit || Response.error()))))
    return
  }
  event.respondWith(
    caches.open(VERSION).then((cache) =>
      cache.match(req).then((hit) => {
        if (hit) return hit
        return fetch(req).then((res) => {
          if (keepable(res)) cache.put(req, res.clone())
          return res
        })
      }),
    ),
  )
})
