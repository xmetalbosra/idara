import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { indexedDB, IDBIndex, IDBKeyRange, IDBObjectStore } from 'fake-indexeddb';

const sourcePath = fileURLToPath(new URL('../js/guest-local-store.js', import.meta.url));
const source = await readFile(sourcePath, 'utf8');
const openDatabases = new Set();
const testIndexedDB = {
    open(...args) {
        const request = indexedDB.open(...args);
        request.addEventListener('success', () => openDatabases.add(request.result), { once: true });
        return request;
    },
    cmp(left, right) {
        return indexedDB.cmp(left, right);
    }
};

function loadLocalStoreModule() {
    const sandbox = {
        window: {
            indexedDB: testIndexedDB,
            crypto: { randomUUID },
            BroadcastChannel: undefined
        },
        indexedDB: testIndexedDB,
        IDBKeyRange,
        Blob,
        ArrayBuffer,
        Uint8Array,
        Date,
        Math,
        Set,
        Map,
        Promise,
        console
    };
    runInNewContext(source, sandbox, { filename: sourcePath });
    return sandbox;
}

let sandbox = loadLocalStoreModule();
let localStore = sandbox.window.XMetalGuestLocalStore;

function closeTestDatabaseConnections() {
    for (const database of openDatabases) database.close();
    openDatabases.clear();
}

async function resetTestDatabase() {
    closeTestDatabaseConnections();
    await new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase('xmetal-guest-local-v1');
        request.onsuccess = resolve;
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('Test IndexedDB reset was blocked.'));
    });
    sandbox = loadLocalStoreModule();
    localStore = sandbox.window.XMetalGuestLocalStore;
}

async function reopenTestStore() {
    closeTestDatabaseConnections();
    sandbox = loadLocalStoreModule();
    localStore = sandbox.window.XMetalGuestLocalStore;
    return localStore;
}

await resetTestDatabase();

function requestResult(request) {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function transactionComplete(transaction) {
    return new Promise((resolve, reject) => {
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error || new Error('Transaction aborted.'));
    });
}

async function readRawRecord(uid, path, id) {
    const database = await requestResult(indexedDB.open('xmetal-guest-local-v1'));
    openDatabases.add(database);
    const transaction = database.transaction(['records'], 'readonly');
    return requestResult(transaction.objectStore('records').get(`${uid}\u0000${path}\u0000${id}`));
}

function documentIds(snapshot) {
    return Array.from(snapshot.docs, (document) => document.id);
}

after(async () => {
    await resetTestDatabase();
});

test('production local-store API exposes no test controls or database deletion path', () => {
    assert.equal(Object.hasOwn(localStore, '_test'), false);
    assert.equal(Object.hasOwn(sandbox.window, '_test'), false);
    assert.doesNotMatch(source, /_test\s*:|deleteDatabase/);
});

test('guest CRUD operations remain UID-scoped without test controls', async () => {
    const uidA = `crud-a-${randomUUID()}`;
    const uidB = `crud-b-${randomUUID()}`;
    const itemA = localStore.forUser(uidA).collection('users').doc(uidA).collection('items').doc('same-id');
    const itemB = localStore.forUser(uidB).collection('users').doc(uidB).collection('items').doc('same-id');

    await itemA.set({ name: 'Before update', quantity: 3 });
    await itemB.set({ name: 'Other guest', quantity: 9 });
    assert.equal((await itemA.get()).data().name, 'Before update');

    await itemA.update({ name: 'Updated', quantity: 2 });
    const updatedItem = (await itemA.get()).data();
    assert.equal(updatedItem.name, 'Updated');
    assert.equal(updatedItem.quantity, 2);
    assert.equal((await itemB.get()).data().name, 'Other guest');

    await itemA.delete();
    assert.equal((await itemA.get()).exists, false);
    assert.equal((await itemB.get()).exists, true);
});

test('local-state prefix listing and image cleanup remain scoped to one UID', async () => {
    const uidA = `image-cleanup-a-${randomUUID()}`;
    const uidB = `image-cleanup-b-${randomUUID()}`;
    const markerKey = 'account:local-image-pending:sha256-image';
    const blobKey = 'account:local-image-blob:sha256-image';
    const marker = { localId: 'sha256-image', phase: 'staged', token: 'token-a', createdAt: 1 };
    const imageBlob = new Blob(['image bytes'], { type: 'image/jpeg' });

    await localStore.setLocalState(uidA, markerKey, marker);
    await localStore.setLocalState(uidA, blobKey, imageBlob);
    await localStore.setLocalState(uidB, markerKey, { ...marker, token: 'token-b' });
    await localStore.setLocalState(uidB, blobKey, imageBlob);

    await reopenTestStore();
    assert.equal((await localStore.getLocalState(uidA, markerKey)).token, marker.token);
    assert.ok(await localStore.getLocalState(uidA, blobKey));
    assert.deepEqual(Array.from(await localStore.listLocalStateKeys(uidA, 'account:local-image-pending:')), [markerKey]);
    assert.deepEqual(Array.from(await localStore.listLocalStateKeys(uidB, 'account:local-image-pending:')), [markerKey]);

    const staleTokenResult = await localStore.finishLocalImageCleanup(uidA, markerKey, 'stale-token', blobKey, null);
    assert.equal(staleTokenResult, false);
    assert.ok(await localStore.getLocalState(uidA, blobKey));

    const cleanupResult = await localStore.finishLocalImageCleanup(uidA, markerKey, marker.token, blobKey, null);
    assert.equal(cleanupResult, true);
    assert.equal(await localStore.getLocalState(uidA, markerKey), null);
    assert.equal(await localStore.getLocalState(uidA, blobKey), null);
    assert.ok(await localStore.getLocalState(uidB, markerKey));
    assert.ok(await localStore.getLocalState(uidB, blobKey));
});

test('existing user wrappers reopen after versionchange and preserve concurrent local operations', async () => {
    await resetTestDatabase();
    const uidA = `versionchange-a-${randomUUID()}`;
    const uidB = `versionchange-b-${randomUUID()}`;
    const userA = localStore.forUser(uidA);
    const userB = localStore.forUser(uidB);

    await Promise.all([
        userA.setLocalState('profile-marker', { value: 'preserve-a' }),
        userB.setLocalState('profile-marker', { value: 'preserve-b' })
    ]);

    const oldDatabase = Array.from(openDatabases).find((database) => database.name === 'xmetal-guest-local-v1');
    assert.ok(oldDatabase);
    const handleVersionChange = oldDatabase.onversionchange;
    assert.equal(typeof handleVersionChange, 'function');
    handleVersionChange({ oldVersion: 3, newVersion: 3 });

    const concurrentWrites = Array.from({ length: 12 }, (_, index) =>
        userA.setLocalState(`concurrent-${index}`, { value: index })
    );
    await Promise.all(concurrentWrites);

    assert.equal(localStore.forUser(uidA), userA);
    assert.equal((await userA.getLocalState('profile-marker')).value, 'preserve-a');
    assert.equal((await userB.getLocalState('profile-marker')).value, 'preserve-b');
    assert.deepEqual(
        await Promise.all(Array.from({ length: 12 }, async (_, index) =>
            (await userA.getLocalState(`concurrent-${index}`)).value
        )),
        Array.from({ length: 12 }, (_, index) => index)
    );

    const databaseConnections = Array.from(openDatabases)
        .filter((database) => database.name === 'xmetal-guest-local-v1');
    assert.equal(databaseConnections.length, 2, 'one old and one shared replacement connection should be opened');
});

test('upgrading the current guest database adds query indexes without losing records', async () => {
    await resetTestDatabase();
    const uid = `upgrade-${randomUUID()}`;
    const path = `users/${uid}/items`;
    const id = 'preserved-item';
    const key = `${uid}\u0000${path}\u0000${id}`;
    const openRequest = indexedDB.open('xmetal-guest-local-v1', 2);
    openRequest.onupgradeneeded = () => {
        const store = openRequest.result.createObjectStore('records', { keyPath: 'key' });
        store.createIndex('byUid', 'uid', { unique: false });
        store.createIndex('byUidPath', ['uid', 'path'], { unique: false });
        store.createIndex('byPathId', ['path', 'id'], { unique: false });
    };
    const oldDatabase = await requestResult(openRequest);
    const seedTransaction = oldDatabase.transaction(['records'], 'readwrite');
    seedTransaction.objectStore('records').put({
        key,
        uid,
        path,
        id,
        data: { name: 'Preserved through upgrade', recordType: 'summary', timestamp: 42 },
        updatedAt: Date.now()
    });
    await transactionComplete(seedTransaction);
    oldDatabase.close();

    const user = localStore.forUser(uid);
    await user.ready;
    const item = await user.collection('users').doc(uid).collection('items').doc(id).get();
    assert.equal(item.data().name, 'Preserved through upgrade');
    const upgradedQuery = await user.collection('users').doc(uid).collection('items')
        .where('recordType', '==', 'summary')
        .orderBy('timestamp', 'desc')
        .get();
    assert.deepEqual(documentIds(upgradedQuery), [id]);

    const upgradedDatabase = Array.from(openDatabases).find((database) => database.name === 'xmetal-guest-local-v1');
    assert.ok(upgradedDatabase);
    const records = upgradedDatabase.transaction(['records']).objectStore('records');
    assert.equal(upgradedDatabase.version, 3);
    assert.equal(records.indexNames.contains('byPathId'), true);
    for (const indexName of [
        'byUidPathId',
        'byUidPathTimestampId',
        'byUidPathRecordTypeId',
        'byUidPathRecordTypeTimestampId',
        'byUidPathCreatedAtId',
        'byUidPathSourceId',
        'byUidPathOwnerUidId',
        'byUidPathEntityId'
    ]) {
        assert.equal(records.indexNames.contains(indexName), true, `${indexName} should be added`);
    }
});

test('guest IndexedDB is persistent, atomic, UID-scoped, and rejects remote collections', async () => {
    const uidA = `guest-a-${randomUUID()}`;
    const uidB = `guest-b-${randomUUID()}`;
    const userA = localStore.forUser(uidA);
    const userB = localStore.forUser(uidB);

    const stateA = await localStore.ensureGuestAccount(uidA);
    const stateB = await localStore.ensureGuestAccount(uidB);
    assert.equal(stateA.status, 'approved');
    assert.equal(stateB.status, 'approved');
    const usageRef = userA.collection('_localMeta').doc('usage');
    await usageRef.update({
        quotaVersion: 1,
        productCount: 1,
        saleCount: 0,
        categoryCount: 0,
        balanceVerificationCount: 0,
        quotaAction: 'migration'
    });
    await localStore.ensureGuestAccount(uidA);
    const initializedUsage = await userA.collection('_localMeta').doc('usage').get();
    assert.equal(initializedUsage.data().status, 'approved');
    assert.equal(initializedUsage.data().accountType, 'guest');
    for (const field of ['quotaVersion', 'productCount', 'saleCount', 'categoryCount', 'balanceVerificationCount', 'quotaAction']) {
        assert.equal(Object.hasOwn(initializedUsage.data(), field), false);
    }

    const itemA = userA.collection('users').doc(uidA).collection('items').doc('same-id');
    const itemB = userB.collection('users').doc(uidB).collection('items').doc('same-id');
    const imageBlob = new Blob(['guest image bytes'], { type: 'image/jpeg' });
    const itemData = {
        name: 'Local product A',
        quantity: 10,
        images: [{ localId: 'image-a', blob: imageBlob, isPrimary: true }],
        binary: new Uint8Array([0, 127, 255]),
        fieldMarker: { __xmetalLocalFieldValue: 'delete', value: 'preserved' }
    };
    Object.defineProperty(itemData, '__proto__', {
        value: { polluted: true },
        enumerable: true,
        configurable: true,
        writable: true
    });
    await itemA.set(itemData);
    await itemB.set({ name: 'Local product B', quantity: 4 });

    const snapshotA = await itemA.get();
    const savedItem = snapshotA.data();
    assert.equal(savedItem.name, 'Local product A');
    assert.equal(savedItem.images[0].blob.type, 'image/jpeg');
    assert.deepEqual(Array.from(savedItem.binary), [0, 127, 255]);
    assert.equal(savedItem.fieldMarker.__xmetalLocalFieldValue, 'delete');
    assert.equal(savedItem.fieldMarker.value, 'preserved');
    assert.equal(Object.prototype.hasOwnProperty.call(savedItem, '__proto__'), true);
    assert.equal(Object.getPrototypeOf(savedItem).polluted, undefined);
    assert.equal(Object.prototype.polluted, undefined);
    assert.equal(await itemB.get().then((snapshot) => snapshot.data().name), 'Local product B');

    await localStore.setLocalState(uidA, 'guest:ui-state', { selectedItemId: 'same-id' });
    await localStore.setLocalState(uidA, 'account:local-image-blob:image-a', imageBlob);
    await reopenTestStore();
    const reopenedA = localStore.forUser(uidA);
    const persistedItem = await reopenedA.collection('users').doc(uidA).collection('items').doc('same-id').get();
    assert.equal(persistedItem.data().images[0].blob.size, imageBlob.size);
    assert.equal((await localStore.getLocalState(uidA, 'guest:ui-state')).selectedItemId, 'same-id');
    const persistedLocalImage = await localStore.getLocalState(uidA, 'account:local-image-blob:image-a');
    assert.equal(persistedLocalImage.type, 'image/jpeg');
    assert.equal(await persistedLocalImage.text(), 'guest image bytes');

    const activityLog = reopenedA.collection('users').doc(uidA).collection('activityLog');
    for (let index = 0; index < 3; index += 1) {
        await activityLog.doc(`page-${index}`).set({ recordType: 'summary', timestamp: index });
    }
    const firstActivityPage = await activityLog.where('recordType', '==', 'summary').limit(2).get();
    const secondActivityPage = await activityLog.where('recordType', '==', 'summary')
        .limit(2)
        .startAfter(firstActivityPage.docs[1])
        .get();
    assert.deepEqual(documentIds(firstActivityPage), ['page-0', 'page-1']);
    assert.deepEqual(documentIds(secondActivityPage), ['page-2']);

    const purchaseInvoiceRef = reopenedA.collection('users').doc(uidA)
        .collection('purchaseInvoices').doc('invoice-1');
    await purchaseInvoiceRef.set({ recordType: 'summary', totalPurchaseAmount: 125 });
    const purchaseInvoicePage = await reopenedA.collection('users').doc(uidA)
        .collection('purchaseInvoices').where('recordType', '==', 'summary').limit(25).get();
    assert.deepEqual(documentIds(purchaseInvoicePage), ['invoice-1']);

    const purchaseOrderA = reopenedA.collection('users').doc(uidA)
        .collection('purchaseOrders').doc('request-same-id');
    const purchaseOrderB = localStore.forUser(uidB).collection('users').doc(uidB)
        .collection('purchaseOrders').doc('request-same-id');
    await purchaseOrderA.set({ orderNumber: 'PO-A', items: [{ productName: 'Local A' }] });
    await purchaseOrderB.set({ orderNumber: 'PO-B', items: [{ productName: 'Local B' }] });
    assert.equal((await purchaseOrderA.get()).data().orderNumber, 'PO-A');
    assert.equal((await purchaseOrderB.get()).data().orderNumber, 'PO-B');
    assert.deepEqual(
        Array.from((await reopenedA.collection('users').doc(uidA).collection('purchaseOrders').orderBy('orderNumber').get()).docs,
            (doc) => doc.data().orderNumber),
        ['PO-A']
    );

    const saleRef = reopenedA.collection('users').doc(uidA).collection('sales').doc('sale-1');
    const results = await Promise.allSettled([
        reopenedA.runTransaction(async (transaction) => {
            const item = await transaction.get(reopenedA.collection('users').doc(uidA).collection('items').doc('same-id'));
            if (item.data().quantity < 7) throw new Error('insufficient stock');
            transaction.update(reopenedA.collection('users').doc(uidA).collection('items').doc('same-id'), { quantity: item.data().quantity - 7 });
            transaction.set(saleRef, { saleId: 'sale-1', quantity: 7, timestamp: Date.now() });
        }),
        reopenedA.runTransaction(async (transaction) => {
            const item = await transaction.get(reopenedA.collection('users').doc(uidA).collection('items').doc('same-id'));
            if (item.data().quantity < 7) throw new Error('insufficient stock');
            transaction.update(reopenedA.collection('users').doc(uidA).collection('items').doc('same-id'), { quantity: item.data().quantity - 7 });
            transaction.set(reopenedA.collection('users').doc(uidA).collection('sales').doc('sale-2'), {
                saleId: 'sale-2',
                quantity: 7,
                timestamp: Date.now()
            });
        })
    ]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter((result) => result.status === 'rejected').length, 1);
    assert.equal((await reopenedA.collection('users').doc(uidA).collection('items').doc('same-id').get()).data().quantity, 3);

    assert.throws(() => reopenedA.collection('users').doc(uidB), /UID آخر/);
    assert.throws(() => reopenedA.collection('invitation_codes'), /لا تتوفر مجموعة Firestore/);

    const usage = await reopenedA.collection('_localMeta').doc('usage').get();
    const accountCreatedAt = Date.now() - 7 * 24 * 60 * 60 * 1000;
    await reopenedA.collection('_localMeta').doc('usage').set({
        ...usage.data(),
        createdAt: accountCreatedAt
    });
    await reopenedA.collection('users').doc(uidA).collection('items').doc('same-id')
        .update({ createdAt: accountCreatedAt + 5 * 24 * 60 * 60 * 1000 });
    await assert.rejects(localStore.ensureGuestAccount(uidA), (error) => error.code === 'guest/expired');
    const expiredItem = reopenedA.collection('users').doc(uidA).collection('items').doc('same-id');
    assert.throws(() => expiredItem.get(), (error) => error.code === 'guest/expired');
    assert.equal(await readRawRecord(uidA, `users/${uidA}/items`, 'same-id'), undefined);
    assert.equal(await readRawRecord(uidA, '_localMeta', 'usage'), undefined);
    assert.equal(await readRawRecord(uidA, `users/${uidA}/sales`, 'sale-1'), undefined);
    assert.equal(await readRawRecord(uidA, `users/${uidA}/purchaseInvoices`, 'invoice-1'), undefined);
    await assert.rejects(localStore.ensureGuestAccount(uidA), (error) => error.code === 'guest/expired');
    assert.equal((await localStore.forUser(uidB).collection('users').doc(uidB).collection('items').doc('same-id').get()).data().name, 'Local product B');
    await reopenTestStore();
    await assert.rejects(localStore.ensureGuestAccount(uidA), (error) => error.code === 'guest/expired');
});

test('guest expiry is anchored to account creation and missing metadata cannot start a new window', async () => {
    const missingIdentityTimeUid = `missing-identity-time-${randomUUID()}`;
    await assert.rejects(
        localStore.ensureGuestAccount(missingIdentityTimeUid, undefined, true),
        /لم يتم إنشاء مدة صلاحية جديدة/
    );
    assert.equal(
        (await localStore.forUser(missingIdentityTimeUid).collection('_localMeta').doc('usage').get()).exists,
        false
    );

    const uid = `created-at-${randomUUID()}`;
    const createdAt = Date.now() - 6 * 24 * 60 * 60 * 1000;
    const user = localStore.forUser(uid);
    const state = await localStore.ensureGuestAccount(uid, createdAt);
    assert.equal(state.expiresAt, createdAt + 7 * 24 * 60 * 60 * 1000);
    await user.collection('_localMeta').doc('usage').update({ updatedAt: Date.now() });
    await localStore.ensureGuestAccount(uid, Date.now());
    assert.equal((await user.collection('_localMeta').doc('usage').get()).data().createdAt, createdAt);

    const orphanUid = `orphan-${randomUUID()}`;
    const orphanItem = localStore.forUser(orphanUid).collection('users').doc(orphanUid)
        .collection('items').doc('orphan');
    await orphanItem.set({ name: 'Must not receive a new trial date' });
    await assert.rejects(
        localStore.ensureGuestAccount(orphanUid),
        /دون سجل تاريخ إنشاء موثوق/
    );
    assert.equal((await orphanItem.get()).exists, true);
    assert.equal((await localStore.forUser(orphanUid).collection('_localMeta').doc('usage').get()).exists, false);

    const missingDateUid = `missing-date-${randomUUID()}`;
    const missingDateUser = localStore.forUser(missingDateUid);
    await missingDateUser.collection('_localMeta').doc('usage').set({
        uid: missingDateUid,
        accountType: 'guest',
        status: 'approved'
    });
    const missingDateItem = missingDateUser.collection('users').doc(missingDateUid).collection('items').doc('item');
    await missingDateItem.set({ name: 'Must not receive a replacement date' });
    await assert.rejects(
        localStore.ensureGuestAccount(missingDateUid),
        /تعذر التحقق من تاريخ إنشاء الحساب التجريبي/
    );
    assert.equal((await missingDateItem.get()).exists, true);
    assert.equal((await missingDateUser.collection('_localMeta').doc('usage').get()).data().createdAt, undefined);
});

test('guest purchase-order serial counters are atomic, UID-scoped, and excluded from order history', async () => {
    const uidA = `guest-orders-a-${randomUUID()}`;
    const uidB = `guest-orders-b-${randomUUID()}`;
    await Promise.all([localStore.ensureGuestAccount(uidA), localStore.ensureGuestAccount(uidB)]);
    const ordersA = localStore.forUser(uidA).collection('users').doc(uidA).collection('purchaseOrders');
    const ordersB = localStore.forUser(uidB).collection('users').doc(uidB).collection('purchaseOrders');
    const counterA = ordersA.doc('_meta_purchase_order_counter');
    const counterB = ordersB.doc('_meta_purchase_order_counter');

    async function createOrder(collection, counter, id) {
        return localStore.forUser(collection.uid).runTransaction(async (transaction) => {
            const snapshot = await transaction.get(counter);
            const serialNumber = (snapshot.exists ? snapshot.data().purchaseOrderCounter : 0) + 1;
            transaction.set(counter, {
                type: 'purchase-order-counter',
                purchaseOrderCounter: serialNumber,
                legacyOrderCount: 0,
                updatedAt: Date.now()
            });
            transaction.set(collection.doc(id), {
                recordType: 'purchaseOrder',
                orderId: id,
                serialNumber,
                orderNumber: `طلبية شراء رقم ${serialNumber}`,
                createdAt: Date.now(),
                items: []
            });
            return serialNumber;
        });
    }

    const serials = await Promise.all([
        createOrder(ordersA, counterA, 'order-1'),
        createOrder(ordersA, counterA, 'order-2')
    ]);
    assert.deepEqual(serials.sort((left, right) => left - right), [1, 2]);
    assert.equal((await counterA.get()).data().purchaseOrderCounter, 2);
    assert.equal((await counterB.get()).exists, false);
    assert.deepEqual(
        documentIds(await ordersA.orderBy('createdAt', 'asc').get()).sort(),
        ['order-1', 'order-2']
    );
    assert.equal((await ordersB.orderBy('createdAt', 'asc').get()).docs.length, 0);
});

test('indexed limits load only the requested sales and paginate tied timestamps without duplicates', async () => {
    const uid = `indexed-pages-${randomUUID()}`;
    const otherUid = `indexed-pages-other-${randomUUID()}`;
    const sales = localStore.forUser(uid).collection('users').doc(uid).collection('sales');
    const otherSales = localStore.forUser(otherUid).collection('users').doc(otherUid).collection('sales');
    for (let index = 0; index < 120; index += 1) {
        const id = `sale-${String(index).padStart(3, '0')}`;
        await sales.doc(id).set({
            timestamp: 1000 - Math.floor(index / 3),
            source: 'mobile',
            payload: new Blob(['a'.repeat(2048)])
        });
    }
    await otherSales.doc('sale-000').set({ timestamp: 9999, source: 'other-user' });
    await localStore.setLocalState(uid, 'account:pos-cache', { shouldRemainSeparate: true });

    const originalObjectStoreGet = IDBObjectStore.prototype.get;
    const originalObjectStoreGetAll = IDBObjectStore.prototype.getAll;
    const originalIndexGetAll = IDBIndex.prototype.getAll;
    let fetchedDocuments = 0;
    IDBObjectStore.prototype.get = function (...args) {
        fetchedDocuments += 1;
        return originalObjectStoreGet.apply(this, args);
    };
    IDBObjectStore.prototype.getAll = function () {
        throw new Error('A limited query must not load all object-store records.');
    };
    IDBIndex.prototype.getAll = function () {
        throw new Error('A limited query must not load all indexed records.');
    };
    let firstPage;
    try {
        firstPage = await sales.where('timestamp', '>', 0)
            .orderBy('timestamp', 'desc')
            .limit(5)
            .get();
    } finally {
        IDBObjectStore.prototype.get = originalObjectStoreGet;
        IDBObjectStore.prototype.getAll = originalObjectStoreGetAll;
        IDBIndex.prototype.getAll = originalIndexGetAll;
    }

    assert.deepEqual(documentIds(firstPage), [
        'sale-000',
        'sale-001',
        'sale-002',
        'sale-003',
        'sale-004'
    ]);
    assert.equal(fetchedDocuments, 5);

    const secondPage = await sales.where('timestamp', '>', 0)
        .orderBy('timestamp', 'desc')
        .limit(5)
        .startAfter(firstPage.docs[4])
        .get();
    assert.deepEqual(documentIds(secondPage), [
        'sale-005',
        'sale-006',
        'sale-007',
        'sale-008',
        'sale-009'
    ]);
    assert.equal(secondPage.docs.some((document) => document.id === 'sale-004'), false);
    assert.deepEqual(
        documentIds(await sales.where('source', '==', 'mobile').limit(2).get()),
        ['sale-000', 'sale-001']
    );
    assert.equal((await otherSales.where('timestamp', '>', 0).orderBy('timestamp', 'desc').limit(1).get())
        .docs[0].data().source, 'other-user');
    assert.equal((await localStore.getLocalState(uid, 'account:pos-cache')).shouldRemainSeparate, true);
});

test('indexed filters and sort orders preserve equal-value document ID ordering', async () => {
    const uid = `indexed-filters-${randomUUID()}`;
    const user = localStore.forUser(uid);
    const activity = user.collection('users').doc(uid).collection('activityLog');
    await activity.doc('z-last').set({ recordType: 'summary', timestamp: 12, entity: 'sale' });
    await activity.doc('a-first').set({ recordType: 'summary', timestamp: 12, entity: 'sale' });
    await activity.doc('m-middle').set({ recordType: 'summary', timestamp: 10, entity: 'sale' });
    await activity.doc('excluded').set({ recordType: 'detail', timestamp: 20, entity: 'purchaseInvoice' });

    const ascending = await activity.where('recordType', '==', 'summary')
        .orderBy('timestamp', 'asc')
        .get();
    const descending = await activity.where('recordType', '==', 'summary')
        .orderBy('timestamp', 'desc')
        .get();
    assert.deepEqual(documentIds(ascending), ['m-middle', 'a-first', 'z-last']);
    assert.deepEqual(documentIds(descending), ['a-first', 'z-last', 'm-middle']);

    const entityMatches = await activity.where('entity', '==', 'purchaseInvoice').get();
    assert.deepEqual(documentIds(entityMatches), ['excluded']);
    const summaryPage = await activity.where('recordType', '==', 'summary').limit(2).get();
    assert.deepEqual(documentIds(summaryPage), ['a-first', 'm-middle']);
});

test('document ID ranges and equality indexes return only matching UID-scoped records', async () => {
    const uid = `indexed-id-range-${randomUUID()}`;
    const otherUid = `indexed-id-range-other-${randomUUID()}`;
    const stats = localStore.forUser(uid).collection('users').doc(uid).collection('stats');
    const otherStats = localStore.forUser(otherUid).collection('users').doc(otherUid).collection('stats');
    for (const id of ['daily-a', 'daily-b', 'daily-c', 'daily-d']) {
        await stats.doc(id).set({ ownerUid: uid });
    }
    await otherStats.doc('daily-b').set({ ownerUid: otherUid });

    const range = await stats.where('__name__', '>=', 'daily-b')
        .where('__name__', '<', 'daily-d')
        .get();
    assert.deepEqual(documentIds(range), ['daily-b', 'daily-c']);
    const ownerMatches = await stats.where('ownerUid', '==', uid).get();
    assert.deepEqual(documentIds(ownerMatches), ['daily-a', 'daily-b', 'daily-c', 'daily-d']);
    assert.deepEqual(
        documentIds(await otherStats.where('ownerUid', '==', otherUid).get()),
        ['daily-b']
    );
});

test('seven-day cleanup scans usage metadata only and removes all expired guest records without touching other UIDs', async () => {
    const expiredUid = `expired-${randomUUID()}`;
    const activeUid = `active-${randomUUID()}`;
    const otherUid = `other-${randomUUID()}`;
    const missingDateUid = `missing-date-${randomUUID()}`;
    const invalidDateUid = `invalid-date-${randomUUID()}`;
    const ordinaryUid = `ordinary-${randomUUID()}`;
    const triggerUid = `trigger-${randomUUID()}`;
    const ordinaryUser = localStore.forUser(ordinaryUid);
    const expiredUser = localStore.forUser(expiredUid);
    const activeUser = localStore.forUser(activeUid);
    const otherUser = localStore.forUser(otherUid);
    const missingDateUser = localStore.forUser(missingDateUid);
    const invalidDateUser = localStore.forUser(invalidDateUid);

    async function seedGuest(uid, user, createdAt) {
        const metadata = { uid, accountType: 'guest' };
        if (createdAt !== undefined) metadata.createdAt = createdAt;
        await user.collection('_localMeta').doc('usage').set(metadata);
        await user.collection('users').doc(uid).collection('items').doc('item').set({ name: uid });
    }

    await seedGuest(expiredUid, expiredUser, Date.now() - 8 * 24 * 60 * 60 * 1000);
    await seedGuest(activeUid, activeUser, Date.now() - 6 * 24 * 60 * 60 * 1000);
    await seedGuest(otherUid, otherUser, Date.now());
    await seedGuest(missingDateUid, missingDateUser);
    await seedGuest(invalidDateUid, invalidDateUser, 'not-a-date');
    await localStore.setLocalState(expiredUid, 'guest:ui-state', { selectedItemId: 'item' });
    await localStore.setLocalState(expiredUid, 'account:pos-cache', { preserved: true });
    await localStore.setLocalState(expiredUid, 'account:local-image-blob:retained', new Blob(['account image']));
    await localStore.setLocalState(activeUid, 'guest:ui-state', { preserved: true });
    await ordinaryUser.collection('_localMeta').doc('usage').set({
        uid: ordinaryUid,
        accountType: 'registered',
        createdAt: Date.now() - 8 * 24 * 60 * 60 * 1000
    });
    await ordinaryUser.collection('users').doc(ordinaryUid).collection('items').doc('item').set({ name: 'Registered data' });
    await localStore.setLocalState(ordinaryUid, 'account:pos-cache', { preserved: true });

    const originalObjectStoreGetAll = IDBObjectStore.prototype.getAll;
    const originalIndexGetAll = IDBIndex.prototype.getAll;
    const originalIndexOpenCursor = IDBIndex.prototype.openCursor;
    const metadataQueries = [];
    let uidValueCursorCount = 0;
    IDBObjectStore.prototype.getAll = function () {
        throw new Error('Cleanup must not read all object-store records.');
    };
    IDBIndex.prototype.getAll = function (range) {
        if (this.name === 'byPathId') metadataQueries.push({ range, indexName: this.name });
        return originalIndexGetAll.call(this, range);
    };
    IDBIndex.prototype.openCursor = function (...args) {
        if (this.name === 'byUid') uidValueCursorCount += 1;
        return originalIndexOpenCursor.apply(this, args);
    };

    try {
        await localStore.ensureGuestAccount(triggerUid);
    } finally {
        IDBObjectStore.prototype.getAll = originalObjectStoreGetAll;
        IDBIndex.prototype.getAll = originalIndexGetAll;
        IDBIndex.prototype.openCursor = originalIndexOpenCursor;
    }

    assert.equal(metadataQueries.length, 1);
    assert.deepEqual(Array.from(metadataQueries[0].range.lower), ['_localMeta', 'usage']);
    assert.deepEqual(Array.from(metadataQueries[0].range.upper), ['_localMeta', 'usage']);
    assert.equal(uidValueCursorCount, 0);

    assert.equal((await expiredUser.collection('users').doc(expiredUid).collection('items').doc('item').get()).exists, false);
    assert.equal((await expiredUser.collection('_localMeta').doc('usage').get()).exists, false);
    assert.equal(await localStore.getLocalState(expiredUid, 'guest:ui-state'), null);
    assert.equal(await localStore.getLocalState(expiredUid, 'account:pos-cache'), null);
    assert.equal(await localStore.getLocalState(expiredUid, 'account:local-image-blob:retained'), null);

    for (const [uid, user] of [
        [activeUid, activeUser],
        [otherUid, otherUser],
        [missingDateUid, missingDateUser],
        [invalidDateUid, invalidDateUser]
    ]) {
        assert.equal((await user.collection('users').doc(uid).collection('items').doc('item').get()).exists, true);
        assert.equal((await user.collection('_localMeta').doc('usage').get()).exists, true);
    }
    assert.equal((await localStore.getLocalState(activeUid, 'guest:ui-state')).preserved, true);
    assert.equal((await localStore.getLocalState(ordinaryUid, 'account:pos-cache')).preserved, true);
    assert.equal((await ordinaryUser.collection('users').doc(ordinaryUid).collection('items').doc('item').get()).data().name, 'Registered data');
});

test('expiry cleanup read errors reject without deleting records', async () => {
    const expiredUid = `read-error-${randomUUID()}`;
    const triggerUid = `read-trigger-${randomUUID()}`;
    const user = localStore.forUser(expiredUid);
    await user.collection('_localMeta').doc('usage').set({
        uid: expiredUid,
        accountType: 'guest',
        createdAt: Date.now() - 8 * 24 * 60 * 60 * 1000
    });
    const item = user.collection('users').doc(expiredUid).collection('items').doc('item');
    await item.set({ name: 'Must remain after failed cleanup' });

    const originalIndexGetAll = IDBIndex.prototype.getAll;
    IDBIndex.prototype.getAll = function (range) {
        if (this.name === 'byPathId') throw new Error('Simulated expiration-index read failure.');
        return originalIndexGetAll.call(this, range);
    };
    try {
        await assert.rejects(localStore.ensureGuestAccount(triggerUid), /Simulated expiration-index read failure/);
    } finally {
        IDBIndex.prototype.getAll = originalIndexGetAll;
    }

    assert.equal((await item.get()).exists, true);
    assert.equal((await user.collection('_localMeta').doc('usage').get()).exists, true);
});

test('expiry cleanup delete errors abort the transaction and preserve all guest records', async () => {
    const expiredUid = `delete-error-${randomUUID()}`;
    const triggerUid = `delete-trigger-${randomUUID()}`;
    const user = localStore.forUser(expiredUid);
    await user.collection('_localMeta').doc('usage').set({
        uid: expiredUid,
        accountType: 'guest',
        createdAt: Date.now() - 8 * 24 * 60 * 60 * 1000
    });
    const item = user.collection('users').doc(expiredUid).collection('items').doc('item');
    await item.set({ name: 'Must remain after failed cleanup' });
    await localStore.setLocalState(expiredUid, 'guest:ui-state', { selectedItemId: 'item' });

    const originalDelete = IDBObjectStore.prototype.delete;
    let deleteRequests = 0;
    IDBObjectStore.prototype.delete = function (key) {
        if (this.name === 'records' && typeof key === 'string' && key.indexOf(expiredUid + '\u0000') === 0) {
            deleteRequests += 1;
            if (deleteRequests === 2) throw new Error('Simulated IndexedDB delete failure.');
        }
        return originalDelete.call(this, key);
    };
    try {
        await assert.rejects(localStore.ensureGuestAccount(triggerUid), /Simulated IndexedDB delete failure/);
    } finally {
        IDBObjectStore.prototype.delete = originalDelete;
    }

    assert.equal(deleteRequests, 2);
    assert.equal((await item.get()).exists, true);
    assert.equal((await user.collection('_localMeta').doc('usage').get()).exists, true);
    assert.equal((await localStore.getLocalState(expiredUid, 'guest:ui-state')).selectedItemId, 'item');
});

test('expiry cleanup still works after reopening the database', async () => {
    await reopenTestStore();
    const expiredUid = `reopened-expired-${randomUUID()}`;
    const triggerUid = `reopened-trigger-${randomUUID()}`;
    const user = localStore.forUser(expiredUid);
    await user.collection('_localMeta').doc('usage').set({
        uid: expiredUid,
        accountType: 'guest',
        createdAt: Date.now() - 8 * 24 * 60 * 60 * 1000
    });
    const item = user.collection('users').doc(expiredUid).collection('items').doc('item');
    await item.set({ name: 'Expired after reopening' });

    await localStore.ensureGuestAccount(triggerUid);

    assert.equal((await item.get()).exists, false);
    assert.equal((await user.collection('_localMeta').doc('usage').get()).exists, false);
    await assert.rejects(localStore.ensureGuestAccount(expiredUid), (error) => error.code === 'guest/expired');
});
