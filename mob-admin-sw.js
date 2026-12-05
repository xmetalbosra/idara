const CACHE_NAME = 'idara-mob-admin-sall-8001c-v390';
const APP_SHELL = [
    './',
    './index.html',
    './manifest.json',
    './css/mob-admin.css?v=purchase-order-default-price-dropdown-2',
    './css/balance-verification.css?v=cash-reconciliation-help-1',
    './js/mob-admin-helpers.js?v=single-user-audit-1',
    './js/user-backup-helpers.js?v=backup-summary-count-3',
    './js/pricingHelpers.js?v=pricing-helper-cleanup-1',
    './js/invoice-renderer.js?v=invoice-number-no-prefix-1',
    './js/purchase-order-helpers.js?v=purchase-order-default-price-dropdown-2',
    './js/purchase-order-renderer.js?v=purchase-order-ux-1',
    './js/mob-admin.js?v=account-verification-readonly-fix-1',
    './js/balance-verification.js?v=cash-reconciliation-help-1',
    './js/firebase-config.js?v=auth-persistence-init-1',
    './js/guest-local-store.js?v=purchase-orders-1',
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

function isFirebaseRequest(url) {
    return FIREBASE_HOSTS.includes(url.hostname) ||
        (url.hostname.endsWith('.googleapis.com') && url.hostname.includes('firebase'));
}

function isStaticRequest(request, url) {
    if (url.origin !== self.location.origin || isFirebaseRequest(url)) return false;
    if (request.method !== 'GET') return false;
    return ['document', 'script', 'style', 'image', 'font', 'manifest'].includes(request.destination) ||
        /\.(html?|css|js|mjs|json|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|otf)$/i.test(url.pathname);
}

self.addEventListener('install', event => {
    event.waitUntil(caches.open(CACHE_NAME).then(async cache => {
        for (const path of APP_SHELL) {
            const response = await fetch(new Request(path, { cache: 'no-cache' }));
            if (!response || !response.ok || response.type !== 'basic') {
                throw new Error('Unable to cache app shell resource: ' + path);
            }
            await cache.put(path, response.clone());
        }
    }).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
    event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', event => {
    const request = event.request;
    const url = new URL(request.url);

    if (!isStaticRequest(request, url)) return;

    const updateCache = fetch(request).then(async response => {
        if (response && response.ok && response.type === 'basic') {
            const cache = await caches.open(CACHE_NAME);
            await cache.put(request, response.clone()).catch(() => {});
        }
        return response;
    }).catch(() => null);

    event.respondWith((async () => {
        const cached = await caches.match(request).catch(() => null);
        if (cached) return cached;
        const updated = await updateCache;
        if (updated) return updated;
        if (request.mode === 'navigate') {
            const cachedIndex = await caches.match(new URL('./index.html', self.location.href).href).catch(() => null);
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
