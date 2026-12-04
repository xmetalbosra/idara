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

    const result = backup.validatePayload(payload);
    assert.equal(result.counts.sales, 5);
    assert.equal(result.visibleCounts.sales, 1);
    assert.equal(result.counts.purchaseInvoices, 3);
    assert.equal(result.visibleCounts.purchaseInvoices, 1);
    assert.equal(result.counts.activityLog, 4);
    assert.equal(result.visibleCounts.activityLog, 2);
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
