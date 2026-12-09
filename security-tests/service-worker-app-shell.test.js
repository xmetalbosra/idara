import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const indexPath = fileURLToPath(new URL('../index.html', import.meta.url));
const workerPath = fileURLToPath(new URL('../mob-admin-sw.js', import.meta.url));
const [indexHtml, serviceWorker] = await Promise.all([
    readFile(indexPath, 'utf8'),
    readFile(workerPath, 'utf8')
]);
const appOrigin = 'https://idara-app-shell.test/';
const appUrl = new URL(appOrigin);

function normalizeAppShellPath(path) {
    const url = new URL(path, appOrigin);
    return url.origin === appUrl.origin ? url.pathname + url.search : url.href;
}

function readAppShellPaths(source) {
    const match = source.match(/const\s+APP_SHELL\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(match, 'Service Worker must declare an APP_SHELL array.');
    return new Set(Array.from(match[1].matchAll(/'([^']+)'/g), entry => normalizeAppShellPath(entry[1])));
}

function readExternalAppShellPaths(source) {
    const match = source.match(/const\s+EXTERNAL_APP_SHELL\s*=\s*new Set\(\[([\s\S]*?)\]\);/);
    assert.ok(match, 'Service Worker must declare its external App Shell resources.');
    return Array.from(match[1].matchAll(/'([^']+)'/g), entry => entry[1]);
}

function readExternalHtmlAssets(source) {
    const assets = new Set();
    const tags = source.matchAll(/<(script|link)\b[^>]*>/gi);

    for (const tagMatch of tags) {
        const attribute = tagMatch[1].toLowerCase() === 'link' ? 'href' : 'src';
        const attributeMatch = tagMatch[0].match(
            attribute === 'href'
                ? /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i
                : /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i
        );
        if (!attributeMatch) continue;

        const assetPath = attributeMatch[1] === undefined ? attributeMatch[2] : attributeMatch[1];
        const url = new URL(assetPath, appOrigin);
        if (url.origin !== appUrl.origin) assets.add(url.href);
    }

    return assets;
}

function readLocalHtmlAssets(source) {
    const assets = new Set();
    const tags = source.matchAll(/<(script|link|img)\b[^>]*>/gi);

    for (const tagMatch of tags) {
        const tagName = tagMatch[1].toLowerCase();
        const attribute = tagName === 'link' ? 'href' : 'src';
        const attributeMatch = tagMatch[0].match(
            attribute === 'href'
                ? /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i
                : /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i
        );
        if (!attributeMatch) continue;

        const assetPath = attributeMatch[1] === undefined ? attributeMatch[2] : attributeMatch[1];
        const url = new URL(assetPath, appOrigin);
        if (url.origin === new URL(appOrigin).origin) {
            assets.add(url.pathname + url.search);
        }
    }

    return assets;
}

test('all local script, style, manifest, and image links in index.html are cached by the Service Worker', () => {
    const appShellPaths = readAppShellPaths(serviceWorker);
    const requiredPaths = readLocalHtmlAssets(indexHtml);
    const missingPaths = Array.from(requiredPaths).filter(path => !appShellPaths.has(path)).sort();

    assert.deepEqual(missingPaths, [], 'Local index.html assets missing from APP_SHELL: ' + missingPaths.join(', '));
});

function createServiceWorkerHarness(options = {}) {
    const listeners = new Map();
    const cacheStores = options.cacheStores || new Map();
    const deletedCaches = [];
    const fetchedUrls = [];
    const loggedErrors = [];
    const lifecycleEvents = [];
    let skipWaitingCalled = false;
    let clientsClaimed = false;
    let offline = false;
    const installId = options.installId || 1;
    const metadataCacheName = 'idara-mob-admin-sall-metadata-v1';
    const activeCacheKey = new URL('__idara_active_cache__', appOrigin).href;
    const pendingCacheKey = new URL('__idara_pending_cache__', appOrigin).href;

    class WorkerRequest {
        constructor(input, requestOptions = {}) {
            this.url = new URL(typeof input === 'string' ? input : input.url, appOrigin).href;
            this.method = requestOptions.method || 'GET';
            this.cache = requestOptions.cache || 'default';
            this.mode = requestOptions.mode || 'cors';
            this.destination = requestOptions.destination || '';
        }
    }

    function cacheFor(name) {
        if (!cacheStores.has(name)) cacheStores.set(name, new Map());
        const entries = cacheStores.get(name);
        return {
            async put(request, response) {
                entries.set(new URL(typeof request === 'string' ? request : request.url, appOrigin).href, response);
            },
            async match(request) {
                return entries.get(new URL(typeof request === 'string' ? request : request.url, appOrigin).href) || null;
            },
            async delete(request) {
                return entries.delete(new URL(typeof request === 'string' ? request : request.url, appOrigin).href);
            }
        };
    }

    const caches = {
        async open(name) {
            return cacheFor(name);
        },
        async keys() {
            return Array.from(cacheStores.keys());
        },
        async delete(name) {
            deletedCaches.push(name);
            lifecycleEvents.push('delete:' + name);
            return cacheStores.delete(name);
        },
        async match(request) {
            for (const name of cacheStores.keys()) {
                const match = await cacheFor(name).match(request);
                if (match) return match;
            }
            return null;
        }
    };

    const self = {
        location: { origin: appUrl.origin, href: appOrigin },
        registration: { scope: appOrigin },
        clients: {
            async claim() {
                lifecycleEvents.push('claim');
                if (options.claimFails) throw new Error('Client claim failed');
                clientsClaimed = true;
            }
        },
        addEventListener(name, callback) { listeners.set(name, callback); },
        async skipWaiting() { skipWaitingCalled = true; }
    };
    const context = {
        self,
        caches,
        fetch: async request => {
            fetchedUrls.push(request.url);
            if (offline) throw new Error('Network unavailable');
            if (options.fetch) return options.fetch(request);
            return {
                ok: true,
                type: request.url.startsWith(appOrigin) ? 'basic' : 'cors',
                clone() { return this; }
            };
        },
        crypto: {
            getRandomValues(values) {
                values.fill(installId);
                return values;
            }
        },
        Uint32Array,
        Request: WorkerRequest,
        URL,
        Promise,
        Set,
        Response: class WorkerResponse {
            constructor(body, responseOptions = {}) {
                this.body = body;
                this.status = responseOptions.status || 200;
                this.statusText = responseOptions.statusText || 'OK';
                this.headers = responseOptions.headers || {};
                this.ok = this.status >= 200 && this.status < 300;
                this.type = responseOptions.type || 'basic';
            }
            clone() { return this; }
            async text() { return String(this.body); }
        },
        console: { error(...args) { loggedErrors.push(args); } }
    };
    vm.runInNewContext(serviceWorker, context, { filename: 'mob-admin-sw.js' });

    async function dispatch(name, eventProperties = {}) {
        const pending = [];
        const event = {
            ...eventProperties,
            waitUntil(promise) { pending.push(Promise.resolve(promise)); },
            respondWith(promise) { event.response = Promise.resolve(promise); }
        };
        listeners.get(name)(event);
        await Promise.all(pending);
        return event;
    }

    return {
        cacheStores,
        deletedCaches,
        fetchedUrls,
        loggedErrors,
        lifecycleEvents,
        dispatch,
        setOffline(value) { offline = value; },
        installCacheName() {
            return 'idara-mob-admin-sall-8001c-v512-install-' + installId.toString(16).repeat(4);
        },
        async activeCacheName() {
            const metadata = await cacheFor(metadataCacheName).match(activeCacheKey);
            return metadata ? metadata.text() : null;
        },
        async pendingCacheName() {
            const metadata = await cacheFor(metadataCacheName).match(pendingCacheKey);
            return metadata ? metadata.text() : null;
        },
        get skipWaitingCalled() { return skipWaitingCalled; },
        get clientsClaimed() { return clientsClaimed; }
    };
}

test('activation claims clients before removing old app caches and preserves unrelated caches', async () => {
    const harness = createServiceWorkerHarness();
    await harness.dispatch('install');
    const activeCacheName = harness.installCacheName();
    harness.cacheStores.set('idara-mob-admin-sall-8001c-v408', new Map());
    harness.cacheStores.set('idara-mob-admin-sall-8001c-v409-install-old', new Map());
    harness.cacheStores.set('another-app-cache-v1', new Map());
    harness.cacheStores.set('shared-library-cache', new Map());

    await harness.dispatch('activate');

    assert.deepEqual(harness.deletedCaches, [
        'idara-mob-admin-sall-8001c-v408',
        'idara-mob-admin-sall-8001c-v409-install-old'
    ]);
    assert.deepEqual(Array.from(harness.cacheStores.keys()).sort(), [
        activeCacheName,
        'another-app-cache-v1',
        'idara-mob-admin-sall-metadata-v1',
        'shared-library-cache'
    ].sort());
    assert.equal(await harness.activeCacheName(), activeCacheName);
    assert.equal(await harness.pendingCacheName(), null);
    assert.equal(harness.clientsClaimed, true);
    assert.ok(harness.lifecycleEvents.indexOf('claim') <
        harness.lifecycleEvents.indexOf('delete:idara-mob-admin-sall-8001c-v408'));
});

test('installation precaches local and external App Shell resources before activation', async () => {
    const harness = createServiceWorkerHarness();

    await harness.dispatch('install');

    const cacheEntries = harness.cacheStores.get(harness.installCacheName());
    const appShellUrls = Array.from(readAppShellPaths(serviceWorker), path => new URL(path, appOrigin).href);
    const externalUrls = readExternalAppShellPaths(serviceWorker);
    const htmlExternalUrls = readExternalHtmlAssets(indexHtml);
    for (const url of [...appShellUrls, ...externalUrls]) {
        assert.ok(cacheEntries.has(url), 'App Shell resource was not precached: ' + url);
    }
    for (const url of htmlExternalUrls) {
        assert.ok(externalUrls.includes(url), 'External index.html resource missing from App Shell: ' + url);
    }
    assert.equal(harness.skipWaitingCalled, true);
    assert.ok(externalUrls.some(url => url.includes('firebasejs/9.22.0/firebase-app-compat.js')));
    assert.ok(externalUrls.some(url => url.includes('font-awesome/6.4.0/css/all.min.css')));
    assert.ok(externalUrls.every(url => harness.fetchedUrls.includes(url)));
    assert.ok(Array.from(htmlExternalUrls).every(url => {
        const escapedUrl = url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return new RegExp('<(?:script|link)\\b(?=[^>]*(?:src|href)="' + escapedUrl + '")(?=[^>]*crossorigin="anonymous")[^>]*>', 'i').test(indexHtml);
    }));
    assert.equal(await harness.activeCacheName(), null);
    assert.equal(await harness.pendingCacheName(), harness.installCacheName());
});

test('a same-version failed install removes only its staging cache and leaves the active cache usable offline', async () => {
    const failedUrl = readExternalAppShellPaths(serviceWorker)[0];
    const cacheStores = new Map();
    const activeWorker = createServiceWorkerHarness({ cacheStores, installId: 1 });
    await activeWorker.dispatch('install');
    await activeWorker.dispatch('activate');
    const activeCacheName = await activeWorker.activeCacheName();
    const activeCacheEntries = new Map(cacheStores.get(activeCacheName));
    const otherAppCacheName = 'another-app-cache-v1';
    cacheStores.set(otherAppCacheName, new Map());

    const failedWorker = createServiceWorkerHarness({
        cacheStores,
        installId: 2,
        fetch: async request => {
            if (request.url === failedUrl) throw new Error('CDN unavailable');
            return {
                ok: true,
                type: request.url.startsWith(appOrigin) ? 'basic' : 'opaque',
                clone() { return this; }
            };
        }
    });

    await assert.rejects(failedWorker.dispatch('install'), /CDN unavailable/);

    assert.notEqual(failedWorker.installCacheName(), activeCacheName);
    assert.equal(
        failedWorker.installCacheName().split('-install-')[0],
        activeCacheName.split('-install-')[0]
    );
    assert.ok(failedWorker.installCacheName().startsWith('idara-mob-admin-sall-8001c-v512-install-'));
    assert.deepEqual(failedWorker.deletedCaches, [failedWorker.installCacheName()]);
    assert.ok(cacheStores.has(activeCacheName));
    assert.deepEqual(cacheStores.get(activeCacheName), activeCacheEntries);
    assert.equal(await failedWorker.activeCacheName(), activeCacheName);
    assert.equal(await failedWorker.pendingCacheName(), null);
    assert.ok(cacheStores.has(otherAppCacheName));
    assert.equal(failedWorker.skipWaitingCalled, false);
    assert.equal(failedWorker.loggedErrors.length, 1);

    activeWorker.setOffline(true);
    const offlineEvent = await activeWorker.dispatch('fetch', {
        request: {
            url: new URL('./index.html', appOrigin).href,
            method: 'GET',
            mode: 'navigate',
            destination: 'document'
        }
    });
    assert.ok(await offlineEvent.response);
    assert.deepEqual(cacheStores.get(activeCacheName), activeCacheEntries);

    const retryWorker = createServiceWorkerHarness({ cacheStores, installId: 3 });
    await retryWorker.dispatch('install');
    assert.equal(await retryWorker.activeCacheName(), activeCacheName);
    assert.ok(cacheStores.has(activeCacheName));

    await retryWorker.dispatch('activate');

    const retriedActiveCacheName = await retryWorker.activeCacheName();
    assert.notEqual(retriedActiveCacheName, activeCacheName);
    assert.ok(cacheStores.has(retriedActiveCacheName));
    assert.ok(!cacheStores.has(activeCacheName));
    assert.ok(cacheStores.has(otherAppCacheName));
    assert.ok(retryWorker.lifecycleEvents.indexOf('claim') <
        retryWorker.lifecycleEvents.indexOf('delete:' + activeCacheName));
});

test('an activation failure restores the old cache pointer and preserves the old cache', async () => {
    const cacheStores = new Map();
    const activeWorker = createServiceWorkerHarness({ cacheStores, installId: 1 });
    await activeWorker.dispatch('install');
    await activeWorker.dispatch('activate');
    const activeCacheName = await activeWorker.activeCacheName();
    const activeCacheEntries = new Map(cacheStores.get(activeCacheName));

    const failedActivation = createServiceWorkerHarness({ cacheStores, installId: 2, claimFails: true });
    await failedActivation.dispatch('install');
    const failedActivationCacheName = failedActivation.installCacheName();

    await assert.rejects(failedActivation.dispatch('activate'), /Client claim failed/);

    assert.equal(await failedActivation.activeCacheName(), activeCacheName);
    assert.ok(cacheStores.has(activeCacheName));
    assert.deepEqual(cacheStores.get(activeCacheName), activeCacheEntries);
    assert.ok(!cacheStores.has(failedActivationCacheName));
    assert.deepEqual(failedActivation.deletedCaches, [failedActivationCacheName]);
});

test('a failed external HTTP response cleans only the incomplete staging cache', async () => {
    const failedUrl = readExternalAppShellPaths(serviceWorker)[0];
    const cacheStores = new Map();
    const activeWorker = createServiceWorkerHarness({ cacheStores, installId: 1 });
    await activeWorker.dispatch('install');
    await activeWorker.dispatch('activate');
    const activeCacheName = await activeWorker.activeCacheName();
    const activeCacheEntries = new Map(cacheStores.get(activeCacheName));
    const harness = createServiceWorkerHarness({
        cacheStores,
        installId: 2,
        fetch: async request => ({
            ok: request.url !== failedUrl,
            type: request.url.startsWith(appOrigin) ? 'basic' : 'cors',
            status: request.url === failedUrl ? 503 : 200,
            clone() { return this; }
        })
    });

    await assert.rejects(harness.dispatch('install'), /Unable to cache app shell resource/);

    assert.deepEqual(harness.deletedCaches, [harness.installCacheName()]);
    assert.equal(harness.skipWaitingCalled, false);
    assert.ok(cacheStores.has(activeCacheName));
    assert.deepEqual(cacheStores.get(activeCacheName), activeCacheEntries);
});

test('cached App Shell documents, scripts, styles, and CDN dependencies are served when offline', async () => {
    const harness = createServiceWorkerHarness();
    await harness.dispatch('install');
    await harness.dispatch('activate');
    const activeCacheName = await harness.activeCacheName();
    assert.ok(activeCacheName);
    harness.setOffline(true);
    const offlineRequest = url => {
        const path = new URL(url).pathname;
        const isNavigation = path === '/' || path === '/index.html';
        return {
            url,
            method: 'GET',
            mode: isNavigation ? 'navigate' : 'cors',
            destination: isNavigation ? 'document' : url.endsWith('.css') ? 'style' : url.endsWith('.js') ? 'script' : 'document'
        };
    };

    for (const url of [
        new URL('./index.html', appOrigin).href,
        new URL('./js/mob-admin.js?v=local-image-lifecycle-1', appOrigin).href,
        'https://www.gstatic.com/firebasejs/9.22.0/firebase-app-compat.js',
        'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css'
    ]) {
        const event = await harness.dispatch('fetch', { request: offlineRequest(url) });
        const response = await event.response;
        assert.equal(response.type, url.startsWith(appOrigin) ? 'basic' : 'cors');
    }
    assert.ok(harness.cacheStores.has(activeCacheName));
});
