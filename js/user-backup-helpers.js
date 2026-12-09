(function (global) {
    'use strict';

    var FORMAT = 'xmetal-pos-backup';
    var VERSION = 1;
    var MAX_DOCUMENTS = 100000;
    var MAX_DEPTH = 30;
    var INITIAL_REMINDER_DELAY_MS = 7 * 24 * 60 * 60 * 1000;
    var TAG = '__xmetalBackupValue';
    var PURCHASE_ORDER_COUNTER_ID = '_meta_purchase_order_counter';
    var COLLECTIONS = [
        'items',
        'sales',
        'categories',
        'categorySettings',
        'currencySettings',
        'settings',
        'stats',
        'activityLog',
        'purchaseInvoices',
        'purchaseOrders',
        'balanceVerifications'
    ];

    function isPlainObject(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
        var prototype = Object.getPrototypeOf(value);
        return prototype === Object.prototype || prototype === null;
    }

    function isTagged(value, type) {
        return isPlainObject(value) && value[TAG] === type;
    }

    function setOwn(target, key, value) {
        Object.defineProperty(target, key, {
            value: value,
            enumerable: true,
            configurable: true,
            writable: true
        });
    }

    function bytesToBase64(bytes) {
        if (typeof global.Buffer === 'function') return global.Buffer.from(bytes).toString('base64');
        var binary = '';
        for (var index = 0; index < bytes.length; index += 0x8000) {
            binary += String.fromCharCode.apply(null, bytes.subarray(index, Math.min(index + 0x8000, bytes.length)));
        }
        return global.btoa(binary);
    }

    function base64ToBytes(value) {
        if (typeof value !== 'string' || value.length % 4 !== 0 ||
            !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
            throw new Error('بيانات الصورة أو الملف الثنائي في النسخة غير صالحة.');
        }
        if (typeof global.Buffer === 'function') return new Uint8Array(global.Buffer.from(value, 'base64'));
        var binary = global.atob(value);
        var bytes = new Uint8Array(binary.length);
        for (var index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        return bytes;
    }

    async function encodeValue(value, types, depth) {
        var currentDepth = depth || 0;
        var constructors = types || {};
        if (currentDepth > MAX_DEPTH) throw new Error('تحتوي البيانات على بنية متداخلة أعمق من المسموح.');
        if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
        if (typeof value === 'number') {
            if (Number.isFinite(value)) return value;
            return { [TAG]: 'number', value: String(value) };
        }
        if (typeof value === 'undefined' || typeof value === 'function' || typeof value === 'bigint') {
            throw new Error('تحتوي البيانات على قيمة لا يمكن حفظها بأمان في ملف النسخة.');
        }
        if (value instanceof Date) {
            if (!Number.isFinite(value.getTime())) throw new Error('تحتوي البيانات على تاريخ غير صالح.');
            return { [TAG]: 'date', value: value.toISOString() };
        }
        if (constructors.Timestamp && value instanceof constructors.Timestamp) {
            return { [TAG]: 'timestamp', seconds: value.seconds, nanoseconds: value.nanoseconds };
        }
        if (constructors.GeoPoint && value instanceof constructors.GeoPoint) {
            return { [TAG]: 'geopoint', latitude: value.latitude, longitude: value.longitude };
        }
        if (constructors.FirestoreBlob && value instanceof constructors.FirestoreBlob) {
            return { [TAG]: 'firestoreBlob', base64: value.toBase64() };
        }
        if (typeof Blob !== 'undefined' && value instanceof Blob) {
            return {
                [TAG]: 'blob',
                mimeType: value.type || 'application/octet-stream',
                base64: bytesToBase64(new Uint8Array(await value.arrayBuffer()))
            };
        }
        if (value instanceof ArrayBuffer) value = new Uint8Array(value);
        if (value instanceof Uint8Array) {
            return { [TAG]: 'bytes', base64: bytesToBase64(value) };
        }
        if (Array.isArray(value)) {
            var encodedArray = [];
            for (var arrayIndex = 0; arrayIndex < value.length; arrayIndex += 1) {
                encodedArray.push(await encodeValue(value[arrayIndex], constructors, currentDepth + 1));
            }
            return encodedArray;
        }
        if (!isPlainObject(value)) {
            throw new Error('تحتوي البيانات على نوع غير مدعوم؛ أُوقفت عملية النسخ لمنع فقدانها.');
        }
        var keys = Object.keys(value);
        if (Object.prototype.hasOwnProperty.call(value, TAG)) {
            var wrappedEntries = [];
            for (var entryIndex = 0; entryIndex < keys.length; entryIndex += 1) {
                wrappedEntries.push([
                    keys[entryIndex],
                    await encodeValue(value[keys[entryIndex]], constructors, currentDepth + 1)
                ]);
            }
            return { [TAG]: 'object', entries: wrappedEntries };
        }
        var encodedObject = {};
        for (var keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
            var key = keys[keyIndex];
            setOwn(encodedObject, key, await encodeValue(value[key], constructors, currentDepth + 1));
        }
        return encodedObject;
    }

    async function decodeValue(value, types, depth) {
        var currentDepth = depth || 0;
        var constructors = types || {};
        if (currentDepth > MAX_DEPTH) throw new Error('تحتوي النسخة على بنية متداخلة أعمق من المسموح.');
        if (Array.isArray(value)) {
            var decodedArray = [];
            for (var arrayIndex = 0; arrayIndex < value.length; arrayIndex += 1) {
                decodedArray.push(await decodeValue(value[arrayIndex], constructors, currentDepth + 1));
            }
            return decodedArray;
        }
        if (!isPlainObject(value)) return value;
        if (isTagged(value, 'object')) {
            if (!Array.isArray(value.entries)) throw new Error('بنية كائن النسخة غير صالحة.');
            var restoredObject = {};
            for (var entryIndex = 0; entryIndex < value.entries.length; entryIndex += 1) {
                var entry = value.entries[entryIndex];
                if (!Array.isArray(entry) || typeof entry[0] !== 'string' || Object.prototype.hasOwnProperty.call(restoredObject, entry[0])) {
                    throw new Error('تحتوي النسخة على حقول مكررة أو غير صالحة.');
                }
                setOwn(restoredObject, entry[0], await decodeValue(entry[1], constructors, currentDepth + 1));
            }
            return restoredObject;
        }
        if (isTagged(value, 'date')) return new Date(value.value);
        if (isTagged(value, 'timestamp')) {
            if (constructors.Timestamp) return new constructors.Timestamp(value.seconds, value.nanoseconds);
            return new Date(value.seconds * 1000 + value.nanoseconds / 1000000);
        }
        if (isTagged(value, 'geopoint')) {
            return constructors.GeoPoint
                ? new constructors.GeoPoint(value.latitude, value.longitude)
                : { latitude: value.latitude, longitude: value.longitude };
        }
        if (isTagged(value, 'number')) {
            if (value.value === 'NaN') return NaN;
            if (value.value === 'Infinity') return Infinity;
            if (value.value === '-Infinity') return -Infinity;
            throw new Error('تحتوي النسخة على رقم غير صالح.');
        }
        if (isTagged(value, 'bytes')) return base64ToBytes(value.base64);
        if (isTagged(value, 'firestoreBlob')) {
            if (constructors.FirestoreBlob) return constructors.FirestoreBlob.fromBase64String(value.base64);
            return base64ToBytes(value.base64);
        }
        if (isTagged(value, 'blob')) {
            var bytes = base64ToBytes(value.base64);
            var BlobConstructor = constructors.Blob || global.Blob;
            if (typeof BlobConstructor !== 'function') throw new Error('لا يدعم هذا المتصفح استعادة الصور من النسخة.');
            return new BlobConstructor([bytes], { type: value.mimeType });
        }
        if (Object.prototype.hasOwnProperty.call(value, TAG)) throw new Error('تحتوي النسخة على نوع بيانات غير معروف.');
        var decodedObject = {};
        var keys = Object.keys(value);
        for (var keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
            var key = keys[keyIndex];
            setOwn(decodedObject, key, await decodeValue(value[key], constructors, currentDepth + 1));
        }
        return decodedObject;
    }

    function validateValue(value, depth, counter) {
        if (depth > MAX_DEPTH) throw new Error('تحتوي النسخة على بيانات متداخلة أكثر من المسموح.');
        counter.count += 1;
        if (counter.count > 2000000) throw new Error('النسخة أكبر من الحد الآمن للمعالجة.');
        if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
        if (typeof value === 'number') {
            if (!Number.isFinite(value)) throw new Error('تحتوي النسخة على رقم غير صالح.');
            return;
        }
        if (Array.isArray(value)) {
            value.forEach(function (entry) { validateValue(entry, depth + 1, counter); });
            return;
        }
        if (!isPlainObject(value)) throw new Error('تحتوي النسخة على بنية غير صالحة.');
        if (Object.prototype.hasOwnProperty.call(value, TAG)) {
            var type = value[TAG];
            if (type === 'date') {
                if (typeof value.value !== 'string' || !Number.isFinite(Date.parse(value.value))) throw new Error('يوجد تاريخ غير صالح في النسخة.');
            } else if (type === 'timestamp') {
                if (!Number.isSafeInteger(value.seconds) || !Number.isInteger(value.nanoseconds) || value.nanoseconds < 0 || value.nanoseconds >= 1000000000) {
                    throw new Error('يوجد توقيت غير صالح في النسخة.');
                }
            } else if (type === 'geopoint') {
                if (!Number.isFinite(value.latitude) || !Number.isFinite(value.longitude) ||
                    value.latitude < -90 || value.latitude > 90 || value.longitude < -180 || value.longitude > 180) {
                    throw new Error('تحتوي النسخة على موقع جغرافي غير صالح.');
                }
            } else if (type === 'number') {
                if (['NaN', 'Infinity', '-Infinity'].indexOf(value.value) === -1) throw new Error('يوجد رقم غير صالح في النسخة.');
            } else if (type === 'blob') {
                if (typeof value.mimeType !== 'string' || value.mimeType.length > 128 ||
                    typeof value.base64 !== 'string' || value.base64.length > 14000000) throw new Error('تحتوي النسخة على صورة غير صالحة أو أكبر من الحد.');
                base64ToBytes(value.base64);
            } else if (type === 'bytes' || type === 'firestoreBlob') {
                if (typeof value.base64 !== 'string' || value.base64.length > 14000000) throw new Error('تحتوي النسخة على بيانات ثنائية غير صالحة.');
                base64ToBytes(value.base64);
            } else if (type === 'object') {
                if (!Array.isArray(value.entries)) throw new Error('تحتوي النسخة على كائن غير صالح.');
                value.entries.forEach(function (entry) {
                    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[0] !== 'string') {
                        throw new Error('تحتوي النسخة على حقل غير صالح.');
                    }
                    validateValue(entry[1], depth + 1, counter);
                });
            } else {
                throw new Error('تحتوي النسخة على نوع بيانات غير مدعوم.');
            }
            return;
        }
        Object.keys(value).forEach(function (key) { validateValue(value[key], depth + 1, counter); });
    }

    function validateDocument(document, seenIds, counter) {
        if (!isPlainObject(document) || typeof document.id !== 'string' || !document.id ||
            document.id.length > 1500 || document.id.indexOf('/') !== -1 || !isPlainObject(document.data)) {
            throw new Error('تحتوي النسخة على سجل بمعرّف أو بيانات غير صالحة.');
        }
        if (seenIds.has(document.id)) throw new Error('تحتوي النسخة على معرّف سجل مكرر.');
        seenIds.add(document.id);
        validateValue(document.data, 0, counter);
    }

    function prepareUnavailableMedia(value, context, missingMedia, BlobConstructor, path) {
        if (!Array.isArray(missingMedia)) throw new Error('قائمة الصور غير المتاحة غير صالحة.');
        var location = context || {};
        function visit(entry, currentPath) {
            if (!entry || typeof entry !== 'object') return;
            if (Array.isArray(entry)) {
                entry.forEach(function (item, index) {
                    visit(item, currentPath + '[' + index + ']');
                });
                return;
            }
            if (!isPlainObject(entry)) return;
            var hasLocalReference = entry.local === true && Boolean(entry.localId || entry.localKey);
            var hasBlob = typeof BlobConstructor === 'function' && entry.blob instanceof BlobConstructor;
            if ((hasLocalReference || entry.mediaMissing === true) && !hasBlob) {
                var missing = {
                    collection: location.collection,
                    documentId: location.documentId,
                    fieldPath: currentPath || '$'
                };
                if (location.parentId) missing.parentId = location.parentId;
                if (typeof entry.contentType === 'string') missing.contentType = entry.contentType.slice(0, 128);
                missingMedia.push(missing);
                delete entry.localId;
                delete entry.localKey;
                delete entry.blob;
                delete entry.localMissing;
                entry.local = true;
                entry.mediaMissing = true;
            } else if (entry.local === true && hasBlob && entry.mediaMissing === true) {
                delete entry.mediaMissing;
            }
            Object.keys(entry).forEach(function (key) {
                visit(entry[key], currentPath ? currentPath + '.' + key : key);
            });
        }
        visit(value, path || '');
        return value;
    }

    function purchaseOrderStats(documents) {
        var stats = { orderCount: 0, maxSerialNumber: 0, legacyOrderCount: 0 };
        (Array.isArray(documents) ? documents : []).forEach(function (document) {
            if (!document || document.id === PURCHASE_ORDER_COUNTER_ID ||
                !isPlainObject(document.data) ||
                (document.data.recordType !== 'purchaseOrder' && !Array.isArray(document.data.items))) return;
            stats.orderCount += 1;
            var serialNumber = Number(document.data.serialNumber);
            if (Number.isSafeInteger(serialNumber) && serialNumber > 0) {
                stats.maxSerialNumber = Math.max(stats.maxSerialNumber, serialNumber);
            } else {
                stats.legacyOrderCount += 1;
            }
        });
        return stats;
    }

    function counterValue(data, field) {
        if (!Object.prototype.hasOwnProperty.call(data, field)) return 0;
        var value = Number(data[field]);
        if (!Number.isSafeInteger(value) || value < 0) {
            throw new Error('عداد طلبات الشراء في النسخة أو الحساب غير صالح.');
        }
        return value;
    }

    function mergePurchaseOrderCounter(existingData, importedData, existingMaxSerial, importedOrders) {
        var existing = existingData || {};
        var imported = importedData || {};
        if (!isPlainObject(existing) || !isPlainObject(imported)) {
            throw new Error('بيانات عداد طلبات الشراء غير صالحة.');
        }
        var orderStats = purchaseOrderStats(importedOrders);
        var currentMaxSerial = Number(existingMaxSerial || 0);
        if (!Number.isSafeInteger(currentMaxSerial) || currentMaxSerial < 0) {
            throw new Error('عداد طلبات الشراء في الحساب غير صالح.');
        }
        var merged = {};
        Object.keys(existing).forEach(function (key) { setOwn(merged, key, existing[key]); });
        Object.keys(imported).forEach(function (key) { setOwn(merged, key, imported[key]); });
        setOwn(merged, 'type', imported.type || existing.type || 'purchase-order-counter');
        setOwn(merged, 'purchaseOrderCounter', Math.max(
            counterValue(existing, 'purchaseOrderCounter'),
            counterValue(imported, 'purchaseOrderCounter'),
            currentMaxSerial,
            orderStats.maxSerialNumber
        ));
        setOwn(merged, 'legacyOrderCount', Math.max(
            counterValue(existing, 'legacyOrderCount'),
            counterValue(imported, 'legacyOrderCount'),
            orderStats.legacyOrderCount
        ));
        setOwn(merged, 'updatedAt', Date.now());
        return merged;
    }

    function validatePayload(payload) {
        if (!isPlainObject(payload) || payload.format !== FORMAT || payload.version !== VERSION ||
            typeof payload.exportedAt !== 'string' || !Number.isFinite(Date.parse(payload.exportedAt)) ||
            typeof payload.sourceUid !== 'string' || !payload.sourceUid || payload.sourceUid.length > 128 ||
            ['registered', 'guest'].indexOf(payload.sourceAccountType) === -1 ||
            !isPlainObject(payload.profile) || !isPlainObject(payload.collections) ||
            !Array.isArray(payload.balanceVerificationDetails)) {
            throw new Error('الملف ليس نسخة احتياطية صالحة من التطبيق أو أن إصداره غير مدعوم.');
        }
        Object.keys(payload.profile).forEach(function (key) {
            if (['displayName', 'phoneNumber', 'companyProfile'].indexOf(key) === -1) {
                throw new Error('تحتوي بيانات الحساب في النسخة على حقل غير مسموح.');
            }
        });
        if (payload.profile.displayName !== undefined && typeof payload.profile.displayName !== 'string') {
            throw new Error('اسم الحساب في النسخة غير صالح.');
        }
        if (payload.profile.phoneNumber !== undefined && typeof payload.profile.phoneNumber !== 'string') {
            throw new Error('رقم الهاتف في النسخة غير صالح.');
        }
        if (payload.profile.companyProfile !== undefined && !isPlainObject(payload.profile.companyProfile)) {
            throw new Error('بيانات الشركة في النسخة غير صالحة.');
        }
        var counter = { count: 0 };
        if (payload.profile.companyProfile !== undefined) validateValue(payload.profile.companyProfile, 0, counter);

        var collectionNames = Object.keys(payload.collections);
        if (collectionNames.some(function (name) { return COLLECTIONS.indexOf(name) === -1; }) ||
            COLLECTIONS.some(function (name) { return !Array.isArray(payload.collections[name]); })) {
            throw new Error('تحتوي النسخة على مجموعات بيانات غير معروفة أو ناقصة.');
        }
        var counts = {};
        var visibleCounts = {};
        var total = 0;
        var missingMedia = payload.missingMedia === undefined ? [] : payload.missingMedia;
        if (!Array.isArray(missingMedia) || missingMedia.length > MAX_DOCUMENTS) {
            throw new Error('قائمة الصور غير المتاحة في النسخة غير صالحة.');
        }
        missingMedia.forEach(function (entry) {
            if (!isPlainObject(entry) ||
                COLLECTIONS.indexOf(entry.collection) === -1 && entry.collection !== 'balanceVerificationDetails' ||
                typeof entry.documentId !== 'string' || !entry.documentId || entry.documentId.length > 1500 ||
                typeof entry.fieldPath !== 'string' || !entry.fieldPath || entry.fieldPath.length > 2000 ||
                (entry.parentId !== undefined && (typeof entry.parentId !== 'string' || !entry.parentId || entry.parentId.length > 1500)) ||
                (entry.contentType !== undefined && (typeof entry.contentType !== 'string' || entry.contentType.length > 128))) {
                throw new Error('تحتوي النسخة على وصف صورة غير متاحة غير صالح.');
            }
        });
        var verificationIds = new Set();
        COLLECTIONS.forEach(function (name) {
            var docs = payload.collections[name];
            var seenIds = new Set();
            docs.forEach(function (document) {
                validateDocument(document, seenIds, counter);
                if (name === 'stats' && document.id === '_sync') {
                    throw new Error('لا يمكن استيراد بيانات المزامنة الداخلية من ملف النسخة.');
                }
                if (name === 'settings' && document.id === 'cloudinary') {
                    throw new Error('لا يمكن استيراد إعدادات مزود الصور من ملف النسخة.');
                }
            });
            counts[name] = docs.length;
            visibleCounts[name] = docs.length;
            if (name === 'sales') {
                visibleCounts[name] = docs.filter(function (document) {
                    var data = document.data;
                    return data.type !== 'sale-counter' && data.type !== 'invoice-counter' &&
                        data.type !== 'operation-counter' && data.status !== 'cancelled' &&
                        data.recordType !== 'detail' && !data.summaryId &&
                        document.id.indexOf('_meta_') !== 0 && document.id.indexOf('_detail_') !== 0 &&
                        Number(data.timestamp) > 0;
                }).length;
            } else if (name === 'purchaseInvoices') {
                visibleCounts[name] = docs.filter(function (document) {
                    return document.data.recordType === 'summary';
                }).length;
            } else if (name === 'activityLog') {
                visibleCounts[name] = docs.filter(function (document) {
                    return document.data.recordType !== 'detail' && !document.data.summaryId &&
                        document.id.indexOf('_detail_') !== 0;
                }).length;
            } else if (name === 'purchaseOrders') {
                visibleCounts[name] = purchaseOrderStats(docs).orderCount;
            }
            total += docs.length;
            if (name === 'balanceVerifications') docs.forEach(function (document) { verificationIds.add(document.id); });
        });
        var detailIds = new Set();
        payload.balanceVerificationDetails.forEach(function (document) {
            if (!isPlainObject(document) || typeof document.parentId !== 'string' ||
                !verificationIds.has(document.parentId)) {
                throw new Error('تحتوي النسخة على تفاصيل تحقق لا تتبع سجلًا صالحًا.');
            }
            var key = document.parentId + '\u0000' + document.id;
            if (detailIds.has(key)) throw new Error('تحتوي النسخة على تفاصيل مكررة.');
            detailIds.add(key);
            validateDocument({ id: document.id, data: document.data }, new Set(), counter);
        });
        total += payload.balanceVerificationDetails.length;
        if (total > MAX_DOCUMENTS) throw new Error('عدد السجلات في النسخة أكبر من الحد الآمن للاستيراد.');
        counts.balanceVerificationDetails = payload.balanceVerificationDetails.length;
        visibleCounts.balanceVerificationDetails = payload.balanceVerificationDetails.length;
        return {
            total: total,
            counts: counts,
            visibleCounts: visibleCounts,
            missingMedia: missingMedia,
            missingMediaCount: missingMedia.length
        };
    }

    function remapDocument(collection, document, sourceUid, targetUid) {
        var id = document.id;
        var data = {};
        Object.keys(document.data).forEach(function (key) { setOwn(data, key, document.data[key]); });
        if (collection === 'stats') {
            var sourcePrefix = 'dailyProfit_' + sourceUid + '_';
            if (id.indexOf(sourcePrefix) === 0) id = 'dailyProfit_' + targetUid + '_' + id.slice(sourcePrefix.length);
            if (data.ownerUid === sourceUid) data.ownerUid = targetUid;
        }
        if (collection === 'sales' && data.dailyProfitSummaryOwnerUid === sourceUid) {
            data.dailyProfitSummaryOwnerUid = targetUid;
        }
        return { id: id, data: data };
    }

    function nextReminderAt(timestamp, interval) {
        if (!Number.isFinite(timestamp) || ['daily', 'weekly', 'monthly'].indexOf(interval) === -1) {
            throw new Error('موعد أو تكرار التذكير غير صالح.');
        }
        var date = new Date(timestamp);
        if (interval === 'daily') date.setDate(date.getDate() + 1);
        else if (interval === 'weekly') date.setDate(date.getDate() + 7);
        else {
            var day = date.getDate();
            date.setDate(1);
            date.setMonth(date.getMonth() + 1);
            var lastDay = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
            date.setDate(Math.min(day, lastDay));
        }
        return date.getTime();
    }

    function ensureInitialReminderDelay(preferences, timestamp) {
        if (!isPlainObject(preferences) || !Number.isFinite(timestamp) || timestamp < 0) {
            throw new Error('تفضيلات أو وقت التذكير الأول غير صالح.');
        }
        if (preferences.lastBackupAt > 0) return preferences;
        var firstReminderNotBefore = Number.isFinite(preferences.firstReminderNotBefore) &&
            preferences.firstReminderNotBefore > 0
            ? preferences.firstReminderNotBefore
            : timestamp + INITIAL_REMINDER_DELAY_MS;
        var nextReminder = Number.isFinite(preferences.nextReminderAt) && preferences.nextReminderAt >= 0
            ? preferences.nextReminderAt
            : 0;
        return Object.assign({}, preferences, {
            firstReminderNotBefore: firstReminderNotBefore,
            nextReminderAt: Math.max(nextReminder, firstReminderNotBefore)
        });
    }

    var api = {
        format: FORMAT,
        version: VERSION,
        collections: COLLECTIONS.slice(),
        purchaseOrderCounterDocumentId: PURCHASE_ORDER_COUNTER_ID,
        maxDocuments: MAX_DOCUMENTS,
        isPlainObject: isPlainObject,
        isTagged: isTagged,
        encodeValue: encodeValue,
        decodeValue: decodeValue,
        prepareUnavailableMedia: prepareUnavailableMedia,
        validatePayload: validatePayload,
        remapDocument: remapDocument,
        mergePurchaseOrderCounter: mergePurchaseOrderCounter,
        nextReminderAt: nextReminderAt,
        ensureInitialReminderDelay: ensureInitialReminderDelay
    };

    global.XMetalUserBackup = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
