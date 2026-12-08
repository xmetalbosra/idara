(function (global) {
    'use strict';

    var pendingPrefix = 'account:local-image-pending:';
    var cleanupGraceMs = 7 * 24 * 60 * 60 * 1000;
    var cleanupCheckIntervalMs = 30 * 24 * 60 * 60 * 1000;

    function markerKey(localId) {
        return pendingPrefix + encodeURIComponent(String(localId));
    }

    function createToken(cryptoObject) {
        if (cryptoObject && typeof cryptoObject.randomUUID === 'function') {
            return cryptoObject.randomUUID();
        }
        return String(Date.now()) + '-' + Math.random().toString(36).slice(2);
    }

    async function idForBlob(blob, cryptoObject) {
        if (!blob || typeof blob.size !== 'number') {
            throw new TypeError('تعذر إنشاء معرف للصورة المحلية.');
        }
        var cryptoApi = cryptoObject || global.crypto;
        if (cryptoApi && cryptoApi.subtle && typeof global.TextEncoder === 'function' &&
            typeof blob.arrayBuffer === 'function') {
            var source = new Uint8Array(await blob.arrayBuffer());
            var typeBytes = new global.TextEncoder().encode(String(blob.type || '') + '\0');
            var input = new Uint8Array(typeBytes.length + source.length);
            input.set(typeBytes);
            input.set(source, typeBytes.length);
            var digest = new Uint8Array(await cryptoApi.subtle.digest('SHA-256', input));
            var hex = Array.prototype.map.call(digest, function (byte) {
                return byte.toString(16).padStart(2, '0');
            }).join('');
            return 'sha256-' + hex;
        }
        return 'local-' + createToken(cryptoApi);
    }

    function create(adapter, options) {
        if (!adapter || typeof adapter.getState !== 'function' ||
            typeof adapter.setState !== 'function' ||
            typeof adapter.listStateKeys !== 'function' || typeof adapter.saveBlob !== 'function' ||
            typeof adapter.findReferences !== 'function' ||
            typeof adapter.finishSweep !== 'function') {
            throw new TypeError('إعدادات دورة حياة الصور المحلية غير مكتملة.');
        }
        var settings = options || {};
        var now = typeof settings.now === 'function' ? settings.now : Date.now;
        var graceMs = Number.isFinite(settings.graceMs) && settings.graceMs >= 0
            ? settings.graceMs
            : cleanupGraceMs;
        var checkIntervalMs = Number.isFinite(settings.checkIntervalMs) && settings.checkIntervalMs >= 0
            ? settings.checkIntervalMs
            : cleanupCheckIntervalMs;
        var cryptoObject = settings.crypto || global.crypto;

        async function stage(uid, localId, blob) {
            var id = String(localId || '');
            if (!id) throw new TypeError('معرف الصورة المحلية مطلوب.');
            var timestamp = now();
            var marker = {
                localId: id,
                phase: 'staged',
                createdAt: timestamp,
                checkedAt: 0,
                token: createToken(cryptoObject)
            };
            await adapter.setState(uid, markerKey(id), marker);
            await adapter.saveBlob(uid, id, blob);
            return marker.token;
        }

        async function commit(uid, localId, token) {
            if (!token) return false;
            return adapter.finishSweep(uid, markerKey(localId), token, null, null);
        }

        async function retire(uid, images, retainedImages) {
            var retained = new Set((retainedImages || []).map(function (image) {
                return image && image.local === true ? String(image.localId || '') : '';
            }).filter(Boolean));
            var ids = new Set();
            (images || []).forEach(function (image) {
                if (image && image.local === true && image.localId) {
                    var id = String(image.localId);
                    if (!retained.has(id)) ids.add(id);
                }
            });
            for (var id of ids) {
                var timestamp = now();
                await adapter.setState(uid, markerKey(id), {
                    localId: id,
                    phase: 'retired',
                    createdAt: timestamp,
                    checkedAt: 0,
                    token: createToken(cryptoObject)
                });
            }
        }

        async function sweep(uid) {
            var keys = await adapter.listStateKeys(uid, pendingPrefix);
            var markers = await Promise.all(keys.map(async function (key) {
                return { key: key, marker: await adapter.getState(uid, key) };
            }));
            var timestamp = now();
            var candidates = markers.filter(function (entry) {
                var marker = entry.marker;
                return marker && marker.localId && marker.token &&
                    (marker.phase === 'staged' || marker.phase === 'retired') &&
                    Number.isFinite(marker.createdAt) && timestamp - marker.createdAt >= graceMs &&
                    (!Number.isFinite(marker.checkedAt) || timestamp - marker.checkedAt >= checkIntervalMs);
            });
            if (!candidates.length) return 0;

            var ids = candidates.map(function (entry) { return String(entry.marker.localId); });
            var referenced = await adapter.findReferences(uid, ids);
            var referenceSet = referenced instanceof Set ? referenced : new Set(referenced || []);
            var finalized = 0;
            for (var entry of candidates) {
                var marker = entry.marker;
                var id = String(marker.localId);
                var nextMarker = null;
                var blobKey = null;
                if (referenceSet.has(id)) {
                    if (marker.phase === 'retired') {
                        nextMarker = Object.assign({}, marker, { checkedAt: timestamp });
                    }
                } else {
                    blobKey = adapter.blobKey(id);
                }
                if (await adapter.finishSweep(uid, entry.key, marker.token, blobKey, nextMarker)) {
                    finalized += 1;
                }
            }
            return finalized;
        }

        return {
            stage: stage,
            commit: commit,
            retire: retire,
            sweep: sweep,
            markerKey: markerKey
        };
    }

    global.XMetalLocalImageLifecycle = {
        create: create,
        idForBlob: idForBlob,
        pendingPrefix: pendingPrefix
    };
})(window);
