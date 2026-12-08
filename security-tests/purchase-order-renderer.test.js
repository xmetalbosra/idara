import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';

const helpersPath = fileURLToPath(new URL('../js/purchase-order-helpers.js', import.meta.url));
const rendererPath = fileURLToPath(new URL('../js/purchase-order-renderer.js', import.meta.url));
const helpersSource = await readFile(helpersPath, 'utf8');
const rendererSource = await readFile(rendererPath, 'utf8');
const drawnText = [];

function createContext() {
    return {
        measureText(value) {
            return { width: Array.from(String(value)).length * 8 };
        },
        fillText(value) {
            drawnText.push(String(value));
        },
        scale() {},
        fillRect() {},
        strokeRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        quadraticCurveTo() {},
        closePath() {},
        fill() {},
        stroke() {}
    };
}

const document = {
    createElement() {
        return { width: 0, height: 0, getContext: createContext };
    }
};
const sandbox = { window: { document } };
runInNewContext(helpersSource, sandbox, { filename: helpersPath });
runInNewContext(rendererSource, sandbox, { filename: rendererPath });

test('purchase-order export includes only the compact table and item/quantity summary', async () => {
    drawnText.length = 0;
    const renderer = sandbox.window.IdaraPurchaseOrderRenderer;
    const prepared = await renderer.prepare({
        orderNumber: 'PO-20261205-1',
        createdAt: Date.now(),
        items: [
            {
                registered: true,
                productId: 'internal-product-id',
                productName: 'منتج مسجل',
                quantity: 2,
                unitPrice: 987,
                lineTotal: 1974
            },
            {
                registered: false,
                productName: 'منتج يدوي',
                quantity: 3,
                unitPrice: 45,
                lineTotal: 135
            }
        ]
    });

    assert.equal(renderer.pageCount(prepared), 1);
    renderer.renderPage(prepared, 0, 1);
    const exportedText = drawnText.join('\n');

    for (const expected of [
        'م',
        'اسم المنتج',
        'الكمية',
        'منتج مسجل',
        'منتج يدوي',
        'إجمالي عدد الأصناف',
        'إجمالي عدد القطع',
        '2',
        '5'
    ]) {
        assert.ok(exportedText.includes(expected), `Expected export text to include ${expected}`);
    }
    for (const forbidden of ['سعر الوحدة', 'إجمالي الصنف', 'الإجمالي المعروف', '987', '1974', '135', '$', 'internal-product-id']) {
        assert.ok(!exportedText.includes(forbidden), `Export must not include ${forbidden}`);
    }
});

test('purchase-order preview sorts products in Arabic alphabetical order', async () => {
    const renderer = sandbox.window.IdaraPurchaseOrderRenderer;
    const prepared = await renderer.prepare({
        items: ['تفاح', 'تمر', 'أرز'].map((productName) => ({
            registered: false,
            productName,
            quantity: 1,
            unitPrice: 1
        }))
    });

    assert.deepEqual(
        JSON.parse(JSON.stringify(prepared.rows.map((row) => row.line.productName))),
        ['أرز', 'تفاح', 'تمر']
    );
});

test('long compact exports paginate every product and place the summary on the final page', async () => {
    drawnText.length = 0;
    const renderer = sandbox.window.IdaraPurchaseOrderRenderer;
    const items = Array.from({ length: 61 }, (_, index) => ({
        registered: false,
        productName: `صنف ${index + 1}`,
        quantity: 1,
        unitPrice: 987654
    }));
    const prepared = await renderer.prepare({ orderNumber: 'PO-long', createdAt: Date.now(), items });

    assert.ok(renderer.pageCount(prepared) > 1);
    assert.deepEqual(
        JSON.parse(JSON.stringify(prepared.pages.flat().map((row) => row.serial))),
        items.map((_, index) => index + 1)
    );
    prepared.pages.forEach((_, pageIndex) => renderer.renderPage(prepared, pageIndex, 1));
    const exportedText = drawnText.join('\n');
    assert.ok(exportedText.includes('إجمالي عدد الأصناف'));
    assert.ok(exportedText.includes('إجمالي عدد القطع'));
    assert.ok(!exportedText.includes('987654'));
});
