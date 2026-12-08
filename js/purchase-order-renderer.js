(function (global) {
    'use strict';

    var PAGE_WIDTH = 840;
    var PAGE_HEIGHT = 1188;
    var PAGE_LEFT = 40;
    var PAGE_RIGHT = 800;
    var TABLE_TOP = 220;
    var TABLE_HEADER_HEIGHT = 42;
    var MAX_ROW_AREA = 490;
    var SERIAL_COLUMN_WIDTH = 48;
    var QUANTITY_COLUMN_WIDTH = 120;
    var NOTES_COLUMN_WIDTH = 180;
    var PRODUCT_COLUMN_WIDTH = PAGE_RIGHT - PAGE_LEFT -
        SERIAL_COLUMN_WIDTH - QUANTITY_COLUMN_WIDTH - NOTES_COLUMN_WIDTH;
    var FONT = '"CairoLocal", Cairo, Arial, sans-serif';
    var helpers = global.IdaraPurchaseOrderHelpers;

    function wrapText(context, value, maxWidth) {
        var words = String(value).split(/\s+/).filter(Boolean);
        var lines = [];
        var line = '';
        words.forEach(function (word) {
            var candidate = line ? line + ' ' + word : word;
            if (context.measureText(candidate).width <= maxWidth) {
                line = candidate;
                return;
            }
            if (line) lines.push(line);
            line = '';
            if (context.measureText(word).width <= maxWidth) {
                line = word;
                return;
            }
            var fragment = '';
            Array.from(word).forEach(function (character) {
                var next = fragment + character;
                if (context.measureText(next).width <= maxWidth) fragment = next;
                else {
                    if (fragment) lines.push(fragment);
                    fragment = character;
                }
            });
            line = fragment;
        });
        if (line) lines.push(line);
        return lines.length ? lines : ['—'];
    }

    function quantityText(value) {
        return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(Number(value) || 0);
    }

    function prepareRows(lines, context) {
        return lines.map(function (sourceLine, index) {
            var line = helpers.normalizeLine(sourceLine);
            var nameLines = wrapText(context, line.productName, PRODUCT_COLUMN_WIDTH - 20);
            context.font = '400 12px ' + FONT;
            var noteLines = line.note ? wrapText(context, line.note, NOTES_COLUMN_WIDTH - 16) : [];
            context.font = '700 14px ' + FONT;
            var lineCount = Math.max(nameLines.length, noteLines.length, 1);
            return {
                line: line,
                serial: index + 1,
                nameLines: nameLines,
                noteLines: noteLines,
                height: Math.max(34, 14 + lineCount * 20)
            };
        });
    }

    async function prepare(order) {
        if (!helpers) throw new Error('أدوات طلبات الشراء غير متاحة.');
        if (global.document.fonts && global.document.fonts.ready) {
            await global.document.fonts.ready;
            await Promise.all([
                global.document.fonts.load('400 12px CairoLocal'),
                global.document.fonts.load('600 13px CairoLocal'),
                global.document.fonts.load('700 14px CairoLocal'),
                global.document.fonts.load('800 20px CairoLocal')
            ]);
        }
        var measuringCanvas = global.document.createElement('canvas');
        var measuringContext = measuringCanvas.getContext('2d');
        if (!measuringContext) throw new Error('Canvas غير متاح لتجهيز صورة طلب الشراء.');
        measuringContext.direction = 'rtl';
        measuringContext.font = '700 14px ' + FONT;
        var lines = Array.isArray(order && order.items) ? order.items : [];
        var rows = prepareRows(lines.slice().sort(function (left, right) {
            return String(left && left.productName || '').localeCompare(String(right && right.productName || ''), 'ar');
        }), measuringContext);
        var maxRowsHeight = MAX_ROW_AREA - 40;
        var pages = helpers.paginateRowHeights(rows.map(function (row) { return row.height; }), maxRowsHeight)
            .map(function (indexes) { return indexes.map(function (index) { return rows[index]; }); });
        return {
            order: order || {},
            rows: rows,
            pages: pages,
            summary: helpers.summarize(lines)
        };
    }

    function roundedRect(context, x, y, width, height, radius) {
        context.beginPath();
        context.moveTo(x + radius, y);
        context.lineTo(x + width - radius, y);
        context.quadraticCurveTo(x + width, y, x + width, y + radius);
        context.lineTo(x + width, y + height - radius);
        context.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
        context.lineTo(x + radius, y + height);
        context.quadraticCurveTo(x, y + height, x, y + height - radius);
        context.lineTo(x, y + radius);
        context.quadraticCurveTo(x, y, x + radius, y);
        context.closePath();
    }

    function drawHeader(context, prepared, pageIndex) {
        var order = prepared.order;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.direction = 'rtl';
        context.fillStyle = '#0f766e';
        context.font = '800 25px ' + FONT;
        context.fillText('طلب شراء', PAGE_WIDTH / 2, 64);
        context.fillStyle = '#53657a';
        context.font = '700 13px ' + FONT;
        context.fillText(String(order.orderNumber || 'طلب شراء جديد'), PAGE_WIDTH / 2, 94);

        context.textAlign = 'right';
        context.textBaseline = 'alphabetic';
        context.fillStyle = '#243449';
        context.font = '700 13px ' + FONT;
        var dateText = order.createdAt
            ? new Intl.DateTimeFormat('ar-SA-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(Number(order.createdAt)))
            : 'مسودة';
        context.fillText('تاريخ الإنشاء: ' + dateText, PAGE_RIGHT - 8, 132, 390);
        context.textAlign = 'left';
        context.fillText('الصفحة ' + (pageIndex + 1) + ' من ' + prepared.pages.length, PAGE_LEFT + 8, 132, 170);
        context.strokeStyle = '#c6a253';
        context.lineWidth = 2;
        context.beginPath();
        context.moveTo(PAGE_LEFT, 178);
        context.lineTo(PAGE_RIGHT, 178);
        context.stroke();
    }

    function drawTableHeader(context, y) {
        var columns = [
            { title: 'م', width: SERIAL_COLUMN_WIDTH },
            { title: 'اسم المنتج', width: PRODUCT_COLUMN_WIDTH },
            { title: 'الكمية', width: QUANTITY_COLUMN_WIDTH },
            { title: 'ملاحظات', width: NOTES_COLUMN_WIDTH }
        ];
        var right = PAGE_RIGHT;
        columns.forEach(function (column) {
            var left = right - column.width;
            context.fillStyle = '#0f766e';
            context.fillRect(left, y, column.width, TABLE_HEADER_HEIGHT);
            context.strokeStyle = '#345b58';
            context.lineWidth = 1;
            context.strokeRect(left, y, column.width, TABLE_HEADER_HEIGHT);
            context.fillStyle = '#ffffff';
            context.font = '700 13px ' + FONT;
            context.textAlign = 'center';
            context.textBaseline = 'middle';
            context.direction = 'rtl';
            context.fillText(column.title, left + column.width / 2, y + TABLE_HEADER_HEIGHT / 2, column.width - 8);
            right = left;
        });
    }

    function drawRow(context, row, y, rowIndex) {
        var serialLeft = PAGE_RIGHT - SERIAL_COLUMN_WIDTH;
        var nameLeft = serialLeft - PRODUCT_COLUMN_WIDTH;
        var quantityLeft = nameLeft - QUANTITY_COLUMN_WIDTH;
        var notesLeft = quantityLeft - NOTES_COLUMN_WIDTH;
        context.fillStyle = rowIndex % 2 === 0 ? '#f0f8f6' : '#ffffff';
        context.fillRect(PAGE_LEFT, y, PAGE_RIGHT - PAGE_LEFT, row.height);
        context.strokeStyle = '#a8b5c3';
        context.lineWidth = 1;
        context.strokeRect(PAGE_LEFT, y, PAGE_RIGHT - PAGE_LEFT, row.height);
        [
            { left: serialLeft, width: SERIAL_COLUMN_WIDTH },
            { left: nameLeft, width: PRODUCT_COLUMN_WIDTH },
            { left: quantityLeft, width: QUANTITY_COLUMN_WIDTH },
            { left: notesLeft, width: NOTES_COLUMN_WIDTH }
        ].forEach(function (column) {
            context.strokeRect(column.left, y, column.width, row.height);
        });

        context.fillStyle = '#1f3045';
        context.font = '700 13px ' + FONT;
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.direction = 'ltr';
        context.fillText(String(row.serial), serialLeft + SERIAL_COLUMN_WIDTH / 2, y + row.height / 2, SERIAL_COLUMN_WIDTH - 8);
        context.fillText(quantityText(row.line.quantity), quantityLeft + QUANTITY_COLUMN_WIDTH / 2, y + row.height / 2, QUANTITY_COLUMN_WIDTH - 12);

        context.textAlign = 'right';
        context.textBaseline = 'alphabetic';
        context.direction = 'rtl';
        var textY = y + (row.height - Math.max(row.nameLines.length, row.noteLines.length) * 20) / 2 + 15;
        var nameWidth = PRODUCT_COLUMN_WIDTH;
        var textX = nameLeft + nameWidth - 10;
        context.fillStyle = '#1f3045';
        context.font = '700 14px ' + FONT;
        row.nameLines.forEach(function (line, index) {
            context.fillText(line, textX, textY + index * 20, nameWidth - 20);
        });
        if (row.noteLines.length) {
            context.fillStyle = '#53657a';
            context.font = '400 12px ' + FONT;
            row.noteLines.forEach(function (line, index) {
                context.fillText(line, notesLeft + NOTES_COLUMN_WIDTH - 8, textY + index * 20, NOTES_COLUMN_WIDTH - 16);
            });
        }
    }

    function drawMetric(context, x, y, width, label, value, color) {
        context.fillStyle = '#ffffff';
        roundedRect(context, x, y, width, 43, 8);
        context.fill();
        context.strokeStyle = '#cbd5df';
        context.lineWidth = 1;
        context.stroke();
        context.textAlign = 'center';
        context.textBaseline = 'alphabetic';
        context.direction = 'rtl';
        context.fillStyle = '#53657a';
        context.font = '600 9px ' + FONT;
        context.fillText(label, x + width / 2, y + 15, width - 10);
        context.fillStyle = color || '#203044';
        context.font = '800 11px ' + FONT;
        context.fillText(value, x + width / 2, y + 33, width - 10);
    }

    function drawSummary(context, prepared, top) {
        var summary = prepared.summary;
        var width = PAGE_RIGHT - PAGE_LEFT;
        var y = top + 8;
        context.fillStyle = '#0f766e';
        context.font = '800 15px ' + FONT;
        context.textAlign = 'right';
        context.textBaseline = 'alphabetic';
        context.direction = 'rtl';
        context.fillText('ملخص الطلبية', PAGE_RIGHT - 4, y + 14);
        y += 24;
        var gap = 7;
        var metricWidth = (width - gap) / 2;
        drawMetric(context, PAGE_RIGHT - metricWidth, y, metricWidth, 'إجمالي عدد الأصناف', quantityText(summary.itemCount), '#0f766e');
        drawMetric(context, PAGE_LEFT, y, metricWidth, 'إجمالي عدد القطع', quantityText(summary.quantity), '#0f766e');
        return y + 50;
    }

    function pageCount(prepared) {
        return prepared && Array.isArray(prepared.pages) ? prepared.pages.length : 0;
    }

    function renderPage(prepared, pageIndex, imageScale) {
        if (!prepared || !Array.isArray(prepared.pages) || !prepared.pages[pageIndex]) {
            throw new Error('صفحة طلب الشراء المطلوبة غير موجودة.');
        }
        var scale = imageScale === 3 ? 3 : 1;
        var pageRows = prepared.pages[pageIndex];
        var rowHeight = pageRows.reduce(function (total, row) { return total + row.height; }, 0);
        var tableBottom = TABLE_TOP + TABLE_HEADER_HEIGHT + rowHeight;
        var lastPage = pageIndex === prepared.pages.length - 1;
        var estimatedHeight = lastPage ? tableBottom + 110 : Math.max(PAGE_HEIGHT, tableBottom + 110);
        var canvas = global.document.createElement('canvas');
        canvas.width = PAGE_WIDTH * scale;
        canvas.height = Math.max(PAGE_HEIGHT, estimatedHeight) * scale;
        var context = canvas.getContext('2d');
        if (!context) throw new Error('Canvas غير متاح لإنشاء صورة طلب الشراء.');
        context.scale(scale, scale);
        context.direction = 'rtl';
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width / scale, canvas.height / scale);
        context.strokeStyle = '#c6a253';
        context.lineWidth = 2;
        context.strokeRect(20, 20, PAGE_WIDTH - 40, canvas.height / scale - 40);
        drawHeader(context, prepared, pageIndex);
        drawTableHeader(context, TABLE_TOP);

        var y = TABLE_TOP + TABLE_HEADER_HEIGHT;
        pageRows.forEach(function (row, index) {
            drawRow(context, row, y, index);
            y += row.height;
        });
        if (lastPage) y = drawSummary(context, prepared, y + 10);
        else if (!lastPage) {
            context.fillStyle = '#176b59';
            context.font = '700 11px ' + FONT;
            context.textAlign = 'center';
            context.fillText('يتبع جدول المنتجات في الصفحة التالية', PAGE_WIDTH / 2, Math.min(canvas.height / scale - 58, y + 24));
        }
        return canvas;
    }

    global.IdaraPurchaseOrderRenderer = {
        prepare: prepare,
        pageCount: pageCount,
        renderPage: renderPage
    };
}(window));
