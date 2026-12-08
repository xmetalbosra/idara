(function (global) {
    'use strict';

    var RAW_REFERENCE = typeof Symbol === 'function' ? Symbol('idara.firestore.reference') : '__idaraFirestoreReference';
    var TRANSFORM = typeof Symbol === 'function' ? Symbol('idara.firestore.transform') : '__idaraFirestoreTransform';

    function transform(type, value) {
        var result = {};
        Object.defineProperty(result, TRANSFORM, { value: { type: type, value: value } });
        return result;
    }

    function fieldValueInfo(value) {
        return value && typeof value === 'object' ? value[TRANSFORM] || null : null;
    }

    function isPlainObject(value) {
        if (!value || typeof value !== 'object') return false;
        var prototype = Object.getPrototypeOf(value);
        return prototype === Object.prototype || prototype === null;
    }

    function encodeTimestamp(value) {
        var date = value instanceof Date ? value : value && typeof value.toDate === 'function' ? value.toDate() : null;
        if (!date || !Number.isFinite(date.getTime())) throw new Error('تعذر تحويل تاريخ إلى صيغة Firestore.');
        return { timestampValue: date.toISOString() };
    }

    function encodeValue(value, path, transforms, deletes) {
        if (value === null) return { nullValue: null };
        if (value === undefined) throw new Error('تحتوي البيانات على قيمة غير مدعومة.');
        var special = fieldValueInfo(value);
        if (special) {
            if (special.type === 'delete') {
                deletes.push(path);
                return null;
            }
            if (!path) throw new Error('لا يمكن استخدام تحويل Firestore على جذر المستند.');
            if (special.type === 'serverTimestamp') {
                transforms.push({ fieldPath: path, setToServerValue: 'REQUEST_TIME' });
            } else if (special.type === 'increment') {
                transforms.push({ fieldPath: path, increment: encodeValue(special.value, '', [], []) });
            } else {
                throw new Error('تحويل Firestore غير مدعوم.');
            }
            return null;
        }
        if (typeof value === 'string') return { stringValue: value };
        if (typeof value === 'boolean') return { booleanValue: value };
        if (typeof value === 'number') {
            if (!Number.isFinite(value)) throw new Error('لا يمكن حفظ رقم غير محدود في Firestore.');
            return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
        }
        if (value instanceof Date || (value && typeof value.toDate === 'function')) return encodeTimestamp(value);
        if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
            var bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
            var binary = '';
            for (var index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
            return { bytesValue: global.btoa(binary) };
        }
        if (Array.isArray(value)) {
            return {
                arrayValue: {
                    values: value.map(function (entry) {
                        if (fieldValueInfo(entry)) throw new Error('لا يمكن استخدام تحويل Firestore داخل قائمة.');
                        return encodeValue(entry, '', transforms, deletes);
                    })
                }
            };
        }
        if (isPlainObject(value)) {
            return { mapValue: { fields: encodeFields(value, path, transforms, deletes) } };
        }
        if (value && Number.isFinite(value.latitude) && Number.isFinite(value.longitude)) {
            return { geoPointValue: { latitude: value.latitude, longitude: value.longitude } };
        }
        if (value && typeof value.path === 'string' && value.firestore) {
            return { referenceValue: resourceName(value) };
        }
        throw new Error('تحتوي البيانات على نوع لا يمكن إرساله إلى Firestore.');
    }

    function escapeFieldSegment(segment) {
        var value = String(segment);
        if (/^[A-Za-z_][A-Za-z_0-9]*$/.test(value)) return value;
        return '`' + value.replace(/\\/g, '\\\\').replace(/`/g, '\\`') + '`';
    }

    function fieldPath(segments) {
        return segments.map(escapeFieldSegment).join('.');
    }

    function encodeFields(data, parentPath, transforms, deletes) {
        var fields = {};
        Object.keys(data || {}).forEach(function (key) {
            if (data[key] === undefined) return;
            var path = parentPath ? parentPath + '.' + escapeFieldSegment(key) : escapeFieldSegment(key);
            var value = encodeValue(data[key], path, transforms, deletes);
            if (value !== null) fields[key] = value;
        });
        return fields;
    }

    function collectMergePaths(data, parentSegments, paths) {
        Object.keys(data || {}).forEach(function (key) {
            if (data[key] === undefined) return;
            var segments = parentSegments.concat([key]);
            var special = fieldValueInfo(data[key]);
            if (special) {
                if (special.type === 'delete') paths.push(fieldPath(segments));
                return;
            }
            if (isPlainObject(data[key]) && Object.keys(data[key]).length) {
                collectMergePaths(data[key], segments, paths);
                return;
            }
            paths.push(fieldPath(segments));
        });
    }

    function resourceName(reference) {
        var raw = reference && reference[RAW_REFERENCE] ? reference[RAW_REFERENCE] : reference;
        if (!raw || typeof raw.path !== 'string') throw new Error('مرجع مستند Firestore غير صالح.');
        return 'projects/' + global.firebaseProjectId + '/databases/(default)/documents/' + raw.path;
    }

    function unwrap(reference) {
        return reference && reference[RAW_REFERENCE] ? reference[RAW_REFERENCE] : reference;
    }

    function restWrite(reference, operation, args) {
        var name = resourceName(reference);
        if (operation === 'delete') return { delete: name };

        var data;
        var options = {};
        if (operation === 'update') {
            data = args[0];
        } else {
            data = args[0];
            options = args[1] || {};
        }
        if (!isPlainObject(data)) throw new Error('بيانات الكتابة إلى Firestore غير صالحة.');

        var transforms = [];
        var deletes = [];
        var fields = encodeFields(data, '', transforms, deletes);
        var write = { update: { name: name, fields: fields } };
        var maskPaths = [];

        if (operation === 'update') {
            Object.keys(data).forEach(function (key) {
                if (data[key] === undefined) return;
                var special = fieldValueInfo(data[key]);
                if (!special || special.type === 'delete') {
                    maskPaths.push(key.split('.').map(escapeFieldSegment).join('.'));
                }
            });
            maskPaths = maskPaths.concat(deletes);
            write.currentDocument = { exists: true };
        } else if (options.mergeFields) {
            maskPaths = options.mergeFields.map(function (entry) {
                return typeof entry === 'string' ? entry.split('.').map(escapeFieldSegment).join('.') : String(entry);
            });
            maskPaths = maskPaths.concat(deletes);
        } else if (options.merge === true) {
            collectMergePaths(data, [], maskPaths);
        } else if (deletes.length) {
            throw new Error('لا يمكن حذف حقول عند استبدال المستند بالكامل.');
        }

        if (maskPaths.length) write.updateMask = { fieldPaths: Array.from(new Set(maskPaths)) };
        if (transforms.length) write.updateTransforms = transforms;
        return write;
    }

    function toFirebaseValue(value, fieldValue) {
        var special = fieldValueInfo(value);
        if (special) {
            if (special.type === 'serverTimestamp') return fieldValue.serverTimestamp();
            if (special.type === 'increment') return fieldValue.increment(special.value);
            if (special.type === 'delete') return fieldValue.delete();
        }
        if (Array.isArray(value)) return value.map(function (entry) { return toFirebaseValue(entry, fieldValue); });
        if (isPlainObject(value)) {
            var result = {};
            Object.keys(value).forEach(function (key) {
                result[key] = toFirebaseValue(value[key], fieldValue);
            });
            return result;
        }
        return value;
    }

    function create(options) {
        var projectId = options.projectId;
        var auth = options.auth;
        var onOffline = options.onOffline || function () {};
        var onOnline = options.onOnline || function () {};
        var canWrite = options.canWrite || function () { return true; };
        var fieldValue = options.fieldValue;
        var endpoint = 'https://firestore.googleapis.com/v1/projects/' + encodeURIComponent(projectId) +
            '/databases/(default)/documents:commit';

        function offlineError(message) {
            var error = new Error(message || 'انقطع الاتصال بالإنترنت؛ لم يتم إرسال التغيير.');
            error.code = 'offline/unavailable';
            onOffline(error);
            return error;
        }

        function requireOnline() {
            if (global.navigator && global.navigator.onLine === false) {
                throw offlineError('انقطع الاتصال بالإنترنت؛ لم يتم إرسال التغيير.');
            }
            if (!canWrite()) {
                throw offlineError('تعذر التحقق من الاتصال أو صلاحية الحساب؛ لم يتم إرسال التغيير.');
            }
        }

        function syncCollectionForPath(pathValue) {
            var pathParts = String(pathValue || '').split('/');
            if (pathParts[0] !== 'users' || !pathParts[1]) return null;
            if (pathParts.length === 2) return { uid: pathParts[1], collection: 'profile' };
            if (pathParts[2] === 'stats' && pathParts[3] === '_sync') return null;
            return { uid: pathParts[1], collection: pathParts[2] };
        }

        function syncCollectionForWrite(write) {
            var resource = write && write.update ? write.update.name : write && write.delete;
            var documentsPrefix = '/documents/';
            var pathIndex = typeof resource === 'string' ? resource.indexOf(documentsPrefix) : -1;
            return pathIndex === -1 ? null : syncCollectionForPath(resource.slice(pathIndex + documentsPrefix.length));
        }

        function addSyncRevisionWrite(writes) {
            var uid = '';
            var collections = Object.create(null);
            writes.forEach(function (write) {
                var syncCollection = syncCollectionForWrite(write);
                if (!syncCollection) return;
                if (uid && uid !== syncCollection.uid) {
                    throw new Error('لا يمكن تنفيذ دفعة تغيّر بيانات أكثر من حساب.');
                }
                uid = syncCollection.uid;
                collections[syncCollection.collection] = true;
            });
            var syncCollections = Object.keys(collections).sort();
            if (!syncCollections.length) return { writes: writes, syncCollections: syncCollections };

            var revisionData = {};
            syncCollections.forEach(function (collection) {
                revisionData['revision_' + collection] = transform('increment', 1);
            });
            var markerReference = { path: 'users/' + uid + '/stats/_sync' };
            return {
                writes: writes.concat([restWrite(markerReference, 'set', [revisionData, { merge: true }])]),
                syncCollections: syncCollections
            };
        }

        async function commit(writes) {
            if (!writes.length) return [];
            requireOnline();
            var preparedWrites = addSyncRevisionWrite(writes);
            var user = auth && auth.currentUser;
            if (!user || typeof user.getIdToken !== 'function') {
                throw new Error('انتهت جلسة الدخول؛ سجّل الدخول مجددًا قبل الحفظ.');
            }
            var token;
            try {
                token = await user.getIdToken();
            } catch (error) {
                if (global.navigator && global.navigator.onLine === false) {
                    throw offlineError('انقطع الاتصال بالإنترنت؛ لم يتم إرسال التغيير.');
                }
                throw error;
            }
            requireOnline();
            var response;
            try {
                response = await global.fetch(endpoint, {
                    method: 'POST',
                    cache: 'no-store',
                    credentials: 'omit',
                    headers: {
                        'Authorization': 'Bearer ' + token,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ writes: preparedWrites.writes })
                });
            } catch (error) {
                if (global.navigator && global.navigator.onLine === false) {
                    var uncertainError = new Error('انقطع الاتصال أثناء إرسال التغيير؛ لم يتم تأكيد نتيجته. افحص السجل قبل إعادة المحاولة.');
                    uncertainError.code = 'network/commit-unknown';
                    onOffline(uncertainError);
                    throw uncertainError;
                }
                error.message = 'تعذر تأكيد الحفظ بسبب مشكلة اتصال. تحقق من السجل قبل إعادة المحاولة.';
                error.code = 'network/commit-unknown';
                onOffline(error);
                throw error;
            }
            var payload;
            try {
                payload = await response.json();
            } catch (error) {
                var invalidResponse = new Error('تعذر التحقق من نتيجة الحفظ من الخادم.');
                invalidResponse.code = 'firestore/invalid-response';
                onOffline(invalidResponse);
                throw invalidResponse;
            }
            if (!response.ok) {
                var serverError = new Error(payload.error && payload.error.message || 'رفض الخادم حفظ التغيير.');
                serverError.code = payload.error && payload.error.status || 'firestore/write-failed';
                if (serverError.code === 'UNAVAILABLE' || serverError.code === 'DEADLINE_EXCEEDED') {
                    onOffline(serverError);
                }
                throw serverError;
            }
            if (!payload || !Array.isArray(payload.writeResults) || payload.writeResults.length !== preparedWrites.writes.length) {
                var incompleteResponse = new Error('لم يؤكد الخادم حفظ جميع التغييرات.');
                incompleteResponse.code = 'firestore/incomplete-response';
                onOffline(incompleteResponse);
                throw incompleteResponse;
            }
            onOnline({ syncCollections: preparedWrites.syncCollections });
            return payload.writeResults;
        }

        function write(reference, operation, args) {
            try {
                requireOnline();
                return commit([restWrite(reference, operation, args)]);
            } catch (error) {
                return Promise.reject(error);
            }
        }

        function wrapDocument(reference) {
            if (typeof Proxy !== 'function') throw new Error('يتطلب وضع الحفظ المتصل متصفحًا حديثًا.');
            return new Proxy(reference, {
                get: function (target, property) {
                    if (property === RAW_REFERENCE) return target;
                    if (property === 'set' || property === 'update' || property === 'delete') {
                        return function () { return write(target, property, Array.prototype.slice.call(arguments)); };
                    }
                    if (property === 'collection') {
                        return function () { return wrapCollection(target.collection.apply(target, arguments)); };
                    }
                    var value = target[property];
                    if (typeof value !== 'function') return value;
                    return function () {
                        var result = value.apply(target, arguments);
                        return result;
                    };
                }
            });
        }

        function wrapCollection(reference) {
            if (typeof Proxy !== 'function') throw new Error('يتطلب وضع الحفظ المتصل متصفحًا حديثًا.');
            return new Proxy(reference, {
                get: function (target, property) {
                    if (property === RAW_REFERENCE) return target;
                    if (property === 'doc') {
                        return function () { return wrapDocument(target.doc.apply(target, arguments)); };
                    }
                    if (property === 'add') {
                        return async function (data) {
                            var documentReference = target.doc();
                            await write(documentReference, 'set', [data]);
                            return wrapDocument(documentReference);
                        };
                    }
                    var value = target[property];
                    if (typeof value !== 'function') return value;
                    return function () {
                        return value.apply(target, arguments);
                    };
                }
            });
        }

        function makeBatch(firestore) {
            var writes = [];
            var committed = false;
            var batch = {
                set: function (reference, data, setOptions) {
                    if (committed) throw new Error('لا يمكن تعديل دفعة تم إرسالها.');
                    writes.push(restWrite(unwrap(reference), 'set', [data, setOptions]));
                    return batch;
                },
                update: function (reference, data) {
                    if (committed) throw new Error('لا يمكن تعديل دفعة تم إرسالها.');
                    writes.push(restWrite(unwrap(reference), 'update', [data]));
                    return batch;
                },
                delete: function (reference) {
                    if (committed) throw new Error('لا يمكن تعديل دفعة تم إرسالها.');
                    writes.push(restWrite(unwrap(reference), 'delete', []));
                    return batch;
                },
                commit: function () {
                    if (committed) return Promise.reject(new Error('تم إرسال هذه الدفعة مسبقًا.'));
                    committed = true;
                    return commit(writes);
                }
            };
            return batch;
        }

        function runTransaction(firestore, callback, transactionOptions) {
            try {
                requireOnline();
            } catch (error) {
                return Promise.reject(error);
            }
            var committedSyncCollections = [];
            return firestore.runTransaction(function (nativeTransaction) {
                var syncCollections = Object.create(null);
                var syncUid = '';
                function recordSyncCollection(reference) {
                    var rawReference = unwrap(reference);
                    var syncCollection = syncCollectionForPath(rawReference && rawReference.path);
                    if (!syncCollection) return;
                    if (syncUid && syncUid !== syncCollection.uid) {
                        throw new Error('لا يمكن تنفيذ معاملة تغيّر بيانات أكثر من حساب.');
                    }
                    syncUid = syncCollection.uid;
                    syncCollections[syncCollection.collection] = true;
                }
                var transaction = {
                    get: function (reference) {
                        return nativeTransaction.get(unwrap(reference));
                    },
                    set: function (reference, data, setOptions) {
                        recordSyncCollection(reference);
                        nativeTransaction.set(unwrap(reference), toFirebaseValue(data, fieldValue), setOptions);
                        return transaction;
                    },
                    update: function (reference, data) {
                        recordSyncCollection(reference);
                        nativeTransaction.update(unwrap(reference), toFirebaseValue(data, fieldValue));
                        return transaction;
                    },
                    delete: function (reference) {
                        recordSyncCollection(reference);
                        nativeTransaction.delete(unwrap(reference));
                        return transaction;
                    }
                };
                return Promise.resolve(callback(transaction)).then(function (result) {
                    committedSyncCollections = Object.keys(syncCollections).sort();
                    if (committedSyncCollections.length) {
                        var revisionData = {};
                        committedSyncCollections.forEach(function (collection) {
                            revisionData['revision_' + collection] = fieldValue.increment(1);
                        });
                        var markerReference = firestore.collection('users').doc(syncUid).collection('stats').doc('_sync');
                        nativeTransaction.set(markerReference, toFirebaseValue(revisionData, fieldValue), { merge: true });
                    }
                    return result;
                });
            }, transactionOptions).then(function (result) {
                if (committedSyncCollections.length) onOnline({ syncCollections: committedSyncCollections });
                return result;
            }).catch(function (error) {
                if (error && (error.code === 'unavailable' || error.code === 'deadline-exceeded')) {
                    var transactionError = new Error('تعذر تأكيد نتيجة التغيير؛ افحص السجل قبل إعادة المحاولة.');
                    transactionError.code = 'network/commit-unknown';
                    onOffline(transactionError);
                    throw transactionError;
                }
                throw error;
            });
        }

        return {
            fieldValue: {
                serverTimestamp: function () { return transform('serverTimestamp'); },
                increment: function (value) { return transform('increment', value); },
                delete: function () { return transform('delete'); }
            },
            isFieldTransform: function (value) { return Boolean(fieldValueInfo(value)); },
            wrapCollection: wrapCollection,
            batch: makeBatch,
            runTransaction: runTransaction,
            commit: commit,
            requireOnline: requireOnline
        };
    }

    global.IdaraFirestoreOnlineWrites = {
        create: create,
        isFieldTransform: function (value) { return Boolean(fieldValueInfo(value)); }
    };
}(window));
