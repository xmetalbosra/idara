(function (global) {
    'use strict';

    var DATABASE_NAME = 'xmetal-guest-local-v1';
    var DATABASE_VERSION = 3;
    var GUEST_TRIAL_DURATION_MS = 7 * 24 * 60 * 60 * 1000;
    var RECORDS_STORE = 'records';
    var USER_COLLECTION = 'users';
    var META_COLLECTION = '_localMeta';
    var STATE_COLLECTION = '_localState';
    var EXPIRY_LEDGER_UID = '';
    var EXPIRY_LEDGER_PATH = '_guestExpiryTombstones';
    var ALLOWED_USER_COLLECTIONS = new Set([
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
    ]);
    var QUERY_INDEXES = [
        { name: 'byUidPathId', keyPath: ['uid', 'path', 'id'] },
        { name: 'byUidPathTimestampId', keyPath: ['uid', 'path', 'data.timestamp', 'id'] },
        { name: 'byUidPathRecordTypeId', keyPath: ['uid', 'path', 'data.recordType', 'id'] },
        { name: 'byUidPathRecordTypeTimestampId', keyPath: ['uid', 'path', 'data.recordType', 'data.timestamp', 'id'] },
        { name: 'byUidPathCreatedAtId', keyPath: ['uid', 'path', 'data.createdAt', 'id'] },
        { name: 'byUidPathSourceId', keyPath: ['uid', 'path', 'data.source', 'id'] },
        { name: 'byUidPathOwnerUidId', keyPath: ['uid', 'path', 'data.ownerUid', 'id'] },
        { name: 'byUidPathEntityId', keyPath: ['uid', 'path', 'data.entity', 'id'] }
    ];
    var databasePromise = null;
    var databaseInstance = null;
    var FIELD_VALUE_MARKER = Symbol('xmetalLocalFieldValue');
    var guestExpiryByUid = new Map();
    var userDatabases = new Map();
    var subscriptions = new Set();
    var localChannel = typeof global.BroadcastChannel === 'function'
        ? new global.BroadcastChannel('xmetal-guest-local-v1')
        : null;

    function cloneValue(value) {
        if (value === null || typeof value !== 'object') return value;
        if (isFieldValue(value)) return value;
        if (typeof Blob !== 'undefined' && value instanceof Blob) return value;
        if (value instanceof Date) return new Date(value.getTime());
        if (value instanceof ArrayBuffer) return value.slice(0);
        if (value instanceof Uint8Array) return new Uint8Array(value);
        if (Array.isArray(value)) return value.map(cloneValue);
        var result = {};
        Object.keys(value).forEach(function (key) {
            Object.defineProperty(result, key, {
                value: cloneValue(value[key]),
                enumerable: true,
                configurable: true,
                writable: true
            });
        });
        return result;
    }

    function openDatabase() {
        if (databasePromise) return databasePromise;
        var openingPromise;
        openingPromise = new Promise(function (resolve, reject) {
            if (!global.indexedDB) {
                reject(new Error('IndexedDB غير متاح في هذا المتصفح أو النطاق.'));
                return;
            }
            var request;
            var settled = false;
            try {
                request = global.indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
            } catch (error) {
                reject(error);
                return;
            }
            request.onupgradeneeded = function () {
                var database = request.result;
                var store = database.objectStoreNames.contains(RECORDS_STORE)
                    ? request.transaction.objectStore(RECORDS_STORE)
                    : database.createObjectStore(RECORDS_STORE, { keyPath: 'key' });
                if (!store.indexNames.contains('byUid')) store.createIndex('byUid', 'uid', { unique: false });
                if (!store.indexNames.contains('byUidPath')) store.createIndex('byUidPath', ['uid', 'path'], { unique: false });
                if (!store.indexNames.contains('byPathId')) store.createIndex('byPathId', ['path', 'id'], { unique: false });
                QUERY_INDEXES.forEach(function (index) {
                    if (!store.indexNames.contains(index.name)) {
                        store.createIndex(index.name, index.keyPath, { unique: false });
                    }
                });
            };
            request.onsuccess = function () {
                var database = request.result;
                if (settled) {
                    database.close();
                    return;
                }
                settled = true;
                databaseInstance = database;
                database.onversionchange = function () {
                    database.close();
                    if (databaseInstance === database) {
                        databaseInstance = null;
                        databasePromise = null;
                    }
                };
                database.onclose = function () {
                    if (databaseInstance === database) {
                        databaseInstance = null;
                        databasePromise = null;
                    }
                };
                resolve(database);
            };
            request.onerror = function () {
                if (settled) return;
                settled = true;
                reject(request.error || new Error('تعذر فتح قاعدة بيانات الحساب التجريبي.'));
            };
            request.onblocked = function () {
                if (settled) return;
                settled = true;
                reject(new Error('تعذر ترقية قاعدة البيانات المحلية؛ أغلق نوافذ التطبيق الأخرى ثم أعد المحاولة.'));
            };
        }).catch(function (error) {
            if (databasePromise === openingPromise) databasePromise = null;
            throw error;
        });
        databasePromise = openingPromise;
        return openingPromise;
    }

    function createTransaction(storeNames, mode) {
        function openAndCreate(attempt) {
            return openDatabase().then(function (database) {
                if (database !== databaseInstance) {
                    if (attempt === 0) return openAndCreate(1);
                    var changedError = new Error('تغير اتصال قاعدة البيانات أثناء بدء المعاملة؛ أعد المحاولة.');
                    changedError.code = 'local/database-connection-changed';
                    throw changedError;
                }
                try {
                    return database.transaction(storeNames, mode);
                } catch (error) {
                    if (attempt === 0 && error && error.name === 'InvalidStateError') {
                        if (databaseInstance === database) {
                            databaseInstance = null;
                            databasePromise = null;
                        }
                        return openAndCreate(1);
                    }
                    throw error;
                }
            });
        }
        return openAndCreate(0);
    }

    function makeFieldValue(kind, value) {
        var fieldValue = { value: value };
        Object.defineProperty(fieldValue, FIELD_VALUE_MARKER, { value: kind });
        return fieldValue;
    }

    function isFieldValue(value, kind) {
        return Boolean(value && typeof value === 'object' && value[FIELD_VALUE_MARKER] &&
            (kind === undefined || value[FIELD_VALUE_MARKER] === kind));
    }

    function setOwnValue(target, key, value) {
        Object.defineProperty(target, key, {
            value: value,
            enumerable: true,
            configurable: true,
            writable: true
        });
    }

    function isPlainObject(value) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
        if (typeof Blob !== 'undefined' && value instanceof Blob) return false;
        return Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null;
    }

    function setField(target, key, value, previous, mergeNested) {
        if (isFieldValue(value, 'delete')) {
            delete target[key];
            return;
        }
        if (isFieldValue(value, 'serverTimestamp')) {
            setOwnValue(target, key, Date.now());
            return;
        }
        if (isFieldValue(value, 'increment')) {
            setOwnValue(target, key, (Number(previous) || 0) + Number(value.value || 0));
            return;
        }
        if (mergeNested && isPlainObject(value)) {
            setOwnValue(target, key, mergeData(isPlainObject(previous) ? previous : {}, value, true));
            return;
        }
        setOwnValue(target, key, cloneValue(value));
    }

    function mergeData(previous, incoming, deep) {
        var result = cloneValue(previous || {});
        Object.keys(incoming || {}).forEach(function (key) {
            setField(result, key, incoming[key], previous && previous[key], deep);
        });
        return result;
    }

    function pathKey(uid, path, id) {
        return uid + '\u0000' + path + '\u0000' + id;
    }

    function assertGuestAccountActive(uid) {
        var expiresAt = guestExpiryByUid.get(uid);
        if (expiresAt && Date.now() >= expiresAt) throw guestExpiredError();
    }

    function recordFor(uid, path, id, data) {
        return {
            key: pathKey(uid, path, id),
            uid: uid,
            path: path,
            id: id,
            data: cloneValue(data),
            updatedAt: Date.now()
        };
    }

    function Snapshot(reference, record) {
        this.ref = reference;
        this.id = reference.id;
        this.exists = Boolean(record);
        this._data = record ? cloneValue(record.data) : undefined;
    }
    Snapshot.prototype.data = function () { return this.exists ? cloneValue(this._data) : undefined; };

    function QuerySnapshot(reference, records) {
        this.docs = records.map(function (record) {
            return new Snapshot(reference.doc(record.id), record);
        });
        this.size = this.docs.length;
        this.empty = this.size === 0;
    }
    QuerySnapshot.prototype.forEach = function (callback, thisArg) {
        this.docs.forEach(callback, thisArg);
    };

    function fieldAtPath(value, path) {
        return path.split('.').reduce(function (current, key) {
            return current === null || current === undefined ? undefined : current[key];
        }, value);
    }

    function compareValues(left, right) {
        if (left === right) return 0;
        if (left === undefined || left === null) return -1;
        if (right === undefined || right === null) return 1;
        if (left instanceof Date) left = left.getTime();
        if (right instanceof Date) right = right.getTime();
        return left < right ? -1 : 1;
    }

    function matchesFilter(data, filter, id) {
        var actual = filter.field === '__name__' ? id : fieldAtPath(data, filter.field);
        var comparison = compareValues(actual, filter.value);
        if (filter.operator === '==') return actual === filter.value;
        if (filter.operator === '!=') return actual !== filter.value;
        if (filter.operator === '<') return comparison < 0;
        if (filter.operator === '<=') return comparison <= 0;
        if (filter.operator === '>') return comparison > 0;
        if (filter.operator === '>=') return comparison >= 0;
        if (filter.operator === 'array-contains') return Array.isArray(actual) && actual.indexOf(filter.value) !== -1;
        throw new Error('عامل استعلام IndexedDB غير مدعوم: ' + filter.operator);
    }

    function requestPromise(request) {
        return new Promise(function (resolve, reject) {
            request.onsuccess = function () { resolve(request.result); };
            request.onerror = function () { reject(request.error || new Error('فشلت عملية IndexedDB.')); };
        });
    }

    function notifyUser(uid) {
        subscriptions.forEach(function (subscription) {
            if (subscription.uid !== uid || subscription.closed) return;
            Promise.resolve().then(subscription.refresh).catch(function (error) {
                if (subscription.error) subscription.error(error);
                else console.error('تعذر تحديث مستمع بيانات الحساب التجريبي:', error);
            });
        });
        if (localChannel) {
            try { localChannel.postMessage({ uid: uid }); }
            catch (error) { console.warn('تعذر إرسال تحديث IndexedDB إلى النوافذ الأخرى:', error); }
        }
    }

    if (localChannel) {
        localChannel.onmessage = function (event) {
            var uid = event.data && event.data.uid;
            if (uid) notifyUserLocally(uid);
        };
    }

    function notifyUserLocally(uid) {
        subscriptions.forEach(function (subscription) {
            if (subscription.uid !== uid || subscription.closed) return;
            Promise.resolve().then(subscription.refresh).catch(function (error) {
                if (subscription.error) subscription.error(error);
                else console.error('تعذر تحديث بيانات الحساب التجريبي من نافذة أخرى:', error);
            });
        });
    }

    function keepTransactionAlive(transaction, store) {
        var active = true;
        function pulse() {
            if (!active) return;
            var request;
            try { request = store.get('__xmetal_keepalive__'); }
            catch (error) { return; }
            request.onsuccess = pulse;
            request.onerror = pulse;
        }
        pulse();
        return function stop() { active = false; };
    }

    function applyMutationToRecord(record, mutation, uid, path, id) {
        if (mutation.type === 'delete') return null;
        if (mutation.type === 'update' && !record) {
            throw new Error('لا يمكن تعديل سجل محلي غير موجود.');
        }
        var oldData = record ? record.data : {};
        var nextData;
        if (mutation.type === 'set' && !mutation.merge) {
            nextData = mergeData({}, mutation.data, false);
        } else {
            nextData = mergeData(oldData, mutation.data, mutation.type === 'set');
        }
        return recordFor(uid, path, id, nextData);
    }

    function createUserDatabase(uid) {
        var subscriptionsForUid = function (refresh, error) {
            var subscription = { uid: uid, refresh: refresh, error: error, closed: false };
            subscriptions.add(subscription);
            Promise.resolve().then(refresh).catch(function (failure) {
                if (error) error(failure);
                else console.error('تعذر تحميل بيانات الحساب التجريبي:', failure);
            });
            return function () {
                subscription.closed = true;
                subscriptions.delete(subscription);
            };
        };

        function validateReference(reference) {
            assertGuestAccountActive(uid);
            if (!reference || reference.uid !== uid || !reference.path || reference.id === '') {
                throw new Error('مرفوض: مرجع IndexedDB لا يطابق UID النشط.');
            }
        }

        function runWrites(operations, callback) {
            try {
                assertGuestAccountActive(uid);
            } catch (error) {
                return Promise.reject(error);
            }
            return createTransaction([RECORDS_STORE], 'readwrite').then(function (transaction) {
                return new Promise(function (resolve, reject) {
                    var store = transaction.objectStore(RECORDS_STORE);
                    var stopKeepAlive = keepTransactionAlive(transaction, store);
                    var failed = false;
                    var output;
                    var index = 0;

                    function abort(error) {
                        if (failed) return;
                        failed = true;
                        stopKeepAlive();
                        try { transaction.abort(); } catch (abortError) { /* transaction may already have completed */ }
                        reject(error);
                    }

                    function applyNext() {
                        if (failed) return;
                        if (index >= operations.length) {
                            stopKeepAlive();
                            return;
                        }
                        var operation = operations[index++];
                        var key = pathKey(uid, operation.path, operation.id);
                        var needsExisting = operation.type === 'update' || (operation.type === 'set' && operation.merge);
                        if (!needsExisting) {
                            var directRecord = applyMutationToRecord(null, operation, uid, operation.path, operation.id);
                            var directRequest = operation.type === 'delete' ? store.delete(key) : store.put(directRecord);
                            directRequest.onsuccess = applyNext;
                            directRequest.onerror = function () { abort(directRequest.error || new Error('تعذر حفظ سجل IndexedDB.')); };
                            return;
                        }
                        var getRequest = store.get(key);
                        getRequest.onsuccess = function () {
                            try {
                                var nextRecord = applyMutationToRecord(getRequest.result || null, operation, uid, operation.path, operation.id);
                                var putRequest = store.put(nextRecord);
                                putRequest.onsuccess = applyNext;
                                putRequest.onerror = function () { abort(putRequest.error || new Error('تعذر تحديث سجل IndexedDB.')); };
                            } catch (error) {
                                abort(error);
                            }
                        };
                        getRequest.onerror = function () { abort(getRequest.error || new Error('تعذر قراءة سجل IndexedDB قبل تحديثه.')); };
                    }

                    transaction.oncomplete = function () {
                        if (!failed) {
                            notifyUser(uid);
                            resolve(output);
                        }
                    };
                    transaction.onerror = function () {
                        if (!failed) abort(transaction.error || new Error('فشلت معاملة IndexedDB.'));
                    };
                    transaction.onabort = function () {
                        if (!failed) abort(transaction.error || new Error('أُلغيت معاملة IndexedDB.'));
                    };

                    Promise.resolve().then(function () { return callback ? callback() : undefined; }).then(function (value) {
                        output = value;
                        applyNext();
                    }, abort);
                });
            });
        }

        function readRecord(reference) {
            validateReference(reference);
            return createTransaction([RECORDS_STORE], 'readonly').then(function (transaction) {
                return requestPromise(transaction.objectStore(RECORDS_STORE).get(pathKey(uid, reference.path, reference.id)))
                    .then(function (record) { return new Snapshot(reference, record || null); });
            });
        }

        function readCollection(reference) {
            assertGuestAccountActive(uid);
            return createTransaction([RECORDS_STORE], 'readonly').then(function (transaction) {
                var index = transaction.objectStore(RECORDS_STORE).index('byUidPath');
                var range = IDBKeyRange.only([uid, reference.path]);
                return requestPromise(index.getAll(range)).then(function (records) { return records || []; });
            });
        }

        function listLocalStateKeys(prefix) {
            assertGuestAccountActive(uid);
            var keyPrefix = String(prefix || '');
            return createTransaction([RECORDS_STORE], 'readonly').then(function (transaction) {
                return new Promise(function (resolve, reject) {
                    var index = transaction.objectStore(RECORDS_STORE).index('byUidPathId');
                    var request = index.openKeyCursor(IDBKeyRange.lowerBound([uid, STATE_COLLECTION, keyPrefix]));
                    var keys = [];
                    request.onsuccess = function () {
                        var cursor = request.result;
                        if (!cursor) return;
                        var key = cursor.key;
                        if (key[0] !== uid || key[1] !== STATE_COLLECTION ||
                            typeof key[2] !== 'string' || key[2].indexOf(keyPrefix) !== 0) {
                            return;
                        }
                        keys.push(key[2]);
                        cursor.continue();
                    };
                    request.onerror = function () {
                        reject(request.error || new Error('تعذر تعداد مفاتيح التخزين المحلي.'));
                    };
                    transaction.onerror = function () {
                        reject(transaction.error || new Error('فشلت معاملة تعداد مفاتيح التخزين المحلي.'));
                    };
                    transaction.onabort = function () {
                        reject(transaction.error || new Error('أُلغيت معاملة تعداد مفاتيح التخزين المحلي.'));
                    };
                    transaction.oncomplete = function () {
                        resolve(keys);
                    };
                });
            });
        }

        function finishLocalImageCleanup(markerKey, expectedToken, blobKey, nextMarker) {
            assertGuestAccountActive(uid);
            return createTransaction([RECORDS_STORE], 'readwrite').then(function (transaction) {
                return new Promise(function (resolve, reject) {
                    var store = transaction.objectStore(RECORDS_STORE);
                    var output = false;
                    var request = store.get(pathKey(uid, STATE_COLLECTION, String(markerKey)));
                    request.onsuccess = function () {
                        var current = request.result;
                        var marker = current && current.data ? current.data.value : null;
                        if (!marker || marker.token !== expectedToken) return;
                        if (nextMarker) {
                            store.put(recordFor(uid, STATE_COLLECTION, String(markerKey), {
                                value: cloneValue(nextMarker),
                                updatedAt: Date.now()
                            }));
                        } else {
                            if (blobKey) store.delete(pathKey(uid, STATE_COLLECTION, String(blobKey)));
                            store.delete(pathKey(uid, STATE_COLLECTION, String(markerKey)));
                        }
                        output = true;
                    };
                    request.onerror = function () {
                        try { transaction.abort(); } catch (abortError) {}
                        reject(request.error || new Error('تعذر التحقق من علامة تنظيف الصورة المحلية.'));
                    };
                    transaction.oncomplete = function () { resolve(output); };
                    transaction.onerror = function () {
                        reject(transaction.error || new Error('فشلت معاملة تنظيف الصورة المحلية.'));
                    };
                    transaction.onabort = function () {
                        reject(transaction.error || new Error('أُلغيت معاملة تنظيف الصورة المحلية.'));
                    };
                });
            });
        }

        function isIndexKeyValue(value) {
            return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
        }

        function isRangeOperator(operator) {
            return operator === '==' || operator === '<' || operator === '<=' ||
                operator === '>' || operator === '>=';
        }

        function queryIndexPlan(filters, orders, count) {
            if (orders.length > 1) return null;

            var order = orders.length ? orders[0] : null;
            if (order) {
                if (order.field === '__name__') {
                    if (filters.every(function (filter) {
                        return filter.field === '__name__' && isRangeOperator(filter.operator) &&
                            isIndexKeyValue(filter.value);
                    })) {
                        return {
                            indexName: 'byUidPathId',
                            rangeField: '__name__',
                            rangeHasTrailingId: false,
                            rangePrefix: [],
                            cursorPrefix: [],
                            sortField: '__name__',
                            sortPosition: 2,
                            idPosition: 2,
                            direction: order.direction === 'desc' ? 'prev' : 'next'
                        };
                    }
                    return null;
                }

                if (order.field === 'timestamp') {
                    var recordTypeFilters = filters.filter(function (filter) {
                        return filter.field === 'recordType';
                    });
                    var timestampFilters = filters.filter(function (filter) {
                        return filter.field === 'timestamp';
                    });
                    var hasRecordTypeEquality = recordTypeFilters.length === 1 &&
                        recordTypeFilters[0].operator === '==' &&
                        isIndexKeyValue(recordTypeFilters[0].value);
                    var allTimestampFiltersSupported = timestampFilters.every(function (filter) {
                        return isRangeOperator(filter.operator) && isIndexKeyValue(filter.value);
                    });
                    var allFiltersSupported = filters.length === recordTypeFilters.length + timestampFilters.length &&
                        allTimestampFiltersSupported;

                    if (hasRecordTypeEquality && allFiltersSupported) {
                        return {
                            indexName: 'byUidPathRecordTypeTimestampId',
                            rangeField: 'timestamp',
                            rangeHasTrailingId: true,
                            rangePrefix: [recordTypeFilters[0].value],
                            cursorPrefix: [recordTypeFilters[0].value],
                            sortField: 'timestamp',
                            sortPosition: 3,
                            idPosition: 4,
                            direction: order.direction === 'desc' ? 'prev' : 'next'
                        };
                    }
                    if (allFiltersSupported && recordTypeFilters.length === 0) {
                        return {
                            indexName: 'byUidPathTimestampId',
                            rangeField: 'timestamp',
                            rangeHasTrailingId: true,
                            rangePrefix: [],
                            cursorPrefix: [],
                            sortField: 'timestamp',
                            sortPosition: 2,
                            idPosition: 3,
                            direction: order.direction === 'desc' ? 'prev' : 'next'
                        };
                    }
                    return null;
                }

                if (order.field === 'createdAt' && filters.length === 0) {
                    return {
                        indexName: 'byUidPathCreatedAtId',
                        rangeField: 'createdAt',
                        rangeHasTrailingId: true,
                        rangePrefix: [],
                        cursorPrefix: [],
                        sortField: 'createdAt',
                        sortPosition: 2,
                        idPosition: 3,
                        direction: order.direction === 'desc' ? 'prev' : 'next'
                    };
                }
                return null;
            }

            if (filters.length === 0 && count !== null && count !== undefined) {
                return {
                    indexName: 'byUidPathId',
                    rangeField: null,
                    rangeHasTrailingId: false,
                    rangePrefix: [],
                    cursorPrefix: [],
                    sortField: '__name__',
                    sortPosition: 2,
                    idPosition: 2,
                    direction: 'next'
                };
            }

            if (filters.length && filters.every(function (filter) {
                return filter.field === '__name__' && isRangeOperator(filter.operator) &&
                    isIndexKeyValue(filter.value);
            })) {
                return {
                    indexName: 'byUidPathId',
                    rangeField: '__name__',
                    rangeHasTrailingId: false,
                    rangePrefix: [],
                    cursorPrefix: [],
                    sortField: '__name__',
                    sortPosition: 2,
                    idPosition: 2,
                    direction: 'next'
                };
            }

            if (filters.length === 1 && filters[0].operator === '==' &&
                isIndexKeyValue(filters[0].value)) {
                var equalityIndexes = {
                    recordType: 'byUidPathRecordTypeId',
                    source: 'byUidPathSourceId',
                    ownerUid: 'byUidPathOwnerUidId',
                    entity: 'byUidPathEntityId'
                };
                var indexName = equalityIndexes[filters[0].field];
                if (indexName) {
                    return {
                        indexName: indexName,
                        rangeField: filters[0].field,
                        rangeHasTrailingId: true,
                        rangePrefix: [],
                        cursorPrefix: [filters[0].value],
                        sortField: '__name__',
                        sortPosition: 3,
                        idPosition: 3,
                        direction: 'next'
                    };
                }
            }
            return null;
        }

        function indexedRange(plan, filters) {
            var prefix = [uid, plan.collectionPath].concat(plan.rangePrefix);
            var lower = prefix;
            var upper = prefix.concat([[]]);
            var lowerOpen = false;
            var upperOpen = false;

            if (plan.rangeField) {
                var rangeFilters = filters.filter(function (filter) {
                    return filter.field === plan.rangeField;
                });
                for (var index = 0; index < rangeFilters.length; index += 1) {
                    var filter = rangeFilters[index];
                    var candidateLower = null;
                    var candidateUpper = null;
                    var candidateLowerOpen = false;
                    var candidateUpperOpen = false;
                    if (filter.operator === '==') {
                        candidateLower = prefix.concat([filter.value]);
                        candidateUpper = plan.rangeHasTrailingId
                            ? prefix.concat([filter.value, []])
                            : candidateLower;
                    } else if (filter.operator === '>') {
                        candidateLower = plan.rangeHasTrailingId
                            ? prefix.concat([filter.value, []])
                            : prefix.concat([filter.value]);
                        candidateLowerOpen = true;
                    } else if (filter.operator === '>=') {
                        candidateLower = prefix.concat([filter.value]);
                    } else if (filter.operator === '<') {
                        candidateUpper = prefix.concat([filter.value]);
                        candidateUpperOpen = !plan.rangeHasTrailingId;
                    } else if (filter.operator === '<=') {
                        candidateUpper = plan.rangeHasTrailingId
                            ? prefix.concat([filter.value, []])
                            : prefix.concat([filter.value]);
                    }

                    if (candidateLower) {
                        var lowerComparison = global.indexedDB.cmp(candidateLower, lower);
                        if (lowerComparison > 0) {
                            lower = candidateLower;
                            lowerOpen = candidateLowerOpen;
                        } else if (lowerComparison === 0) {
                            lowerOpen = lowerOpen || candidateLowerOpen;
                        }
                    }
                    if (candidateUpper) {
                        var upperComparison = global.indexedDB.cmp(candidateUpper, upper);
                        if (upperComparison < 0) {
                            upper = candidateUpper;
                            upperOpen = candidateUpperOpen;
                        } else if (upperComparison === 0) {
                            upperOpen = upperOpen || candidateUpperOpen;
                        }
                    }
                }
            }

            var boundsComparison = global.indexedDB.cmp(lower, upper);
            if (boundsComparison > 0 || (boundsComparison === 0 && (lowerOpen || upperOpen))) {
                return { empty: true };
            }
            return {
                empty: false,
                range: IDBKeyRange.bound(lower, upper, lowerOpen, upperOpen),
                lower: lower,
                upper: upper,
                lowerOpen: lowerOpen,
                upperOpen: upperOpen
            };
        }

        function rangeAfterCursor(plan, rangeDetails, cursorId, cursorData, orders) {
            if (!cursorId || !rangeDetails || rangeDetails.empty) return rangeDetails;
            var lower = rangeDetails.lower;
            var upper = rangeDetails.upper;
            var lowerOpen = rangeDetails.lowerOpen;
            var upperOpen = rangeDetails.upperOpen;
            var prefix = [uid, plan.collectionPath].concat(plan.cursorPrefix);
            var boundary;
            var comparison;

            if (plan.sortField === '__name__') {
                boundary = prefix.concat([cursorId]);
                if (plan.direction === 'prev') {
                    comparison = global.indexedDB.cmp(boundary, upper);
                    if (comparison < 0 || (comparison === 0 && !upperOpen)) {
                        upper = boundary;
                        upperOpen = true;
                    }
                } else {
                    comparison = global.indexedDB.cmp(boundary, lower);
                    if (comparison > 0 || (comparison === 0 && !lowerOpen)) {
                        lower = boundary;
                        lowerOpen = true;
                    }
                }
            } else if (orders.length) {
                var cursorValue = fieldAtPath(cursorData, plan.sortField);
                if (!isIndexKeyValue(cursorValue)) return rangeDetails;
                if (plan.direction === 'prev') {
                    boundary = prefix.concat([cursorValue, []]);
                    comparison = global.indexedDB.cmp(boundary, upper);
                    if (comparison < 0 || (comparison === 0 && !upperOpen)) {
                        upper = boundary;
                        upperOpen = false;
                    }
                } else {
                    boundary = prefix.concat([cursorValue, cursorId]);
                    comparison = global.indexedDB.cmp(boundary, lower);
                    if (comparison > 0 || (comparison === 0 && !lowerOpen)) {
                        lower = boundary;
                        lowerOpen = true;
                    }
                }
            } else {
                return rangeDetails;
            }

            var boundsComparison = global.indexedDB.cmp(lower, upper);
            if (boundsComparison > 0 || (boundsComparison === 0 && (lowerOpen || upperOpen))) {
                return { empty: true };
            }
            return {
                empty: false,
                range: IDBKeyRange.bound(lower, upper, lowerOpen, upperOpen),
                lower: lower,
                upper: upper,
                lowerOpen: lowerOpen,
                upperOpen: upperOpen
            };
        }

        function readIndexedQuery(collection, filters, orders, count, cursor, plan) {
            assertGuestAccountActive(uid);
            if (count === 0) return Promise.resolve(new QuerySnapshot(collection, []));
            plan.collectionPath = collection.path;
            var rangeDetails;
            try {
                rangeDetails = indexedRange(plan, filters);
            } catch (error) {
                return Promise.reject(error);
            }
            if (rangeDetails.empty) return Promise.resolve(new QuerySnapshot(collection, []));

            return createTransaction([RECORDS_STORE], 'readonly').then(function (transaction) {
                return new Promise(function (resolve, reject) {
                    var store = transaction.objectStore(RECORDS_STORE);
                    var selectedKeys = [];
                    var output = null;
                    var failed = false;
                    var cursorId = cursor && cursor.id ? String(cursor.id) : '';
                    var fallbackCursorData = cursor && typeof cursor.data === 'function' ? cursor.data() : {};
                    var cursorData = fallbackCursorData;
                    var descending = plan.direction === 'prev' && plan.sortField !== '__name__';
                    var tieGroup = [];
                    var tieGroupValue;

                    function fail(error) {
                        if (failed) return;
                        failed = true;
                        try { transaction.abort(); } catch (abortError) { /* transaction may already have completed */ }
                        reject(error || new Error('تعذر تنفيذ استعلام IndexedDB المفهرس.'));
                    }

                    function passesFilters(record) {
                        return filters.every(function (filter) {
                            return matchesFilter(record.data, filter, record.id);
                        });
                    }

                    function isAfterCursor(entry) {
                        if (!cursorId) return true;
                        if (plan.sortField === '__name__') {
                            return plan.direction === 'prev' ? entry.id < cursorId : entry.id > cursorId;
                        }
                        var cursorValue = fieldAtPath(cursorData, plan.sortField);
                        var comparison = compareValues(entry.sortValue, cursorValue);
                        if (comparison) return plan.direction === 'prev' ? comparison < 0 : comparison > 0;
                        return entry.id > cursorId;
                    }

                    function limitReached() {
                        return count !== null && count !== undefined && selectedKeys.length >= count;
                    }

                    function addEntry(entry) {
                        if (isAfterCursor(entry)) selectedKeys.push(entry.primaryKey);
                        return limitReached();
                    }

                    function flushTieGroup() {
                        tieGroup.sort(function (left, right) {
                            return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
                        });
                        for (var index = 0; index < tieGroup.length; index += 1) {
                            if (addEntry(tieGroup[index])) return true;
                        }
                        tieGroup = [];
                        tieGroupValue = undefined;
                        return false;
                    }

                    function loadSelectedRecords() {
                        var records = new Array(selectedKeys.length);
                        if (!selectedKeys.length) {
                            output = new QuerySnapshot(collection, []);
                            return;
                        }
                        var remaining = selectedKeys.length;
                        selectedKeys.forEach(function (key, index) {
                            var request;
                            try { request = store.get(key); }
                            catch (error) { fail(error); return; }
                            request.onsuccess = function () {
                                records[index] = request.result || null;
                                remaining -= 1;
                                if (remaining !== 0 || failed) return;
                                try {
                                    output = new QuerySnapshot(collection, records.filter(function (record) {
                                        if (!record || !passesFilters(record)) return false;
                                        return orders.every(function (order) {
                                            return fieldAtPath(record.data, order.field) !== undefined;
                                        });
                                    }));
                                } catch (error) {
                                    fail(error);
                                }
                            };
                            request.onerror = function () {
                                fail(request.error || new Error('تعذر قراءة نتائج استعلام IndexedDB.'));
                            };
                        });
                    }

                    function startCursorScan() {
                        try {
                            rangeDetails = rangeAfterCursor(plan, rangeDetails, cursorId, cursorData, orders);
                        } catch (error) {
                            fail(error);
                            return;
                        }
                        if (rangeDetails.empty) {
                            loadSelectedRecords();
                            return;
                        }
                        var request;
                        try {
                            request = store.index(plan.indexName).openKeyCursor(rangeDetails.range, plan.direction);
                        } catch (error) {
                            fail(error);
                            return;
                        }
                        request.onerror = function () {
                            fail(request.error || new Error('تعذر فحص فهرس IndexedDB.'));
                        };
                        request.onsuccess = function () {
                            if (failed || output) return;
                            var idbCursor = request.result;
                            if (!idbCursor) {
                                if (descending) flushTieGroup();
                                loadSelectedRecords();
                                return;
                            }
                            var key = idbCursor.key;
                            var entry = {
                                primaryKey: idbCursor.primaryKey,
                                id: String(key[plan.idPosition]),
                                sortValue: plan.sortField === '__name__' ? String(key[plan.sortPosition]) : key[plan.sortPosition]
                            };

                            if (descending) {
                                if (tieGroup.length && compareValues(entry.sortValue, tieGroupValue) !== 0) {
                                    if (flushTieGroup()) {
                                        loadSelectedRecords();
                                        return;
                                    }
                                    tieGroupValue = entry.sortValue;
                                } else if (!tieGroup.length) {
                                    tieGroupValue = entry.sortValue;
                                }
                                tieGroup.push(entry);
                            } else if (addEntry(entry)) {
                                loadSelectedRecords();
                                return;
                            }

                            try { idbCursor.continue(); }
                            catch (error) { fail(error); }
                        };
                    }

                    function prepareCursor() {
                        if (!cursorId || !orders.length || plan.sortField === '__name__') {
                            startCursorScan();
                            return;
                        }
                        var request;
                        try { request = store.get(pathKey(uid, collection.path, cursorId)); }
                        catch (error) { fail(error); return; }
                        request.onsuccess = function () {
                            var current = request.result;
                            if (current && passesFilters(current) &&
                                fieldAtPath(current.data, plan.sortField) !== undefined) {
                                cursorData = current.data;
                            }
                            startCursorScan();
                        };
                        request.onerror = function () {
                            fail(request.error || new Error('تعذر التحقق من موضع صفحة IndexedDB السابقة.'));
                        };
                    }

                    transaction.oncomplete = function () {
                        if (failed) return;
                        if (output) resolve(output);
                        else reject(new Error('اكتمل استعلام IndexedDB دون إنتاج نتيجة.'));
                    };
                    transaction.onerror = function () {
                        fail(transaction.error || new Error('فشلت معاملة قراءة استعلام IndexedDB.'));
                    };
                    transaction.onabort = function () {
                        fail(transaction.error || new Error('أُلغيت معاملة قراءة استعلام IndexedDB.'));
                    };
                    prepareCursor();
                });
            });
        }

        function collectionReference(path) {
            var reference = {
                uid: uid,
                path: path,
                doc: function (id) {
                    var docId = id === undefined || id === null || id === ''
                        ? (global.crypto && typeof global.crypto.randomUUID === 'function'
                            ? global.crypto.randomUUID()
                            : Date.now().toString(36) + Math.random().toString(36).slice(2))
                        : String(id);
                    return documentReference(path, docId);
                },
                add: function (data) {
                    var doc = reference.doc();
                    return doc.set(data).then(function () { return doc; });
                },
                where: function (field, operator, value) {
                    return queryReference(reference, [{ field: field, operator: operator, value: value }], [], null, null);
                },
                orderBy: function (field, direction) {
                    return queryReference(reference, [], [{ field: field, direction: direction || 'asc' }], null, null);
                },
                limit: function (count) { return queryReference(reference, [], [], count, null); },
                startAfter: function (snapshot) { return queryReference(reference, [], [], null, snapshot); },
                get: function () { return queryReference(reference, [], [], null, null).get(); },
                onSnapshot: function (next, error) {
                    return subscriptionsForUid(function () {
                        return queryReference(reference, [], [], null, null).get().then(next);
                    }, error);
                }
            };
            return reference;
        }

        function documentReference(path, id) {
            var reference = {
                uid: uid,
                path: path,
                id: id,
                collection: function (name) {
                    if (path !== USER_COLLECTION + '/' + uid + '/balanceVerifications' || name !== 'details') {
                        throw new Error('مرفوض: مسار المجموعة الفرعية غير مسموح في التخزين المحلي.');
                    }
                    return collectionReference(path + '/' + id + '/' + name);
                },
                get: function () { return readRecord(reference); },
                set: function (data, options) {
                    validateReference(reference);
                    return runWrites([{ type: 'set', path: path, id: id, data: cloneValue(data), merge: Boolean(options && options.merge) }]);
                },
                update: function (data) {
                    validateReference(reference);
                    return runWrites([{ type: 'update', path: path, id: id, data: cloneValue(data) }]);
                },
                delete: function () {
                    validateReference(reference);
                    return runWrites([{ type: 'delete', path: path, id: id }]);
                },
                onSnapshot: function (next, error) {
                    return subscriptionsForUid(function () {
                        return readRecord(reference).then(next);
                    }, error);
                }
            };
            return reference;
        }

        function queryReference(collection, filters, orders, count, cursor) {
            var query = {
                where: function (field, operator, value) {
                    return queryReference(collection, filters.concat([{ field: field, operator: operator, value: value }]), orders, count, cursor);
                },
                orderBy: function (field, direction) {
                    return queryReference(collection, filters, orders.concat([{ field: field, direction: direction || 'asc' }]), count, cursor);
                },
                limit: function (nextCount) {
                    if (!Number.isInteger(nextCount) || nextCount < 0) throw new Error('قيمة limit غير صالحة.');
                    return queryReference(collection, filters, orders, nextCount, cursor);
                },
                startAfter: function (snapshot) {
                    return queryReference(collection, filters, orders, count, snapshot);
                },
                get: function () {
                    assertGuestAccountActive(uid);
                    var plan = queryIndexPlan(filters, orders, count);
                    if (plan) return readIndexedQuery(collection, filters, orders, count, cursor, plan);
                    return readCollection(collection).then(function (records) {
                        var filtered = records.filter(function (record) {
                            return filters.every(function (filter) { return matchesFilter(record.data, filter, record.id); });
                        });
                        orders.forEach(function (order) {
                            filtered = filtered.filter(function (record) { return fieldAtPath(record.data, order.field) !== undefined; });
                        });
                        filtered.sort(function (left, right) {
                            for (var index = 0; index < orders.length; index += 1) {
                                var order = orders[index];
                                var result = compareValues(fieldAtPath(left.data, order.field), fieldAtPath(right.data, order.field));
                                if (result) return order.direction === 'desc' ? -result : result;
                            }
                            return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
                        });
                        if (cursor && cursor.id) {
                            var cursorIndex = filtered.findIndex(function (record) { return record.id === cursor.id; });
                            if (cursorIndex >= 0) filtered = filtered.slice(cursorIndex + 1);
                            else {
                                filtered = filtered.filter(function (record) {
                                    for (var orderIndex = 0; orderIndex < orders.length; orderIndex += 1) {
                                        var order = orders[orderIndex];
                                        var comparison = compareValues(fieldAtPath(record.data, order.field), fieldAtPath(cursor.data(), order.field));
                                        if (comparison) return order.direction === 'desc' ? comparison < 0 : comparison > 0;
                                    }
                                    return record.id > cursor.id;
                                });
                            }
                        }
                        if (count !== null && count !== undefined) filtered = filtered.slice(0, count);
                        return new QuerySnapshot(collection, filtered);
                    });
                },
                onSnapshot: function (next, error) {
                    return subscriptionsForUid(function () { return query.get().then(next); }, error);
                }
            };
            return query;
        }

        function batch() {
            var operations = [];
            var committed = false;
            var writer = {
                set: function (reference, data, options) {
                    validateReference(reference);
                    operations.push({ type: 'set', path: reference.path, id: reference.id, data: cloneValue(data), merge: Boolean(options && options.merge) });
                    return writer;
                },
                update: function (reference, data) {
                    validateReference(reference);
                    operations.push({ type: 'update', path: reference.path, id: reference.id, data: cloneValue(data) });
                    return writer;
                },
                delete: function (reference) {
                    validateReference(reference);
                    operations.push({ type: 'delete', path: reference.path, id: reference.id });
                    return writer;
                },
                commit: function () {
                    if (committed) return Promise.reject(new Error('تم اعتماد دفعة IndexedDB مسبقًا.'));
                    committed = true;
                    return runWrites(operations);
                }
            };
            return writer;
        }

        function runTransaction(updateFunction) {
            if (typeof updateFunction !== 'function') return Promise.reject(new TypeError('يجب تمرير دالة إلى runTransaction.'));
            try {
                assertGuestAccountActive(uid);
            } catch (error) {
                return Promise.reject(error);
            }
            return createTransaction([RECORDS_STORE], 'readwrite').then(function (transaction) {
                return new Promise(function (resolve, reject) {
                    var store = transaction.objectStore(RECORDS_STORE);
                    var stopKeepAlive = keepTransactionAlive(transaction, store);
                    var operations = [];
                    var failed = false;
                    var output;

                    function abort(error) {
                        if (failed) return;
                        failed = true;
                        stopKeepAlive();
                        try { transaction.abort(); } catch (abortError) { /* transaction may already have completed */ }
                        reject(error);
                    }

                    function stagedFor(reference) {
                        return operations.filter(function (operation) {
                            return operation.path === reference.path && operation.id === reference.id;
                        });
                    }

                    var transactionApi = {
                        get: function (reference) {
                            validateReference(reference);
                            return requestPromise(store.get(pathKey(uid, reference.path, reference.id))).then(function (record) {
                                var projected = record || null;
                                stagedFor(reference).forEach(function (operation) {
                                    projected = applyMutationToRecord(projected, operation, uid, reference.path, reference.id);
                                });
                                return new Snapshot(reference, projected);
                            });
                        },
                        set: function (reference, data, options) {
                            validateReference(reference);
                            operations.push({ type: 'set', path: reference.path, id: reference.id, data: cloneValue(data), merge: Boolean(options && options.merge) });
                        },
                        update: function (reference, data) {
                            validateReference(reference);
                            operations.push({ type: 'update', path: reference.path, id: reference.id, data: cloneValue(data) });
                        },
                        delete: function (reference) {
                            validateReference(reference);
                            operations.push({ type: 'delete', path: reference.path, id: reference.id });
                        }
                    };

                    transaction.oncomplete = function () {
                        if (!failed) {
                            notifyUser(uid);
                            resolve(output);
                        }
                    };
                    transaction.onerror = function () {
                        if (!failed) abort(transaction.error || new Error('فشلت معاملة IndexedDB.'));
                    };
                    transaction.onabort = function () {
                        if (!failed) abort(transaction.error || new Error('أُلغيت معاملة IndexedDB.'));
                    };

                    function applyOperations(index) {
                        if (failed) return;
                        if (index >= operations.length) {
                            stopKeepAlive();
                            return;
                        }
                        var operation = operations[index];
                        var key = pathKey(uid, operation.path, operation.id);
                        var needsExisting = operation.type === 'update' || (operation.type === 'set' && operation.merge);
                        if (!needsExisting) {
                            var record = applyMutationToRecord(null, operation, uid, operation.path, operation.id);
                            var request = operation.type === 'delete' ? store.delete(key) : store.put(record);
                            request.onsuccess = function () { applyOperations(index + 1); };
                            request.onerror = function () { abort(request.error || new Error('تعذر حفظ بيانات IndexedDB.')); };
                            return;
                        }
                        var readRequest = store.get(key);
                        readRequest.onsuccess = function () {
                            try {
                                var nextRecord = applyMutationToRecord(readRequest.result || null, operation, uid, operation.path, operation.id);
                                var writeRequest = store.put(nextRecord);
                                writeRequest.onsuccess = function () { applyOperations(index + 1); };
                                writeRequest.onerror = function () { abort(writeRequest.error || new Error('تعذر تحديث بيانات IndexedDB.')); };
                            } catch (error) { abort(error); }
                        };
                        readRequest.onerror = function () { abort(readRequest.error || new Error('تعذر قراءة بيانات IndexedDB.')); };
                    }

                    Promise.resolve().then(function () { return updateFunction(transactionApi); }).then(function (value) {
                        output = value;
                        applyOperations(0);
                    }, abort);
                });
            });
        }

        function rootCollection(name) {
            if (name === USER_COLLECTION) {
                return {
                    doc: function (userId) {
                        if (String(userId || '') !== uid) throw new Error('مرفوض: لا يمكن لحساب الضيف الوصول إلى UID آخر.');
                        return {
                            uid: uid,
                            path: USER_COLLECTION + '/' + uid,
                            id: uid,
                            collection: function (collectionName) {
                                if (!ALLOWED_USER_COLLECTIONS.has(collectionName)) {
                                    throw new Error('مرفوض: مجموعة بيانات غير مسموحة للحساب التجريبي: ' + collectionName);
                                }
                                return collectionReference(USER_COLLECTION + '/' + uid + '/' + collectionName);
                            },
                            get: function () { return readRecord({ uid: uid, path: USER_COLLECTION, id: uid }); },
                            set: function (data, options) {
                                return runWrites([{ type: 'set', path: USER_COLLECTION, id: uid, data: cloneValue(data), merge: Boolean(options && options.merge) }]);
                            },
                            update: function (data) {
                                return runWrites([{ type: 'update', path: USER_COLLECTION, id: uid, data: cloneValue(data) }]);
                            }
                        };
                    }
                };
            }
            if (name === META_COLLECTION) return collectionReference(META_COLLECTION);
            throw new Error('مرفوض: لا تتوفر مجموعة Firestore في مخزن الحساب التجريبي: ' + name);
        }

        var userDatabase = {
            uid: uid,
            collection: rootCollection,
            runTransaction: runTransaction,
            batch: batch,
            serverTimestamp: function () { return makeFieldValue('serverTimestamp'); },
            increment: function (value) { return makeFieldValue('increment', value); },
            deleteField: function () { return makeFieldValue('delete'); },
            getLocalState: function (key) {
                return documentReference(STATE_COLLECTION, String(key)).get().then(function (snapshot) {
                    return snapshot.exists ? snapshot.data().value : null;
                });
            },
            setLocalState: function (key, value) {
                return documentReference(STATE_COLLECTION, String(key)).set({ value: cloneValue(value), updatedAt: Date.now() });
            },
            deleteLocalState: function (key) {
                return documentReference(STATE_COLLECTION, String(key)).delete();
            },
            listLocalStateKeys: listLocalStateKeys,
            finishLocalImageCleanup: finishLocalImageCleanup,
            onLocalChange: function (callback) {
                return subscriptionsForUid(function () { callback(); });
            }
        };
        Object.defineProperty(userDatabase, 'ready', {
            enumerable: true,
            get: openDatabase
        });
        return userDatabase;
    }

    function forUser(uid) {
        var userId = String(uid || '');
        if (!userId) throw new Error('لا يمكن فتح IndexedDB دون UID.');
        if (!userDatabases.has(userId)) userDatabases.set(userId, createUserDatabase(userId));
        return userDatabases.get(userId);
    }

    function expiryTombstoneId(uid) {
        return encodeURIComponent(uid);
    }

    function expiryTombstoneKey(uid) {
        return pathKey(EXPIRY_LEDGER_UID, EXPIRY_LEDGER_PATH, expiryTombstoneId(uid));
    }

    function validCreatedAt(value) {
        var timestamp = Number(value);
        return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : null;
    }

    function guestExpiredError() {
        var error = new Error('انتهت مدة الحساب التجريبي البالغة 7 أيام. أُوقف هذا المعرف ولا يمكن تمديد مدته؛ سجّل الخروج للمتابعة بحساب آخر.');
        error.code = 'guest/expired';
        return error;
    }

    function deleteExpiredGuestData(currentUid, knownCreatedAt) {
        var now = Date.now();
        var cutoff = now - GUEST_TRIAL_DURATION_MS;
        var knownCreationTimestamp = validCreatedAt(knownCreatedAt);
        return createTransaction([RECORDS_STORE], 'readwrite').then(function (transaction) {
            return new Promise(function (resolve, reject) {
                var store = transaction.objectStore(RECORDS_STORE);
                var expiredUids = new Set();
                var usageRecords = null;
                var currentTombstone = null;
                var currentHasOtherRecords = false;
                var completedChecks = 0;
                var failed = false;
                var cleanupResult = {
                    expired: false,
                    hasExistingDataWithoutUsage: false
                };

                function abort(error) {
                    if (failed) return;
                    failed = true;
                    try { transaction.abort(); } catch (abortError) { /* transaction may already be inactive */ }
                    reject(error);
                }

                function finishChecks() {
                    completedChecks += 1;
                    if (failed || completedChecks !== 3) return;

                    var currentUsage = null;
                    (usageRecords || []).some(function (record) {
                        if (record && record.uid === currentUid && record.path === META_COLLECTION && record.id === 'usage') {
                            currentUsage = record;
                            return true;
                        }
                        return false;
                    });

                    (usageRecords || []).forEach(function (record) {
                        var createdAt = record && record.data && validCreatedAt(record.data.createdAt);
                        if (record && record.path === META_COLLECTION && record.id === 'usage' &&
                            record.data && (record.data.accountType === 'guest' ||
                                (record.uid === currentUid && record.data.accountType !== 'registered')) &&
                            typeof record.uid === 'string' && record.uid &&
                            createdAt && createdAt <= cutoff) {
                            expiredUids.add(record.uid);
                        }
                    });

                    if (currentUid && knownCreationTimestamp && knownCreationTimestamp <= cutoff &&
                        (!currentUsage || (currentUsage.data && currentUsage.data.accountType !== 'registered' &&
                            !validCreatedAt(currentUsage.data.createdAt)))) {
                        expiredUids.add(currentUid);
                    }
                    if (currentTombstone || expiredUids.has(currentUid)) expiredUids.add(currentUid);

                    cleanupResult = {
                        expired: expiredUids.has(currentUid),
                        hasExistingDataWithoutUsage: !currentUsage && currentHasOtherRecords && !currentTombstone
                    };
                    deleteUidRecords(Array.from(expiredUids), 0);
                }

                function deleteUidRecords(uids, index) {
                    if (failed) return;
                    if (index >= uids.length) return;
                    var uid = uids[index];
                    if (uid === currentUid && currentTombstone) {
                        deleteUidRecordsForCurrent(uid, uids, index);
                        return;
                    }
                    var tombstone = {
                        key: expiryTombstoneKey(uid),
                        uid: EXPIRY_LEDGER_UID,
                        path: EXPIRY_LEDGER_PATH,
                        id: expiryTombstoneId(uid),
                        data: {
                            uid: uid,
                            createdAt: (usageRecords || []).reduce(function (createdAt, record) {
                                return record && record.uid === uid && record.path === META_COLLECTION &&
                                    record.id === 'usage' && validCreatedAt(record.data && record.data.createdAt)
                                    ? validCreatedAt(record.data.createdAt)
                                    : createdAt;
                            }, uid === currentUid ? knownCreationTimestamp || now : now),
                            expiredAt: now
                        },
                        updatedAt: now
                    };
                    var tombstoneRequest;
                    try {
                        tombstoneRequest = store.put(tombstone);
                    } catch (error) {
                        abort(error);
                        return;
                    }
                    tombstoneRequest.onerror = function () {
                        abort(tombstoneRequest.error || new Error('تعذر تثبيت انتهاء الحساب التجريبي.'));
                    };
                    tombstoneRequest.onsuccess = function () {
                        deleteUidRecordsForCurrent(uid, uids, index);
                    };
                }

                function deleteUidRecordsForCurrent(uid, uids, index) {
                    var cursorRequest;
                    try {
                        cursorRequest = store.index('byUid').openKeyCursor(IDBKeyRange.only(uid));
                    } catch (error) {
                        abort(error);
                        return;
                    }
                    cursorRequest.onerror = function () {
                        abort(cursorRequest.error || new Error('تعذر تحديد سجلات بيانات الضيف المنتهية.'));
                    };
                    cursorRequest.onsuccess = function () {
                        if (failed) return;
                        var cursor = cursorRequest.result;
                        if (!cursor) {
                            deleteUidRecords(uids, index + 1);
                            return;
                        }
                        var deleteRequest;
                        try {
                            deleteRequest = store.delete(cursor.primaryKey);
                        } catch (error) {
                            abort(error);
                            return;
                        }
                        deleteRequest.onerror = function () {
                            abort(deleteRequest.error || new Error('تعذر حذف بيانات الضيف المنتهية.'));
                        };
                        try {
                            cursor.continue();
                        } catch (error) {
                            abort(error);
                        }
                    };
                }

                transaction.oncomplete = function () {
                    if (!failed) resolve(cleanupResult);
                };
                transaction.onerror = function () {
                    abort(transaction.error || new Error('تعذر تنظيف بيانات الضيف المنتهية.'));
                };
                transaction.onabort = function () {
                    abort(transaction.error || new Error('أُلغيت عملية تنظيف بيانات الضيف.'));
                };

                var request;
                try {
                    request = store.index('byPathId').getAll(IDBKeyRange.only([META_COLLECTION, 'usage']));
                } catch (error) {
                    abort(error);
                    return;
                }
                request.onerror = function () {
                    abort(request.error || new Error('تعذر فحص صلاحية بيانات الضيف المحلية.'));
                };
                request.onsuccess = function () {
                    if (failed) return;
                    usageRecords = request.result;
                    finishChecks();
                };

                var tombstoneRequest;
                try {
                    tombstoneRequest = store.get(expiryTombstoneKey(currentUid));
                } catch (error) {
                    abort(error);
                    return;
                }
                tombstoneRequest.onerror = function () {
                    abort(tombstoneRequest.error || new Error('تعذر التحقق من انتهاء الحساب التجريبي.'));
                };
                tombstoneRequest.onsuccess = function () {
                    if (failed) return;
                    currentTombstone = tombstoneRequest.result || null;
                    finishChecks();
                };

                var currentUidCursor;
                try {
                    currentUidCursor = store.index('byUid').openKeyCursor(IDBKeyRange.only(currentUid));
                } catch (error) {
                    abort(error);
                    return;
                }
                currentUidCursor.onerror = function () {
                    abort(currentUidCursor.error || new Error('تعذر التحقق من بيانات الحساب التجريبي.'));
                };
                currentUidCursor.onsuccess = function () {
                    if (failed) return;
                    var cursor = currentUidCursor.result;
                    var usageKey = pathKey(currentUid, META_COLLECTION, 'usage');
                    if (cursor && cursor.primaryKey !== usageKey) currentHasOtherRecords = true;
                    else if (cursor) {
                        try {
                            cursor.continue();
                        } catch (error) {
                            abort(error);
                            return;
                        }
                        return;
                    }
                    finishChecks();
                };

            });
        });
    }

    function ensureGuestAccount(uid, accountCreatedAt, requireAccountCreatedAt) {
        var userId = String(uid || '');
        if (!userId) return Promise.reject(new Error('تعذر تحديد UID للحساب التجريبي.'));
        var database = forUser(userId);
        var knownCreatedAt = validCreatedAt(accountCreatedAt);
        return deleteExpiredGuestData(userId, knownCreatedAt).then(function (cleanup) {
            if (cleanup.expired) {
                guestExpiryByUid.set(userId, Date.now());
                throw guestExpiredError();
            }
            if (cleanup.hasExistingDataWithoutUsage) {
                throw new Error('توجد بيانات محلية للحساب التجريبي دون سجل تاريخ إنشاء موثوق؛ تم إيقاف فتحها لمنع تجديد مدة الصلاحية.');
            }
            var reference = database.collection(META_COLLECTION).doc('usage');
            var defaults = function () {
                var createdAt = knownCreatedAt || Date.now();
                return {
                    uid: userId,
                    status: 'approved',
                    accountType: 'guest',
                    createdAt: createdAt,
                    updatedAt: createdAt
                };
            };
            return database.runTransaction(async function (transaction) {
                var snapshot = await transaction.get(reference);
                if (snapshot.exists) {
                    var existing = snapshot.data() || {};
                    if (existing.accountType && existing.accountType !== 'guest') {
                        throw new Error('نوع سجل الحساب المحلي لا يطابق هوية الحساب التجريبي.');
                    }
                    var existingCreatedAt = validCreatedAt(existing.createdAt) || knownCreatedAt;
                    if (!existingCreatedAt) {
                        throw new Error('تعذر التحقق من تاريخ إنشاء الحساب التجريبي؛ لم يتم إنشاء مدة صلاحية جديدة.');
                    }
                    if (existingCreatedAt <= Date.now() - GUEST_TRIAL_DURATION_MS) {
                        guestExpiryByUid.set(userId, existingCreatedAt + GUEST_TRIAL_DURATION_MS);
                        throw guestExpiredError();
                    }
                    var defaultUsage = defaults();
                    defaultUsage.createdAt = existingCreatedAt;
                    var repaired = Object.assign({}, defaultUsage, existing, {
                        uid: userId,
                        status: 'approved',
                        accountType: 'guest'
                    });
                    repaired.createdAt = existingCreatedAt;
                    var quotaFields = [
                        'quotaVersion',
                        'productCount',
                        'saleCount',
                        'categoryCount',
                        'balanceVerificationCount',
                        'quotaAction',
                        'quotaTargetId',
                        'quotaUpdatedAt'
                    ];
                    var hasLegacyQuotaFields = quotaFields.some(function (field) {
                        return Object.prototype.hasOwnProperty.call(existing, field);
                    });
                    var missingFields = ['status', 'accountType', 'createdAt'];
                    if (missingFields.some(function (field) { return existing[field] === undefined || existing[field] === null; }) ||
                        existing.status !== 'approved' || existing.accountType !== 'guest' || hasLegacyQuotaFields) {
                        missingFields.forEach(function (field) {
                            if (existing[field] === undefined || existing[field] === null) repaired[field] = defaultUsage[field];
                        });
                        quotaFields.forEach(function (field) { delete repaired[field]; });
                        transaction.set(reference, repaired);
                    }
                    return {
                        status: 'approved',
                        resetExpiredData: false,
                        expiresAt: existingCreatedAt + GUEST_TRIAL_DURATION_MS
                    };
                }
                if (requireAccountCreatedAt && !knownCreatedAt) {
                    throw new Error('تعذر استعادة تاريخ إنشاء الحساب التجريبي المحفوظ؛ لم يتم إنشاء مدة صلاحية جديدة.');
                }
                var newUsage = defaults();
                if (newUsage.createdAt <= Date.now() - GUEST_TRIAL_DURATION_MS) {
                    guestExpiryByUid.set(userId, newUsage.createdAt + GUEST_TRIAL_DURATION_MS);
                    throw guestExpiredError();
                }
                transaction.set(reference, newUsage);
                return {
                    status: 'approved',
                    resetExpiredData: false,
                    expiresAt: newUsage.createdAt + GUEST_TRIAL_DURATION_MS
                };
            }).then(function (state) {
                guestExpiryByUid.set(userId, state.expiresAt);
                return state;
            });
        });
    }

    global.XMetalGuestLocalStore = {
        forUser: forUser,
        ensureGuestAccount: ensureGuestAccount,
        serverTimestamp: function () { return makeFieldValue('serverTimestamp'); },
        increment: function (value) { return makeFieldValue('increment', value); },
        deleteField: function () { return makeFieldValue('delete'); },
        getLocalState: function (uid, key) { return forUser(uid).getLocalState(key); },
        setLocalState: function (uid, key, value) { return forUser(uid).setLocalState(key, value); },
        deleteLocalState: function (uid, key) { return forUser(uid).deleteLocalState(key); },
        listLocalStateKeys: function (uid, prefix) { return forUser(uid).listLocalStateKeys(prefix); },
        finishLocalImageCleanup: function (uid, markerKey, expectedToken, blobKey, nextMarker) {
            return forUser(uid).finishLocalImageCleanup(markerKey, expectedToken, blobKey, nextMarker);
        }
    };
})(window);
