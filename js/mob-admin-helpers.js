(function (global) {
    'use strict';

    function calculateInvoiceTotals(lines, discountMode, discountValue) {
        var quantity = 0;
        var subtotal = 0;
        var cost = 0;
        (Array.isArray(lines) ? lines : []).forEach(function (line) {
            var lineQuantity = Number(line && line.quantity) || 0;
            var unitPrice = Number(line && line.unitPrice) || 0;
            var purchasePrice = Number(line && line.purchasePriceAtTime) || 0;
            quantity += lineQuantity;
            subtotal += lineQuantity * unitPrice;
            cost += lineQuantity * purchasePrice;
        });
        subtotal = Number(subtotal.toFixed(10));
        cost = Number(cost.toFixed(10));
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
            profit: Number((totalAmount - cost).toFixed(10))
        };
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
        calculateInvoiceTotals: calculateInvoiceTotals,
        invoiceStockDeltas: invoiceStockDeltas
    };

    global.XMetalMobileSalesHelpers = helpers;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = helpers;
    }
})(typeof window !== 'undefined' ? window : globalThis);
