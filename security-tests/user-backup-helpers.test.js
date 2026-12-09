import assert from 'node:assert/strict';
import { test } from 'node:test';
import backup from '../js/user-backup-helpers.js';

function createPayload(overrides = {}) {
    const collections = Object.fromEntries(backup.collections.map(name => [name, []]));
    collections.items.push({ id: 'item-1', data: { name: 'منتج', quantity: 3 } });
    collections.stats.push({
        id: 'dailyProfit_source-user_2026-12-03',
        data: { ownerUid: 'source-user', businessDate: '2026-12-03' }
    });
    return {
        format: backup.format,
        version: backup.version,
        exportedAt: '2026-12-03T12:00:00.000Z',
        sourceUid: 'source-user',
        sourceAccountType: 'registered',
        profile: { displayName: 'اسم', companyProfile: { name: 'شركة' } },
        collections,
        balanceVerificationDetails: [],
        ...overrides
    };
}

test('backup codec round-trips dates, blobs, and marker-shaped user objects', async () => {
    const original = {
        createdAt: new Date('2026-12-03T12:00:00.000Z'),
        image: { blob: new Blob(['image bytes'], { type: 'image/jpeg' }) },
        userValue: { __xmetalBackupValue: 'date', value: 'keep as user data' },
        specialKeys: JSON.parse('{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}}}')
    };

    const encoded = await backup.encodeValue(original);
    const decoded = await backup.decodeValue(encoded);

    assert.equal(decoded.createdAt.toISOString(), original.createdAt.toISOString());
    assert.equal(decoded.image.blob.type, 'image/jpeg');
    assert.equal(await decoded.image.blob.text(), 'image bytes');
    assert.deepEqual(decoded.userValue, original.userValue);
    assert.equal(Object.getPrototypeOf(decoded.specialKeys), Object.prototype);
    assert.equal(Object.prototype.hasOwnProperty.call(decoded.specialKeys, '__proto__'), true);
    assert.equal(Object.prototype.polluted, undefined);
    assert.deepEqual(decoded.specialKeys, original.specialKeys);
});

test('unavailable local images are recorded in the payload without blocking other backup data', async () => {
    const data = {
        after: {
            traderName: 'المورد',
            referenceImages: [{
                local: true,
                localKey: 'account:local-image-blob:missing-image',
                contentType: 'image/jpeg',
                isPrimary: true
            }]
        }
    };
    const missingMedia = [];

    backup.prepareUnavailableMedia(
        data,
        { collection: 'purchaseInvoices', documentId: '_detail_invoice-1' },
        missingMedia,
        Blob
    );

    assert.deepEqual(missingMedia, [{
        collection: 'purchaseInvoices',
        documentId: '_detail_invoice-1',
        fieldPath: 'after.referenceImages[0]',
        contentType: 'image/jpeg'
    }]);
    assert.deepEqual(data.after.referenceImages[0], {
        local: true,
        contentType: 'image/jpeg',
        isPrimary: true,
        mediaMissing: true
    });
    assert.equal(data.after.traderName, 'المورد');

    const payload = createPayload({
        collections: {
            ...createPayload().collections,
            purchaseInvoices: [{ id: '_detail_invoice-1', data: await backup.encodeValue(data) }]
        },
        missingMedia
    });
    const summary = backup.validatePayload(payload);
    const restoredDetail = await backup.decodeValue(payload.collections.purchaseInvoices[0].data);
    assert.equal(summary.counts.purchaseInvoices, 1);
    assert.equal(summary.missingMediaCount, 1);
    assert.equal(restoredDetail.after.traderName, 'المورد');
    assert.equal(restoredDetail.after.referenceImages[0].mediaMissing, true);
    assert.equal(Object.prototype.hasOwnProperty.call(restoredDetail.after.referenceImages[0], 'localKey'), false);
});

test('available blobs remain included and prior missing-image markers remain reportable', () => {
    const blob = new Blob(['image bytes'], { type: 'image/jpeg' });
    const data = {
        images: [
            { local: true, localId: 'available-image', blob, isPrimary: true },
            { local: true, localMissing: true, mediaMissing: true, localKey: 'account:old-key', contentType: 'image/png' }
        ]
    };
    const missingMedia = [];

    backup.prepareUnavailableMedia(
        data,
        { collection: 'items', documentId: 'item-1' },
        missingMedia,
        Blob
    );

    assert.equal(data.images[0].blob, blob);
    assert.equal(data.images[0].localId, 'available-image');
    assert.deepEqual(data.images[1], {
        local: true,
        mediaMissing: true,
        contentType: 'image/png'
    });
    assert.equal(missingMedia.length, 1);
    assert.equal(missingMedia[0].fieldPath, 'images[1]');
});

test('payload validation counts all supported collections and nested details', () => {
    const payload = createPayload({
        collections: {
            ...createPayload().collections,
            balanceVerifications: [{ id: 'check-1', data: { total: 10 } }]
        },
        balanceVerificationDetails: [{ parentId: 'check-1', id: 'entry', data: { actual: 10 } }]
    });

    const result = backup.validatePayload(payload);
    assert.equal(result.total, 4);
    assert.equal(result.counts.items, 1);
    assert.equal(result.counts.stats, 1);
    assert.equal(result.counts.balanceVerificationDetails, 1);
});

test('payload validation accepts optional missing-media reports and counts them', () => {
    const payload = createPayload({
        missingMedia: [{
            collection: 'balanceVerificationDetails',
            parentId: 'check-1',
            documentId: 'entry-1',
            fieldPath: 'evidence.images[0]',
            contentType: 'image/jpeg'
        }]
    });

    const result = backup.validatePayload(payload);
    assert.equal(result.missingMediaCount, 1);
    assert.deepEqual(result.missingMedia, payload.missingMedia);
    assert.equal(backup.validatePayload(createPayload()).missingMediaCount, 0);

    const invalid = createPayload({ missingMedia: [{ collection: 'items', documentId: 'item-1' }] });
    assert.throws(() => backup.validatePayload(invalid), /وصف صورة غير متاح/);
});

test('backup preview counts visible sales and invoices separately from internal documents', () => {
    const payload = createPayload();
    payload.collections.sales = [
        { id: 'sale-1', data: { source: 'mob-admin', type: 'invoice', timestamp: 1000 } },
        { id: '_detail_sale-1', data: { recordType: 'detail', summaryId: 'sale-1', invoiceItems: [] } },
        { id: '_meta_sale_counter', data: { source: 'mob-admin', type: 'sale-counter', timestamp: 0 } },
        { id: '_meta_invoice_counter', data: { source: 'mob-admin', type: 'invoice-counter', timestamp: 0 } },
        { id: '_meta_operation_counter', data: { source: 'mob-admin', type: 'operation-counter', timestamp: 0 } }
    ];
    payload.collections.purchaseInvoices = [
        { id: 'invoice-1', data: { recordType: 'summary' } },
        { id: '_detail_invoice-1', data: { recordType: 'detail', summaryId: 'invoice-1' } },
        { id: '_meta_legacy_migration', data: { migrated: true } }
    ];
    payload.collections.activityLog = [
        { id: 'operation-1', data: { recordType: 'summary', entity: 'sale' } },
        { id: '_detail_operation-1', data: { recordType: 'detail', summaryId: 'operation-1' } },
        { id: 'legacy-operation-1', data: { entity: 'product', actionType: 'updated' } },
        { id: '_detail_legacy-operation-1', data: { summaryId: 'legacy-operation-1' } }
    ];
    payload.collections.purchaseOrders = [
        { id: 'order-1', data: { recordType: 'purchaseOrder', items: [{ productName: 'منتج', quantity: 2 }] } },
        { id: 'order-2', data: { items: [{ productName: 'منتج آخر', quantity: 1 }] } },
        {
            id: backup.purchaseOrderCounterDocumentId,
            data: { type: 'purchase-order-counter', purchaseOrderCounter: 2, legacyOrderCount: 0 }
        }
    ];

    const result = backup.validatePayload(payload);
    assert.equal(result.counts.sales, 5);
    assert.equal(result.visibleCounts.sales, 1);
    assert.equal(result.counts.purchaseInvoices, 3);
    assert.equal(result.visibleCounts.purchaseInvoices, 1);
    assert.equal(result.counts.activityLog, 4);
    assert.equal(result.visibleCounts.activityLog, 2);
    assert.equal(result.counts.purchaseOrders, 3);
    assert.equal(result.visibleCounts.purchaseOrders, 2);
});

test('purchase-order counter restore preserves all fields and never rolls serials back', () => {
    const imported = {
        type: 'purchase-order-counter',
        source: 'mob-admin',
        purchaseOrderCounter: 8,
        legacyOrderCount: 2,
        updatedAt: new Date('2026-12-03T12:00:00.000Z')
    };
    const firstRestore = backup.mergePurchaseOrderCounter(
        { purchaseOrderCounter: 11, legacyOrderCount: 3, localMarker: 'keep' },
        imported,
        10,
        [
            { id: 'order-1', data: { recordType: 'purchaseOrder', serialNumber: 8, items: [] } },
            { id: 'order-2', data: { recordType: 'purchaseOrder', serialNumber: 13, items: [] } }
        ]
    );

    assert.equal(firstRestore.purchaseOrderCounter, 13);
    assert.equal(firstRestore.legacyOrderCount, 3);
    assert.equal(firstRestore.source, 'mob-admin');
    assert.equal(firstRestore.localMarker, 'keep');

    const repeatedRestore = backup.mergePurchaseOrderCounter(
        firstRestore,
        imported,
        13,
        [{ id: 'order-1', data: { recordType: 'purchaseOrder', serialNumber: 8, items: [] } }]
    );
    assert.equal(repeatedRestore.purchaseOrderCounter, 13);
    assert.equal(repeatedRestore.legacyOrderCount, 3);
});

test('payload validation rejects duplicate IDs and provider credentials', () => {
    const duplicate = createPayload();
    duplicate.collections.items.push({ id: 'item-1', data: { name: 'نسخة مكررة' } });
    assert.throws(() => backup.validatePayload(duplicate), /مكرر/);

    const credentials = createPayload();
    credentials.collections.settings.push({ id: 'cloudinary', data: { uploadPreset: 'private-value' } });
    assert.throws(() => backup.validatePayload(credentials), /إعدادات مزود الصور/);

    const internalSyncMetadata = createPayload();
    internalSyncMetadata.collections.stats.push({ id: '_sync', data: { revision_items: 3 } });
    assert.throws(() => backup.validatePayload(internalSyncMetadata), /المزامنة الداخلية/);
});

test('restore remaps account-bound profit summaries but preserves historical actors', () => {
    const summary = backup.remapDocument(
        'stats',
        { id: 'dailyProfit_source-user_2026-12-03', data: { ownerUid: 'source-user' } },
        'source-user',
        'target-user'
    );
    const sale = backup.remapDocument(
        'sales',
        { id: 'sale-1', data: { dailyProfitSummaryOwnerUid: 'source-user' } },
        'source-user',
        'target-user'
    );
    const log = backup.remapDocument(
        'activityLog',
        { id: 'log-1', data: { actor: { uid: 'source-user' } } },
        'source-user',
        'target-user'
    );

    assert.equal(summary.id, 'dailyProfit_target-user_2026-12-03');
    assert.equal(summary.data.ownerUid, 'target-user');
    assert.equal(sale.data.dailyProfitSummaryOwnerUid, 'target-user');
    assert.equal(log.data.actor.uid, 'source-user');
});

test('monthly reminders clamp month-end dates and weekly reminders advance seven days', () => {
    const january31 = new Date(2026, 0, 31, 12).getTime();
    const february28 = new Date(2026, 1, 28, 12).getTime();
    const nextWeek = new Date(2026, 1, 7, 12).getTime();

    assert.equal(backup.nextReminderAt(january31, 'monthly'), february28);
    assert.equal(backup.nextReminderAt(january31, 'weekly'), nextWeek);
    assert.throws(() => backup.nextReminderAt(january31, 'yearly'), /غير صالح/);
});

test('the first backup reminder is delayed at least one week without a previous backup', () => {
    const now = new Date(2026, 11, 9, 12).getTime();
    const nextWeek = now + 7 * 24 * 60 * 60 * 1000;
    const preferences = {
        enabled: true,
        interval: 'daily',
        lastBackupAt: 0,
        nextReminderAt: 0,
        firstReminderNotBefore: 0
    };

    const delayed = backup.ensureInitialReminderDelay(preferences, now);
    assert.equal(delayed.firstReminderNotBefore, nextWeek);
    assert.equal(delayed.nextReminderAt, nextWeek);

    const rescheduled = backup.ensureInitialReminderDelay({
        ...delayed,
        nextReminderAt: backup.nextReminderAt(now, 'daily')
    }, now);
    assert.equal(rescheduled.firstReminderNotBefore, nextWeek);
    assert.equal(rescheduled.nextReminderAt, nextWeek);

    const existingBackup = { ...preferences, lastBackupAt: now };
    assert.equal(backup.ensureInitialReminderDelay(existingBackup, now), existingBackup);
});
