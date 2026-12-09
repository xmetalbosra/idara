import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const source = readFileSync(
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'js', 'firestore-online-writes.js'),
    'utf8'
);

function createHarness(options = {}) {
    const calls = [];
    const offlineEvents = [];
    const onlineEvents = [];
    const window = {
        firebaseProjectId: 'idara-c96de',
        navigator: { onLine: true },
        btoa: value => Buffer.from(value, 'binary').toString('base64'),
        fetch: async (url, options) => {
            calls.push({ url, options });
            const writes = JSON.parse(options.body).writes;
            return { ok: true, json: async () => ({ writeResults: writes.map(() => ({})) }) };
        }
    };
    const context = vm.createContext({ window, console });
    vm.runInContext(source, context);
    const api = window.IdaraFirestoreOnlineWrites;
    const auth = { currentUser: { getIdToken: async () => 'user-token' } };
    const writer = api.create({
        projectId: 'idara-c96de',
        auth,
        fieldValue: {
            serverTimestamp: () => ({ sdkTransform: 'serverTimestamp' }),
            increment: value => ({ sdkTransform: 'increment', value }),
            delete: () => ({ sdkTransform: 'delete' })
        },
        canWrite: options.canWrite,
        onOffline: error => offlineEvents.push(error),
        onOnline: detail => onlineEvents.push(detail || true)
    });
    context.writer = writer;

    function documentReference(pathValue) {
        return {
            path: pathValue,
            id: pathValue.split('/').pop(),
            firestore: {},
            collection(name) { return collectionReference(pathValue + '/' + name); },
            set() { throw new Error('SDK document set must not be used.'); },
            update() { throw new Error('SDK document update must not be used.'); },
            delete() { throw new Error('SDK document delete must not be used.'); },
            get() { return Promise.resolve({ exists: false }); }
        };
    }

    function collectionReference(pathValue) {
        return {
            path: pathValue,
            firestore: {},
            doc(id) { return documentReference(pathValue + '/' + (id || 'auto-id')); },
            add() { throw new Error('SDK collection add must not be used.'); },
            get() { return Promise.resolve({ docs: [] }); }
        };
    }

    return {
        api,
        writer,
        auth,
        calls,
        offlineEvents,
        onlineEvents,
        makeValue: expression => vm.runInContext(expression, context),
        documentReference,
        collectionReference,
        window
    };
}

test('registered-user writes fail immediately offline without calling the Firestore SDK or queueing', async () => {
    const harness = createHarness();
    harness.window.navigator.onLine = false;
    const reference = harness.writer.wrapCollection(harness.collectionReference('users/u1/items')).doc('item-1');
    let transactionStarted = false;

    await assert.rejects(reference.set(harness.makeValue("({ name: 'Ring' })")), error => {
        assert.equal(error.code, 'offline/unavailable');
        assert.match(error.message, /لم يتم إرسال التغيير/);
        return true;
    });
    const batch = harness.writer.batch({});
    batch.set(reference, harness.makeValue("({ name: 'Ring' })"));
    await assert.rejects(batch.commit(), { code: 'offline/unavailable' });
    await assert.rejects(harness.writer.runTransaction({
        runTransaction() {
            transactionStarted = true;
            return Promise.resolve();
        }
    }, () => Promise.resolve()));

    assert.equal(harness.calls.length, 0);
    assert.equal(transactionStarted, false);
    assert.equal(harness.offlineEvents.length, 3);

    harness.window.navigator.onLine = true;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(harness.calls.length, 0);
});

test('a write interrupted after sending is not queued or retried when connectivity returns', async () => {
    const harness = createHarness();
    const reference = harness.writer.wrapCollection(harness.collectionReference('users/u1/items')).doc('item-1');
    let rejectRequest;
    harness.window.fetch = (url, options) => {
        harness.calls.push({ url, options });
        return new Promise((resolve, reject) => {
            rejectRequest = reject;
        });
    };

    const pendingWrite = reference.set(harness.makeValue("({ name: 'Ring' })"));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(harness.calls.length, 1);

    harness.window.navigator.onLine = false;
    rejectRequest(new TypeError('Network connection lost.'));
    await assert.rejects(pendingWrite, { code: 'network/commit-unknown' });

    harness.window.navigator.onLine = true;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(harness.calls.length, 1);
});

test('writes remain blocked until cached account access is revalidated online', async () => {
    const harness = createHarness({ canWrite: () => false });
    const reference = harness.writer.wrapCollection(harness.collectionReference('users/u1/items')).doc('item-1');

    await assert.rejects(reference.set(harness.makeValue("({ name: 'Ring' })")), error => {
        assert.equal(error.code, 'offline/unavailable');
        assert.match(error.message, /لم يتم إرسال التغيير/);
        return true;
    });
    assert.equal(harness.calls.length, 0);
    assert.equal(harness.offlineEvents.length, 1);
});

test('online document writes use a server REST commit and encode supported transforms', async () => {
    const harness = createHarness();
    const reference = harness.writer.wrapCollection(harness.collectionReference('users/u1/items')).doc('item-1');

    await reference.set(harness.makeValue(
        "({ name: 'Ring', updatedAt: writer.fieldValue.serverTimestamp(), quantity: writer.fieldValue.increment(2) })"
    ), { merge: true });

    assert.equal(harness.calls.length, 1);
    assert.match(harness.calls[0].url, /documents:commit$/);
    assert.equal(harness.calls[0].options.headers.Authorization, 'Bearer user-token');
    const body = JSON.parse(harness.calls[0].options.body);
    assert.equal(body.writes[0].update.name, 'projects/idara-c96de/databases/(default)/documents/users/u1/items/item-1');
    assert.deepEqual(body.writes[0].updateTransforms.map(transform => transform.fieldPath).sort(), ['quantity', 'updatedAt']);
    assert.deepEqual(body.writes[0].updateMask.fieldPaths, ['name']);
    assert.equal(body.writes[1].update.name, 'projects/idara-c96de/databases/(default)/documents/users/u1/stats/_sync');
    assert.equal(body.writes[1].updateTransforms[0].fieldPath, 'revision_items');
    assert.equal(harness.onlineEvents.length, 1);
    assert.deepEqual(Array.from(harness.onlineEvents[0].syncCollections), ['items']);
});

test('batch writes stay local until commit and are sent in one server request', async () => {
    const harness = createHarness();
    const collection = harness.writer.wrapCollection(harness.collectionReference('users/u1/categories'));
    const batch = harness.writer.batch({});
    batch.set(collection.doc('gold'), harness.makeValue("({ name: 'Gold' })"));
    batch.delete(collection.doc('silver'));

    assert.equal(harness.calls.length, 0);
    await batch.commit();
    assert.equal(harness.calls.length, 1);
    const body = JSON.parse(harness.calls[0].options.body);
    assert.equal(body.writes.length, 3);
    assert.equal(body.writes[1].delete, 'projects/idara-c96de/databases/(default)/documents/users/u1/categories/silver');
    assert.equal(body.writes[2].update.name, 'projects/idara-c96de/databases/(default)/documents/users/u1/stats/_sync');
    assert.deepEqual(body.writes[2].updateTransforms.map(transform => transform.fieldPath), ['revision_categories']);
});

test('a successful HTTP response without confirmations is not reported as a successful write', async () => {
    const harness = createHarness();
    harness.window.fetch = async () => ({ ok: true, json: async () => ({}) });
    const reference = harness.writer.wrapCollection(harness.collectionReference('users/u1/items')).doc('item-1');

    await assert.rejects(reference.set(harness.makeValue("({ name: 'Ring' })")), error => {
        assert.equal(error.code, 'firestore/incomplete-response');
        return true;
    });
    assert.equal(harness.offlineEvents.length, 1);
});

test('transactions use the online SDK transaction and unwrap guarded document references', async () => {
    const harness = createHarness();
    const reference = harness.writer.wrapCollection(harness.collectionReference('users/u1/items')).doc('item-1');
    const nativeWrites = [];
    const nativeFirestore = {
        collection: name => ({
            doc: id => ({
                path: name + '/' + id,
                collection: subcollection => ({
                    doc: documentId => ({ path: name + '/' + id + '/' + subcollection + '/' + documentId })
                })
            })
        }),
        runTransaction: callback => callback({
            get: rawReference => Promise.resolve({ path: rawReference.path }),
            set: (rawReference, value) => nativeWrites.push({ path: rawReference.path, value }),
            update: (rawReference, value) => nativeWrites.push({ path: rawReference.path, value }),
            delete: rawReference => nativeWrites.push({ path: rawReference.path, deleted: true })
        })
    };

    const result = await harness.writer.runTransaction(nativeFirestore, transaction => {
        return transaction.get(reference).then(snapshot => {
            transaction.set(reference, harness.makeValue(
                "({ updatedAt: writer.fieldValue.serverTimestamp() })"
            ));
            return snapshot.path;
        });
    });

    assert.equal(result, 'users/u1/items/item-1');
    assert.equal(nativeWrites[0].path, 'users/u1/items/item-1');
    assert.equal(nativeWrites[0].value.updatedAt.sdkTransform, 'serverTimestamp');
    assert.equal(nativeWrites[1].path, 'users/u1/stats/_sync');
    assert.equal(nativeWrites[1].value.revision_items.sdkTransform, 'increment');
    assert.equal(harness.calls.length, 0);
    assert.deepEqual(Array.from(harness.onlineEvents[0].syncCollections), ['items']);
});

test('sync metadata writes do not recursively increment their own revision', async () => {
    const harness = createHarness();
    const reference = harness.writer.wrapCollection(harness.collectionReference('users/u1/stats')).doc('_sync');

    await reference.set(harness.makeValue("({ revision_items: writer.fieldValue.increment(1) })"), { merge: true });

    const body = JSON.parse(harness.calls[0].options.body);
    assert.equal(body.writes.length, 1);
    assert.equal(body.writes[0].update.name, 'projects/idara-c96de/databases/(default)/documents/users/u1/stats/_sync');
});

test('one commit cannot increment revisions for more than one account', async () => {
    const harness = createHarness();
    const batch = harness.writer.batch({});
    batch.set(harness.writer.wrapCollection(harness.collectionReference('users/u1/items')).doc('item-1'), harness.makeValue("({ name: 'One' })"));
    batch.set(harness.writer.wrapCollection(harness.collectionReference('users/u2/items')).doc('item-2'), harness.makeValue("({ name: 'Two' })"));

    await assert.rejects(batch.commit(), /أكثر من حساب/);
    assert.equal(harness.calls.length, 0);
});
