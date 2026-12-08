import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';

const sourcePath = fileURLToPath(new URL('../js/local-image-lifecycle.js', import.meta.url));
const source = await readFile(sourcePath, 'utf8');
const sandbox = {
    window: { crypto: webcrypto, TextEncoder },
    TextEncoder,
    Uint8Array,
    Array,
    Set,
    Map,
    Promise,
    Date,
    Math,
    Number,
    String,
    TypeError,
    Object,
    encodeURIComponent
};
runInNewContext(source, sandbox, { filename: sourcePath });

function makeHarness(options = {}) {
    const state = new Map();
    const blobs = new Map();
    const references = new Map();
    let timestamp = options.now || 1_000;
    let tokenSequence = 0;
    const keyFor = (uid, key) => `${uid}\0${key}`;
    const adapter = {
        getState: async (uid, key) => state.get(keyFor(uid, key)) ?? null,
        setState: async (uid, key, value) => state.set(keyFor(uid, key), structuredClone(value)),
        deleteState: async (uid, key) => state.delete(keyFor(uid, key)),
        listStateKeys: async (uid, prefix) => Array.from(state.keys())
            .filter(key => key.startsWith(`${uid}\0${prefix}`))
            .map(key => key.slice(uid.length + 1)),
        saveBlob: async (uid, id, blob) => blobs.set(keyFor(uid, `account:local-image-blob:${encodeURIComponent(id)}`), blob),
        deleteBlob: async (uid, id) => blobs.delete(keyFor(uid, `account:local-image-blob:${encodeURIComponent(id)}`)),
        blobKey: id => `account:local-image-blob:${encodeURIComponent(id)}`,
        findReferences: async (uid, ids) => ids.filter(id => (references.get(uid) || new Set()).has(id)),
        finishSweep: async (uid, key, token, blobKey, nextMarker) => {
            const storageKey = keyFor(uid, key);
            const marker = state.get(storageKey);
            if (!marker || marker.token !== token) return false;
            if (nextMarker) {
                state.set(storageKey, structuredClone(nextMarker));
            } else {
                if (blobKey) blobs.delete(keyFor(uid, blobKey));
                state.delete(storageKey);
            }
            return true;
        }
    };
    const lifecycle = sandbox.window.XMetalLocalImageLifecycle.create(adapter, {
        now: () => timestamp,
        graceMs: options.graceMs ?? 100,
        checkIntervalMs: options.checkIntervalMs ?? 100,
        crypto: {
            randomUUID: () => `token-${++tokenSequence}`,
            subtle: webcrypto.subtle
        }
    });
    return {
        adapter,
        lifecycle,
        state,
        blobs,
        references,
        advance: value => { timestamp += value; },
        hasBlob: (uid, id) => blobs.has(keyFor(uid, `account:local-image-blob:${encodeURIComponent(id)}`)),
        marker: (uid, id) => state.get(keyFor(uid, lifecycle.markerKey(id))) || null,
        setReferences: (uid, ids) => references.set(uid, new Set(ids))
    };
}

test('image IDs are deterministic for identical bytes and distinguish different images', async () => {
    const lifecycle = sandbox.window.XMetalLocalImageLifecycle;
    const first = new Blob(['image-a'], { type: 'image/jpeg' });
    const same = new Blob(['image-a'], { type: 'image/jpeg' });
    const different = new Blob(['image-b'], { type: 'image/jpeg' });

    assert.equal(await lifecycle.idForBlob(first, webcrypto), await lifecycle.idForBlob(same, webcrypto));
    assert.notEqual(await lifecycle.idForBlob(first, webcrypto), await lifecycle.idForBlob(different, webcrypto));
    assert.equal(
        await lifecycle.idForBlob({ size: 1 }, { randomUUID: () => 'fallback-id' }),
        'local-fallback-id'
    );
});

test('successful image writes commit their staging marker without deleting the Blob', async () => {
    const harness = makeHarness();
    const blob = new Blob(['saved'], { type: 'image/jpeg' });
    const token = await harness.lifecycle.stage('uid-a', 'image-1', blob);
    await harness.lifecycle.commit('uid-a', 'image-1', token);

    assert.equal(harness.hasBlob('uid-a', 'image-1'), true);
    assert.equal(harness.marker('uid-a', 'image-1'), null);
});

test('a stale operation cannot clear a newer image lifecycle marker', async () => {
    const harness = makeHarness();
    const blob = new Blob(['same image']);
    const olderToken = await harness.lifecycle.stage('uid-a', 'shared', blob);
    const newerToken = await harness.lifecycle.stage('uid-a', 'shared', blob);

    assert.equal(await harness.lifecycle.commit('uid-a', 'shared', olderToken), false);
    assert.equal(harness.marker('uid-a', 'shared').token, newerToken);
    assert.equal(await harness.lifecycle.commit('uid-a', 'shared', newerToken), true);
    assert.equal(harness.hasBlob('uid-a', 'shared'), true);
});

test('failed writes are reclaimed only after the grace period', async () => {
    const harness = makeHarness();
    await harness.lifecycle.stage('uid-a', 'uncommitted', new Blob(['pending']));
    harness.advance(101);

    assert.equal(await harness.lifecycle.sweep('uid-a'), 1);
    assert.equal(harness.hasBlob('uid-a', 'uncommitted'), false);
    assert.equal(harness.marker('uid-a', 'uncommitted'), null);
});

test('pre-existing image Blobs without lifecycle markers are never considered for cleanup', async () => {
    const harness = makeHarness();
    await harness.adapter.saveBlob('uid-a', 'legacy-image', new Blob(['legacy']));
    harness.advance(10_000);

    assert.equal(await harness.lifecycle.sweep('uid-a'), 0);
    assert.equal(harness.hasBlob('uid-a', 'legacy-image'), true);
});

test('reference-scan errors preserve staged images and markers', async () => {
    const harness = makeHarness();
    await harness.lifecycle.stage('uid-a', 'scan-error', new Blob(['pending']));
    harness.advance(101);
    harness.adapter.findReferences = async () => {
        throw new Error('Reference scan failed.');
    };

    await assert.rejects(harness.lifecycle.sweep('uid-a'), /Reference scan failed/);
    assert.equal(harness.hasBlob('uid-a', 'scan-error'), true);
    assert.ok(harness.marker('uid-a', 'scan-error'));
});

test('failed replacements keep the old referenced image and reclaim the new unreferenced image', async () => {
    const harness = makeHarness();
    const oldToken = await harness.lifecycle.stage('uid-a', 'old', new Blob(['old']));
    await harness.lifecycle.commit('uid-a', 'old', oldToken);
    await harness.lifecycle.stage('uid-a', 'new', new Blob(['new']));
    await harness.lifecycle.retire('uid-a', [{ local: true, localId: 'old' }], []);
    harness.setReferences('uid-a', ['old']);
    harness.advance(101);

    await harness.lifecycle.sweep('uid-a');

    assert.equal(harness.hasBlob('uid-a', 'old'), true);
    assert.equal(harness.marker('uid-a', 'old').phase, 'retired');
    assert.equal(harness.hasBlob('uid-a', 'new'), false);
});

test('partial restore keeps committed references and removes only unreferenced staged images', async () => {
    const harness = makeHarness();
    await harness.lifecycle.stage('uid-a', 'restored-used', new Blob(['used']));
    await harness.lifecycle.stage('uid-a', 'restored-pending', new Blob(['pending']));
    harness.setReferences('uid-a', ['restored-used']);
    harness.advance(101);

    await harness.lifecycle.sweep('uid-a');

    assert.equal(harness.hasBlob('uid-a', 'restored-used'), true);
    assert.equal(harness.marker('uid-a', 'restored-used'), null);
    assert.equal(harness.hasBlob('uid-a', 'restored-pending'), false);
});

test('retries reuse content-addressed IDs and reopening preserves pending cleanup state', async () => {
    const id = await sandbox.window.XMetalLocalImageLifecycle.idForBlob(new Blob(['same']), webcrypto);
    const harness = makeHarness();
    const blob = new Blob(['same']);
    await harness.lifecycle.stage('uid-a', id, blob);
    await harness.lifecycle.stage('uid-a', id, blob);
    assert.equal(harness.blobs.size, 1);
    harness.advance(101);

    const reopened = sandbox.window.XMetalLocalImageLifecycle.create(harness.adapter, {
        now: () => 1_101,
        graceMs: 100,
        checkIntervalMs: 100,
        crypto: { randomUUID: () => 'reopen-token', subtle: webcrypto.subtle }
    });
    assert.equal(await reopened.sweep('uid-a'), 1);
    assert.equal(harness.hasBlob('uid-a', id), false);
    assert.equal(harness.marker('uid-a', id), null);
});

test('cleanup is UID-scoped and ignores non-local Cloudinary images', async () => {
    const harness = makeHarness();
    await harness.lifecycle.stage('uid-a', 'shared-id', new Blob(['a']));
    await harness.lifecycle.stage('uid-b', 'shared-id', new Blob(['b']));
    await harness.lifecycle.retire('uid-a', [
        { local: true, localId: 'shared-id' },
        { local: false, localId: 'cloudinary-image', url: 'https://res.cloudinary.com/example/image.jpg' }
    ], []);
    harness.setReferences('uid-b', ['shared-id']);
    harness.advance(101);

    await harness.lifecycle.sweep('uid-a');

    assert.equal(harness.hasBlob('uid-a', 'shared-id'), false);
    assert.equal(harness.hasBlob('uid-b', 'shared-id'), true);
    assert.equal(harness.marker('uid-b', 'shared-id').phase, 'staged');
});
