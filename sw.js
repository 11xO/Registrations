const CACHE_NAME = 'teer-admin-v5';
const ASSETS = [
    './',
    './index.html',
    './logo.webp',
    './manifest.json'
];

function getAppScope() {
    return (self.registration && self.registration.scope) || `${self.location.origin}/`;
}

function safeNotificationURL(value) {
    const appScope = getAppScope();
    try {
        const target = new URL(typeof value === 'string' && value.trim() ? value : appScope, appScope);
        if (target.origin === self.location.origin) return target.href;
        if (target.hash && /^#[a-z0-9_?=&%-]{1,160}$/i.test(target.hash)) {
            return new URL(target.hash, appScope).href;
        }
    } catch {
        // Fall back to the admin dashboard scope.
    }
    return appScope;
}

function resolveNotificationAsset(value, fallbackFile) {
    const appScope = getAppScope();
    if (typeof value === 'string' && value.trim()) {
        try {
            const resolved = new URL(value.trim(), appScope);
            if (resolved.protocol === 'https:' || resolved.origin === self.location.origin) {
                return resolved.href;
            }
        } catch {
            // Fall through to local fallback asset.
        }
    }
    return new URL(fallbackFile, appScope).href;
}

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => {
            return cache.addAll(ASSETS).catch(() => {});
        })
    );
    self.skipWaiting();
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys().then((cacheNames) => {
            return Promise.all(
                cacheNames.map((cacheName) => {
                    if (cacheName !== CACHE_NAME) {
                        return caches.delete(cacheName);
                    }
                })
            );
        })
    );
    self.clients.claim();
});

function isStaticImageRequest(request) {
    const path = new URL(request.url).pathname.toLowerCase();
    return path.endsWith('.webp') || path.endsWith('.png') || path.endsWith('.ico');
}

self.addEventListener('fetch', (event) => {
    if (event.request.method !== 'GET') return;
    const url = event.request.url;

    if (
        url.includes('firebaseio.com') ||
        url.includes('googleapis.com') ||
        url.includes('gstatic.com') ||
        url.includes('firebase') ||
        url.includes('workers.dev')
    ) {
        return;
    }

    if (isStaticImageRequest(event.request)) {
        event.respondWith(
            caches.match(event.request).then((cachedResponse) => {
                if (cachedResponse) return cachedResponse;
                return fetch(event.request).then((response) => {
                    if (!response || response.status !== 200 || response.type !== 'basic') {
                        return response;
                    }
                    const responseToCache = response.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseToCache));
                    return response;
                }).catch(() => new Response('', { status: 408, statusText: 'Offline' }));
            })
        );
        return;
    }

    event.respondWith(
        fetch(event.request).then((response) => {
            if (response && response.status === 200 && response.type === 'basic') {
                const responseToCache = response.clone();
                caches.open(CACHE_NAME).then((cache) => cache.put(event.request, responseToCache));
            }
            return response;
        }).catch(() =>
            caches.match(event.request).then((cachedResponse) => {
                if (cachedResponse) return cachedResponse;
                if (event.request.destination === 'document') {
                    return caches.match('./index.html');
                }
                return new Response('', { status: 408, statusText: 'Offline' });
            })
        )
    );
});

self.addEventListener('push', (event) => {
    let payload = {};
    try {
        payload = event.data ? event.data.json() : {};
    } catch {
        payload = { body: event.data ? event.data.text() : '' };
    }
    if (!payload || typeof payload !== 'object') {
        payload = { body: String(payload || '') };
    }

    const notification = payload.notification && typeof payload.notification === 'object' ? payload.notification : {};
    const data = payload.data && typeof payload.data === 'object' ? payload.data : {};
    const kind = data.kind === 'driver' ? 'driver' : 'customer';
    const registrationId = data.registrationId || '';
    const title = notification.title || data.title || (kind === 'driver' ? '🛵 طلب تسجيل سائق جديد!' : '👤 طلب تسجيل عميل جديد!');
    const body = notification.body || data.body || 'تم استلام طلب تسجيل جديد في TEER';
    const icon = resolveNotificationAsset(notification.icon || data.icon, 'logo.webp');
    const badge = resolveNotificationAsset(notification.badge || data.badge, 'logo.webp');
    const tag = data.tag || notification.tag || (registrationId ? `admin-reg-${kind}-${registrationId}` : `admin-reg-${Date.now()}`);
    const url = safeNotificationURL(data.url || notification.click_action || `#registrations?type=${kind}&id=${encodeURIComponent(registrationId)}`);
    const appScope = getAppScope();

    const notifyPromise = self.registration.showNotification(title, {
        body,
        icon,
        badge,
        tag,
        renotify: true,
        requireInteraction: true,
        vibrate: [250, 100, 250],
        dir: 'rtl',
        lang: 'ar',
        actions: [
            { action: 'open', title: 'مراجعة الطلب' },
            { action: 'dismiss', title: 'إغلاق' }
        ],
        data: { url, registrationId, kind }
    });

    const broadcastPromise = self.clients.matchAll({ type: 'window', includeUncontrolled: true })
        .then((clientsList) => {
            for (const client of clientsList) {
                if (client.url.startsWith(appScope)) {
                    client.postMessage({ type: 'ADMIN_PUSH_RECEIVED', payload });
                }
            }
        })
        .catch(() => {});

    event.waitUntil(Promise.all([notifyPromise, broadcastPromise]));
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    if (event.action === 'dismiss') return;

    const appScope = getAppScope();
    const rawData = event.notification.data || {};
    const fcmMsg = rawData.FCM_MSG || {};
    const rawUrl = rawData.url || (fcmMsg.data && fcmMsg.data.url) || (fcmMsg.fcmOptions && fcmMsg.fcmOptions.link);
    const targetUrl = safeNotificationURL(rawUrl);

    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientsList) => {
            const existingClient = clientsList.find((client) => client.url.startsWith(appScope));
            if (existingClient) {
                return existingClient.navigate(targetUrl)
                    .catch(() => existingClient)
                    .then((client) => (client && client.focus ? client.focus() : existingClient.focus()));
            }
            return self.clients.openWindow(targetUrl);
        })
    );
});

self.addEventListener('message', (event) => {
    if (!event.data) return;
    if (event.data.type === 'SKIP_WAITING') {
        self.skipWaiting();
        return;
    }
    if (event.data.type === 'SHOW_NOTIFICATION') {
        const appScope = getAppScope();
        const kind = event.data.kind === 'driver' ? 'driver' : 'customer';
        const registrationId = event.data.registrationId || '';
        const icon = resolveNotificationAsset(event.data.icon, 'logo.webp');
        const badge = resolveNotificationAsset(event.data.badge, 'logo.webp');
        const tag = event.data.tag || (registrationId ? `admin-reg-${kind}-${registrationId}` : `admin-reg-${Date.now()}`);
        const url = safeNotificationURL(event.data.url || appScope);

        event.waitUntil(
            self.registration.showNotification(event.data.title || '🔔 طلب تسجيل جديد', {
                body: event.data.body || 'تم استلام طلب تسجيل جديد في TEER',
                icon,
                badge,
                tag,
                renotify: true,
                requireInteraction: true,
                vibrate: [250, 100, 250],
                dir: 'rtl',
                lang: 'ar',
                actions: [
                    { action: 'open', title: 'مراجعة الطلب' },
                    { action: 'dismiss', title: 'إغلاق' }
                ],
                data: { url, registrationId, kind }
            })
        );
    }
});
