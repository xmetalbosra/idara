(function (global) {
    'use strict';

    function finiteNumber(value) {
        if (value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null;
        var text = String(value).trim();
        if (text.indexOf(',') !== -1) {
            if (!/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(text)) return null;
            text = text.replace(/,/g, '');
        }
        var parsed = Number(text);
        return Number.isFinite(parsed) ? parsed : null;
    }

    function formatCurrencyInput(value) {
        var amount = finiteNumber(value);
        return amount === null ? null : new Intl.NumberFormat('en-US', { maximumFractionDigits: 20 }).format(amount);
    }

    function convertCurrencyToPrimary(value, mode, exchangeRate) {
        var amount = finiteNumber(value);
        if (amount === null) return null;
        if (mode !== 'secondary') return amount;
        var rate = finiteNumber(exchangeRate);
        if (rate === null || rate <= 0) return null;
        var primaryAmount = amount / rate;
        return Number.isFinite(primaryAmount) ? primaryAmount : null;
    }

    function shouldDisplayMissingRateNotice(secondaryEnabled, displayMode) {
        return secondaryEnabled === true && (displayMode === 'secondary' || displayMode === 'both');
    }

    function formatExportFilenameSuffix(timestamp, exportNumber) {
        if (!Number.isSafeInteger(timestamp) || timestamp < 0 ||
            !Number.isSafeInteger(exportNumber) || exportNumber < 1) {
            throw new Error('وقت أو رقم التصدير غير صالح.');
        }
        var date = new Date(timestamp);
        function pad(value, length) {
            return String(value).padStart(length, '0');
        }
        return pad(date.getFullYear(), 4) + pad(date.getMonth() + 1, 2) + pad(date.getDate(), 2) +
            '-' + pad(date.getHours(), 2) + pad(date.getMinutes(), 2) + pad(date.getSeconds(), 2) +
            '-' + pad(date.getMilliseconds(), 3) + '-export-' + pad(exportNumber, 4);
    }

    function calculateInvoiceTotals(lines, discountMode, discountValue) {
        var quantity = 0;
        var subtotal = 0;
        var cost = 0;
        var missingCost = false;
        (Array.isArray(lines) ? lines : []).forEach(function (line) {
            var lineQuantity = Number(line && line.quantity) || 0;
            var unitPrice = Number(line && line.unitPrice) || 0;
            var purchasePrice = finiteNumber(line && line.purchasePriceAtTime);
            quantity += lineQuantity;
            subtotal += lineQuantity * unitPrice;
            if (purchasePrice === null) missingCost = true;
            else cost += lineQuantity * purchasePrice;
        });
        subtotal = Number(subtotal.toFixed(10));
        cost = missingCost ? null : Number(cost.toFixed(10));
        var value = Math.max(0, Number(discountValue) || 0);
        var discountAmount = discountMode === 'percentage'
            ? Number((subtotal * Math.min(value, 100) / 100).toFixed(10))
            : discountMode === 'amount'
                ? Math.min(subtotal, Number(value.toFixed(10)))
                : 0;
        var totalAmount = Number(Math.max(0, subtotal - discountAmount).toFixed(10));
        return {
            quantity: Number(quantity.toFixed(2)),
            subtotal: subtotal,
            cost: cost,
            discountAmount: discountAmount,
            totalAmount: totalAmount,
            profit: cost === null ? null : Number((totalAmount - cost).toFixed(10))
        };
    }

    function profitForSale(sale) {
        if (!sale || typeof sale !== 'object') return null;
        var storedProfit = finiteNumber(sale.profit);
        if (storedProfit !== null) return storedProfit;

        if (sale.type === 'invoice') {
            var lines = Array.isArray(sale.invoiceItems) ? sale.invoiceItems : [];
            if (!lines.length || lines.some(function (line) {
                return finiteNumber(line && line.quantity) === null ||
                    finiteNumber(line && line.unitPrice) === null ||
                    finiteNumber(line && line.purchasePriceAtTime) === null;
            })) return null;

            var discount = sale.discount || {};
            var discountMode = sale.discountMode || discount.mode ||
                (finiteNumber(sale.discountAmount) > 0 ? 'amount' : null);
            var discountValue = discountMode === 'percentage'
                ? finiteNumber(sale.discountValue)
                : finiteNumber(sale.discountAmount);
            if (discountValue === null) {
                discountValue = discountMode === 'percentage'
                    ? finiteNumber(discount.value)
                    : finiteNumber(discount.amount);
            }
            if (discountValue === null) discountValue = 0;
            var calculated = calculateInvoiceTotals(lines, discountMode, discountValue);
            var storedTotal = finiteNumber(sale.totalAmount);
            return calculated.cost === null
                ? null
                : storedTotal === null ? calculated.profit : storedTotal - calculated.cost;
        }

        var quantity = finiteNumber(sale.quantity);
        var unitPrice = finiteNumber(sale.unitPrice);
        var purchasePrice = finiteNumber(sale.purchasePriceAtTime);
        return quantity === null || unitPrice === null || purchasePrice === null
            ? null
            : (unitPrice - purchasePrice) * quantity;
    }

    function emptyDailyProfitContribution() {
        return {
            salesPrimary: 0,
            salesSecondary: 0,
            profitPrimary: 0,
            profitSecondary: 0,
            saleCount: 0,
            missingProfitCount: 0,
            missingProfitRateCount: 0,
            missingSalesRateCount: 0
        };
    }

    function saleTotalPrimary(sale) {
        var total = finiteNumber(sale.totalAmount);
        if (total !== null) return total;
        if (sale.type === 'invoice') {
            var gross = finiteNumber(sale.grossAmount);
            if (gross === null) {
                var lines = Array.isArray(sale.invoiceItems) ? sale.invoiceItems : [];
                if (!lines.length || lines.some(function (line) {
                    return finiteNumber(line && line.quantity) === null || finiteNumber(line && line.unitPrice) === null;
                })) return 0;
                gross = lines.reduce(function (sum, line) {
                    return sum + finiteNumber(line.quantity) * finiteNumber(line.unitPrice);
                }, 0);
            }
            return Math.max(0, gross - (finiteNumber(sale.discountAmount) || 0));
        }
        var quantity = finiteNumber(sale.quantity);
        var unitPrice = finiteNumber(sale.unitPrice);
        return quantity === null || unitPrice === null ? 0 : quantity * unitPrice;
    }

    function dailyProfitContribution(sale) {
        var empty = emptyDailyProfitContribution();
        if (!sale || sale.status === 'cancelled') return empty;
        var total = saleTotalPrimary(sale);
        var profit = profitForSale(sale);
        var rate = finiteNumber(sale.exchangeRateAtSale);
        var validRate = sale.secondaryCurrencyEnabledAtSale !== false && rate !== null && rate > 0;
        return {
            salesPrimary: total,
            salesSecondary: validRate ? total * rate : 0,
            profitPrimary: profit === null ? 0 : profit,
            profitSecondary: profit === null || !validRate ? 0 : profit * rate,
            saleCount: 1,
            missingProfitCount: profit === null ? 1 : 0,
            missingProfitRateCount: profit !== null && !validRate ? 1 : 0,
            missingSalesRateCount: !validRate ? 1 : 0
        };
    }

    function roundedSummaryNumber(value) {
        var number = finiteNumber(value);
        return Number(((number === null ? 0 : number)).toFixed(10));
    }

    function addDailyProfitContribution(target, contribution) {
        var fields = Object.keys(emptyDailyProfitContribution());
        fields.forEach(function (field) {
            target[field] = roundedSummaryNumber(
                (finiteNumber(target[field]) || 0) + (finiteNumber(contribution && contribution[field]) || 0)
            );
        });
        return target;
    }

    function dailyProfitContributionsMatch(actual, expected) {
        if (!actual || typeof actual !== 'object') return false;
        return Object.keys(emptyDailyProfitContribution()).every(function (field) {
            var actualValue = finiteNumber(actual[field]);
            var expectedValue = finiteNumber(expected && expected[field]);
            return actualValue !== null && expectedValue !== null &&
                Math.abs(actualValue - expectedValue) <= 0.0000001;
        });
    }

    function hasBlockingDailyProfitIssue(periods) {
        return (Array.isArray(periods) ? periods : []).some(function (period) {
            return Boolean(period && period.needsReconciliation) ||
                (finiteNumber(period && period.missingProfitCount) || 0) > 0;
        });
    }

    function needsDailyProfitReconciliation(existing, summaryExists, previousSale, hasAppliedContribution) {
        return Boolean(existing && existing.needsReconciliation) ||
            Boolean(previousSale && (!summaryExists || !hasAppliedContribution));
    }

    function invoiceStockDeltas(previousLines, nextLines) {
        var deltas = Object.create(null);
        (Array.isArray(previousLines) ? previousLines : []).forEach(function (line) {
            if (!line || line.itemId === undefined || line.itemId === null) return;
            var itemId = String(line.itemId);
            deltas[itemId] = (deltas[itemId] || 0) + (Number(line.quantity) || 0);
        });
        (Array.isArray(nextLines) ? nextLines : []).forEach(function (line) {
            if (!line || line.itemId === undefined || line.itemId === null) return;
            var itemId = String(line.itemId);
            deltas[itemId] = (deltas[itemId] || 0) - (Number(line.quantity) || 0);
        });
        Object.keys(deltas).forEach(function (itemId) {
            deltas[itemId] = Number(deltas[itemId].toFixed(2));
            if (!deltas[itemId]) delete deltas[itemId];
        });
        return deltas;
    }

    var helpers = {
        finiteNumber: finiteNumber,
        formatCurrencyInput: formatCurrencyInput,
        convertCurrencyToPrimary: convertCurrencyToPrimary,
        shouldDisplayMissingRateNotice: shouldDisplayMissingRateNotice,
        formatExportFilenameSuffix: formatExportFilenameSuffix,
        calculateInvoiceTotals: calculateInvoiceTotals,
        invoiceStockDeltas: invoiceStockDeltas,
        profitForSale: profitForSale,
        emptyDailyProfitContribution: emptyDailyProfitContribution,
        dailyProfitContribution: dailyProfitContribution,
        roundedSummaryNumber: roundedSummaryNumber,
        addDailyProfitContribution: addDailyProfitContribution,
        dailyProfitContributionsMatch: dailyProfitContributionsMatch,
        hasBlockingDailyProfitIssue: hasBlockingDailyProfitIssue,
        needsDailyProfitReconciliation: needsDailyProfitReconciliation
    };

    global.XMetalMobileSalesHelpers = helpers;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = helpers;
    }
})(typeof window !== 'undefined' ? window : globalThis);
