(function (global) {
    'use strict';

    var DATABASE_NAME = 'xmetal-guest-local-v1';
    var DATABASE_VERSION = 1;
    var RECORDS_STORE = 'records';
    var USER_COLLECTION = 'users';
    var META_COLLECTION = '_localMeta';
    var STATE_COLLECTION = '_localState';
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
    var databasePromise = null;
    var databaseInstance = null;
    var FIELD_VALUE_MARKER = Symbol('xmetalLocalFieldValue');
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
        databasePromise = new Promise(function (resolve, reject) {
            if (!global.indexedDB) {
                reject(new Error('IndexedDB غير متاح في هذا المتصفح أو النطاق.'));
                return;
            }
            var request;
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
            };
            request.onsuccess = function () {
                var database = request.result;
                databaseInstance = database;
                database.onversionchange = function () {
                    database.close();
                    databaseInstance = null;
                    databasePromise = null;
                    userDatabases.clear();
                };
                resolve(database);
            };
            request.onerror = function () { reject(request.error || new Error('تعذر فتح قاعدة بيانات الحساب التجريبي.')); };
            request.onblocked = function () { reject(new Error('تعذر ترقية قاعدة البيانات المحلية؛ أغلق نوافذ التطبيق الأخرى ثم أعد المحاولة.')); };
        }).catch(function (error) {
            databasePromise = null;
            throw error;
        });
        return databasePromise;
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

    function matchesFilter(data, filter) {
        var actual = fieldAtPath(data, filter.field);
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
        var ready = openDatabase();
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
            if (!reference || reference.uid !== uid || !reference.path || reference.id === '') {
                throw new Error('مرفوض: مرجع IndexedDB لا يطابق UID النشط.');
            }
        }

        function runWrites(operations, callback) {
            return ready.then(function (database) {
                return new Promise(function (resolve, reject) {
                    var transaction;
                    try { transaction = database.transaction([RECORDS_STORE], 'readwrite'); }
                    catch (error) { reject(error); return; }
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
            return ready.then(function (database) {
                var transaction = database.transaction([RECORDS_STORE], 'readonly');
                return requestPromise(transaction.objectStore(RECORDS_STORE).get(pathKey(uid, reference.path, reference.id)))
                    .then(function (record) { return new Snapshot(reference, record || null); });
            });
        }

        function readCollection(reference) {
            return ready.then(function (database) {
                var transaction = database.transaction([RECORDS_STORE], 'readonly');
                var index = transaction.objectStore(RECORDS_STORE).index('byUidPath');
                var range = IDBKeyRange.only([uid, reference.path]);
                return requestPromise(index.getAll(range)).then(function (records) { return records || []; });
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
                    return readCollection(collection).then(function (records) {
                        var filtered = records.filter(function (record) {
                            return filters.every(function (filter) { return matchesFilter(record.data, filter); });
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
            return ready.then(function (database) {
                return new Promise(function (resolve, reject) {
                    var transaction;
                    try { transaction = database.transaction([RECORDS_STORE], 'readwrite'); }
                    catch (error) { reject(error); return; }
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

        return {
            uid: uid,
            ready: ready,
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
            onLocalChange: function (callback) {
                return subscriptionsForUid(function () { callback(); });
            }
        };
    }

    function forUser(uid) {
        var userId = String(uid || '');
        if (!userId) throw new Error('لا يمكن فتح IndexedDB دون UID.');
        if (!userDatabases.has(userId)) userDatabases.set(userId, createUserDatabase(userId));
        return userDatabases.get(userId);
    }

    function deleteExpiredGuestData(currentUid) {
        var now = Date.now();
        var cutoff = now - 30 * 24 * 60 * 60 * 1000;
        return openDatabase().then(function (database) {
            return new Promise(function (resolve, reject) {
                var transaction = database.transaction([RECORDS_STORE], 'readwrite');
                var store = transaction.objectStore(RECORDS_STORE);
                var request = store.getAll();
                var expiredUids = new Set();
                request.onsuccess = function () {
                    request.result.forEach(function (record) {
                        if (record.path === META_COLLECTION && record.id === 'usage' &&
                            record.data && Number(record.data.createdAt) > 0 &&
                            Number(record.data.createdAt) < cutoff) {
                            expiredUids.add(record.uid);
                        }
                    });
                    expiredUids.forEach(function (uid) {
                        var cursorRequest = store.index('byUid').openCursor(IDBKeyRange.only(uid));
                        cursorRequest.onsuccess = function () {
                            var cursor = cursorRequest.result;
                            if (!cursor) return;
                            cursor.delete();
                            cursor.continue();
                        };
                    });
                };
                request.onerror = function () { reject(request.error || new Error('تعذر فحص صلاحية بيانات الضيف المحلية.')); };
                transaction.oncomplete = function () { resolve(expiredUids.has(currentUid)); };
                transaction.onerror = function () { reject(transaction.error || new Error('تعذر تنظيف بيانات الضيف المنتهية.')); };
                transaction.onabort = function () { reject(transaction.error || new Error('أُلغيت عملية تنظيف بيانات الضيف.')); };
            });
        });
    }

    function ensureGuestAccount(uid) {
        var userId = String(uid || '');
        if (!userId) return Promise.reject(new Error('تعذر تحديد UID للحساب التجريبي.'));
        var database = forUser(userId);
        return deleteExpiredGuestData(userId).then(function (expired) {
            var reference = database.collection(META_COLLECTION).doc('usage');
            var defaults = function () {
                var createdAt = Date.now();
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
                if (snapshot.exists && !expired) {
                    var existing = snapshot.data() || {};
                    var defaultUsage = defaults();
                    var repaired = Object.assign({}, defaultUsage, existing, {
                        uid: userId,
                        status: 'approved',
                        accountType: 'guest'
                    });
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
                    return { status: 'approved', resetExpiredData: false };
                }
                transaction.set(reference, defaults());
                return { status: 'approved', resetExpiredData: expired };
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
        _test: {
            reset: function () {
                if (databaseInstance) databaseInstance.close();
                databaseInstance = null;
                databasePromise = null;
                userDatabases.clear();
                subscriptions.clear();
                return new Promise(function (resolve, reject) {
                    var request = global.indexedDB.deleteDatabase(DATABASE_NAME);
                    request.onsuccess = function () { resolve(); };
                    request.onerror = function () { reject(request.error); };
                    request.onblocked = function () { reject(new Error('IndexedDB reset blocked.')); };
                });
            },
            reopen: function () {
                if (databaseInstance) databaseInstance.close();
                databaseInstance = null;
                databasePromise = null;
                userDatabases.clear();
                return openDatabase();
            }
        }
    };
})(window);
