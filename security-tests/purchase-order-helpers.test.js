import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';

const sourcePath = fileURLToPath(new URL('../js/purchase-order-helpers.js', import.meta.url));
const source = await readFile(sourcePath, 'utf8');
const sandbox = { window: {}, Number, String, Math, Error, Object, Array };
runInNewContext(source, sandbox, { filename: sourcePath });

const helpers = sandbox.window.IdaraPurchaseOrderHelpers;

test('purchase order amounts accept grouped currency input', () => {
    const [line] = helpers.upsertRegisteredLine([], {
        id: 'item-grouped-price',
        name: 'سعر مفصول بالآلاف',
        quantity: 2
    }, 2);
    const priced = helpers.requireUnitPrice({
        ...line,
        unitPrice: '15,000.5',
        unitPriceInput: '15,000.5'
    });

    assert.equal(priced.unitPrice, 15000.5);
    assert.equal(priced.lineTotal, 30001);
    assert.equal(helpers.finiteNumber('15,00'), null);
});

test('unpriced lines stay unknown and do not enter the known total', () => {
    const summary = helpers.summarize([
        { registered: true, productId: 'item-1', productName: 'مسجل غير مسعر', quantity: 3, unitPrice: null },
        { registered: false, productName: 'غير مسجل مسعر', quantity: 2, unitPrice: 1.25 },
        { registered: true, productId: 'item-2', productName: 'مسجل مسعر', quantity: 4, unitPrice: 2.5 }
    ]);

    assert.equal(summary.itemCount, 3);
    assert.equal(summary.quantity, 9);
    assert.equal(summary.pricedRegisteredCount, 1);
    assert.equal(summary.pricedRegisteredQuantity, 4);
    assert.equal(summary.pricedRegisteredTotal, 10);
    assert.equal(summary.pricedUnregisteredCount, 1);
    assert.equal(summary.pricedUnregisteredTotal, 2.5);
    assert.equal(summary.unpricedCount, 1);
    assert.equal(summary.unpricedQuantity, 3);
    assert.equal(summary.knownTotal, 12.5);
    assert.equal(summary.pricingComplete, false);
});

test('registered product additions update one line instead of creating duplicates', () => {
    const product = { id: 'item-1', name: 'مسجل', code: 'A-1', quantity: 2 };
    const first = helpers.upsertRegisteredLine([], product, 2);
    const second = helpers.upsertRegisteredLine(first, product, 3);

    assert.equal(second.length, 1);
    assert.equal(second[0].quantity, 5);
    assert.equal(second[0].unitPrice, null);
    assert.equal(second[0].stockAtCreation, 2);
});

test('registered product additions use the recorded purchase price', () => {
    const product = {
        id: 'item-1',
        name: 'مسجل',
        quantity: 4,
        purchasePrice: 3.25
    };
    const [line] = helpers.upsertRegisteredLine([], product, 2);
    const [updatedLine] = helpers.upsertRegisteredLine([line], {
        ...product,
        purchasePrice: 4
    }, 3);

    assert.equal(line.unitPrice, 3.25);
    assert.equal(line.lineTotal, 6.5);
    assert.equal(updatedLine.quantity, 5);
    assert.equal(updatedLine.unitPrice, 3.25);
    assert.equal(updatedLine.lineTotal, 16.25);
});

test('secondary-currency purchase prices below one primary cent retain their value', () => {
    const exchangeRate = 15500;
    const [line] = helpers.upsertRegisteredLine([], {
        id: 'item-secondary-price',
        name: 'منتج بسعر ثانوي',
        quantity: 1,
        purchasePrice: 1 / exchangeRate
    }, 1);
    const summary = helpers.summarize([line]);

    assert.notEqual(line.unitPrice, 0);
    assert.equal(Math.round(line.unitPrice * exchangeRate * 100) / 100, 1);
    assert.equal(Math.round(line.lineTotal * exchangeRate * 100) / 100, 1);
    assert.equal(Math.round(summary.knownTotal * exchangeRate * 100) / 100, 1);
});

test('a purchase price is required for completion while a zero price is valid', () => {
    const line = {
        registered: false,
        productName: 'منتج',
        quantity: 1,
        unitPrice: null
    };
    assert.throws(() => helpers.requireUnitPrice(line), /سعر شراء الوحدة/);
    assert.equal(helpers.requireUnitPrice({ ...line, unitPrice: 0 }).unitPrice, 0);
});

test('registered product sorting supports name and both stock directions without mutating inventory order', () => {
    const products = [
        { id: 'b', name: 'ب', quantity: 0 },
        { id: 'a', name: 'أ', quantity: 9 },
        { id: 'c', name: 'ج', quantity: 4 }
    ];

    assert.deepEqual(helpers.sortProducts(products, 'name-asc').map((item) => item.id), ['a', 'b', 'c']);
    assert.deepEqual(helpers.sortProducts(products, 'stock-asc').map((item) => item.id), ['b', 'c', 'a']);
    assert.deepEqual(helpers.sortProducts(products, 'stock-desc').map((item) => item.id), ['a', 'c', 'b']);
    assert.deepEqual(products.map((item) => item.id), ['b', 'a', 'c']);
});

test('registered products without a commercial code never expose their internal ID as a code', () => {
    const [line] = helpers.upsertRegisteredLine([], { id: 'internal-id-1', name: 'منتج', quantity: 2 }, 1);
    assert.equal(line.productCode, '');
    assert.equal(line.productId, 'internal-id-1');
});

test('line normalization rejects invalid quantities and negative prices', () => {
    assert.throws(() => helpers.normalizeLine({
        registered: false,
        productName: 'منتج',
        quantity: 0,
        unitPrice: null
    }), /أكبر من صفر/);
    assert.throws(() => helpers.normalizeLine({
        registered: false,
        productName: 'منتج',
        quantity: 1,
        unitPrice: -0.01
    }), /سالبًا/);
});

test('line totals and summary amounts are rounded to currency precision', () => {
    const line = helpers.normalizeLine({
        registered: false,
        productName: 'منتج',
        quantity: 3,
        unitPrice: 0.1
    });

    assert.equal(line.lineTotal, 0.3);
    assert.equal(helpers.summarize([line]).knownTotal, 0.3);
});

test('derived secondary-currency input removes floating-point display noise', () => {
    const exchangeRate = 15500;
    const line = helpers.normalizeLine({
        registered: true,
        productId: 'item-1',
        productName: 'منتج',
        quantity: 1,
        unitPrice: 1 / exchangeRate,
        priceCurrencyMode: 'secondary',
        unitPriceExchangeRate: exchangeRate
    });

    assert.equal(String(helpers.roundMoney(line.unitPrice * exchangeRate)), '1');
});

test('long orders paginate every row without clipping rows to the page limit', () => {
    const heights = Array.from({ length: 61 }, (_, index) => index === 23 ? 560 : 35);
    const pages = helpers.paginateRowHeights(heights, 520);
    const indexes = pages.flat();

    assert.equal(indexes.length, heights.length);
    assert.deepEqual(JSON.parse(JSON.stringify(indexes)), heights.map((_, index) => index));
    assert.ok(pages.length > 1);
    assert.ok(pages.some((page) => page.includes(23)));
});
