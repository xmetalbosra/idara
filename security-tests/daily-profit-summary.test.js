import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { fileURLToPath } from 'node:url';

const sourcePath = fileURLToPath(new URL('../js/mob-admin-helpers.js', import.meta.url));
const source = await readFile(sourcePath, 'utf8');
const sandbox = { window: {}, Number, String, Math, Object, Array };
runInNewContext(source, sandbox, { filename: sourcePath });

const helpers = sandbox.window.XMetalMobileSalesHelpers;

test('currency input formatting groups thousands and removes insignificant decimal zeros', () => {
    assert.equal(helpers.formatCurrencyInput(15000), '15,000');
    assert.equal(helpers.formatCurrencyInput('15000.00'), '15,000');
    assert.equal(helpers.formatCurrencyInput('15000.50'), '15,000.5');
    assert.equal(helpers.formatCurrencyInput('1,250,000.25'), '1,250,000.25');
    assert.equal(helpers.formatCurrencyInput('15,00'), null);
});

test('secondary currency conversion requires a valid positive exchange rate', () => {
    assert.equal(helpers.convertCurrencyToPrimary(31, 'secondary', 15500), 0.002);
    assert.equal(helpers.convertCurrencyToPrimary(0, 'secondary', 15500), 0);
    assert.equal(helpers.convertCurrencyToPrimary(31, 'secondary', 0), null);
    assert.equal(helpers.convertCurrencyToPrimary(31, 'secondary', null), null);
    assert.equal(helpers.convertCurrencyToPrimary(1, 'secondary', Number.MIN_VALUE), null);
    assert.equal(helpers.convertCurrencyToPrimary(null, 'primary', 0), null);
    assert.equal(helpers.convertCurrencyToPrimary(31, 'primary', 0), 31);
});

test('historical rate notices require enabled secondary currency and secondary display mode', () => {
    assert.equal(helpers.shouldDisplayMissingRateNotice(false, 'secondary'), false);
    assert.equal(helpers.shouldDisplayMissingRateNotice(false, 'both'), false);
    assert.equal(helpers.shouldDisplayMissingRateNotice(true, 'primary'), false);
    assert.equal(helpers.shouldDisplayMissingRateNotice(true, 'secondary'), true);
    assert.equal(helpers.shouldDisplayMissingRateNotice(true, 'both'), true);
});

test('export filename suffixes include local date/time and an export sequence number', () => {
    const date = new Date(2026, 11, 9, 16, 47, 22, 875);
    assert.equal(
        helpers.formatExportFilenameSuffix(date.getTime(), 12),
        '20261209-164722-875-export-0012'
    );
    assert.throws(() => helpers.formatExportFilenameSuffix(date.getTime(), 0), /غير صالح/);
});

test('missing profit is derived from recorded unit price and purchase cost', () => {
    assert.equal(helpers.profitForSale({
        quantity: 2,
        unitPrice: 3.5,
        purchasePriceAtTime: 1,
        profit: null
    }), 5);
    assert.equal(helpers.profitForSale({
        quantity: 2,
        unitPrice: 3.5,
        purchasePriceAtTime: null,
        profit: null
    }), null);
});

test('invoice profit uses the saved discounted total and requires every cost', () => {
    const invoice = {
        type: 'invoice',
        totalAmount: 9,
        profit: null,
        invoiceItems: [
            { quantity: 2, unitPrice: 5, purchasePriceAtTime: 2 },
            { quantity: 1, unitPrice: 3, purchasePriceAtTime: 1 }
        ]
    };
    assert.equal(helpers.profitForSale(invoice), 4);
    assert.equal(helpers.calculateInvoiceTotals([
        { quantity: 1, unitPrice: 5, purchasePriceAtTime: 0 }
    ], null, 0).profit, 5);
    assert.equal(helpers.calculateInvoiceTotals([
        { quantity: 1, unitPrice: 5, purchasePriceAtTime: null }
    ], null, 0).profit, null);
    assert.equal(helpers.profitForSale({
        ...invoice,
        invoiceItems: [{ quantity: 1, unitPrice: 5, purchasePriceAtTime: null }]
    }), null);
});

test('daily contribution derives primary profit and converts using the saved rate', () => {
    const contribution = helpers.dailyProfitContribution({
        quantity: 2,
        unitPrice: 3,
        totalAmount: 6,
        purchasePriceAtTime: 1,
        profit: null,
        exchangeRateAtSale: 1000,
        secondaryCurrencyEnabledAtSale: true
    });

    assert.equal(contribution.salesPrimary, 6);
    assert.equal(contribution.salesSecondary, 6000);
    assert.equal(contribution.profitPrimary, 4);
    assert.equal(contribution.profitSecondary, 4000);
    assert.equal(contribution.missingProfitCount, 0);
    assert.equal(contribution.missingProfitRateCount, 0);
});

test('missing historical exchange rate is reported as incomplete conversion, not a blocking profit error', () => {
    const contribution = helpers.dailyProfitContribution({
        quantity: 1,
        unitPrice: 5,
        purchasePriceAtTime: 2,
        profit: null,
        exchangeRateAtSale: null
    });

    assert.equal(contribution.profitPrimary, 3);
    assert.equal(contribution.profitSecondary, 0);
    assert.equal(contribution.missingProfitRateCount, 1);
    assert.equal(contribution.missingSalesRateCount, 1);
    assert.equal(helpers.hasBlockingDailyProfitIssue([contribution]), false);
});

test('sales made with secondary currency disabled do not use a saved or current conversion rate', () => {
    const contribution = helpers.dailyProfitContribution({
        quantity: 1,
        unitPrice: 2,
        totalAmount: 2,
        purchasePriceAtTime: 1,
        profit: 1,
        exchangeRateAtSale: 15000,
        secondaryCurrencyEnabledAtSale: false
    });

    assert.equal(contribution.salesPrimary, 2);
    assert.equal(contribution.salesSecondary, 0);
    assert.equal(contribution.profitPrimary, 1);
    assert.equal(contribution.profitSecondary, 0);
    assert.equal(contribution.missingSalesRateCount, 1);
    assert.equal(contribution.missingProfitRateCount, 1);
});

test('contribution comparison rejects missing fields and detects exact summary drift', () => {
    const expected = helpers.dailyProfitContribution({
        quantity: 1,
        unitPrice: 5,
        totalAmount: 5,
        purchasePriceAtTime: 2,
        profit: 3,
        exchangeRateAtSale: 10
    });
    const actual = helpers.emptyDailyProfitContribution();
    helpers.addDailyProfitContribution(actual, expected);

    assert.equal(helpers.dailyProfitContributionsMatch(actual, expected), true);
    assert.equal(helpers.dailyProfitContributionsMatch({}, expected), false);
    assert.equal(helpers.dailyProfitContributionsMatch({ ...actual, profitPrimary: 4 }, expected), false);
});

test('creating a daily summary does not require reconciliation unless prior data may be stale', () => {
    assert.equal(helpers.needsDailyProfitReconciliation({}, false, null, false), false);
    assert.equal(helpers.needsDailyProfitReconciliation({}, true, null, false), false);
    assert.equal(helpers.needsDailyProfitReconciliation({}, false, { saleId: 'old-sale' }, false), true);
    assert.equal(helpers.needsDailyProfitReconciliation({}, true, { saleId: 'old-sale' }, false), true);
    assert.equal(helpers.needsDailyProfitReconciliation({ needsReconciliation: true }, true, null, false), true);
});
