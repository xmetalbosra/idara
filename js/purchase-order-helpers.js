(function (global) {
    'use strict';

    function finiteNumber(value) {
        if (value === null || value === undefined || String(value).trim() === '') return null;
        var text = String(value).trim();
        if (text.indexOf(',') !== -1) {
            if (!/^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d*)?$/.test(text)) return null;
            text = text.replace(/,/g, '');
        }
        var parsed = Number(text);
        return Number.isFinite(parsed) ? parsed : null;
    }

    function roundMoney(value) {
        return Math.round((value + Number.EPSILON) * 100) / 100;
    }

    function preciseAmount(value) {
        return Number(value.toFixed(12));
    }

    function normalizeLine(line) {
        if (!line || typeof line !== 'object' || Array.isArray(line)) {
            throw new Error('بيانات صنف طلب الشراء غير صالحة.');
        }
        var registered = line.registered === true;
        var productId = registered ? String(line.productId || '').trim() : '';
        var productName = String(line.productName || '').trim();
        var quantity = finiteNumber(line.quantity);
        var unitPrice = finiteNumber(line.unitPrice);
        if (!productName) throw new Error('اسم المنتج مطلوب.');
        if (registered && !productId) throw new Error('معرّف المنتج المسجل مطلوب.');
        if (quantity === null || quantity <= 0) throw new Error('يجب أن تكون الكمية المطلوبة أكبر من صفر.');
        if (unitPrice !== null && unitPrice < 0) throw new Error('لا يمكن أن يكون سعر الشراء سالبًا.');

        var normalizedUnitPrice = unitPrice === null ? null : preciseAmount(unitPrice);
        var lineTotal = normalizedUnitPrice === null ? null : preciseAmount(quantity * normalizedUnitPrice);
        if (lineTotal !== null && !Number.isFinite(lineTotal)) {
            throw new Error('إجمالي سعر الصنف يتجاوز القيمة المسموح بها.');
        }
        return {
            lineId: String(line.lineId || (registered ? productId : '')).trim(),
            registered: registered,
            productId: registered ? productId : null,
            productName: productName,
            productCode: String(line.productCode || '').trim(),
            stockAtCreation: finiteNumber(line.stockAtCreation),
            quantity: quantity,
            unitPrice: normalizedUnitPrice,
            unitPriceInput: finiteNumber(line.unitPriceInput),
            unitPriceExchangeRate: finiteNumber(line.unitPriceExchangeRate),
            priceCurrencyMode: line.priceCurrencyMode === 'secondary' ? 'secondary' : 'primary',
            note: String(line.note || '').trim(),
            lineTotal: lineTotal
        };
    }

    function requireUnitPrice(line) {
        var normalized = normalizeLine(line);
        if (normalized.unitPrice === null) {
            throw new Error('أدخل سعر شراء الوحدة لكل منتج قبل الحفظ.');
        }
        return normalized;
    }

    function sortProducts(products, mode) {
        var sortMode = mode === 'stock-asc' || mode === 'stock-desc' ? mode : 'name-asc';
        return (Array.isArray(products) ? products : []).slice().sort(function (left, right) {
            if (sortMode !== 'name-asc') {
                var leftQuantity = finiteNumber(left && left.quantity) || 0;
                var rightQuantity = finiteNumber(right && right.quantity) || 0;
                var quantityDifference = sortMode === 'stock-asc'
                    ? leftQuantity - rightQuantity
                    : rightQuantity - leftQuantity;
                if (quantityDifference) return quantityDifference;
            }
            return String(left && left.name || '').localeCompare(String(right && right.name || ''), 'ar');
        });
    }

    function upsertRegisteredLine(lines, product, quantity) {
        var productId = String(product && product.id || '').trim();
        if (!productId) throw new Error('المنتج المسجل غير صالح.');
        var addQuantity = finiteNumber(quantity);
        if (addQuantity === null || addQuantity <= 0) throw new Error('أدخل كمية مطلوبة أكبر من صفر.');
        var next = Array.isArray(lines) ? lines.map(normalizeLine) : [];
        var existingIndex = next.findIndex(function (line) {
            return line.registered && line.productId === productId;
        });
        if (existingIndex !== -1) {
            next[existingIndex] = normalizeLine(Object.assign({}, next[existingIndex], {
                quantity: next[existingIndex].quantity + addQuantity
            }));
            return next;
        }
        next.push(normalizeLine({
            lineId: productId,
            registered: true,
            productId: productId,
            productName: product.name,
            productCode: product.code || product.sku || product.barcode || product.productCode || '',
            stockAtCreation: product.quantity,
            quantity: addQuantity,
            unitPrice: product.purchasePrice
        }));
        return next;
    }

    function summarize(lines) {
        var result = {
            itemCount: 0,
            quantity: 0,
            pricedRegisteredCount: 0,
            pricedRegisteredQuantity: 0,
            pricedRegisteredTotal: 0,
            pricedUnregisteredCount: 0,
            pricedUnregisteredQuantity: 0,
            pricedUnregisteredTotal: 0,
            unpricedCount: 0,
            unpricedQuantity: 0,
            unpricedRegisteredCount: 0,
            unpricedRegisteredQuantity: 0,
            unpricedUnregisteredCount: 0,
            unpricedUnregisteredQuantity: 0,
            pricedCount: 0,
            pricedQuantity: 0,
            knownTotal: 0,
            pricingComplete: true
        };
        (Array.isArray(lines) ? lines : []).forEach(function (sourceLine) {
            var line = normalizeLine(sourceLine);
            result.itemCount += 1;
            result.quantity += line.quantity;
            if (line.unitPrice === null) {
                result.unpricedCount += 1;
                result.unpricedQuantity += line.quantity;
                result.pricingComplete = false;
                if (line.registered) {
                    result.unpricedRegisteredCount += 1;
                    result.unpricedRegisteredQuantity += line.quantity;
                } else {
                    result.unpricedUnregisteredCount += 1;
                    result.unpricedUnregisteredQuantity += line.quantity;
                }
                return;
            }
            result.pricedCount += 1;
            result.pricedQuantity += line.quantity;
            result.knownTotal += line.lineTotal;
            if (line.registered) {
                result.pricedRegisteredCount += 1;
                result.pricedRegisteredQuantity += line.quantity;
                result.pricedRegisteredTotal += line.lineTotal;
            } else {
                result.pricedUnregisteredCount += 1;
                result.pricedUnregisteredQuantity += line.quantity;
                result.pricedUnregisteredTotal += line.lineTotal;
            }
        });
        result.quantity = Math.round((result.quantity + Number.EPSILON) * 100) / 100;
        result.pricedQuantity = Math.round((result.pricedQuantity + Number.EPSILON) * 100) / 100;
        result.unpricedQuantity = Math.round((result.unpricedQuantity + Number.EPSILON) * 100) / 100;
        result.pricedRegisteredQuantity = Math.round((result.pricedRegisteredQuantity + Number.EPSILON) * 100) / 100;
        result.pricedUnregisteredQuantity = Math.round((result.pricedUnregisteredQuantity + Number.EPSILON) * 100) / 100;
        result.unpricedRegisteredQuantity = Math.round((result.unpricedRegisteredQuantity + Number.EPSILON) * 100) / 100;
        result.unpricedUnregisteredQuantity = Math.round((result.unpricedUnregisteredQuantity + Number.EPSILON) * 100) / 100;
        result.pricedRegisteredTotal = preciseAmount(result.pricedRegisteredTotal);
        result.pricedUnregisteredTotal = preciseAmount(result.pricedUnregisteredTotal);
        result.knownTotal = preciseAmount(result.knownTotal);
        return result;
    }

    function paginateRowHeights(heights, maxHeight) {
        var maximum = finiteNumber(maxHeight);
        if (maximum === null || maximum <= 0) throw new Error('مساحة صفحة التصدير غير صالحة.');
        var pages = [];
        var currentPage = [];
        var currentHeight = 0;
        (Array.isArray(heights) ? heights : []).forEach(function (sourceHeight, index) {
            var height = finiteNumber(sourceHeight);
            if (height === null || height <= 0) throw new Error('ارتفاع صف التصدير غير صالح.');
            if (currentPage.length && currentHeight + height > maximum) {
                pages.push(currentPage);
                currentPage = [];
                currentHeight = 0;
            }
            currentPage.push(index);
            currentHeight += height;
            if (height > maximum) {
                pages.push(currentPage);
                currentPage = [];
                currentHeight = 0;
            }
        });
        if (currentPage.length || !pages.length) pages.push(currentPage);
        return pages;
    }

    global.IdaraPurchaseOrderHelpers = {
        finiteNumber: finiteNumber,
        normalizeLine: normalizeLine,
        requireUnitPrice: requireUnitPrice,
        sortProducts: sortProducts,
        upsertRegisteredLine: upsertRegisteredLine,
        summarize: summarize,
        roundMoney: roundMoney,
        paginateRowHeights: paginateRowHeights
    };
}(window));
