import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/firebase-config.js', import.meta.url), 'utf8');
const cleanupKey = 'idaraFirestoreOnlineWritesV1:idara-c96de';
const initializedKey = 'idaraFirestorePersistenceInitializedV1:idara-c96de';

function loadFirebaseConfig(options = {}) {
    const storage = options.storage || new Map();
    const calls = [];
    const firestore = {
        clearPersistence: async () => {
            calls.push('clear');
            if (options.clearError) throw options.clearError;
        },
        enablePersistence: async settings => {
            calls.push({ type: 'enable', settings });
            if (options.enableError) throw options.enableError;
        }
    };
    const auth = { setPersistence: async () => {} };
    const authNamespace = function () { return auth; };
    authNamespace.Auth = { Persistence: { LOCAL: 'local' } };
    const app = {
        name: 'idara-c96de',
        auth: () => auth,
        firestore: () => firestore
    };
    const firebase = {
        apps: [app],
        auth: authNamespace,
        initializeApp: () => { throw new Error('Unexpected Firebase initialization.'); }
    };
    const localStorage = {
        getItem: key => {
            if (options.storageReadError) throw options.storageReadError;
            return storage.has(key) ? storage.get(key) : null;
        },
        setItem: (key, value) => {
            if (options.storageWriteErrorFor === key) throw new Error('Storage write failed.');
            storage.set(key, String(value));
            calls.push({ type: 'mark', key });
        }
    };
    const window = { firebase };
    const context = vm.createContext({
        window,
        localStorage,
        console: { warn() {}, error() {} },
        Promise
    });

    vm.runInContext(source, context, { filename: 'firebase-config.js' });

    return {
        window,
        storage,
        calls,
        ready: window.firebaseDbPersistenceReady
    };
}

function enableCall(calls) {
    return calls.find(call => call && call.type === 'enable');
}

test('first initialization clears old persistence once, enables persistence, then records completion', async () => {
    const storage = new Map();
    const app = loadFirebaseConfig({ storage });

    assert.equal(await app.ready, true);
    assert.deepEqual(app.calls.map(call => typeof call === 'string' ? call : call.type), [
        'clear',
        'mark',
        'enable',
        'mark'
    ]);
    assert.ok(
        app.calls.findIndex(call => call && call.key === initializedKey) >
            app.calls.findIndex(call => call && call.type === 'enable')
    );
    assert.equal(enableCall(app.calls).settings.synchronizeTabs, true);
    assert.equal(storage.get(cleanupKey), '1');
    assert.equal(storage.get(initializedKey), '1');
});

test('subsequent initialization keeps persistent storage without clearing it again', async () => {
    const storage = new Map();
    const firstRun = loadFirebaseConfig({ storage });
    assert.equal(await firstRun.ready, true);

    const secondRun = loadFirebaseConfig({ storage });
    assert.equal(await secondRun.ready, true);
    assert.equal(secondRun.calls.some(call => call === 'clear'), false);
    assert.equal(enableCall(secondRun.calls).settings.synchronizeTabs, true);
});

test('a failed cleanup is surfaced and does not mark cleanup or initialization complete', async () => {
    const storage = new Map();
    const app = loadFirebaseConfig({ storage, clearError: new Error('cleanup failed') });
    const result = await app.ready;

    assert.equal(result.error.code, 'local/legacy-cache-cleanup-failed');
    assert.equal(app.calls.some(call => call && call.type === 'enable'), false);
    assert.equal(storage.has(cleanupKey), false);
    assert.equal(storage.has(initializedKey), false);
});

test('a failed persistence initialization is surfaced and retries without repeating successful cleanup', async () => {
    const storage = new Map();
    const failedRun = loadFirebaseConfig({ storage, enableError: new Error('persistence unavailable') });
    const failedResult = await failedRun.ready;

    assert.equal(failedResult.error.code, 'local/persistence-initialization-failed');
    assert.equal(storage.get(cleanupKey), '1');
    assert.equal(storage.has(initializedKey), false);

    const retry = loadFirebaseConfig({ storage });
    assert.equal(await retry.ready, true);
    assert.equal(retry.calls.some(call => call === 'clear'), false);
    assert.equal(storage.get(initializedKey), '1');
});

test('storage failures are explicit and leave initialization incomplete', async () => {
    const readFailure = loadFirebaseConfig({ storageReadError: new Error('storage unavailable') });
    const readResult = await readFailure.ready;
    assert.equal(readResult.error.code, 'local/storage-unavailable');
    assert.equal(readFailure.calls.length, 0);

    const cleanupStorage = new Map();
    const cleanupMarkerFailure = loadFirebaseConfig({
        storage: cleanupStorage,
        storageWriteErrorFor: cleanupKey
    });
    const cleanupMarkerResult = await cleanupMarkerFailure.ready;
    assert.equal(cleanupMarkerResult.error.code, 'local/storage-unavailable');
    assert.equal(cleanupMarkerFailure.calls.some(call => call && call.type === 'enable'), false);
    assert.equal(cleanupStorage.has(initializedKey), false);

    const storage = new Map();
    const writeFailure = loadFirebaseConfig({ storage, storageWriteErrorFor: initializedKey });
    const writeResult = await writeFailure.ready;
    assert.equal(writeResult.error.code, 'local/storage-unavailable');
    assert.equal(storage.get(cleanupKey), '1');
    assert.equal(storage.has(initializedKey), false);
});
