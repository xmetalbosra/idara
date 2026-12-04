(function (global) {
    'use strict';

    var PAGE_WIDTH = 840;
    var PAGE_HEIGHT = 1188;
    var TABLE_LEFT = 40;
    var TABLE_RIGHT = 800;
    var TABLE_TOP = 288;
    var HEADER_HEIGHT = 42;
    var ROW_HEIGHT = 32;
    var FONT = '"CairoLocal", Cairo, Arial, sans-serif';
    var SOCIAL_COLORS = {
        facebook: '#1877f2',
        whatsapp: '#20a85a',
        telegram: '#229ed9'
    };

    function formatInvoiceNumber(value) {
        var number = Number(value);
        return Number.isSafeInteger(number) && number > 0
            ? String(number).padStart(6, '0')
            : 'غير محدد';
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

    function drawSocialIcon(context, platform, x, y, size) {
        context.save();
        var centerX = x + size / 2;
        var centerY = y + size / 2;
        var background;
        if (platform === 'instagram') {
            var gradient = context.createLinearGradient(x, y + size, x + size, y);
            gradient.addColorStop(0, '#feda75');
            gradient.addColorStop(.5, '#d62976');
            gradient.addColorStop(1, '#4f5bd5');
            background = gradient;
        } else {
            background = SOCIAL_COLORS[platform] || '#1877f2';
        }
        context.fillStyle = background;
        roundedRect(context, x, y, size, size, size * .24);
        context.fill();
        context.fillStyle = '#ffffff';
        context.strokeStyle = '#ffffff';
        context.lineWidth = size * .1;
        context.lineCap = 'round';
        context.lineJoin = 'round';
        if (platform === 'instagram') {
            context.strokeStyle = '#ffffff';
            context.lineWidth = size * .09;
            roundedRect(context, x + size * .22, y + size * .22, size * .56, size * .56, size * .17);
            context.stroke();
            context.beginPath();
            context.arc(centerX, centerY, size * .14, 0, Math.PI * 2);
            context.stroke();
            context.beginPath();
            context.arc(x + size * .69, y + size * .31, size * .045, 0, Math.PI * 2);
            context.fillStyle = '#ffffff';
            context.fill();
        } else if (platform === 'facebook') {
            context.font = 'bold ' + Math.round(size * .68) + 'px Arial, sans-serif';
            context.textAlign = 'center';
            context.textBaseline = 'middle';
            context.fillText('f', centerX, centerY + size * .04);
        } else if (platform === 'whatsapp') {
            context.lineWidth = size * .075;
            context.beginPath();
            context.moveTo(x + size * .67, y + size * .63);
            context.quadraticCurveTo(x + size * .78, y + size * .56, x + size * .77, y + size * .44);
            context.quadraticCurveTo(x + size * .76, y + size * .23, x + size * .5, y + size * .21);
            context.quadraticCurveTo(x + size * .23, y + size * .22, x + size * .22, y + size * .47);
            context.quadraticCurveTo(x + size * .2, y + size * .62, x + size * .34, y + size * .71);
            context.lineTo(x + size * .29, y + size * .82);
            context.lineTo(x + size * .44, y + size * .76);
            context.quadraticCurveTo(x + size * .57, y + size * .79, x + size * .67, y + size * .63);
            context.stroke();
            context.lineWidth = size * .085;
            context.beginPath();
            context.moveTo(x + size * .39, y + size * .39);
            context.lineTo(x + size * .43, y + size * .35);
            context.lineTo(x + size * .49, y + size * .45);
            context.lineTo(x + size * .45, y + size * .49);
            context.quadraticCurveTo(x + size * .5, y + size * .58, x + size * .58, y + size * .61);
            context.lineTo(x + size * .62, y + size * .57);
            context.lineTo(x + size * .68, y + size * .63);
            context.lineTo(x + size * .64, y + size * .68);
            context.quadraticCurveTo(x + size * .53, y + size * .69, x + size * .43, y + size * .58);
            context.quadraticCurveTo(x + size * .33, y + size * .47, x + size * .39, y + size * .39);
            context.stroke();
        } else if (platform === 'telegram') {
            context.beginPath();
            context.moveTo(x + size * .2, y + size * .48);
            context.lineTo(x + size * .81, y + size * .24);
            context.lineTo(x + size * .66, y + size * .79);
            context.lineTo(x + size * .49, y + size * .59);
            context.lineTo(x + size * .4, y + size * .7);
            context.lineTo(x + size * .42, y + size * .55);
            context.closePath();
            context.fill();
            context.beginPath();
            context.moveTo(x + size * .42, y + size * .55);
            context.lineTo(x + size * .66, y + size * .38);
            context.stroke();
        }
        context.restore();
    }

    function drawSocialLinks(context, socialLinks, centerY) {
        if (!socialLinks.length) return;
        context.save();
        context.font = '600 10px ' + FONT;
        context.textAlign = 'right';
        context.textBaseline = 'middle';
        context.direction = 'ltr';
        var iconSize = 20;
        var iconGap = 5;
        var itemGap = 12;
        var maxTextWidth = 150;
        var items = socialLinks.map(function (link) {
            var contact = String(link.url || '').trim();
            var textWidth = Math.min(context.measureText(contact).width, maxTextWidth);
            return { platform: link.platform, contact: contact, textWidth: textWidth, width: iconSize + iconGap + textWidth };
        });
        var totalWidth = items.reduce(function (total, item) { return total + item.width; }, 0) + itemGap * (items.length - 1);
        var scale = Math.min(1, 760 / totalWidth);
        context.translate(PAGE_WIDTH / 2, 0);
        context.scale(scale, 1);
        var right = totalWidth / 2;
        items.forEach(function (item) {
            context.fillStyle = '#263746';
            context.direction = /[\u0590-\u08ff]/i.test(item.contact) ? 'rtl' : 'ltr';
            context.fillText(item.contact, right, centerY, maxTextWidth);
            drawSocialIcon(context, item.platform, right - item.textWidth - iconGap - iconSize, centerY - iconSize / 2, iconSize);
            right -= item.width + itemGap;
        });
        context.restore();
    }

    function pageRowCounts(totalRows) {
        if (totalRows <= 20) return [totalRows];
        var counts = [];
        var remaining = totalRows;
        while (remaining > 24) {
            counts.push(24);
            remaining -= 24;
        }
        if (remaining <= 20) {
            counts.push(remaining);
        } else {
            counts.push(20);
            counts.push(remaining - 20);
        }
        return counts;
    }

    function drawBranding(context, company) {
        var contacts = Array.isArray(company.contacts) ? company.contacts.map(function (contact) {
            return [contact && contact.name, contact && contact.phone].filter(Boolean).join(' ');
        }).filter(Boolean) : [];
        var socialLinks = Array.isArray(company.socialLinks) ? company.socialLinks.filter(function (link) {
            return link && ['facebook', 'whatsapp', 'telegram', 'instagram'].includes(link.platform) && String(link.url || '').trim();
        }).slice(0, 4) : [];
        var thirdLine = [company.details, company.address, contacts.join('  -  ')].filter(Boolean).join('  -  ');
        var lines = [
            { text: company.name || '', font: '800 20px ' + FONT, size: 20 },
            { text: company.offerings || '', font: '800 18px ' + FONT, size: 18 },
            { text: thirdLine, font: '800 16px ' + FONT, size: 16 }
        ].filter(function (line) { return String(line.text).trim(); });
        if (!lines.length && !socialLinks.length) return null;

        var lineHeight = 34;
        var firstLineY = lines.length ? 74 - ((lines.length - 1) * lineHeight) / 2 : 74;
        context.save();
        context.direction = 'rtl';
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        lines.forEach(function (line, index) {
            context.fillStyle = '#111111';
            context.font = line.font;
            context.fillText(line.text, PAGE_WIDTH / 2, firstLineY + index * lineHeight, PAGE_WIDTH - 80);
        });
        var lastLineY = lines.length ? firstLineY + (lines.length - 1) * lineHeight : 74;
        var dividerY;
        if (socialLinks.length) {
            var lastLineSize = lines.length ? lines[lines.length - 1].size : 0;
            var socialY = lastLineY + lastLineSize / 2 + 16;
            drawSocialLinks(context, socialLinks, socialY);
            dividerY = socialY + 16;
        } else {
            dividerY = lastLineY + lines[lines.length - 1].size / 2 + 20;
        }
        context.strokeStyle = '#007d79';
        context.lineWidth = 2;
        context.beginPath();
        context.moveTo(40, dividerY);
        context.lineTo(PAGE_WIDTH - 40, dividerY);
        context.stroke();
        context.restore();
        return dividerY;
    }

    function drawSegments(context, y, segments) {
        if (!segments.length) return;
        context.save();
        var detailWidth = segments.reduce(function (total, segment) {
            context.font = (segment.red ? '800 ' : '600 ') + '14px ' + FONT;
            return total + context.measureText(segment.text).width;
        }, 0);
        var scale = Math.min(1, 760 / detailWidth);
        context.translate(PAGE_WIDTH / 2, 0);
        context.scale(scale, 1);
        var x = detailWidth / 2;
        context.direction = 'rtl';
        context.textAlign = 'right';
        segments.forEach(function (segment) {
            context.font = (segment.red ? '800 ' : '600 ') + '14px ' + FONT;
            context.fillStyle = segment.red ? '#c62828' : '#000000';
            context.fillText(segment.text, x, y);
            x -= context.measureText(segment.text).width;
        });
        context.restore();
    }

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

    function drawTable(context, rows, pageRowOffset, tableTop) {
        var columns = [
            { title: 'م', width: 42, key: 'number' },
            { title: 'اسم المنتج', width: 316.9324, key: 'name' },
            { title: 'السعر', width: 150.4006, key: 'unitPrice' },
            { title: 'الكمية', width: 100.2664, key: 'quantity' },
            { title: 'الإجمالي', width: 150.4006, key: 'total' }
        ];
        var right = TABLE_RIGHT;
        columns.forEach(function (column) {
            var left = right - column.width;
            context.fillStyle = '#007d79';
            context.fillRect(left, tableTop, column.width, HEADER_HEIGHT);
            context.strokeStyle = '#000000';
            context.lineWidth = 1;
            context.strokeRect(left, tableTop, column.width, HEADER_HEIGHT);
            context.fillStyle = '#ffffff';
            context.font = '700 12px ' + FONT;
            context.textAlign = 'center';
            context.fillText(column.title, left + column.width / 2, tableTop + 27, column.width - 8);
            right = left;
        });

        rows.forEach(function (row, rowIndex) {
            var y = tableTop + HEADER_HEIGHT + rowIndex * ROW_HEIGHT;
            context.fillStyle = rowIndex % 2 === 0 ? '#f3f9f8' : '#f6f8fb';
            context.fillRect(TABLE_LEFT, y, TABLE_RIGHT - TABLE_LEFT, ROW_HEIGHT);
            context.strokeStyle = '#000000';
            context.lineWidth = 1;
            context.strokeRect(TABLE_LEFT, y, TABLE_RIGHT - TABLE_LEFT, ROW_HEIGHT);
            var cellRight = TABLE_RIGHT;
            columns.forEach(function (column) {
                var left = cellRight - column.width;
                context.strokeRect(left, y, column.width, ROW_HEIGHT);
                var quantity = row.quantity === null || row.quantity === '' ? NaN : Number(row.quantity);
                var unitPrice = row.unitPrice === null || row.unitPrice === '' ? NaN : Number(row.unitPrice);
                var total = Number.isFinite(quantity) && Number.isFinite(unitPrice) ? quantity * unitPrice : null;
                var value = column.key === 'number'
                    ? String(pageRowOffset + rowIndex + 1)
                    : column.key === 'name'
                        ? row.itemName || 'منتج'
                        : column.key === 'quantity'
                            ? Number.isFinite(quantity) ? row.formatQuantity(quantity) : '—'
                            : column.key === 'unitPrice'
                                ? Number.isFinite(unitPrice) ? row.formatMoney(unitPrice) : '—'
                                : total === null ? '—' : row.formatMoney(total);
                context.fillStyle = '#203044';
                var textColumn = column.key === 'name';
                var maxWidth = column.width - (textColumn ? 14 : 8);
                var fontSize = 12;
                var wrapped;
                do {
                    context.font = '700 ' + fontSize + 'px ' + FONT;
                    wrapped = wrapText(context, value, maxWidth);
                    if (wrapped.length <= 2 || fontSize === 9) break;
                    fontSize -= 1;
                } while (true);
                if (wrapped.length > 2) wrapped = wrapped.slice(0, 2);
                context.font = '700 ' + fontSize + 'px ' + FONT;
                context.textAlign = textColumn ? 'right' : 'center';
                var textX = textColumn ? cellRight - 7 : left + column.width / 2;
                var lineHeight = fontSize + 1;
                var firstBaseline = y + (ROW_HEIGHT - wrapped.length * lineHeight) / 2 + fontSize * .85;
                wrapped.forEach(function (line, lineIndex) {
                    context.fillText(line, textX, firstBaseline + lineIndex * lineHeight, maxWidth);
                });
                cellRight = left;
            });
        });
        return tableTop + HEADER_HEIGHT + rows.length * ROW_HEIGHT;
    }

    function drawSummary(context, invoice, totals, top, formatMoney, formatQuantity) {
        var left = TABLE_LEFT;
        var right = TABLE_RIGHT;
        var width = right - left;
        var y = top + 6;
        context.fillStyle = '#ffffff';
        context.fillRect(left, top, width, 170);

        var countGap = 8;
        var countWidth = (width - 12 - countGap) / 2;
        var leftCountX = left + 6;
        var rightCountX = leftCountX + countWidth + countGap;
        context.fillStyle = '#007d79';
        context.fillRect(leftCountX, y, countWidth, 24);
        context.fillRect(rightCountX, y, countWidth, 24);
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillStyle = '#ffffff';
        context.font = '700 12px ' + FONT;
        context.fillText('إجمالي عدد الأصناف', rightCountX + countWidth / 2, y + 12, countWidth - 12);
        context.fillText('إجمالي عدد القطع', leftCountX + countWidth / 2, y + 12, countWidth - 12);
        context.textBaseline = 'alphabetic';
        y += 24;

        context.fillStyle = '#f3f9f8';
        context.fillRect(leftCountX, y, countWidth, 24);
        context.fillRect(rightCountX, y, countWidth, 24);
        context.strokeStyle = '#c6a253';
        context.lineWidth = 1;
        context.strokeRect(leftCountX, y, countWidth, 24);
        context.strokeRect(rightCountX, y, countWidth, 24);
        context.fillStyle = '#203044';
        context.font = '700 11px ' + FONT;
        context.textAlign = 'center';
        context.fillText(formatQuantity(totals.itemCount) + ' صنف', rightCountX + countWidth / 2, y + 15, countWidth - 16);
        context.fillText(formatQuantity(totals.quantity) + ' قطعة', leftCountX + countWidth / 2, y + 15, countWidth - 16);
        y += 32;

        context.fillStyle = '#007d79';
        context.fillRect(left + 6, y, width - 12, 22);
        context.fillStyle = '#ffffff';
        context.font = '700 12px ' + FONT;
        context.fillText('حساب إجمالي الفاتورة', (left + right) / 2, y + 15);
        y += 26;

        var hasDiscount = Number(totals.discountAmount) > 0 || invoice.discountPending;
        var cards = [];
        if (hasDiscount) {
            cards.push(
                { label: 'الإجمالي قبل الخصم', value: formatMoney(totals.subtotal), fill: '#e8f5f2', color: '#006e69' },
                { label: invoice.discountMode === 'percentage' ? 'الخصم (' + invoice.discountValue + '%)' : 'قيمة الخصم', value: invoice.discountPending ? '—' : formatMoney(totals.discountAmount), fill: '#fff0ed', color: '#c62828' }
            );
        }
        cards.push({
            label: hasDiscount ? 'الإجمالي بعد الخصم' : 'الإجمالي النهائي',
            value: formatMoney(totals.totalAmount),
            fill: '#e8f5f2',
            color: '#006e69',
            final: true
        });
        var cardGap = 8;
        var cardWidth = (width - 12 - cardGap * (cards.length - 1)) / cards.length;
        var cardHeight = 58;
        var cardRight = right - 6;
        cards.forEach(function (card) {
            var cardLeft = cardRight - cardWidth;
            context.fillStyle = card.fill;
            context.fillRect(cardLeft, y, cardWidth, cardHeight);
            context.strokeStyle = card.color === '#c62828' ? card.color : '#c6a253';
            context.lineWidth = 1;
            context.strokeRect(cardLeft, y, cardWidth, cardHeight);
            context.textAlign = 'center';
            context.fillStyle = card.color;
            context.font = '700 10px ' + FONT;
            context.fillText(card.label, cardLeft + cardWidth / 2, y + 15, cardWidth - 10);
            var valueFont = 12;
            do {
                context.font = '800 ' + valueFont + 'px ' + FONT;
                if (context.measureText(card.value).width <= cardWidth - 10 || valueFont === 8) break;
                valueFont -= 1;
            } while (true);
            if (card.final) {
                var valueWidth = Math.min(cardWidth - 12, context.measureText(card.value).width + 28);
                context.strokeStyle = '#c62828';
                context.lineWidth = 2;
                context.strokeRect(cardLeft + cardWidth / 2 - valueWidth / 2, y + 23, valueWidth, 22);
            }
            context.fillStyle = card.color;
            context.fillText(card.value, cardLeft + cardWidth / 2, y + 40, cardWidth - 10);
            cardRight = cardLeft - cardGap;
        });

        var bottom = y + cardHeight + 6;
        context.strokeStyle = '#e6a3a3';
        context.lineWidth = 2;
        context.strokeRect(left, top, width, bottom - top);
        return bottom;
    }

    function formatDateParts(timestamp) {
        var value = new Date((Number(timestamp) || Date.now()) + 3 * 60 * 60 * 1000);
        var weekdays = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
        var day = String(value.getUTCDate()).padStart(2, '0');
        var month = String(value.getUTCMonth() + 1).padStart(2, '0');
        var hour = String(value.getUTCHours()).padStart(2, '0');
        var minute = String(value.getUTCMinutes()).padStart(2, '0');
        return {
            date: weekdays[value.getUTCDay()] + ' ' + day + '-' + month + '-' + value.getUTCFullYear(),
            time: hour + ':' + minute
        };
    }

    async function render(invoice, imageScale, formatMoney, formatQuantity, requestedPageIndex) {
        var scale = imageScale === 3 ? 3 : 1;
        if (document.fonts && document.fonts.ready) {
            await document.fonts.ready;
            await Promise.all([
                document.fonts.load('400 7px CairoLocal'),
                document.fonts.load('600 14px CairoLocal'),
                document.fonts.load('700 14px CairoLocal'),
                document.fonts.load('800 14px CairoLocal'),
                document.fonts.load('800 16px CairoLocal'),
                document.fonts.load('800 18px CairoLocal'),
                document.fonts.load('800 20px CairoLocal')
            ]);
        }
        var rows = Array.isArray(invoice.invoiceItems) ? invoice.invoiceItems : [];
        var counts = pageRowCounts(rows.length);
        var canvases = [];
        var singlePage = Number.isSafeInteger(requestedPageIndex) && requestedPageIndex >= 0;
        var firstPageIndex = singlePage ? requestedPageIndex : 0;
        var lastPageIndex = singlePage ? Math.min(counts.length, requestedPageIndex + 1) : counts.length;
        var rowOffset = counts.slice(0, firstPageIndex).reduce(function (sum, count) { return sum + count; }, 0);
        var totals = {
            itemCount: rows.length,
            quantity: Number(invoice.quantity) || rows.reduce(function (sum, line) { return sum + (Number(line.quantity) || 0); }, 0),
            subtotal: Number(invoice.grossAmount) || 0,
            discountAmount: Number(invoice.discountAmount) || 0,
            totalAmount: Number(invoice.totalAmount) || 0
        };
        var company = invoice.companyProfileAtSale || {};

        for (var pageIndex = firstPageIndex; pageIndex < lastPageIndex; pageIndex += 1) {
            var count = counts[pageIndex];
            var pageRows = rows.slice(rowOffset, rowOffset + count);
            var pageOffset = rowOffset;
            rowOffset += pageRows.length;
            var canvas = document.createElement('canvas');
            canvas.width = PAGE_WIDTH * scale;
            canvas.height = PAGE_HEIGHT * scale;
            var context = canvas.getContext('2d');
            if (!context) throw new Error('Canvas غير متاح لإنشاء صورة الفاتورة.');
            context.scale(scale, scale);
            context.direction = 'rtl';
            context.fillStyle = '#fbfcfc';
            context.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
            context.strokeStyle = '#c6a253';
            context.lineWidth = 2;
            context.strokeRect(20, 20, PAGE_WIDTH - 40, PAGE_HEIGHT - 40);

            var dividerY = drawBranding(context, company);
            var titleY = dividerY === null ? 118 : Math.max(129, dividerY + 31);
            context.textAlign = 'center';
            context.fillStyle = '#007d79';
            context.font = '700 19px ' + FONT;
            context.fillText('فاتورة مبيعات', PAGE_WIDTH / 2, titleY);

            var customerSegments = [
                { text: 'مقدمة إلى الزبون ', red: false },
                { text: invoice.customerName || '—', red: true },
                { text: ' المحترم', red: false }
            ];
            if (invoice.customerPhone) customerSegments.push({ text: ' | الهاتف: ', red: false }, { text: invoice.customerPhone, red: true });
            if (invoice.customerAddress) customerSegments.push({ text: ' | العنوان: ', red: false }, { text: invoice.customerAddress, red: true });
            var customerY = dividerY === null ? 138 : titleY + 29;
            drawSegments(context, customerY, customerSegments);
            var dateStartY = customerY + (dividerY === null ? 24 : 32);
            context.textAlign = 'left';
            context.fillStyle = '#a64b37';
            context.font = '700 13px ' + FONT;
            context.fillText('رقم الفاتورة: ' + formatInvoiceNumber(invoice.invoiceNumber), TABLE_LEFT, titleY);
            context.textAlign = 'right';
            context.fillStyle = '#111111';
            context.font = '800 13px ' + FONT;
            context.fillText('صفحة ' + (pageIndex + 1) + ' من ' + counts.length, TABLE_RIGHT, titleY);
            var dateY = dateStartY;
            var issueDate = formatDateParts(invoice.timestamp);
            var dateSegments = [
                { text: 'تاريخ الإصدار: ', red: false },
                { text: issueDate.date + ' | ', red: true },
                { text: 'الساعة ', red: false },
                { text: issueDate.time, red: true }
            ];
            var organizerName = String(invoice.invoiceOrganizerName || '').trim();
            if (organizerName) dateSegments.push(
                { text: ' | منظم الفاتورة: ', red: false },
                { text: organizerName, red: true }
            );
            drawSegments(context, dateY, dateSegments);

            var pageRowsForDraw = pageRows.map(function (line) {
                return Object.assign({}, line, { formatMoney: function (amount) { return formatMoney(amount, invoice); }, formatQuantity: formatQuantity });
            });
            var tableTop = TABLE_TOP - 32;
            var tableBottom = pageRows.length ? drawTable(context, pageRowsForDraw, pageOffset, tableTop) : tableTop;
            var hasSummary = pageIndex === counts.length - 1;
            if (!hasSummary) {
                context.textAlign = 'center';
                context.fillStyle = '#006e69';
                context.font = '700 12px ' + FONT;
                context.fillText('يتبع جدول المنتجات في الصفحة التالية', PAGE_WIDTH / 2, 1118, TABLE_RIGHT - TABLE_LEFT);
            } else {
                drawSummary(context, invoice, totals, tableBottom + 12, function (amount) {
                    return formatMoney(amount, invoice);
                }, formatQuantity);
            }
            context.textAlign = 'center';
            context.fillStyle = '#111111';
            context.font = '800 14px ' + FONT;
            var invoiceNote = String(invoice.invoiceNote || '').trim();
            if (invoiceNote) context.fillText(invoiceNote, PAGE_WIDTH / 2, 1144, TABLE_RIGHT - TABLE_LEFT);
            context.save();
            context.direction = 'rtl';
            context.textAlign = 'right';
            context.fillStyle = '#555555';
            context.font = '400 7px ' + FONT;
            context.fillText('تم تطوير التطبيق بواسطة: إبراهيم أبو عمر 0937708649', TABLE_RIGHT, 1161);
            context.restore();
            canvases.push(canvas);
        }
        return canvases;
    }

    function pageCount(invoice) {
        return pageRowCounts(Array.isArray(invoice && invoice.invoiceItems) ? invoice.invoiceItems.length : 0).length;
    }

    global.XMetalInvoiceRenderer = { render: render, pageCount: pageCount };
}(window));
