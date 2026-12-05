import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';

const sourcePath = fileURLToPath(new URL('../js/guest-local-store.js', import.meta.url));
const source = await readFile(sourcePath, 'utf8');
const sandbox = {
    window: {
        indexedDB,
        crypto: { randomUUID },
        BroadcastChannel: undefined
    },
    indexedDB,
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

const localStore = sandbox.window.XMetalGuestLocalStore;

after(async () => {
    await localStore._test.reset();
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
    await localStore._test.reopen();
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
    assert.deepEqual(firstActivityPage.docs.map((doc) => doc.id), ['page-0', 'page-1']);
    assert.deepEqual(secondActivityPage.docs.map((doc) => doc.id), ['page-2']);

    const purchaseInvoiceRef = reopenedA.collection('users').doc(uidA)
        .collection('purchaseInvoices').doc('invoice-1');
    await purchaseInvoiceRef.set({ recordType: 'summary', totalPurchaseAmount: 125 });
    const purchaseInvoicePage = await reopenedA.collection('users').doc(uidA)
        .collection('purchaseInvoices').where('recordType', '==', 'summary').limit(25).get();
    assert.deepEqual(purchaseInvoicePage.docs.map((doc) => doc.id), ['invoice-1']);

    const purchaseOrderA = reopenedA.collection('users').doc(uidA)
        .collection('purchaseOrders').doc('request-same-id');
    const purchaseOrderB = localStore.forUser(uidB).collection('users').doc(uidB)
        .collection('purchaseOrders').doc('request-same-id');
    await purchaseOrderA.set({ orderNumber: 'PO-A', items: [{ productName: 'Local A' }] });
    await purchaseOrderB.set({ orderNumber: 'PO-B', items: [{ productName: 'Local B' }] });
    assert.equal((await purchaseOrderA.get()).data().orderNumber, 'PO-A');
    assert.equal((await purchaseOrderB.get()).data().orderNumber, 'PO-B');
    assert.deepEqual(
        (await reopenedA.collection('users').doc(uidA).collection('purchaseOrders').orderBy('orderNumber').get())
            .docs.map((doc) => doc.data().orderNumber),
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
    await reopenedA.collection('_localMeta').doc('usage').set({
        ...usage.data(),
        createdAt: Date.now() - 31 * 24 * 60 * 60 * 1000
    });
    const expiry = await localStore.ensureGuestAccount(uidA);
    assert.equal(expiry.resetExpiredData, true);
    assert.equal((await reopenedA.collection('users').doc(uidA).collection('items').doc('same-id').get()).exists, false);
    const resetUsage = (await reopenedA.collection('_localMeta').doc('usage').get()).data();
    assert.equal(resetUsage.status, 'approved');
    assert.equal(Object.hasOwn(resetUsage, 'productCount'), false);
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
        (await ordersA.orderBy('createdAt', 'asc').get()).docs.map((document) => document.id).sort(),
        ['order-1', 'order-2']
    );
    assert.equal((await ordersB.orderBy('createdAt', 'asc').get()).docs.length, 0);
});
