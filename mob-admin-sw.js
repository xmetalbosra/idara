const APP_CACHE_PREFIX = 'idara-mob-admin-sall-';
const CACHE_NAME = APP_CACHE_PREFIX + '8001c-v501';
const CACHE_METADATA_NAME = APP_CACHE_PREFIX + 'metadata-v1';
const ACTIVE_CACHE_KEY = new URL('__idara_active_cache__', self.registration.scope).href;
const PENDING_CACHE_KEY = new URL('__idara_pending_cache__', self.registration.scope).href;
const INSTALL_CACHE_NAME = CACHE_NAME + '-install-' +
    Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16)).join('');
const EXTERNAL_APP_SHELL = new Set([
    'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css',
    'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/webfonts/fa-brands-400.woff2',
    'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/webfonts/fa-regular-400.woff2',
    'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/webfonts/fa-solid-900.woff2',
    'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/webfonts/fa-v4compatibility.woff2',
    'https://www.gstatic.com/firebasejs/9.22.0/firebase-app-compat.js',
    'https://www.gstatic.com/firebasejs/9.22.0/firebase-auth-compat.js',
    'https://www.gstatic.com/firebasejs/9.22.0/firebase-firestore-compat.js'
]);
const APP_SHELL = [
    './',
    './index.html',
    './manifest.json',
    ...EXTERNAL_APP_SHELL,
    './css/mob-admin.css?v=company-social-platforms-stack-1',
    './css/balance-verification.css?v=cash-reconciliation-help-6',
    './js/mob-admin-helpers.js?v=currency-input-formatting-1',
    './js/user-backup-helpers.js?v=backup-missing-media-1',
    './js/pricingHelpers.js?v=pricing-helper-cleanup-1',
    './js/invoice-renderer.js?v=invoice-number-no-prefix-1',
    './js/purchase-order-helpers.js?v=purchase-order-currency-precision-3',
    './js/purchase-order-renderer.js?v=purchase-order-ux-5',
    './js/mob-admin.js?v=pending-registration-profile-save-1',
    './js/balance-verification.js?v=no-auto-keyboard-1',
    './js/firebase-config.js?v=firebase-project-idara-c96de-1',
    './js/guest-local-store.js?v=local-image-lifecycle-1',
    './js/local-image-lifecycle.js?v=local-image-lifecycle-1',
    './js/firestore-online-writes.js?v=offline-readonly-2',
    './fonts/Cairo-Regular.woff2',
    './icons/icon-180.png',
    './icons/icon-192.png',
    './icons/icon-512.png',
    './mob-admin-sw.js'
];

const FIREBASE_HOSTS = [
    'firestore.googleapis.com',
    'identitytoolkit.googleapis.com'
];

let activeCacheName = null;

function isFirebaseRequest(url) {
    return FIREBASE_HOSTS.includes(url.hostname) ||
        (url.hostname.endsWith('.googleapis.com') && url.hostname.includes('firebase'));
}

function isStaticRequest(request, url) {
    if (request.method !== 'GET') return false;
    if (url.origin !== self.location.origin) return EXTERNAL_APP_SHELL.has(url.href);
    if (isFirebaseRequest(url)) return false;
    return ['document', 'script', 'style', 'image', 'font', 'manifest'].includes(request.destination) ||
        /\.(html?|css|js|mjs|json|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|otf)$/i.test(url.pathname);
}

async function openActiveCache() {
    if (activeCacheName) return caches.open(activeCacheName);

    const metadata = await caches.open(CACHE_METADATA_NAME);
    const activeCache = await metadata.match(ACTIVE_CACHE_KEY);
    if (!activeCache) return null;

    const cacheName = await activeCache.text();
    if (!cacheName.startsWith(APP_CACHE_PREFIX) || cacheName === CACHE_METADATA_NAME) {
        throw new Error('The active app cache pointer is invalid.');
    }

    activeCacheName = cacheName;
    return caches.open(activeCacheName);
}

async function clearPendingCachePointer(cacheName) {
    const metadata = await caches.open(CACHE_METADATA_NAME);
    const pendingCache = await metadata.match(PENDING_CACHE_KEY);
    if (pendingCache && await pendingCache.text() === cacheName) {
        await metadata.delete(PENDING_CACHE_KEY);
    }
}

self.addEventListener('install', event => {
    event.waitUntil((async () => {
        try {
            const cache = await caches.open(INSTALL_CACHE_NAME);
            for (const path of APP_SHELL) {
                const url = new URL(path, self.location.href);
                const options = { cache: 'no-cache' };
                if (url.origin !== self.location.origin) options.mode = 'cors';
                const request = new Request(url.href, options);
                const response = await fetch(request);
                if (!response || !response.ok || !['basic', 'cors'].includes(response.type)) {
                    throw new Error('Unable to cache app shell resource: ' + path);
                }
                await cache.put(request, response.clone());
            }

            const metadata = await caches.open(CACHE_METADATA_NAME);
            await metadata.put(PENDING_CACHE_KEY, new Response(INSTALL_CACHE_NAME));
            await self.skipWaiting();
        } catch (error) {
            try {
                await caches.delete(INSTALL_CACHE_NAME);
                await clearPendingCachePointer(INSTALL_CACHE_NAME);
            } catch (cleanupError) {
                console.error('Unable to remove the failed installation cache:', cleanupError);
            }
            console.error('Service Worker installation failed while caching the app shell.', error);
            throw error;
        }
    })());
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const metadata = await caches.open(CACHE_METADATA_NAME);
        const pendingCache = await metadata.match(PENDING_CACHE_KEY);
        if (!pendingCache) {
            throw new Error('No completed app cache is available to activate.');
        }

        const nextCacheName = await pendingCache.text();
        if (!nextCacheName.startsWith(CACHE_NAME + '-install-')) {
            throw new Error('The pending app cache pointer is invalid.');
        }

        const nextCache = await caches.open(nextCacheName);
        for (const path of APP_SHELL) {
            const request = new Request(new URL(path, self.location.href).href);
            const response = await nextCache.match(request);
            if (!response || !response.ok) {
                throw new Error('The pending app cache is incomplete: ' + path);
            }
        }

        const previousCache = await metadata.match(ACTIVE_CACHE_KEY);
        const previousCacheName = previousCache ? await previousCache.text() : null;
        await metadata.put(ACTIVE_CACHE_KEY, new Response(nextCacheName));

        try {
            await self.clients.claim();
        } catch (error) {
            try {
                if (previousCacheName) {
                    await metadata.put(ACTIVE_CACHE_KEY, new Response(previousCacheName));
                } else {
                    await metadata.delete(ACTIVE_CACHE_KEY);
                }
                await clearPendingCachePointer(nextCacheName);
                await caches.delete(nextCacheName);
            } catch (cleanupError) {
                console.error('Unable to roll back the pending app cache activation:', cleanupError);
            }
            throw error;
        }

        activeCacheName = nextCacheName;
        try {
            await metadata.delete(PENDING_CACHE_KEY);
        } catch (error) {
            console.error('Unable to clear the activated app cache pointer:', error);
        }

        const oldAppCaches = (await caches.keys()).filter(key =>
            key.startsWith(APP_CACHE_PREFIX) &&
            key !== activeCacheName &&
            key !== CACHE_METADATA_NAME
        );
        await Promise.all(oldAppCaches.map(async key => {
            try {
                await caches.delete(key);
            } catch (error) {
                console.error('Unable to remove an old app cache:', key, error);
            }
        }));
    })().catch(error => {
        console.error('Service Worker activation failed.', error);
        throw error;
    }));
});

self.addEventListener('fetch', event => {
    const request = event.request;
    const url = new URL(request.url);

    if (!isStaticRequest(request, url)) return;

    const updateCache = fetch(request).then(async response => {
        if (response && response.ok && ['basic', 'cors'].includes(response.type)) {
            try {
                const cache = await openActiveCache();
                if (cache) await cache.put(request, response.clone());
            } catch (error) {
                console.error('Unable to update the active app cache:', error);
            }
        }
        return response;
    }).catch(() => null);

    event.respondWith((async () => {
        let cache = null;
        try {
            cache = await openActiveCache();
        } catch (error) {
            console.error('Unable to open the active app cache:', error);
        }

        const cached = cache ? await cache.match(request).catch(() => null) : null;
        if (cached) return cached;

        const updated = await updateCache;
        if (updated) return updated;

        if (request.mode === 'navigate') {
            const cachedIndex = cache
                ? await cache.match(new URL('./index.html', self.location.href).href).catch(() => null)
                : null;
            if (cachedIndex) return cachedIndex;
        }

        return new Response('التطبيق غير متاح دون اتصال. اتصل بالإنترنت ثم أعد تحميل الصفحة.', {
            status: 503,
            statusText: 'Offline',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
        });
    })());
    event.waitUntil(updateCache.then(() => undefined));
});
