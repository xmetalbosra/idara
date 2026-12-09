/* Standalone mobile admin sales surface. */
(function () {
    'use strict';

    var firebaseAuth = window.firebaseAuth || null;
    var auth = firebaseAuth;
    var offlineGuestUser = null;
    var OFFLINE_GUEST_UID_KEY = 'idaraOfflineGuestUid:' + String(window.firebaseProjectId || 'idara');
    var OFFLINE_GUEST_CREATED_AT_KEY = 'idaraOfflineGuestCreatedAt:' + String(window.firebaseProjectId || 'idara');
    var pendingSyncRevisionIncrements = Object.create(null);
    var syncVersions = Object.create(null);
    var syncMetadataInitialized = false;
    var syncVersionWriteGeneration = Object.create(null);
    var lastSyncVersionCheckAt = 0;
    var syncVersionCheckGeneration = 0;
    var syncVersionCheckInFlight = false;
    var lastAccountAccessCheckAt = 0;
    var SYNC_VERSION_CHECK_INTERVAL = 5 * 60 * 1000;
    var ACCOUNT_ACCESS_CHECK_INTERVAL = 10 * 60 * 1000;
    function activeDatabase() {
        var user = auth && auth.currentUser;
        if (!user || !user.uid) throw new Error('يلزم تسجيل الدخول قبل الوصول إلى بيانات الحساب.');
        if (user.isAnonymous) {
            if (!window.XMetalGuestLocalStore) throw new Error('طبقة التخزين المحلي للحساب التجريبي غير متاحة.');
            return window.XMetalGuestLocalStore.forUser(user.uid);
        }
        if (typeof window.getFirebaseDb !== 'function') throw new Error('خدمة Firestore غير متاحة.');
        return window.getFirebaseDb();
    }
    var onlineFirestoreWrites = window.IdaraFirestoreOnlineWrites.create({
        projectId: window.firebaseProjectId,
        auth: auth,
        fieldValue: window.firebase && window.firebase.firestore ? window.firebase.firestore.FieldValue : null,
        canWrite: function () { return !offlineReadOnlyMode; },
        onOffline: function (error) {
            window.dispatchEvent(new CustomEvent('idara:offline-write-blocked', { detail: { message: error.message } }));
        },
        onOnline: function (detail) {
            detail = detail || {};
            (detail.syncCollections || []).forEach(function (collection) {
                pendingSyncRevisionIncrements[collection] = (pendingSyncRevisionIncrements[collection] || 0) + 1;
                syncVersionWriteGeneration[collection] = (syncVersionWriteGeneration[collection] || 0) + 1;
            });
            window.dispatchEvent(new CustomEvent('idara:online-write-confirmed'));
        }
    });
    var db = {
        collection: function (name) {
            var database = activeDatabase();
            var collection = database.collection(name);
            return isGuestTrialUser() ? collection : onlineFirestoreWrites.wrapCollection(collection);
        },
        runTransaction: function (callback, options) {
            var database = activeDatabase();
            return isGuestTrialUser()
                ? database.runTransaction(callback, options)
                : onlineFirestoreWrites.runTransaction(database, callback, options);
        },
        batch: function () {
            var database = activeDatabase();
            return isGuestTrialUser() ? database.batch() : onlineFirestoreWrites.batch(database);
        }
    };
    window.xmetalDatabase = db;
    var SOURCE = 'mob-admin';
    var accountProfile = { uid: '', displayName: '', phoneNumber: '' };
    var pendingRegistrationProfile = null;
    var pendingRegistrationProfileWrite = null;
    var pendingRegistrationProfileWarningUid = '';
    var pendingRegistrationProfilePreActivationWarningUid = '';
    var accountCompanyProfile = { name: '', offerings: '', details: '', address: '', contacts: [], socialLinks: [] };
    var COMPANY_SOCIAL_PLATFORMS = [
        { id: 'facebook', name: 'فيسبوك', icon: 'fa-facebook-f' },
        { id: 'whatsapp', name: 'واتساب', icon: 'fa-whatsapp' },
        { id: 'telegram', name: 'تيليجرام', icon: 'fa-telegram' },
        { id: 'instagram', name: 'انستجرام', icon: 'fa-instagram' }
    ];
    var accountCompanyProfileDirty = false;
    var accountProfileLoadError = '';
    var STORAGE_PREFIX = 'xmetalMobAdmin:' + window.firebaseProjectId + ':';
    var MOBILE_THEME_KEY = 'xmetalMobAdminTheme:' + window.firebaseProjectId;
    var OFFLINE_ACCESS_KEY = 'offline-access-v1';
    var OFFLINE_ACCESS_MAX_AGE = 7 * 24 * 60 * 60 * 1000;
    var themePreference = ['system', 'light', 'dark'].indexOf(document.documentElement.dataset.themePreference) !== -1
        ? document.documentElement.dataset.themePreference
        : 'system';
    var systemThemeMediaQuery = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    var purchaseOrderHelpers = window.IdaraPurchaseOrderHelpers;
    var currentTheme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    var items = [];
    var purchaseOrderId = '';
    var purchaseOrderSerialNumber = null;
    var purchaseOrderSerialBase = 0;
    var purchaseOrderLegacyOrderCount = 0;
    var purchaseOrderLegacyHistoryOffset = 0;
    var purchaseOrderCreatedAt = 0;
    var purchaseOrderLines = [];
    var purchaseOrderExpandedLines = Object.create(null);
    var purchaseOrderHistory = [];
    var purchaseOrderProductSortMode = 'stock-asc';
    var purchaseOrderSupplierName = '';
    var purchaseOrderNote = '';
    var purchaseOrderCurrencyMode = 'primary';
    var purchaseOrderExchangeRate = null;
    var purchaseOrderSecondaryCurrencyName = '';
    var purchaseOrderDirty = false;
    var purchaseOrderIsNew = false;
    var purchaseOrderStarting = false;
    var purchaseOrderSaving = false;
    var purchaseOrderExporting = false;
    var purchaseOrderPreviewRevision = 0;
    var purchaseOrderPreviewOrder = null;
    var purchaseOrderPreviewPrepared = null;
    var purchaseOrderPreviewReturnFocus = null;
    var purchaseOrderHistoryGeneration = 0;
    var purchaseOrderAccountGeneration = 0;
    var purchaseOrderHistoryLastDoc = null;
    var purchaseOrderHistoryHasMore = true;
    var purchaseOrderHistoryLoading = false;
    var purchaseOrderHistoryUid = '';
    var categories = [];
    var categoriesLoaded = false;
    var categoriesEnabled = false;
    var productsLoaded = false;
    var activeProductCategoryId = '';
    var sales = [];
    var inventoryMonthReports = Object.create(null);
    var inventoryArchiveMonthKeys = [];
    var DEFAULT_CURRENCY = {
        secondaryCurrencyEnabled: false,
        secondaryCurrencyName: 'ل.س',
        secondaryCurrencySymbol: 'ل.س',
        exchangeRate: null,
        defaultPurchaseCurrency: 'primary',
        defaultSaleCurrency: 'primary',
        defaultPriceDisplayCurrency: 'primary',
        secondSalePriceEnabled: false,
        secondSalePriceName: 'سعر خاص',
        secondSalePriceMode: 'manual',
        secondSalePricePercent: null
    };
    var currency = Object.assign({}, DEFAULT_CURRENCY);
    var pendingCurrencySettingsAction = null;
    var selectedItem = null;
    var editingSale = null;
    var editingInvoice = null;
    var invoiceDraftLines = [];
    var invoiceExpandedLines = Object.create(null);
    var invoiceProductPriceModes = Object.create(null);
    var invoiceDraftNumber = null;
    var invoiceNumberReserved = false;
    var imageExportSequence = 0;
    var invoiceDraftTimestamp = 0;
    var invoicePreviewRevision = 0;
    var invoicePreviewExportInvoice = null;
    var invoicePreviewReturnFocus = null;
    var invoiceDiscountMode = null;
    var invoiceDiscountEdited = false;
    var invoiceDiscountCurrencyMode = 'primary';
    var invoiceCurrencyMode = 'primary';
    var invoiceDisplayCurrency = 'primary';
    var activeSaleMode = null;
    var toastTimer = null;
    var inventorySort = 'alphabetical';
    var productFilter = 'available';
    var dataLoaded = false;
    var dataLoadPromise = null;
    var dataLoadGeneration = 0;
    var listenersStarted = false;
    var lastSyncAt = 0;
    var lastCacheSavedAt = 0;
    var offlineReadOnlyMode = false;
    var productElements = new Map();
    var CACHE_KEY = '';
    var UI_STATE_KEY = '';
    var storageScopeUid = '';
    var liveListenerUnsubscribers = [];
    var pendingUiState = null;
    var uiStateRestored = false;
    var uiStateSaveTimer = null;
    var installPrompt = null;
    var salesHistoryLastDoc = null;
    var salesHistoryHasMore = false;
    var salesHistoryLoading = false;
    var salesHistoryLoaded = false;
    var salesHistoryOffline = false;
    var salesHistoryStale = true;
    var salesHistoryExpandedDays = Object.create(null);
    var salesInvoiceDetailsCache = Object.create(null);
    var SALES_PAGE_SIZE = 25;
    var SALES_DAYS_PER_BATCH = 3;
    var operationsLogLastDoc = null;
    var operationsLogHasMore = true;
    var operationsLogSummaries = Object.create(null);
    var operationsLogLoading = false;
    var operationsLogClearing = false;
    var purchaseInvoiceLastDoc = null;
    var purchaseInvoiceHasMore = true;
    var purchaseInvoiceSummaries = Object.create(null);
    var purchaseInvoiceLoading = false;
    var purchaseInvoiceMigrationPromise = null;
    var purchaseInvoiceMigrationUid = '';
    var activeRecordsTab = 'sales';
    var dailyProfitVerificationMismatch = false;
    var dailyProfitVerificationData = null;
    var salePriceManuallyEdited = false;
    var saleDefaultPrice = null;
    var saleDefaultPricePrimary = null;
    var helpers = window.XMetalMobileSalesHelpers || {};
    var userBackupHelpers = window.XMetalUserBackup;
    var backupImportCandidate = null;
    var backupReminderShownUid = '';
    var BACKUP_REMINDER_KEY = 'backup-reminders-v1';
    var BACKUP_MAX_FILE_BYTES = 100 * 1024 * 1024;
    var BACKUP_BATCH_SIZE = 400;
    var managedCategoryId = '';
    var managedCategorySelection = new Set();
    var newCategoryProductSelection = new Set();
    var bulkProductDrafts = [];
    var bulkProductExpandedDrafts = Object.create(null);
    var bulkRegisteredProductSortMode = 'name-asc';
    var bulkProductDraftSequence = 0;
    var bulkInvoiceReferenceImages = [];
    var bulkInvoiceReferenceSequence = 0;
    var MAX_BULK_PRODUCTS = 496;

    var $ = function (id) { return document.getElementById(id); };
    var modalReturnFocus = Object.create(null);

    function standardizeModalDialog(dialog) {
        if (!dialog || dialog.dataset.standardizedModalHeader === 'true') return;
        var titleId = dialog.getAttribute('aria-labelledby');
        var title = titleId && dialog.querySelector('[id="' + titleId.split(/\s+/)[0] + '"]');
        if (!title) return;
        title.setAttribute('tabindex', '-1');

        var closeButton = dialog.querySelector('.close-button, .balance-verification-close, .location-edit-close, .product-location-close, .product-image-modal-close');
        if (!closeButton && dialog.tagName.toLowerCase() === 'dialog') {
            closeButton = document.createElement('button');
            closeButton.type = 'button';
            closeButton.className = 'close-button';
            closeButton.setAttribute('aria-label', 'إغلاق');
            closeButton.addEventListener('click', function () {
                pendingCurrencySettingsAction = null;
                dialog.close();
            });
        }
        if (!closeButton) return;

        var header = document.createElement('header');
        header.className = 'modal-dialog-header';
        var titleGroup = document.createElement('div');
        titleGroup.className = 'modal-dialog-title-group';
        var titleParent = title.parentElement;
        var headerRegion = title.closest('.privacy-modal-header, .invoice-preview-heading, .balance-verification-heading, .records-modal-header');
        var titleAction = null;
        title.classList.add('modal-dialog-title');

        Array.from(titleParent.children).forEach(function (element) {
            if (element === title || element === closeButton) return;
            if (element.classList.contains('eyebrow') ||
                (headerRegion && (headerRegion.classList.contains('privacy-modal-header') || headerRegion.classList.contains('invoice-preview-heading')) && element.tagName === 'P')) {
                titleGroup.appendChild(element);
            } else if (element.matches('[data-modal-title-action]') ||
                (headerRegion && headerRegion.classList.contains('balance-verification-heading') && element.tagName === 'BUTTON')) {
                titleAction = element;
            }
        });

        if (headerRegion && headerRegion.classList.contains('privacy-modal-header')) {
            var privacyIcon = headerRegion.querySelector('.privacy-modal-icon');
            if (privacyIcon) privacyIcon.remove();
        }
        titleGroup.insertBefore(title, titleGroup.firstChild);
        if (titleAction) {
            titleGroup.classList.add('has-heading-action');
            titleGroup.appendChild(titleAction);
        }
        header.insertBefore(titleGroup, header.firstChild);

        var imageAction = dialog.querySelector('.product-image-replace');
        if (imageAction) {
            imageAction.classList.add('modal-header-action');
            header.appendChild(imageAction);
        }
        closeButton.classList.add('modal-standard-close');
        header.appendChild(closeButton);
        dialog.insertBefore(header, dialog.firstChild);
        dialog.classList.add('standardized-modal-window');

        var emptyParent = titleParent;
        while (emptyParent !== dialog && emptyParent.childElementCount === 0 && !emptyParent.textContent.trim()) {
            var nextParent = emptyParent.parentElement;
            emptyParent.remove();
            emptyParent = nextParent;
        }
        dialog.dataset.standardizedModalHeader = 'true';
    }

    document.querySelectorAll('[role="dialog"][aria-labelledby], dialog[aria-labelledby]').forEach(standardizeModalDialog);

    function focusWithoutKeyboard(element) {
        if (!element || !element.isConnected || element.disabled ||
            element.matches('input, select, textarea') || element.isContentEditable) return false;
        element.focus();
        return true;
    }

    function userCollection(name) {
        var user = auth && auth.currentUser;
        if (!db || !user || !user.uid) throw new Error('يجب تسجيل الدخول قبل الوصول إلى بيانات الحساب.');
        return db.collection('users').doc(user.uid).collection(name);
    }
    function itemFromDocument(id, data) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
        return Object.assign({}, data, { id: String(id) });
    }
    function normalizeCategoryData(id, data) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
        return Object.assign({}, data, { id: String(id) });
    }
    function isGuestTrialUser() {
        return Boolean(auth && auth.currentUser && auth.currentUser.isAnonymous);
    }
    function storedOfflineGuestUid() {
        try {
            return localStorage.getItem(OFFLINE_GUEST_UID_KEY) || '';
        } catch (error) {
            console.warn('Unable to read the local guest identity:', error);
            return '';
        }
    }
    function offlineGuestUid() {
        var storedUid = storedOfflineGuestUid();
        if (storedUid) return storedUid;
        return 'offline-guest-' + String(window.firebaseProjectId || 'idara');
    }
    function saveOfflineGuestUid(uid) {
        try {
            localStorage.setItem(OFFLINE_GUEST_UID_KEY, String(uid));
        } catch (error) {
            console.warn('Unable to save the local guest identity:', error);
        }
    }
    function storedOfflineGuestCreatedAt(uid) {
        try {
            var raw = localStorage.getItem(OFFLINE_GUEST_CREATED_AT_KEY);
            if (!raw) return null;
            var record = JSON.parse(raw);
            var createdAt = Number(record && record.createdAt);
            return record && record.uid === uid && Number.isFinite(createdAt) && createdAt > 0
                ? createdAt
                : null;
        } catch (error) {
            console.warn('Unable to read the local guest creation time:', error);
            return null;
        }
    }
    function saveOfflineGuestCreatedAt(uid, createdAt) {
        try {
            localStorage.setItem(OFFLINE_GUEST_CREATED_AT_KEY, JSON.stringify({
                uid: String(uid),
                createdAt: createdAt
            }));
        } catch (error) {
            console.warn('Unable to save the local guest creation time:', error);
        }
    }
    function clearOfflineGuestUid() {
        try {
            localStorage.removeItem(OFFLINE_GUEST_UID_KEY);
        } catch (error) {
            console.warn('Unable to clear the local guest identity:', error);
        }
    }
    function activateOfflineGuest(uid) {
        var userId = String(uid || offlineGuestUid());
        var wasStoredIdentity = storedOfflineGuestUid() === userId;
        var createdAt = storedOfflineGuestCreatedAt(userId);
        var requiresCreationTime = wasStoredIdentity && !createdAt;
        if (!createdAt && !requiresCreationTime) {
            createdAt = Date.now();
            saveOfflineGuestCreatedAt(userId, createdAt);
        }
        offlineGuestUser = {
            uid: userId,
            isAnonymous: true,
            displayName: 'ضيف تجريبي',
            email: null,
            metadata: createdAt ? { creationTime: new Date(createdAt).toISOString() } : {},
            requiresGuestCreationTime: requiresCreationTime
        };
        saveOfflineGuestUid(offlineGuestUser.uid);
        auth = {
            get currentUser() { return offlineGuestUser; },
            signOut: function () {
                clearOfflineGuestUid();
                offlineGuestUser = null;
                auth = firebaseAuth;
                return Promise.resolve().then(function () { return applyAuthState(null); });
            }
        };
        return offlineGuestUser;
    }
    function restoreOfflineGuestIfNeeded() {
        if (auth && auth.currentUser) return null;
        var storedUid = storedOfflineGuestUid();
        if (navigator.onLine !== false && firebaseAuth && storedUid.indexOf('offline-guest-') !== 0) return null;
        return activateOfflineGuest(storedUid || offlineGuestUid());
    }
    var databaseFieldValue = {
        serverTimestamp: function () {
            return isGuestTrialUser()
                ? window.XMetalGuestLocalStore.serverTimestamp()
                : onlineFirestoreWrites.fieldValue.serverTimestamp();
        },
        increment: function (value) {
            return isGuestTrialUser()
                ? window.XMetalGuestLocalStore.increment(value)
                : onlineFirestoreWrites.fieldValue.increment(value);
        },
        delete: function () {
            return isGuestTrialUser()
                ? window.XMetalGuestLocalStore.deleteField()
                : onlineFirestoreWrites.fieldValue.delete();
        }
    };
    window.xmetalDatabaseFieldValue = databaseFieldValue;
    async function createGuestSaleAndAdjustInventory(sale) {
        var saleRef = userCollection('sales').doc(sale.saleId);
        var itemRef = userCollection('items').doc(String(sale.itemId));
        var counterRef = saleCounterReference();
        return db.runTransaction(async function (transaction) {
            var snapshots = await Promise.all([
                transaction.get(itemRef),
                transaction.get(counterRef)
            ]);
            var itemSnapshot = snapshots[0];
            if (!itemSnapshot.exists) throw new Error('تعذر العثور على المنتج في المخزون.');
            var counterSnapshot = snapshots[1];
            var counterData = counterSnapshot.exists ? counterSnapshot.data() || {} : {};
            var currentCounter = counterSnapshot.exists ? Number(counterData.saleCounter) : 0;
            if (!Number.isSafeInteger(currentCounter) || currentCounter < 0) throw new Error('عداد أرقام المبيعات غير صالح.');
            var saleNumber = currentCounter + 1;
            if (!Number.isSafeInteger(saleNumber)) throw new Error('وصل عداد أرقام المبيعات إلى الحد الأقصى.');
            sale.saleNumber = formatSerialNumber('Sale', saleNumber);
            var item = itemSnapshot.data() || {};
            var stockBefore = Number(item.quantity) || 0;
            var quantity = Number(sale.quantity) || 0;
            if (quantity <= 0 || quantity > stockBefore) throw new Error('الكمية المتوفرة غير كافية.');
            var stockAfter = stockBefore - quantity;
            transaction.update(itemRef, { quantity: stockAfter, updatedAt: Date.now() });
            transaction.set(saleRef, sanitizeFirestoreData(sale));
            transaction.set(counterRef, {
                saleId: counterRef.id,
                type: 'sale-counter',
                source: SOURCE,
                timestamp: 0,
                saleCounter: saleNumber,
                updatedAt: Date.now()
            }, { merge: true });
            return {
                quantity: stockAfter,
                movement: {
                    itemId: String(sale.itemId),
                    itemName: item.name || 'منتج',
                    quantityChanged: Number((stockAfter - stockBefore).toFixed(6)),
                    stockBefore: stockBefore,
                    stockAfter: stockAfter
                }
            };
        });
    }
    async function createRegisteredSaleAndAdjustInventory(sale) {
        var saleRef = userCollection('sales').doc(sale.saleId);
        var itemRef = userCollection('items').doc(String(sale.itemId));
        var counterRef = saleCounterReference();
        return db.runTransaction(async function (transaction) {
            var snapshots = await Promise.all([
                transaction.get(itemRef),
                transaction.get(counterRef),
                transaction.get(saleRef)
            ]);
            var itemSnapshot = snapshots[0];
            var counterSnapshot = snapshots[1];
            if (snapshots[2].exists) throw new Error('معرّف عملية البيع مستخدم مسبقًا؛ لم تُحفظ العملية.');
            if (!itemSnapshot.exists) throw new Error('تعذر العثور على المنتج في المخزون.');
            var counterData = counterSnapshot.exists ? counterSnapshot.data() || {} : {};
            var currentCounter = counterSnapshot.exists ? Number(counterData.saleCounter) : 0;
            if (!Number.isSafeInteger(currentCounter) || currentCounter < 0) throw new Error('عداد أرقام المبيعات غير صالح.');
            var saleNumber = currentCounter + 1;
            if (!Number.isSafeInteger(saleNumber)) throw new Error('وصل عداد أرقام المبيعات إلى الحد الأقصى.');
            var item = itemSnapshot.data() || {};
            var stockBefore = Number(item.quantity) || 0;
            var quantity = Number(sale.quantity) || 0;
            if (quantity <= 0 || quantity > stockBefore) throw new Error('الكمية المتوفرة غير كافية.');
            var stockAfter = stockBefore - quantity;
            sale.saleNumber = formatSerialNumber('Sale', saleNumber);
            transaction.update(itemRef, { quantity: stockAfter, updatedAt: Date.now() });
            transaction.set(saleRef, sanitizeFirestoreData(sale));
            transaction.set(counterRef, {
                saleId: counterRef.id,
                type: 'sale-counter',
                source: SOURCE,
                timestamp: 0,
                saleCounter: saleNumber,
                updatedAt: Date.now()
            }, { merge: true });
            return {
                quantity: stockAfter,
                movement: {
                    itemId: String(sale.itemId),
                    itemName: item.name || 'منتج',
                    quantityChanged: Number((stockAfter - stockBefore).toFixed(6)),
                    stockBefore: stockBefore,
                    stockAfter: stockAfter
                }
            };
        });
    }

    async function updateRegisteredSaleAndAdjustInventory(updatedSale, quantityDifference) {
        var saleRef = userCollection('sales').doc(updatedSale.saleId);
        var itemRef = userCollection('items').doc(String(updatedSale.itemId));
        return db.runTransaction(async function (transaction) {
            var saleSnapshot = await transaction.get(saleRef);
            if (!saleSnapshot.exists || (saleSnapshot.data() || {}).status === 'cancelled') {
                throw new Error('لم تعد عملية البيع متاحة للتعديل.');
            }
            var itemSnapshot = null;
            if (quantityDifference !== 0) itemSnapshot = await transaction.get(itemRef);
            var result = { quantity: null, movement: null };
            if (itemSnapshot) {
                if (!itemSnapshot.exists) throw new Error('تعذر العثور على المنتج في المخزون.');
                var item = itemSnapshot.data() || {};
                var stockBefore = Number(item.quantity) || 0;
                var stockAfter = stockBefore - quantityDifference;
                if (stockAfter < 0) throw new Error('الكمية المتوفرة غير كافية.');
                transaction.update(itemRef, { quantity: stockAfter, updatedAt: Date.now() });
                result.quantity = stockAfter;
                result.movement = {
                    itemId: String(updatedSale.itemId),
                    itemName: item.name || 'منتج',
                    quantityChanged: Number((stockAfter - stockBefore).toFixed(6)),
                    stockBefore: stockBefore,
                    stockAfter: stockAfter
                };
            }
            transaction.set(saleRef, sanitizeFirestoreData(updatedSale));
            return result;
        });
    }
    function isCurrentAuthUser(uid) {
        return Boolean(auth && auth.currentUser && auth.currentUser.uid === uid);
    }
    function isCurrentDataLoad(uid, generation) {
        return generation === dataLoadGeneration && storageScopeUid === uid && isCurrentAuthUser(uid);
    }
    function setUserStorageScope(uid) {
        var nextUid = String(uid || '');
        if (storageScopeUid === nextUid) return;
        storageScopeUid = nextUid;
        var prefix = STORAGE_PREFIX + nextUid + ':';
        CACHE_KEY = nextUid ? prefix + 'cacheV1' : '';
        UI_STATE_KEY = nextUid ? CACHE_KEY + ':ui' : '';
        var currentUser = auth && auth.currentUser;
        var isGuestScope = Boolean(currentUser && currentUser.uid === nextUid && currentUser.isAnonymous);
        inventorySort = nextUid && !isGuestScope ? localStorage.getItem(prefix + 'inventorySort') || 'alphabetical' : 'alphabetical';
        pendingUiState = null;
        uiStateRestored = false;
    }
    function localStateKey(key, uid) {
        var currentUser = auth && auth.currentUser;
        var isGuestScope = Boolean(currentUser && currentUser.uid === uid && currentUser.isAnonymous);
        return (isGuestScope ? 'guest:' : 'account:') + key;
    }
    function lastAddedProductNameKey(uid) {
        return STORAGE_PREFIX + String(uid || '') + ':lastAddedProductNameV1';
    }
    function setLastAddedProductNotice(modal, name) {
        var notice = modal.querySelector('.location-edit-last-added');
        var productName = String(name || '').trim();
        if (!productName) {
            if (notice) notice.remove();
            return;
        }
        if (!notice) {
            var footer = modal.querySelector('.modal-save-footer.location-edit-save-footer');
            if (!footer) return;
            notice = document.createElement('p');
            notice.className = 'location-edit-last-added';
            notice.setAttribute('role', 'status');
            notice.setAttribute('aria-live', 'polite');
            footer.insertBefore(notice, footer.firstChild);
        }
        notice.replaceChildren();
        notice.appendChild(document.createTextNode('آخر منتج أُضيف: '));
        var nameElement = document.createElement('bdi');
        nameElement.dir = 'auto';
        nameElement.textContent = productName;
        notice.appendChild(nameElement);
    }
    function restoreLastAddedProductNotice(modal, fallbackName) {
        setLastAddedProductNotice(modal, fallbackName);
        var uid = storageScopeUid;
        if (!uid) {
            return;
        }
        var storedName = '';
        try {
            storedName = localStorage.getItem(lastAddedProductNameKey(uid)) || '';
        } catch (error) {
            console.error('Unable to read the locally saved last-added product name:', error);
            setLastAddedProductNotice(modal, fallbackName);
            if (fallbackName) notify('تم حفظ المنتج، لكن تعذر استعادة اسمه محليًا.');
            return;
        }
        if (modal.hidden || modal.dataset.mode !== 'create' || modal.dataset.productEntryMode === 'bulk' || uid !== storageScopeUid) return;
        var productName = storedName.trim();
        setLastAddedProductNotice(modal, productName || fallbackName);
        if (productName) {
            try {
                localStorage.removeItem(lastAddedProductNameKey(uid));
            } catch (error) {
                console.error('Unable to clear the locally saved last-added product name:', error);
            }
        }
    }
    function clearLastAddedProductName(uid) {
        if (!uid) return;
        localStorage.removeItem(lastAddedProductNameKey(uid));
    }
    function saveLastAddedProductName(uid, name) {
        if (!uid) throw new Error('لا يتوفر حساب لحفظ اسم المنتج محليًا.');
        localStorage.setItem(lastAddedProductNameKey(uid), String(name || ''));
    }
    function offlineAccessStateKey(uid) {
        return localStateKey(OFFLINE_ACCESS_KEY, uid);
    }
    async function saveOfflineApproval(uid) {
        await window.XMetalGuestLocalStore.setLocalState(uid, offlineAccessStateKey(uid), {
            uid: uid,
            status: 'approved',
            verifiedAt: Date.now()
        });
    }
    async function readOfflineApproval(uid) {
        var state = await window.XMetalGuestLocalStore.getLocalState(uid, offlineAccessStateKey(uid));
        if (!state || state.uid !== uid || state.status !== 'approved') return false;
        var verifiedAt = Number(state.verifiedAt);
        return Number.isFinite(verifiedAt) && verifiedAt <= Date.now() &&
            Date.now() - verifiedAt <= OFFLINE_ACCESS_MAX_AGE;
    }
    async function clearOfflineApproval(uid) {
        await window.XMetalGuestLocalStore.deleteLocalState(uid, offlineAccessStateKey(uid));
    }
    function isNetworkAccessError(error) {
        if (navigator.onLine === false) return true;
        var code = String(error && error.code || '').toLowerCase();
        return code === 'unavailable' || code === 'deadline-exceeded' ||
            code === 'auth/network-request-failed' || code === 'network/commit-unknown';
    }
    function isMissingFirestoreIndexError(error) {
        return String(error && error.code || '').toLowerCase() === 'failed-precondition' &&
            /requires an index/i.test(String(error && error.message || ''));
    }
    async function discardLegacySalesQueue(uid) {
        if (!uid || isGuestTrialUser()) return;
        await window.XMetalGuestLocalStore.deleteLocalState(uid, localStateKey('sales-pending-v1', uid));
        try {
            localStorage.removeItem(STORAGE_PREFIX + uid + ':salesPendingV1');
        } catch (error) {
            console.warn('Unable to remove a legacy local sales queue:', error);
        }
    }
    function stopLiveListeners() {
        liveListenerUnsubscribers.forEach(function (unsubscribe) { unsubscribe(); });
        liveListenerUnsubscribers = [];
        listenersStarted = false;
    }
    function resetUserDataState() {
        dataLoadGeneration += 1;
        dataLoadPromise = null;
        stopLiveListeners();
        clearProductImageObjectUrls();
        pendingSyncRevisionIncrements = Object.create(null);
        syncVersions = Object.create(null);
        syncMetadataInitialized = false;
        syncVersionWriteGeneration = Object.create(null);
        lastSyncVersionCheckAt = 0;
        syncVersionCheckGeneration += 1;
        syncVersionCheckInFlight = false;
        lastAccountAccessCheckAt = 0;
        pendingRegistrationProfile = null;
        dataLoaded = false;
        items = [];
        categories = [];
        categoriesLoaded = false;
        categoriesEnabled = false;
        productsLoaded = false;
        activeProductCategoryId = '';
        sales = [];
        purchaseOrderHistoryGeneration += 1;
        purchaseOrderAccountGeneration += 1;
        purchaseOrderHistoryLastDoc = null;
        purchaseOrderHistoryHasMore = true;
        purchaseOrderHistoryLoading = false;
        purchaseOrderHistoryUid = '';
        purchaseOrderId = '';
        purchaseOrderSerialNumber = null;
        purchaseOrderSerialBase = 0;
        purchaseOrderLegacyOrderCount = 0;
        purchaseOrderLegacyHistoryOffset = 0;
        purchaseOrderCreatedAt = 0;
        purchaseOrderLines = [];
        purchaseOrderExpandedLines = Object.create(null);
        purchaseOrderHistory = [];
        purchaseOrderSupplierName = '';
        purchaseOrderNote = '';
        purchaseOrderCurrencyMode = 'primary';
        purchaseOrderExchangeRate = null;
        purchaseOrderSecondaryCurrencyName = '';
        purchaseOrderDirty = false;
        purchaseOrderIsNew = false;
        purchaseOrderStarting = false;
        purchaseOrderSaving = false;
        purchaseOrderExporting = false;
        purchaseOrderPreviewRevision += 1;
        purchaseOrderPreviewOrder = null;
        purchaseOrderPreviewPrepared = null;
        purchaseOrderPreviewReturnFocus = null;
        inventoryMonthReports = Object.create(null);
        inventoryArchiveMonthKeys = [];
        currency = Object.assign({}, DEFAULT_CURRENCY);
        selectedItem = null;
        editingSale = null;
        editingInvoice = null;
        invoiceDraftLines = [];
        invoiceDraftNumber = null;
        invoiceNumberReserved = false;
        invoiceDraftTimestamp = 0;
        invoicePreviewRevision += 1;
        invoiceDiscountMode = null;
        invoiceDiscountEdited = false;
        invoiceDiscountCurrencyMode = 'primary';
        invoiceCurrencyMode = 'primary';
        invoiceDisplayCurrency = 'primary';
        activeSaleMode = null;
        salePriceManuallyEdited = false;
        saleDefaultPrice = null;
        saleDefaultPricePrimary = null;
        dailyProfitVerificationMismatch = false;
        dailyProfitVerificationData = null;
        managedCategoryId = '';
        managedCategorySelection.clear();
        newCategoryProductSelection.clear();
        productElements.clear();
        inventorySort = 'alphabetical';
        salesHistoryLastDoc = null;
        salesHistoryHasMore = false;
        salesHistoryLoading = false;
        salesHistoryLoaded = false;
        salesHistoryOffline = false;
        salesHistoryStale = true;
        salesHistoryExpandedDays = Object.create(null);
        salesInvoiceDetailsCache = Object.create(null);
        operationsLogLastDoc = null;
        operationsLogHasMore = true;
        operationsLogSummaries = Object.create(null);
        operationsLogLoading = false;
        operationsLogClearing = false;
        purchaseInvoiceLastDoc = null;
        purchaseInvoiceHasMore = true;
        purchaseInvoiceSummaries = Object.create(null);
        purchaseInvoiceLoading = false;
        purchaseInvoiceMigrationPromise = null;
        purchaseInvoiceMigrationUid = '';
        activeRecordsTab = 'sales';
        pendingUiState = null;
        uiStateRestored = false;
        lastSyncAt = 0;
        clearTimeout(uiStateSaveTimer);
        $('productSearch').value = '';
        document.querySelectorAll('.modal-backdrop').forEach(function (modal) { modal.hidden = true; });
        renderProducts();
        renderHistory();
    }
    $('productSearch').value = '';
    function applyMobileTheme(preference, persist) {
        themePreference = ['system', 'light', 'dark'].indexOf(preference) !== -1 ? preference : 'system';
        currentTheme = themePreference === 'system'
            ? (systemThemeMediaQuery && systemThemeMediaQuery.matches ? 'dark' : 'light')
            : themePreference;
        var themeRoot = document.documentElement;
        themeRoot.classList.add('theme-switching');
        themeRoot.dataset.themePreference = themePreference;
        themeRoot.dataset.theme = currentTheme;
        var themeColor = document.querySelector('meta[name="theme-color"]');
        if (themeColor) themeColor.content = currentTheme === 'dark' ? '#0b1220' : '#f4f7fb';
        var themeButton = $('themeToggleButton');
        if (themeButton) {
            var nextThemeName = currentTheme === 'dark' ? 'الفاتح' : 'الداكن';
            var themeButtonLabel = themePreference === 'system'
                ? 'المظهر حسب الجهاز؛ التبديل إلى الوضع ' + nextThemeName
                : 'التبديل إلى الوضع ' + nextThemeName;
            themeButton.innerHTML = themePreference === 'system'
                ? '<i class="fas fa-circle-half-stroke" aria-hidden="true"></i>'
                : currentTheme === 'dark'
                    ? '<i class="fas fa-sun" aria-hidden="true"></i>'
                    : '<i class="fas fa-moon" aria-hidden="true"></i>';
            themeButton.setAttribute('aria-label', themeButtonLabel);
            themeButton.title = themeButtonLabel;
        }
        var select = $('themeModeSelect');
        if (select && select.value !== themePreference) {
            select.value = themePreference;
            refreshAppSelect(select);
        }
        if (persist) {
            try {
                localStorage.setItem(MOBILE_THEME_KEY, themePreference);
                sessionStorage.removeItem(MOBILE_THEME_KEY);
            } catch (error) {
                console.warn('Unable to persist mobile admin theme preference.', error);
            }
        }
        requestAnimationFrame(function () {
            themeRoot.classList.remove('theme-switching');
        });
    }
    applyMobileTheme(themePreference, false);
    if (systemThemeMediaQuery) {
        var handleSystemThemeChange = function () {
            if (themePreference === 'system') applyMobileTheme('system', false);
        };
        if (typeof systemThemeMediaQuery.addEventListener === 'function') {
            systemThemeMediaQuery.addEventListener('change', handleSystemThemeChange);
        } else if (typeof systemThemeMediaQuery.addListener === 'function') {
            systemThemeMediaQuery.addListener(handleSystemThemeChange);
        }
    }
    var esc = function (value) { return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); };
    function highlightMatches(value, term) {
        var text = String(value == null ? '' : value), searchTerm = String(term || '').trim();
        if (!searchTerm) return esc(text);
        var pattern = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), matcher = new RegExp(pattern, 'gi'), result = '', lastIndex = 0, match;
        while ((match = matcher.exec(text)) !== null) {
            result += esc(text.slice(lastIndex, match.index)) + '<mark class="product-highlight">' + esc(match[0]) + '</mark>';
            lastIndex = matcher.lastIndex;
            if (!match[0]) matcher.lastIndex += 1;
        }
        return result + esc(text.slice(lastIndex));
    }
    var number = function (value) {
        var n = typeof value === 'string' && value.indexOf(',') !== -1
            ? helpers.finiteNumber(value)
            : Number(value);
        return Number.isFinite(n) ? n : null;
    };
    function validExchangeRate(value) {
        var rate = helpers.finiteNumber(value);
        return rate !== null && rate > 0 ? rate : null;
    }
    function historicalExchangeRate(record) {
        if (!record || record.secondaryCurrencyEnabledAtSale === false) return null;
        return validExchangeRate(record.exchangeRateAtSale);
    }
    var secondary = function (primaryValue) {
        var amount = helpers.finiteNumber(primaryValue);
        var rate = validExchangeRate(currency.exchangeRate);
        return amount === null || rate === null ? null : amount * rate;
    };
    var productSecondary = function (primaryValue) {
        var rate = validExchangeRate(currency.exchangeRate);
        if (rate === null) return null;
        return window.PriceHelpers && window.PriceHelpers.getSecondaryPrice
            ? window.PriceHelpers.getSecondaryPrice(primaryValue, rate)
            : secondary(primaryValue);
    };
    var primary = function (secondaryValue) {
        return helpers.convertCurrencyToPrimary(secondaryValue, 'secondary', currency.exchangeRate);
    };
    function normalizeCurrencySettings(source) {
        var saved = source && typeof source === 'object' ? source : {};
        var normalized = Object.assign({}, DEFAULT_CURRENCY, saved);
        var name = String(saved.secondaryCurrencyName || saved.secondaryCurrencySymbol || DEFAULT_CURRENCY.secondaryCurrencyName).trim();
        var rate = validExchangeRate(saved.exchangeRate);
        normalized.exchangeRate = rate;
        normalized.secondaryCurrencyEnabled = saved.secondaryCurrencyEnabled === true && rate !== null;
        normalized.secondaryCurrencyName = name || DEFAULT_CURRENCY.secondaryCurrencyName;
        normalized.secondaryCurrencySymbol = normalized.secondaryCurrencyName;
        var savedPurchaseCurrency = saved.defaultPurchaseCurrency || saved.defaultInputCurrency;
        normalized.defaultPurchaseCurrency = savedPurchaseCurrency === 'secondary' || (!savedPurchaseCurrency && normalized.secondaryCurrencyEnabled) ? 'secondary' : 'primary';
        normalized.defaultSaleCurrency = saved.defaultSaleCurrency === 'secondary' || (!saved.defaultSaleCurrency && normalized.secondaryCurrencyEnabled) ? 'secondary' : 'primary';
        normalized.defaultPriceDisplayCurrency = ['primary', 'secondary', 'both'].includes(saved.defaultPriceDisplayCurrency)
            ? saved.defaultPriceDisplayCurrency
            : (normalized.secondaryCurrencyEnabled ? 'secondary' : 'primary');
        normalized.secondSalePriceEnabled = saved.secondSalePriceEnabled === true;
        normalized.secondSalePriceName = String(saved.secondSalePriceName || DEFAULT_CURRENCY.secondSalePriceName).trim() || DEFAULT_CURRENCY.secondSalePriceName;
        normalized.secondSalePriceMode = ['increase', 'decrease', 'manual'].includes(saved.secondSalePriceMode) ? saved.secondSalePriceMode : 'manual';
        var savedSecondSalePricePercent = saved.secondSalePricePercent;
        var secondSalePricePercent = savedSecondSalePricePercent === '' || savedSecondSalePricePercent === null || savedSecondSalePricePercent === undefined
            ? null
            : Number(savedSecondSalePricePercent);
        normalized.secondSalePricePercent = Number.isFinite(secondSalePricePercent) && secondSalePricePercent >= 0
            ? secondSalePricePercent
            : null;
        if (normalized.secondSalePriceMode === 'decrease' && normalized.secondSalePricePercent > 100) normalized.secondSalePricePercent = null;
        return normalized;
    }
    function secondaryCurrencyEnabled() {
        return currency.secondaryCurrencyEnabled === true && validExchangeRate(currency.exchangeRate) !== null;
    }
    function shouldShowMissingRateNotice(mode) {
        return helpers.shouldDisplayMissingRateNotice(
            secondaryCurrencyEnabled(),
            mode || currency.defaultPriceDisplayCurrency
        );
    }
    function secondaryCurrencyName() { return String(currency.secondaryCurrencyName || currency.secondaryCurrencySymbol || DEFAULT_CURRENCY.secondaryCurrencyName); }
    function effectiveCurrencyMode(mode) { return secondaryCurrencyEnabled() && mode === 'secondary' ? 'secondary' : 'primary'; }
    function defaultCurrencyMode(field) { return effectiveCurrencyMode(currency['default' + field.charAt(0).toUpperCase() + field.slice(1) + 'Currency']); }
    function secondSalePrice(item) {
        if (!currency.secondSalePriceEnabled || !item) return null;
        if (currency.secondSalePriceMode === 'manual') {
            if (item.secondSalePrice === null || item.secondSalePrice === undefined || item.secondSalePrice === '') return null;
            var manualPrice = number(item.secondSalePrice);
            return manualPrice !== null && manualPrice >= 0 ? manualPrice : null;
        }
        var basePrice = number(item.salePrice);
        var percent = currency.secondSalePricePercent === null || currency.secondSalePricePercent === undefined || currency.secondSalePricePercent === ''
            ? null
            : number(currency.secondSalePricePercent);
        if (basePrice === null || percent === null || percent < 0) return null;
        return basePrice * (currency.secondSalePriceMode === 'increase' ? 1 + percent / 100 : 1 - percent / 100);
    }
    function currencyLabel(mode) { return effectiveCurrencyMode(mode) === 'secondary' ? secondaryCurrencyName() : '$'; }
    function valueFromPrimary(value, mode) { return effectiveCurrencyMode(mode) === 'secondary' ? productSecondary(value) : Number(value) || 0; }
    function valueToPrimary(value, mode) {
        return helpers.convertCurrencyToPrimary(value, effectiveCurrencyMode(mode), currency.exchangeRate);
    }
    function formatCurrencyAmounts(primaryValue, secondaryValue, secondaryName) {
        var primaryAmount = Number(primaryValue) || 0;
        var mode = secondaryCurrencyEnabled() ? currency.defaultPriceDisplayCurrency : 'primary';
        if (mode === 'secondary') return price(secondaryValue) + ' ' + (secondaryName || secondaryCurrencyName());
        if (mode === 'both') return price(primaryAmount) + ' $ / ' + price(secondaryValue) + ' ' + (secondaryName || secondaryCurrencyName());
        return price(primaryAmount) + ' $';
    }
    function dailySalesTotalLabel(stats) {
        if (shouldShowMissingRateNotice() && stats.missingSalesRateCount) {
            return price(stats.totalPrimary) + ' $ / التحويل الثانوي غير مكتمل لـ ' +
                money(stats.missingSalesRateCount) + ' عملية لعدم وجود سعر صرف تاريخي محفوظ';
        }
        return formatCurrencyAmounts(stats.totalPrimary, stats.totalSecondary, secondaryCurrencyName());
    }
    function formatPriceCell(primaryValue, secondaryValue, secondaryName) {
        var primaryAmount = Number(primaryValue) || 0;
        var mode = secondaryCurrencyEnabled() ? currency.defaultPriceDisplayCurrency : 'primary';
        var secondaryLabel = secondaryName || secondaryCurrencyName();
        if (mode === 'secondary') return esc(price(secondaryValue) + ' ' + secondaryLabel);
        if (mode === 'both') {
            return '<span class="price-currency-pair"><span>' + esc(price(primaryAmount) + ' $') + '</span><span>' + esc(price(secondaryValue) + ' ' + secondaryLabel) + '</span></span>';
        }
        return esc(price(primaryAmount) + ' $');
    }
    function formatCurrentPrice(value) {
        var primaryAmount = Number(value) || 0;
        return formatCurrencyAmounts(primaryAmount, primaryAmount * currency.exchangeRate, secondaryCurrencyName());
    }
    function formatCurrentPriceInline(value, primarySymbolAfterAmount) {
        var primaryAmount = Number(value) || 0;
        var mode = secondaryCurrencyEnabled() ? currency.defaultPriceDisplayCurrency : 'primary';
        var secondaryAmount = primaryAmount * currency.exchangeRate;
        if (mode === 'secondary') return esc(secondaryCurrencyName() + ' ' + price(secondaryAmount));
        var primaryDisplay = primarySymbolAfterAmount
            ? price(primaryAmount) + ' $'
            : '$ ' + price(primaryAmount);
        var primaryDirection = primarySymbolAfterAmount ? 'rtl' : 'ltr';
        if (mode === 'both') {
            return '<span class="product-purchase-price-pair" dir="rtl"><bdi dir="' + primaryDirection + '">' + esc(primaryDisplay) + '</bdi><span aria-hidden="true">/</span><span class="product-purchase-price-secondary" dir="ltr"><bdi dir="auto">' + esc(secondaryCurrencyName()) + '</bdi><bdi dir="ltr">' + esc(price(secondaryAmount)) + '</bdi></span></span>';
        }
        return primarySymbolAfterAmount ? '<bdi dir="' + primaryDirection + '">' + esc(primaryDisplay) + '</bdi>' : esc(primaryDisplay);
    }
    function formatCurrentPriceCell(value) {
        var primaryAmount = Number(value) || 0;
        return formatPriceCell(primaryAmount, primaryAmount * currency.exchangeRate, secondaryCurrencyName());
    }
    function formatSalePrice(value, sale) {
        var primaryAmount = Number(value) || 0;
        var rate = historicalExchangeRate(sale);
        if (rate === null) return price(primaryAmount) + ' $';
        return formatCurrencyAmounts(primaryAmount, primaryAmount * rate, sale && sale.secondaryCurrencyNameAtSale);
    }
    var money = function (value) { return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(Number(value) || 0); };
    var price = function (value) { return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(Number(value) || 0); };
    function currencyAmountInputValue(value) {
        var formatted = helpers.formatCurrencyInput(value);
        return formatted === null ? String(value == null ? '' : value) : formatted;
    }
    function setCurrencyAmountInput(input, value) {
        if (!input) return;
        var amount = helpers.finiteNumber(value);
        if (amount === null) {
            input.value = value == null ? '' : String(value);
            return;
        }
        input.value = document.activeElement === input ? String(amount) : helpers.formatCurrencyInput(amount);
    }
    function formatCurrencyAmountInput(input) {
        if (!input || !input.matches('[data-currency-amount-input]') || document.activeElement === input) return;
        var formatted = helpers.formatCurrencyInput(input.value);
        if (formatted !== null) input.value = formatted;
    }
    function formatCurrencyAmountInputs(root) {
        (root || document).querySelectorAll('[data-currency-amount-input]').forEach(formatCurrencyAmountInput);
    }
    document.addEventListener('focusin', function (event) {
        var input = event.target;
        if (!input || !input.matches || !input.matches('[data-currency-amount-input]') ||
            input.value.indexOf(',') === -1 || helpers.finiteNumber(input.value) === null) return;
        var originalValue = input.value;
        var selectionStart = input.selectionStart;
        var selectionEnd = input.selectionEnd;
        input.value = originalValue.replace(/,/g, '');
        if (selectionStart !== null && input.setSelectionRange) {
            var nextStart = originalValue.slice(0, selectionStart).replace(/,/g, '').length;
            var nextEnd = originalValue.slice(0, selectionEnd).replace(/,/g, '').length;
            input.setSelectionRange(nextStart, nextEnd);
        }
    });
    document.addEventListener('focusout', function (event) {
        formatCurrencyAmountInput(event.target);
    });
    function formatInvoicePrice(value, invoice) {
        var primaryAmount = Number(value) || 0;
        var rate = historicalExchangeRate(invoice);
        if (rate === null) return price(primaryAmount) + ' $';
        var secondaryAmount = primaryAmount * rate;
        var secondaryName = invoice && invoice.secondaryCurrencyNameAtSale || secondaryCurrencyName();
        var mode = invoice && ['primary', 'secondary', 'both'].includes(invoice.invoiceDisplayCurrency)
            ? invoice.invoiceDisplayCurrency
            : defaultInvoiceDisplayCurrency();
        if (mode === 'secondary') return price(secondaryAmount) + ' ' + secondaryName;
        if (mode === 'both') return price(primaryAmount) + ' $ / ' + price(secondaryAmount) + ' ' + secondaryName;
        return price(primaryAmount) + ' $';
    }
    function historicalCurrencyNote(sale) {
        var displayMode = sale && sale.type === 'invoice'
            ? (['primary', 'secondary', 'both'].includes(sale.invoiceDisplayCurrency)
                ? sale.invoiceDisplayCurrency
                : defaultInvoiceDisplayCurrency())
            : currency.defaultPriceDisplayCurrency;
        if (!shouldShowMissingRateNotice(displayMode) || historicalExchangeRate(sale) !== null) return '';
        var message = sale && sale.secondaryCurrencyEnabledAtSale === false
            ? 'لم تكن العملة الثانوية مفعّلة وقت العملية؛ تُعرض القيم بالدولار فقط.'
            : 'لا يوجد سعر صرف تاريخي محفوظ؛ تُعرض القيم بالدولار فقط.';
        return '<p class="sale-record-note">' + esc(message) + '</p>';
    }
    var activeAppSelectControl = null;
    var appSelectControlCount = 0;
    function closeAppSelect(control, restoreFocus) {
        if (!control) return;
        if (activeAppSelectControl === control) activeAppSelectControl = null;
        control.menu.hidden = true;
        control.trigger.setAttribute('aria-expanded', 'false');
        if (restoreFocus && !control.trigger.disabled) control.trigger.focus();
    }
    function renderAppSelect(control) {
        var select = control.select;
        var options = Array.from(select.options);
        var selectedOption = options.find(function (option) { return option.value === select.value; });
        var labels = Array.from(select.labels || []);
        var labelText = labels.map(function (label) { return label.textContent.trim(); }).filter(Boolean).join(' ');
        control.value.textContent = selectedOption ? selectedOption.textContent.trim() : 'اختر قيمة';
        control.trigger.disabled = select.disabled;
        if (labels.length) {
            labels.forEach(function (label, index) {
                if (!label.id) label.id = 'appSelectLabel' + (++appSelectControlCount);
                label.htmlFor = control.trigger.id;
            });
            control.trigger.setAttribute('aria-labelledby', labels.map(function (label) { return label.id; }).join(' '));
            control.menu.setAttribute('aria-labelledby', labels.map(function (label) { return label.id; }).join(' '));
            control.trigger.removeAttribute('aria-label');
            control.menu.removeAttribute('aria-label');
        } else {
            control.trigger.removeAttribute('aria-labelledby');
            control.trigger.setAttribute('aria-label', select.getAttribute('aria-label') || control.value.textContent);
            control.menu.removeAttribute('aria-labelledby');
            control.menu.setAttribute('aria-label', select.getAttribute('aria-label') || 'الخيارات');
        }
        control.menu.replaceChildren();
        control.optionButtons = options.map(function (option, index) {
            var button = document.createElement('button');
            button.type = 'button';
            button.className = 'app-select-option';
            button.id = control.menu.id + 'Option' + index;
            button.setAttribute('role', 'option');
            button.setAttribute('aria-selected', String(option.value === select.value));
            button.disabled = option.disabled || (option.parentElement && option.parentElement.tagName === 'OPTGROUP' && option.parentElement.disabled);
            var text = document.createElement('span');
            text.textContent = option.textContent.trim();
            var check = document.createElement('span');
            check.className = 'app-select-option-check';
            check.setAttribute('aria-hidden', 'true');
            check.textContent = '✓';
            button.append(text, check);
            button.addEventListener('click', function () {
                if (button.disabled) return;
                var changed = select.value !== option.value;
                select.value = option.value;
                closeAppSelect(control, true);
                renderAppSelect(control);
                if (changed) {
                    select.dispatchEvent(new Event('input', { bubbles: true }));
                    select.dispatchEvent(new Event('change', { bubbles: true }));
                }
            });
            button.addEventListener('keydown', function (event) {
                var enabledOptions = control.optionButtons.filter(function (optionButton) { return !optionButton.disabled; });
                var currentIndex = enabledOptions.indexOf(button);
                var nextIndex = currentIndex;
                if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % enabledOptions.length;
                else if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + enabledOptions.length) % enabledOptions.length;
                else if (event.key === 'Home') nextIndex = 0;
                else if (event.key === 'End') nextIndex = enabledOptions.length - 1;
                else if (event.key === 'Escape') {
                    event.preventDefault();
                    closeAppSelect(control, true);
                    return;
                } else return;
                event.preventDefault();
                if (enabledOptions[nextIndex]) enabledOptions[nextIndex].focus();
            });
            control.menu.appendChild(button);
            return button;
        });
        if (!options.length) {
            var empty = document.createElement('div');
            empty.className = 'app-select-empty';
            empty.textContent = 'لا توجد خيارات';
            control.menu.appendChild(empty);
        }
        if (select.disabled && activeAppSelectControl === control) closeAppSelect(control, false);
    }
    function refreshAppSelect(select) {
        if (select && select._appSelectControl) renderAppSelect(select._appSelectControl);
    }
    function refreshAppSelects(root) {
        (root || document).querySelectorAll('select').forEach(refreshAppSelect);
    }
    function initializeAppSelects(root) {
        root.querySelectorAll('select').forEach(initializeAppSelect);
    }
    function openAppSelect(control) {
        if (control.trigger.disabled) return;
        if (activeAppSelectControl && activeAppSelectControl !== control) closeAppSelect(activeAppSelectControl, false);
        renderAppSelect(control);
        var rect = control.trigger.getBoundingClientRect();
        var viewportWidth = window.innerWidth || document.documentElement.clientWidth;
        var viewportHeight = window.innerHeight || document.documentElement.clientHeight;
        var width = Math.min(rect.width, viewportWidth - 16);
        var maxHeight = Math.max(96, Math.min(280, viewportHeight - 24));
        control.menu.hidden = false;
        control.menu.style.width = width + 'px';
        control.menu.style.maxHeight = maxHeight + 'px';
        control.menu.style.left = Math.max(8, Math.min(rect.left, viewportWidth - width - 8)) + 'px';
        control.menu.style.top = '0px';
        var menuHeight = Math.min(control.menu.scrollHeight, maxHeight);
        var spaceBelow = viewportHeight - rect.bottom - 8;
        var spaceAbove = rect.top - 8;
        var top = spaceBelow >= menuHeight || spaceBelow >= spaceAbove
            ? Math.min(rect.bottom + 6, viewportHeight - menuHeight - 8)
            : Math.max(8, rect.top - menuHeight - 6);
        control.menu.style.top = top + 'px';
        control.trigger.setAttribute('aria-expanded', 'true');
        activeAppSelectControl = control;
        var selected = control.optionButtons.find(function (button) { return button.getAttribute('aria-selected') === 'true' && !button.disabled; });
        var firstAvailable = control.optionButtons.find(function (button) { return !button.disabled; });
        (selected || firstAvailable || control.trigger).focus();
    }
    function initializeAppSelect(select) {
        if (!select || select.dataset.appSelectEnhanced === 'true') return;
        select.dataset.appSelectEnhanced = 'true';
        if (!select.id) select.id = 'appSelectNative' + (++appSelectControlCount);
        var wrapper = document.createElement('div');
        wrapper.className = 'app-select-control';
        wrapper.dataset.appSelectControl = 'true';
        select.parentNode.insertBefore(wrapper, select);
        wrapper.appendChild(select);
        select.classList.add('app-select-native');
        select.setAttribute('aria-hidden', 'true');
        select.tabIndex = -1;
        var trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'app-select-trigger';
        trigger.id = select.id + 'CustomTrigger';
        trigger.setAttribute('role', 'combobox');
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');
        var value = document.createElement('span');
        value.className = 'app-select-value';
        trigger.appendChild(value);
        var menu = document.createElement('div');
        menu.className = 'app-select-menu';
        menu.id = select.id + 'CustomMenu';
        menu.setAttribute('role', 'listbox');
        menu.hidden = true;
        wrapper.appendChild(trigger);
        document.body.appendChild(menu);
        trigger.setAttribute('aria-controls', menu.id);
        var control = { select: select, wrapper: wrapper, trigger: trigger, value: value, menu: menu, optionButtons: [] };
        select._appSelectControl = control;
        trigger.addEventListener('click', function () {
            if (activeAppSelectControl === control) closeAppSelect(control, false);
            else openAppSelect(control);
        });
        trigger.addEventListener('keydown', function (event) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || (event.altKey && event.key === 'ArrowDown')) {
                event.preventDefault();
                openAppSelect(control);
            }
        });
        select.addEventListener('change', function () { renderAppSelect(control); });
        select.addEventListener('input', function () { renderAppSelect(control); });
        var optionObserver = new MutationObserver(function () { refreshAppSelect(select); });
        optionObserver.observe(select, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'label'] });
        renderAppSelect(control);
    }
    function setupAppSelects() {
        initializeAppSelects(document);
        var observer = new MutationObserver(function (records) {
            records.forEach(function (record) {
                record.addedNodes.forEach(function (node) {
                    if (node.nodeType !== 1) return;
                    if (node.matches('select')) initializeAppSelect(node);
                    node.querySelectorAll('select').forEach(initializeAppSelect);
                });
            });
        });
        observer.observe(document.body, { childList: true, subtree: true });
        document.addEventListener('click', function (event) {
            if (activeAppSelectControl && !activeAppSelectControl.wrapper.contains(event.target) && !activeAppSelectControl.menu.contains(event.target)) {
                closeAppSelect(activeAppSelectControl, false);
            }
        });
        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape' && activeAppSelectControl) {
                event.preventDefault();
                event.stopPropagation();
                closeAppSelect(activeAppSelectControl, true);
            } else if (event.key === 'Tab' && activeAppSelectControl) {
                closeAppSelect(activeAppSelectControl, false);
            }
        }, true);
        document.addEventListener('scroll', function (event) {
            if (activeAppSelectControl && event.target !== activeAppSelectControl.menu && !activeAppSelectControl.menu.contains(event.target)) {
                closeAppSelect(activeAppSelectControl, false);
            }
        }, true);
        window.addEventListener('resize', function () {
            if (activeAppSelectControl) closeAppSelect(activeAppSelectControl, false);
        });
    }
    function timestampValue(timestamp) {
        if (timestamp && typeof timestamp.toMillis === 'function') return timestamp.toMillis();
        if (timestamp && Number.isFinite(Number(timestamp.seconds))) return Number(timestamp.seconds) * 1000 + (Number(timestamp.nanoseconds) || 0) / 1000000;
        if (timestamp instanceof Date) return timestamp.getTime();
        var numeric = Number(timestamp);
        if (Number.isFinite(numeric) && numeric > 0) return numeric;
        var parsed = Date.parse(timestamp);
        return Number.isFinite(parsed) ? parsed : 0;
    }
    var SYSTEM_TIME_ZONE_OFFSET_MS = 3 * 60 * 60 * 1000;
    var SYSTEM_TIME_ZONE = 'Etc/GMT-3';
    function systemDateParts(timestamp) {
        var shifted = new Date(timestampValue(timestamp) + SYSTEM_TIME_ZONE_OFFSET_MS);
        return {
            year: shifted.getUTCFullYear(),
            month: shifted.getUTCMonth(),
            day: shifted.getUTCDate(),
            weekday: shifted.getUTCDay()
        };
    }
    function systemDateAtMidnight(year, month, day) {
        return new Date(Date.UTC(year, month, day) - SYSTEM_TIME_ZONE_OFFSET_MS);
    }
    var date = function (timestamp) {
        return new Intl.DateTimeFormat('ar-SA-u-nu-latn', { dateStyle: 'medium', timeStyle: 'short', timeZone: SYSTEM_TIME_ZONE }).format(new Date(timestampValue(timestamp) || Date.now()));
    };
    var dayNames = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
    function dayKey(timestamp) {
        var parts = systemDateParts(timestamp);
        return String(parts.year).padStart(4, '0') + '-' + String(parts.month + 1).padStart(2, '0') + '-' + String(parts.day).padStart(2, '0');
    }
    function dayLabel(timestamp) {
        var parts = systemDateParts(timestamp);
        return dayNames[parts.weekday] + ' ' + String(parts.day).padStart(2, '0') + '/' + String(parts.month + 1).padStart(2, '0') + '/' + parts.year;
    }
    function addDays(dateValue, days) { return new Date(dateValue.getTime() + Number(days) * 86400000); }
    var showError = function (id, message) { $(id).textContent = message || ''; };

    function renderCategoryFeatureControls() {
        var button = $('toggleCategoriesButton');
        button.textContent = categoriesEnabled ? 'إلغاء تفعيل الفئات' : 'تفعيل الفئات';
        button.setAttribute('aria-pressed', String(categoriesEnabled));
        button.classList.toggle('is-enabled', categoriesEnabled);
        $('categoryManagementContent').hidden = !categoriesEnabled;
    }

    function applyCategoriesEnabled(enabled) {
        categoriesEnabled = enabled === true;
        if (!categoriesEnabled) activeProductCategoryId = '';
        renderCategoryFeatureControls();
        renderProducts();
        renderAdminProductCategorySelect();
        renderAdminCategorySettings();
        saveCache();
    }

    async function toggleCategoriesEnabled() {
        var button = $('toggleCategoriesButton');
        var previousEnabled = categoriesEnabled;
        var nextEnabled = !categoriesEnabled;
        button.disabled = true;
        $('categorySettingsStatus').textContent = 'جارٍ حفظ إعدادات الفئات...';
        try {
            if (!db) throw new Error('قاعدة البيانات غير متاحة.');
            await userCollection('categorySettings').doc('settings').set({
                enabled: nextEnabled,
                updatedAt: databaseFieldValue.serverTimestamp()
            }, { merge: true });
            applyCategoriesEnabled(nextEnabled);
            var logSaved = await recordDataChange('updated', 'settings', 'categorySettings', 'تغيير تفعيل الفئات', { enabled: previousEnabled }, { enabled: nextEnabled });
            $('categorySettingsStatus').textContent = (nextEnabled ? 'تم تفعيل الفئات.' : 'تم إلغاء تفعيل الفئات.') + (logSaved ? '' : ' تعذر تسجيل العملية.');
        } catch (error) {
            console.error('Unable to update category feature setting:', error);
            $('categorySettingsStatus').textContent = error && error.code === 'permission-denied'
                ? 'تعذر حفظ الحالة؛ تحقق من صلاحيات Firestore.'
                : 'تعذر حفظ حالة الفئات. حاول مرة أخرى.';
        } finally {
            button.disabled = false;
            renderCategoryFeatureControls();
        }
    }

    function updateSecondSalePriceExample() {
        var mode = $('secondSalePriceMode').value;
        var percentInput = $('secondSalePricePercent').value.trim();
        var name = $('secondSalePriceName').value.trim() || 'سعر البيع الثاني';
        var exampleMode;
        var examplePrice = '—';
        if (mode === 'manual') {
            exampleMode = 'يدوي لكل منتج';
            examplePrice = 'يُحدد يدويًا';
        } else {
            var percent = number(percentInput);
            if (percent === null || percent <= 0 || (mode === 'decrease' && percent > 100)) {
                exampleMode = mode === 'decrease'
                    ? 'أدخل نسبة أكبر من صفر ولا تتجاوز 100'
                    : 'أدخل نسبة أكبر من صفر';
            } else {
                exampleMode = (mode === 'decrease' ? 'خصم' : 'زيادة') + ' بنسبة ' + price(percent) + '%';
                examplePrice = price(1 * (mode === 'increase' ? 1 + percent / 100 : 1 - percent / 100)) + ' $';
            }
        }
        $('secondSalePriceExample').classList.toggle('is-manual', mode === 'manual');
        $('secondSalePriceExampleMode').textContent = exampleMode;
        $('secondSalePriceExampleResultLabel').textContent = name;
        $('secondSalePriceExampleResult').textContent = examplePrice;
    }

    function updateCurrencySettingsControls() {
        var enabled = $('secondaryCurrencyEnabled').checked;
        var name = $('secondaryCurrencyName').value.trim() || secondaryCurrencyName();
        $('secondaryCurrencySettings').hidden = !enabled;
        document.querySelectorAll('[data-default-currency]').forEach(function (select) {
            select.disabled = !enabled;
            var secondaryOption = select.querySelector('option[value="secondary"]');
            if (secondaryOption) secondaryOption.textContent = name;
        });
        var displaySelect = $('defaultPriceDisplayCurrency');
        displaySelect.disabled = !enabled;
        displaySelect.querySelector('option[value="secondary"]').textContent = name;
        displaySelect.querySelector('option[value="both"]').textContent = 'الأساسية والثانوية (' + name + ')';
        var secondPriceEnabled = $('secondSalePriceEnabled').checked;
        var secondPriceMode = $('secondSalePriceMode').value;
        $('secondSalePriceSettings').hidden = !secondPriceEnabled;
        $('secondSalePriceName').disabled = !secondPriceEnabled;
        $('secondSalePriceMode').disabled = !secondPriceEnabled;
        $('secondSalePricePercent').disabled = !secondPriceEnabled || secondPriceMode === 'manual';
        $('secondSalePricePercent').max = secondPriceMode === 'decrease' ? '100' : '';
        $('secondSalePricePercentField').hidden = !secondPriceEnabled || secondPriceMode === 'manual';
        updateSecondSalePriceExample();
        refreshAppSelects($('currencySettingsModal'));
    }

    function updateCurrencySaveButtonLabel() {
        $('saveCurrencySettings').textContent = 'حفظ التعديل';
    }

    function activateCurrencyPanel(panelId) {
        $('currencySettingsPanel').querySelectorAll('.currency-settings-panel').forEach(function (panel) {
            panel.hidden = panel.id !== panelId;
        });
        var isSecondSalePrice = panelId === 'secondSalePricePanel';
        $('secondSalePriceHelpToggle').hidden = !isSecondSalePrice;
        $('currencySettingsSectionHeading').innerHTML = isSecondSalePrice
            ? '<i class="fas fa-tags" aria-hidden="true"></i> إعدادات السعر الإضافي'
            : '<i class="fas fa-coins" aria-hidden="true"></i> إعدادات العملة';
        $('currencySettingsHint').hidden = isSecondSalePrice;
        $('currencySettingsModalTitle').textContent = isSecondSalePrice ? 'سعر إضافي' : 'العملة';
        updateCurrencySaveButtonLabel();
    }

    function renderCurrencySettings() {
        $('secondaryCurrencyEnabled').checked = secondaryCurrencyEnabled();
        $('secondaryCurrencyName').value = secondaryCurrencyName();
        $('currencyExchangeRate').value = validExchangeRate(currency.exchangeRate) === null ? '' : String(currency.exchangeRate);
        $('defaultPurchaseCurrency').value = currency.defaultPurchaseCurrency;
        $('defaultSaleCurrency').value = currency.defaultSaleCurrency;
        $('defaultPriceDisplayCurrency').value = currency.defaultPriceDisplayCurrency;
        $('secondSalePriceEnabled').checked = currency.secondSalePriceEnabled;
        $('secondSalePriceName').value = currency.secondSalePriceName === DEFAULT_CURRENCY.secondSalePriceName ? '' : currency.secondSalePriceName;
        $('secondSalePriceMode').value = currency.secondSalePriceMode;
        $('secondSalePricePercent').value = currency.secondSalePricePercent === null ? '' : String(currency.secondSalePricePercent);
        updateCurrencySettingsControls();
        updateCurrencySaveButtonLabel();
        $('saveCurrencySettings').disabled = !currencySettingsHaveUnsavedChanges();
    }

    function normalizeCurrencyFormValue(value) {
        var text = String(value).trim();
        if (!text) return '';
        var numericValue = Number(text);
        return Number.isFinite(numericValue) ? numericValue : text;
    }

    function currencySettingsFormState() {
        return {
            secondaryCurrencyEnabled: $('secondaryCurrencyEnabled').checked,
            secondaryCurrencyName: $('secondaryCurrencyName').value.trim(),
            exchangeRate: normalizeCurrencyFormValue($('currencyExchangeRate').value),
            defaultPurchaseCurrency: $('defaultPurchaseCurrency').value,
            defaultSaleCurrency: $('defaultSaleCurrency').value,
            defaultPriceDisplayCurrency: $('defaultPriceDisplayCurrency').value,
            secondSalePriceEnabled: $('secondSalePriceEnabled').checked,
            secondSalePriceName: $('secondSalePriceName').value.trim(),
            secondSalePriceMode: $('secondSalePriceMode').value,
            secondSalePricePercent: normalizeCurrencyFormValue($('secondSalePricePercent').value)
        };
    }

    function savedCurrencySettingsFormState() {
        return {
            secondaryCurrencyEnabled: currency.secondaryCurrencyEnabled,
            secondaryCurrencyName: currency.secondaryCurrencyName,
            exchangeRate: validExchangeRate(currency.exchangeRate) === null ? '' : currency.exchangeRate,
            defaultPurchaseCurrency: currency.defaultPurchaseCurrency,
            defaultSaleCurrency: currency.defaultSaleCurrency,
            defaultPriceDisplayCurrency: currency.defaultPriceDisplayCurrency,
            secondSalePriceEnabled: currency.secondSalePriceEnabled,
            secondSalePriceName: currency.secondSalePriceName === DEFAULT_CURRENCY.secondSalePriceName ? '' : currency.secondSalePriceName,
            secondSalePriceMode: currency.secondSalePriceMode,
            secondSalePricePercent: currency.secondSalePricePercent === null ? '' : currency.secondSalePricePercent
        };
    }

    function currencySettingsHaveUnsavedChanges() {
        return JSON.stringify(currencySettingsFormState()) !== JSON.stringify(savedCurrencySettingsFormState());
    }

    function requestCurrencySettingsAction(action) {
        if ($('saveCurrencySettings').dataset.saving === 'true') return;
        if (!currencySettingsHaveUnsavedChanges()) {
            action();
            return;
        }
        pendingCurrencySettingsAction = action;
        $('currencyUnsavedChangesDialog').showModal();
    }

    function resolveCurrencySettingsAction(saveChanges) {
        var action = pendingCurrencySettingsAction;
        pendingCurrencySettingsAction = null;
        $('currencyUnsavedChangesDialog').close();
        if (saveChanges) {
            saveCurrencySettings().then(function (saved) {
                if (saved && action) action();
            });
            return;
        }
        renderCurrencySettings();
        $('currencySettingsStatus').textContent = '';
        if (action) action();
    }

    async function saveCurrencySettings() {
        var settingsLabel = $('secondSalePricePanel').hidden ? 'إعدادات العملة' : 'إعدادات السعر الإضافي';
        var secondaryEnabled = $('secondaryCurrencyEnabled').checked;
        var name = $('secondaryCurrencyName').value.trim();
        var rate = helpers.finiteNumber($('currencyExchangeRate').value);
        if (secondaryEnabled && !name) {
            $('currencySettingsStatus').textContent = 'أدخل اسم العملة الثانوية';
            activateCurrencyPanel('currencySecondaryPanel');
            return false;
        }
        if (secondaryEnabled && (rate === null || rate <= 0)) {
            $('currencySettingsStatus').textContent = 'أدخل سعر الصرف';
            activateCurrencyPanel('currencySecondaryPanel');
            return false;
        }
        var secondPriceEnabled = $('secondSalePriceEnabled').checked;
        var secondPriceMode = $('secondSalePriceMode').value;
        var secondPriceName = $('secondSalePriceName').value.trim();
        var secondPricePercentInput = $('secondSalePricePercent').value.trim();
        var secondPricePercent = secondPricePercentInput === '' ? null : Number(secondPricePercentInput);
        if (secondPriceEnabled && !secondPriceName) {
            $('currencySettingsStatus').textContent = 'أدخل اسم السعر الإضافي';
            activateCurrencyPanel('secondSalePricePanel');
            return false;
        }
        if (secondPriceEnabled && secondPriceMode !== 'manual' &&
            (!Number.isFinite(secondPricePercent) || secondPricePercent <= 0 || (secondPriceMode === 'decrease' && secondPricePercent > 100))) {
            $('currencySettingsStatus').textContent = secondPriceMode === 'decrease'
                ? 'أدخل نسبة أكبر من صفر ولا تتجاوز 100'
                : 'أدخل نسبة أكبر من صفر';
            activateCurrencyPanel('secondSalePricePanel');
            return false;
        }
        var button = $('saveCurrencySettings');
        button.disabled = true;
        button.dataset.saving = 'true';
        $('currencySettingsStatus').textContent = 'جارٍ حفظ ' + settingsLabel + '...';
        var previousSettings = Object.assign({}, currency);
        var settings = normalizeCurrencySettings({
            secondaryCurrencyEnabled: secondaryEnabled,
            secondaryCurrencyName: name || currency.secondaryCurrencyName || DEFAULT_CURRENCY.secondaryCurrencyName,
            secondaryCurrencySymbol: name || currency.secondaryCurrencyName || DEFAULT_CURRENCY.secondaryCurrencyName,
            exchangeRate: rate !== null && rate > 0 ? rate : null,
            defaultPurchaseCurrency: $('defaultPurchaseCurrency').value,
            defaultInputCurrency: $('defaultPurchaseCurrency').value,
            defaultSaleCurrency: $('defaultSaleCurrency').value,
            defaultPriceDisplayCurrency: $('defaultPriceDisplayCurrency').value,
            secondSalePriceEnabled: secondPriceEnabled,
            secondSalePriceName: secondPriceName || DEFAULT_CURRENCY.secondSalePriceName,
            secondSalePriceMode: secondPriceMode,
            secondSalePricePercent: secondPricePercent
        });
        try {
            var persistedSettings = Object.assign({}, settings, {
                updatedAt: databaseFieldValue.serverTimestamp()
            });
            await userCollection('currencySettings').doc('settings').set(persistedSettings, { merge: true });
            currency = settings;
            var logSaved = await recordDataChange('updated', 'settings', 'currencySettings', 'تحديث إعدادات العملات وأسعار الصرف', previousSettings, settings);
            renderCurrencySettings();
            renderProducts();
            renderHistory();
            if (!$('inventoryDashboardModal').hidden) renderInventoryDashboard();
            saveCache();
            $('currencySettingsStatus').textContent = 'تم حفظ ' + settingsLabel + (logSaved ? '' : '، لكن تعذر تسجيل العملية');
            return true;
        } catch (error) {
            console.error('Unable to save currency settings:', error);
            $('currencySettingsStatus').textContent = 'تعذر حفظ ' + settingsLabel;
            return false;
        } finally {
            button.dataset.saving = 'false';
            button.disabled = !currencySettingsHaveUnsavedChanges();
        }
    }

    function ensureProductImageModal() {
        var modal = document.getElementById('productImageModal');
        if (modal) return modal;
        modal = document.createElement('div');
        modal.id = 'productImageModal';
        modal.className = 'product-image-modal';
        modal.hidden = true;
        modal.innerHTML = '<div class="product-image-modal-backdrop" data-close-product-image="true"></div><div class="product-image-modal-content" role="dialog" aria-modal="true" aria-labelledby="productImageModalTitle"><h2 id="productImageModalTitle">معاينة صورة المنتج</h2><button type="button" class="product-image-modal-close" aria-label="إغلاق الصورة">×</button><button type="button" class="product-image-replace" aria-label="استبدال الصورة" title="استبدال الصورة"><i class="fas fa-camera" aria-hidden="true"></i></button><img alt="صورة المنتج" src=""></div>';
        standardizeModalDialog(modal.querySelector('[role="dialog"]'));
        document.body.appendChild(modal);
        var close = function () {
            modal.hidden = true;
            restoreModalFocus('productImageModal');
        };
        modal.querySelector('.product-image-modal-close').addEventListener('click', close);
        modal.addEventListener('click', function (event) {
            if (event.target.hasAttribute('data-close-product-image')) close();
        });
        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape' && !modal.hidden && getTopmostModalLayer() === modal) {
                event.preventDefault();
                close();
            }
        });
        modal.querySelector('.product-image-replace').addEventListener('click', function () {
            var item = items.find(function (entry) { return entry.id === modal.dataset.itemId; });
            if (item) openProductImagePicker(item, true);
        });
        return modal;
    }

    function openProductImagePicker(item, showImageAfterSave) {
        if (!item || !item.id) return;
        var imageModal = document.getElementById('productImageModal');
        var imageReturnFocus = imageModal && !imageModal.hidden ? modalReturnFocus.productImageModal : null;
        if (imageModal) {
            imageModal.hidden = true;
            delete modalReturnFocus.productImageModal;
        }
        var editor = ensureLocationEditModal();
        openLocationEdit(item);
        if (imageReturnFocus) modalReturnFocus.locationEditModal = imageReturnFocus;
        editor.dataset.showImageAfterSave = showImageAfterSave ? 'true' : 'false';
        editor.querySelectorAll('.admin-image-file-input, .admin-image-camera-input').forEach(function (input) { input.value = ''; });
        editor.querySelector('.admin-image-upload-button').click();
    }

    function ensureProductLocationModal() {
        var modal = document.getElementById('productLocationModal');
        if (modal) return modal;
        modal = document.createElement('div');
        modal.id = 'productLocationModal';
        modal.className = 'product-location-modal';
        modal.hidden = true;
        modal.innerHTML = '<div class="product-location-backdrop" data-close-product-location="true"></div><section class="product-location-content" role="dialog" aria-modal="true" aria-labelledby="productLocationTitle"><button type="button" class="product-location-close" aria-label="إغلاق">×</button><p class="eyebrow">مكان القطعة</p><h2 id="productLocationTitle"></h2><p class="product-location-name"></p><form id="productLocationForm"><label for="productLocationInput">مكان القطعة</label><input id="productLocationInput" type="text" maxlength="120" autocomplete="off" placeholder="مثال: رف 12"><div class="product-location-actions"><button type="button" class="product-location-cancel">إلغاء</button><button type="submit" class="product-location-save" data-modal-save data-modal-save-scope="productLocationForm" disabled>حفظ التعديل</button></div><p class="form-error" role="alert"></p></form></section>';
        standardizeModalDialog(modal.querySelector('[role="dialog"]'));
        document.body.appendChild(modal);
        var input = modal.querySelector('#productLocationInput');
        var saveButton = modal.querySelector('.product-location-save');
        var close = function () {
            modal.hidden = true;
            restoreModalFocus('productLocationModal');
        };
        modal.querySelector('.product-location-close').addEventListener('click', close);
        modal.querySelector('.product-location-cancel').addEventListener('click', close);
        modal.addEventListener('click', function (event) {
            if (event.target.hasAttribute('data-close-product-location')) close();
        });
        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape' && !modal.hidden && getTopmostModalLayer() === modal) {
                event.preventDefault();
                close();
            }
        });
        modal.querySelector('form').addEventListener('submit', async function (event) {
            event.preventDefault();
            var item = items.find(function (entry) { return entry.id === modal.dataset.itemId; });
            if (!item || saveButton.disabled) return;
            var itemBefore = auditSnapshot(item);
            var error = modal.querySelector('.form-error');
            error.textContent = '';
            saveButton.disabled = true;
            saveButton.dataset.saving = 'true';
            var saved = false;
            try {
                var location = input.value.trim();
                await userCollection('items').doc(item.id).update({ location: location, updatedAt: Date.now() });
                item.location = location;
                saved = true;
                var logSaved = await recordDataChange('updated', 'item', item.id, 'تحديث مكان المنتج', itemBefore, item);
                saveCache();
                close();
                renderProducts();
                notify((location ? 'تم حفظ مكان القطعة' : 'تم حذف مكان القطعة') + (logSaved ? '' : '، لكن تعذر تسجيل العملية'));
            } catch (saveError) {
                error.textContent = 'تعذر حفظ مكان القطعة حاليًا. حاول مجددًا.';
                console.error(saveError);
            } finally {
                saveButton.dataset.saving = 'false';
                saveButton.disabled = saved;
            }
        });
        return modal;
    }

    function openProductLocationEditor(item) {
        if (!item || !item.id) return;
        var modal = ensureProductLocationModal();
        if (modal.hidden) modalReturnFocus.productLocationModal = document.activeElement;
        var hasLocation = Boolean(item.location && String(item.location).trim());
        modal.dataset.itemId = item.id;
        modal.querySelector('#productLocationTitle').textContent = hasLocation ? 'تعديل مكان القطعة' : 'إضافة مكان القطعة';
        modal.querySelector('.product-location-name').textContent = item.name || 'منتج';
        modal.querySelector('#productLocationInput').value = hasLocation ? String(item.location).trim() : '';
        modal.querySelector('.product-location-save').textContent = 'حفظ التعديل';
        modal.querySelector('.product-location-save').disabled = true;
        modal.querySelector('.form-error').textContent = '';
        modal.hidden = false;
        ensureModalSaveFooter(modal);
        focusModalInitialElement(modal);
    }

    function normalizeImageUrl(value) {
        if (typeof value !== 'string' || !value.trim()) return '';
        try {
            var url = new URL(value.trim());
            if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !url.hostname || url.username || url.password) return '';
            return url.href;
        } catch (error) {
            return '';
        }
    }

    var productImageObjectUrls = new Map();
    function isLocalProductImage(image) {
        return Boolean(image && (
            typeof Blob !== 'undefined' && image.blob instanceof Blob ||
            image.local === true && typeof image.localId === 'string' && image.localId
        ));
    }

    function productImageUrl(item, image, index) {
        if (typeof image === 'string') return normalizeImageUrl(image);
        if (!image || typeof image !== 'object') return '';
        if (isLocalProductImage(image) && typeof Blob !== 'undefined' && image.blob instanceof Blob) {
            var user = auth && auth.currentUser;
            var localImageKey = [user && user.uid || '', item && item.id || '', image.localId || index || 'image'].join(':');
            var cached = productImageObjectUrls.get(localImageKey);
            if (!cached || cached.blob !== image.blob) {
                if (cached) URL.revokeObjectURL(cached.url);
                cached = { blob: image.blob, url: URL.createObjectURL(image.blob) };
                productImageObjectUrls.set(localImageKey, cached);
            }
            return cached.url;
        }
        if (image.local === true) return '';
        return normalizeImageUrl(image.url);
    }

    function makeLocalProductImageId(blob) {
        if (window.XMetalLocalImageLifecycle && blob) {
            return window.XMetalLocalImageLifecycle.idForBlob(blob, window.crypto);
        }
        return window.crypto && typeof window.crypto.randomUUID === 'function'
            ? window.crypto.randomUUID()
            : Date.now().toString(36) + Math.random().toString(36).slice(2);
    }

    function localImageBlobStateKey(localId, uid) {
        return localStateKey('local-image-blob:' + encodeURIComponent(String(localId)), uid);
    }

    function registeredLocalImageBlobStateKey(localId) {
        return 'account:local-image-blob:' + encodeURIComponent(String(localId));
    }

    function getLocalImageLifecycle() {
        var store = window.XMetalGuestLocalStore;
        var lifecycle = window.XMetalLocalImageLifecycle;
        if (!store || !lifecycle ||
            typeof store.listLocalStateKeys !== 'function' ||
            typeof store.finishLocalImageCleanup !== 'function') {
            throw new Error('إدارة الصور المحلية غير متاحة في هذا المتصفح.');
        }
        return lifecycle.create({
            getState: function (uid, key) { return store.getLocalState(uid, key); },
            setState: function (uid, key, value) { return store.setLocalState(uid, key, value); },
            listStateKeys: function (uid, prefix) { return store.listLocalStateKeys(uid, prefix); },
            saveBlob: function (uid, localId, blob) {
                return store.setLocalState(uid, localImageBlobStateKey(localId, uid), blob);
            },
            blobKey: function (localId) { return registeredLocalImageBlobStateKey(localId); },
            findReferences: findLocalImageReferences,
            finishSweep: function (uid, markerKey, token, blobKey, nextMarker) {
                return store.finishLocalImageCleanup(uid, markerKey, token, blobKey, nextMarker);
            }
        });
    }

    async function saveLocalImageBlob(uid, localId, blob) {
        return getLocalImageLifecycle().stage(uid, localId, blob);
    }

    async function commitLocalImageBlobs(uid, localImages) {
        var lifecycle = getLocalImageLifecycle();
        await Promise.all((localImages || []).map(function (image) {
            return lifecycle.commit(uid, image.localId, image.token);
        }));
    }

    async function retireLocalImageBlobs(uid, images, retainedImages) {
        await getLocalImageLifecycle().retire(uid, images, retainedImages);
    }

    function collectLocalImageReferences(value, candidates, localKeyToId, referenced, seen) {
        if (!value || typeof value !== 'object' ||
            (typeof Blob !== 'undefined' && value instanceof Blob)) return;
        if (seen.has(value)) return;
        seen.add(value);
        if (Array.isArray(value)) {
            value.forEach(function (entry) {
                collectLocalImageReferences(entry, candidates, localKeyToId, referenced, seen);
            });
            return;
        }
        if (value.local === true && value.localId && candidates.has(String(value.localId))) {
            referenced.add(String(value.localId));
        }
        if (typeof value.localKey === 'string') {
            var localId = localKeyToId.get(value.localKey);
            if (localId) referenced.add(localId);
        }
        Object.keys(value).forEach(function (key) {
            collectLocalImageReferences(value[key], candidates, localKeyToId, referenced, seen);
        });
    }

    async function scanServerReferenceCollection(collectionReference, onDocuments) {
        var documentId = window.firebase.firestore.FieldPath.documentId();
        var documentCount = 0;
        var query = collectionReference.orderBy(documentId).limit(500);
        while (true) {
            var snapshot = await query.get({ source: 'server' });
            documentCount += snapshot.docs.length;
            if (documentCount > userBackupHelpers.maxDocuments) {
                throw new Error('تعذر التحقق من مراجع الصور المحلية؛ عدد السجلات يتجاوز الحد الآمن.');
            }
            await onDocuments(snapshot.docs);
            if (snapshot.docs.length < 500) break;
            query = collectionReference.orderBy(documentId)
                .startAfter(snapshot.docs[snapshot.docs.length - 1])
                .limit(500);
        }
    }

    async function findLocalImageReferences(uid, localIds) {
        if (!navigator.onLine || !db || !auth || !auth.currentUser ||
            auth.currentUser.uid !== uid || auth.currentUser.isAnonymous) {
            throw new Error('تعذر التحقق من مراجع الصور المحلية دون اتصال أو بعد تبديل الحساب.');
        }
        var candidates = new Set((localIds || []).map(String));
        var localKeyToId = new Map(Array.from(candidates, function (localId) {
            return [registeredLocalImageBlobStateKey(localId), localId];
        }));
        var referenced = new Set();
        var seen = new WeakSet();
        function scan(value) {
            collectLocalImageReferences(value, candidates, localKeyToId, referenced, seen);
        }

        scan(items);
        scan(salesInvoiceDetailsCache);
        var localStore = window.XMetalGuestLocalStore;
        scan(await localStore.getLocalState(uid, localStateKey('pos-cache', uid)));
        scan(await localStore.getLocalState(uid, localStateKey('account-profile-v1', uid)));
        try {
            var legacyCache = localStorage.getItem(CACHE_KEY);
            if (legacyCache) scan(JSON.parse(legacyCache));
        } catch (error) {
            throw new Error('تعذر فحص النسخة المحلية القديمة قبل تنظيف الصور: ' + (error.message || error));
        }
        if (referenced.size === candidates.size) return referenced;

        var userReference = db.collection('users').doc(uid);
        var profileSnapshot = await userReference.get({ source: 'server' });
        if (profileSnapshot.exists) scan(profileSnapshot.data() || {});
        if (referenced.size === candidates.size) return referenced;

        var collectionNames = userBackupHelpers.collections;
        var verificationDocumentIds = [];
        var scannedDocumentCount = 0;
        await backupMapWithConcurrency(collectionNames, 3, async function (name) {
            await scanServerReferenceCollection(userReference.collection(name), function (documents) {
                scannedDocumentCount += documents.length;
                if (scannedDocumentCount > userBackupHelpers.maxDocuments) {
                    throw new Error('تعذر التحقق من مراجع الصور المحلية؛ إجمالي السجلات يتجاوز الحد الآمن.');
                }
                documents.forEach(function (document) {
                    scan(document.data() || {});
                    if (name === 'balanceVerifications') verificationDocumentIds.push(document.id);
                });
            });
        });
        if (collectionNames.indexOf('balanceVerifications') !== -1) {
            await backupMapWithConcurrency(verificationDocumentIds, 3, async function (documentId) {
                await scanServerReferenceCollection(
                    userReference.collection('balanceVerifications').doc(documentId).collection('details'),
                    function (details) {
                        scannedDocumentCount += details.length;
                        if (scannedDocumentCount > userBackupHelpers.maxDocuments) {
                            throw new Error('تعذر التحقق من مراجع الصور المحلية؛ إجمالي السجلات يتجاوز الحد الآمن.');
                        }
                        details.forEach(function (detail) { scan(detail.data() || {}); });
                    }
                );
            });
        }
        if (!auth.currentUser || auth.currentUser.uid !== uid || auth.currentUser.isAnonymous) {
            throw new Error('تغير الحساب أثناء التحقق من مراجع الصور المحلية.');
        }
        return referenced;
    }

    function scheduleLocalImageCleanup(uid) {
        if (!navigator.onLine || !auth || !auth.currentUser ||
            auth.currentUser.uid !== uid || auth.currentUser.isAnonymous) return;
        window.setTimeout(function () {
            if (!navigator.onLine || !auth || !auth.currentUser ||
                auth.currentUser.uid !== uid || auth.currentUser.isAnonymous) return;
            Promise.resolve().then(function () {
                return getLocalImageLifecycle().sweep(uid);
            }).catch(function (error) {
                console.error('Unable to safely reconcile local product images:', error);
            });
        }, 0);
    }

    async function hydrateLocalProductImages(productItems, uid) {
        if (!window.XMetalGuestLocalStore || typeof window.XMetalGuestLocalStore.getLocalState !== 'function') return;
        var imageReads = [];
        (Array.isArray(productItems) ? productItems : []).forEach(function (item) {
            (Array.isArray(item && item.images) ? item.images : []).forEach(function (image) {
                if (!image || image.local !== true || !image.localId ||
                    (typeof Blob !== 'undefined' && image.blob instanceof Blob)) return;
                imageReads.push((async function () {
                    try {
                        var blob = await window.XMetalGuestLocalStore.getLocalState(uid, localImageBlobStateKey(image.localId, uid));
                        if (typeof Blob !== 'undefined' && blob instanceof Blob) image.blob = blob;
                        else image.localMissing = true;
                    } catch (error) {
                        image.localMissing = true;
                        console.error('Unable to restore a locally stored product image:', error);
                    }
                })());
            });
        });
        await Promise.all(imageReads);
    }

    function hydrateProductImagesInBackground(productItems, uid) {
        hydrateLocalProductImages(productItems, uid).then(function () {
            if (!isCurrentAuthUser(uid) || items !== productItems) return;
            renderProducts();
            renderInvoiceProductChoices();
            saveCache();
        }).catch(function (error) {
            console.error('Unable to hydrate cached product images:', error);
        });
    }

    async function hydrateLocalImageMetadata(value, uid) {
        if (!window.XMetalGuestLocalStore || typeof window.XMetalGuestLocalStore.getLocalState !== 'function') return value;
        var imageReads = [];
        function visit(entry) {
            if (!entry || typeof entry !== 'object') return;
            if (Array.isArray(entry)) {
                entry.forEach(visit);
                return;
            }
            var prototype = Object.getPrototypeOf(entry);
            if (prototype !== Object.prototype && prototype !== null) return;
            if (entry.local === true && (entry.localId || entry.localKey) &&
                !(typeof Blob !== 'undefined' && entry.blob instanceof Blob)) {
                imageReads.push((async function () {
                    try {
                        var stateKey = localImageBlobStateKey(entry.localId, uid);
                        if (entry.localKey) {
                            var expectedPrefix = localStateKey('local-image-blob:', uid);
                            if (typeof entry.localKey !== 'string' || entry.localKey.indexOf(expectedPrefix) !== 0 ||
                                entry.localKey.length <= expectedPrefix.length) {
                                throw new Error('معرّف الصورة المحلية غير صالح.');
                            }
                            stateKey = entry.localKey;
                        }
                        var blob = await window.XMetalGuestLocalStore.getLocalState(uid, stateKey);
                        if (typeof Blob !== 'undefined' && blob instanceof Blob) entry.blob = blob;
                        else entry.localMissing = true;
                    } catch (error) {
                        entry.localMissing = true;
                        console.error('Unable to restore a locally stored invoice image:', error);
                    }
                })());
            }
            Object.keys(entry).forEach(function (key) { visit(entry[key]); });
        }
        visit(value);
        await Promise.all(imageReads);
        return value;
    }

    function clearProductImageObjectUrls() {
        productImageObjectUrls.forEach(function (entry) { URL.revokeObjectURL(entry.url); });
        productImageObjectUrls.clear();
    }

    function validCloudinarySettings(config) {
        return /^[a-z0-9][a-z0-9-]*$/i.test(config && config.cloudName || '') &&
            /^[a-z0-9_-]+$/i.test(config && config.uploadPreset || '');
    }
    function cloudinaryConfigFromSettings(settingsData) {
        if (settingsData && settingsData.enabled === false) {
            throw new Error('رفع الصور عبر Cloudinary غير مفعّل لهذا الحساب. يُرجى التواصل مع المسؤول.');
        }
        var config = {
            cloudName: settingsData && typeof settingsData.cloudName === 'string' ? settingsData.cloudName.trim() : '',
            uploadPreset: settingsData && typeof settingsData.uploadPreset === 'string' ? settingsData.uploadPreset.trim() : ''
        };
        if (!validCloudinarySettings(config)) throw new Error('رفع الصور غير مُعدّ بعد. يُرجى التواصل مع المسؤول.');
        return config;
    }

    async function resolveCloudinaryConfig(uid) {
        var accountSnapshot = await userCollection('settings').doc('cloudinary').get();
        if (!isCurrentAuthUser(uid)) throw new Error('تغير الحساب أثناء تحميل إعدادات رفع الصور.');
        if (accountSnapshot.exists) {
            var accountSettings = accountSnapshot.data() || {};
            if (accountSettings.enabled === false) return null;
            return cloudinaryConfigFromSettings(accountSettings);
        }
        var globalSnapshot = await db.collection('system_settings').doc('cloudinary').get();
        if (!isCurrentAuthUser(uid)) throw new Error('تغير الحساب أثناء تحميل إعدادات رفع الصور.');
        if (!globalSnapshot.exists) return null;
        var globalSettings = globalSnapshot.data() || {};
        if (globalSettings.enabled === false) return null;
        return cloudinaryConfigFromSettings(globalSettings);
    }

    function localImageStorageNotice() {
        return 'ميزة رفع الصور السحابية غير مفعّلة، وسيتم تخزين الصور في التخزين المحلي للمتصفح وقد تفقد الوصول إليها في أي وقت. تواصل مع المطور للتأكد من حالة رفع الصور السحابية.';
    }

    var compressedProductImageBrand = Symbol('compressed-product-image');
    var maxCompressedProductImageSize = 100 * 1024;
    var maxProductImageDimension = 1000;

    async function decodeProductImage(file) {
        if (typeof createImageBitmap === 'function') {
            var bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
            return { source: bitmap, width: bitmap.width, height: bitmap.height, close: function () { bitmap.close(); } };
        }
        var objectUrl = URL.createObjectURL(file);
        var image = new Image();
        image.src = objectUrl;
        try {
            await image.decode();
        } catch (error) {
            image.removeAttribute('src');
            URL.revokeObjectURL(objectUrl);
            throw error;
        }
        return {
            source: image,
            width: image.naturalWidth,
            height: image.naturalHeight,
            close: function () {
                image.removeAttribute('src');
                URL.revokeObjectURL(objectUrl);
            }
        };
    }

    function canvasToJpegBlob(canvas, quality) {
        return new Promise(function (resolve, reject) {
            canvas.toBlob(function (blob) {
                if (blob) resolve(blob);
                else reject(new Error('تعذر إنشاء نسخة JPEG من الصورة.'));
            }, 'image/jpeg', quality);
        });
    }

    async function compressProductImage(file, isCancelled, rotationDegrees) {
        var decoded;
        try {
            decoded = await decodeProductImage(file);
        } catch (error) {
            throw new Error('تعذر فتح الصورة لضغطها. جرّب صورة أخرى بصيغة JPEG أو PNG أو WebP.');
        }

        async function downloadProductImageBlob(url) {
            var response;
            try {
                response = await fetch(url, { mode: 'cors', credentials: 'omit' });
            } catch (error) {
                throw new Error('تعذر تنزيل الصورة من هذا الرابط. اختر ملف الصورة لنسخه محليًا.');
            }
            if (!response.ok || response.type === 'opaque') {
                throw new Error('تعذر تنزيل الصورة من هذا الرابط. اختر ملف الصورة لنسخه محليًا.');
            }
            var blob = await response.blob();
            if (['image/jpeg', 'image/png', 'image/webp'].indexOf(blob.type) === -1) {
                throw new Error('الرابط لا يعيد صورة بصيغة JPEG أو PNG أو WebP.');
            }
            var compressed = await compressProductImage(new File([blob], 'product-image', { type: blob.type }), function () { return false; });
            return new Blob([compressed.file], { type: 'image/jpeg' });
        }
        var rotation = ((Number(rotationDegrees) || 0) % 360 + 360) % 360;
        var swapsDimensions = rotation === 90 || rotation === 270;
        if (!Number.isFinite(decoded.width) || !Number.isFinite(decoded.height) || decoded.width < 1 || decoded.height < 1) {
            decoded.close();
            throw new Error('تعذر تحديد أبعاد الصورة لضغطها.');
        }
        var scale = Math.min(1, maxProductImageDimension / decoded.width, maxProductImageDimension / decoded.height);
        var width = Math.max(1, Math.round(decoded.width * scale));
        var height = Math.max(1, Math.round(decoded.height * scale));
        var canvas = document.createElement('canvas');
        var context = canvas.getContext('2d', { alpha: false });
        if (!context) {
            decoded.close();
            throw new Error('تعذر تجهيز الصورة لضغطها على هذا الجهاز.');
        }
        var quality = 0.86;
        try {
            for (var attempt = 0; attempt < 80; attempt += 1) {
                if (isCancelled()) throw new Error('تم إلغاء ضغط الصورة.');
                canvas.width = swapsDimensions ? height : width;
                canvas.height = swapsDimensions ? width : height;
                context.fillStyle = '#fff';
                context.fillRect(0, 0, canvas.width, canvas.height);
                context.save();
                context.translate(canvas.width / 2, canvas.height / 2);
                context.rotate(rotation * Math.PI / 180);
                context.drawImage(decoded.source, -width / 2, -height / 2, width, height);
                context.restore();
                var blob = await canvasToJpegBlob(canvas, quality);
                if (blob.size <= maxCompressedProductImageSize) {
                    var baseName = file.name.replace(/\.[^.]+$/, '') || 'product-image';
                    var compressedFile = new File([blob], baseName + '.jpg', { type: 'image/jpeg', lastModified: Date.now() });
                    if (compressedFile.size <= maxCompressedProductImageSize) {
                        return { file: compressedFile, [compressedProductImageBrand]: true };
                    }
                    throw new Error('تعذر ضغط الصورة إلى 100 KB أو أقل. اختر صورة أصغر أو أقل دقة.');
                }
                var sizeRatio = Math.sqrt(maxCompressedProductImageSize / blob.size);
                var nextQuality = quality * Math.min(0.9, sizeRatio * 0.9);
                if (nextQuality >= 0.12) {
                    quality = nextQuality;
                } else {
                    var resizeFactor = Math.max(0.5, Math.min(0.85, sizeRatio * 0.9));
                    var nextScale = Math.min(width / decoded.width, height / decoded.height) * resizeFactor;
                    var nextWidth = Math.max(1, Math.round(decoded.width * nextScale));
                    var nextHeight = Math.max(1, Math.round(decoded.height * nextScale));
                    if (nextWidth === width && nextHeight === height) {
                        throw new Error('تعذر ضغط الصورة إلى 100 KB أو أقل. اختر صورة أصغر أو أقل دقة.');
                    }
                    width = nextWidth;
                    height = nextHeight;
                    quality = 0.86;
                }
                await new Promise(function (resolve) { setTimeout(resolve, 0); });
            }
            throw new Error('تعذر ضغط الصورة إلى 100 KB أو أقل. اختر صورة أصغر أو أقل دقة.');
        } catch (error) {
            if (error instanceof Error && /^[\u0600-\u06FF]/.test(error.message)) throw error;
            throw new Error('حدث خطأ أثناء ضغط الصورة. جرّب صورة أخرى.');
        } finally {
            canvas.width = 0;
            canvas.height = 0;
            decoded.close();
        }
    }

    function uploadProductImage(image, config, onProgress) {
        if (!image || image[compressedProductImageBrand] !== true || image.file.type !== 'image/jpeg' || image.file.size > maxCompressedProductImageSize) {
            throw new Error('تم إيقاف الرفع لأن الصورة المضغوطة يجب ألا تتجاوز 100 KB.');
        }
        var formData = new FormData();
        formData.append('file', image.file);
        formData.append('upload_preset', config.uploadPreset);
        var request = new XMLHttpRequest();
        request.open('POST', 'https://api.cloudinary.com/v1_1/' + encodeURIComponent(config.cloudName) + '/image/upload');
        request.timeout = 120000;
        var settled = false, resolveUpload, rejectUpload;
        var promise = new Promise(function (resolve, reject) { resolveUpload = resolve; rejectUpload = reject; });
        function finish(error, url) {
            if (settled) return;
            settled = true;
            request.upload.removeEventListener('progress', handleProgress);
            request.removeEventListener('load', handleLoad);
            request.removeEventListener('error', handleError);
            request.removeEventListener('abort', handleAbort);
            request.removeEventListener('timeout', handleTimeout);
            if (error) rejectUpload(error);
            else resolveUpload(url);
        }
        function handleProgress(event) {
            if (event.lengthComputable) onProgress(Math.round(event.loaded / event.total * 100));
        }
        function handleLoad() {
            var response;
            try { response = JSON.parse(request.responseText); }
            catch (error) { finish(new Error('استجابة Cloudinary غير صالحة.')); return; }
            if (request.status < 200 || request.status >= 300) {
                finish(new Error(response.error && response.error.message || 'رفض Cloudinary عملية رفع الصورة.'));
                return;
            }
            var secureUrl = normalizeImageUrl(response.secure_url);
            if (!secureUrl || secureUrl.indexOf('https://') !== 0) {
                finish(new Error('لم يُرجع Cloudinary رابطًا آمنًا صالحًا للصورة.'));
                return;
            }
            finish(null, secureUrl);
        }
        function handleError() { finish(new Error('تعذر الاتصال بخدمة Cloudinary.')); }
        function handleAbort() { finish(new Error('تم إلغاء رفع الصورة.')); }
        function handleTimeout() { finish(new Error('انتهت مهلة رفع الصورة. تحقق من الاتصال وحاول مجددًا.')); }
        request.upload.addEventListener('progress', handleProgress);
        request.addEventListener('load', handleLoad);
        request.addEventListener('error', handleError);
        request.addEventListener('abort', handleAbort);
        request.addEventListener('timeout', handleTimeout);
        try { request.send(formData); }
        catch (error) { finish(new Error('تعذر بدء رفع الصورة.')); }
        return { promise: promise, abort: function () { if (!settled) request.abort(); } };
    }

    function renderBulkInvoiceReferenceImages(modal) {
        var container = modal.querySelector('#bulkInvoiceReferenceImages');
        var busy = modal.dataset.bulkInvoiceReferenceBusy === 'true';
        container.innerHTML = bulkInvoiceReferenceImages.map(function (image, index) {
            var imageNumber = index + 1;
            return '<div class="bulk-invoice-reference-image">' +
                '<div class="bulk-invoice-reference-preview"><a class="bulk-invoice-reference-image-link" href="' + esc(image.previewUrl) + '" target="_blank" rel="noopener noreferrer" aria-label="عرض صورة الفاتورة ' + imageNumber + '">' +
                '<img src="' + esc(image.previewUrl) + '" alt="صورة الفاتورة ' + imageNumber + '"></a>' +
                '<button type="button" class="bulk-invoice-reference-remove" data-bulk-reference-remove="' + esc(image.id) + '" aria-label="حذف صورة الفاتورة ' + imageNumber + '" title="حذف الصورة"' + (busy ? ' disabled' : '') + '><i class="fas fa-trash" aria-hidden="true"></i></button></div>' +
                '</div>';
        }).join('') +
            (bulkInvoiceReferenceImages.length
                ? '<button type="button" class="bulk-invoice-reference-add" data-bulk-reference-add aria-label="إضافة صورة أخرى" title="إضافة صورة أخرى"' + (busy ? ' disabled' : '') + '>+</button>'
                : '');
    }

    function createBulkProductDraft() {
        bulkProductDraftSequence += 1;
        return {
            id: String(bulkProductDraftSequence),
            itemId: '',
            isRegistered: false,
            name: '',
            note: '',
            purchasePrice: '',
            purchaseCurrency: defaultCurrencyMode('purchase'),
            salePrice: '',
            saleCurrency: defaultCurrencyMode('sale'),
            quantity: ''
        };
    }

    function restoreBulkProductDraft(savedDraft, defaultCurrencyModeValue, exchangeRate) {
        var draft = createBulkProductDraft();
        draft.isRegistered = savedDraft.isRegistered === true && typeof savedDraft.itemId === 'string';
        draft.itemId = draft.isRegistered ? savedDraft.itemId : '';
        draft.name = typeof savedDraft.name === 'string' ? savedDraft.name : '';
        draft.note = typeof savedDraft.note === 'string' ? savedDraft.note : '';
        ['purchasePrice', 'salePrice', 'quantity'].forEach(function (field) {
            var value = savedDraft[field];
            draft[field] = value === null || value === undefined ? '' : String(value);
        });
        ['purchase', 'sale'].forEach(function (field) {
            var priceField = field + 'Price';
            var currencyField = field + 'Currency';
            var savedMode = savedDraft[currencyField] === 'secondary' || savedDraft[currencyField] === 'primary'
                ? savedDraft[currencyField]
                : defaultCurrencyModeValue;
            var enteredPrice = bulkDraftNumber(draft, priceField);
            if (savedMode === 'secondary' && enteredPrice !== null && Number.isFinite(exchangeRate) && exchangeRate > 0) {
                var primaryPrice = enteredPrice / exchangeRate;
                draft[priceField] = String(secondaryCurrencyEnabled()
                    ? valueFromPrimary(primaryPrice, 'secondary')
                    : primaryPrice);
            } else if (savedMode === 'secondary' && enteredPrice !== null) {
                draft[priceField] = '';
                draft.currencyRateMissing = true;
            }
            draft[currencyField] = savedMode === 'secondary' && secondaryCurrencyEnabled() ? 'secondary' : 'primary';
        });
        return draft;
    }

    function normalizeProductName(name) {
        return String(name || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase();
    }

    function findExistingProductByName(name) {
        var normalizedName = normalizeProductName(name);
        if (!normalizedName) return null;
        return items.find(function (item) { return item && normalizeProductName(item.name) === normalizedName; }) || null;
    }

    function existingProductNameConflictMessage() {
        return 'هذا المنتج مسجل بالفعل.';
    }

    function updateSingleProductNameConflict(modal) {
        var input = modal.querySelector('#adminProductName');
        var error = modal.querySelector('#locationEditError');
        var editButton = modal.querySelector('#editExistingProductButton');
        if (!input || !error || !editButton) return;
        var isNewProduct = modal.dataset.mode === 'create' && modal.dataset.productEntryMode !== 'bulk';
        var isEditingProduct = modal.dataset.mode === 'edit';
        var editingItem = isEditingProduct ? items.find(function (item) { return item && String(item.id) === String(modal.dataset.itemId); }) : null;
        var nameUnchanged = Boolean(editingItem) && normalizeProductName(input.value) === normalizeProductName(editingItem.name);
        var duplicate = isNewProduct || (isEditingProduct && !nameUnchanged) ? findExistingProductByName(input.value) : null;
        if (isEditingProduct && duplicate && String(duplicate.id) === String(modal.dataset.itemId)) duplicate = null;
        if (duplicate) {
            error.textContent = isNewProduct ? existingProductNameConflictMessage() : 'اسم المنتج مستخدم من قبل منتج آخر.';
            editButton.hidden = !isNewProduct;
            editButton.dataset.itemId = isNewProduct ? String(duplicate.id) : '';
        } else {
            if (error.textContent === existingProductNameConflictMessage() || error.textContent === 'اسم المنتج مستخدم من قبل منتج آخر.') error.textContent = '';
            editButton.hidden = true;
            editButton.dataset.itemId = '';
        }
    }

    function setLocationProductRestockMode(modal, item, persistState) {
        modal.dataset.restockMode = 'true';
        modal.querySelector('.admin-edit-fields').classList.add('is-restocking-product');
        modal.querySelector('#adminQuantityLabel').textContent = 'الكمية المشتراة الجديدة';
        modal.querySelector('#adminQuantityStock').textContent = 'المخزون الحالي: ' + money(number(item.quantity) || 0);
        modal.querySelector('#adminQuantityStock').hidden = false;
        modal.querySelector('#adminQuantityHelp').hidden = false;
        modal.querySelector('#adminQuantity').value = '';
        modal.querySelector('.location-edit-save').textContent = 'حفظ التعديل';
        modal.querySelector('#locationEditEyebrow').textContent = 'تعديل منتج مسجل وإضافة كمية';
        updateSingleProductNameConflict(modal);
        if (persistState !== false) saveUiState();
    }

    function resetLocationProductRestockMode(modal) {
        modal.dataset.restockMode = 'false';
        modal.querySelector('.admin-edit-fields').classList.remove('is-restocking-product');
        modal.querySelector('#adminQuantityLabel').textContent = 'الكمية';
        modal.querySelector('#adminQuantityStock').hidden = true;
        modal.querySelector('#adminQuantityHelp').hidden = true;
        var editButton = modal.querySelector('#editExistingProductButton');
        editButton.hidden = true;
        editButton.dataset.itemId = '';
    }

    function createRegisteredBulkProductDraft(item) {
        bulkProductDraftSequence += 1;
        function priceInput(value, currencyMode) {
            var primaryPrice = number(value);
            if (primaryPrice === null) return '';
            var displayedPrice = valueFromPrimary(primaryPrice, currencyMode);
            return Number.isFinite(displayedPrice) ? String(Number(displayedPrice.toFixed(2))) : '';
        }
        var purchaseCurrency = defaultCurrencyMode('purchase');
        var saleCurrency = defaultCurrencyMode('sale');
        return {
            id: String(bulkProductDraftSequence),
            itemId: String(item.id),
            isRegistered: true,
            name: String(item.name || 'منتج'),
            note: '',
            purchasePrice: priceInput(item.purchasePrice, purchaseCurrency),
            purchaseCurrency: purchaseCurrency,
            salePrice: priceInput(item.salePrice, saleCurrency),
            saleCurrency: saleCurrency,
            quantity: '1'
        };
    }

    function bulkDraftNumber(draft, field) {
        var value = draft && draft[field] !== null && draft[field] !== undefined ? String(draft[field]).trim() : '';
        return value ? number(value) : null;
    }

    function bulkProductDraftIsEmpty(draft) {
        return !draft.isRegistered && !String(draft.name || '').trim() &&
            ['note', 'purchasePrice', 'salePrice', 'quantity'].every(function (field) {
                return !String(draft[field] === null || draft[field] === undefined ? '' : draft[field]).trim();
            });
    }

    function bulkProductDuplicateConflict(draft) {
        if (draft.isRegistered) return null;
        var normalizedName = normalizeProductName(draft.name);
        if (!normalizedName) return null;
        var existingItem = findExistingProductByName(draft.name);
        if (existingItem) return { type: 'registered', item: existingItem };
        var duplicateDraft = bulkProductDrafts.find(function (other) {
            return other.id !== draft.id && !other.isRegistered && normalizeProductName(other.name) === normalizedName;
        });
        return duplicateDraft ? { type: 'invoice', draft: duplicateDraft } : null;
    }

    function bulkProductHasBelowCost(draft) {
        var purchasePrice = bulkDraftNumber(draft, 'purchasePrice');
        var salePrice = bulkDraftNumber(draft, 'salePrice');
        if (purchasePrice === null || salePrice === null) return false;
        var purchasePricePrimary = valueToPrimary(purchasePrice, draft.purchaseCurrency);
        var salePricePrimary = valueToPrimary(salePrice, draft.saleCurrency);
        return purchasePricePrimary !== null && salePricePrimary !== null && salePricePrimary < purchasePricePrimary;
    }

    function updateBulkProductProfitLabel(row, draft) {
        var label = row.querySelector('[data-bulk-product-profit]');
        if (!label) return;
        var purchasePrice = bulkDraftNumber(draft, 'purchasePrice');
        var salePrice = bulkDraftNumber(draft, 'salePrice');
        var purchasePricePrimary = purchasePrice === null ? null : valueToPrimary(purchasePrice, draft.purchaseCurrency);
        var salePricePrimary = salePrice === null ? null : valueToPrimary(salePrice, draft.saleCurrency);
        if (purchasePricePrimary === null || salePricePrimary === null || purchasePricePrimary <= 0) {
            label.textContent = ' —';
            label.classList.remove('negative-profit');
            return;
        }
        var percent = Math.round(((salePricePrimary - purchasePricePrimary) / purchasePricePrimary) * 100);
        label.textContent = ' ' + (percent < 0 ? '-' : '') + money(Math.abs(percent)) + '%';
        label.classList.toggle('negative-profit', percent < 0);
    }

    function updateBulkProductCurrencyPreview(row, draft, field) {
        var preview = row.querySelector('[data-bulk-currency-preview="' + field + '"]');
        if (!preview) return;
        var amount = bulkDraftNumber(draft, field);
        if (!secondaryCurrencyEnabled() || amount === null) {
            preview.hidden = true;
            preview.textContent = '';
            return;
        }
        var currencyField = field === 'purchasePrice' ? 'purchaseCurrency' : 'saleCurrency';
        var mode = effectiveCurrencyMode(draft[currencyField]);
        var counterpart = mode === 'secondary' ? primary(amount) : secondary(amount);
        preview.textContent = '≈ ' + price(counterpart) + ' ' + (mode === 'secondary' ? '$' : secondaryCurrencyName());
        preview.hidden = false;
    }

    function bulkProductRowErrorMessage(draft) {
        var conflict = bulkProductDuplicateConflict(draft);
        if (conflict) return conflict.type === 'registered' ? 'هذا المنتج مسجل بالفعل' : 'الاسم مكرر في الفاتورة';
        return '';
    }

    function updateBulkProductRowStatus(row, draft) {
        var conflict = bulkProductDuplicateConflict(draft);
        var feedback = row.querySelector('.bulk-product-row-feedback');
        var error = row.querySelector('.bulk-product-row-error');
        var useExistingButton = row.querySelector('.bulk-product-use-existing');
        var belowCostWarning = row.querySelector('.bulk-product-below-cost-warning');
        var message = bulkProductRowErrorMessage(draft);
        var hasBelowCost = bulkProductHasBelowCost(draft);
        row.classList.toggle('has-below-cost', hasBelowCost);
        row.classList.toggle('has-product-conflict', Boolean(conflict));
        if (feedback) feedback.hidden = !message;
        if (error) {
            error.textContent = message;
            error.hidden = !message;
            error.classList.toggle('is-duplicate', Boolean(conflict));
        }
        if (useExistingButton) useExistingButton.hidden = !(conflict && conflict.type === 'registered');
        if (belowCostWarning) belowCostWarning.hidden = !hasBelowCost;
        updateBulkProductProfitLabel(row, draft);
        updateBulkProductCurrencyPreview(row, draft, 'purchasePrice');
        updateBulkProductCurrencyPreview(row, draft, 'salePrice');
    }

    function updateBulkProductRowsStatus(modal) {
        modal.querySelectorAll('.bulk-product-row').forEach(function (row, index) {
            if (bulkProductDrafts[index]) updateBulkProductRowStatus(row, bulkProductDrafts[index]);
        });
    }

    function updateBulkInvoiceSummary(modal) {
        var productCount = modal.querySelector('#bulkInvoiceTotalProducts');
        var pieceCount = modal.querySelector('#bulkInvoiceTotalPieces');
        var totalPrice = modal.querySelector('#bulkInvoiceTotalPrice');
        if (!productCount || !pieceCount || !totalPrice) return;
        var drafts = bulkProductDrafts.filter(function (draft) { return !bulkProductDraftIsEmpty(draft); });
        var totalPieces = 0;
        var totalPurchasePrimary = 0;
        var validPieces = true;
        var validPrice = true;
        drafts.forEach(function (draft) {
            var quantity = bulkDraftNumber(draft, 'quantity');
            if (quantity !== null && quantity >= 0) {
                totalPieces += quantity;
                if (!Number.isFinite(totalPieces)) validPieces = false;
            }
            var purchasePrice = bulkDraftNumber(draft, 'purchasePrice');
            if (quantity === null || quantity < 0 || purchasePrice === null || purchasePrice < 0) return;
            var purchasePricePrimary = valueToPrimary(purchasePrice, draft.purchaseCurrency);
            var lineTotal = purchasePricePrimary === null ? null : purchasePricePrimary * quantity;
            if (lineTotal === null || !Number.isFinite(lineTotal)) {
                validPrice = false;
                return;
            }
            totalPurchasePrimary += lineTotal;
            if (!Number.isFinite(totalPurchasePrimary)) validPrice = false;
        });
        productCount.textContent = money(drafts.length);
        pieceCount.textContent = validPieces ? money(totalPieces) : '—';
        var formattedTotalPrice = price(totalPurchasePrimary) + ' $';
        if (secondaryCurrencyEnabled()) {
            formattedTotalPrice += ' / ' + price(totalPurchasePrimary * currency.exchangeRate) + ' ' + secondaryCurrencyName();
        }
        totalPrice.textContent = validPrice ? formattedTotalPrice : '—';
    }

    function updateBulkRegisteredProductToggle(modal) {
        var label = modal.querySelector('#bulkRegisteredProductDropdownToggle .invoice-product-dropdown-label');
        if (!label) return;
        var count = bulkProductDrafts.filter(function (draft) { return draft.isRegistered; }).length;
        label.textContent = count ? 'إضافة منتجات مسجلة · المحدد: ' + count : 'إضافة منتجات مسجلة';
    }

    function renderBulkRegisteredProductChoices(modal) {
        var container = modal.querySelector('#bulkRegisteredProductChoices');
        if (!container) return;
        updateBulkRegisteredProductToggle(modal);
        var search = String(modal.querySelector('#bulkRegisteredProductSearch').value || '').trim().toLocaleLowerCase();
        var matchingItems = (Array.isArray(items) ? items : []).filter(function (item) {
            var code = purchaseOrderProductCode(item);
            return item && item.id !== null && item.id !== undefined &&
                (!search || [item.name, code].some(function (value) {
                    return String(value || '').toLocaleLowerCase().indexOf(search) !== -1;
                }));
        });
        var results = purchaseOrderHelpers.sortProducts(matchingItems, bulkRegisteredProductSortMode).slice(0, 60);
        var status = modal.querySelector('#bulkRegisteredProductStatus');
        status.textContent = 'حدد المنتجات التي اشتريتها وقم بتعديلها بعد الانتهاء.';
        if (!matchingItems.length) {
            container.innerHTML = '<p class="purchase-order-results-empty">' +
                (search ? 'لا توجد منتجات تطابق البحث.' : 'لا توجد منتجات مسجلة.') +
                '</p>';
            return;
        }
        container.innerHTML = results.map(function (item) {
            var itemId = String(item.id);
            var registeredDraft = bulkProductDrafts.find(function (draft) {
                return draft.isRegistered && String(draft.itemId) === itemId;
            });
            var stock = number(item.quantity) || 0;
            var addedQuantity = registeredDraft ? bulkDraftNumber(registeredDraft, 'quantity') : 0;
            var totalAfter = addedQuantity === null ? null : stock + addedQuantity;
            var name = String(item.name || 'منتج');
            var added = Boolean(registeredDraft);
            return '<div class="purchase-order-product-result bulk-registered-product-result' +
                (stock <= 0 ? ' is-out-of-stock' : '') + (added ? ' is-added' : '') + '">' +
                '<div><strong>' + esc(name) + '</strong><small>سعر الشراء: ' + formatCurrentPriceInline(item.purchasePrice, true) +
                '</small><small>الكمية المتوفرة قبل: ' + esc(money(stock)) +
                '</small><small>الكمية الإجمالية بعد: ' + esc(totalAfter === null ? '—' : money(totalAfter)) +
                '</small></div><button type="button" class="bulk-registered-product-add' + (added ? ' is-added' : '') +
                '" data-add-bulk-registered-product="' + esc(itemId) + '" aria-label="' +
                (added
                    ? 'أضف وحدة أخرى من ' + esc(name) + '؛ الكمية المضافة حاليًا ' + esc(addedQuantity === null ? '—' : money(addedQuantity))
                    : 'أضف وحدة واحدة من ' + esc(name)) +
                '">' + (added
                    ? 'مضاف +' + (addedQuantity === null ? '—' : money(addedQuantity))
                    : 'إضافة +1') + '</button></div>';
        }).join('');
    }

    function setBulkRegisteredProductSort(modal, mode) {
        bulkRegisteredProductSortMode = mode === 'stock-asc' ? 'stock-asc' : 'name-asc';
        var sortedByQuantity = bulkRegisteredProductSortMode === 'stock-asc';
        var toggle = modal.querySelector('#bulkRegisteredProductSortToggle');
        toggle.innerHTML = sortedByQuantity
            ? '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 6h8M4 11h6M4 16h4M18 5v14m-3-3 3 3 3-3"></path></svg>'
            : '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 18 9 6l5 12M6 14h6M16 7h5l-5 5h5"></path></svg>';
        toggle.setAttribute('aria-label', sortedByQuantity
            ? 'الترتيب حسب الكمية من الأقل إلى الأكثر'
            : 'الترتيب حسب الاسم');
        toggle.setAttribute('aria-pressed', String(sortedByQuantity));
        renderBulkRegisteredProductChoices(modal);
    }

    function openBulkRegisteredProductDropdown(modal, searchTerm) {
        var dropdown = modal.querySelector('#bulkRegisteredProductDropdown');
        var toggle = modal.querySelector('#bulkRegisteredProductDropdownToggle');
        var search = modal.querySelector('#bulkRegisteredProductSearch');
        dropdown.hidden = false;
        toggle.setAttribute('aria-expanded', 'true');
        search.value = searchTerm || '';
        renderBulkRegisteredProductChoices(modal);
    }

    function addBulkRegisteredProduct(modal, item, replacingDraftId) {
        var existingDraft = bulkProductDrafts.find(function (draft) {
            return draft.isRegistered && String(draft.itemId) === String(item.id);
        });
        var replacingIndex = replacingDraftId
            ? bulkProductDrafts.findIndex(function (draft) { return draft.id === replacingDraftId && !draft.isRegistered; })
            : -1;
        if (replacingIndex === -1 && !replacingDraftId) {
            replacingIndex = bulkProductDrafts.findIndex(bulkProductDraftIsEmpty);
        }
        if (existingDraft) {
            if (replacingIndex !== -1) {
                var existingQuantity = bulkDraftNumber(existingDraft, 'quantity');
                var replacementQuantity = bulkDraftNumber(bulkProductDrafts[replacingIndex], 'quantity');
                if (replacementQuantity !== null) {
                    var mergedQuantity = (existingQuantity === null ? 0 : existingQuantity) + replacementQuantity;
                    if (!Number.isFinite(mergedQuantity)) return false;
                    existingDraft.quantity = String(mergedQuantity);
                } else if (!replacingDraftId) {
                    var incrementedQuantity = (existingQuantity === null ? 0 : existingQuantity) + 1;
                    if (!Number.isFinite(incrementedQuantity)) return false;
                    existingDraft.quantity = String(incrementedQuantity);
                }
                delete bulkProductExpandedDrafts[bulkProductDrafts[replacingIndex].id];
                bulkProductDrafts.splice(replacingIndex, 1);
            } else if (!replacingDraftId) {
                var nextQuantity = (bulkDraftNumber(existingDraft, 'quantity') || 0) + 1;
                if (!Number.isFinite(nextQuantity)) return false;
                existingDraft.quantity = String(nextQuantity);
            }
            return true;
        }
        var registeredDraft = createRegisteredBulkProductDraft(item);
        if (replacingIndex !== -1) {
            registeredDraft.quantity = bulkProductDrafts[replacingIndex].quantity;
            delete bulkProductExpandedDrafts[bulkProductDrafts[replacingIndex].id];
            bulkProductDrafts[replacingIndex] = registeredDraft;
        } else {
            if (bulkProductDrafts.length >= MAX_BULK_PRODUCTS) return false;
            bulkProductDrafts.push(registeredDraft);
        }
        return true;
    }

    function bulkProductPriceFieldMarkup(draft, field, label) {
        var productId = esc(draft.id);
        var inputId = 'bulkProduct' + (field === 'purchasePrice' ? 'Purchase' : 'Sale') + '-' + productId;
        var currencyField = field === 'purchasePrice' ? 'purchaseCurrency' : 'saleCurrency';
        var currencyMode = effectiveCurrencyMode(draft[currencyField] || defaultCurrencyMode(field === 'purchasePrice' ? 'purchase' : 'sale'));
        var currencyLabelId = field === 'purchasePrice' ? 'purchase' : 'sale';
        var currencyToggleLabel = field === 'purchasePrice' ? 'سعر الشراء' : 'سعر البيع';
        return '<label class="bulk-product-price-field" for="' + inputId + '"><span class="bulk-product-field-heading"><span class="bulk-product-' + currencyLabelId + '-label">' + label + '</span><span class="bulk-product-currency"><span data-bulk-product-currency-label="' + currencyField + '" data-bulk-product-id="' + productId + '">' + esc(currencyLabel(currencyMode)) + '</span></span>' +
            (field === 'salePrice' ? '<small class="admin-live-profit" data-bulk-product-profit> —</small>' : '') + '</span>' +
            '<div class="admin-currency-input bulk-product-currency-input"><input id="' + inputId + '" type="text" inputmode="decimal" enterkeyhint="next" required data-currency-amount-input data-bulk-product-field="' + field + '" data-bulk-product-id="' + productId + '" value="' + esc(currencyAmountInputValue(draft[field])) + '">' +
            '<button type="button" data-bulk-currency-toggle="' + currencyField + '" data-bulk-product-id="' + productId + '" aria-label="تبديل عملة ' + currencyToggleLabel + '" ' + (secondaryCurrencyEnabled() ? '' : 'hidden') + '>⇄</button></div>' +
            '<small class="admin-currency-preview bulk-product-currency-preview" data-bulk-currency-preview="' + field + '" aria-live="polite" hidden></small></label>';
    }

    function setBulkProductRowExpanded(modal, toggle, expanded) {
        var productId = toggle.dataset.toggleBulkProduct;
        var details = modal.querySelector('[data-bulk-product-details="' + productId + '"]');
        if (!details) return false;
        if (expanded) {
            modal.querySelectorAll('[data-toggle-bulk-product][aria-expanded="true"]').forEach(function (otherToggle) {
                if (otherToggle !== toggle) setBulkProductRowExpanded(modal, otherToggle, false);
            });
        }
        if (expanded) bulkProductExpandedDrafts[productId] = true;
        else delete bulkProductExpandedDrafts[productId];
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.setAttribute('aria-label', (expanded ? 'طي تفاصيل ' : 'فتح تفاصيل ') + (toggle.dataset.productName || 'المنتج'));
        details.hidden = !expanded;
        toggle.closest('.bulk-product-row').classList.toggle('is-expanded', expanded);
        return true;
    }

    function updateBulkProductRowSummary(row, draft, index) {
        var name = row.querySelector('[data-bulk-product-summary-name]');
        var quantity = row.querySelector('[data-bulk-product-summary-quantity]');
        var quantityValue = bulkDraftNumber(draft, 'quantity');
        if (name) name.textContent = String(draft.name || '').trim() || 'منتج ' + (index + 1);
        if (quantity) {
            quantity.textContent = quantityValue === null
                ? String(draft.quantity || '').trim() || '—'
                : money(quantityValue);
        }
        var toggle = row.querySelector('[data-toggle-bulk-product]');
        if (toggle) {
            toggle.dataset.productName = String(draft.name || '').trim() || 'المنتج ' + (index + 1);
            toggle.setAttribute('aria-label', (toggle.getAttribute('aria-expanded') === 'true' ? 'طي تفاصيل ' : 'فتح تفاصيل ') + toggle.dataset.productName);
        }
    }

    function renderBulkProductRows(modal) {
        var container = modal.querySelector('#bulkProductRows');
        container.innerHTML = bulkProductDrafts.map(function (draft, index) {
            var rowNumber = index + 1;
            var productId = esc(draft.id);
            var productName = String(draft.name || '').trim() || 'منتج ' + rowNumber;
            var hasBelowCost = bulkProductHasBelowCost(draft);
            var conflict = bulkProductDuplicateConflict(draft);
            var errorMessage = bulkProductRowErrorMessage(draft);
            var quantityId = 'bulkProductQuantity-' + draft.id;
            var detailsId = 'bulkProductDetails-' + draft.id;
            var summaryQuantity = bulkDraftNumber(draft, 'quantity');
            var expanded = bulkProductExpandedDrafts[draft.id] === true;
            var quantityInput = '<input id="' + esc(quantityId) + '" type="number" min="0" step="any" inputmode="decimal" enterkeyhint="next" required data-bulk-product-field="quantity" data-bulk-product-id="' + productId + '" value="' + esc(draft.quantity) + '"' +
                (draft.isRegistered ? ' aria-label="الكمية المشتراة الجديدة"' : '') + '>';
            var registeredItem = draft.isRegistered
                ? items.find(function (item) { return item && String(item.id) === String(draft.itemId); })
                : null;
            var quantityField = draft.isRegistered
                ? '<div class="bulk-product-quantity-field"><div class="bulk-product-field-heading is-registered-quantity"><span class="bulk-product-quantity-label-group"><label class="bulk-product-quantity-label" for="' + esc(quantityId) + '">الكمية المشتراة الجديدة</label><button type="button" class="bulk-product-quantity-help" data-bulk-quantity-help aria-label="معلومة عن الكمية المشتراة الجديدة">؟</button></span><small class="bulk-product-available-stock">المخزون الحالي: ' + esc(money(number(registeredItem && registeredItem.quantity) || 0)) + '</small></div>' + quantityInput + '</div>'
                : '<label for="' + esc(quantityId) + '"><span class="bulk-product-field-heading">الكمية</span>' + quantityInput + '</label>';
            var noteField = draft.isRegistered ? '' :
                '<label class="bulk-product-note-field" for="bulkProductNote-' + productId + '"><span class="bulk-product-field-heading">ملاحظة</span><input id="bulkProductNote-' + productId + '" type="text" maxlength="40" autocomplete="off" enterkeyhint="next" data-bulk-product-field="note" data-bulk-product-id="' + productId + '" value="' + esc(draft.note || '') + '" placeholder="ملاحظة اختيارية للمنتج"></label>';
            return '<article class="bulk-product-row' + (expanded ? ' is-expanded' : '') + (hasBelowCost ? ' has-below-cost' : '') + (conflict ? ' has-product-conflict' : '') + (draft.isRegistered ? ' is-registered' : '') + '" data-bulk-product-row="' + productId + '" aria-labelledby="bulkProductTitle-' + productId + '">' +
                '<div class="purchase-order-line-summary bulk-product-line-summary"><button class="purchase-order-line-toggle bulk-product-line-toggle" type="button" data-toggle-bulk-product="' + productId +
                '" data-product-name="' + esc(productName) + '" aria-expanded="' + String(expanded) + '" aria-controls="' + detailsId + '" aria-label="' +
                (expanded ? 'طي تفاصيل ' : 'فتح تفاصيل ') + esc(productName) + '">' +
                '<span class="purchase-order-line-summary-name" id="bulkProductTitle-' + productId + '" data-bulk-product-summary-name>' + esc(productName) + '</span>' +
                '<span class="purchase-order-line-summary-quantity">الكمية: <bdi data-bulk-product-summary-quantity>' +
                esc(summaryQuantity === null ? String(draft.quantity || '').trim() || '—' : money(summaryQuantity)) + '</bdi></span>' +
                '<i class="fas fa-chevron-down purchase-order-line-chevron" aria-hidden="true"></i></button>' +
                (draft.isRegistered || bulkProductDrafts.length > 1 ? '<button type="button" class="purchase-order-line-remove bulk-remove-product-row" data-remove-bulk-product="' + productId + '" aria-label="حذف ' + esc(productName) +
                ' من الفاتورة"><i class="fas fa-trash" aria-hidden="true"></i></button>' : '') + '</div>' +
                '<div class="bulk-product-line-details" id="' + detailsId + '" data-bulk-product-details="' + productId + '"' + (expanded ? '' : ' hidden') + '>' +
                '<header class="bulk-product-row-header"><strong><span class="bulk-product-row-index" aria-hidden="true">' + String(rowNumber).padStart(2, '0') + '</span><span>منتج ' + rowNumber + '</span>' +
                (draft.isRegistered ? '<span class="bulk-product-registered-badge">منتج مسجل</span>' : '') + '</strong>' +
                '<div class="bulk-product-row-feedback"' + (errorMessage ? '' : ' hidden') + '>' +
                '<small class="bulk-product-row-error" role="status"' + (errorMessage ? '' : ' hidden') + '>' + esc(errorMessage) + '</small>' +
                '<button type="button" class="bulk-product-use-existing" data-use-registered-product="' + productId + '"' + (conflict && conflict.type === 'registered' ? '' : ' hidden') + '>إضغط لتأكيده</button></div></header>' +
                '<div class="bulk-product-fields">' +
                '<label for="bulkProductName-' + productId + '"><span class="bulk-product-field-heading">اسم المنتج</span><input id="bulkProductName-' + productId + '" type="text" maxlength="200" autocomplete="off" enterkeyhint="next" required data-bulk-product-field="name" data-bulk-product-id="' + productId + '" value="' + esc(draft.name) + '"' + (draft.isRegistered ? ' readonly aria-readonly="true"' : '') + '></label>' +
                bulkProductPriceFieldMarkup(draft, 'purchasePrice', 'سعر الشراء') +
                bulkProductPriceFieldMarkup(draft, 'salePrice', 'سعر البيع') +
                quantityField +
                noteField +
                '</div><p class="bulk-product-below-cost-warning" role="status"' + (hasBelowCost ? '' : ' hidden') + '><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>سعر البيع أقل من سعر الشراء؛ بيع المنتج بهذا السعر قد يسبب خسارة.</span></p></div></article>';
        }).join('');
        formatCurrencyAmountInputs(container);
        container.querySelectorAll('.bulk-product-row').forEach(function (row, index) {
            if (bulkProductDrafts[index]) updateBulkProductRowStatus(row, bulkProductDrafts[index]);
        });
        modal.querySelector('#addBulkProductRow').disabled = bulkProductDrafts.length >= MAX_BULK_PRODUCTS;
        renderBulkRegisteredProductChoices(modal);
        updateBulkInvoiceSummary(modal);
    }

    function toggleBulkProductCurrency(modal, productId, currencyField) {
        if (!secondaryCurrencyEnabled()) return;
        var draft = bulkProductDrafts.find(function (entry) { return entry.id === productId; });
        if (!draft || (currencyField !== 'purchaseCurrency' && currencyField !== 'saleCurrency')) return;
        var field = currencyField === 'purchaseCurrency' ? 'purchasePrice' : 'salePrice';
        var currentMode = effectiveCurrencyMode(draft[currencyField] || 'primary');
        var nextMode = currentMode === 'secondary' ? 'primary' : 'secondary';
        var enteredPrice = bulkDraftNumber(draft, field);
        if (enteredPrice !== null) {
            var primaryPrice = valueToPrimary(enteredPrice, currentMode);
            if (primaryPrice !== null) draft[field] = String(valueFromPrimary(primaryPrice, nextMode));
        }
        draft[currencyField] = nextMode;
        renderBulkProductRows(modal);
        var toggleButton = Array.from(modal.querySelectorAll('[data-bulk-currency-toggle]')).find(function (button) {
            return button.dataset.bulkCurrencyToggle === currencyField && button.dataset.bulkProductId === productId;
        });
        if (toggleButton) toggleButton.focus();
    }

    function updateBulkProductAddDialogStatus(modal) {
        var dialog = modal._bulkProductAddDialog;
        var draft = modal._bulkProductAddDraft;
        if (!dialog || !draft) return;
        var conflict = bulkProductDuplicateConflict(draft);
        var error = dialog.querySelector('#bulkProductAddError');
        error.textContent = conflict
            ? conflict.type === 'registered'
                ? 'هذا المنتج مسجل بالفعل؛ يمكنك اختياره من قائمة المنتجات المسجلة.'
                : 'اسم المنتج مكرر في الفاتورة.'
            : '';
        error.hidden = !conflict;
        dialog.querySelector('.bulk-product-below-cost-warning').hidden = !bulkProductHasBelowCost(draft);
        updateBulkProductProfitLabel(dialog, draft);
        updateBulkProductCurrencyPreview(dialog, draft, 'purchasePrice');
        updateBulkProductCurrencyPreview(dialog, draft, 'salePrice');
    }

    function renderBulkProductAddDialog(modal) {
        var dialog = modal._bulkProductAddDialog;
        var draft = modal._bulkProductAddDraft;
        if (!dialog || !draft) return;
        dialog.querySelector('#bulkProductAddName').value = draft.name;
        dialog.querySelector('#bulkProductPurchase-pending').value = currencyAmountInputValue(draft.purchasePrice);
        dialog.querySelector('#bulkProductSale-pending').value = currencyAmountInputValue(draft.salePrice);
        dialog.querySelector('#bulkProductQuantity-pending').value = draft.quantity;
        dialog.querySelector('#bulkProductAddNote').value = draft.note || '';
        dialog.querySelector('[data-bulk-product-currency-label="purchaseCurrency"]').textContent = currencyLabel(draft.purchaseCurrency);
        dialog.querySelector('[data-bulk-product-currency-label="saleCurrency"]').textContent = currencyLabel(draft.saleCurrency);
        dialog.querySelectorAll('[data-bulk-currency-toggle]').forEach(function (button) {
            button.hidden = !secondaryCurrencyEnabled();
        });
        dialog.querySelectorAll('[data-bulk-product-field]').forEach(function (field) {
            field.setAttribute('aria-invalid', 'false');
        });
        formatCurrencyAmountInputs(dialog);
        updateBulkProductAddDialogStatus(modal);
    }

    function toggleBulkProductAddCurrency(modal, currencyField) {
        if (!secondaryCurrencyEnabled()) return;
        var draft = modal._bulkProductAddDraft;
        if (!draft || (currencyField !== 'purchaseCurrency' && currencyField !== 'saleCurrency')) return;
        var priceField = currencyField === 'purchaseCurrency' ? 'purchasePrice' : 'salePrice';
        var inputId = currencyField === 'purchaseCurrency' ? 'bulkProductPurchase-pending' : 'bulkProductSale-pending';
        var currentMode = effectiveCurrencyMode(draft[currencyField] || 'primary');
        var nextMode = currentMode === 'secondary' ? 'primary' : 'secondary';
        var inputValue = bulkDraftNumber(draft, priceField);
        if (inputValue !== null) {
            var primaryValue = valueToPrimary(inputValue, currentMode);
            if (primaryValue !== null) draft[priceField] = String(valueFromPrimary(primaryValue, nextMode));
        }
        draft[currencyField] = nextMode;
        var dialog = modal._bulkProductAddDialog;
        dialog.querySelector('#' + inputId).value = currencyAmountInputValue(draft[priceField]);
        dialog.querySelector('[data-bulk-product-currency-label="' + currencyField + '"]').textContent = currencyLabel(nextMode);
        updateBulkProductAddDialogStatus(modal);
    }

    function closeBulkProductAddDialog(modal, restoreFocus, discardDraft) {
        var backdrop = modal._bulkProductAddBackdrop;
        if (!backdrop || backdrop.hidden) {
            modal.querySelector('.location-edit-content').removeAttribute('aria-hidden');
            modal.querySelector('.location-edit-content').removeAttribute('inert');
            modal.querySelector('#addBulkProductRow').setAttribute('aria-expanded', 'false');
            if (discardDraft) {
                modal._bulkProductAddDraft = null;
                saveUiState();
            }
            return;
        }
        closeModal(backdrop.id);
        modal.querySelector('.location-edit-content').removeAttribute('aria-hidden');
        modal.querySelector('.location-edit-content').removeAttribute('inert');
        modal.querySelector('#addBulkProductRow').setAttribute('aria-expanded', 'false');
        if (discardDraft) {
            modal._bulkProductAddDraft = null;
            saveUiState();
        }
        if (restoreFocus && !modal.hidden) {
            var trigger = modal.querySelector('#addBulkProductRow');
            (trigger.disabled ? modal.querySelector('#bulkProductSave') : trigger).focus();
        }
    }

    function openBulkProductAddDialog(modal) {
        if (bulkProductDrafts.length >= MAX_BULK_PRODUCTS) return;
        if (!modal._bulkProductAddDraft) modal._bulkProductAddDraft = createBulkProductDraft();
        renderBulkProductAddDialog(modal);
        openModal(modal._bulkProductAddBackdrop.id);
        modal.querySelector('.location-edit-content').setAttribute('aria-hidden', 'true');
        modal.querySelector('.location-edit-content').setAttribute('inert', '');
        modal.querySelector('#addBulkProductRow').setAttribute('aria-expanded', 'true');
        modal._bulkProductAddDialog.querySelector('.close-button').focus();
    }

    function submitBulkProductAddDialog(modal) {
        var dialog = modal._bulkProductAddDialog;
        var draft = modal._bulkProductAddDraft;
        if (!dialog || !draft) return;
        var nameInput = dialog.querySelector('#bulkProductAddName');
        var purchaseInput = dialog.querySelector('#bulkProductPurchase-pending');
        var saleInput = dialog.querySelector('#bulkProductSale-pending');
        var quantityInput = dialog.querySelector('#bulkProductQuantity-pending');
        draft.name = String(nameInput.value || '').trim();
        draft.purchasePrice = purchaseInput.value;
        draft.salePrice = saleInput.value;
        draft.quantity = quantityInput.value;
        draft.note = String(dialog.querySelector('#bulkProductAddNote').value || '').trim();
        var invalidField = null;
        var errorMessage = '';
        if (!draft.name || draft.name.length > 200) {
            invalidField = nameInput;
            errorMessage = 'أدخل اسمًا صحيحًا للمنتج.';
        } else if (bulkDraftNumber(draft, 'purchasePrice') === null || bulkDraftNumber(draft, 'purchasePrice') < 0) {
            invalidField = purchaseInput;
            errorMessage = 'أدخل سعر شراء صحيحًا.';
        } else if (bulkDraftNumber(draft, 'salePrice') === null || bulkDraftNumber(draft, 'salePrice') < 0) {
            invalidField = saleInput;
            errorMessage = 'أدخل سعر بيع صحيحًا.';
        } else if (bulkDraftNumber(draft, 'quantity') === null || bulkDraftNumber(draft, 'quantity') < 0) {
            invalidField = quantityInput;
            errorMessage = 'أدخل كمية صحيحة.';
        } else if (bulkProductDrafts.length >= MAX_BULK_PRODUCTS) {
            errorMessage = 'وصلت الإضافة إلى الحد الأقصى وهو ' + MAX_BULK_PRODUCTS + ' منتجًا.';
        }
        if (errorMessage) {
            dialog.querySelector('#bulkProductAddError').textContent = errorMessage;
            dialog.querySelector('#bulkProductAddError').hidden = false;
            if (invalidField) {
                invalidField.setAttribute('aria-invalid', 'true');
                invalidField.focus();
            }
            return;
        }
        var conflict = bulkProductDuplicateConflict(draft);
        if (conflict && conflict.type === 'invoice') {
            dialog.querySelector('#bulkProductAddError').textContent = 'اسم المنتج مكرر في الفاتورة.';
            dialog.querySelector('#bulkProductAddError').hidden = false;
            nameInput.setAttribute('aria-invalid', 'true');
            nameInput.focus();
            return;
        }
        bulkProductDrafts.push(draft);
        modal._bulkProductAddDraft = null;
        renderBulkProductRows(modal);
        closeBulkProductAddDialog(modal, true, false);
    }

    function createBulkProductAddDialog(modal) {
        var templateDraft = {
            id: 'pending',
            note: '',
            purchasePrice: '',
            purchaseCurrency: defaultCurrencyMode('purchase'),
            salePrice: '',
            saleCurrency: defaultCurrencyMode('sale')
        };
        var backdrop = document.createElement('div');
        backdrop.id = 'bulkProductAddModal';
        backdrop.className = 'modal-backdrop bulk-product-add-backdrop';
        backdrop.hidden = true;
        backdrop.innerHTML =
            '<section class="modal bulk-product-add-dialog" role="dialog" aria-modal="true" aria-labelledby="bulkProductAddTitle">' +
            '<button type="button" class="close-button" aria-label="إغلاق" data-bulk-product-add-close>×</button>' +
            '<h2 id="bulkProductAddTitle">إضافة منتج غير مسجل</h2>' +
            '<p class="bulk-product-add-description">أدخل بيانات المنتج لإضافته إلى الفاتورة.</p>' +
            '<div class="bulk-product-fields bulk-product-add-fields">' +
            '<label class="bulk-product-add-name" for="bulkProductAddName"><span class="bulk-product-field-heading">اسم المنتج</span><input id="bulkProductAddName" type="text" maxlength="200" autocomplete="off" required data-bulk-product-field="name"></label>' +
            bulkProductPriceFieldMarkup(templateDraft, 'purchasePrice', 'سعر الشراء') +
            bulkProductPriceFieldMarkup(templateDraft, 'salePrice', 'سعر البيع') +
            '<label class="bulk-product-add-quantity" for="bulkProductQuantity-pending"><span class="bulk-product-field-heading">الكمية</span><input id="bulkProductQuantity-pending" type="number" min="0" step="any" inputmode="decimal" required data-bulk-product-field="quantity"></label>' +
            '<label class="bulk-product-note-field" for="bulkProductAddNote"><span class="bulk-product-field-heading">ملاحظة</span><input id="bulkProductAddNote" type="text" maxlength="40" autocomplete="off" data-bulk-product-field="note" placeholder="ملاحظة اختيارية للمنتج"></label>' +
            '</div>' +
            '<p class="form-error bulk-product-add-error" id="bulkProductAddError" role="alert" hidden></p>' +
            '<p class="bulk-product-below-cost-warning" role="status" hidden><i class="fas fa-triangle-exclamation" aria-hidden="true"></i><span>سعر البيع أقل من سعر الشراء؛ بيع المنتج بهذا السعر قد يسبب خسارة.</span></p>' +
            '<div class="bulk-product-add-actions"><button type="button" data-bulk-product-add-cancel>إلغاء</button><button type="button" class="bulk-product-add-confirm">إضافة المنتج</button></div>' +
            '</section>';
        document.body.appendChild(backdrop);
        modal._bulkProductAddBackdrop = backdrop;
        modal._bulkProductAddDialog = backdrop.querySelector('[role="dialog"]');
        standardizeModalDialog(modal._bulkProductAddDialog);
        backdrop.addEventListener('click', function (event) {
            if (event.target === backdrop || event.target.closest('[data-bulk-product-add-close]')) {
                closeBulkProductAddDialog(modal, true, false);
            } else if (event.target.closest('[data-bulk-product-add-cancel]')) {
                closeBulkProductAddDialog(modal, true, true);
            } else if (event.target.closest('.bulk-product-add-confirm')) {
                submitBulkProductAddDialog(modal);
            } else {
                var currencyToggle = event.target.closest('[data-bulk-currency-toggle]');
                if (currencyToggle) toggleBulkProductAddCurrency(modal, currencyToggle.dataset.bulkCurrencyToggle);
            }
        });
        backdrop.addEventListener('input', function (event) {
            var field = event.target.closest('[data-bulk-product-field]');
            var draft = modal._bulkProductAddDraft;
            if (!field || !draft) return;
            draft[field.dataset.bulkProductField] = field.value;
            field.setAttribute('aria-invalid', 'false');
            updateBulkProductAddDialogStatus(modal);
        });
    }

    function isEnterNavigationField(field) {
        if (!field || field.disabled || field.readOnly || field.tabIndex < 0 ||
            field.closest('[hidden], [aria-hidden="true"]')) return false;
        var isCustomSelectTrigger = field.matches('.app-select-trigger');
        if (!isCustomSelectTrigger && field.tagName !== 'INPUT' && field.tagName !== 'SELECT' && field.tagName !== 'TEXTAREA') return false;
        var type = String(field.type || '').toLowerCase();
        if (!isCustomSelectTrigger && ['hidden', 'file', 'button', 'submit', 'reset', 'image', 'search', 'checkbox', 'radio', 'range', 'color'].indexOf(type) !== -1) return false;
        var style = window.getComputedStyle(field);
        return style.display !== 'none' && style.visibility !== 'hidden';
    }

    function focusFirstBulkProductField(modal, draft) {
        var row = Array.from(modal.querySelectorAll('.bulk-product-row')).find(function (entry) {
            return entry.dataset.bulkProductRow === draft.id;
        });
        if (!row) return false;
        var field = Array.from(row.querySelectorAll('input, select, textarea, .app-select-trigger')).find(isEnterNavigationField);
        if (!field) return false;
        field.focus();
        return true;
    }

    function focusNextBulkProductDraft(modal, bulkField) {
        var currentIndex = bulkProductDrafts.findIndex(function (draft) {
            return draft.id === bulkField.dataset.bulkProductId;
        });
        if (currentIndex === -1) return false;
        var nextDraft = bulkProductDrafts[currentIndex + 1];
        if (nextDraft) {
            focusFirstBulkProductField(modal, nextDraft);
            return true;
        }
        if (bulkProductDrafts.length < MAX_BULK_PRODUCTS) {
            openBulkProductAddDialog(modal);
            return true;
        }
        modal.querySelector('#bulkProductError').textContent =
            'وصلت الإضافة إلى الحد الأقصى وهو ' + MAX_BULK_PRODUCTS + ' منتجًا.';
        modal.querySelector('#bulkProductSave').focus();
        return true;
    }

    function handleEnterToNextField(event) {
        if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.repeat ||
            event.altKey || event.ctrlKey || event.metaKey) return;
        var isMobileBulkNext = event.key === 'Tab' && !event.shiftKey &&
            window.matchMedia('(pointer: coarse)').matches;
        if (event.key !== 'Enter' && !isMobileBulkNext) return;
        if (event.key === 'Enter' && event.shiftKey) return;
        var field = event.target;
        if (!field || !field.matches || !field.matches('input, select') || !isEnterNavigationField(field)) return;

        var modal = field.closest('#locationEditModal');
        var bulkField = field.closest('[data-bulk-product-field]');
        var isBulkEntryField = modal && modal.dataset.mode === 'create' &&
            modal.dataset.productEntryMode === 'bulk' && bulkField;
        if (isMobileBulkNext) {
            if (!isBulkEntryField) return;
            var row = field.closest('.bulk-product-row');
            var rowFields = row
                ? Array.from(row.querySelectorAll('[data-bulk-product-field]')).filter(isEnterNavigationField)
                : [];
            var rowFieldIndex = rowFields.indexOf(field);
            if (rowFieldIndex === -1) return;
            event.preventDefault();
            if (bulkField.dataset.bulkProductField === 'quantity') {
                focusNextBulkProductDraft(modal, bulkField);
            } else if (rowFields[rowFieldIndex + 1]) {
                rowFields[rowFieldIndex + 1].focus();
            }
            return;
        }
        if (isBulkEntryField && bulkField.dataset.bulkProductField === 'quantity') {
            if (focusNextBulkProductDraft(modal, bulkField)) {
                event.preventDefault();
            }
            return;
        }

        var scope = field.form || field.closest('[role="dialog"], .modal-backdrop, .location-edit-modal, .login-screen') || document;
        var fields = Array.from(scope.querySelectorAll('input, select, textarea, .app-select-trigger')).filter(isEnterNavigationField);
        var currentFieldIndex = fields.indexOf(field);
        if (currentFieldIndex !== -1 && fields[currentFieldIndex + 1]) {
            event.preventDefault();
            fields[currentFieldIndex + 1].focus();
        }
    }

    document.addEventListener('keydown', handleEnterToNextField);

    function setBulkInvoiceDetailsExpanded(modal, expanded) {
        modal.querySelector('#bulkInvoiceDetailsContent').hidden = !expanded;
        modal.querySelector('#bulkInvoiceDetailsToggle').setAttribute('aria-expanded', String(expanded));
    }

    function setAdminProductMoreExpanded(modal, expanded) {
        var fields = modal.querySelector('#adminProductMoreFields');
        var toggle = modal.querySelector('#adminProductMoreToggle');
        if (!fields || !toggle) return;
        fields.hidden = !expanded;
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.hidden = expanded;
        if (expanded) {
            window.requestAnimationFrame(function () {
                if (!fields.hidden && toggle.hidden) fields.focus({ preventScroll: true });
            });
        } else {
            toggle.querySelector('span').textContent = 'المزيد';
        }
    }

    function setProductEntryMode(modal, mode) {
        setBulkInvoiceDetailsExpanded(modal, false);
        var bulkMode = modal.dataset.mode === 'create' && mode === 'bulk';
        if (!bulkMode && modal._bulkProductAddBackdrop && !modal._bulkProductAddBackdrop.hidden) {
            closeBulkProductAddDialog(modal, false, true);
        }
        modal.dataset.productEntryMode = bulkMode ? 'bulk' : 'single';
        if (bulkMode) setAdminProductMoreExpanded(modal, false);
        modal.querySelector('#locationEditEntryModes').hidden = modal.dataset.mode !== 'create';
        modal.querySelector('#locationEditForm').hidden = bulkMode;
        modal.querySelector('#bulkProductForm').hidden = !bulkMode;
        var saveAnotherButton = modal.querySelector('.location-edit-save-another');
        saveAnotherButton.hidden = modal.dataset.mode !== 'create' || bulkMode;
        if (!bulkMode) {
            modal.querySelector('#bulkRegisteredProductDropdown').hidden = true;
            modal.querySelector('#bulkRegisteredProductDropdownToggle').setAttribute('aria-expanded', 'false');
            modal.querySelector('#bulkRegisteredProductSearch').value = '';
        }
        var content = modal.querySelector('.location-edit-content');
        content.classList.toggle('is-bulk-entry', bulkMode);
        content.classList.toggle('is-single-create', modal.dataset.mode === 'create' && !bulkMode);
        modal.querySelector('#locationEditTitle').textContent = bulkMode ? 'إضافة منتجات كفاتورة' : modal.dataset.mode === 'create' ? 'إضافة منتج فردي' : 'تعديل المنتج';
        var helpButton = modal.querySelector('#locationEditHelpButton');
        var helpDialog = modal._locationEditHelpDialog;
        var showBulkHelp = modal.dataset.mode === 'create' && bulkMode;
        helpButton.hidden = modal.dataset.mode !== 'create';
        helpButton.setAttribute('aria-label', showBulkHelp ? 'شرح إضافة المنتجات كفاتورة' : 'شرح إضافة منتج فردي');
        if (helpDialog) {
            helpDialog.querySelector('#locationEditHelpTitle').textContent = showBulkHelp ? 'ما وظيفة إضافة المشتريات كفاتورة؟' : 'ما وظيفة إضافة منتج فردي؟';
            helpDialog.querySelector('.location-edit-help-single').hidden = showBulkHelp;
            helpDialog.querySelector('.location-edit-help-bulk').hidden = !showBulkHelp;
        }
        modal.querySelectorAll('[data-product-entry-mode]').forEach(function (button) {
            button.setAttribute('aria-pressed', String(button.dataset.productEntryMode === modal.dataset.productEntryMode));
        });
        updateSingleProductNameConflict(modal);
        ensureModalSaveFooter(modal);
    }

    function prepareBulkProductEntries(modal) {
        var drafts = bulkProductDrafts.filter(function (draft) { return !bulkProductDraftIsEmpty(draft); });
        if (!drafts.length) return { error: 'أضف منتجًا واحدًا على الأقل.' };
        if (drafts.length > MAX_BULK_PRODUCTS) return { error: 'لا يمكن إضافة أكثر من ' + MAX_BULK_PRODUCTS + ' منتجًا في العملية الواحدة.' };
        var products = [];
        var registeredIds = [];
        var purchaseCurrencyModes = Object.create(null);
        for (var index = 0; index < drafts.length; index += 1) {
            var draft = drafts[index];
            var registeredItem = draft.isRegistered
                ? items.find(function (item) { return item && String(item.id) === String(draft.itemId); })
                : null;
            if (draft.isRegistered && !registeredItem) return { error: 'المنتج المسجل رقم ' + (index + 1) + ' لم يعد متاحًا؛ احذفه واختره من القائمة مجددًا.' };
            if (draft.isRegistered && registeredIds.indexOf(String(draft.itemId)) !== -1) return { error: 'تم اختيار المنتج المسجل أكثر من مرة.' };
            if (draft.isRegistered) registeredIds.push(String(draft.itemId));
            var name = String(registeredItem ? registeredItem.name : draft.name || '').trim();
            var note = draft.isRegistered ? '' : String(draft.note || '').trim();
            var conflict = bulkProductDuplicateConflict(draft);
            if (conflict) {
                return { error: conflict.type === 'registered'
                    ? 'المنتج رقم ' + (index + 1) + ' مسجل بالفعل؛ اختره من قائمة «إضافة منتجات مسجلة».'
                    : 'اسم المنتج رقم ' + (index + 1) + ' مكرر في الفاتورة.' };
            }
            var purchasePriceInput = bulkDraftNumber(draft, 'purchasePrice');
            var salePriceInput = bulkDraftNumber(draft, 'salePrice');
            var purchaseCurrencyMode = effectiveCurrencyMode(draft.purchaseCurrency || 'primary');
            var saleCurrencyMode = effectiveCurrencyMode(draft.saleCurrency || 'primary');
            var quantity = bulkDraftNumber(draft, 'quantity');
            if (!name || name.length > 200) return { error: 'أدخل اسمًا صحيحًا للمنتج رقم ' + (index + 1) + '.' };
            if (note.length > 40) return { error: 'يجب ألا تتجاوز ملاحظة المنتج رقم ' + (index + 1) + ' 40 حرفًا.' };
            if (purchasePriceInput === null || purchasePriceInput < 0 || salePriceInput === null || salePriceInput < 0) {
                return { error: 'أدخل سعري شراء ومبيع صحيحين للمنتج رقم ' + (index + 1) + '.' };
            }
            if (quantity === null || quantity < 0 || (draft.isRegistered && quantity === 0)) {
                return { error: draft.isRegistered
                    ? 'أدخل كمية جديدة أكبر من صفر للمنتج المسجل رقم ' + (index + 1) + '.'
                    : 'أدخل كمية صحيحة للمنتج رقم ' + (index + 1) + '.' };
            }
            var purchasePrice = valueToPrimary(purchasePriceInput, purchaseCurrencyMode);
            var salePrice = valueToPrimary(salePriceInput, saleCurrencyMode);
            if (purchasePrice === null || salePrice === null || !Number.isFinite(purchasePrice) || !Number.isFinite(salePrice)) {
                return { error: 'تعذر تحويل أسعار المنتج رقم ' + (index + 1) + ' بالعملة المحددة.' };
            }
            if (!Number.isFinite(purchasePriceInput * quantity) || !Number.isFinite(purchasePrice * quantity)) return { error: 'إجمالي سعر الشراء للمنتج رقم ' + (index + 1) + ' أكبر من القيمة المسموح بها.' };
            purchaseCurrencyModes[purchaseCurrencyMode] = true;
            products.push({
                isRegistered: Boolean(draft.isRegistered),
                itemId: draft.isRegistered ? String(draft.itemId) : '',
                name: name,
                note: note,
                purchasePriceInput: purchasePriceInput,
                purchaseCurrencyMode: purchaseCurrencyMode,
                purchaseCurrencyNameAtEntry: purchaseCurrencyMode === 'secondary' ? secondaryCurrencyName() : '$',
                purchaseExchangeRateAtEntry: purchaseCurrencyMode === 'secondary' ? currency.exchangeRate : null,
                purchasePrice: purchasePrice,
                saleCurrencyMode: saleCurrencyMode,
                salePrice: salePrice,
                quantity: quantity
            });
        }
        var purchaseCurrencyModesList = Object.keys(purchaseCurrencyModes);
        var totalCurrencyMode = purchaseCurrencyModesList.length === 1 ? purchaseCurrencyModesList[0] : 'primary';
        var totalPurchaseAmount = products.reduce(function (total, product) {
            var purchaseAmount = product.purchaseCurrencyMode === totalCurrencyMode
                ? product.purchasePriceInput
                : product.purchasePrice;
            return total + purchaseAmount * product.quantity;
        }, 0);
        if (!Number.isFinite(totalPurchaseAmount)) return { error: 'إجمالي سعر الشراء يتجاوز القيمة المسموح بها.' };
        return {
            products: products,
            currencyMode: totalCurrencyMode,
            currencyNameAtEntry: currencyLabel(totalCurrencyMode),
            secondaryCurrencyNameAtEntry: secondaryCurrencyName(),
            exchangeRateAtEntry: purchaseCurrencyModes.secondary ? currency.exchangeRate : null,
            totalPurchaseAmount: Number(totalPurchaseAmount.toFixed(10))
        };
    }

    function ensureLocationEditModal() {
        var modal = document.getElementById('locationEditModal');
        if (modal) return modal;
        modal = document.createElement('div');
        modal.id = 'locationEditModal';
        modal.className = 'location-edit-modal';
        modal.hidden = true;
        modal.innerHTML =
            '<div class="location-edit-backdrop" data-close-location-edit="true"></div>' +
            '<section class="location-edit-content" role="dialog" aria-modal="true" aria-labelledby="locationEditTitle">' +
            '<button type="button" class="location-edit-close" aria-label="إغلاق">×</button>' +
            '<p class="eyebrow" id="locationEditEyebrow">تعديل بيانات المنتج</p><h2 id="locationEditTitle">تعديل المنتج</h2><button type="button" class="location-edit-help-button" id="locationEditHelpButton" data-modal-title-action aria-label="شرح نافذة إضافة المشتريات" aria-haspopup="dialog" aria-controls="locationEditHelpDialog" aria-expanded="false" hidden>؟</button>' +
            '<div class="location-edit-entry-modes" id="locationEditEntryModes" role="group" aria-label="طريقة إضافة المنتجات" hidden><button type="button" data-product-entry-mode="single" aria-pressed="true">إضافة منتج</button><button type="button" data-product-entry-mode="bulk" aria-pressed="false">إضافة منتجات كفاتورة</button></div>' +
            '<p class="location-edit-product" id="locationEditProduct"></p><form id="locationEditForm"><div class="location-edit-form-scroll-content">' +
            '<label for="adminProductName">اسم المنتج</label><input id="adminProductName" type="text" maxlength="200" autocomplete="off" required>' +
            '<div class="admin-edit-fields">' +
            '<div><label for="adminPurchasePrice">سعر الشراء <span id="adminPurchaseCurrencyLabel">$</span></label><div class="admin-currency-input"><input id="adminPurchasePrice" type="text" inputmode="decimal" data-currency-amount-input required><button type="button" data-admin-currency-toggle="purchase" data-modal-save-change aria-label="تبديل عملة سعر الشراء">⇄</button></div><small class="admin-currency-preview" data-admin-currency-preview="purchase" aria-live="polite" hidden></small></div>' +
            '<div><label for="adminSalePrice">سعر البيع <span id="adminSaleCurrencyLabel"></span></label><div class="admin-currency-input"><input id="adminSalePrice" type="text" inputmode="decimal" data-currency-amount-input required><button type="button" data-admin-currency-toggle="sale" data-modal-save-change aria-label="تبديل عملة سعر البيع">⇄</button></div><small class="admin-currency-preview" data-admin-currency-preview="sale" aria-live="polite" hidden></small></div>' +
            '<div class="admin-second-sale-price-field" hidden></div>' +
            '<div class="admin-quantity-field"><div class="admin-quantity-heading"><span class="admin-quantity-label-group"><label for="adminQuantity" id="adminQuantityLabel">الكمية</label><button type="button" class="admin-quantity-help" id="adminQuantityHelp" data-admin-quantity-help aria-label="معلومة عن الكمية المشتراة الجديدة" hidden>؟</button></span><small id="adminQuantityStock" class="admin-current-stock" hidden></small></div><input id="adminQuantity" type="number" min="0" step="any" required></div>' +
            '</div><div class="admin-product-more-section"><div id="adminProductMoreFields" class="admin-product-more-fields" role="group" aria-label="تفاصيل إضافية للمنتج" tabindex="-1" hidden><div class="admin-location-fields"><div><label for="locationEditInput">مكان القطعة</label><input id="locationEditInput" type="text" maxlength="120" autocomplete="off" placeholder="مثال: رف 12"></div><div class="admin-product-note-field"><label for="adminProductNote">ملاحظة</label><input id="adminProductNote" type="text" maxlength="40" autocomplete="off" placeholder="ملاحظة اختيارية للمنتج"></div>' +
            '<div class="admin-image-field"><div class="admin-image-label-row"><span class="admin-image-label">صورة المنتج</span><input id="imageUrlEditInput" type="hidden"><input class="admin-image-camera-input" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" hidden><input class="admin-image-file-input" type="file" accept="image/jpeg,image/png,image/webp" hidden></div>' +
            '<div class="admin-image-url-row"></div><small class="admin-image-upload-status" role="status" aria-live="polite"></small><div class="admin-image-preview-row" hidden><button type="button" class="admin-image-rotate-button" data-modal-save-change aria-label="تدوير الصورة 90 درجة لليمين" title="تدوير الصورة 90 درجة لليمين"><i class="fas fa-rotate-right" aria-hidden="true"></i></button><div class="admin-image-preview"><img alt="معاينة صورة المنتج"><span></span></div><button type="button" class="admin-image-clear-button" data-modal-save-change aria-label="إزالة الصورة" title="إزالة الصورة"><i class="fas fa-trash" aria-hidden="true"></i></button></div></div></div></div><button type="button" id="adminProductMoreToggle" class="admin-product-more-toggle" aria-expanded="false" aria-controls="adminProductMoreFields"><span>المزيد</span><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="m7 10 5 5 5-5"></path></svg></button></div>' +
            '<div class="location-edit-feedback"><p class="form-error" id="locationEditError" role="alert"></p><button type="button" class="existing-product-edit-button" id="editExistingProductButton" hidden>اضغط لتعديله</button></div></div>' +
            '<div class="location-edit-actions"><button type="button" class="location-edit-cancel">إلغاء</button><button type="submit" class="location-edit-save" data-modal-save data-modal-save-scope="locationEditForm" disabled>حفظ التعديل</button><button type="submit" class="location-edit-save-another" data-modal-save data-modal-save-scope="locationEditForm" value="save-and-add" disabled hidden>حفظ وإضافة غيره</button></div></form>' +
            '<form id="bulkProductForm" class="bulk-product-form" novalidate hidden>' +
            '<div class="bulk-product-scroll-content">' +
            '<div class="bulk-product-sticky-actions">' +
            '<div class="bulk-registered-product-picker">' +
            '<button class="invoice-product-dropdown-toggle" id="bulkRegisteredProductDropdownToggle" type="button" aria-expanded="false" aria-controls="bulkRegisteredProductDropdown"><span class="invoice-product-dropdown-label">إضافة منتجات مسجلة</span><span class="invoice-product-dropdown-chevron" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="m7 10 5 5 5-5"></path></svg></span></button>' +
            '<div class="purchase-order-picker-dropdown bulk-registered-product-dropdown" id="bulkRegisteredProductDropdown" hidden><div class="purchase-order-search-controls bulk-registered-product-search-controls"><input id="bulkRegisteredProductSearch" type="search" inputmode="search" enterkeyhint="search" autocomplete="off" placeholder="ابحث عن منتج مسجل" aria-label="ابحث عن منتج مسجل"><button type="button" class="purchase-order-sort-toggle" id="bulkRegisteredProductSortToggle" aria-label="الترتيب حسب الاسم" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 18 9 6l5 12M6 14h6M16 7h5l-5 5h5"></path></svg></button></div><p class="purchase-order-picker-status" id="bulkRegisteredProductStatus" role="status" aria-live="polite"></p><div class="purchase-order-product-results bulk-registered-product-choices" id="bulkRegisteredProductChoices" aria-label="المنتجات المسجلة"></div></div></div>' +
            '<button type="button" id="addBulkProductRow" class="bulk-add-product-row" aria-haspopup="dialog" aria-expanded="false" aria-controls="bulkProductAddModal">إضافة منتج آخر غير مسجل</button>' +
            '</div><div id="bulkProductRows" class="bulk-product-rows"></div>' +
            '<p class="form-error" id="bulkProductError" role="alert"></p></div>' +
            '<div class="location-edit-actions is-create bulk-product-actions"><section class="bulk-invoice-details" aria-labelledby="bulkInvoiceDetailsHeading"><div id="bulkInvoiceDetailsContent" class="bulk-invoice-details-content" hidden>' +
            '<label class="bulk-product-trader" for="bulkProductTrader">اسم التاجر (اختياري)<input id="bulkProductTrader" type="text" maxlength="120" autocomplete="organization" placeholder="أدخل اسم التاجر"></label>' +
            '<label class="bulk-product-note" for="bulkProductNote">ملاحظة (اختيارية)<textarea id="bulkProductNote" maxlength="500" rows="1" placeholder="أضف ملاحظة للعملية"></textarea></label>' +
            '<div class="bulk-invoice-reference-field"><span class="bulk-invoice-reference-label">صورة مرجعية للفاتورة (اختيارية)</span>' +
            '<input id="bulkInvoiceCameraInput" type="file" accept="image/jpeg,image/png,image/webp" capture="environment" hidden>' +
            '<input id="bulkInvoiceGalleryInput" type="file" accept="image/jpeg,image/png,image/webp" hidden>' +
            '<div class="admin-image-actions bulk-invoice-reference-actions"><button type="button" class="admin-image-camera-button" id="bulkInvoiceCameraButton"><i class="fas fa-camera" aria-hidden="true"></i><span>الكاميرا</span></button>' +
            '<button type="button" class="admin-image-upload-button" id="bulkInvoiceGalleryButton"><i class="fas fa-images" aria-hidden="true"></i><span>الاستوديو</span></button></div>' +
            '<small class="bulk-invoice-reference-help">قم بتصوير الفاتورة إذا أردت للرجوع إليها عند الحاجة.</small>' +
            '<div id="bulkInvoiceReferenceImages" class="bulk-invoice-reference-images"></div>' +
            '<small id="bulkInvoiceReferenceStatus" class="bulk-invoice-reference-status" role="status" aria-live="polite"></small></div></div><h3 id="bulkInvoiceDetailsHeading" class="bulk-invoice-details-heading"><button class="invoice-product-dropdown-toggle bulk-invoice-details-toggle" id="bulkInvoiceDetailsToggle" type="button" aria-expanded="false" aria-controls="bulkInvoiceDetailsContent"><span>بيانات الفاتورة</span><span class="invoice-product-dropdown-chevron" aria-hidden="true"><svg viewBox="0 0 24 24" focusable="false"><path d="m7 10 5 5 5-5"></path></svg></span></button></h3></section>' +
            '<div class="bulk-invoice-summary" role="group" aria-label="ملخص الفاتورة">' +
            '<div class="bulk-invoice-summary-stat"><span>إجمالي الأصناف</span><strong id="bulkInvoiceTotalProducts">0</strong></div>' +
            '<div class="bulk-invoice-summary-stat"><span>إجمالي القطع</span><strong id="bulkInvoiceTotalPieces">0</strong></div>' +
            '<div class="bulk-invoice-summary-stat"><span>إجمالي السعر</span><strong id="bulkInvoiceTotalPrice">0 $</strong></div></div>' +
            '<button type="button" id="bulkProductCancel">إلغاء</button><button type="submit" id="bulkProductSave">إضافة المنتجات</button></div>' +
            '</form></section>';
        standardizeModalDialog(modal.querySelector('[role="dialog"]'));
        var helpDialog = document.createElement('dialog');
        helpDialog.id = 'locationEditHelpDialog';
        helpDialog.className = 'location-edit-help-dialog';
        helpDialog.setAttribute('aria-labelledby', 'locationEditHelpTitle');
        helpDialog.innerHTML =
            '<button type="button" class="close-button" aria-label="إغلاق الشرح">×</button>' +
            '<h2 id="locationEditHelpTitle">ما وظيفة إضافة منتج فردي؟</h2>' +
            '<div class="location-edit-help-content location-edit-help-single">' +
            '<p>تتيح لك هذه النافذة إضافة منتج واحد جديد إلى متجرك وتسجيل بياناته في المخزون.</p>' +
            '<div class="location-edit-help-layout"><section class="location-edit-help-steps"><h3>طريقة الاستخدام</h3>' +
            '<ol>' +
            '<li><strong>اسم المنتج:</strong> أدخل اسمًا واضحًا ليسهل العثور عليه في قائمة المنتجات والفواتير.</li>' +
            '<li><strong>الأسعار:</strong> أدخل سعر الشراء وسعر البيع، وأضف سعر بيع إضافيًا عند الحاجة.</li>' +
            '<li><strong>الكمية الابتدائية:</strong> أدخل عدد القطع الموجودة لديك عند تسجيل المنتج لأول مرة.</li>' +
            '<li><strong>بيانات اختيارية:</strong> يمكنك تحديد الموقع والفئة وإضافة صورة للمنتج.</li>' +
            '</ol></section><div class="location-edit-help-notes">' +
            '<aside class="location-edit-help-warning" role="note">' +
            '<strong>أضف هنا منتجًا غير مسجل في المخزون، وسجّل الكمية الجديدة التي اشتريتها.</strong>' +
            '<p>لإضافة كمية إلى منتج موجود، اضغط اسمه في قائمة المنتجات لتعديل كميته أو أسعاره. وإذا اشتريت عدة منتجات، فاستخدم قسم «إضافة منتجات كفاتورة».</p>' +
            '</aside>' +
            '<div class="location-edit-help-example"><strong>مثال:</strong><p>إذا كنت تضيف منتجًا جديدًا واشتريت منه 10 قطع، فأدخل 10. أما إذا كان المنتج مسجلًا لديك واشتريت 5 قطع إضافية، فإما أن تعدّل الكمية الإجمالية من نافذة تعديل المنتج، أو تضيفها كفاتورة وتدخل 5 فقط.</p></div>' +
            '</div></div>' +
            '<p class="location-edit-help-outro">اضغط «إضافة» لحفظ المنتج وإضافته إلى قائمة مخزونك.</p>' +
            '</div>' +
            '<div class="location-edit-help-content location-edit-help-bulk" hidden>' +
            '<p>تتيح لك هذه النافذة تسجيل المنتجات التي اشتريتها لمتجرك وإضافتها إلى المخزون بسهولة.</p>' +
            '<div class="location-edit-help-layout"><section class="location-edit-help-steps"><h3>طريقة الاستخدام</h3>' +
            '<ol>' +
            '<li><strong>إضافة منتجات جديدة:</strong> أضف المنتجات غير المسجلة، مع اسم المنتج وسعر الشراء وسعر البيع والكمية المشتراة.</li>' +
            '<li><strong>إضافة منتجات مسجلة مسبقًا:</strong> اختر منتجًا موجودًا، ثم أدخل الكمية الجديدة التي اشتريتها، ويمكنك تعديل سعر الشراء وسعر البيع.</li>' +
            '<li><strong>تحديث المخزون تلقائيًا:</strong> بعد الحفظ، تُضاف الكمية المشتراة إلى الكمية الموجودة في المخزون.</li>' +
            '</ol></section><div class="location-edit-help-notes">' +
            '<aside class="location-edit-help-warning" role="note">' +
            '<strong>أدخل الكمية التي اشتريتها الآن فقط، وسيقوم النظام بإضافتها إلى مخزونك الحالي تلقائيًا.</strong>' +
            '<p>لا تدخل إجمالي الكمية الموجودة لديك في المخزون.</p>' +
            '</aside>' +
            '<div class="location-edit-help-example"><strong>مثال:</strong><p>إذا كان لديك 10 قطع واشتريت 5 قطع إضافية، فأدخل الكمية <bdi dir="auto">5</bdi> فقط. سيصبح إجمالي المخزون 15 قطعة بعد الحفظ.</p></div>' +
            '</div></div>' +
            '<p class="location-edit-help-outro">بهذه الطريقة تبقى كميات المخزون وأسعار المنتجات محدثة ودقيقة.</p>' +
            '</div>';
        document.body.appendChild(helpDialog);
        modal._locationEditHelpDialog = helpDialog;
        standardizeModalDialog(helpDialog);
        helpDialog.querySelector('.close-button').addEventListener('click', function () { helpDialog.close(); });
        helpDialog.addEventListener('click', function (event) {
            if (event.target === helpDialog) helpDialog.close();
        });
        helpDialog.addEventListener('close', function () {
            modal.querySelector('#locationEditHelpButton').setAttribute('aria-expanded', 'false');
        });
        modal.querySelector('#locationEditHelpButton').addEventListener('click', function () {
            helpDialog.showModal();
            this.setAttribute('aria-expanded', 'true');
        });
        var categoryField = document.createElement('div');
        categoryField.className = 'admin-category-field';
        categoryField.innerHTML = '<label for="adminProductCategoryId">الفئة</label><select id="adminProductCategoryId"></select>';
        var imageField = modal.querySelector('.admin-image-field');
        var imageUrlInput = modal.querySelector('#imageUrlEditInput');
        var imageFileInput = modal.querySelector('.admin-image-file-input');
        var imageCameraInput = modal.querySelector('.admin-image-camera-input');
        var imageUploadButton = document.createElement('button');
        imageUploadButton.type = 'button';
        imageUploadButton.className = 'admin-image-upload-button';
        imageUploadButton.setAttribute('aria-label', 'اختيار صورة من الاستوديو');
        imageUploadButton.title = 'اختيار صورة من الاستوديو';
        imageUploadButton.innerHTML = '<i class="fas fa-images" aria-hidden="true"></i><span>الاستوديو</span>';
        var imageCameraButton = document.createElement('button');
        imageCameraButton.type = 'button';
        imageCameraButton.className = 'admin-image-camera-button';
        imageCameraButton.setAttribute('aria-label', 'التقاط صورة بالكاميرا');
        imageCameraButton.title = 'التقاط صورة بالكاميرا';
        imageCameraButton.innerHTML = '<i class="fas fa-camera" aria-hidden="true"></i><span>الكاميرا</span>';
        var imageUrlRow = document.createElement('div');
        imageUrlRow.className = 'admin-image-url-row';
        var imageClearButton = modal.querySelector('.admin-image-clear-button');
        var imageRotateButton = modal.querySelector('.admin-image-rotate-button');
        var imageActions = document.createElement('div');
        imageActions.className = 'admin-image-actions';
        imageActions.append(imageCameraButton, imageUploadButton);
        imageUrlRow.append(imageUrlInput, imageFileInput, imageCameraInput, imageActions);
        imageField.querySelector('.admin-image-url-row').replaceWith(imageUrlRow);
        var locationFields = modal.querySelector('.admin-location-fields');
        locationFields.insertBefore(categoryField, modal.querySelector('.admin-product-note-field') || imageField);
        renderAdminProductCategorySelect('');
        ['adminSalePrice'].forEach(function (inputId) {
            var label = modal.querySelector('label[for="' + inputId + '"]'), profit = document.createElement('small');
            profit.className = 'admin-live-profit';
            profit.dataset.profitFor = inputId;
            label.appendChild(profit);
        });
        document.body.appendChild(modal);
        modal.querySelector('#adminProductMoreToggle').addEventListener('click', function () {
            setAdminProductMoreExpanded(modal, modal.querySelector('#adminProductMoreToggle').getAttribute('aria-expanded') !== 'true');
        });
        createBulkProductAddDialog(modal);
        var locationEditForm = modal.querySelector('#locationEditForm');
        var priceWarning = document.createElement('div');
        priceWarning.className = 'below-cost-warning';
        priceWarning.hidden = true;
        priceWarning.setAttribute('role', 'alertdialog');
        priceWarning.setAttribute('aria-modal', 'true');
        priceWarning.setAttribute('aria-labelledby', 'belowCostWarningTitle');
        priceWarning.setAttribute('aria-describedby', 'belowCostWarningDescription');
        priceWarning.innerHTML = '<div class="below-cost-warning-card"><span class="below-cost-warning-icon"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i></span><h2 id="belowCostWarningTitle">تنبيه بشأن سعر البيع</h2><p id="belowCostWarningDescription">سعر البيع أقل من سعر الشراء. هل تريد حفظ المنتج على أي حال؟</p><div class="below-cost-warning-actions"><button type="button" class="below-cost-confirm-save">حفظ على أي حال</button><button type="button" class="below-cost-cancel-save">إلغاء</button></div></div>';
        modal.querySelector('.location-edit-content').appendChild(priceWarning);
        var defaultPriceWarningMessage = 'سعر البيع أقل من سعر الشراء. هل تريد حفظ المنتج على أي حال؟';
        var priceWarningSignature = '';
        var confirmedBelowCostSignature = '';
        var priceWarningForm = locationEditForm;
        var priceWarningSubmitter = modal.querySelector('.location-edit-save');
        var confirmBelowCostButton = priceWarning.querySelector('.below-cost-confirm-save');
        var cancelBelowCostButton = priceWarning.querySelector('.below-cost-cancel-save');
        var dismissPriceWarning = function () {
            priceWarning.hidden = true;
            priceWarningSignature = '';
            confirmedBelowCostSignature = '';
            priceWarningSubmitter.focus();
        };
        var showPriceWarning = function (signature, form, submitter, message) {
            priceWarningSignature = signature;
            confirmedBelowCostSignature = '';
            priceWarningForm = form || locationEditForm;
            priceWarningSubmitter = submitter || modal.querySelector('.location-edit-save');
            priceWarningSubmitter.disabled = false;
            priceWarning.querySelector('#belowCostWarningDescription').textContent = message || defaultPriceWarningMessage;
            priceWarning.hidden = false;
            confirmBelowCostButton.focus();
        };
        cancelBelowCostButton.addEventListener('click', dismissPriceWarning);
        confirmBelowCostButton.addEventListener('click', function () {
            if (!priceWarningSignature) return;
            confirmedBelowCostSignature = priceWarningSignature;
            priceWarningSignature = '';
            priceWarning.hidden = true;
            priceWarningForm.requestSubmit(priceWarningSubmitter);
        });
        var actions = modal.querySelector('.location-edit-actions');
        var cancelButton = modal.querySelector('.location-edit-cancel');
        var saveButton = modal.querySelector('.location-edit-save');
        var deleteButton = document.createElement('button');
        deleteButton.type = 'button';
        deleteButton.className = 'location-edit-delete';
        deleteButton.textContent = 'حذف';
        actions.insertBefore(deleteButton, saveButton);
        var cancelDeleteButton = document.createElement('button');
        cancelDeleteButton.type = 'button';
        cancelDeleteButton.className = 'location-edit-delete-cancel';
        cancelDeleteButton.textContent = 'إلغاء الحذف';
        cancelDeleteButton.hidden = true;
        actions.insertBefore(cancelDeleteButton, cancelButton);
        var confirmDeleteButton = document.createElement('button');
        confirmDeleteButton.type = 'button';
        confirmDeleteButton.className = 'location-edit-delete-confirm';
        confirmDeleteButton.textContent = 'تأكيد الحذف';
        confirmDeleteButton.hidden = true;
        actions.insertBefore(confirmDeleteButton, cancelButton);
        var setDeleteConfirmation = function (active) {
            var wasActive = actions.classList.contains('is-confirming-delete');
            actions.classList.toggle('is-confirming-delete', active);
            cancelButton.hidden = active;
            deleteButton.hidden = active || modal.dataset.mode === 'create';
            saveButton.hidden = active;
            cancelDeleteButton.hidden = !active;
            confirmDeleteButton.hidden = !active;
            ensureModalSaveFooter(modal);
            var footer = modal.querySelector('.location-edit-save-footer');
            if (!footer) return;
            var warning = footer.querySelector('.location-edit-delete-warning');
            if (active) {
                if (!warning) {
                    warning = document.createElement('p');
                    warning.className = 'location-edit-delete-warning';
                    warning.setAttribute('role', 'alert');
                    warning.appendChild(document.createTextNode('سيتم حذف المنتج "'));
                    var productName = document.createElement('bdi');
                    productName.textContent = modal.querySelector('#locationEditProduct').textContent.trim() || 'المنتج';
                    warning.appendChild(productName);
                    warning.appendChild(document.createTextNode('" نهائيًا'));
                }
                footer.insertBefore(warning, cancelDeleteButton);
                cancelDeleteButton.focus();
            } else {
                if (warning) warning.remove();
                if (wasActive && !modal.hidden) deleteButton.focus();
            }
        };
        var discardPendingImage = null;
        var close = function () {
            closeBulkProductAddDialog(modal, false, true);
            modal.dataset.imageUploadToken = String((Number(modal.dataset.imageUploadToken) || 0) + 1);
            if (modal._abortImageUpload) modal._abortImageUpload();
            modal._abortImageUpload = null;
            if (modal._resetBulkInvoiceReferenceImages) modal._resetBulkInvoiceReferenceImages();
            priceWarning.hidden = true;
            priceWarningSignature = '';
            confirmedBelowCostSignature = '';
            if (discardPendingImage) discardPendingImage();
            modal.querySelector('.admin-image-upload-button').disabled = false;
            modal.querySelector('.admin-image-camera-button').disabled = false;
            modal.querySelector('#imageUrlEditInput').disabled = false;
            modal.querySelector('.location-edit-save').disabled = true;
            modal.querySelector('.location-edit-save-another').disabled = true;
            setLastAddedProductNotice(modal, '');
            try {
                clearLastAddedProductName(storageScopeUid);
            } catch (error) {
                console.error('Unable to clear the locally saved last-added product name:', error);
                notify('تعذر مسح تذكير اسم المنتج السابق من هذا الجهاز.');
            }
            modal.querySelectorAll('.admin-image-file-input, .admin-image-camera-input').forEach(function (input) { input.value = ''; });
            if (clearLocalImagePreview) clearLocalImagePreview();
            if (actions.classList.contains('is-confirming-delete')) setDeleteConfirmation(false);
            modal.hidden = true;
            restoreModalFocus('locationEditModal');
            saveUiState();
        };
        modal.querySelector('.location-edit-close').addEventListener('click', close);
        modal.querySelector('.location-edit-cancel').addEventListener('click', close);
        modal.querySelector('#bulkProductCancel').addEventListener('click', close);
        deleteButton.addEventListener('click', function () {
            modal.querySelector('#locationEditError').textContent = '';
            setDeleteConfirmation(true);
        });
        cancelDeleteButton.addEventListener('click', function () {
            modal.querySelector('#locationEditError').textContent = '';
            setDeleteConfirmation(false);
        });
        confirmDeleteButton.addEventListener('click', async function () {
            var itemId = modal.dataset.itemId, error = modal.querySelector('#locationEditError');
            if (!itemId || modal.dataset.mode !== 'edit') return;
            var deletedItem = items.find(function (item) { return item.id === itemId; });
            var itemBefore = deletedItem ? auditSnapshot(deletedItem) : null;
            if (modal._abortImageUpload || modal.querySelector('.admin-image-upload-button').disabled || modal.querySelector('.admin-image-camera-button').disabled) {
                error.textContent = 'انتظر اكتمال رفع الصورة قبل حذف المنتج.';
                return;
            }
            error.textContent = '';
            confirmDeleteButton.disabled = true;
            cancelDeleteButton.disabled = true;
            try {
                if (!isGuestTrialUser() && deletedItem) {
                    await retireLocalImageBlobs(auth.currentUser.uid, deletedItem.images, []);
                }
                await userCollection('items').doc(itemId).delete();
                var logSaved = await recordDataChange('deleted', 'item', itemId, 'حذف منتج', itemBefore, null);
                var itemIndex = items.findIndex(function (item) { return item.id === itemId; });
                if (itemIndex !== -1) items.splice(itemIndex, 1);
                saveCache();
                if (discardPendingImage) discardPendingImage();
                if (clearLocalImagePreview) clearLocalImagePreview();
                modal.hidden = true;
                saveUiState();
                setDeleteConfirmation(false);
                renderProducts();
                notify('تم حذف المنتج' + (logSaved ? '' : '، لكن تعذر تسجيل العملية'));
            } catch (deleteError) {
                error.textContent = 'تعذر حذف المنتج حاليًا';
                console.error(deleteError);
            } finally {
                confirmDeleteButton.disabled = false;
                cancelDeleteButton.disabled = false;
            }
        });
        modal.addEventListener('click', function (event) {
            if (event.target.hasAttribute('data-close-location-edit')) close();
            if (event.target.closest('[data-add-bulk-registered-product]')) return;
            var registeredPicker = modal.querySelector('.bulk-registered-product-picker');
            var registeredPickerToggle = modal.querySelector('#bulkRegisteredProductDropdownToggle');
            if (!registeredPicker.contains(event.target) && !registeredPickerToggle.contains(event.target) &&
                !event.target.closest('[data-use-registered-product]')) {
                var registeredDropdown = modal.querySelector('#bulkRegisteredProductDropdown');
                if (!registeredDropdown.hidden) {
                    registeredDropdown.hidden = true;
                    modal.querySelector('#bulkRegisteredProductDropdownToggle').setAttribute('aria-expanded', 'false');
                }
            }
        });
        document.addEventListener('keydown', function (event) {
            if (modal.hidden) return;
            if (event.key === 'Escape') {
                if (modal._bulkProductAddBackdrop && !modal._bulkProductAddBackdrop.hidden) {
                    event.preventDefault();
                    closeBulkProductAddDialog(modal, true, false);
                } else if (!priceWarning.hidden) {
                    event.preventDefault();
                    dismissPriceWarning();
                } else if (!modal.querySelector('#bulkRegisteredProductDropdown').hidden) {
                    event.preventDefault();
                    modal.querySelector('#bulkRegisteredProductDropdown').hidden = true;
                    modal.querySelector('#bulkRegisteredProductDropdownToggle').setAttribute('aria-expanded', 'false');
                    modal.querySelector('#bulkRegisteredProductDropdownToggle').focus();
                } else close();
                return;
            }
            if (priceWarning.hidden || event.key !== 'Tab') return;
            var warningButtons = [confirmBelowCostButton, cancelBelowCostButton];
            var currentButton = warningButtons.indexOf(document.activeElement);
            if (event.shiftKey && currentButton <= 0) {
                event.preventDefault();
                warningButtons[warningButtons.length - 1].focus();
            } else if (!event.shiftKey && currentButton === warningButtons.length - 1) {
                event.preventDefault();
                warningButtons[0].focus();
            }
        });
        modal.querySelector('#locationEditEntryModes').addEventListener('click', function (event) {
            var modeButton = event.target.closest('[data-product-entry-mode]');
            if (modeButton) setProductEntryMode(modal, modeButton.dataset.productEntryMode);
        });
        modal.querySelector('#bulkRegisteredProductDropdownToggle').addEventListener('click', function () {
            var dropdown = modal.querySelector('#bulkRegisteredProductDropdown');
            var opening = dropdown.hidden;
            dropdown.hidden = !opening;
            this.setAttribute('aria-expanded', String(opening));
            if (opening) renderBulkRegisteredProductChoices(modal);
        });
        modal.querySelector('#bulkInvoiceDetailsToggle').addEventListener('click', function () {
            var content = modal.querySelector('#bulkInvoiceDetailsContent');
            var opening = content.hidden;
            setBulkInvoiceDetailsExpanded(modal, opening);
        });
        modal.addEventListener('click', function (event) {
            var content = modal.querySelector('#bulkInvoiceDetailsContent');
            var toggle = modal.querySelector('#bulkInvoiceDetailsToggle');
            if (content.hidden || content.contains(event.target) || toggle.contains(event.target)) return;
            setBulkInvoiceDetailsExpanded(modal, false);
        });
        modal.querySelector('#bulkRegisteredProductSearch').addEventListener('input', function () {
            renderBulkRegisteredProductChoices(modal);
        });
        modal.querySelector('#bulkRegisteredProductSortToggle').addEventListener('click', function (event) {
            event.stopPropagation();
            setBulkRegisteredProductSort(modal, bulkRegisteredProductSortMode === 'name-asc' ? 'stock-asc' : 'name-asc');
        });
        modal.querySelector('#bulkRegisteredProductChoices').addEventListener('click', function (event) {
            var addButton = event.target.closest('[data-add-bulk-registered-product]');
            if (!addButton) return;
            var item = items.find(function (entry) { return entry && String(entry.id) === addButton.dataset.addBulkRegisteredProduct; });
            var error = modal.querySelector('#bulkProductError');
            if (!item) {
                error.textContent = 'لم يعد المنتج متاحًا؛ حدّث قائمة المنتجات وحاول مجددًا.';
                renderBulkRegisteredProductChoices(modal);
                return;
            }
            var matchingDraft = bulkProductDrafts.find(function (draft) {
                var itemName = normalizeProductName(item.name);
                return Boolean(itemName) && !draft.isRegistered && normalizeProductName(draft.name) === itemName;
            });
            if (!addBulkRegisteredProduct(modal, item, matchingDraft && matchingDraft.id)) {
                error.textContent = bulkProductDrafts.length >= MAX_BULK_PRODUCTS
                    ? 'وصلت الإضافة إلى الحد الأقصى وهو ' + MAX_BULK_PRODUCTS + ' منتجًا.'
                    : 'تعذر دمج الكمية المدخلة؛ تحقق من أرقام الكمية وحاول مجددًا.';
            } else {
                error.textContent = '';
            }
            renderBulkProductRows(modal);
        });
        modal.querySelector('#addBulkProductRow').addEventListener('click', function () {
            openBulkProductAddDialog(modal);
        });
        modal.querySelector('#bulkProductRows').addEventListener('click', function (event) {
            var rowToggle = event.target.closest('[data-toggle-bulk-product]');
            if (rowToggle) {
                setBulkProductRowExpanded(modal, rowToggle, rowToggle.getAttribute('aria-expanded') !== 'true');
                return;
            }
            var currencyToggle = event.target.closest('[data-bulk-currency-toggle]');
            if (currencyToggle) {
                toggleBulkProductCurrency(modal, currencyToggle.dataset.bulkProductId, currencyToggle.dataset.bulkCurrencyToggle);
                return;
            }
            var quantityHelpButton = event.target.closest('[data-bulk-quantity-help]');
            if (quantityHelpButton) {
                event.preventDefault();
                notify('أدخل الكمية التي اشتريتها الآن فقط؛ ستُضاف إلى المخزون الحالي تلقائيًا.');
                return;
            }
            var useExistingButton = event.target.closest('[data-use-registered-product]');
            if (useExistingButton) {
                var draft = bulkProductDrafts.find(function (entry) { return entry.id === useExistingButton.dataset.useRegisteredProduct; });
                var conflict = draft && bulkProductDuplicateConflict(draft);
                if (conflict && conflict.type === 'registered') {
                    var merged = addBulkRegisteredProduct(modal, conflict.item, draft.id);
                    if (!merged) modal.querySelector('#bulkProductError').textContent = 'تعذر دمج الكمية المدخلة؛ تحقق من أرقام الكمية وحاول مجددًا.';
                    else modal.querySelector('#bulkProductError').textContent = '';
                    renderBulkProductRows(modal);
                }
                return;
            }
            var removeButton = event.target.closest('[data-remove-bulk-product]');
            if (!removeButton) return;
            delete bulkProductExpandedDrafts[removeButton.dataset.removeBulkProduct];
            bulkProductDrafts = bulkProductDrafts.filter(function (draft) { return draft.id !== removeButton.dataset.removeBulkProduct; });
            renderBulkProductRows(modal);
        });
        document.addEventListener('click', function (event) {
            if (modal.hidden) return;
            modal.querySelectorAll('[data-toggle-bulk-product][aria-expanded="true"]').forEach(function (toggle) {
                var row = toggle.closest('.bulk-product-row');
                if (row && row.contains(event.target)) return;
                setBulkProductRowExpanded(modal, toggle, false);
            });
        });
        modal.querySelector('#bulkProductRows').addEventListener('input', function (event) {
            var bulkField = event.target.closest('[data-bulk-product-field]');
            if (!bulkField) return;
            var bulkDraft = bulkProductDrafts.find(function (draft) { return draft.id === bulkField.dataset.bulkProductId; });
            if (bulkDraft) {
                bulkDraft[bulkField.dataset.bulkProductField] = bulkField.value;
                var row = bulkField.closest('.bulk-product-row');
                var index = bulkProductDrafts.indexOf(bulkDraft);
                if (row && index !== -1) updateBulkProductRowSummary(row, bulkDraft, index);
                updateBulkProductRowsStatus(modal);
                updateBulkInvoiceSummary(modal);
            }
        });
        modal.addEventListener('click', function (event) {
            var button = event.target.closest('[data-admin-currency-toggle]');
            if (button && modal.contains(button)) {
                if (!secondaryCurrencyEnabled()) return;
                var field = button.dataset.adminCurrencyToggle, input = modal.querySelector('#admin' + field.charAt(0).toUpperCase() + field.slice(1) + 'Price'), currentMode = modal.dataset[field + 'Currency'] || 'primary', nextMode = currentMode === 'primary' ? 'secondary' : 'primary', value = number(input.value);
                if (value !== null) setCurrencyAmountInput(input, valueFromPrimary(valueToPrimary(value, currentMode), nextMode));
                modal.dataset[field + 'Currency'] = nextMode;
                modal.querySelector('#admin' + field.charAt(0).toUpperCase() + field.slice(1) + 'CurrencyLabel').textContent = currencyLabel(nextMode);
                if (field === 'purchase') modal._purchasePriceEdited = true;
                updateAdminCurrencyPreviews(modal);
                updateAdminProfitLabels(modal);
            }
        });
        modal.addEventListener('input', function (event) {
            if (event.target && event.target.id === 'adminSecondSalePrice') updateAdminProfitLabels(modal);
            if (event.target && (event.target.id === 'adminPurchasePrice' || event.target.id === 'adminSalePrice')) updateAdminCurrencyPreviews(modal);
        });
        modal.querySelector('#adminPurchasePrice').addEventListener('input', function () {
            if (modal.dataset.mode === 'edit') modal._purchasePriceEdited = true;
        });
        var imageUploadStatus = modal.querySelector('.admin-image-upload-status');
        var imagePreviewRow = modal.querySelector('.admin-image-preview-row');
        var imagePreview = imagePreviewRow.querySelector('.admin-image-preview');
        var imagePreviewElement = imagePreview.querySelector('img');
        var imagePreviewText = imagePreview.querySelector('span');
        var imagePreviewOpenButton = document.createElement('button');
        imagePreviewOpenButton.type = 'button';
        imagePreviewOpenButton.className = 'admin-image-preview-open';
        imagePreviewOpenButton.setAttribute('aria-label', 'تكبير معاينة الصورة');
        imagePreviewOpenButton.appendChild(imagePreviewElement);
        imagePreview.replaceChildren(imagePreviewOpenButton, imagePreviewText);
        var imageSaveButton = modal.querySelector('.location-edit-save');
        var localImagePreviewUrl = '';
        var pendingCompressedImage = null;
        var uploadedPendingImageUrl = '';
        var selectedImageFile = null;
        var imageRotationDegrees = 0;
        var clearLocalImagePreview = function () {
            if (!localImagePreviewUrl) return;
            URL.revokeObjectURL(localImagePreviewUrl);
            localImagePreviewUrl = '';
        };
        discardPendingImage = function () {
            modal.dataset.imageSelectionToken = String((Number(modal.dataset.imageSelectionToken) || 0) + 1);
            pendingCompressedImage = null;
            uploadedPendingImageUrl = '';
            selectedImageFile = null;
            imageRotationDegrees = 0;
            imageRotateButton.disabled = true;
            clearLocalImagePreview();
        };
        modal._resetPendingImage = discardPendingImage;
        var updateImagePreview = function () {
            if (pendingCompressedImage) {
                discardPendingImage();
                imageUploadStatus.textContent = '';
            } else clearLocalImagePreview();
            var url = normalizeImageUrl(imageUrlInput.value);
            if (!imageUrlInput.value.trim()) {
                imagePreviewRow.hidden = true;
                imagePreviewElement.removeAttribute('src');
                imageRotateButton.disabled = !selectedImageFile;
                return;
            }
            imagePreviewRow.hidden = false;
            imagePreviewElement.hidden = false;
            imageRotateButton.disabled = !selectedImageFile && !url;
            imagePreviewText.textContent = url ? 'جارٍ تحميل المعاينة...' : 'الصورة الحالية غير صالحة؛ اختر صورة جديدة.';
            imagePreviewElement.onload = function () { imagePreviewText.textContent = ''; };
            imagePreviewElement.onerror = function () { imagePreviewElement.hidden = true; imagePreviewText.textContent = 'تعذر تحميل الصورة من هذا الرابط.'; };
            if (url) imagePreviewElement.src = url;
            else imagePreviewElement.removeAttribute('src');
        };
        var showCompressedImagePreview = function (file) {
            clearLocalImagePreview();
            localImagePreviewUrl = URL.createObjectURL(file);
            var previewUrl = localImagePreviewUrl;
            imagePreviewRow.hidden = false;
            imagePreviewElement.hidden = false;
            imageRotateButton.disabled = false;
            imagePreviewText.textContent = 'معاينة الصورة المضغوطة قبل الرفع.';
            imagePreviewElement.onload = function () {
                if (localImagePreviewUrl === previewUrl) imagePreviewText.textContent = 'معاينة الصورة المضغوطة قبل الرفع.';
            };
            imagePreviewElement.onerror = function () {
                if (localImagePreviewUrl === previewUrl) imagePreviewText.textContent = 'تعذر تحميل معاينة الصورة المضغوطة.';
            };
            imagePreviewElement.src = previewUrl;
        };
        imageUrlInput.addEventListener('input', function () {
            if (imageUrlInput.value.trim()) modal.dataset.imageCleared = 'false';
            updateImagePreview();
        });
        imageUploadButton.addEventListener('click', function () { imageFileInput.click(); });
        imageCameraButton.addEventListener('click', function () { imageCameraInput.click(); });
        imagePreviewOpenButton.addEventListener('click', function () {
            var source = imagePreviewElement.currentSrc || imagePreviewElement.src;
            if (!source || imagePreviewElement.hidden) return;
            var imageModal = ensureProductImageModal();
            var itemId = modal.dataset.mode === 'edit' ? modal.dataset.itemId : '';
            imageModal.dataset.itemId = itemId;
            imageModal.querySelector('.product-image-replace').hidden = !itemId;
            imageModal.querySelector('img').src = source;
            imageModal.querySelector('img').alt = modal.querySelector('#adminProductName').value || 'معاينة صورة المنتج';
            imageModal.hidden = false;
        });
        imageClearButton.addEventListener('click', function () {
            imageUrlInput.value = '';
            modal.dataset.imageCleared = 'true';
            imageUrlInput.dispatchEvent(new Event('input', { bubbles: true }));
        });
        imageRotateButton.addEventListener('click', async function () {
            if (imageRotateButton.disabled) return;
            var token = String((Number(modal.dataset.imageSelectionToken) || 0) + 1);
            modal.dataset.imageSelectionToken = token;
            imageSaveButton.disabled = true;
            imageRotateButton.disabled = true;
            imageUploadStatus.textContent = 'جارٍ تجهيز الصورة للتدوير...';
            try {
                if (!selectedImageFile) {
                    var sourceUrl = normalizeImageUrl(imageUrlInput.value);
                    var previewSource = imagePreviewElement.currentSrc || imagePreviewElement.src;
                    if (!sourceUrl && previewSource.indexOf('blob:') === 0) sourceUrl = previewSource;
                    if (!sourceUrl) throw new Error('تعذر تجهيز الصورة للتدوير. اخترها من الاستوديو وحاول مجددًا.');
                    var imageResponse;
                    try {
                        imageResponse = await fetch(sourceUrl, { mode: 'cors', credentials: 'omit' });
                    } catch (downloadError) {
                        throw new Error('تعذر تنزيل الصورة للتدوير. اخترها من الاستوديو وحاول مجددًا.');
                    }
                    if (!imageResponse.ok || imageResponse.type === 'opaque') {
                        throw new Error('تعذر تنزيل الصورة للتدوير. اخترها من الاستوديو وحاول مجددًا.');
                    }
                    var sourceBlob = await imageResponse.blob();
                    if (['image/jpeg', 'image/png', 'image/webp'].indexOf(sourceBlob.type) === -1) {
                        throw new Error('صيغة الصورة الحالية غير مدعومة للتدوير. اخترها من الاستوديو مجددًا.');
                    }
                    selectedImageFile = new File([sourceBlob], 'product-image.' + (sourceBlob.type === 'image/png' ? 'png' : sourceBlob.type === 'image/webp' ? 'webp' : 'jpg'), { type: sourceBlob.type });
                    imageRotationDegrees = 0;
                }
                var nextRotation = (imageRotationDegrees + 90) % 360;
                var rotatedImage = await compressProductImage(selectedImageFile, function () {
                    return modal.dataset.imageSelectionToken !== token || modal.hidden;
                }, nextRotation);
                if (modal.dataset.imageSelectionToken !== token || modal.hidden) return;
                pendingCompressedImage = rotatedImage;
                uploadedPendingImageUrl = '';
                imageRotationDegrees = nextRotation;
                showCompressedImagePreview(rotatedImage.file);
                imageUploadStatus.textContent = 'تم تدوير الصورة. سيتم حفظها عند حفظ المنتج.';
            } catch (rotationError) {
                if (modal.dataset.imageSelectionToken === token && !modal.hidden) {
                    console.error('Mobile admin product image rotation failed:', rotationError);
                    imageUploadStatus.textContent = rotationError.message || 'تعذر تدوير الصورة.';
                }
            } finally {
                if (modal.dataset.imageSelectionToken === token) {
                    imageSaveButton.disabled = false;
                    imageRotateButton.disabled = !selectedImageFile && !normalizeImageUrl(imageUrlInput.value);
                }
            }
        });
        [imageFileInput, imageCameraInput].forEach(function (fileInput) {
            fileInput.addEventListener('cancel', function () {
                fileInput.value = '';
            });
            fileInput.addEventListener('change', async function () {
                var file = fileInput.files && fileInput.files[0];
                if (!file) return;
                modal.dataset.imageCleared = 'false';
                if (['image/jpeg', 'image/png', 'image/webp'].indexOf(file.type) === -1) {
                    imageUploadStatus.textContent = 'الصيغ المسموحة JPEG وPNG وWebP فقط.';
                    fileInput.value = '';
                    return;
                }
                imageRotateButton.disabled = true;
                var token = String((Number(modal.dataset.imageSelectionToken) || 0) + 1);
                modal.dataset.imageSelectionToken = token;
                imageSaveButton.disabled = true;
                imageUploadStatus.textContent = 'جارٍ ضغط الصورة محليًا إلى 100 KB أو أقل...';
                try {
                    var compressedImage = await compressProductImage(file, function () {
                        return modal.dataset.imageSelectionToken !== token || modal.hidden;
                    }, 0);
                    if (modal.dataset.imageSelectionToken !== token || modal.hidden) return;
                    pendingCompressedImage = compressedImage;
                    uploadedPendingImageUrl = '';
                    selectedImageFile = file;
                    imageRotationDegrees = 0;
                    showCompressedImagePreview(compressedImage.file);
                    imageUploadStatus.textContent = isGuestTrialUser()
                        ? 'تم ضغط الصورة. سيتم حفظها محليًا عند حفظ المنتج.'
                        : 'تم ضغط الصورة. سيتم رفعها عند حفظ المنتج.';
                } catch (compressionError) {
                    if (modal.dataset.imageSelectionToken === token && !modal.hidden) {
                        console.error('Mobile admin product image compression failed:', compressionError);
                        imageUploadStatus.textContent = pendingCompressedImage
                            ? (compressionError.message || 'تعذر ضغط الصورة الجديدة.') + ' بقيت معاينة الصورة السابقة.'
                            : (compressionError.message || 'تعذر ضغط الصورة؛ اختر صورة أخرى وحاول مجددًا.');
                    }
                } finally {
                    if (modal.dataset.imageSelectionToken === token) {
                        imageSaveButton.disabled = false;
                        imageRotateButton.disabled = !selectedImageFile;
                        fileInput.value = '';
                    }
                }
            });
        });
        modal.querySelectorAll('#adminPurchasePrice, #adminSalePrice').forEach(function (input) {
            input.addEventListener('input', function () {
                if (input.id === 'adminPurchasePrice') modal._purchasePriceEdited = true;
                if (input.id === 'adminSalePrice' && modal.dataset.mode === 'edit') modal._salePriceEdited = true;
                updateAdminProfitLabels(modal);
            });
        });
        modal.querySelector('#adminProductName').addEventListener('input', function () {
            updateSingleProductNameConflict(modal);
        });
        modal.querySelector('#editExistingProductButton').addEventListener('click', function () {
            var existingItemId = this.dataset.itemId;
            var item = items.find(function (entry) { return entry && String(entry.id) === existingItemId; });
            if (!item) {
                modal.querySelector('#locationEditError').textContent = 'لم يعد المنتج متاحًا؛ حدّث قائمة المنتجات وحاول مجددًا.';
                this.hidden = true;
                return;
            }
            openLocationEdit(item);
            setLocationProductRestockMode(modal, item);
        });
        modal.addEventListener('click', function (event) {
            var helpButton = event.target.closest('[data-admin-quantity-help]');
            if (!helpButton || !modal.contains(helpButton)) return;
            event.preventDefault();
            notify('أدخل الكمية التي اشتريتها الآن فقط؛ ستُضاف إلى المخزون الحالي تلقائيًا.');
        });
        locationEditForm.addEventListener('submit', async function (event) {
            event.preventDefault();
            var itemId = modal.dataset.itemId, item = items.find(function (entry) { return entry.id === itemId; });
            var input = modal.querySelector('#locationEditInput'), error = modal.querySelector('#locationEditError'), save = modal.querySelector('.location-edit-save'), saveAnother = modal.querySelector('.location-edit-save-another');
            var isCreate = modal.dataset.mode === 'create';
            var shouldAddAnother = isCreate && event.submitter === saveAnother;
            var isRestocking = modal.dataset.restockMode === 'true';
            var imageUploadStarted = false;
            var localImageFallback = false;
            var localImageStoredId = '';
            var localImageStageToken = '';
            var productWriteCommitted = false;
            var reopenedForNextProduct = false;
            if (!item && !isCreate) return;
            var itemBefore = item ? auditSnapshot(item) : null;
            if (save.disabled) return;
            error.textContent = '';
            if (modal._abortImageUpload) {
                error.textContent = 'انتظر اكتمال رفع الصورة قبل الحفظ.';
                return;
            }
            save.disabled = true;
            save.dataset.saving = 'true';
            saveAnother.disabled = true;
            saveAnother.dataset.saving = 'true';
            try {
                var name = modal.querySelector('#adminProductName').value.trim(), location = input.value.trim(), note = modal.querySelector('#adminProductNote').value.trim(), imageInput = modal.querySelector('#imageUrlEditInput').value.trim(), imageUrl = pendingCompressedImage ? uploadedPendingImageUrl : normalizeImageUrl(imageInput);
                var guestImageMode = isGuestTrialUser();
                var localImageBlob = null;
                var purchasePrice = number(modal.querySelector('#adminPurchasePrice').value), salePrice = number(modal.querySelector('#adminSalePrice').value), quantity = number(modal.querySelector('#adminQuantity').value);
                var purchasedQuantity = quantity;
                var secondSaleInput = modal.querySelector('#adminSecondSalePrice');
                var secondSalePriceValue = secondSaleInput && secondSaleInput.value.trim() ? number(secondSaleInput.value) : null;
                if (!pendingCompressedImage && imageInput && !imageUrl) {
                    error.textContent = 'الصورة الحالية غير صالحة؛ اختر صورة جديدة.';
                    save.disabled = false;
                    return;
                }
                if (item && !modal._purchasePriceEdited) purchasePrice = number(item.purchasePrice);
                else purchasePrice = valueToPrimary(purchasePrice, modal.dataset.purchaseCurrency);
                if (item && !modal._salePriceEdited) salePrice = number(item.salePrice);
                else salePrice = valueToPrimary(salePrice, modal.dataset.saleCurrency);
                if (item && window.PriceHelpers && window.PriceHelpers.getPrimaryPriceFromInput) {
                    if (secondSalePriceValue !== null) secondSalePriceValue = window.PriceHelpers.getPrimaryPriceFromInput(secondSalePriceValue, item.secondSalePrice, modal.dataset.secondSaleCurrency === 'secondary', currency.exchangeRate);
                } else {
                    if (secondSalePriceValue !== null) secondSalePriceValue = valueToPrimary(secondSalePriceValue, modal.dataset.secondSaleCurrency);
                }
                if (!name) {
                    error.textContent = 'يرجى إدخال اسم المنتج';
                    save.disabled = false;
                    return;
                }
                if (note.length > 40) {
                    error.textContent = 'يجب ألا تتجاوز الملاحظة 40 حرفًا.';
                    save.disabled = false;
                    return;
                }
                if (isRestocking) {
                    if (purchasedQuantity === null || purchasedQuantity <= 0) {
                        error.textContent = 'أدخل كمية مشتراة جديدة أكبر من صفر.';
                        save.disabled = false;
                        return;
                    }
                    var currentStock = number(item.quantity);
                    if (currentStock === null || currentStock < 0) {
                        error.textContent = 'تعذر قراءة المخزون الحالي لهذا المنتج.';
                        save.disabled = false;
                        return;
                    }
                    quantity = currentStock + purchasedQuantity;
                    if (!Number.isFinite(quantity)) {
                        error.textContent = 'الكمية الجديدة أكبر من الحد المسموح.';
                        save.disabled = false;
                        return;
                    }
                }
                var invalidPrice = [purchasePrice, salePrice, quantity].some(function (value) { return value === null || value < 0; }) ||
                    (secondSalePriceValue !== null && secondSalePriceValue < 0);
                if (invalidPrice) {
                    error.textContent = 'يرجى إدخال أسعار وكمية صحيحة غير سالبة';
                    save.disabled = false;
                    return;
                }
                var nameConflict = findExistingProductByName(name);
                var nameUnchanged = Boolean(item) && normalizeProductName(name) === normalizeProductName(item.name);
                if ((isCreate && nameConflict) || (!isCreate && !nameUnchanged && nameConflict && String(nameConflict.id) !== String(itemId))) {
                    error.textContent = isCreate ? existingProductNameConflictMessage() : 'اسم المنتج مستخدم من قبل منتج آخر.';
                    save.disabled = false;
                    return;
                }
                var belowCost = salePrice < purchasePrice ||
                    (secondSalePriceValue !== null && secondSalePriceValue < purchasePrice);
                var belowCostSignature = JSON.stringify([purchasePrice, salePrice, secondSalePriceValue]);
                if (belowCost && confirmedBelowCostSignature !== belowCostSignature) {
                    showPriceWarning(belowCostSignature, locationEditForm, shouldAddAnother ? saveAnother : save);
                    return;
                }
                confirmedBelowCostSignature = '';
                if (guestImageMode && pendingCompressedImage) {
                    localImageBlob = new Blob([pendingCompressedImage.file], { type: 'image/jpeg' });
                    imageUrl = '';
                    imageUploadStatus.textContent = 'جارٍ حفظ الصورة محليًا...';
                } else if (pendingCompressedImage && !uploadedPendingImageUrl) {
                    imageUploadStarted = true;
                    if (!auth || !auth.currentUser) throw new Error('يجب تسجيل الدخول قبل رفع الصورة.');
                    imageUploadButton.disabled = true;
                    imageCameraButton.disabled = true;
                    imageUrlInput.disabled = true;
                    imageUploadStatus.textContent = 'جارٍ تحميل إعدادات Cloudinary...';
                    var config = await resolveCloudinaryConfig(auth.currentUser.uid);
                    if (modal.hidden || !pendingCompressedImage) return;
                    if (!config) {
                        localImageFallback = true;
                        localImageBlob = new Blob([pendingCompressedImage.file], { type: 'image/jpeg' });
                        imageUrl = '';
                        imageUploadStatus.textContent = localImageStorageNotice();
                    } else {
                        imageUploadStatus.textContent = 'جارٍ رفع الصورة...';
                        var request = uploadProductImage(pendingCompressedImage, config, function (percent) {
                            if (!modal.hidden) imageUploadStatus.textContent = 'جارٍ رفع الصورة... ' + percent + '%';
                        });
                        modal._abortImageUpload = request.abort;
                        uploadedPendingImageUrl = await request.promise;
                        modal._abortImageUpload = null;
                        imageUrl = uploadedPendingImageUrl;
                        imageUploadStatus.textContent = 'تم رفع الصورة؛ جارٍ حفظ بيانات المنتج...';
                    }
                } else if (pendingCompressedImage && uploadedPendingImageUrl) {
                    imageUploadStatus.textContent = 'تم رفع الصورة مسبقًا؛ جارٍ حفظ بيانات المنتج...';
                }
                if (guestImageMode && !localImageBlob && imageUrl) {
                    imageUploadStatus.textContent = 'جارٍ تنزيل الصورة وحفظها محليًا...';
                    localImageBlob = await downloadProductImageBlob(imageUrl);
                    imageUrl = '';
                }
                var previousImages = Array.isArray(item && item.images) ? item.images : [];
                var images = previousImages.map(function (image) { return image && typeof image === 'object' ? Object.assign({}, image) : image; });
                var keepExistingLocalImage = item && !localImageBlob &&
                    !imageInput && modal.dataset.imageCleared !== 'true' &&
                    images.some(isLocalProductImage);
                if (localImageBlob) {
                    var localImageId = await makeLocalProductImageId(localImageBlob);
                    if (!guestImageMode) {
                        localImageStageToken = await saveLocalImageBlob(auth.currentUser.uid, localImageId, localImageBlob);
                        localImageStoredId = localImageId;
                    }
                    images = [{
                        localId: localImageId,
                        blob: localImageBlob,
                        contentType: 'image/jpeg',
                        isPrimary: true,
                        local: !guestImageMode
                    }];
                } else if (keepExistingLocalImage) {
                    images.forEach(function (image, index) {
                        if (image && typeof image === 'object') image.isPrimary = index === 0;
                    });
                } else if (imageUrl) {
                    var primaryIndex = images.findIndex(function (image) { return image && image.isPrimary; });
                    if (primaryIndex === -1) primaryIndex = images.findIndex(function (image) { return image && typeof image === 'object' && image.url; });
                    if (primaryIndex === -1) primaryIndex = images.findIndex(function (image) { return typeof image === 'string' && image.trim(); });
                    if (primaryIndex !== -1 && typeof images[primaryIndex] === 'object' && images[primaryIndex].local === true) {
                        images[primaryIndex] = { url: imageUrl, isPrimary: true };
                    } else if (primaryIndex !== -1 && typeof images[primaryIndex] === 'object') images[primaryIndex].url = imageUrl;
                    else if (primaryIndex !== -1) images[primaryIndex] = { url: imageUrl, isPrimary: true };
                    else images.unshift({ url: imageUrl, isPrimary: true });
                    var primaryImageIndex = primaryIndex === -1 ? 0 : primaryIndex;
                    images.forEach(function (image, index) { if (image && typeof image === 'object') image.isPrimary = index === primaryImageIndex; });
                } else {
                    images = [];
                }
                var categoryId = modal.querySelector('#adminProductCategoryId').value;
                var selectedCategory = categories.find(function (entry) { return entry.id === categoryId; });
                var categoryName = selectedCategory ? selectedCategory.name : (item && item.categoryId === categoryId ? item.categoryName || '' : '');
                var persistedImages = images.map(function (image) {
                    if (!image || typeof image !== 'object' || image.local !== true) return image;
                    var metadata = Object.assign({}, image);
                    delete metadata.blob;
                    delete metadata.localMissing;
                    return metadata;
                });
                var productData = { name: name, note: note, location: location, categoryId: categoryId || null, categoryName: categoryName, images: persistedImages, purchasePrice: purchasePrice, salePrice: salePrice, quantity: quantity, updatedAt: Date.now() };
                if (currency.secondSalePriceEnabled && currency.secondSalePriceMode === 'manual') productData.secondSalePrice = secondSalePriceValue;
                if (!guestImageMode && item) {
                    await retireLocalImageBlobs(auth.currentUser.uid, previousImages, images);
                }
                if (isCreate) {
                    productData.createdAt = Date.now();
                    var created = await userCollection('items').add(productData);
                    productWriteCommitted = true;
                    items.push(Object.assign({ id: created.id }, productData, { images: images }));
                } else {
                    var itemRef = userCollection('items').doc(itemId);
                    if (isRestocking) {
                        productData.quantity = await db.runTransaction(function (transaction) {
                            return transaction.get(itemRef).then(function (snapshot) {
                                if (!snapshot.exists) throw new Error('المنتج لم يعد موجودًا.');
                                var latestStock = number((snapshot.data() || {}).quantity);
                                if (latestStock === null || latestStock < 0) throw new Error('تعذر قراءة المخزون الحالي لهذا المنتج.');
                                var updatedQuantity = latestStock + purchasedQuantity;
                                if (!Number.isFinite(updatedQuantity)) throw new Error('الكمية الجديدة أكبر من الحد المسموح.');
                                productData.quantity = updatedQuantity;
                                transaction.update(itemRef, productData);
                                return updatedQuantity;
                            });
                        });
                    } else {
                        await itemRef.update(productData);
                    }
                    productWriteCommitted = true;
                    Object.assign(item, productData, { images: images });
                }
                if (localImageStoredId) {
                    try {
                        await commitLocalImageBlobs(auth.currentUser.uid, [{
                            localId: localImageStoredId,
                            token: localImageStageToken
                        }]);
                    } catch (commitError) {
                        console.error('Unable to finalize a saved local product image:', commitError);
                    }
                }
                var savedItem = isCreate
                    ? Object.assign({ id: created.id }, productData, { images: images })
                    : Object.assign({}, item, productData, { images: images });
                var logSaved = await recordDataChange(isCreate ? 'created' : 'updated', 'item', isCreate ? created.id : itemId, isCreate ? 'إنشاء منتج' : (isRestocking ? 'إضافة كمية مشتراة وتعديل المنتج' : 'تعديل بيانات منتج'), itemBefore, savedItem);
                saveCache();
                if (pendingCompressedImage) imageUrlInput.value = guestImageMode ? '' : uploadedPendingImageUrl;
                if (discardPendingImage) discardPendingImage();
                var reminderStorageFailed = false;
                if (shouldAddAnother) {
                    try {
                        saveLastAddedProductName(storageScopeUid, name);
                    } catch (reminderError) {
                        reminderStorageFailed = true;
                        console.error('Unable to save the locally remembered last-added product name:', reminderError);
                    }
                } else if (isCreate) {
                    setLastAddedProductNotice(modal, '');
                    try {
                        clearLastAddedProductName(storageScopeUid);
                    } catch (reminderError) {
                        reminderStorageFailed = true;
                        console.error('Unable to clear the locally saved last-added product name:', reminderError);
                    }
                }
                modal.hidden = true;
                if (modal._resetBulkInvoiceReferenceImages) modal._resetBulkInvoiceReferenceImages();
                saveUiState();
                renderProducts();
                notify((isCreate ? 'تم إنشاء المنتج' : (isRestocking ? 'تم تحديث المنتج وإضافة الكمية المشتراة للمخزون' : 'تم تحديث بيانات المنتج')) +
                    (logSaved ? '' : '، لكن تعذر تسجيل العملية') + (localImageFallback ? ' — ' + localImageStorageNotice() : '') +
                    (reminderStorageFailed ? '، وتعذر تحديث تذكير اسم المنتج محليًا' : ''));
                var savedImages = Array.isArray(savedItem.images) ? savedItem.images : [];
                var savedPrimary = savedImages.find(function (image) { return image && image.isPrimary; }) || savedImages[0];
                var savedImageUrl = productImageUrl(savedItem, savedPrimary, savedImages.indexOf(savedPrimary));
                if (modal.dataset.showImageAfterSave === 'true' && savedImageUrl) {
                    var imageModal = ensureProductImageModal();
                    imageModal.dataset.itemId = itemId || (created && created.id) || '';
                    imageModal.querySelector('.product-image-replace').hidden = !imageModal.dataset.itemId;
                    imageModal.querySelector('img').src = savedImageUrl;
                    imageModal.querySelector('img').alt = name || 'صورة المنتج';
                    imageModal.hidden = false;
                }
                modal.dataset.showImageAfterSave = 'false';
                if (shouldAddAnother) {
                    reopenedForNextProduct = true;
                    openNewProduct(name);
                }
            } catch (updateError) {
                if (localImageStoredId && !productWriteCommitted) {
                    console.warn('Product save result could not be confirmed; retained its local image in case Firestore committed the write.');
                }
                if (modal.hidden) return;
                if (isRestocking && updateError && [
                    'المنتج لم يعد موجودًا.',
                    'تعذر قراءة المخزون الحالي لهذا المنتج.',
                    'الكمية الجديدة أكبر من الحد المسموح.'
                ].indexOf(updateError.message) !== -1) {
                    error.textContent = updateError.message;
                } else if (pendingCompressedImage && uploadedPendingImageUrl) {
                    error.textContent = 'تم رفع الصورة لكن تعذر حفظ المنتج. اضغط حفظ للمحاولة مجددًا؛ لن يعاد رفع الصورة.';
                    imageUploadStatus.textContent = 'تم رفع الصورة، وتعذر حفظ بيانات المنتج. يمكنك إعادة المحاولة.';
                } else if ((guestImageMode || localImageFallback) && updateError && updateError.message) {
                    error.textContent = updateError.message;
                    imageUploadStatus.textContent = '';
                } else if (imageUploadStarted) {
                    error.textContent = updateError.message || 'تعذر رفع الصورة إلى Cloudinary؛ لم يتم حفظ المنتج.';
                    imageUploadStatus.textContent = '';
                } else {
                    error.textContent = isCreate ? 'تعذر إنشاء المنتج حاليًا' : 'تعذر حفظ بيانات المنتج حاليًا';
                }
                console.error(updateError);
            } finally {
                modal._abortImageUpload = null;
                save.dataset.saving = 'false';
                saveAnother.dataset.saving = 'false';
                imageUploadButton.disabled = false;
                imageCameraButton.disabled = false;
                imageUrlInput.disabled = false;
                if (!modal.hidden && !reopenedForNextProduct) {
                    save.disabled = false;
                    saveAnother.disabled = saveAnother.hidden;
                }
            }
        });
        var bulkInvoiceCameraInput = modal.querySelector('#bulkInvoiceCameraInput');
        var bulkInvoiceGalleryInput = modal.querySelector('#bulkInvoiceGalleryInput');
        var bulkInvoiceImageStatus = modal.querySelector('#bulkInvoiceReferenceStatus');
        var setBulkInvoiceReferenceBusy = function (busy) {
            modal.dataset.bulkInvoiceReferenceBusy = String(busy);
            modal.querySelector('#bulkInvoiceCameraButton').disabled = busy;
            modal.querySelector('#bulkInvoiceGalleryButton').disabled = busy;
            modal.querySelectorAll('.bulk-invoice-reference-add, .bulk-invoice-reference-remove').forEach(function (button) {
                button.disabled = busy;
            });
        };
        modal._resetBulkInvoiceReferenceImages = function () {
            modal.dataset.bulkInvoiceReferenceToken = String((Number(modal.dataset.bulkInvoiceReferenceToken) || 0) + 1);
            if (modal._abortBulkInvoiceImageUpload) modal._abortBulkInvoiceImageUpload();
            modal._abortBulkInvoiceImageUpload = null;
            bulkInvoiceReferenceImages.forEach(function (image) { URL.revokeObjectURL(image.previewUrl); });
            bulkInvoiceReferenceImages = [];
            bulkInvoiceCameraInput.value = '';
            bulkInvoiceGalleryInput.value = '';
            bulkInvoiceImageStatus.textContent = '';
            setBulkInvoiceReferenceBusy(false);
            renderBulkInvoiceReferenceImages(modal);
        };
        var processBulkInvoiceReferenceFile = async function (fileInput) {
            var file = fileInput.files && fileInput.files[0];
            if (!file || modal.dataset.bulkInvoiceReferenceBusy === 'true') return;
            if (['image/jpeg', 'image/png', 'image/webp'].indexOf(file.type) === -1) {
                bulkInvoiceImageStatus.textContent = 'الصيغ المسموحة JPEG وPNG وWebP فقط.';
                fileInput.value = '';
                return;
            }
            var token = String((Number(modal.dataset.bulkInvoiceReferenceToken) || 0) + 1);
            modal.dataset.bulkInvoiceReferenceToken = token;
            setBulkInvoiceReferenceBusy(true);
            bulkInvoiceImageStatus.textContent = 'جارٍ ضغط الصورة محليًا إلى 100 KB أو أقل...';
            try {
                var compressedImage = await compressProductImage(file, function () {
                    return modal.hidden || modal.dataset.bulkInvoiceReferenceToken !== token;
                }, 0);
                if (modal.hidden || modal.dataset.bulkInvoiceReferenceToken !== token) return;
                bulkInvoiceReferenceImages.push({
                    id: makeLocalProductImageId(),
                    compressed: compressedImage,
                    previewUrl: URL.createObjectURL(compressedImage.file),
                    uploadedUrl: ''
                });
                renderBulkInvoiceReferenceImages(modal);
                bulkInvoiceImageStatus.textContent = isGuestTrialUser()
                    ? 'تم ضغط الصورة؛ ستُحفظ محليًا ضمن العملية.'
                    : 'تم ضغط الصورة؛ ستُرفع ضمن العملية.';
            } catch (compressionError) {
                if (!modal.hidden && modal.dataset.bulkInvoiceReferenceToken === token) {
                    console.error('Mobile admin invoice reference image compression failed:', compressionError);
                    bulkInvoiceImageStatus.textContent = compressionError.message || 'تعذر ضغط الصورة؛ اختر صورة أخرى وحاول مجددًا.';
                }
            } finally {
                if (modal.dataset.bulkInvoiceReferenceToken === token) {
                    fileInput.value = '';
                    setBulkInvoiceReferenceBusy(false);
                }
            }
        };
        [bulkInvoiceCameraInput, bulkInvoiceGalleryInput].forEach(function (fileInput) {
            fileInput.addEventListener('cancel', function () { fileInput.value = ''; });
            fileInput.addEventListener('change', function () { processBulkInvoiceReferenceFile(fileInput); });
        });
        modal.querySelector('#bulkInvoiceCameraButton').addEventListener('click', function () {
            if (modal.dataset.bulkInvoiceReferenceBusy !== 'true') bulkInvoiceCameraInput.click();
        });
        modal.querySelector('#bulkInvoiceGalleryButton').addEventListener('click', function () {
            if (modal.dataset.bulkInvoiceReferenceBusy !== 'true') bulkInvoiceGalleryInput.click();
        });
        modal.querySelector('#bulkInvoiceReferenceImages').addEventListener('click', function (event) {
            var addButton = event.target.closest('[data-bulk-reference-add]');
            if (addButton) {
                if (modal.dataset.bulkInvoiceReferenceBusy !== 'true') bulkInvoiceCameraInput.click();
                return;
            }
            var removeButton = event.target.closest('[data-bulk-reference-remove]');
            if (!removeButton || modal.dataset.bulkInvoiceReferenceBusy === 'true') return;
            var imageIndex = bulkInvoiceReferenceImages.findIndex(function (image) {
                return image.id === removeButton.dataset.bulkReferenceRemove;
            });
            if (imageIndex === -1) return;
            URL.revokeObjectURL(bulkInvoiceReferenceImages[imageIndex].previewUrl);
            bulkInvoiceReferenceImages.splice(imageIndex, 1);
            renderBulkInvoiceReferenceImages(modal);
            bulkInvoiceImageStatus.textContent = '';
        });
        renderBulkInvoiceReferenceImages(modal);

        var bulkProductForm = modal.querySelector('#bulkProductForm');
        var bulkInvoiceLocalFallback = false;
        var prepareBulkInvoiceReferenceImages = async function () {
            bulkInvoiceLocalFallback = false;
            if (isGuestTrialUser()) {
                bulkInvoiceImageStatus.textContent = 'جارٍ حفظ صور الفاتورة محليًا...';
                return bulkInvoiceReferenceImages.map(function (image) {
                    return {
                        localId: image.id,
                        blob: new Blob([image.compressed.file], { type: 'image/jpeg' }),
                        contentType: 'image/jpeg'
                    };
                });
            }
            var needsUpload = bulkInvoiceReferenceImages.some(function (image) { return !image.uploadedUrl; });
            if (!needsUpload) return bulkInvoiceReferenceImages.map(function (image) { return { url: image.uploadedUrl }; });
            if (!auth || !auth.currentUser) throw new Error('يجب تسجيل الدخول قبل رفع صور الفاتورة.');
            bulkInvoiceImageStatus.textContent = 'جارٍ تحميل إعدادات Cloudinary...';
            var config = await resolveCloudinaryConfig(auth.currentUser.uid);
            if (modal.hidden) throw new Error('أُلغيت عملية رفع صور الفاتورة.');
            if (!config) {
                bulkInvoiceLocalFallback = true;
                bulkInvoiceImageStatus.textContent = localImageStorageNotice();
                return bulkInvoiceReferenceImages.map(function (image) {
                    if (image.uploadedUrl) return { url: image.uploadedUrl };
                    return {
                        localId: image.id,
                        blob: new Blob([image.compressed.file], { type: 'image/jpeg' }),
                        contentType: 'image/jpeg',
                        local: true
                    };
                });
            }
            for (var index = 0; index < bulkInvoiceReferenceImages.length; index += 1) {
                var image = bulkInvoiceReferenceImages[index];
                if (image.uploadedUrl) continue;
                bulkInvoiceImageStatus.textContent = 'جارٍ رفع صورة الفاتورة ' + (index + 1) + ' من ' + bulkInvoiceReferenceImages.length + '...';
                var request = uploadProductImage(image.compressed, config, function (percent) {
                    if (!modal.hidden) {
                        bulkInvoiceImageStatus.textContent = 'جارٍ رفع صورة الفاتورة ' + (index + 1) + ' من ' + bulkInvoiceReferenceImages.length + '... ' + percent + '%';
                    }
                });
                modal._abortBulkInvoiceImageUpload = request.abort;
                try {
                    image.uploadedUrl = await request.promise;
                } finally {
                    modal._abortBulkInvoiceImageUpload = null;
                }
                if (modal.hidden) throw new Error('أُلغيت عملية رفع صور الفاتورة.');
            }
            bulkInvoiceImageStatus.textContent = 'تم رفع الصور؛ جارٍ تسجيل العملية...';
            return bulkInvoiceReferenceImages.map(function (image) { return { url: image.uploadedUrl }; });
        };
        bulkProductForm.addEventListener('submit', async function (event) {
            event.preventDefault();
            if (modal.dataset.mode !== 'create' || modal.dataset.productEntryMode !== 'bulk') return;
            var save = modal.querySelector('#bulkProductSave');
            var error = modal.querySelector('#bulkProductError');
            if (save.disabled) return;
            error.textContent = '';
            if (modal._bulkProductAddDraft && !bulkProductDraftIsEmpty(modal._bulkProductAddDraft)) {
                error.textContent = 'أكمل إضافة المنتج المفتوح أو امسح بياناته قبل حفظ الفاتورة.';
                openBulkProductAddDialog(modal);
                return;
            }
            modal._bulkProductAddDraft = null;
            if (modal.dataset.bulkInvoiceReferenceBusy === 'true') {
                error.textContent = 'انتظر انتهاء تجهيز صورة الفاتورة قبل الإضافة.';
                return;
            }
            var prepared = prepareBulkProductEntries(modal);
            if (prepared.error) {
                error.textContent = prepared.error;
                return;
            }
            var belowCostProducts = prepared.products.filter(function (product) { return product.salePrice < product.purchasePrice; });
            var belowCostSignature = JSON.stringify(belowCostProducts.map(function (product) {
                return [product.name, product.purchasePrice, product.salePrice];
            }));
            if (belowCostProducts.length && confirmedBelowCostSignature !== belowCostSignature) {
                var warningMessage = belowCostProducts.length === 1
                    ? 'يوجد منتج في الإضافة الجماعية سعر بيعه أقل من سعر الشراء. هل تريد إضافته على أي حال؟'
                    : 'يوجد منتجات في الإضافة الجماعية أسعار بيعها أقل من أسعار الشراء. هل تريد إضافتها على أي حال؟';
                showPriceWarning(belowCostSignature, bulkProductForm, save, warningMessage);
                return;
            }
            confirmedBelowCostSignature = '';
            save.disabled = true;
            setBulkInvoiceReferenceBusy(true);
            try {
                var traderName = modal.querySelector('#bulkProductTrader').value.trim();
                var note = modal.querySelector('#bulkProductNote').value.trim();
                var referenceImages = await prepareBulkInvoiceReferenceImages();
                if (modal.hidden) return;
                var result = await saveBulkProductInvoice(prepared, traderName, note, referenceImages);
                result.items.forEach(function (savedItem) {
                    var existingIndex = items.findIndex(function (item) { return String(item.id) === String(savedItem.id); });
                    if (existingIndex === -1) items.push(savedItem);
                    else Object.assign(items[existingIndex], savedItem);
                });
                bulkProductDrafts = [];
                bulkProductExpandedDrafts = Object.create(null);
                saveCache();
                modal.hidden = true;
                if (modal._resetBulkInvoiceReferenceImages) modal._resetBulkInvoiceReferenceImages();
                saveUiState();
                renderProducts();
                if (!$('historyModal').hidden && activeRecordsTab === 'invoices') loadPurchaseInvoices(true);
                notify('تمت إضافة ' + result.items.length + ' منتجًا وتسجيل العملية' +
                    (bulkInvoiceLocalFallback ? ' — ' + localImageStorageNotice() : ''));
            } catch (bulkSaveError) {
                if (modal.hidden) return;
                error.textContent = bulkSaveError && bulkSaveError.message
                    ? bulkSaveError.message
                    : 'تعذر إضافة المنتجات حاليًا؛ لم تُحفظ العملية.';
                console.error(bulkSaveError);
            } finally {
                if (!modal.hidden) {
                    setBulkInvoiceReferenceBusy(false);
                    save.disabled = false;
                }
            }
        });
        return modal;
    }

    function setAdminCurrencyInput(modal, field, primaryValue, mode) {
        var effectiveMode = effectiveCurrencyMode(mode);
        var labelId = '#admin' + field.charAt(0).toUpperCase() + field.slice(1) + 'CurrencyLabel';
        var inputId = '#admin' + field.charAt(0).toUpperCase() + field.slice(1) + 'Price';
        var inputValue = primaryValue === null ? '' : valueFromPrimary(primaryValue, effectiveMode);
        if (field === 'sale' && inputValue !== '') inputValue = formatAdminSalePriceInput(inputValue);
        modal.dataset[field + 'Currency'] = effectiveMode;
        modal.querySelector(labelId).textContent = currencyLabel(effectiveMode);
        setCurrencyAmountInput(modal.querySelector(inputId), inputValue);
        modal.querySelector('[data-admin-currency-toggle="' + field + '"]').hidden = !secondaryCurrencyEnabled();
        updateAdminCurrencyPreviews(modal);
    }

    function formatAdminSalePriceInput(value) {
        var amount = number(value);
        if (amount === null) return '';
        var precisionAdjustment = Number.EPSILON * Math.max(1, Math.abs(amount));
        return String(Number((Math.floor((amount + precisionAdjustment) * 100) / 100).toFixed(2)));
    }

    function updateAdminCurrencyPreviews(modal) {
        ['purchase', 'sale'].forEach(function (field) {
            var preview = modal.querySelector('[data-admin-currency-preview="' + field + '"]');
            var input = modal.querySelector('#admin' + field.charAt(0).toUpperCase() + field.slice(1) + 'Price');
            if (!preview || !input) return;
            var amount = input.value.trim() ? number(input.value) : null;
            if (!secondaryCurrencyEnabled() || amount === null) {
                preview.hidden = true;
                preview.textContent = '';
                return;
            }
            var mode = effectiveCurrencyMode(modal.dataset[field + 'Currency']);
            preview.textContent = '≈ ' + price(mode === 'secondary' ? primary(amount) : secondary(amount)) + ' ' +
                (mode === 'secondary' ? '$' : secondaryCurrencyName());
            preview.hidden = false;
        });
    }

    function renderAdminSecondSalePriceField(modal, item) {
        var field = modal.querySelector('.admin-second-sale-price-field');
        var editFields = modal.querySelector('.admin-edit-fields');
        var locationFields = modal.querySelector('.admin-location-fields');
        var locationField = modal.querySelector('#locationEditInput').parentElement;
        var quantityField = modal.querySelector('.admin-quantity-field');
        if (!currency.secondSalePriceEnabled) {
            field.hidden = true;
            field.replaceChildren();
            if (locationField.parentElement !== editFields || locationField.previousElementSibling !== quantityField) {
                editFields.insertBefore(locationField, quantityField.nextSibling);
            }
            return;
        }
        if (locationField.parentElement !== locationFields) {
            var categoryField = locationFields.querySelector('.admin-category-field');
            locationFields.insertBefore(locationField, categoryField || locationFields.firstChild);
        }
        field.hidden = false;
        if (currency.secondSalePriceMode === 'manual') {
            field.innerHTML = '<label for="adminSecondSalePrice">' + esc(currency.secondSalePriceName) + ' <span id="adminSecondSaleCurrencyLabel"></span><small class="admin-live-profit" data-profit-for="adminSecondSalePrice"></small></label><div class="admin-currency-input"><input id="adminSecondSalePrice" type="text" inputmode="decimal" data-currency-amount-input><button type="button" data-admin-currency-toggle="secondSale" aria-label="تبديل عملة السعر الإضافي">⇄</button></div>';
            modal.dataset.secondSaleCurrency = defaultCurrencyMode('sale');
            var secondPrice = item && item.secondSalePrice !== null && item.secondSalePrice !== undefined && item.secondSalePrice !== ''
                ? number(item.secondSalePrice)
                : null;
            setAdminCurrencyInput(modal, 'secondSale', secondPrice, modal.dataset.secondSaleCurrency);
        } else {
            field.innerHTML = '<label>' + esc(currency.secondSalePriceName) + '</label><p class="admin-second-sale-preview" id="adminSecondSalePricePreview"></p>';
        }
        updateAdminProfitLabels(modal);
    }

    function updateAdminProfitLabels(modal) {
        var purchase = number(modal.querySelector('#adminPurchasePrice').value);
        if (purchase !== null) purchase = valueToPrimary(purchase, modal.dataset.purchaseCurrency);
        ['sale', 'secondSale'].forEach(function (field) {
            var input = modal.querySelector('#admin' + field.charAt(0).toUpperCase() + field.slice(1) + 'Price');
            var label = modal.querySelector('[data-profit-for="admin' + field.charAt(0).toUpperCase() + field.slice(1) + 'Price"]');
            if (!label || !input) return;
            var value = input.value.trim() ? number(input.value) : null;
            if (value !== null) value = valueToPrimary(value, modal.dataset[field + 'Currency']);
            if (purchase === null || value === null || purchase <= 0) { label.textContent = ' —'; label.classList.remove('negative-profit'); return; }
            var percent = Math.round(((value - purchase) / purchase) * 100);
            label.textContent = ' ' + (percent < 0 ? '-' : '') + money(Math.abs(percent)) + '%';
            label.classList.toggle('negative-profit', percent < 0);
        });
        var preview = modal.querySelector('#adminSecondSalePricePreview');
        if (preview) {
            var salePrimary = null;
            if (modal.dataset.mode === 'edit' && !modal._salePriceEdited) {
                var item = items.find(function (entry) { return entry.id === modal.dataset.itemId; });
                if (item) salePrimary = number(item.salePrice);
            }
            if (salePrimary === null) {
                var saleInput = number(modal.querySelector('#adminSalePrice').value);
                salePrimary = saleInput === null ? null : valueToPrimary(saleInput, modal.dataset.saleCurrency);
            }
            var percent = currency.secondSalePricePercent === null || currency.secondSalePricePercent === undefined || currency.secondSalePricePercent === ''
                ? null
                : number(currency.secondSalePricePercent);
            var calculated = salePrimary === null || percent === null ? null : (salePrimary * (currency.secondSalePriceMode === 'increase'
                ? 1 + percent / 100
                : 1 - percent / 100));
            preview.textContent = calculated === null ? 'أدخل سعر البيع الأساسي لعرض السعر المحسوب' : formatCurrentPrice(calculated);
        }
    }

    function openLocationEdit(item) {
        var modal = ensureLocationEditModal();
        if (modal.hidden) modalReturnFocus.locationEditModal = document.activeElement;
        setAdminProductMoreExpanded(modal, false);
        setLastAddedProductNotice(modal, '');
        try {
            clearLastAddedProductName(storageScopeUid);
        } catch (error) {
            console.error('Unable to clear the locally saved last-added product name:', error);
        }
        if (modal._resetPendingImage) modal._resetPendingImage();
        if (modal._resetBulkInvoiceReferenceImages) modal._resetBulkInvoiceReferenceImages();
        modal.dataset.showImageAfterSave = 'false';
        var content = modal.querySelector('.location-edit-content');
        modal.querySelector('.admin-image-upload-button').disabled = false;
        modal.querySelector('.admin-image-camera-button').disabled = false;
        modal.querySelector('#imageUrlEditInput').disabled = false;
        modal.querySelector('.location-edit-save').disabled = true;
        modal.querySelector('.location-edit-save-another').disabled = true;
        modal.dataset.mode = 'edit';
        modal.dataset.itemId = item.id;
        resetLocationProductRestockMode(modal);
        setProductEntryMode(modal, 'single');
        modal.querySelector('.location-edit-actions').classList.remove('is-create');
        modal.querySelector('.location-edit-delete').hidden = false;
        modal.querySelector('.location-edit-cancel').hidden = false;
        modal.querySelector('.location-edit-save').hidden = false;
        modal.querySelector('.location-edit-delete-cancel').hidden = true;
        modal.querySelector('.location-edit-delete-confirm').hidden = true;
        modal.querySelector('.location-edit-actions').classList.remove('is-confirming-delete');
        modal.querySelector('#locationEditEyebrow').hidden = false;
        modal.querySelector('#locationEditTitle').hidden = true;
        modal.querySelector('#locationEditEyebrow').textContent = 'تعديل بيانات المنتج';
        modal.querySelector('#locationEditTitle').textContent = 'تعديل المنتج';
        modal.querySelector('.location-edit-save').textContent = 'حفظ التعديل';
        modal.querySelector('#locationEditProduct').textContent = item.name || 'منتج';
        modal.querySelector('#locationEditProduct').hidden = true;
        modal.querySelector('#adminProductName').value = item.name || '';
        modal.querySelector('#adminProductNote').value = String(item.note || '');
        modal.querySelector('#locationEditInput').value = item.location || '';
        renderAdminProductCategorySelect(item.categoryId || '');
        var primaryImage = Array.isArray(item.images) ? (item.images.find(function (image) { return image && image.isPrimary; }) || item.images.find(function (image) { return image && typeof image === 'object' && (image.url || isLocalProductImage(image)); }) || item.images.find(function (image) { return typeof image === 'string' && image.trim(); })) : null;
        var primaryImageIndex = primaryImage ? item.images.indexOf(primaryImage) : -1;
        var existingLocalImage = isLocalProductImage(primaryImage);
        modal.dataset.imageCleared = 'false';
        modal.querySelector('#imageUrlEditInput').value = existingLocalImage
            ? ''
            : normalizeImageUrl(typeof primaryImage === 'string' ? primaryImage : primaryImage && primaryImage.url);
        modal.querySelector('#imageUrlEditInput').dispatchEvent(new Event('input'));
        if (existingLocalImage) {
            var localImagePreview = modal.querySelector('.admin-image-preview-row');
            var localImageElement = localImagePreview.querySelector('img');
            localImagePreview.hidden = false;
            var localImagePreviewUrl = productImageUrl(item, primaryImage, primaryImageIndex);
            localImageElement.hidden = !localImagePreviewUrl;
            if (localImagePreviewUrl) localImageElement.src = localImagePreviewUrl;
            localImageElement.alt = item.name || 'صورة المنتج';
            localImagePreview.querySelector('span').textContent = localImagePreviewUrl
                ? 'الصورة محفوظة محليًا.'
                : 'الصورة المحلية غير متاحة على هذا الجهاز.';
            modal.querySelector('.admin-image-rotate-button').disabled = false;
        }
        modal.querySelector('.admin-image-upload-status').textContent = '';
        modal.querySelectorAll('.admin-image-file-input, .admin-image-camera-input').forEach(function (input) { input.value = ''; });
        modal.dataset.purchaseCurrency = defaultCurrencyMode('purchase');
        modal._purchasePriceEdited = false;
        modal.dataset.saleCurrency = defaultCurrencyMode('sale');
        var purchasePrice = number(item.purchasePrice);
        setAdminCurrencyInput(modal, 'purchase', purchasePrice, modal.dataset.purchaseCurrency);
        setAdminCurrencyInput(modal, 'sale', number(item.salePrice) || 0, modal.dataset.saleCurrency);
        modal._salePriceEdited = false;
        renderAdminSecondSalePriceField(modal, item);
        if (modal.dataset.purchaseCurrency === 'primary' && purchasePrice !== null) setCurrencyAmountInput(modal.querySelector('#adminPurchasePrice'), purchasePrice);
        modal.querySelector('#adminQuantity').value = number(item.quantity) || 0;
        updateAdminProfitLabels(modal);
        modal.querySelector('#locationEditError').textContent = '';
        modal.querySelector('#editExistingProductButton').hidden = true;
        updateSingleProductNameConflict(modal);
        modal.hidden = false;
        ensureModalSaveFooter(modal);
        focusModalInitialElement(modal);
        requestAnimationFrame(function () {
            content.style.top = '';
            content.style.left = '';
        });
    }

    function openNewProduct(lastAddedProductName) {
        if (typeof lastAddedProductName !== 'string') lastAddedProductName = '';
        var modal = ensureLocationEditModal();
        if (modal.hidden) modalReturnFocus.locationEditModal = document.activeElement;
        setAdminProductMoreExpanded(modal, false);
        closeBulkProductAddDialog(modal, false, true);
        if (modal._resetPendingImage) modal._resetPendingImage();
        if (modal._resetBulkInvoiceReferenceImages) modal._resetBulkInvoiceReferenceImages();
        modal.dataset.showImageAfterSave = 'false';
        modal.querySelector('.admin-image-upload-button').disabled = false;
        modal.querySelector('.admin-image-camera-button').disabled = false;
        modal.querySelector('#imageUrlEditInput').disabled = false;
        modal.querySelector('.location-edit-save').disabled = true;
        modal.querySelector('.location-edit-save').dataset.saving = 'false';
        modal.querySelector('.location-edit-save-another').disabled = true;
        modal.querySelector('.location-edit-save-another').dataset.saving = 'false';
        modal.querySelector('#bulkProductSave').disabled = false;
        modal.dataset.mode = 'create';
        modal.dataset.itemId = '';
        resetLocationProductRestockMode(modal);
        bulkProductDrafts = [];
        bulkProductExpandedDrafts = Object.create(null);
        bulkRegisteredProductSortMode = 'name-asc';
        modal.querySelector('#bulkProductTrader').value = '';
        modal.querySelector('#bulkProductNote').value = '';
        modal.querySelector('#bulkProductError').textContent = '';
        modal.querySelector('#bulkRegisteredProductDropdown').hidden = true;
        modal.querySelector('#bulkRegisteredProductDropdownToggle').setAttribute('aria-expanded', 'false');
        modal.querySelector('#bulkRegisteredProductSearch').value = '';
        setBulkRegisteredProductSort(modal, 'name-asc');
        renderBulkProductRows(modal);
        setProductEntryMode(modal, 'single');
        modal.querySelector('.location-edit-actions').classList.add('is-create');
        modal.querySelector('.location-edit-delete').hidden = true;
        modal.querySelector('.location-edit-cancel').hidden = false;
        modal.querySelector('.location-edit-save').hidden = false;
        modal.querySelector('.location-edit-delete-cancel').hidden = true;
        modal.querySelector('.location-edit-delete-confirm').hidden = true;
        modal.querySelector('.location-edit-actions').classList.remove('is-confirming-delete');
        modal.querySelector('#locationEditEyebrow').hidden = true;
        modal.querySelector('#locationEditEyebrow').textContent = 'إضافة منتج';
        modal.querySelector('#locationEditTitle').textContent = 'إضافة منتج فردي';
        modal.querySelector('#locationEditTitle').hidden = false;
        modal.querySelector('#locationEditProduct').textContent = '';
        modal.querySelector('#locationEditProduct').hidden = true;
        modal.querySelector('.location-edit-save').textContent = 'حفظ';
        modal.querySelector('#adminProductName').value = '';
        modal.querySelector('#adminProductNote').value = '';
        modal.querySelector('#locationEditInput').value = '';
        renderAdminProductCategorySelect('');
        modal.querySelector('#imageUrlEditInput').value = '';
        modal.querySelector('#imageUrlEditInput').dispatchEvent(new Event('input'));
        modal.querySelector('.admin-image-upload-status').textContent = '';
        modal.querySelectorAll('.admin-image-file-input, .admin-image-camera-input').forEach(function (input) { input.value = ''; });
        modal.dataset.purchaseCurrency = defaultCurrencyMode('purchase');
        modal.dataset.saleCurrency = defaultCurrencyMode('sale');
        setAdminCurrencyInput(modal, 'purchase', null, modal.dataset.purchaseCurrency);
        setAdminCurrencyInput(modal, 'sale', null, modal.dataset.saleCurrency);
        modal._salePriceEdited = false;
        renderAdminSecondSalePriceField(modal, null);
        modal._purchasePriceEdited = false;
        modal.querySelector('#adminQuantity').value = '';
        modal.querySelector('#locationEditError').textContent = '';
        updateAdminProfitLabels(modal);
        updateSingleProductNameConflict(modal);
        modal.hidden = false;
        ensureModalSaveFooter(modal);
        restoreLastAddedProductNotice(modal, lastAddedProductName);
        focusModalInitialElement(modal);
        requestAnimationFrame(function () {});
    }

    function notify(message) {
        var el = $('toast'); el.textContent = message; el.classList.add('show');
        clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2600);
    }

    function setOfflineReadOnlyMode(offline, messageOverride) {
        offlineReadOnlyMode = Boolean(offline);
        var banner = $('offlineReadonlyBanner');
        if (!banner) return;
        var user = auth && auth.currentUser;
        var show = offlineReadOnlyMode && user && !user.isAnonymous && approvedAuthUid === user.uid;
        banner.hidden = !show;
        if (show) {
            var message = $('offlineReadonlyMessage');
            if (message) message.textContent = messageOverride || (navigator.onLine === false
                ? 'لا يوجد اتصال بالإنترنت.'
                : 'تعذر التحقق من الاتصال؛ البيانات للقراءة فقط.');
            var time = $('offlineLastSyncTime');
            var timestamp = lastSyncAt || lastCacheSavedAt;
            if (time) time.textContent = timestamp
                ? 'آخر تحديث: ' + new Date(timestamp).toLocaleString('ar')
                : 'لا توجد بيانات محفوظة بعد';
        }
    }

    function assertRegisteredWriteAllowed() {
        if (isGuestTrialUser() || (navigator.onLine !== false && !offlineReadOnlyMode)) return;
        var message = navigator.onLine === false
            ? 'انقطع الاتصال بالإنترنت؛ لم يتم إرسال التغيير.'
            : 'تعذر التحقق من الاتصال أو صلاحية الحساب؛ لم يتم إرسال التغيير.';
        var error = new Error(message);
        error.code = 'offline/unavailable';
        window.dispatchEvent(new CustomEvent('idara:offline-write-blocked', { detail: { message: message } }));
        throw error;
    }

    window.addEventListener('idara:offline-write-blocked', function (event) {
        setOfflineReadOnlyMode(true);
        notify(event.detail && event.detail.message || 'انقطع الاتصال بالإنترنت؛ لم يتم إرسال التغيير.');
    });

    window.addEventListener('idara:online-write-confirmed', function () {
        setOfflineReadOnlyMode(false);
    });

    window.addEventListener('offline', function () {
        clearAuthReconnectRetry();
        if (auth && auth.currentUser && !auth.currentUser.isAnonymous) setOfflineReadOnlyMode(true);
    });

    window.addEventListener('online', function () {
        if (!auth || !auth.currentUser) return;
        clearAuthReconnectRetry();
        var currentUser = auth.currentUser;
        window.setTimeout(function () {
            if (isCurrentAuthUser(currentUser.uid)) applyAuthState(currentUser, true);
        }, 750);
    });

    function sortedAdminCategories() {
        return categories.slice().sort(function (a, b) {
            return String(a.name || '').localeCompare(String(b.name || ''), 'ar', { sensitivity: 'base' });
        });
    }

    function renderAdminProductCategorySelect(selectedId) {
        var select = $('adminProductCategoryId');
        var field = select && select.closest('.admin-category-field');
        if (field) field.hidden = !categoriesEnabled;
        if (!select) return;
        var selectedCategoryId = selectedId === undefined ? select.value : String(selectedId || '');
        select.replaceChildren();
        var noCategory = document.createElement('option');
        noCategory.value = '';
        noCategory.textContent = '-- بدون فئة --';
        select.appendChild(noCategory);
        sortedAdminCategories().forEach(function (category) {
            var option = document.createElement('option');
            option.value = category.id;
            option.textContent = category.name || 'فئة';
            select.appendChild(option);
        });
        if (selectedCategoryId && !categories.some(function (category) { return category.id === selectedCategoryId; })) {
            var item = items.find(function (entry) { return entry.categoryId === selectedCategoryId; });
            var unavailable = document.createElement('option');
            unavailable.value = selectedCategoryId;
            unavailable.textContent = item && item.categoryName ? item.categoryName : 'فئة غير متاحة';
            select.appendChild(unavailable);
        }
        select.value = selectedCategoryId;
        refreshAppSelect(select);
    }

    function renderCategoryProductChecklist(categoryId, containerId, selection, searchValue, allowAssigned) {
        var container = $(containerId);
        if (!container) return;
        container.replaceChildren();
        if (!categoryId && allowAssigned) {
            var emptyChoice = document.createElement('div');
            emptyChoice.className = 'category-products-empty';
            emptyChoice.textContent = 'اختر فئة أولاً';
            container.appendChild(emptyChoice);
            return;
        }
        var search = String(searchValue || '').trim().toLocaleLowerCase();
        var products = items.filter(function (item) {
            var eligible = !item.categoryId || item.categoryId === categoryId;
            return eligible && String(item.name || '').toLocaleLowerCase().includes(search);
        }).sort(compareArabic);
        if (!products.length) {
            var empty = document.createElement('div');
            empty.className = 'category-products-empty';
            empty.textContent = search ? 'لا توجد منتجات مطابقة' : 'لا توجد منتجات غير مصنفة أو ضمن هذه الفئة';
            container.appendChild(empty);
            return;
        }
        products.forEach(function (item) {
            var label = document.createElement('label');
            label.className = 'category-product-option';
            var checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.dataset.categoryProductId = item.id;
            checkbox.checked = selection.has(item.id);
            var name = document.createElement('span');
            name.textContent = item.name || 'منتج';
            label.appendChild(checkbox);
            label.appendChild(name);
            container.appendChild(label);
        });
    }

    function renderAdminCategorySettings() {
        var list = $('adminCategoriesList');
        renderAdminProductCategorySelect();
        if (!list || $('categorySettingsModal').hidden) return;
        list.replaceChildren();
        if (!categories.length) {
            var empty = document.createElement('div');
            empty.className = 'admin-category-empty';
            empty.textContent = categoriesLoaded ? 'لا توجد فئات' : 'جارٍ تحميل الفئات...';
            list.appendChild(empty);
        }
        sortedAdminCategories().forEach(function (category) {
            var products = items.filter(function (item) { return item.categoryId === category.id; }).sort(compareArabic);
            var card = document.createElement('article');
            card.className = 'admin-category-card';
            var heading = document.createElement('div');
            heading.className = 'admin-category-heading';
            var name = document.createElement('button');
            name.type = 'button';
            name.className = 'admin-category-name';
            name.dataset.categoryAction = 'edit';
            name.dataset.categoryId = category.id;
            name.setAttribute('aria-label', 'تعديل فئة ' + (category.name || ''));
            name.textContent = category.name || 'فئة';
            var count = document.createElement('span');
            count.className = 'admin-category-count';
            count.textContent = products.length + ' منتج';
            heading.appendChild(name);
            heading.appendChild(count);
            card.appendChild(heading);
            list.appendChild(card);
        });

        var select = $('manageCategorySelect');
        var selectedId = managedCategoryId || select.value;
        select.replaceChildren();
        var placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = 'اختر فئة';
        select.appendChild(placeholder);
        sortedAdminCategories().forEach(function (category) {
            var option = document.createElement('option');
            option.value = category.id;
            option.textContent = category.name || 'فئة';
            select.appendChild(option);
        });
        select.value = selectedId;
        if (select.value !== selectedId) {
            managedCategoryId = '';
            managedCategorySelection = new Set();
        }
        refreshAppSelect(select);
        renderCategoryProductChecklist(managedCategoryId, 'manageProductsChecklist', managedCategorySelection, $('manageProductSearch').value, true);
        if (!$('categoryCreateModal').hidden) {
            renderCategoryProductChecklist('', 'newCategoryProductsChecklist', newCategoryProductSelection, $('newCategoryProductSearch').value, false);
        }
    }

    function activateCategoryTab(tab) {
        var tabs = $('categorySettingsPanel').querySelectorAll('[data-category-tab]');
        tabs.forEach(function (button) {
            var active = button === tab;
            button.classList.toggle('active', active);
            button.setAttribute('aria-selected', String(active));
            button.tabIndex = active ? 0 : -1;
            var panel = $(button.dataset.categoryTab);
            if (panel) panel.hidden = !active;
        });
        ensureModalSaveFooter($('categorySettingsModal'));
    }

    async function createAdminCategory() {
        var name = $('newCategoryName').value.trim();
        var error = $('categoryCreateError');
        if (!name) {
            error.textContent = 'يرجى إدخال اسم الفئة';
            return;
        }
        var save = $('saveNewCategory');
        save.disabled = true;
        error.textContent = '';
        var category = { name: name, createdAt: Date.now() };
        var createdCategory = false;
        try {
            var categoryRef;
            categoryRef = userCollection('categories').doc();
            await categoryRef.set(category);
            createdCategory = true;
            var selectedItems = items.filter(function (item) {
                return newCategoryProductSelection.has(item.id) && !item.categoryId;
            });
            var selectedItemsBefore = selectedItems.map(function (item) { return Object.assign({}, item); });
            for (var start = 0; start < selectedItems.length; start += 450) {
                var batch = db.batch();
                selectedItems.slice(start, start + 450).forEach(function (item) {
                    batch.update(userCollection('items').doc(item.id), { categoryId: categoryRef.id, categoryName: name });
                });
                await batch.commit();
            }
            var categoryIndex = categories.findIndex(function (entry) { return entry.id === categoryRef.id; });
            var createdCategoryData = Object.assign({ id: categoryRef.id }, category);
            if (categoryIndex === -1) categories.push(createdCategoryData);
            else categories[categoryIndex] = createdCategoryData;
            selectedItems.forEach(function (item) { item.categoryId = categoryRef.id; item.categoryName = name; });
            var logSaved = await recordDataChange('created', 'category', categoryRef.id, 'إنشاء فئة وإسناد المنتجات المحددة', {
                category: null,
                products: selectedItemsBefore
            }, {
                category: createdCategoryData,
                products: selectedItems.map(function (item) { return item; })
            });
            $('categoryCreateModal').hidden = true;
            $('newCategoryName').value = '';
            newCategoryProductSelection = new Set();
            renderAdminCategorySettings();
            notify('تمت إضافة الفئة' + (logSaved ? '' : '، لكن تعذر تسجيل العملية'));
        } catch (errorValue) {
            console.error('Mobile admin category creation failed:', errorValue);
            if (createdCategory) {
                var partialLogSaved = await recordDataChange('created', 'category', categoryRef.id, 'إنشاء فئة؛ تعذر إسناد جميع المنتجات', null, {
                    category: { id: categoryRef.id, name: name },
                    selectedProductIds: selectedItems ? selectedItems.map(function (item) { return item.id; }) : []
                });
                $('categoryCreateModal').hidden = true;
                renderAdminCategorySettings();
                notify('تمت إضافة الفئة، لكن تعذر إسناد بعض المنتجات' + (partialLogSaved ? '' : ' وتعذر تسجيل العملية'));
            } else {
                error.textContent = 'تعذر إضافة الفئة حاليًا';
            }
        } finally {
            save.disabled = false;
            if ($('categorySettingsModal').hidden && $('categoryCreateModal').hidden) document.body.style.overflow = '';
        }
    }

    async function saveAdminCategoryProducts() {
        var categoryId = managedCategoryId;
        var category = categories.find(function (entry) { return entry.id === categoryId; });
        var error = $('categoryManageError');
        if (!category) {
            error.textContent = 'اختر فئة أولاً';
            return;
        }
        error.textContent = '';
        var currentProducts = items.filter(function (item) { return item.categoryId === categoryId; });
        var changes = [];
        currentProducts.forEach(function (item) {
            if (!managedCategorySelection.has(item.id)) changes.push({ item: item, categoryId: null, categoryName: '' });
        });
        items.forEach(function (item) {
            if (!item.categoryId && managedCategorySelection.has(item.id)) changes.push({ item: item, categoryId: categoryId, categoryName: category.name });
        });
        if (!changes.length) {
            error.textContent = 'لم يتم تغيير أي منتج';
            return;
        }
        var save = $('saveCategoryProducts');
        save.disabled = true;
        save.dataset.saving = 'true';
        var saved = false;
        try {
            var changesBefore = changes.map(function (change) { return Object.assign({}, change.item); });
            for (var start = 0; start < changes.length; start += 450) {
                var batch = db.batch();
                changes.slice(start, start + 450).forEach(function (change) {
                    batch.update(userCollection('items').doc(change.item.id), {
                        categoryId: change.categoryId,
                        categoryName: change.categoryName
                    });
                });
                await batch.commit();
            }
            changes.forEach(function (change) {
                change.item.categoryId = change.categoryId;
                change.item.categoryName = change.categoryName;
            });
            var logSaved = await recordDataChange('updated', 'category', categoryId, 'تحديث المنتجات المرتبطة بالفئة', changesBefore, changes.map(function (change) {
                return Object.assign({}, change.item, { categoryId: change.categoryId, categoryName: change.categoryName });
            }));
            managedCategorySelection = new Set(items.filter(function (item) { return item.categoryId === categoryId; }).map(function (item) { return item.id; }));
            saved = true;
            renderAdminCategorySettings();
            notify('تم تحديث منتجات الفئة' + (logSaved ? '' : '، لكن تعذر تسجيل العملية'));
        } catch (errorValue) {
            console.error('Mobile admin category assignment failed:', errorValue);
            error.textContent = 'تعذر حفظ منتجات الفئة؛ تحقق من الاتصال ثم أعد المحاولة';
        } finally {
            save.dataset.saving = 'false';
            save.disabled = saved;
        }
    }

    function openAdminCategoryEditor(categoryId) {
        var category = categories.find(function (entry) { return entry.id === categoryId; });
        if (!category) return;
        $('categoryEditModal').dataset.categoryId = categoryId;
        $('editCategoryName').value = category.name || '';
        $('categoryEditError').textContent = '';
        $('saveEditedCategory').disabled = true;
        openModal('categoryEditModal');
    }

    async function updateAdminCategory() {
        var categoryId = $('categoryEditModal').dataset.categoryId;
        var category = categories.find(function (entry) { return entry.id === categoryId; });
        if (!category) return;
        var name = $('editCategoryName').value.trim();
        var error = $('categoryEditError');
        if (!name) {
            error.textContent = 'يرجى إدخال اسم الفئة';
            return;
        }
        var save = $('saveEditedCategory');
        save.disabled = true;
        save.dataset.saving = 'true';
        var saved = false;
        error.textContent = '';
        try {
            var linkedProducts = items.filter(function (item) { return item.categoryId === categoryId; });
            var before = {
                category: Object.assign({}, category),
                products: linkedProducts.map(function (item) { return Object.assign({}, item); })
            };
            var updated = { name: name };
            await userCollection('categories').doc(categoryId).update(updated);
            for (var start = 0; start < linkedProducts.length; start += 450) {
                var batch = db.batch();
                linkedProducts.slice(start, start + 450).forEach(function (item) {
                    batch.update(userCollection('items').doc(item.id), { categoryName: name });
                });
                await batch.commit();
            }
            Object.assign(category, updated);
            items.forEach(function (item) {
                if (item.categoryId === categoryId) item.categoryName = updated.name;
            });
            renderAdminCategorySettings();
            saveCache();
            saved = true;
            closeModal('categoryEditModal');
            var logSaved = await recordDataChange('updated', 'category', categoryId, 'تعديل اسم الفئة ومنتجاتها', before, {
                category: Object.assign({}, category),
                products: items.filter(function (item) { return item.categoryId === categoryId; })
            });
            notify('تم تحديث الفئة' + (logSaved ? '' : '، لكن تعذر تسجيل العملية'));
        } catch (errorValue) {
            console.error('Mobile admin category update failed:', errorValue);
            error.textContent = 'تعذر تحديث الفئة حاليًا';
        } finally {
            save.dataset.saving = 'false';
            save.disabled = saved;
        }
    }

    async function deleteAdminCategory(categoryId) {
        var category = categories.find(function (entry) { return entry.id === categoryId; });
        if (!category || !confirm('حذف الفئة "' + category.name + '"؟ ستبقى المنتجات دون فئة.')) return;
        var assignedItems = items.filter(function (item) { return item.categoryId === categoryId; });
        var before = { category: Object.assign({}, category), products: assignedItems.map(function (item) { return Object.assign({}, item); }) };
        try {
            for (var start = 0; start < assignedItems.length; start += 450) {
                var batch = db.batch();
                assignedItems.slice(start, start + 450).forEach(function (item) {
                    batch.update(userCollection('items').doc(item.id), { categoryId: null, categoryName: '' });
                });
                await batch.commit();
            }
            await userCollection('categories').doc(categoryId).delete();
            assignedItems.forEach(function (item) { item.categoryId = null; item.categoryName = ''; });
            categories = categories.filter(function (entry) { return entry.id !== categoryId; });
            if (managedCategoryId === categoryId) {
                managedCategoryId = '';
                managedCategorySelection = new Set();
            }
            renderAdminCategorySettings();
            saveCache();
            var logSaved = await recordDataChange('deleted', 'category', categoryId, 'حذف فئة وإزالة ارتباط منتجاتها', before, null);
            notify('تم حذف الفئة' + (logSaved ? '' : '، لكن تعذر تسجيل العملية'));
            if ($('categoryEditModal').dataset.categoryId === categoryId) closeModal('categoryEditModal');
        } catch (errorValue) {
            console.error('Mobile admin category deletion failed:', errorValue);
            notify('تعذر حذف الفئة أو بعض منتجاتها');
        }
    }

    function updateCustomScrollbar() {
        var track = $('customScrollbar'), thumb = $('customScrollbarThumb');
        if (!track || !thumb) return;
        var cards = Array.from(document.querySelectorAll('.product-card'));
        if (!cards.length) { track.hidden = true; return; }
        var firstCard = cards[0];
        var lastCard = cards[cards.length - 1];
        var firstRect = firstCard.getBoundingClientRect();
        var lastRect = lastCard.getBoundingClientRect();
        var trackTop = Math.max(74, firstRect.top);
        var trackBottom = Math.min(window.innerHeight - 24, lastRect.bottom);
        var trackHeight = Math.max(58, trackBottom - trackTop);
        track.style.top = trackTop + 'px';
        track.style.height = trackHeight + 'px';
        track.hidden = false;

        var contentStart = firstRect.top + window.scrollY;
        var contentEnd = lastRect.bottom + window.scrollY;
        var contentHeight = Math.max(1, contentEnd - contentStart);
        var viewportHeight = Math.max(1, window.innerHeight - 24);
        if (contentHeight <= viewportHeight + 80) { thumb.style.height = '0px'; thumb.style.transform = 'translateY(0px)'; track.hidden = true; return; }

        var thumbHeight = Math.max(48, Math.min(trackHeight - 8, trackHeight * viewportHeight / contentHeight));
        var scrollRange = Math.max(1, contentHeight - viewportHeight);
        var thumbTop = Math.max(0, Math.min(trackHeight - thumbHeight, ((window.scrollY - contentStart + 24) / scrollRange) * (trackHeight - thumbHeight)));
        thumb.style.height = thumbHeight + 'px';
        thumb.style.transform = 'translateY(' + thumbTop + 'px)';
        track.setAttribute('aria-valuenow', String(Math.round(((window.scrollY - contentStart + 24) / scrollRange) * 100)));
    }

    function setupCustomScrollbar() {
        var track = $('customScrollbar'), thumb = $('customScrollbarThumb');
        if (!track || !thumb) return;
        var dragging = false, startY = 0, startTop = 0;
        thumb.addEventListener('pointerdown', function (event) {
            markManualScrollIntent(event);
            dragging = true; startY = event.clientY; startTop = thumb.getBoundingClientRect().top - track.getBoundingClientRect().top;
            thumb.setPointerCapture(event.pointerId); event.preventDefault();
        });
        thumb.addEventListener('pointermove', function (event) {
            if (!dragging) return;
            var trackHeight = track.offsetHeight, thumbHeight = thumb.offsetHeight, maxThumbTop = Math.max(0, trackHeight - thumbHeight), nextTop = Math.max(0, Math.min(maxThumbTop, startTop + event.clientY - startY));
            var cards = Array.from(document.querySelectorAll('.product-card'));
            if (!cards.length) return;
            var firstCard = cards[0];
            var lastCard = cards[cards.length - 1];
            var contentStart = firstCard.getBoundingClientRect().top + window.scrollY;
            var contentEnd = lastCard.getBoundingClientRect().bottom + window.scrollY;
            var contentHeight = Math.max(1, contentEnd - contentStart);
            var viewportHeight = Math.max(1, window.innerHeight - 24);
            var scrollRange = Math.max(1, contentHeight - viewportHeight);
            window.scrollTo(0, Math.max(0, contentStart + (nextTop / maxThumbTop) * scrollRange - 24));
        });
        thumb.addEventListener('pointerup', function () { dragging = false; });
        thumb.addEventListener('pointercancel', function () { dragging = false; });
        track.addEventListener('pointerdown', function (event) {
            markManualScrollIntent(event);
            if (event.target === thumb) return;
            var rect = track.getBoundingClientRect(), target = Math.max(0, Math.min(track.offsetHeight, event.clientY - rect.top)), cards = Array.from(document.querySelectorAll('.product-card'));
            if (!cards.length) return;
            var firstCard = cards[0];
            var lastCard = cards[cards.length - 1];
            var contentStart = firstCard.getBoundingClientRect().top + window.scrollY;
            var contentEnd = lastCard.getBoundingClientRect().bottom + window.scrollY;
            var contentHeight = Math.max(1, contentEnd - contentStart);
            var viewportHeight = Math.max(1, window.innerHeight - 24);
            var scrollRange = Math.max(1, contentHeight - viewportHeight);
            window.scrollTo({ top: Math.max(0, contentStart + (target / track.offsetHeight) * scrollRange - 24), behavior: 'smooth' });
        });
    }

    function saveCache() {
        if (!storageScopeUid) return;
        if (isGuestTrialUser()) return;
        applyPendingSyncRevisionIncrements();
        lastCacheSavedAt = Date.now();
        window.XMetalGuestLocalStore.setLocalState(storageScopeUid, localStateKey('pos-cache', storageScopeUid), {
            version: 5,
            uid: storageScopeUid,
            items: items,
            sales: salesForCache(),
            salesInvoiceDetails: salesInvoiceDetailsCache,
            categories: categories,
            currency: currency,
            syncVersions: syncVersions,
            syncMetadataInitialized: syncMetadataInitialized,
            categoriesEnabled: categoriesEnabled,
            productsLoaded: productsLoaded,
            categoriesLoaded: categoriesLoaded,
            scrollY: window.scrollY,
            savedAt: lastCacheSavedAt,
            serverSyncedAt: lastSyncAt
        }).catch(function (error) {
            console.error('Unable to persist the local Firestore cache:', error);
        });
    }

    async function restoreCache(uid, generation) {
        if (!uid || !isCurrentDataLoad(uid, generation)) return false;
        if (isGuestTrialUser()) return false;
        try {
            var cached = await window.XMetalGuestLocalStore.getLocalState(uid, localStateKey('pos-cache', uid));
            if (!isCurrentDataLoad(uid, generation)) return false;
            if (!cached) {
                var legacyCache = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null');
                if (legacyCache) {
                    cached = legacyCache;
                    await window.XMetalGuestLocalStore.setLocalState(uid, localStateKey('pos-cache', uid), cached);
                    if (!isCurrentDataLoad(uid, generation)) return false;
                    localStorage.removeItem(CACHE_KEY);
                    localStorage.removeItem(CACHE_KEY + ':scrollY');
                }
            }
            if (!cached) return false;
            if (cached.uid && cached.uid !== uid) return false;
            if (Array.isArray(cached.items)) items = cached.items;
            if (cached.salesInvoiceDetails && typeof cached.salesInvoiceDetails === 'object') {
                salesInvoiceDetailsCache = Object.assign(Object.create(null), cached.salesInvoiceDetails);
            }
            if (Array.isArray(cached.sales)) {
                cached.sales.forEach(function (sale) {
                    if (sale && sale.type === 'invoice' && Array.isArray(sale.invoiceItems)) {
                        cacheSalesInvoiceDetails(sale.saleId, sale);
                    }
                });
                sales = uniqueSales(cached.sales.filter(function (sale) {
                    return sale && sale.source === SOURCE && sale.type !== 'invoice-counter' &&
                        sale.type !== 'sale-counter' && sale.status !== 'cancelled';
                }).map(saleHistorySummary))
                    .sort(function (left, right) { return timestampValue(right.timestamp) - timestampValue(left.timestamp); })
                    .slice(0, SALES_PAGE_SIZE);
            }
            if (Array.isArray(cached.categories)) categories = cached.categories;
            if (cached.currency) currency = normalizeCurrencySettings(cached.currency);
            if (cached.syncVersions && typeof cached.syncVersions === 'object') syncVersions = Object.assign(Object.create(null), cached.syncVersions);
            syncMetadataInitialized = cached.syncMetadataInitialized === true;
            if (typeof cached.categoriesEnabled === 'boolean') categoriesEnabled = cached.categoriesEnabled;
            productsLoaded = Boolean(cached.productsLoaded || Array.isArray(cached.items));
            categoriesLoaded = Boolean(cached.categoriesLoaded || Array.isArray(cached.categories));
            lastCacheSavedAt = Number(cached.savedAt) || 0;
            lastSyncAt = Number(cached.serverSyncedAt) || 0;
            var savedScroll = Number(cached.scrollY);
            if (Number.isFinite(savedScroll)) setTimeout(function () { window.scrollTo(0, savedScroll); }, 0);
            if (Array.isArray(cached.items)) hydrateProductImagesInBackground(items, uid);
            return Boolean(cached.version >= 2 || items.length > 0 || sales.length > 0 ||
                categories.length > 0 || typeof cached.categoriesEnabled === 'boolean');
        } catch (error) {
            console.error('Unable to restore the local Firestore cache:', error);
            return false;
        }
    }

    function saleHistorySummary(sale) {
        var summary = stripLegacySaleIdentity(sale);
        if (summary.type === 'invoice') {
            var lines = Array.isArray(summary.invoiceItems) ? summary.invoiceItems : [];
            if (number(summary.productCount) === null) summary.productCount = lines.length;
            if (number(summary.totalQuantity) === null) {
                summary.totalQuantity = lines.reduce(function (total, line) {
                    return total + (Number(line && line.quantity) || 0);
                }, 0);
            }
            delete summary.invoiceItems;
            delete summary.invoiceNote;
            delete summary.companyProfileAtSale;
        }
        return summary;
    }

    function salesForCache() {
        return uniqueSales((Array.isArray(sales) ? sales : []).map(saleHistorySummary)
            .filter(function (sale) { return sale && sale.source === SOURCE && sale.type !== 'invoice-counter' && sale.status !== 'cancelled'; }))
            .sort(function (left, right) { return timestampValue(right.timestamp) - timestampValue(left.timestamp); })
            .slice(0, SALES_PAGE_SIZE);
    }

    function cacheSalesInvoiceDetails(saleId, details) {
        if (!saleId || !details || !Array.isArray(details.invoiceItems)) return;
        salesInvoiceDetailsCache[saleId] = {
            invoiceItems: details.invoiceItems,
            invoiceNote: details.invoiceNote || '',
            companyProfileAtSale: details.companyProfileAtSale || null
        };
        var cachedIds = Object.keys(salesInvoiceDetailsCache);
        while (cachedIds.length > SALES_PAGE_SIZE) {
            delete salesInvoiceDetailsCache[cachedIds.shift()];
        }
    }

    function applyPendingSyncRevisionIncrements() {
        Object.keys(pendingSyncRevisionIncrements).forEach(function (collection) {
            var current = Number(syncVersions[collection]) || 0;
            syncVersions[collection] = current + pendingSyncRevisionIncrements[collection];
        });
        pendingSyncRevisionIncrements = Object.create(null);
    }

    function normalizeSyncVersions(data) {
        var versions = Object.create(null);
        Object.keys(data || {}).forEach(function (key) {
            if (key.indexOf('revision_') !== 0) return;
            var collection = key.slice('revision_'.length);
            var version = Number(data[key]);
            if (collection && Number.isSafeInteger(version) && version >= 0) versions[collection] = version;
        });
        return versions;
    }

    function syncVersionFor(collection, versions) {
        return Number((versions || {})[collection]) || 0;
    }

    async function readServerSyncVersions(uid) {
        var snapshot = await db.collection('users').doc(uid).collection('stats').doc('_sync').get({ source: 'server' });
        if (!snapshot.exists) return Object.create(null);
        return normalizeSyncVersions(snapshot.data() || {});
    }

    function primarySyncCollections() {
        return ['categories', 'categorySettings', 'currencySettings', 'items', 'profile', 'sales', 'stats'];
    }

    async function loadCachedFirestoreData(uid, generation) {
        if (!db || !uid || !isCurrentDataLoad(uid, generation)) return false;
        var cacheOptions = { source: 'cache' };
        var requests = [
            userCollection('items').get(cacheOptions),
            userCollection('categories').get(cacheOptions),
            userCollection('categorySettings').doc('settings').get(cacheOptions),
            userCollection('currencySettings').doc('settings').get(cacheOptions)
        ];
        var results = await Promise.all(requests);
        if (!isCurrentDataLoad(uid, generation)) return false;
        items = results[0].docs.map(function (document) { return itemFromDocument(document.id, document.data() || {}); }).filter(Boolean);
        categories = results[1].docs.map(function (document) { return normalizeCategoryData(document.id, document.data() || {}); }).filter(Boolean);
        categoriesLoaded = true;
        productsLoaded = true;
        var categorySettings = results[2].exists ? results[2].data() || {} : {};
        categoriesEnabled = categorySettings.enabled === true;
        if (results[3].exists) currency = normalizeCurrencySettings(results[3].data() || {});
        renderProducts();
        renderCurrencySettings();
        saveCache();
        hydrateProductImagesInBackground(items, uid);
        return true;
    }

    async function refreshPrimaryData(forceRefresh) {
        if (!auth || !auth.currentUser || !auth.currentUser.uid || isGuestTrialUser()) return false;
        if (offlineReadOnlyMode || !navigator.onLine) return false;
        if (syncVersionCheckInFlight) return false;
        if (!forceRefresh && Date.now() - lastSyncVersionCheckAt < SYNC_VERSION_CHECK_INTERVAL) return false;
        syncVersionCheckInFlight = true;
        var checkGeneration = ++syncVersionCheckGeneration;
        applyPendingSyncRevisionIncrements();
        var generationAtStart = Object.assign({}, syncVersionWriteGeneration);
        var user = auth.currentUser;
        var syncUid = user.uid;
        try {
            var remoteVersions = await readServerSyncVersions(syncUid);
            if (!isCurrentAuthUser(syncUid)) return false;
            var collectionsToRefresh = forceRefresh || !syncMetadataInitialized
                ? primarySyncCollections()
                : primarySyncCollections().filter(function (collection) {
                    return syncVersionFor(collection, remoteVersions) !== syncVersionFor(collection, syncVersions);
                });
            var reads = [];
            var collectionReads = [];
            var deferredCollections = Object.create(null);
            if (collectionsToRefresh.indexOf('items') !== -1) collectionReads.push(['items', userCollection('items').get({ source: 'server' })]);
            if (collectionsToRefresh.indexOf('categories') !== -1) collectionReads.push(['categories', userCollection('categories').get({ source: 'server' })]);
            if (collectionsToRefresh.indexOf('categorySettings') !== -1) collectionReads.push(['categorySettings', userCollection('categorySettings').doc('settings').get({ source: 'server' })]);
            if (collectionsToRefresh.indexOf('currencySettings') !== -1) collectionReads.push(['currencySettings', userCollection('currencySettings').doc('settings').get({ source: 'server' })]);
            if (collectionsToRefresh.indexOf('sales') !== -1) salesHistoryStale = true;
            if (collectionsToRefresh.indexOf('profile') !== -1) {
                if (accountCompanyProfileDirty) deferredCollections.profile = true;
                else collectionReads.push(['profile', loadAccountProfile(user, false, true)]);
            }
            collectionReads.forEach(function (entry) {
                reads.push(entry[1].then(function (snapshot) { return [entry[0], snapshot]; }));
            });
            var results = await Promise.all(reads);
            if (!isCurrentAuthUser(syncUid)) return false;
            results.forEach(function (entry) {
                var name = entry[0];
                var snapshot = entry[1];
                if (name === 'items') {
                    items = snapshot.docs.map(function (document) { return itemFromDocument(document.id, document.data() || {}); }).filter(Boolean);
                    productsLoaded = true;
                } else if (name === 'categories') {
                    categories = snapshot.docs.map(function (document) { return normalizeCategoryData(document.id, document.data() || {}); }).filter(Boolean);
                    categoriesLoaded = true;
                    renderAdminCategorySettings();
                } else if (name === 'categorySettings') {
                    categoriesEnabled = snapshot.exists && (snapshot.data() || {}).enabled === true;
                    applyCategoriesEnabled(categoriesEnabled);
                } else if (name === 'currencySettings') {
                    currency = snapshot.exists ? normalizeCurrencySettings(snapshot.data() || {}) : Object.assign({}, DEFAULT_CURRENCY);
                    renderCurrencySettings();
                }
            });
            if (collectionsToRefresh.indexOf('items') !== -1) hydrateProductImagesInBackground(items, syncUid);
            if (collectionsToRefresh.indexOf('stats') !== -1) {
                inventoryMonthReports = Object.create(null);
                salesHistoryStale = true;
            }
            primarySyncCollections().forEach(function (collection) {
                if (deferredCollections[collection]) return;
                if ((syncVersionWriteGeneration[collection] || 0) === (generationAtStart[collection] || 0)) {
                    syncVersions[collection] = syncVersionFor(collection, remoteVersions);
                }
            });
            syncMetadataInitialized = true;
            lastSyncVersionCheckAt = Date.now();
            lastSyncAt = Date.now();
            renderProducts();
            renderHistory();
            renderInvoiceProductChoices();
            if (!$('invoiceSaleModal').hidden) refreshInvoiceLineValidation();
            saveCache();
            if ((collectionsToRefresh.indexOf('sales') !== -1 || collectionsToRefresh.indexOf('stats') !== -1) &&
                activeRecordsTab === 'sales' && !$('historyModal').hidden) {
                await loadSalesHistory(true);
            }
            return collectionsToRefresh.length > 0;
        } finally {
            if (checkGeneration === syncVersionCheckGeneration) syncVersionCheckInFlight = false;
        }
    }

    function captureUiState() {
        var values = {};
        document.querySelectorAll('input[id], textarea[id], select[id]').forEach(function (field) {
            if (field.id === 'productSearch' || field.type === 'password' || field.type === 'file' || field.closest('#loginScreen') || field.closest('#accountModal') || field.closest('#userProfileModal') || field.closest('#bulkProductForm') || field.closest('#bulkProductAddModal') || field.closest('#purchaseOrderModal')) return;
            values[field.id] = { value: field.value, checked: field.checked };
        });
        var modals = {};
        ['saleModal', 'historyModal', 'quantityWarning'].forEach(function (id) {
            var element = $(id);
            if (element) modals[id] = element.hidden;
        });
        var locationModal = $('locationEditModal');
        var locationEdit = locationModal && !locationModal.hidden ? {
            mode: locationModal.dataset.mode,
            itemId: locationModal.dataset.itemId,
            restockMode: locationModal.dataset.restockMode === 'true',
            purchasePriceEdited: Boolean(locationModal._purchasePriceEdited),
            salePriceEdited: Boolean(locationModal._salePriceEdited),
            purchaseCurrency: locationModal.dataset.purchaseCurrency,
            saleCurrency: locationModal.dataset.saleCurrency,
            secondSaleCurrency: locationModal.dataset.secondSaleCurrency,
            productEntryMode: locationModal.dataset.productEntryMode,
            bulkProductTraderName: locationModal.dataset.mode === 'create' ? locationModal.querySelector('#bulkProductTrader').value : '',
            bulkExchangeRate: locationModal.dataset.mode === 'create' &&
                (bulkProductDrafts.some(function (draft) {
                    return draft.purchaseCurrency === 'secondary' || draft.saleCurrency === 'secondary';
                }) || Boolean(locationModal._bulkProductAddDraft &&
                    (locationModal._bulkProductAddDraft.purchaseCurrency === 'secondary' || locationModal._bulkProductAddDraft.saleCurrency === 'secondary')))
                ? currency.exchangeRate
                : null,
            bulkProductNote: locationModal.dataset.mode === 'create' ? locationModal.querySelector('#bulkProductNote').value : '',
            bulkProductDrafts: locationModal.dataset.mode === 'create' ? bulkProductDrafts.map(function (draft) {
                return {
                    itemId: draft.itemId,
                    isRegistered: Boolean(draft.isRegistered),
                    name: draft.name,
                    note: draft.note,
                    purchasePrice: draft.purchasePrice,
                    purchaseCurrency: draft.purchaseCurrency,
                    salePrice: draft.salePrice,
                    saleCurrency: draft.saleCurrency,
                    quantity: draft.quantity
                };
            }) : [],
            bulkProductAddDraft: locationModal.dataset.mode === 'create' && locationModal._bulkProductAddDraft
                ? {
                    itemId: '',
                    isRegistered: false,
                    name: locationModal._bulkProductAddDraft.name,
                    note: locationModal._bulkProductAddDraft.note,
                    purchasePrice: locationModal._bulkProductAddDraft.purchasePrice,
                    purchaseCurrency: locationModal._bulkProductAddDraft.purchaseCurrency,
                    salePrice: locationModal._bulkProductAddDraft.salePrice,
                    saleCurrency: locationModal._bulkProductAddDraft.saleCurrency,
                    quantity: locationModal._bulkProductAddDraft.quantity
                }
                : null
        } : null;
        return {
            values: values,
            modals: modals,
            locationEdit: locationEdit,
            inventorySort: inventorySort,
            scrollY: window.scrollY,
            selectedItemId: selectedItem && selectedItem.id || '',
            editingSale: editingSale,
            activeSaleMode: activeSaleMode,
            saleCurrency: $('saleModal').dataset.saleCurrency,
            saleDefaultPrice: saleDefaultPrice,
            saleDefaultPricePrimary: saleDefaultPricePrimary,
            salePriceManuallyEdited: salePriceManuallyEdited
        };
    }

    function saveUiState() {
        if (!storageScopeUid) return;
        window.XMetalGuestLocalStore.setLocalState(storageScopeUid, localStateKey('ui-state', storageScopeUid), captureUiState()).catch(function (error) {
            console.error('Unable to persist mobile admin page state:', error);
        });
    }

    async function loadSavedUiState(uid, generation) {
        if (!uid || !isCurrentDataLoad(uid, generation)) {
            pendingUiState = null;
            return;
        }
        try {
            var savedState = await window.XMetalGuestLocalStore.getLocalState(uid, localStateKey('ui-state', uid));
            if (!isCurrentDataLoad(uid, generation)) return;
            pendingUiState = savedState;
            if (!pendingUiState && !isGuestTrialUser()) {
                var legacyState = JSON.parse(localStorage.getItem(UI_STATE_KEY) || 'null');
                if (legacyState) {
                    pendingUiState = legacyState;
                    await window.XMetalGuestLocalStore.setLocalState(uid, localStateKey('ui-state', uid), legacyState);
                    if (!isCurrentDataLoad(uid, generation)) return;
                    localStorage.removeItem(UI_STATE_KEY);
                }
            }
        } catch (error) {
            console.error('Unable to restore mobile admin page state:', error);
            pendingUiState = null;
        }
    }

    function restoreUiState() {
        if (uiStateRestored) return true;
        if (!storageScopeUid) return false;
        var state = pendingUiState;
        if (!state || typeof state !== 'object') {
            uiStateRestored = true;
            return true;
        }
        if (typeof state.inventorySort === 'string') inventorySort = state.inventorySort;
        renderProducts();

        var saleModalOpen = state.modals && state.modals.saleModal === false;
        var item = items.find(function (entry) { return entry.id === state.selectedItemId; });
        var saleToEdit = state.editingSale && (sales.find(function (entry) { return entry.saleId === state.editingSale.saleId; }) || state.editingSale);
        if (saleModalOpen && (state.editingSale ? !items.some(function (entry) { return entry.id === state.editingSale.itemId; }) : !item)) return false;
        if (state.locationEdit) {
            if (state.locationEdit.mode === 'edit') {
                var locationItem = items.find(function (entry) { return entry.id === state.locationEdit.itemId; });
                if (!locationItem) return false;
                openLocationEdit(locationItem);
                if (state.locationEdit.restockMode === true) {
                    setLocationProductRestockMode($('locationEditModal'), locationItem, false);
                }
            } else if (state.locationEdit.mode === 'create') {
                openNewProduct();
            }
        }
        if (saleModalOpen) {
            if (state.editingSale && saleToEdit) openEditSale(saleToEdit);
            else openNewSale(item, state.activeSaleMode === 'second' ? secondSalePrice(item) : item.salePrice, state.activeSaleMode);
        }

        var missingSavedCurrencyRate = false;
        if (state.values && typeof state.values === 'object') {
            Object.keys(state.values).forEach(function (id) {
                var field = $(id), saved = state.values[id];
                if (!field || !saved || id === 'productSearch' || field.closest('#loginScreen') || field.closest('#accountModal') || field.closest('#userProfileModal') || field.type === 'password' || field.type === 'file') return;
                var locationCurrencyField = id === 'adminPurchasePrice' ? 'purchaseCurrency' : (id === 'adminSalePrice' ? 'saleCurrency' : (id === 'adminSecondSalePrice' ? 'secondSaleCurrency' : ''));
                var restoredValue = saved.value;
                if (!secondaryCurrencyEnabled() && state.locationEdit && locationCurrencyField && state.locationEdit[locationCurrencyField] === 'secondary' && number(restoredValue) !== null) {
                    var restoredPrimary = primary(Number(restoredValue));
                    if (restoredPrimary === null) {
                        restoredValue = '';
                        missingSavedCurrencyRate = true;
                    } else {
                        restoredValue = String(restoredPrimary);
                    }
                }
                if (!secondaryCurrencyEnabled() && id === 'salePrice' && state.saleCurrency === 'secondary' && number(restoredValue) !== null) {
                    var restoredSalePrimary = primary(Number(restoredValue));
                    if (restoredSalePrimary === null) {
                        restoredValue = '';
                        missingSavedCurrencyRate = true;
                    } else {
                        restoredValue = String(restoredSalePrimary);
                    }
                }
                if (id === 'adminPurchasePrice' && state.locationEdit && state.locationEdit.mode === 'edit') {
                    var editModal = $('locationEditModal');
                    var editItem = items.find(function (entry) { return entry.id === state.locationEdit.itemId; });
                    var originalPurchase = editItem ? number(editItem.purchasePrice) : null;
                    var edited = typeof state.locationEdit.purchasePriceEdited === 'boolean'
                        ? state.locationEdit.purchasePriceEdited
                        : number(restoredValue) !== originalPurchase;
                    editModal._purchasePriceEdited = edited;
                    if (edited) setCurrencyAmountInput(field, restoredValue);
                    else if (originalPurchase !== null && state.locationEdit.purchaseCurrency !== 'secondary') setCurrencyAmountInput(field, originalPurchase);
                    else if (number(restoredValue) !== null) setCurrencyAmountInput(field, restoredValue);
                    return;
                }
                if (id === 'adminSalePrice' && state.locationEdit && state.locationEdit.mode === 'edit') {
                    var saleModal = $('locationEditModal');
                    var saleItem = items.find(function (entry) { return entry.id === state.locationEdit.itemId; });
                    var originalSale = saleItem ? number(saleItem.salePrice) : null;
                    var saleCurrency = effectiveCurrencyMode(state.locationEdit.saleCurrency || 'primary');
                    var originalSaleInput = originalSale === null ? null : valueFromPrimary(originalSale, saleCurrency);
                    var displayedOriginalSale = originalSaleInput === null ? null : Number(formatAdminSalePriceInput(originalSaleInput));
                    var restoredSale = number(restoredValue);
                    var saleEdited = typeof state.locationEdit.salePriceEdited === 'boolean'
                        ? state.locationEdit.salePriceEdited
                        : restoredSale !== null && originalSaleInput !== null &&
                            Math.abs(restoredSale - originalSaleInput) >= 1e-9 &&
                            Math.abs(restoredSale - displayedOriginalSale) >= 1e-9;
                    saleModal._salePriceEdited = saleEdited;
                    setCurrencyAmountInput(field, saleEdited || originalSaleInput === null
                        ? restoredValue
                        : formatAdminSalePriceInput(originalSaleInput));
                    return;
                }
                if (field.type === 'checkbox' || field.type === 'radio') field.checked = Boolean(saved.checked);
                else if (typeof restoredValue === 'string') field.value = restoredValue;
            });
        }
        formatCurrencyAmountInputs(document);
        updateSearchClearButton();
        if (state.locationEdit && $('locationEditModal')) {
            var locationModal = $('locationEditModal');
            locationModal.dataset.purchaseCurrency = effectiveCurrencyMode(state.locationEdit.purchaseCurrency || 'primary');
            if (typeof state.locationEdit.purchasePriceEdited === 'boolean') locationModal._purchasePriceEdited = state.locationEdit.purchasePriceEdited;
            if (typeof state.locationEdit.salePriceEdited === 'boolean') locationModal._salePriceEdited = state.locationEdit.salePriceEdited;
            locationModal.dataset.saleCurrency = effectiveCurrencyMode(state.locationEdit.saleCurrency || 'primary');
            locationModal.dataset.secondSaleCurrency = effectiveCurrencyMode(state.locationEdit.secondSaleCurrency || 'primary');
            ['purchase', 'sale', 'secondSale'].forEach(function (field) {
                if (!locationModal.querySelector('#admin' + field.charAt(0).toUpperCase() + field.slice(1) + 'CurrencyLabel')) return;
                locationModal.querySelector('#admin' + field.charAt(0).toUpperCase() + field.slice(1) + 'CurrencyLabel').textContent = currencyLabel(locationModal.dataset[field + 'Currency']);
                locationModal.querySelector('[data-admin-currency-toggle="' + field + '"]').hidden = !secondaryCurrencyEnabled();
            });
            locationModal.querySelector('#imageUrlEditInput').dispatchEvent(new Event('input'));
            updateAdminProfitLabels(locationModal);
            updateSingleProductNameConflict(locationModal);
            if (state.locationEdit.mode === 'create') {
                var savedBulkCurrency = state.locationEdit.bulkCurrency === 'secondary' ? 'secondary' : 'primary';
                var savedBulkRate = validExchangeRate(currency.exchangeRate);
                var savedBulkDrafts = Array.isArray(state.locationEdit.bulkProductDrafts)
                    ? state.locationEdit.bulkProductDrafts.slice(0, MAX_BULK_PRODUCTS)
                    : [];
                bulkProductExpandedDrafts = Object.create(null);
                bulkProductDrafts = savedBulkDrafts.map(function (savedDraft) {
                    return restoreBulkProductDraft(savedDraft, savedBulkCurrency, savedBulkRate);
                });
                locationModal._bulkProductAddDraft = state.locationEdit.bulkProductAddDraft &&
                    typeof state.locationEdit.bulkProductAddDraft === 'object'
                    ? restoreBulkProductDraft(state.locationEdit.bulkProductAddDraft, savedBulkCurrency, savedBulkRate)
                    : null;
                if (bulkProductDrafts.some(function (draft) { return draft.currencyRateMissing; }) ||
                    (locationModal._bulkProductAddDraft && locationModal._bulkProductAddDraft.currencyRateMissing)) {
                    missingSavedCurrencyRate = true;
                }
                renderBulkProductRows(locationModal);
                locationModal.querySelector('#bulkProductTrader').value = typeof state.locationEdit.bulkProductTraderName === 'string'
                    ? state.locationEdit.bulkProductTraderName.slice(0, 120)
                    : '';
                locationModal.querySelector('#bulkProductNote').value = typeof state.locationEdit.bulkProductNote === 'string'
                    ? state.locationEdit.bulkProductNote.slice(0, 500)
                    : '';
                setProductEntryMode(locationModal, state.locationEdit.productEntryMode === 'bulk' ? 'bulk' : 'single');
            }
        }
        if (missingSavedCurrencyRate) {
            notify('تعذر استعادة بعض الأسعار المدخلة بالعملة الثانوية لعدم وجود سعر صرف محفوظ؛ أعد إدخالها بالعملة الأساسية.');
        }
        selectedItem = item || (state.editingSale && items.find(function (entry) { return entry.id === state.editingSale.itemId; })) || selectedItem;
        editingSale = saleToEdit || null;
        activeSaleMode = state.activeSaleMode === 'second' && item && secondSalePrice(item) !== null
            ? 'second'
            : (state.activeSaleMode ? 'base' : null);
        saleDefaultPrice = state.saleDefaultPrice === null || Number.isFinite(Number(state.saleDefaultPrice)) ? state.saleDefaultPrice : saleDefaultPrice;
        if (!secondaryCurrencyEnabled() && state.saleCurrency === 'secondary' && saleDefaultPrice !== null) saleDefaultPrice = primary(saleDefaultPrice);
        saleDefaultPricePrimary = state.saleDefaultPricePrimary === null || Number.isFinite(Number(state.saleDefaultPricePrimary))
            ? state.saleDefaultPricePrimary
            : (saleToEdit ? Number(saleToEdit.unitPrice) || 0 : (item ? Number(state.activeSaleMode === 'second' ? secondSalePrice(item) : item.salePrice) || 0 : saleDefaultPricePrimary));
        salePriceManuallyEdited = Boolean(state.salePriceManuallyEdited);
        if ($('saleModal')) {
            setSaleCurrencyMode(state.saleCurrency || currency.defaultSaleCurrency);
            $('saleModal').hidden = !saleModalOpen;
        }
        if (state.modals && state.modals.historyModal === false) {
            renderHistory();
            openModal('historyModal');
        } else if ($('historyModal')) {
            $('historyModal').hidden = true;
        }
        if (state.modals) {
            ['quantityWarning'].forEach(function (id) {
                if (typeof state.modals[id] === 'boolean' && $(id)) $(id).hidden = state.modals[id];
            });
        }
        if (saleModalOpen) updateSalePriceGuide();
        var locationOpen = Boolean(state.locationEdit);
        if ($('locationEditModal')) $('locationEditModal').hidden = !locationOpen;
        if ($('saleModal').hidden && $('historyModal').hidden && !locationOpen) document.body.style.overflow = '';
        else document.body.style.overflow = 'hidden';
        var scrollY = Number(state.scrollY);
        if (Number.isFinite(scrollY)) setTimeout(function () { window.scrollTo(0, scrollY); }, 0);
        uiStateRestored = true;
        pendingUiState = null;
        return true;
    }

    function getModalScrollTarget(layer) {
        if (!layer) return null;
        var target = null;
        if (layer.id === 'locationEditModal') {
            var locationContent = layer.querySelector('.location-edit-content.is-bulk-entry');
            var invoiceDetailsContent = locationContent && locationContent.querySelector('#bulkInvoiceDetailsContent');
            target = locationContent && !locationContent.querySelector('#bulkProductForm').hidden
                ? invoiceDetailsContent && !invoiceDetailsContent.hidden &&
                    invoiceDetailsContent.scrollHeight > invoiceDetailsContent.clientHeight * 2 + 1
                    ? invoiceDetailsContent
                    : locationContent.querySelector('.bulk-product-scroll-content')
                : null;
        } else if (layer.id === 'purchaseOrderPreviewModal') {
            target = layer.querySelector('#purchaseOrderPreviewContent');
        } else if (layer.id === 'invoicePreviewModal') {
            target = layer.querySelector('.invoice-preview-modal');
        } else if (layer.id === 'purchaseOrderModal') {
            target = layer.querySelector('#purchaseOrderComposePanel:not([hidden]) .purchase-order-compose-scroll');
        } else if (layer.id === 'invoiceSaleModal') {
            target = layer.querySelector('.invoice-sale-products');
        } else if (layer.id === 'categoryCreateModal') {
            target = layer.querySelector('.category-create-modal');
        } else if (layer.id === 'categorySettingsModal') {
            target = layer.querySelector('.settings-modal');
        }
        if (target) return target;

        var modal = layer.querySelector('.modal');
        var scrollRoot = modal || layer;
        function canScroll(element) {
            if (!element || element.clientHeight <= 0 || element.closest('[hidden]')) return false;
            var overflowY = window.getComputedStyle(element).overflowY;
            return /^(auto|scroll|overlay)$/.test(overflowY) && element.scrollHeight > element.clientHeight + 1;
        }
        if (canScroll(scrollRoot)) return scrollRoot;

        var descendants = scrollRoot.querySelectorAll('*');
        var bestTarget = null;
        var largestScrollRange = 0;
        for (var index = 0; index < descendants.length; index += 1) {
            var candidate = descendants[index];
            if (!canScroll(candidate)) continue;
            var scrollRange = candidate.scrollHeight - candidate.clientHeight;
            if (scrollRange > largestScrollRange) {
                bestTarget = candidate;
                largestScrollRange = scrollRange;
            }
        }
        return bestTarget;
    }

    function getTopmostModalLayer() {
        var layers = Array.from(document.querySelectorAll(
            '.modal-backdrop:not([hidden]), .location-edit-modal:not([hidden]), .product-location-modal:not([hidden]), .product-image-modal:not([hidden]), .balance-verification-backdrop:not([hidden]), .balance-verification-detail:not([hidden])'
        ));
        return layers.reduce(function (currentTop, layer) {
            if (!currentTop) return layer;
            var currentZ = Number(window.getComputedStyle(currentTop).zIndex) || 0;
            var layerZ = Number(window.getComputedStyle(layer).zIndex) || 0;
            return layerZ >= currentZ ? layer : currentTop;
        }, null);
    }

    function getModalFocusableElements(layer) {
        return Array.from(layer.querySelectorAll(
            'a[href], area[href], button, input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])'
        )).filter(function (element) {
            var style = window.getComputedStyle(element);
            return !element.disabled &&
                element.tabIndex >= 0 &&
                !element.closest('[hidden], [inert], [aria-hidden="true"]') &&
                style.visibility !== 'hidden' &&
                element.getClientRects().length > 0;
        });
    }

    function focusModalInitialElement(layer) {
        var dialog = layer.querySelector('[role="dialog"]') || layer;
        var title = dialog.querySelector('.modal-dialog-title:not([hidden])');
        var target = title && title.getClientRects().length ? title : getModalFocusableElements(dialog)[0];
        if (!target) {
            dialog.setAttribute('tabindex', '-1');
            target = dialog;
        }
        target.focus();
    }

    function restoreModalFocus(id) {
        var target = modalReturnFocus[id];
        delete modalReturnFocus[id];
        var topLayer = getTopmostModalLayer();
        if (target && target.isConnected &&
            !target.closest('[hidden], [inert], [aria-hidden="true"]') &&
            (!topLayer || topLayer.contains(target))) {
            target.focus();
        }
    }

    document.addEventListener('keydown', function (event) {
        if (event.key !== 'Tab') return;
        var layer = getTopmostModalLayer();
        if (!layer) return;
        var focusable = getModalFocusableElements(layer);
        if (!focusable.length) {
            event.preventDefault();
            focusModalInitialElement(layer);
            return;
        }
        var first = focusable[0];
        var last = focusable[focusable.length - 1];
        var activeIndex = focusable.indexOf(document.activeElement);
        if (!layer.contains(document.activeElement) || activeIndex === -1) {
            event.preventDefault();
            (event.shiftKey ? last : first).focus();
        } else if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
        }
    }, true);

    var modalScrollNavigationTarget = null;
    var modalScrollNavigationHideTimer = null;
    var modalScrollNavigationManualActive = false;
    var manualScrollIntentUntil = 0;

    function markManualScrollIntent(event) {
        if (event.type === 'keydown' && !['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End', ' '].includes(event.key)) return;
        manualScrollIntentUntil = Date.now() + 800;
    }

    function hasManualScrollIntent() {
        return Date.now() <= manualScrollIntentUntil;
    }

    function hideModalScrollNavigation() {
        clearTimeout(modalScrollNavigationHideTimer);
        modalScrollNavigationHideTimer = null;
        modalScrollNavigationManualActive = false;
        $('modalScrollToTop').classList.remove('show');
        $('modalScrollToBottom').classList.remove('show');
    }

    function updateModalScrollNavigation() {
        var topButton = $('modalScrollToTop');
        var bottomButton = $('modalScrollToBottom');
        if (!topButton || !bottomButton) return;

        var topLayer = getTopmostModalLayer();
        var target = getModalScrollTarget(topLayer);
        if (!target || target.closest('[hidden]') || target.scrollHeight <= target.clientHeight * 2 + 1) {
            modalScrollNavigationTarget = null;
            hideModalScrollNavigation();
            return;
        }
        if (modalScrollNavigationTarget !== target) {
            modalScrollNavigationTarget = target;
            hideModalScrollNavigation();
        }

        var dialog = target.closest('[role="dialog"]') || target;
        var rect = dialog.getBoundingClientRect();
        var buttonSize = window.matchMedia('(max-width: 640px)').matches ? 42 : 60;
        var bottomOffset = buttonSize + 12;
        var top = Math.max(12, Math.min(window.innerHeight - buttonSize - 12, rect.bottom - bottomOffset));
        topButton.style.top = top + 'px';
        topButton.style.right = Math.max(8, window.innerWidth - rect.right + 14) + 'px';
        topButton.style.left = 'auto';
        bottomButton.style.top = top + 'px';
        bottomButton.style.left = Math.max(8, rect.left + 14) + 'px';
        bottomButton.style.right = 'auto';
    }

    function revealModalScrollNavigationAfterScroll(event) {
        var topLayer = getTopmostModalLayer();
        if ((!modalScrollNavigationManualActive && !hasManualScrollIntent()) || !topLayer || !topLayer.contains(event.target)) return;
        updateModalScrollNavigation();
        if (!modalScrollNavigationTarget) return;
        modalScrollNavigationManualActive = true;
        $('modalScrollToTop').classList.add('show');
        $('modalScrollToBottom').classList.add('show');
        clearTimeout(modalScrollNavigationHideTimer);
        modalScrollNavigationHideTimer = setTimeout(hideModalScrollNavigation, 2000);
    }

    var modalScrollUpdateScheduled = false;

    function scheduleModalScrollNavigationUpdate() {
        if (modalScrollUpdateScheduled) return;
        modalScrollUpdateScheduled = true;
        window.requestAnimationFrame(function () {
            modalScrollUpdateScheduled = false;
            updateModalScrollNavigation();
        });
    }

    function setupModalScrollNavigation() {
        $('modalScrollToTop').addEventListener('click', function () {
            var target = getModalScrollTarget(getTopmostModalLayer());
            if (target) target.scrollTo({ top: 0, behavior: 'smooth' });
        });
        $('modalScrollToBottom').addEventListener('click', function () {
            var target = getModalScrollTarget(getTopmostModalLayer());
            if (target) target.scrollTo({ top: target.scrollHeight, behavior: 'smooth' });
        });
        document.addEventListener('scroll', revealModalScrollNavigationAfterScroll, true);
        document.addEventListener('wheel', markManualScrollIntent, { capture: true, passive: true });
        document.addEventListener('touchmove', markManualScrollIntent, { capture: true, passive: true });
        document.addEventListener('keydown', markManualScrollIntent, true);
        document.addEventListener('click', scheduleModalScrollNavigationUpdate, true);
        document.addEventListener('change', scheduleModalScrollNavigationUpdate, true);
        document.addEventListener('input', scheduleModalScrollNavigationUpdate, true);
        window.addEventListener('resize', updateModalScrollNavigation);
        updateModalScrollNavigation();
    }

    var modalSaveFormCounter = 0;

    function modalSaveScope(button, dialog) {
        if (button.form) return button.form;
        var scopeId = button.dataset.modalSaveScope;
        return scopeId ? $(scopeId) : dialog;
    }

    function modalSaveOwnerVisible(button, dialog) {
        var scope = modalSaveScope(button, dialog);
        var hiddenAncestor = button.closest('[hidden]');
        var dialogHidden = dialog.closest('[hidden]');
        return Boolean(scope && !button.hidden && !scope.hidden && !scope.closest('[hidden]') &&
            (!hiddenAncestor || hiddenAncestor.classList.contains('modal-save-footer')) && !dialogHidden);
    }

    function ensureModalSaveFooter(modal) {
        var dialog = modal.querySelector('[role="dialog"]') || modal;
        var footer = Array.from(dialog.children).find(function (child) {
            return child.classList.contains('modal-save-footer');
        });
        var saveButtons = Array.from(dialog.querySelectorAll('[data-modal-save]'));
        saveButtons.forEach(function (button) {
            if (!modalSaveOwnerVisible(button, dialog)) return;
            if (!footer) {
                footer = document.createElement('div');
                footer.className = 'modal-save-footer';
                dialog.appendChild(footer);
            }
            if (button.closest('.modal-save-footer')) return;
            var originalParent = button.parentElement;
            if (originalParent.classList.contains('location-edit-actions') ||
                originalParent.classList.contains('product-location-actions') ||
                originalParent.classList.contains('invoice-details-actions') ||
                originalParent.classList.contains('purchase-order-summary-section')) {
                originalParent.classList.add('has-detached-save');
            }
            if (button.form) {
                if (!button.form.id) button.form.id = 'modal-save-form-' + (++modalSaveFormCounter);
                button.setAttribute('form', button.form.id);
            }
            footer.appendChild(button);
        });
        if (modal.id === 'locationEditModal') {
            var actions = modal.querySelector('#locationEditForm > .location-edit-actions');
            if (footer && actions) {
                footer.classList.add('location-edit-save-footer');
                ['.location-edit-cancel', '.location-edit-delete', '.location-edit-delete-cancel', '.location-edit-delete-confirm'].forEach(function (selector) {
                    var button = actions.querySelector(selector);
                    if (button && !footer.contains(button)) footer.appendChild(button);
                });
                var saveButton = footer.querySelector('.location-edit-save');
                var saveAnotherButton = footer.querySelector('.location-edit-save-another');
                var cancelButton = footer.querySelector('.location-edit-cancel');
                if (saveButton && cancelButton) footer.insertBefore(cancelButton, saveButton);
                var deleteButton = footer.querySelector('.location-edit-delete');
                if (saveButton && deleteButton) footer.insertBefore(deleteButton, saveButton);
                if (saveButton && saveAnotherButton) footer.appendChild(saveAnotherButton);
                actions.hidden = true;
                footer.classList.toggle('is-create', modal.dataset.mode === 'create');
                footer.classList.toggle('is-confirming-delete', actions.classList.contains('is-confirming-delete'));
                var hasVisibleAction = Array.from(footer.querySelectorAll('button')).some(function (button) {
                    return !button.hidden;
                });
                footer.hidden = modal.hidden || Boolean(dialog.closest('[hidden]')) ||
                    modal.dataset.productEntryMode === 'bulk' || !hasVisibleAction;
            }
            return;
        }
        if (footer) {
            footer.hidden = !Array.from(footer.querySelectorAll('[data-modal-save]')).some(function (button) {
                return modalSaveOwnerVisible(button, dialog);
            });
        }
    }

    function enableModalSaveButton(button) {
        if (button && button.dataset.saving !== 'true') button.disabled = false;
    }

    function markModalSaveChanged(source) {
        var hiddenAncestor = source && source.closest('[hidden]');
        if (!source || source.closest('[data-no-modal-save-dirty]') ||
            (hiddenAncestor && hiddenAncestor !== source)) return;
        var dialog = source.closest('[role="dialog"]');
        if (!dialog || dialog.closest('[hidden]')) return;
        Array.from(dialog.querySelectorAll('[data-modal-save]')).forEach(function (button) {
            var scope = modalSaveScope(button, dialog);
            if (scope && (scope === source || scope.contains(source))) enableModalSaveButton(button);
        });
    }

    document.addEventListener('input', function (event) {
        markModalSaveChanged(event.target);
    }, true);
    document.addEventListener('change', function (event) {
        markModalSaveChanged(event.target);
    }, true);
    document.addEventListener('click', function (event) {
        var changed = event.target.closest('[data-modal-save-change]');
        if (changed) markModalSaveChanged(changed);
    });

    function openModal(id) {
        if (!$('currencySettingsModal').hidden && id !== 'currencySettingsModal') {
            requestCurrencySettingsAction(function () {
                closeModal('currencySettingsModal');
                openModal(id);
            });
            return;
        }
        var modal = $(id);
        if (modal.hidden) {
            var returnTarget = document.activeElement;
            if (returnTarget.closest('#toolbarMenu')) returnTarget = $('toolbarMenuButton');
            modalReturnFocus[id] = returnTarget;
        }
        modal.hidden = false;
        ensureModalSaveFooter(modal);
        if (id === 'invoiceDetailsModal') {
            $('invoiceDetailsModal').removeAttribute('aria-hidden');
            $('invoiceDetailsModal').removeAttribute('inert');
        }
        document.body.style.overflow = 'hidden';
        focusModalInitialElement(modal);
        updateModalScrollNavigation();
    }
    function closeModal(id) {
        if (id === 'purchaseOrderModal' && (purchaseOrderSaving || purchaseOrderExporting || purchaseOrderStarting)) return false;
        if (id === 'purchaseOrderPreviewModal' && purchaseOrderExporting) return false;
        if (id === 'purchaseOrderModal' && purchaseOrderDirty && !purchaseOrderSaving) {
            if (!window.confirm('توجد تغييرات غير محفوظة في طلب الشراء. هل تريد الخروج دون حفظ؟')) return false;
            purchaseOrderDirty = false;
        }
        if (id === 'currencySettingsModal') {
            if ($('saveCurrencySettings').dataset.saving === 'true') return false;
            if (currencySettingsHaveUnsavedChanges()) {
                requestCurrencySettingsAction(function () { closeModal(id); });
                return false;
            }
        }
        if (id === 'userProfileModal') {
            $('passwordChangeForm').reset();
            $('passwordChangeStatus').textContent = '';
            $('passwordChangeStatus').classList.remove('is-error', 'is-success');
            $('accountLogoutStatus').textContent = '';
            $('accountLogoutStatus').hidden = true;
        }
        if (id === 'purchaseOrderModal' && !$('purchaseOrderPreviewModal').hidden) {
            $('purchaseOrderPreviewModal').hidden = true;
            purchaseOrderPreviewRevision += 1;
            purchaseOrderPreviewOrder = null;
            purchaseOrderPreviewPrepared = null;
            purchaseOrderPreviewReturnFocus = null;
            resetPurchaseOrderPreviewOptions();
            $('purchaseOrderModal').querySelector('[role="dialog"]').removeAttribute('aria-hidden');
            $('purchaseOrderModal').querySelector('[role="dialog"]').removeAttribute('inert');
        }
        if (id === 'purchaseOrderModal' && !$('purchaseOrderUnregisteredModal').hidden) {
            $('purchaseOrderUnregisteredModal').hidden = true;
            $('purchaseOrderUnregisteredToggle').setAttribute('aria-expanded', 'false');
            $('purchaseOrderModal').querySelector('[role="dialog"]').removeAttribute('aria-hidden');
            $('purchaseOrderModal').querySelector('[role="dialog"]').removeAttribute('inert');
        }
        $(id).hidden = true;
        var unregisteredProductReturnFocus = null;
        if (id === 'purchaseOrderUnregisteredModal') {
            $('purchaseOrderUnregisteredToggle').setAttribute('aria-expanded', 'false');
            if (!$('purchaseOrderModal').hidden) {
                $('purchaseOrderModal').querySelector('[role="dialog"]').removeAttribute('aria-hidden');
                $('purchaseOrderModal').querySelector('[role="dialog"]').removeAttribute('inert');
                unregisteredProductReturnFocus = $('purchaseOrderUnregisteredToggle');
            }
        }
        if (id === 'purchaseOrderPreviewModal') {
            purchaseOrderPreviewRevision += 1;
            $('purchaseOrderModal').querySelector('[role="dialog"]').removeAttribute('aria-hidden');
            $('purchaseOrderModal').querySelector('[role="dialog"]').removeAttribute('inert');
            $('exportSavedPurchaseOrderButton').disabled = false;
            purchaseOrderPreviewSetStatus('', false);
            var purchaseOrderFocusTarget = purchaseOrderPreviewReturnFocus;
            purchaseOrderPreviewOrder = null;
            purchaseOrderPreviewPrepared = null;
            purchaseOrderPreviewReturnFocus = null;
            resetPurchaseOrderPreviewOptions();
            if (purchaseOrderFocusTarget && purchaseOrderFocusTarget.isConnected && !$('purchaseOrderModal').hidden) {
                focusWithoutKeyboard(purchaseOrderFocusTarget);
            }
        }
        if (id === 'invoiceDetailsModal') {
            $('invoicePreviewModal').hidden = true;
            $('invoiceDetailsModal').removeAttribute('aria-hidden');
            $('invoiceDetailsModal').removeAttribute('inert');
            invoicePreviewRevision += 1;
            invoicePreviewExportInvoice = null;
            invoicePreviewReturnFocus = null;
            $('invoiceExportPreviewActions').hidden = true;
            $('confirmInvoiceExport').disabled = false;
        }
        if (id === 'invoicePreviewModal') {
            $('invoiceDetailsModal').removeAttribute('aria-hidden');
            $('invoiceDetailsModal').removeAttribute('inert');
            invoicePreviewRevision += 1;
            $('invoiceExportPreviewActions').hidden = true;
            $('confirmInvoiceExport').disabled = false;
            var returnFocus = invoicePreviewReturnFocus;
            invoicePreviewExportInvoice = null;
            invoicePreviewReturnFocus = null;
            if (returnFocus && returnFocus.isConnected) focusWithoutKeyboard(returnFocus);
            else if (!$('invoiceDetailsModal').hidden) $('previewInvoiceButton').focus();
        }
        restoreModalFocus(id);
        var hasOpenModal = ['accountModal', 'userProfileModal', 'saleModal', 'invoiceSaleModal', 'invoiceDetailsModal', 'invoicePreviewModal', 'purchaseOrderModal', 'purchaseOrderPreviewModal', 'purchaseOrderUnregisteredModal', 'historyModal', 'inventoryDashboardModal', 'settingsModal', 'categorySettingsModal', 'currencySettingsModal', 'categoryCreateModal', 'categoryEditModal'].some(function (modalId) {
            return !$(modalId).hidden;
        });
        var locationModal = $('locationEditModal');
        if (!hasOpenModal && (!locationModal || locationModal.hidden)) document.body.style.overflow = '';
        if (unregisteredProductReturnFocus) focusWithoutKeyboard(unregisteredProductReturnFocus);
        saveUiState();
    }

    function profitPercent(cost, price) {
        var purchase = number(cost), sale = number(price);
        if (purchase === null || sale === null || purchase <= 0) return '—';
        var percent = ((sale - purchase) / purchase) * 100;
        return (percent < 0 ? '-' : '') + money(Math.round(Math.abs(percent))) + '%';
    }

    function profitBadge(cost, salePrice) {
        var purchase = number(cost), sale = number(salePrice);
        if (purchase === null || sale === null || purchase <= 0) {
            return '<small class="price-profit profit-neutral">—</small>';
        }
        var percent = ((sale - purchase) / purchase) * 100;
        var hue = Math.max(0, Math.min(120, (percent + 100) * 0.6));
        var profitClass = percent < 0 ? 'price-profit negative-profit' : 'price-profit';
        return '<small class="' + profitClass + '" style="--profit-hue:' + hue.toFixed(1) + '">' + profitPercent(purchase, sale) + '</small>';
    }

    function compareArabic(a, b) {
        return String(a.name || '').localeCompare(String(b.name || ''), 'ar', { sensitivity: 'variant', usage: 'sort' });
    }

    function compareInventoryItems(a, b) {
        if (inventorySort === 'purchase') return (number(b.purchasePrice) || 0) - (number(a.purchasePrice) || 0) || compareArabic(a, b);
        if (inventorySort === 'sale') return (number(b.salePrice) || 0) - (number(a.salePrice) || 0) || compareArabic(a, b);
        if (inventorySort === 'quantity') return (number(b.quantity) || 0) - (number(a.quantity) || 0) || compareArabic(a, b);
        return compareArabic(a, b);
    }

    function matchesProductFilter(item) {
        var available = (number(item.quantity) || 0) > 0;
        return productFilter === 'all' || (productFilter === 'available' && available) || (productFilter === 'expired' && !available);
    }

    function productCategoryName(item) {
        if (!categoriesEnabled) return '';
        if (!item.categoryId) return 'فئة غير محددة';
        var category = categories.find(function (entry) { return entry.id === item.categoryId; });
        return category ? (category.name || 'فئة غير محددة') : (item.categoryName || 'فئة غير محددة');
    }

    function renderCategoryFilters() {
        var nav = $('categoryFilters');
        if (!nav) return;
        if (!categoriesEnabled) {
            activeProductCategoryId = '';
            nav.replaceChildren();
            nav.hidden = true;
            return;
        }
        nav.hidden = false;
        var previousScrollLeft = nav.scrollLeft;
        if (categoriesLoaded && activeProductCategoryId && (!categories.some(function (category) { return category.id === activeProductCategoryId; }) ||
            (productsLoaded && !items.some(function (item) { return item.categoryId === activeProductCategoryId; })))) {
            activeProductCategoryId = '';
        }
        nav.replaceChildren();
        var allProductsCount = items.filter(matchesProductFilter).length;
        var allProducts = document.createElement('button');
        allProducts.type = 'button';
        allProducts.className = 'category-filter' + (activeProductCategoryId ? '' : ' active');
        allProducts.dataset.categoryFilter = '';
        allProducts.setAttribute('aria-pressed', String(!activeProductCategoryId));
        var allProductsName = document.createElement('span');
        allProductsName.className = 'category-filter-name';
        allProductsName.textContent = 'الكل';
        var allProductsCountElement = document.createElement('span');
        allProductsCountElement.className = 'category-filter-count';
        allProductsCountElement.textContent = String(allProductsCount);
        allProducts.appendChild(allProductsName);
        allProducts.appendChild(allProductsCountElement);
        nav.appendChild(allProducts);

        categories.filter(function (category) {
            return items.some(function (item) { return item.categoryId === category.id; });
        }).sort(compareArabic).forEach(function (category) {
            var count = items.filter(function (item) {
                return item.categoryId === category.id && matchesProductFilter(item);
            }).length;
            var button = document.createElement('button');
            button.type = 'button';
            button.className = 'category-filter' + (activeProductCategoryId === category.id ? ' active' : '');
            button.dataset.categoryFilter = category.id;
            button.setAttribute('aria-pressed', String(activeProductCategoryId === category.id));
            var name = document.createElement('span');
            name.className = 'category-filter-name';
            name.textContent = category.name || 'فئة';
            var countElement = document.createElement('span');
            countElement.className = 'category-filter-count';
            countElement.textContent = String(count);
            button.appendChild(name);
            button.appendChild(countElement);
            nav.appendChild(button);
        });
        nav.scrollLeft = previousScrollLeft;
    }

    function sortProductsBySearch(source, term, comparator) {
        var searchTerm = String(term || '').trim();
        var normalizedSearchTerm = searchTerm.toLocaleLowerCase();
        comparator = comparator || compareInventoryItems;
        if (searchTerm) {
            var searched = source.filter(function (item) { return String(item.name || '').toLocaleLowerCase().includes(normalizedSearchTerm); });
            searched.forEach(function (item) {
                item._searchPriority = 3;
                var normalizedName = String(item.name || '').toLocaleLowerCase();
                if (normalizedName.startsWith(normalizedSearchTerm)) item._searchPriority = 1;
                else if (normalizedName.split(/\s+/).some(function (word) { return word.startsWith(normalizedSearchTerm); })) item._searchPriority = 2;
            });
            searched.sort(function (a, b) { return a._searchPriority - b._searchPriority || comparator(a, b); });
            searched.forEach(function (item) { delete item._searchPriority; });
            return searched;
        }
        return source.sort(comparator);
    }

    function filterAndSortProducts(term) {
        var searchTerm = String(term || '').trim();
        var source = (Array.isArray(items) ? items : []).filter(function (item) {
            return (searchTerm || matchesProductFilter(item)) && (searchTerm || !categoriesEnabled || !activeProductCategoryId || item.categoryId === activeProductCategoryId);
        });
        return sortProductsBySearch(source, searchTerm);
    }

    function updateProductFilterCounts() {
        var all = Array.isArray(items) ? items : [];
        var counts = {
            all: all.length,
            available: all.filter(function (item) { return (number(item.quantity) || 0) > 0; }).length,
            expired: all.filter(function (item) { return (number(item.quantity) || 0) <= 0; }).length
        };
        document.querySelectorAll('[data-filter-count]').forEach(function (element) { element.textContent = counts[element.dataset.filterCount] || 0; });
        document.querySelectorAll('[data-product-filter]').forEach(function (button) { button.classList.toggle('active', button.dataset.productFilter === productFilter); });
        renderCategoryFilters();
    }

    function updateSearchSummary(searchTerm, visibleCount) {
        var summary = $('searchSummary'), term = String(searchTerm || '').trim();
        if (!summary) return;
        if (!term) { summary.hidden = true; summary.textContent = ''; return; }
        var highlightedTerm = '<span class="search-summary-term">"' + highlightMatches(term, term) + '"</span>';
        summary.hidden = false;
        summary.innerHTML = visibleCount
            ? 'نتائج البحث عن ' + highlightedTerm + ' ضمن جميع المنتجات: ' + visibleCount + ' منتجات'
            : 'لم نجد منتجات مطابقة لـ ' + highlightedTerm + ' ضمن جميع المنتجات.';
    }

    function renderProducts() {
        var searchTerm = $('productSearch').value, visible = filterAndSortProducts(searchTerm);
        updateProductFilterCounts();
        updateSearchSummary(searchTerm, visible.length);
        $('productsEmpty').hidden = visible.length !== 0;
        var visibleIds = new Set(visible.map(function (item) { return item.id; }));
        productElements.forEach(function (element, id) {
            if (!visibleIds.has(id)) {
                element.remove();
            }
        });
        visible.forEach(function (item, index) {
            var stock = number(item.quantity) || 0, categoryName = productCategoryName(item), productNote = String(item.note || '').trim(), extraSalePrice = secondSalePrice(item);
            var signature = JSON.stringify([item.name, productNote, categoryName, categoriesEnabled, stock, item.purchasePrice, item.salePrice, extraSalePrice, currency.secondSalePriceEnabled, currency.secondSalePriceName, currency.secondSalePriceMode, currency.secondSalePricePercent, currency.secondaryCurrencyEnabled, currency.secondaryCurrencyName, currency.exchangeRate, currency.defaultPurchaseCurrency, currency.defaultSaleCurrency, currency.defaultPriceDisplayCurrency, item.location, $('productSearch').value, Array.isArray(item.images) ? item.images.map(function (img) { return img && (img.localId || img.url) || (typeof img === 'string' ? img : ''); }).join('|') : '']);
            var element = productElements.get(item.id);
            if (!element) { element = document.createElement('article'); element.className = 'product-card'; element.dataset.productId = item.id; productElements.set(item.id, element); }
            element.classList.toggle('expired-product', stock <= 0);
            element.classList.toggle('has-second-sale-price', extraSalePrice !== null);
            if (element.dataset.signature !== signature) {
                var productImages = Array.isArray(item.images) ? item.images.map(function (img, imageIndex) {
                    return { image: img, url: productImageUrl(item, img, imageIndex) };
                }).filter(function (entry) { return Boolean(entry.url); }) : [];
                var primaryImage = productImages.find(function (entry) { return entry.image && entry.image.isPrimary; }) || productImages[0] || null;
                element.dataset.signature = signature;
                element.innerHTML =
                (primaryImage ? '<button class="product-thumb" type="button" data-image-view="' + esc(item.id) + '" aria-label="عرض صورة المنتج"><img src="' + esc(primaryImage.url) + '" alt="' + esc(item.name || 'صورة المنتج') + '"></button>' : '<button class="product-thumb placeholder" type="button" data-image-replace="' + esc(item.id) + '" aria-label="إضافة صورة للمنتج"><span class="product-thumb-placeholder-art" aria-hidden="true"><svg viewBox="0 0 40 40" focusable="false"><rect x="5.5" y="7" width="29" height="26" rx="7" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="25.5" cy="15" r="2.5" fill="currentColor" opacity=".8"/><path d="m8.5 28 8-8 5.2 5.2 3.2-3.2 6.6 6" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8"/><path d="M12 12h5" stroke="currentColor" stroke-linecap="round" stroke-width="1.5" opacity=".55"/></svg></span><span class="product-thumb-add-badge" aria-hidden="true">+</span></button>') +
                '<div class="product-title-group"><div class="product-title-heading"><span class="product-card-number" aria-hidden="true"></span><h2 class="product-name"><button class="product-edit-trigger" type="button" data-edit-product="' + esc(item.id) + '">' + highlightMatches(item.name || 'منتج', $('productSearch').value) + '</button></h2></div><p class="product-purchase-price"><strong>سعر الشراء:</strong><span class="product-purchase-price-content"><span class="product-purchase-price-value is-blurred" aria-hidden="true">' + formatCurrentPriceInline(item.purchasePrice) + '</span><button class="purchase-price-visibility" type="button" aria-label="إظهار سعر الشراء" aria-pressed="false" title="إظهار سعر الشراء"><i class="fas fa-eye-slash" aria-hidden="true"></i></button></span></p>' + (categoriesEnabled ? '<p class="product-category">الفئة: ' + esc(categoryName) + '</p>' : '') + (productNote ? '<p class="product-note">ملاحظة: ' + esc(productNote) + '</p>' : '') + '</div>' +
                '<p class="stock"><span><span class="stock-label">المتوفر:</span> (<strong>' + money(stock) + '</strong>)</span><span class="stock-divider">|</span><span>(<button class="location-label location-edit-trigger" type="button" data-edit-location="' + esc(item.id) + '">مكان القطعة:</button> <strong class="location-value">' + esc(item.location && String(item.location).trim() ? item.location : 'غير محدد') + '</strong>)</span></p>' +
                '<div class="prices">' +
                '<div class="price-option base-price-option"><span class="price-label-with-profit">' + profitBadge(item.purchasePrice, item.salePrice) + '<span>سعر البيع</span></span><button class="price-line price-action base-price" type="button" data-sell-item="' + esc(item.id) + '" data-sell-price="' + esc(item.salePrice) + '" data-sell-mode="base" ' + (stock <= 0 ? 'disabled' : '') + '><span class="visually-hidden">سعر البيع: </span><strong>' + formatCurrentPriceCell(item.salePrice) + '</strong></button></div>' +
                (extraSalePrice === null ? '' : '<div class="price-option second-sale-price-option"><span class="price-label-with-profit">' + profitBadge(item.purchasePrice, extraSalePrice) + '<span>' + esc(currency.secondSalePriceName) + '</span></span><button class="price-line price-action second-sale-price" type="button" data-sell-item="' + esc(item.id) + '" data-sell-price="' + esc(extraSalePrice) + '" data-sell-mode="second" ' + (stock <= 0 ? 'disabled' : '') + '><span class="visually-hidden">' + esc(currency.secondSalePriceName + ': ') + '</span><strong>' + formatCurrentPriceCell(extraSalePrice) + '</strong></button></div>') +
                '</div>' +
                (stock <= 0 ? '<span class="product-expired-badge">منتهية</span>' : '');
            }
            var cardNumber = element.querySelector('.product-card-number');
            cardNumber.textContent = String(index + 1);
            $('productsGrid').appendChild(element);
        });
    }

    function scrollToProductsTop() {
        requestAnimationFrame(function () {
            window.scrollTo({ top: 0, behavior: 'smooth' });
        });
    }

    function resetSaleForm() {
        $('saleForm').reset(); $('saleError').textContent = ''; salePriceManuallyEdited = false;
        $('saleQuantity').value = 1;
        updateSalePriceGuide();
    }

    function setSaleCurrencyMode(mode) {
        var effectiveMode = effectiveCurrencyMode(mode);
        $('saleModal').dataset.saleCurrency = effectiveMode;
        $('saleCurrencyLabel').textContent = '(' + currencyLabel(effectiveMode) + ')';
        $('saleCurrencyToggle').hidden = !secondaryCurrencyEnabled();
    }

    function updateQuickQuantityState() {
        var quantity = number($('saleQuantity').value);
        document.querySelectorAll('[data-quick-quantity]').forEach(function (button) {
            var buttonValue = Number(button.dataset.quickQuantity);
            button.classList.toggle('selected', quantity !== null && Math.abs(quantity - buttonValue) < 0.0001);
        });
    }

    function saleQuantityLimit(item) {
        var available = item ? number(item.quantity) : null;
        if (available === null) return null;
        return Math.max(0, available + (editingSale ? number(editingSale.quantity) || 0 : 0));
    }

    function updateQuickQuantityButtons() {
        var available = saleQuantityLimit(selectedItem) || 0;
        var maxQuick = Math.min(10, available || 0);
        document.querySelectorAll('[data-quick-quantity]').forEach(function (button) {
            var buttonValue = Number(button.dataset.quickQuantity);
            var visible = Number.isFinite(buttonValue) && buttonValue > 0 && buttonValue <= maxQuick;
            button.hidden = !visible;
            button.disabled = !visible;
            button.title = visible ? 'بيع بسرعة ' + buttonValue : 'غير متاح في المخزون الحالي';
            button.setAttribute('aria-disabled', visible ? 'false' : 'true');
            if (!visible) button.classList.remove('selected');
        });
    }

    function updateAvailableStock(item) {
        var available = item ? number(item.quantity) : null;
        if (editingSale && available !== null) {
            available = saleQuantityLimit(item);
            $('availableStock').textContent = available === null ? '' : 'المتاح بعد احتساب البيع الحالي: ' + money(available);
        } else {
            $('availableStock').textContent = available === null ? '' : 'المتوفر في المخزون: ' + money(available);
        }
        updateQuickQuantityButtons();
    }

    function updateQuantityWarning() {
        var quantity = number($('saleQuantity').value);
        var available = saleQuantityLimit(selectedItem);
        var warning = $('quantityWarning');
        if (!warning || quantity === null || available === null || quantity <= available) {
            if (warning) { warning.hidden = true; warning.textContent = ''; }
            return;
        }
        warning.textContent = 'الكمية المطلوبة أكبر من المتوفر في المخزون (' + money(available) + ').';
        warning.hidden = false;
    }

    function updateSalePriceGuide(forceAutomatic) {
        var quantity = number($('saleQuantity').value) || 0;
        var mode = effectiveCurrencyMode($('saleModal').dataset.saleCurrency);
        if (!salePriceManuallyEdited && (forceAutomatic || !editingSale) && selectedItem && quantity > 0) {
            var defaultPrice = saleDefaultPrice === null ? valueFromPrimary(selectedItem.salePrice, mode) : saleDefaultPrice;
            setCurrencyAmountInput($('salePrice'), Number((defaultPrice * quantity).toFixed(2)));
        }
        var total = number($('salePrice').value) || 0;
        var unit = quantity > 0 ? total / quantity : 0;
        $('saleUnitPrice').value = price(unit) + ' ' + currencyLabel(mode);
        $('calculatedTotal').textContent = 'الإجمالي: ' + price(total) + ' ' + currencyLabel(mode);
        updateQuickQuantityState();
        updateQuantityWarning();
    }

    function upsertSaleLocally(sale) {
        if (!sale || !sale.saleId) return;
        if (sale.type === 'invoice') cacheSalesInvoiceDetails(sale.saleId, sale);
        var summary = saleHistorySummary(sale);
        var index = sales.findIndex(function (entry) { return entry.saleId === summary.saleId; });
        if (index === -1) {
            sales.push(summary);
            salesHistoryStale = true;
        } else {
            sales[index] = Object.assign({}, sales[index], summary);
        }
        sales = uniqueSales(sales).sort(function (left, right) { return timestampValue(right.timestamp) - timestampValue(left.timestamp); }).slice(0, SALES_PAGE_SIZE);
        syncInventoryDashboardSale(sale);
    }

    function replaceSaleLocally(sale) {
        if (sale && sale.type === 'invoice') cacheSalesInvoiceDetails(sale.saleId, sale);
        var summary = saleHistorySummary(sale);
        var index = sales.findIndex(function (entry) { return entry.saleId === summary.saleId; });
        if (index >= 0) sales[index] = Object.assign({}, sales[index], summary);
        syncInventoryDashboardSale(sale);
    }

    function removeInventoryDashboardSale(saleId) {
        var changed = false;
        Object.keys(inventoryMonthReports).forEach(function (monthKey) {
            var report = inventoryMonthReports[monthKey];
            var nextSales = report.sales.filter(function (entry) { return entry.saleId !== saleId; });
            if (nextSales.length !== report.sales.length) {
                report.sales = nextSales;
                changed = true;
            }
        });
        if (changed && !$('inventoryDashboardModal').hidden) renderInventoryDashboard();
    }

    function makeMobileSaleId() {
        if (window.crypto && typeof window.crypto.randomUUID === 'function') return 'sale_' + window.crypto.randomUUID();
        return 'sale_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
    }

    function saleCounterReference() {
        return userCollection('sales').doc('_meta_sale_counter_' + SOURCE);
    }

    function formatSerialNumber(prefix, value) {
        var serial = Number(value);
        if (!Number.isSafeInteger(serial) || serial < 1) return 'غير محدد';
        return prefix + '-' + String(serial).padStart(6, '0');
    }

    function formatInvoiceNumber(value) {
        var serial = Number(value);
        return Number.isSafeInteger(serial) && serial > 0
            ? String(serial).padStart(6, '0')
            : 'غير محدد';
    }

    function nextImageExportSuffix() {
        imageExportSequence = imageExportSequence >= Number.MAX_SAFE_INTEGER
            ? 1
            : imageExportSequence + 1;
        return helpers.formatExportFilenameSuffix(Date.now(), imageExportSequence);
    }

    function stableSaleNumber(sale) {
        if (sale && sale.type === 'invoice' && Number(sale.invoiceNumber) > 0) {
            return formatInvoiceNumber(sale.invoiceNumber);
        }
        if (sale && sale.saleNumber) {
            var storedNumber = String(sale.saleNumber);
            var legacySaleMatch = storedNumber.match(/^بيع-(\d+)$/);
            if (legacySaleMatch) return formatSerialNumber('Sale', legacySaleMatch[1]);
            if (/^Sale-\d+$/i.test(storedNumber)) return storedNumber.replace(/^sale-/i, 'Sale-');
        }
        return 'غير محدد';
    }

    function uniqueSales(list) {
        var byId = new Map();
        (Array.isArray(list) ? list : []).forEach(function (sale) { if (sale && sale.saleId) byId.set(sale.saleId, sale); });
        return Array.from(byId.values());
    }

    function sanitizeFirestoreData(value) {
        if (Array.isArray(value)) return value.map(sanitizeFirestoreData);
        if (typeof Blob !== 'undefined' && value instanceof Blob) return value;
        if (value instanceof Date || value instanceof ArrayBuffer || value instanceof Uint8Array ||
            (value && typeof value.toDate === 'function') ||
            (value && Number.isFinite(value.latitude) && Number.isFinite(value.longitude)) ||
            (value && typeof value.path === 'string' && value.firestore)) return value;
        if (value && typeof value === 'object') {
            if (onlineFirestoreWrites.isFieldTransform(value)) return value;
            var cleaned = {};
            Object.keys(value).forEach(function (key) {
                if (value[key] !== undefined) cleaned[key] = sanitizeFirestoreData(value[key]);
            });
            return cleaned;
        }
        return value;
    }

    function stripLegacySaleIdentity(sale) {
        var cleaned = Object.assign({}, sale || {});
        ['seller', 'sellerName', 'sellerEmail', 'sellerUid', 'user', 'displayName'].forEach(function (key) { delete cleaned[key]; });
        return cleaned;
    }

    function legacySaleIdentityDeletion() {
        var remove = databaseFieldValue.delete();
        return {
            seller: remove,
            sellerName: remove,
            sellerEmail: remove,
            sellerUid: remove,
            user: remove,
            displayName: remove
        };
    }

    function openNewSale(item, defaultPricePrimary, mode) {
        var selectedPrice = defaultPricePrimary === null || defaultPricePrimary === undefined || defaultPricePrimary === ''
            ? null
            : number(defaultPricePrimary);
        activeSaleMode = mode === 'second' && selectedPrice !== null ? 'second' : 'base';
        selectedItem = item; editingSale = null;
        setSaleCurrencyMode(defaultCurrencyMode('sale'));
        saleDefaultPricePrimary = selectedPrice === null ? Number(item.salePrice) || 0 : selectedPrice;
        saleDefaultPrice = valueFromPrimary(saleDefaultPricePrimary, $('saleModal').dataset.saleCurrency);
        resetSaleForm();
        $('saleModal').classList.toggle('base-price-mode', activeSaleMode === 'base');
        $('saleModal').classList.toggle('second-sale-price-mode', activeSaleMode === 'second');
        $('saleModalTitle').textContent = activeSaleMode === 'second'
            ? 'بيع منتج وفق ' + currency.secondSalePriceName
            : 'بيع منتج وفق السعر الأساسي';
        $('saleProductName').textContent = item.name || 'منتج';
        updateAvailableStock(item);
        $('saleQuantity').max = saleQuantityLimit(item) || 0;
        $('saleForm').querySelector('button[type="submit"]').textContent = 'تأكيد البيع';
        updateSalePriceGuide();
        openModal('saleModal');
    }

    function openEditSale(sale) {
        var item = items.find(function (entry) { return entry.id === sale.itemId; });
        if (!item) return notify('المنتج غير موجود');
        selectedItem = item; editingSale = sale; activeSaleMode = null; saleDefaultPrice = null; saleDefaultPricePrimary = Number(sale.unitPrice) || 0;
        setSaleCurrencyMode(defaultCurrencyMode('sale'));
        resetSaleForm();
        $('saleModal').classList.remove('base-price-mode', 'second-sale-price-mode');
        $('saleModalTitle').textContent = 'تعديل البيع'; $('saleProductName').textContent = sale.itemName || item.name || 'منتج';
        updateAvailableStock(item);
        $('saleQuantity').value = sale.quantity; $('saleQuantity').max = saleQuantityLimit(item) || 0;
        $('saleNote').value = typeof sale.note === 'string' ? sale.note : '';
        setCurrencyAmountInput($('salePrice'), Number(valueFromPrimary((Number(sale.unitPrice) || 0) * (Number(sale.quantity) || 0), $('saleModal').dataset.saleCurrency).toFixed(2)));
        salePriceManuallyEdited = true;
        $('saleForm').querySelector('button[type="submit"]').textContent = 'حفظ التعديل';
        updateSalePriceGuide();
        openModal('saleModal');
    }

    function invoiceOriginalLine(itemId) {
        var oldLines = editingInvoice && Array.isArray(editingInvoice.invoiceItems) ? editingInvoice.invoiceItems : [];
        return oldLines.find(function (line) { return String(line.itemId) === String(itemId); }) || null;
    }

    function updateInvoiceProductDropdownToggle() {
        var button = $('invoiceProductDropdownToggle');
        if (!button) return;
        var count = invoiceDraftLines.length;
        var label = button.querySelector('.invoice-product-dropdown-label');
        if (!label) return;
        label.textContent = count
            ? 'إضافة منتجات أخرى · المحدد: ' + count
            : 'اختر المنتجات';
    }

    function invoiceProductSaleMode(itemId) {
        var line = invoiceDraftLines.find(function (entry) { return String(entry.itemId) === String(itemId); });
        return (line && line.saleMode === 'second') || invoiceProductPriceModes[itemId] === 'second'
            ? 'second'
            : 'base';
    }

    function invoiceProductSalePrice(item, mode) {
        var extraPrice = mode === 'second' ? secondSalePrice(item) : null;
        return extraPrice === null ? number(item.salePrice) || 0 : extraPrice;
    }

    function renderInvoiceProductChoices() {
        var container = $('invoiceProductChoices');
        if (!container) return;
        var previousScrollTop = container.scrollTop;
        updateInvoiceProductDropdownToggle();
        var searchTerm = $('invoiceProductSearch').value;
        var availableItems = (Array.isArray(items) ? items : []).filter(function (item) {
            if (!item) return false;
            var oldLine = invoiceOriginalLine(item.id);
            return (number(item.quantity) || 0) + (oldLine ? number(oldLine.quantity) || 0 : 0) > 0;
        });
        var matchingItems = sortProductsBySearch(availableItems, searchTerm, compareArabic);
        if (!matchingItems.length) {
            container.innerHTML = '<p class="invoice-product-choices-empty">' +
                (searchTerm.trim() ? 'لا توجد منتجات تطابق البحث.' : 'لا توجد منتجات متاحة للإضافة.') +
                '</p>';
            return;
        }
        container.innerHTML = matchingItems.map(function (item) {
            var itemId = String(item.id);
            var oldLine = invoiceOriginalLine(itemId);
            var available = (number(item.quantity) || 0) + (oldLine ? number(oldLine.quantity) || 0 : 0);
            var line = invoiceDraftLines.find(function (entry) { return String(entry.itemId) === itemId; });
            var addedQuantity = line ? number(line.quantityInput) : 0;
            var displayedQuantity = addedQuantity === null ? 0 : addedQuantity;
            var remaining = Math.max(0, available - displayedQuantity);
            var atLimit = (line && addedQuantity === null) || displayedQuantity >= available - 0.000001;
            var selectedMode = invoiceProductSaleMode(itemId);
            var extraPrice = secondSalePrice(item);
            if (selectedMode === 'second' && extraPrice === null) selectedMode = 'base';
            var priceOptions = extraPrice === null
                ? ''
                : '<div class="invoice-product-price-options" role="group" aria-label="اختيار سعر البيع لـ ' +
                    esc(item.name || 'منتج') + '">' +
                    '<button class="invoice-product-price-option' + (selectedMode === 'base' ? ' is-active' : '') +
                    '" type="button" data-modal-save-change data-invoice-sale-price-mode="base" data-invoice-sale-price-item="' + esc(itemId) +
                    '" aria-pressed="' + String(selectedMode === 'base') + '"' + (selectedMode === 'base' ? ' disabled' : '') +
                    '>سعر البيع الأساسي</button>' +
                    '<button class="invoice-product-price-option' + (selectedMode === 'second' ? ' is-active' : '') +
                    '" type="button" data-modal-save-change data-invoice-sale-price-mode="second" data-invoice-sale-price-item="' + esc(itemId) +
                    '" aria-pressed="' + String(selectedMode === 'second') + '"' + (selectedMode === 'second' ? ' disabled' : '') +
                    '>' + esc(currency.secondSalePriceName) + '</button></div>';
            return '<article class="invoice-product-choice' + (line ? ' selected' : '') + '">' +
                '<div class="invoice-product-choice-info"><strong class="invoice-product-choice-name">' + esc(item.name || 'منتج') +
                    '</strong><small>سعر البيع الأساسي: ' + formatCurrentPriceInline(item.salePrice, true) + '</small>' +
                    (extraPrice === null ? '' : '<small>' + esc(currency.secondSalePriceName) + ': ' + formatCurrentPriceInline(extraPrice, true) + '</small>') +
                    '<small>الكمية الحالية: ' + money(available) + '</small><small>الكمية بعد البيع: ' + money(remaining) + '</small></div>' +
                '<div class="invoice-product-choice-actions">' +
                    '<button class="invoice-product-add' + (line ? ' is-added' : '') + '" type="button" data-modal-save-change data-invoice-add-product="' + esc(itemId) +
                    '" aria-label="' + (line ? 'أضف وحدة أخرى من ' + esc(item.name || 'المنتج') + '؛ المضاف حاليًا ' + esc(money(displayedQuantity)) :
                        'أضف وحدة واحدة من ' + esc(item.name || 'المنتج') + ' إلى الفاتورة') +
                    '" ' + (atLimit ? 'disabled' : '') + '>' +
                    (line ? 'مضاف +' + money(displayedQuantity) : 'إضافة +1') + '</button></div>' +
                priceOptions + '</article>';
        }).join('');
        container.scrollTop = previousScrollTop;
    }

    function setInvoiceProductSaleMode(itemId, mode) {
        var item = items.find(function (entry) { return String(entry.id) === String(itemId); });
        if (!item || (mode !== 'base' && mode !== 'second') ||
            (mode === 'second' && secondSalePrice(item) === null) ||
            invoiceProductSaleMode(itemId) === mode) return;
        invoiceProductPriceModes[itemId] = mode;
        var line = invoiceDraftLines.find(function (entry) { return String(entry.itemId) === String(itemId); });
        if (line) {
            line.saleMode = mode;
            line.salePriceNameAtSale = mode === 'second' ? currency.secondSalePriceName : null;
            line.originalUnitPricePrimary = invoiceProductSalePrice(item, mode);
            line.priceInput = invoiceInputPrice(line.originalUnitPricePrimary, line.priceCurrencyMode || invoiceCurrencyMode);
            line.priceEdited = false;
        }
        renderInvoiceProductChoices();
        if (line) renderInvoiceLines();
    }

    function invoiceInputPrice(primaryAmount, mode) {
        var converted = valueFromPrimary(primaryAmount, mode);
        return Number.isFinite(converted) ? String(Number(converted.toFixed(2))) : '';
    }

    function setInvoiceCurrencyMode(mode) {
        var nextMode = effectiveCurrencyMode(mode);
        invoiceDraftLines.forEach(function (line) {
            var currentMode = line.priceCurrencyMode || invoiceCurrencyMode;
            if (currentMode !== nextMode) {
                var primaryPrice = invoiceDraftUnitPricePrimary(line);
                line.priceInput = primaryPrice === null ? '' : invoiceInputPrice(primaryPrice, nextMode);
            }
            line.priceCurrencyMode = nextMode;
        });
        invoiceCurrencyMode = nextMode;
    }

    function toggleInvoiceLineCurrency(itemId) {
        var line = invoiceDraftLines.find(function (entry) { return String(entry.itemId) === String(itemId); });
        if (!line) return;
        var currentMode = line.priceCurrencyMode || invoiceCurrencyMode;
        var primaryPrice = invoiceDraftUnitPricePrimary(line);
        line.priceCurrencyMode = effectiveCurrencyMode(currentMode === 'primary' ? 'secondary' : 'primary');
        line.priceInput = primaryPrice === null ? '' : invoiceInputPrice(primaryPrice, line.priceCurrencyMode);
    }

    function invoiceDraftUnitPricePrimary(draftLine) {
        var enteredPrice = number(draftLine.priceInput);
        if (enteredPrice === null) return null;
        if (draftLine.originalUnitPricePrimary !== null && draftLine.originalUnitPricePrimary !== undefined && !draftLine.priceEdited) {
            return number(draftLine.originalUnitPricePrimary);
        }
        return valueToPrimary(enteredPrice, draftLine.priceCurrencyMode || invoiceCurrencyMode);
    }

    function invoiceLineValidationErrors(draftLine) {
        var item = items.find(function (entry) { return String(entry.id) === String(draftLine.itemId); });
        if (!item) return ['المنتج لم يعد متاحًا في المخزون.'];

        var errors = [];
        var quantity = number(draftLine.quantityInput);
        var oldLine = invoiceOriginalLine(draftLine.itemId);
        var available = (number(item.quantity) || 0) + (oldLine ? number(oldLine.quantity) || 0 : 0);
        if (quantity === null || quantity <= 0 || Math.abs(quantity - Number(quantity.toFixed(2))) > 0.000001) {
            errors.push('أدخل كمية صحيحة لا تقل عن 0.01 وبحد أقصى منزلتين عشريتين.');
        } else if (quantity > available + 0.000001) {
            errors.push('الكمية المدخلة (' + money(quantity) + ') أكبر من المتاح (' + money(available) + ').');
        }

        var enteredPrice = number(draftLine.priceInput);
        var unitPrice = invoiceDraftUnitPricePrimary(draftLine);
        if (enteredPrice === null || enteredPrice < 0 || unitPrice === null) {
            errors.push('أدخل سعر مبيع صحيحًا.');
        }
        return errors;
    }

    function setInvoiceLineExpanded(itemId, expanded) {
        var key = String(itemId);
        var container = $('invoiceSaleLines');
        var card = Array.from(container.querySelectorAll('[data-invoice-line]')).find(function (entry) {
            return entry.dataset.invoiceLine === key;
        });
        var line = invoiceDraftLines.find(function (entry) { return String(entry.itemId) === key; });
        var toggle = card && card.querySelector('[data-toggle-invoice-line]');
        var details = card && card.querySelector('[data-invoice-line-details]');
        if (!card || !line || !toggle || !details) return false;
        if (expanded) {
            container.querySelectorAll('[data-toggle-invoice-line][aria-expanded="true"]').forEach(function (otherToggle) {
                if (otherToggle !== toggle) setInvoiceLineExpanded(otherToggle.dataset.toggleInvoiceLine, false);
            });
        }
        invoiceExpandedLines[key] = expanded;
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.setAttribute('aria-label', (expanded ? 'طي تفاصيل ' : 'فتح تفاصيل ') +
            (line.itemName || 'المنتج'));
        details.hidden = !expanded;
        card.classList.toggle('is-expanded', expanded);
        return true;
    }

    function refreshInvoiceLineValidation() {
        var hasErrors = false;
        var container = $('invoiceSaleLines');
        var expandedLine = invoiceDraftLines.find(function (line) {
            return invoiceExpandedLines[String(line.itemId)] === true;
        });
        if (!expandedLine) {
            expandedLine = invoiceDraftLines.find(function (line) {
                return invoiceLineValidationErrors(line).length > 0;
            });
        }
        var expandedItemId = expandedLine ? String(expandedLine.itemId) : '';
        invoiceDraftLines.forEach(function (line) {
            var errors = invoiceLineValidationErrors(line);
            var card = Array.from(container.querySelectorAll('[data-invoice-line]')).find(function (entry) {
                return entry.dataset.invoiceLine === String(line.itemId);
            });
            if (!card) return;
            var unitPrice = invoiceDraftUnitPricePrimary(line);
            var purchasePrice = helpers.finiteNumber(line.purchasePriceAtTime);
            var belowCost = unitPrice !== null && purchasePrice !== null &&
                unitPrice < purchasePrice - 0.000001;
            var item = items.find(function (entry) { return String(entry.id) === String(line.itemId); });
            if (item) {
                var oldLine = invoiceOriginalLine(line.itemId);
                var available = (number(item.quantity) || 0) + (oldLine ? number(oldLine.quantity) || 0 : 0);
                var quantityInput = card.querySelector('[data-invoice-quantity]');
                var priceInput = card.querySelector('[data-invoice-price]');
                var stockLabel = card.querySelector('.invoice-line-stock');
                if (quantityInput) quantityInput.max = String(available);
                if (priceInput) priceInput.min = '0';
                if (stockLabel) stockLabel.textContent = 'الكمية المتوفرة في المخزون: ' + money(available);
            }
            var lineId = String(line.itemId);
            var expanded = lineId === expandedItemId;
            if (expanded) invoiceExpandedLines[lineId] = true;
            else delete invoiceExpandedLines[lineId];
            var lineToggle = card.querySelector('[data-toggle-invoice-line]');
            var lineDetails = card.querySelector('[data-invoice-line-details]');
            if (lineToggle) {
                lineToggle.setAttribute('aria-expanded', String(expanded));
                lineToggle.setAttribute('aria-label', (expanded ? 'طي تفاصيل ' : 'فتح تفاصيل ') +
                    (item && item.name || line.itemName || 'المنتج'));
            }
            if (lineDetails) lineDetails.hidden = !expanded;
            card.classList.toggle('is-expanded', expanded);
            var counterpart = card.querySelector('[data-invoice-price-counterpart]');
            if (counterpart) {
                counterpart.hidden = invoiceDisplayCurrency !== 'both';
                if (!counterpart.hidden) {
                    var primaryPrice = invoiceDraftUnitPricePrimary(line);
                    var lineCurrencyMode = line.priceCurrencyMode || invoiceCurrencyMode;
                    counterpart.textContent = primaryPrice === null
                        ? '= —'
                        : lineCurrencyMode === 'secondary'
                            ? '= ' + price(primaryPrice) + ' $'
                            : '= ' + price(secondary(primaryPrice)) + ' ' + secondaryCurrencyName();
                }
            }
            var message = card.querySelector('[data-invoice-line-error]');
            var warning = card.querySelector('[data-invoice-line-warning]');
            card.classList.toggle('has-error', errors.length > 0);
            card.classList.toggle('has-below-cost', belowCost);
            message.textContent = errors.join(' ');
            message.hidden = errors.length === 0;
            warning.textContent = belowCost ? 'سعر البيع أقل من سعر الشراء.' : '';
            warning.hidden = !belowCost;
            if (errors.length) hasErrors = true;
        });
        $('invoiceSaleError').textContent = hasErrors
            ? 'هناك أخطاء، راجع البيانات المدخلة في البطاقات الحمراء.'
            : '';
        return hasErrors;
    }

    function renderInvoiceLines() {
        var container = $('invoiceSaleLines');
        if (!container) return;
        if (!invoiceDraftLines.length) {
            container.innerHTML = '<p class="invoice-lines-empty">أضف منتجًا واحدًا على الأقل إلى الفاتورة.</p>';
            refreshInvoiceLineValidation();
            renderInvoicePreview();
            return;
        }
        var showPriceCurrencyToggle = secondaryCurrencyEnabled() && invoiceDisplayCurrency === 'both';
        container.innerHTML = invoiceDraftLines.map(function (line, index) {
            var item = items.find(function (entry) { return String(entry.id) === String(line.itemId); });
            var itemName = item && item.name ? item.name : line.itemName || 'منتج';
            var oldLine = invoiceOriginalLine(line.itemId);
            var maxQuantity = (item ? number(item.quantity) || 0 : 0) + (oldLine ? number(oldLine.quantity) || 0 : 0);
            var quantity = number(line.quantityInput);
            var priceInPrimary = invoiceDraftUnitPricePrimary(line);
            var lineTotal = quantity !== null && priceInPrimary !== null ? quantity * priceInPrimary : null;
            var lineCurrencyMode = line.priceCurrencyMode || invoiceCurrencyMode;
            var expanded = invoiceExpandedLines[String(line.itemId)] === true;
            var summaryQuantity = line.quantityInput === undefined ? line.quantity : line.quantityInput;
            var salePriceLabel = line.saleMode === 'second' ? line.salePriceNameAtSale || currency.secondSalePriceName : 'سعر البيع الأساسي';
            var summaryPrice = priceInPrimary === null ? '—' : formatInvoicePrice(priceInPrimary, {
                exchangeRateAtSale: currency.exchangeRate,
                secondaryCurrencyNameAtSale: secondaryCurrencyName(),
                invoiceDisplayCurrency: invoiceDisplayCurrency
            });
            return '<article class="invoice-line-card' + (expanded ? ' is-expanded' : '') + '" data-invoice-line="' + esc(line.itemId) + '">' +
                '<div class="invoice-line-summary"><button class="invoice-line-toggle" type="button" data-toggle-invoice-line="' + esc(line.itemId) +
                '" aria-expanded="' + String(expanded) + '" aria-controls="invoiceLineDetails-' + index + '" aria-label="' +
                (expanded ? 'طي تفاصيل ' : 'فتح تفاصيل ') + esc(itemName) + '">' +
                '<span class="invoice-line-summary-name">' + esc(itemName) + '</span><span class="invoice-line-summary-quantity" data-invoice-line-summary-quantity="' + esc(line.itemId) + '">الكمية: ' +
                esc(summaryQuantity) + '</span><span class="invoice-line-summary-price">' + esc(salePriceLabel) + ': ' + esc(summaryPrice) +
                '</span><i class="fas fa-chevron-down invoice-line-chevron" aria-hidden="true"></i></button>' +
                '<button class="invoice-line-remove" type="button" data-modal-save-change data-remove-invoice-item="' + esc(line.itemId) + '" aria-label="حذف ' + esc(itemName) + ' من الفاتورة">×</button></div>' +
                '<div class="invoice-line-details" id="invoiceLineDetails-' + index + '" data-invoice-line-details' + (expanded ? '' : ' hidden') + '>' +
                '<div class="invoice-line-heading"><div><div class="invoice-line-title"><span class="invoice-line-number">' + (index + 1) + '</span><strong>' + esc(itemName) + '</strong></div><div class="invoice-line-stock">الكمية المتوفرة في المخزون: ' + money(maxQuantity) + '</div></div></div>' +
                '<div class="invoice-line-fields">' +
                '<label>الكمية<input type="number" min="0.01" max="' + esc(maxQuantity) + '" step="0.01" inputmode="decimal" data-invoice-quantity="' + esc(line.itemId) + '" value="' + esc(line.quantityInput) + '" aria-label="كمية ' + esc(itemName) + '"></label>' +
                '<label>سعر الوحدة (' + esc(currencyLabel(lineCurrencyMode)) + ')<div class="invoice-price-input"><input type="text" inputmode="decimal" data-currency-amount-input data-invoice-price="' + esc(line.itemId) + '" value="' + esc(currencyAmountInputValue(line.priceInput)) + '" aria-label="سعر وحدة ' + esc(itemName) + '"><button type="button" data-modal-save-change data-invoice-price-currency-toggle="' + esc(line.itemId) + '" aria-label="تبديل عملة سعر ' + esc(itemName) + ' إلى ' + esc(currencyLabel(lineCurrencyMode === 'primary' ? 'secondary' : 'primary')) + '"' + (showPriceCurrencyToggle ? '' : ' hidden') + '>⇄</button></div><small class="invoice-price-counterpart" data-invoice-price-counterpart hidden></small></label>' +
                '</div><div class="invoice-line-total">إجمالي المنتج: ' + (lineTotal === null ? '—' : esc(formatInvoicePrice(lineTotal, {
                    exchangeRateAtSale: currency.exchangeRate,
                    secondaryCurrencyNameAtSale: secondaryCurrencyName(),
                    invoiceDisplayCurrency: invoiceDisplayCurrency
                }))) + '</div><p class="invoice-line-error" data-invoice-line-error role="alert" hidden></p><p class="invoice-line-warning" data-invoice-line-warning role="status" hidden></p></div></article>';
        }).join('');
        refreshInvoiceLineValidation();
        renderInvoicePreview();
    }

    function invoicePreviewLines() {
        return invoiceDraftLines.map(function (line) {
            var quantity = number(line.quantityInput);
            var unitPrice = invoiceDraftUnitPricePrimary(line);
            var item = items.find(function (entry) { return String(entry.id) === String(line.itemId); });
            return {
                itemId: String(line.itemId),
                itemName: item && item.name ? item.name : line.itemName || 'منتج',
                quantity: quantity,
                unitPrice: unitPrice,
                purchasePriceAtTime: helpers.finiteNumber(line.purchasePriceAtTime)
            };
        });
    }

    function currentInvoiceDiscountValue() {
        if (!invoiceDiscountMode) return 0;
        if (invoiceDiscountMode === 'amount' && editingInvoice && !invoiceDiscountEdited) {
            return number(editingInvoice.discountAmount) || 0;
        }
        var input = invoiceDiscountMode === 'amount' ? $('invoiceAmountDiscount') : $('invoicePercentDiscount');
        var value = input ? number(input.value) : null;
        if (value === null) return null;
        return invoiceDiscountMode === 'amount' ? valueToPrimary(value, invoiceDiscountCurrencyMode) : value;
    }

    function setInvoiceDiscountCurrencyMode(mode) {
        var nextMode = effectiveCurrencyMode(mode);
        if (nextMode === invoiceDiscountCurrencyMode) return;
        var discountAmountPrimary = invoiceDiscountMode === 'amount' && $('invoiceAmountDiscount').value.trim()
            ? currentInvoiceDiscountValue()
            : null;
        invoiceDiscountCurrencyMode = nextMode;
        if (discountAmountPrimary !== null) {
            setCurrencyAmountInput($('invoiceAmountDiscount'), invoiceInputPrice(discountAmountPrimary, invoiceDiscountCurrencyMode));
        }
    }

    function renderInvoiceDiscountSummary() {
        var summary = $('invoiceSaleDiscountSummary');
        if (!summary) return;
        var previewData = invoicePreviewData();
        var hasDiscount = number(previewData.discountAmount) > 0;
        summary.querySelector('[data-invoice-summary-product-count]').textContent = money(previewData.invoiceItems.length);
        summary.querySelector('[data-invoice-summary-quantity]').textContent = money(previewData.quantity);
        summary.querySelector('[data-invoice-summary-total-label]').textContent = hasDiscount
            ? 'الإجمالي قبل الخصم'
            : 'إجمالي الفاتورة';
        summary.querySelector('[data-invoice-summary-total-before]').textContent = formatInvoicePrice(previewData.grossAmount, previewData);
        summary.querySelector('[data-invoice-summary-discount]').textContent = formatInvoicePrice(previewData.discountAmount, previewData);
        summary.querySelector('[data-invoice-summary-total-after]').textContent = formatInvoicePrice(previewData.totalAmount, previewData);
        summary.querySelector('[data-invoice-summary-discount-label]').textContent = previewData.discountMode === 'percentage'
            ? 'قيمة الخصم (' + money(previewData.discountValue) + '%)'
            : 'قيمة الخصم';
        summary.classList.toggle('has-discount', hasDiscount);
        summary.querySelector('.invoice-export-discount-card').hidden = !hasDiscount;
        summary.querySelector('.invoice-export-final-card').hidden = !hasDiscount;
        $('invoiceAmountDiscount').max = invoiceInputPrice(previewData.grossAmount, invoiceDiscountCurrencyMode);
    }

    function updateInvoiceDiscountUi() {
        $('invoiceAmountDiscountWrap').hidden = false;
        $('invoicePercentDiscountWrap').hidden = false;
        var showDiscountCurrencyToggle = secondaryCurrencyEnabled() && invoiceDisplayCurrency === 'both';
        if (!showDiscountCurrencyToggle) setInvoiceDiscountCurrencyMode(invoiceCurrencyMode);
        $('invoiceAmountDiscount').disabled = invoiceDiscountMode !== 'amount';
        $('invoicePercentDiscount').disabled = invoiceDiscountMode !== 'percentage';
        $('invoiceCurrencyLabel').textContent = currencyLabel(invoiceDiscountCurrencyMode);
        var discountCurrencyToggle = $('invoiceAmountDiscountCurrencyToggle');
        discountCurrencyToggle.hidden = !showDiscountCurrencyToggle;
        $('invoiceAmountDiscountWrap').classList.toggle('has-currency-toggle', showDiscountCurrencyToggle);
        discountCurrencyToggle.setAttribute('aria-label', 'تبديل عملة مبلغ الخصم إلى ' +
            (invoiceDiscountCurrencyMode === 'secondary' ? '$' : secondaryCurrencyName()));
        document.querySelectorAll('#invoiceDetailsModal [data-invoice-discount-mode]').forEach(function (button) {
            var selected = button.dataset.invoiceDiscountMode === (invoiceDiscountMode || 'none');
            button.setAttribute('aria-pressed', String(selected));
            button.classList.toggle('is-active', selected);
        });
        updateInvoiceDisplayOptions();
        renderInvoiceDiscountSummary();
    }

    function normalizeInvoiceDisplayCurrency(mode) {
        if (!secondaryCurrencyEnabled()) return 'primary';
        return ['primary', 'secondary', 'both'].includes(mode) ? mode : 'primary';
    }

    function defaultInvoiceDisplayCurrency() {
        return secondaryCurrencyEnabled() ? 'secondary' : 'primary';
    }

    function invoiceEntryCurrencyForDisplay(displayMode) {
        if (displayMode === 'primary') return 'primary';
        if (displayMode === 'secondary') return effectiveCurrencyMode('secondary');
        return defaultCurrencyMode('sale');
    }

    function updateInvoiceDisplayOptions() {
        var enabled = secondaryCurrencyEnabled();
        var options = $('invoiceDisplayOptions');
        if (!options) return;
        if (!enabled) invoiceDisplayCurrency = 'primary';
        $('invoiceSecondaryOnlyLabel').textContent = secondaryCurrencyName() + ' فقط';
        options.hidden = !enabled;
        options.querySelectorAll('input[name="invoiceDisplayCurrency"]').forEach(function (input) {
            var selected = input.value === invoiceDisplayCurrency;
            input.checked = selected;
            input.parentElement.classList.toggle('selected', selected);
        });
    }

    function setInvoiceError(message) {
        $('invoiceSaleError').textContent = '';
        $('invoiceDetailsError').textContent = '';
        var target = $('invoiceDetailsModal').hidden ? $('invoiceSaleError') : $('invoiceDetailsError');
        target.textContent = message || '';
    }

    function invoiceCompanyProfileSnapshot(profile) {
        profile = profile && typeof profile === 'object' ? profile : {};
        var contacts = Array.isArray(profile.contacts) ? profile.contacts.slice(0, 3).map(function (contact) {
            if (!contact || typeof contact !== 'object') return { name: '', phone: '' };
            return { name: String(contact.name || ''), phone: String(contact.phone || '') };
        }) : [];
        return {
            name: String(profile.name || ''),
            offerings: String(profile.offerings || ''),
            details: String(profile.details || ''),
            address: String(profile.address || ''),
            contacts: contacts,
            socialLinks: normalizeCompanySocialLinks(profile.socialLinks)
        };
    }

    function invoiceCompanyProfileForInvoice(profileAtSale) {
        var snapshot = invoiceCompanyProfileSnapshot(profileAtSale);
        var hasCompanyData = [
            snapshot.name,
            snapshot.offerings,
            snapshot.details,
            snapshot.address
        ].some(function (value) { return value.trim(); }) ||
            snapshot.contacts.some(function (contact) { return contact.name.trim() || contact.phone.trim(); }) ||
            snapshot.socialLinks.some(function (link) { return String(link.url || '').trim(); });
        return hasCompanyData ? snapshot : invoiceCompanyProfileSnapshot(accountCompanyProfile);
    }

    function invoiceOrganizerNameForInvoice(invoice) {
        return invoice && Object.prototype.hasOwnProperty.call(invoice, 'invoiceOrganizerName')
            ? String(invoice.invoiceOrganizerName || '').trim()
            : String(accountProfile.displayName || '').trim();
    }

    function invoicePreviewData() {
        var lines = invoicePreviewLines();
        var discountValue = currentInvoiceDiscountValue();
        var totals = helpers.calculateInvoiceTotals
            ? helpers.calculateInvoiceTotals(lines.map(function (line) {
                return {
                    quantity: line.quantity || 0,
                    unitPrice: line.unitPrice || 0,
                    purchasePriceAtTime: line.purchasePriceAtTime
                };
            }), invoiceDiscountMode, discountValue || 0)
            : null;
        var discountInput = invoiceDiscountMode === 'amount' ? $('invoiceAmountDiscount').value : $('invoicePercentDiscount').value;
        return Object.assign({}, editingInvoice || {}, {
            invoiceNumber: invoiceDraftNumber || (editingInvoice && editingInvoice.invoiceNumber) || '',
            timestamp: invoiceDraftTimestamp || Date.now(),
            invoiceItems: lines.map(function (line) {
                return {
                    itemName: line.itemName,
                    quantity: line.quantity,
                    unitPrice: line.unitPrice
                };
            }),
            customerName: $('invoiceCustomerName').value.trim(),
            customerPhone: $('invoiceCustomerPhone').value.trim(),
            customerAddress: $('invoiceCustomerAddress').value.trim(),
            invoiceOrganizerName: $('invoiceOrganizerName').value.trim(),
            invoiceNote: $('invoiceNote').value.trim(),
            invoiceDisplayCurrency: invoiceDisplayCurrency,
            quantity: totals ? totals.quantity : 0,
            grossAmount: totals ? totals.subtotal : 0,
            discountMode: invoiceDiscountMode,
            discountValue: invoiceDiscountMode ? number(discountInput) || 0 : 0,
            discountCurrencyMode: invoiceDiscountCurrencyMode,
            discountAmount: totals ? totals.discountAmount : 0,
            discountPending: Boolean(invoiceDiscountMode && discountValue === null),
            totalAmount: totals ? totals.totalAmount : 0,
            companyProfileAtSale: invoiceCompanyProfileForInvoice(editingInvoice && editingInvoice.companyProfileAtSale),
            exchangeRateAtSale: editingInvoice ? editingInvoice.exchangeRateAtSale : currency.exchangeRate,
            secondaryCurrencyNameAtSale: editingInvoice ? editingInvoice.secondaryCurrencyNameAtSale : secondaryCurrencyName(),
            secondaryCurrencyEnabledAtSale: editingInvoice
                ? editingInvoice.secondaryCurrencyEnabledAtSale
                : secondaryCurrencyEnabled()
        });
    }

    function renderInvoicePreview() {
        renderInvoiceDiscountSummary();
        var container = $('invoicePreviewContent');
        var revision = ++invoicePreviewRevision;
        if ($('invoiceDetailsModal').hidden) return Promise.resolve(false);
        if (!window.XMetalInvoiceRenderer || typeof window.XMetalInvoiceRenderer.render !== 'function') {
            setInvoiceError('أداة رسم الفاتورة غير متاحة.');
            container.innerHTML = '';
            return Promise.resolve(false);
        }
        container.innerHTML = '<p class="invoice-preview-empty">جارٍ تجهيز معاينة صورة الفاتورة…</p>';
        var previewData = invoicePreviewData();
        return window.XMetalInvoiceRenderer.render(previewData, 1, formatInvoicePrice, money).then(function (canvases) {
            if (revision !== invoicePreviewRevision || $('invoiceDetailsModal').hidden) return false;
            canvases.forEach(function (canvas, index) {
                canvas.className = 'invoice-preview-canvas';
                canvas.setAttribute('role', 'img');
                canvas.setAttribute('aria-label', 'معاينة صفحة الفاتورة ' + (index + 1));
            });
            container.replaceChildren.apply(container, canvases);
            return true;
        }).catch(function (error) {
            if (revision !== invoicePreviewRevision || $('invoiceDetailsModal').hidden) return false;
            console.error('Unable to render sales invoice preview:', error);
            setInvoiceError('تعذر إنشاء معاينة صورة الفاتورة.');
            container.innerHTML = '';
            return false;
        });
    }

    function openInvoiceSale(invoice) {
        editingInvoice = invoice || null;
        invoiceExpandedLines = Object.create(null);
        invoiceProductPriceModes = Object.create(null);
        invoiceDraftNumber = editingInvoice ? number(editingInvoice.invoiceNumber) : null;
        invoiceNumberReserved = Boolean(editingInvoice);
        invoiceDraftTimestamp = editingInvoice ? timestampValue(editingInvoice.timestamp) : Date.now();
        invoicePreviewRevision += 1;
        $('invoiceProductSearch').value = '';
        $('invoiceProductDropdown').hidden = true;
        $('invoiceProductDropdownToggle').setAttribute('aria-expanded', 'false');
        invoiceDisplayCurrency = normalizeInvoiceDisplayCurrency(
            editingInvoice && editingInvoice.invoiceDisplayCurrency || defaultInvoiceDisplayCurrency()
        );
        invoiceCurrencyMode = invoiceEntryCurrencyForDisplay(invoiceDisplayCurrency);
        var savedDiscountCurrencyMode = editingInvoice &&
            (editingInvoice.discountCurrencyMode || editingInvoice.discount && editingInvoice.discount.currencyMode);
        invoiceDiscountCurrencyMode = invoiceDisplayCurrency === 'both' && secondaryCurrencyEnabled() && savedDiscountCurrencyMode
            ? effectiveCurrencyMode(savedDiscountCurrencyMode)
            : invoiceCurrencyMode;
        invoiceDiscountMode = editingInvoice && (editingInvoice.discountMode === 'amount' || editingInvoice.discountMode === 'percentage')
            ? editingInvoice.discountMode
            : null;
        invoiceDraftLines = editingInvoice && Array.isArray(editingInvoice.invoiceItems)
            ? editingInvoice.invoiceItems.map(function (line) {
                return {
                    itemId: String(line.itemId),
                    itemName: line.itemName || '',
                    quantityInput: String(line.quantity),
                    priceInput: invoiceInputPrice(line.unitPrice, invoiceCurrencyMode),
                    priceCurrencyMode: invoiceCurrencyMode,
                    originalUnitPricePrimary: number(line.unitPrice),
                    priceEdited: false,
                    saleMode: line.saleMode === 'second' ? 'second' : 'base',
                    salePriceNameAtSale: line.saleMode === 'second'
                        ? line.salePriceNameAtSale || currency.secondSalePriceName
                        : null,
                    purchasePriceAtTime: helpers.finiteNumber(line.purchasePriceAtTime)
                };
            })
            : [];
        invoiceDiscountEdited = false;
        $('invoiceCustomerName').value = editingInvoice ? editingInvoice.customerName || '' : '';
        $('invoiceCustomerPhone').value = editingInvoice ? editingInvoice.customerPhone || '' : '';
        $('invoiceCustomerAddress').value = editingInvoice ? editingInvoice.customerAddress || '' : '';
        $('invoiceOrganizerName').value = invoiceOrganizerNameForInvoice(editingInvoice);
        $('invoiceNote').value = editingInvoice ? editingInvoice.invoiceNote || '' : '';
        setCurrencyAmountInput($('invoiceAmountDiscount'), editingInvoice && invoiceDiscountMode === 'amount'
            ? invoiceInputPrice(editingInvoice.discountAmount, invoiceDiscountCurrencyMode)
            : '');
        $('invoicePercentDiscount').value = editingInvoice && invoiceDiscountMode === 'percentage'
            ? String(editingInvoice.discountValue || '')
            : '';
        setInvoiceError('');
        $('invoiceSaleTitle').textContent = editingInvoice ? 'تعديل فاتورة مبيعات ' + formatInvoiceNumber(editingInvoice.invoiceNumber) : 'تجهيز فاتورة مبيعات';
        $('invoiceDetailsTitle').textContent = editingInvoice ? 'تعديل بيانات الفاتورة ' + formatInvoiceNumber(editingInvoice.invoiceNumber) : 'بيانات الزبون ومعاينة الفاتورة';
        var invoiceSaveButton = $('saveInvoiceButton');
        var invoiceSaveFooter = invoiceSaveButton.closest('.modal-save-footer');
        if (editingInvoice) {
            invoiceSaveButton.dataset.modalSave = '';
            invoiceSaveButton.dataset.modalSaveScope = 'invoiceDetailsModal';
            invoiceSaveButton.disabled = true;
        } else {
            delete invoiceSaveButton.dataset.modalSave;
            delete invoiceSaveButton.dataset.modalSaveScope;
            invoiceSaveButton.disabled = false;
            if (invoiceSaveFooter) {
                $('invoiceDetailsModal').querySelector('.invoice-details-actions').appendChild(invoiceSaveButton);
                $('invoiceDetailsModal').querySelector('.invoice-details-actions').classList.remove('has-detached-save');
                if (!invoiceSaveFooter.querySelector('[data-modal-save]')) invoiceSaveFooter.remove();
            }
        }
        invoiceSaveButton.querySelector('span').textContent = editingInvoice ? 'حفظ التعديل' : 'حفظ الفاتورة';
        updateInvoiceDiscountUi();
        renderInvoiceProductChoices();
        renderInvoiceLines();
        $('invoiceDetailsModal').hidden = true;
        openModal('invoiceSaleModal');
    }

    function invoiceCounterReference() {
        return userCollection('sales').doc('_meta_invoice_counter_' + SOURCE);
    }

    async function getInvoiceNumberCandidate() {
        if (!db) throw new Error('قاعدة البيانات غير متاحة؛ تعذر جلب رقم الفاتورة.');
        var snapshot = await invoiceCounterReference().get();
        var counterData = snapshot.exists ? snapshot.data() || {} : {};
        var currentCounter = snapshot.exists ? Number(counterData.invoiceCounter) : 0;
        if (!Number.isSafeInteger(currentCounter) || currentCounter < 0) throw new Error('عداد أرقام الفواتير غير صالح.');
        var candidate = currentCounter + 1;
        if (!Number.isSafeInteger(candidate)) throw new Error('وصل عداد أرقام الفواتير إلى الحد الأقصى.');
        return candidate;
    }

    function reserveInvoiceNumber() {
        if (!db) return Promise.reject(new Error('قاعدة البيانات غير متاحة؛ تعذر حجز رقم الفاتورة.'));
        var counterRef = invoiceCounterReference();
        return db.runTransaction(function (tx) {
            return tx.get(counterRef).then(function (snapshot) {
                var counterData = snapshot.exists ? snapshot.data() || {} : {};
                var currentCounter = snapshot.exists ? Number(counterData.invoiceCounter) : 0;
                if (!Number.isSafeInteger(currentCounter) || currentCounter < 0) throw new Error('عداد أرقام الفواتير غير صالح.');
                var invoiceNumber = currentCounter + 1;
                if (!Number.isSafeInteger(invoiceNumber)) throw new Error('وصل عداد أرقام الفواتير إلى الحد الأقصى.');
                tx.set(counterRef, {
                    saleId: counterRef.id,
                    type: 'invoice-counter',
                    source: SOURCE,
                    timestamp: 0,
                    invoiceCounter: invoiceNumber,
                    updatedAt: Date.now()
                }, { merge: true });
                return invoiceNumber;
            });
        });
    }

    async function continueInvoiceSetup() {
        var button = $('continueInvoiceSetup');
        if (button.disabled) return;
        var prepared = prepareInvoiceDraft({ requireCustomer: false, validateDiscount: false });
        if (prepared.error) {
            setInvoiceError(prepared.error);
            return;
        }
        setInvoiceError('');
        button.disabled = true;
        try {
            if (editingInvoice) invoiceDraftNumber = number(editingInvoice.invoiceNumber);
            else invoiceDraftNumber = await getInvoiceNumberCandidate();
            closeModal('invoiceSaleModal');
            openModal('invoiceDetailsModal');
            await renderInvoicePreview();
        } catch (error) {
            console.error('Unable to prepare sales invoice number:', error);
            setInvoiceError(error && error.message ? error.message : 'تعذر جلب رقم الفاتورة.');
        } finally {
            button.disabled = false;
        }
    }

    function backToInvoicePreparation() {
        setInvoiceError('');
        closeModal('invoiceDetailsModal');
        openModal('invoiceSaleModal');
    }

    async function openInvoicePreview() {
        var button = $('previewInvoiceButton');
        if (button.disabled) return;
        button.disabled = true;
        try {
            invoicePreviewExportInvoice = null;
            invoicePreviewReturnFocus = null;
            $('invoiceExportPreviewActions').hidden = true;
            $('invoicePreviewTitle').textContent = 'معاينة فاتورة المبيعات';
            if (!await renderInvoicePreview()) return;
            openModal('invoicePreviewModal');
            $('invoicePreviewModal').querySelector('.close-button').focus();
            $('invoiceDetailsModal').setAttribute('aria-hidden', 'true');
            $('invoiceDetailsModal').setAttribute('inert', '');
        } finally {
            button.disabled = false;
        }
    }

    async function openSalesInvoicePreview(invoice, sourceButton) {
        if (!invoice || invoice.type !== 'invoice') {
            notify('تعذر فتح معاينة فاتورة المبيعات.');
            return false;
        }
        var renderer = window.XMetalInvoiceRenderer;
        if (!renderer || typeof renderer.render !== 'function') {
            notify('أداة رسم الفاتورة غير متاحة.');
            return false;
        }

        var revision = ++invoicePreviewRevision;
        var previewData = Object.assign({}, invoice, {
            companyProfileAtSale: invoiceCompanyProfileForInvoice(invoice.companyProfileAtSale),
            invoiceOrganizerName: invoiceOrganizerNameForInvoice(invoice)
        });
        var content = $('invoicePreviewContent');
        var confirmButton = $('confirmInvoiceExport');
        invoicePreviewExportInvoice = invoice;
        invoicePreviewReturnFocus = sourceButton;
        $('invoicePreviewTitle').textContent = 'معاينة الفاتورة ' + formatInvoiceNumber(invoice.invoiceNumber);
        $('invoiceExportPreviewActions').hidden = false;
        confirmButton.disabled = true;
        content.innerHTML = '<p class="invoice-preview-loading">جارٍ تجهيز صور الفاتورة...</p>';
        openModal('invoicePreviewModal');
        $('invoicePreviewModal').querySelector('.close-button').focus();

        try {
            var canvases = await renderer.render(previewData, 1, formatInvoicePrice, money);
            if (revision !== invoicePreviewRevision || $('invoicePreviewModal').hidden) return false;
            if (!Array.isArray(canvases) || !canvases.length) throw new Error('لم يتم إنشاء صفحات لمعاينة الفاتورة.');
            canvases.forEach(function (canvas, index) {
                canvas.classList.add('invoice-preview-canvas');
                canvas.setAttribute('role', 'img');
                canvas.setAttribute('aria-label', 'معاينة صفحة الفاتورة ' + (index + 1));
            });
            content.replaceChildren.apply(content, canvases);
            confirmButton.disabled = false;
            return true;
        } catch (error) {
            if (revision !== invoicePreviewRevision || $('invoicePreviewModal').hidden) return false;
            console.error('Unable to render sales invoice preview:', error);
            notify('تعذر تجهيز معاينة صورة الفاتورة.');
            closeModal('invoicePreviewModal');
            return false;
        }
    }

    function addInvoiceProduct(itemId) {
        var item = items.find(function (entry) { return String(entry.id) === String(itemId); });
        if (!item) return;
        var stock = number(item.quantity) || 0;
        var oldLine = invoiceOriginalLine(itemId);
        var available = stock + (oldLine ? number(oldLine.quantity) || 0 : 0);
        if (available <= 0) {
            setInvoiceError('لا يمكن إضافة منتج غير متوفر في المخزون.');
            renderInvoiceProductChoices();
            return;
        }
        var line = invoiceDraftLines.find(function (entry) { return String(entry.itemId) === String(item.id); });
        if (line) {
            var currentQuantity = number(line.quantityInput);
            if (currentQuantity === null || currentQuantity >= available - 0.000001) {
                renderInvoiceProductChoices();
                return;
            }
            line.quantityInput = String(Number(Math.min(available, currentQuantity + 1).toFixed(2)));
            invoiceExpandedLines[String(item.id)] = false;
        } else {
            var saleMode = invoiceProductSaleMode(item.id);
            var originalPrice = oldLine ? number(oldLine.unitPrice) || 0 : invoiceProductSalePrice(item, saleMode);
            var quantity = oldLine
                ? Math.min(number(oldLine.quantity) || 0, available)
                : Math.min(1, available);
            line = {
                itemId: String(item.id),
                itemName: item.name || 'منتج',
                quantityInput: String(Number(quantity.toFixed(2))),
                priceInput: invoiceInputPrice(originalPrice, invoiceCurrencyMode),
                priceCurrencyMode: invoiceCurrencyMode,
                originalUnitPricePrimary: originalPrice,
                priceEdited: false,
                saleMode: oldLine && oldLine.saleMode === 'second' ? 'second' : saleMode,
                salePriceNameAtSale: oldLine && oldLine.saleMode === 'second'
                    ? oldLine.salePriceNameAtSale || currency.secondSalePriceName
                    : saleMode === 'second' ? currency.secondSalePriceName : null,
                purchasePriceAtTime: helpers.finiteNumber(oldLine ? oldLine.purchasePriceAtTime : item.purchasePrice)
            };
            invoiceDraftLines.push(line);
            invoiceExpandedLines[String(item.id)] = false;
        }
        setInvoiceError('');
        updateInvoiceProductDropdownToggle();
        renderInvoiceProductChoices();
        renderInvoiceLines();
    }

    function prepareInvoiceDraft(options) {
        options = options || {};
        var requireCustomer = options.requireCustomer !== false;
        var validateDiscount = options.validateDiscount !== false;
        var customerName = $('invoiceCustomerName').value.trim();
        if (requireCustomer && !customerName) return { error: 'أدخل اسم الزبون.' };
        if (!invoiceDraftLines.length) return { error: 'أضف منتجًا واحدًا على الأقل إلى الفاتورة.' };
        if (refreshInvoiceLineValidation()) {
            return { error: 'هناك أخطاء، راجع البيانات المدخلة في البطاقات الحمراء.' };
        }
        var lines = [];
        var seen = Object.create(null);
        for (var i = 0; i < invoiceDraftLines.length; i++) {
            var draftLine = invoiceDraftLines[i];
            var itemId = String(draftLine.itemId);
            if (seen[itemId]) return { error: 'لا يمكن إضافة المنتج نفسه أكثر من مرة.' };
            seen[itemId] = true;
            var item = items.find(function (entry) { return String(entry.id) === itemId; });
            if (!item) return { error: 'تعذر العثور على أحد المنتجات. أغلق النافذة وحاول مجددًا.' };
            var quantity = number(draftLine.quantityInput);
            var enteredPrice = number(draftLine.priceInput);
            if (quantity === null || quantity <= 0 || Math.abs(quantity - Number(quantity.toFixed(2))) > 0.000001) {
                return { error: 'أدخل كمية صحيحة لا تقل عن 0.01 وبحد أقصى منزلتين عشريتين لكل منتج.' };
            }
            if (enteredPrice === null || enteredPrice < 0) return { error: 'أدخل سعرًا صحيحًا لكل منتج.' };
            var unitPrice = invoiceDraftUnitPricePrimary(draftLine);
            if (unitPrice === null || !Number.isFinite(unitPrice)) return { error: 'تعذر تحويل سعر أحد المنتجات إلى العملة الأساسية.' };
            var oldLine = invoiceOriginalLine(itemId);
            var available = (number(item.quantity) || 0) + (oldLine ? number(oldLine.quantity) || 0 : 0);
            if (quantity > available + 0.000001) {
                return { error: 'الكمية المطلوبة من "' + (item.name || 'المنتج') + '" أكبر من المتاح (' + money(available) + ').' };
            }
            lines.push({
                itemId: itemId,
                itemName: item.name || draftLine.itemName || 'منتج',
                quantity: quantity,
                unitPrice: Number(unitPrice.toFixed(10)),
                saleMode: draftLine.saleMode === 'second' ? 'second' : 'base',
                salePriceNameAtSale: draftLine.saleMode === 'second'
                    ? draftLine.salePriceNameAtSale || currency.secondSalePriceName
                    : null,
                purchasePriceAtTime: helpers.finiteNumber(oldLine
                    ? oldLine.purchasePriceAtTime
                    : draftLine.purchasePriceAtTime)
            });
        }
        var preparedDiscountMode = validateDiscount ? invoiceDiscountMode : null;
        var discountValue = validateDiscount ? currentInvoiceDiscountValue() : 0;
        if (validateDiscount && invoiceDiscountMode && (discountValue === null || discountValue <= 0)) {
            return { error: 'أدخل قيمة خصم أكبر من صفر، أو اختر بدون خصم.' };
        }
        if (validateDiscount && invoiceDiscountMode === 'percentage' && discountValue > 100) return { error: 'لا يمكن أن تتجاوز نسبة الخصم 100٪.' };
        var totals = helpers.calculateInvoiceTotals(lines, preparedDiscountMode, discountValue || 0);
        if (validateDiscount && invoiceDiscountMode === 'amount' && discountValue > totals.subtotal) return { error: 'قيمة الخصم أكبر من إجمالي الفاتورة.' };
        return {
            customerName: customerName,
            customerPhone: $('invoiceCustomerPhone').value.trim(),
            customerAddress: $('invoiceCustomerAddress').value.trim(),
            invoiceOrganizerName: $('invoiceOrganizerName').value.trim(),
            invoiceNote: $('invoiceNote').value.trim(),
            invoiceItems: lines,
            discountMode: preparedDiscountMode,
            discountValue: preparedDiscountMode ? Number((number(preparedDiscountMode === 'amount' ? $('invoiceAmountDiscount').value : $('invoicePercentDiscount').value) || 0).toFixed(2)) : 0,
            discountAmount: totals.discountAmount,
            discountCurrencyMode: invoiceDiscountCurrencyMode,
            totals: totals
        };
    }

    function saveInvoiceTransaction(invoice) {
        var invoiceRef = userCollection('sales').doc(invoice.saleId);
        var invoiceDetailRef = userCollection('sales').doc('_detail_' + invoice.saleId);
        var statsRef = userCollection('stats').doc('totals');
        var isEdit = Boolean(editingInvoice);
        return db.runTransaction(function (tx) {
            return Promise.all([
                tx.get(invoiceRef),
                isEdit ? tx.get(invoiceDetailRef) : tx.get(invoiceCounterReference())
            ]).then(function (initialSnapshots) {
                var invoiceSnapshot = initialSnapshots[0];
                var secondarySnapshot = initialSnapshots[1];
                if (isEdit && !invoiceSnapshot.exists) throw new Error('الفاتورة غير موجودة؛ أعد تحميل السجل وحاول مجددًا.');
                if (!isEdit && invoiceSnapshot.exists) throw new Error('تعذر إنشاء رقم فاتورة فريد؛ حاول مجددًا.');
                var currentInvoice = null;
                if (isEdit) {
                    currentInvoice = Object.assign({}, invoiceSnapshot.data() || {});
                    if (secondarySnapshot && secondarySnapshot.exists) {
                        var currentDetails = secondarySnapshot.data() || {};
                        currentInvoice.invoiceItems = Array.isArray(currentDetails.invoiceItems) ? currentDetails.invoiceItems : currentInvoice.invoiceItems;
                        currentInvoice.invoiceNote = currentDetails.invoiceNote || currentInvoice.invoiceNote || '';
                        currentInvoice.companyProfileAtSale = currentDetails.companyProfileAtSale || currentInvoice.companyProfileAtSale || null;
                    }
                }
                if (isEdit && (!currentInvoice || currentInvoice.source !== SOURCE || currentInvoice.type !== 'invoice')) {
                    throw new Error('سجل الفاتورة غير صالح أو لا يتبع هذا التطبيق.');
                }
                if (isEdit && currentInvoice.status === 'cancelled') throw new Error('الفاتورة ملغاة ولا يمكن تعديلها.');
                var previousLines = currentInvoice && Array.isArray(currentInvoice.invoiceItems) ? currentInvoice.invoiceItems : [];
                var deltas = helpers.invoiceStockDeltas(previousLines, invoice.invoiceItems);
                var itemIds = Array.from(new Set(previousLines.concat(invoice.invoiceItems).map(function (line) {
                    return line && line.itemId !== undefined && line.itemId !== null ? String(line.itemId) : '';
                }).filter(Boolean)));
                var itemRefs = itemIds.map(function (itemId) { return userCollection('items').doc(itemId); });
                return Promise.all(itemRefs.map(function (ref) { return tx.get(ref); })).then(function (itemSnapshots) {
                    var now = Date.now();
                    var stockUpdates = {};
                    var itemDataById = {};
                    var inventoryMovements = [];
                    itemSnapshots.forEach(function (itemSnapshot, index) {
                        var itemId = itemIds[index];
                        if (!itemSnapshot.exists) throw new Error('أحد منتجات الفاتورة لم يعد موجودًا في المخزون.');
                        var itemData = itemSnapshot.data();
                        var currentQuantity = number(itemData.quantity) || 0;
                        var nextQuantity = Number((currentQuantity + (deltas[itemId] || 0)).toFixed(6));
                        if (nextQuantity < -0.000001) {
                            throw new Error('المخزون غير كافٍ لتعديل كمية "' + (itemData.name || 'المنتج') + '".');
                        }
                        if (nextQuantity < 0) nextQuantity = 0;
                        if (deltas[itemId]) tx.update(itemRefs[index], { quantity: nextQuantity, updatedAt: now });
                        if (deltas[itemId]) inventoryMovements.push({
                            itemId: itemId,
                            itemName: itemData.name || 'منتج',
                            quantityChanged: deltas[itemId],
                            stockBefore: currentQuantity,
                            stockAfter: nextQuantity
                        });
                        stockUpdates[itemId] = Object.assign({ id: itemId }, itemData, { quantity: nextQuantity });
                        itemDataById[itemId] = itemData;
                    });
                    var previousLinesById = Object.create(null);
                    previousLines.forEach(function (line) { previousLinesById[String(line.itemId)] = line; });
                    var invoiceLines = invoice.invoiceItems.map(function (line) {
                        var oldLine = previousLinesById[String(line.itemId)];
                        var itemData = itemDataById[String(line.itemId)];
                        var purchasePriceAtTime = helpers.finiteNumber(oldLine
                            ? oldLine.purchasePriceAtTime
                            : itemData.purchasePrice);
                        return Object.assign({}, line, { purchasePriceAtTime: purchasePriceAtTime });
                    });
                    var discountBasis = invoice.discountMode === 'amount'
                        ? number(invoice.discountAmount) || 0
                        : number(invoice.discountValue) || 0;
                    var totals = helpers.calculateInvoiceTotals(invoiceLines, invoice.discountMode, discountBasis);
                    var invoiceNumber;
                    if (isEdit) {
                        invoiceNumber = Number(currentInvoice.invoiceNumber);
                        if (!Number.isSafeInteger(invoiceNumber) || invoiceNumber < 1) throw new Error('رقم الفاتورة المسجل غير صالح.');
                    } else {
                        var counterData = secondarySnapshot && secondarySnapshot.exists ? secondarySnapshot.data() : {};
                        var currentCounter = secondarySnapshot && secondarySnapshot.exists ? Number(counterData.invoiceCounter) : 0;
                        if (!Number.isSafeInteger(currentCounter) || currentCounter < 0) throw new Error('عداد أرقام الفواتير غير صالح.');
                        invoiceNumber = Number(invoice.invoiceNumber);
                        if (!Number.isSafeInteger(invoiceNumber) || invoiceNumber < 1 || invoiceNumber > currentCounter) {
                            throw new Error('رقم الفاتورة غير محجوز؛ أعد المحاولة.');
                        }
                    }
                    var savedInvoice = stripLegacySaleIdentity(Object.assign({}, currentInvoice || {}, invoice, {
                        invoiceNumber: invoiceNumber,
                        saleNumber: formatSerialNumber('Invoice', invoiceNumber),
                        invoiceTitle: 'فاتورة مبيعات ' + formatInvoiceNumber(invoiceNumber),
                        itemName: 'فاتورة مبيعات ' + formatInvoiceNumber(invoiceNumber),
                        invoiceItems: invoiceLines,
                        quantity: totals.quantity,
                        grossAmount: totals.subtotal,
                        discountAmount: totals.discountAmount,
                        discount: invoice.discountMode ? {
                            mode: invoice.discountMode,
                            value: invoice.discountValue,
                            amount: totals.discountAmount,
                            currencyMode: invoice.discountCurrencyMode
                        } : null,
                        totalAmount: totals.totalAmount,
                        profit: totals.profit,
                        updatedAt: now,
                        dailyProfitDayKey: currentInvoice && currentInvoice.dailyProfitDayKey || invoice.dailyProfitDayKey || null,
                        dailyProfitApplied: currentInvoice && currentInvoice.dailyProfitApplied || invoice.dailyProfitApplied || null,
                        dailyProfitSummaryOwnerUid: currentInvoice && currentInvoice.dailyProfitSummaryOwnerUid || invoice.dailyProfitSummaryOwnerUid || null
                    }));
                    savedInvoice.productCount = invoiceLines.length;
                    savedInvoice.totalQuantity = totals.quantity;
                    var previousProfit = currentInvoice ? number(currentInvoice.profit) || 0 : 0;
                    var profitDifference = Number((savedInvoice.profit - previousProfit).toFixed(10));
                    var invoiceSummary = saleHistorySummary(savedInvoice);
                    invoiceSummary.invoiceDetailsAvailable = true;
                    tx.set(invoiceRef, sanitizeFirestoreData(invoiceSummary));
                    tx.set(invoiceDetailRef, sanitizeFirestoreData({
                        recordType: 'detail',
                        summaryId: invoiceRef.id,
                        invoiceItems: invoiceLines,
                        invoiceNote: savedInvoice.invoiceNote || '',
                        companyProfileAtSale: savedInvoice.companyProfileAtSale || null
                    }));
                    tx.set(statsRef, {
                        allTimeProfit: databaseFieldValue.increment(profitDifference),
                        updatedAt: now
                    }, { merge: true });
                    return { invoice: savedInvoice, stockUpdates: stockUpdates, inventoryMovements: inventoryMovements };
                });
            });
        });
    }

    function applyInvoiceStockLocally(stockUpdates) {
        Object.keys(stockUpdates || {}).forEach(function (itemId) {
            var updatedItem = stockUpdates[itemId];
            var index = items.findIndex(function (item) { return String(item.id) === String(itemId); });
            if (index >= 0) items[index] = Object.assign({}, items[index], updatedItem);
            else items.push(updatedItem);
        });
    }

    function invoiceBelowCostSaleCount(prepared) {
        var subtotal = Number(prepared.totals.subtotal) || 0;
        var discountAmount = Number(prepared.totals.discountAmount) || 0;
        var retainedPriceRatio = subtotal > 0 ? Math.max(0, 1 - discountAmount / subtotal) : 1;
        return prepared.invoiceItems.filter(function (line) {
            var unitPrice = number(line.unitPrice);
            var purchasePrice = helpers.finiteNumber(line.purchasePriceAtTime);
            return unitPrice !== null && purchasePrice !== null &&
                unitPrice * retainedPriceRatio < purchasePrice - 0.000001;
        }).length;
    }

    async function submitInvoice(event) {
        if (event) event.preventDefault();
        var button = $('saveInvoiceButton');
        if (button.dataset.belowCostWarningPending === 'true') return;
        var prepared = prepareInvoiceDraft({ requireCustomer: true, validateDiscount: true });
        if (prepared.error) {
            setInvoiceError(prepared.error);
            return;
        }
        if (!db) {
            setInvoiceError('قاعدة البيانات غير متاحة؛ تعذر حفظ الفاتورة.');
            return;
        }
        var belowCostSaleCount = invoiceBelowCostSaleCount(prepared);
        if (belowCostSaleCount > 0) {
            button.dataset.belowCostWarningPending = 'true';
            var confirmedBelowCost;
            var belowCostSaleMessage;
            if (belowCostSaleCount === 1) {
                belowCostSaleMessage = prepared.discountMode
                    ? 'يوجد منتج في الفاتورة سيباع بأقل من سعر شرائه بعد احتساب الخصم. هل تريد حفظ الفاتورة على أي حال؟'
                    : 'يوجد منتج في الفاتورة سيباع بأقل من سعر شرائه. هل تريد حفظ الفاتورة على أي حال؟';
            } else {
                belowCostSaleMessage = prepared.discountMode
                    ? 'يوجد منتجات في الفاتورة ستباع بأقل من سعر شرائها بعد احتساب الخصم. هل تريد حفظ الفاتورة على أي حال؟'
                    : 'يوجد منتجات في الفاتورة ستباع بأقل من سعر شرائها. هل تريد حفظ الفاتورة على أي حال؟';
            }
            try {
                confirmedBelowCost = await confirmBelowCostSale(belowCostSaleMessage);
            } finally {
                button.dataset.belowCostWarningPending = 'false';
            }
            if (!confirmedBelowCost) {
                button.focus();
                return;
            }
        }
        var previousInvoice = editingInvoice;
        var secondaryPriceEdited = invoiceDraftLines.some(function (line) {
            return line.priceEdited && effectiveCurrencyMode(line.priceCurrencyMode || invoiceCurrencyMode) === 'secondary';
        });
        var secondaryDiscountEdited = invoiceDiscountEdited &&
            invoiceDiscountMode === 'amount' &&
            effectiveCurrencyMode(invoiceDiscountCurrencyMode) === 'secondary';
        var secondaryInputEdited = secondaryPriceEdited || secondaryDiscountEdited;
        var invoice = stripLegacySaleIdentity(Object.assign({}, previousInvoice || {}, {
            saleId: previousInvoice ? previousInvoice.saleId : makeMobileSaleId(),
            type: 'invoice',
            invoiceItems: prepared.invoiceItems,
            customerName: prepared.customerName,
            customerPhone: prepared.customerPhone,
            customerAddress: prepared.customerAddress,
            invoiceOrganizerName: prepared.invoiceOrganizerName,
            invoiceNote: $('invoiceNote').value.trim(),
            quantity: prepared.totals.quantity,
            unitPrice: null,
            grossAmount: prepared.totals.subtotal,
            discountMode: prepared.discountMode,
            discountValue: prepared.discountValue,
            discountAmount: prepared.discountAmount,
            discountCurrencyMode: prepared.discountCurrencyMode,
            discount: prepared.discountMode ? {
                mode: prepared.discountMode,
                value: prepared.discountValue,
                amount: prepared.discountAmount,
                currencyMode: prepared.discountCurrencyMode
            } : null,
            totalAmount: prepared.totals.totalAmount,
            profit: prepared.totals.profit,
            invoiceNumber: previousInvoice ? previousInvoice.invoiceNumber : invoiceDraftNumber,
            timestamp: previousInvoice ? previousInvoice.timestamp : invoiceDraftTimestamp || Date.now(),
            companyProfileAtSale: invoiceCompanyProfileForInvoice(previousInvoice && previousInvoice.companyProfileAtSale),
            saleCurrency: invoiceCurrencyMode,
            invoiceDisplayCurrency: invoiceDisplayCurrency,
            exchangeRateAtSale: previousInvoice && !secondaryInputEdited
                ? previousInvoice.exchangeRateAtSale
                : secondaryCurrencyEnabled() ? currency.exchangeRate : null,
            secondaryCurrencyNameAtSale: previousInvoice && !secondaryInputEdited
                ? previousInvoice.secondaryCurrencyNameAtSale || secondaryCurrencyName()
                : secondaryCurrencyEnabled() ? secondaryCurrencyName() : null,
            secondaryCurrencyEnabledAtSale: previousInvoice && !secondaryInputEdited
                ? previousInvoice.secondaryCurrencyEnabledAtSale
                : secondaryCurrencyEnabled(),
            source: SOURCE
        }));
        button.disabled = true;
        button.dataset.saving = 'true';
        var saved = false;
        setInvoiceError('');
        try {
            if (!previousInvoice) {
                if (!invoiceNumberReserved) {
                    invoiceDraftNumber = await reserveInvoiceNumber();
                    invoiceNumberReserved = true;
                }
                invoice.invoiceNumber = invoiceDraftNumber;
                if (!await renderInvoicePreview()) throw new Error('تعذر تجهيز معاينة صورة الفاتورة.');
            }
            var result = await saveInvoiceTransaction(invoice);
            applyInvoiceStockLocally(result.stockUpdates);
            if (previousInvoice) replaceSaleLocally(result.invoice);
            else upsertSaleLocally(result.invoice);
            saveCache();
            var summaryFailed = false;
            try { await synchronizeDailyProfitSummary(result.invoice.saleId, previousInvoice); }
            catch (summaryError) { summaryFailed = true; console.error('Invoice saved but daily-profit summary failed:', summaryError); }
            var activityFailed = false;
            activityFailed = !await logMobileActivity(previousInvoice ? 'update' : 'sell', result.invoice, previousInvoice, result.inventoryMovements);
            saved = true;
            closeModal('invoiceDetailsModal');
            renderProducts();
            renderHistory();
            notify('تم حفظ فاتورة مبيعات ' + formatInvoiceNumber(result.invoice.invoiceNumber) + (activityFailed ? '، لكن تعذر تسجيل النشاط.' : '') + (summaryFailed ? ' يلزم التحقق من ملخص الأرباح.' : ''));
        } catch (error) {
            console.error('Unable to save sales invoice:', error);
            setInvoiceError(error && error.message
                ? error.message
                : 'تعذر حفظ الفاتورة؛ لم يتم اعتماد أي تغيير على المخزون.');
        } finally {
            button.dataset.saving = 'false';
            button.disabled = saved;
        }
    }

    function salesHistoryQuery(lastDocument) {
        var query = userCollection('sales').where('timestamp', '>', 0).orderBy('timestamp', 'desc').limit(SALES_PAGE_SIZE);
        return lastDocument ? query.startAfter(lastDocument) : query;
    }

    function saleHistoryRecordIsVisible(sale) {
        return Boolean(sale && sale.source === SOURCE && sale.type !== 'invoice-counter' &&
            sale.type !== 'sale-counter' && sale.type !== 'operation-counter' && sale.status !== 'cancelled');
    }

    async function migrateLegacySalesInvoiceDetails(documents) {
        var legacyInvoices = documents.filter(function (document) {
            var data = document.data() || {};
            return data.type === 'invoice' && Array.isArray(data.invoiceItems);
        });
        if (!legacyInvoices.length) return;
        var batch = db.batch();
        legacyInvoices.forEach(function (document) {
            var invoice = document.data() || {};
            var lines = invoice.invoiceItems;
            var totalQuantity = lines.reduce(function (total, line) {
                return total + (Number(line && line.quantity) || 0);
            }, 0);
            cacheSalesInvoiceDetails(document.id, invoice);
            batch.set(userCollection('sales').doc('_detail_' + document.id), {
                recordType: 'detail',
                summaryId: document.id,
                invoiceItems: lines,
                invoiceNote: invoice.invoiceNote || '',
                companyProfileAtSale: invoice.companyProfileAtSale || null
            });
            batch.update(document.ref, {
                invoiceItems: databaseFieldValue.delete(),
                invoiceNote: databaseFieldValue.delete(),
                companyProfileAtSale: databaseFieldValue.delete(),
                productCount: lines.length,
                totalQuantity: totalQuantity,
                invoiceDetailsAvailable: true
            });
        });
        await batch.commit();
    }

    async function loadSalesInvoiceDetails(saleId, summary) {
        var canReadFromServer = !isGuestTrialUser() && navigator.onLine && !offlineReadOnlyMode;
        if (salesInvoiceDetailsCache[saleId] && !canReadFromServer) {
            return Object.assign({}, summary || {}, salesInvoiceDetailsCache[saleId]);
        }
        var detailReference = userCollection('sales').doc('_detail_' + saleId);
        var detailSnapshot = isGuestTrialUser()
            ? await detailReference.get()
            : await detailReference.get({ source: canReadFromServer ? 'server' : 'cache' });
        if (detailSnapshot.exists) {
            var detailData = detailSnapshot.data() || {};
            var details = {
                invoiceItems: Array.isArray(detailData.invoiceItems) ? detailData.invoiceItems : [],
                invoiceNote: detailData.invoiceNote || '',
                companyProfileAtSale: detailData.companyProfileAtSale || null
            };
            cacheSalesInvoiceDetails(saleId, details);
            saveCache();
            return Object.assign({}, summary || {}, details);
        }
        if (summary && Array.isArray(summary.invoiceItems)) {
            var legacySummary = Object.assign({}, summary, { saleId: saleId });
            cacheSalesInvoiceDetails(saleId, legacySummary);
            await migrateLegacySalesInvoiceDetails([{
                id: saleId,
                ref: userCollection('sales').doc(saleId),
                data: function () { return legacySummary; }
            }]);
            saveCache();
            return legacySummary;
        }
        var legacySnapshot = await userCollection('sales').doc(saleId).get();
        if (!legacySnapshot.exists) throw new Error('لم تعد تفاصيل الفاتورة موجودة.');
        var legacyInvoice = Object.assign({ saleId: saleId }, legacySnapshot.data() || {});
        if (!Array.isArray(legacyInvoice.invoiceItems)) throw new Error('تفاصيل الفاتورة غير متاحة.');
        cacheSalesInvoiceDetails(saleId, legacyInvoice);
        await migrateLegacySalesInvoiceDetails([legacySnapshot]);
        saveCache();
        return Object.assign({}, summary || {}, legacyInvoice);
    }

    async function loadSalesHistory(reset) {
        if (salesHistoryLoading) return;
        if (!reset && salesHistoryStale) reset = true;
        var user = auth && auth.currentUser;
        var container = $('salesHistory');
        var status = $('salesHistoryFeedback');
        if (!user || !user.uid) {
            status.textContent = 'تعذر تحديد المستخدم الحالي.';
            return;
        }
        if (!isGuestTrialUser() && (!navigator.onLine || offlineReadOnlyMode)) {
            salesHistoryLoaded = true;
            salesHistoryOffline = true;
            salesHistoryHasMore = false;
            status.textContent = sales.length ? 'يعرض آخر السجلات المحفوظة على هذا الجهاز دون اتصال.' : 'لا توجد سجلات محفوظة للعرض دون اتصال.';
            renderHistory();
            return;
        }
        salesHistoryLoading = true;
        status.textContent = reset ? 'جارٍ تحميل آخر المبيعات...' : 'جارٍ تحميل المزيد...';
        var moreButton = $('loadMoreSales');
        if (moreButton) moreButton.disabled = true;
        if (reset) {
            salesHistoryLastDoc = null;
            salesHistoryHasMore = false;
            salesHistoryStale = false;
        }
        try {
            var cursor = reset ? null : salesHistoryLastDoc;
            var pageRecords = [];
            var loadedDayKeys = Object.create(null);
            var loadedDayCount = 0;
            var reachedEnd = false;
            while (!reachedEnd) {
                var query = salesHistoryQuery(cursor);
                var snapshot = isGuestTrialUser() ? await query.get() : await query.get({ source: 'server' });
                if (!snapshot.docs.length) {
                    reachedEnd = true;
                    break;
                }
                var scannedDocuments = [];
                var foundNextDay = false;
                for (var index = 0; index < snapshot.docs.length; index += 1) {
                    var document = snapshot.docs[index];
                    var saleData = Object.assign({ saleId: document.id }, document.data() || {});
                    if (saleHistoryRecordIsVisible(saleData)) {
                        var saleDay = dayKey(saleData.timestamp);
                        if (!Object.prototype.hasOwnProperty.call(loadedDayKeys, saleDay)) {
                            if (loadedDayCount >= SALES_DAYS_PER_BATCH) {
                                foundNextDay = true;
                                break;
                            }
                            loadedDayKeys[saleDay] = true;
                            loadedDayCount += 1;
                        }
                        pageRecords.push(saleData);
                    }
                    scannedDocuments.push(document);
                    cursor = document;
                }
                if (!foundNextDay && snapshot.docs.length < SALES_PAGE_SIZE) reachedEnd = true;
                await migrateLegacySalesInvoiceDetails(scannedDocuments);
                if (foundNextDay) break;
            }
            salesHistoryLastDoc = cursor;
            salesHistoryHasMore = !reachedEnd;
            salesHistoryLoaded = true;
            salesHistoryOffline = false;
            salesHistoryStale = false;
            sales = reset ? pageRecords.map(saleHistorySummary) : uniqueSales(sales.concat(pageRecords.map(saleHistorySummary)));
            status.textContent = sales.length ? '' : 'لا توجد عمليات بيع مسجلة بعد.';
            saveCache();
            renderHistory();
        } catch (error) {
            console.error('Unable to load sales history:', error);
            if (reset) salesHistoryStale = true;
            status.textContent = 'تعذر تحميل سجل المبيعات؛ تحقق من الاتصال وحاول مجددًا.';
            if (!salesHistoryLoaded) container.innerHTML = '<div class="empty-state">تعذر تحميل سجل المبيعات.</div>';
        } finally {
            salesHistoryLoading = false;
            var currentMoreButton = $('loadMoreSales');
            if (currentMoreButton) currentMoreButton.disabled = false;
        }
    }

    function inventoryReportForSale(sale) {
        var timestamp = timestampValue(sale && sale.timestamp);
        if (!Number.isFinite(timestamp) || timestamp <= 0) return null;
        var report = inventoryMonthReports[inventoryMonthKey(new Date(timestamp))];
        return report && (report.status === 'loaded' || report.status === 'loading') ? report : null;
    }

    function syncInventoryDashboardSale(sale) {
        syncInventoryDashboardSales([sale]);
    }

    function syncInventoryDashboardSummary(summary) {
        if (!summary || !summary.businessDate) return;
        var monthKey = summary.businessDate.slice(0, 7);
        var report = inventoryMonthReports[monthKey];
        if (!report || (report.status !== 'loaded' && report.status !== 'loading')) return;
        report.dailySummaries = Array.isArray(report.dailySummaries) ? report.dailySummaries : [];
        var index = report.dailySummaries.findIndex(function (entry) { return entry.businessDate === summary.businessDate; });
        if (index < 0) report.dailySummaries.push(summary);
        else report.dailySummaries[index] = summary;
        if (!$('inventoryDashboardModal').hidden) renderInventoryDashboard();
    }

    function syncInventoryDashboardSales(salesToSync) {
        var changed = false;
        (Array.isArray(salesToSync) ? salesToSync : []).forEach(function (sale) {
            if (!sale || !sale.saleId) return;
            var found = false;
            Object.keys(inventoryMonthReports).forEach(function (monthKey) {
                var report = inventoryMonthReports[monthKey];
                if (report.status !== 'loaded' && report.status !== 'loading') return;
                var index = report.sales.findIndex(function (entry) { return entry.saleId === sale.saleId; });
                if (index < 0) return;
                report.sales[index] = Object.assign({}, report.sales[index], sale);
                found = true;
                changed = true;
            });
            var targetReport = inventoryReportForSale(sale);
            if (targetReport && !found) {
                targetReport.sales = uniqueSales(targetReport.sales.concat([sale]));
                changed = true;
            }
        });
        if (changed && !$('inventoryDashboardModal').hidden) renderInventoryDashboard();
    }

    function inventoryWeekStart(dateValue) {
        var parts = systemDateParts(dateValue);
        var start = systemDateAtMidnight(parts.year, parts.month, parts.day);
        start.setUTCDate(start.getUTCDate() - ((parts.weekday + 1) % 7));
        return start;
    }

    function inventoryMonthKey(dateValue) {
        var parts = systemDateParts(dateValue);
        return String(parts.year).padStart(4, '0') + '-' + String(parts.month + 1).padStart(2, '0');
    }

    function inventoryMonthLabel(dateValue) {
        return new Intl.DateTimeFormat('ar-SA-u-ca-gregory-nu-latn', { month: 'long', year: 'numeric', timeZone: SYSTEM_TIME_ZONE }).format(dateValue);
    }

    function inventoryMonthRange(monthKey) {
        var parts = monthKey.split('-');
        var start = systemDateAtMidnight(Number(parts[0]), Number(parts[1]) - 1, 1);
        return { start: start, end: systemDateAtMidnight(Number(parts[0]), Number(parts[1]), 1) };
    }

    function inventoryProfitLabel(primaryAmount, secondaryAmount, missingProfitCount, missingRateCount) {
        if (missingProfitCount) return 'غير مكتمل — ربح غير مسجل لبعض العمليات';
        if (shouldShowMissingRateNotice() && missingRateCount) {
            return price(primaryAmount) + ' $ / التحويل الثانوي غير مكتمل لـ ' +
                money(missingRateCount) + ' عملية لعدم وجود سعر صرف تاريخي محفوظ';
        }
        return formatCurrencyAmounts(primaryAmount, secondaryAmount, secondaryCurrencyName());
    }

    function inventoryPeriodTotals(dailySummaries, startTime, endTime) {
        return dailySummaries.reduce(function (totals, summary) {
            var dayStart = businessDateStart(summary.businessDate);
            if (dayStart === null) return totals;
            if (dayStart < startTime || dayStart >= endTime) return totals;
            totals.primary += Number(summary.profitPrimary) || 0;
            totals.secondary += Number(summary.profitSecondary) || 0;
            totals.saleCount += Number(summary.saleCount) || 0;
            totals.missingProfitCount += Number(summary.missingProfitCount) || 0;
            totals.missingProfitRateCount += Number(summary.missingProfitRateCount) || 0;
            totals.needsReconciliation = totals.needsReconciliation || summary.needsReconciliation === true;
            return totals;
        }, { primary: 0, secondary: 0, saleCount: 0, missingProfitCount: 0, missingProfitRateCount: 0, needsReconciliation: false });
    }

    function businessDateStart(dateKey) {
        var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''));
        if (!match) return null;
        var year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
        if (month < 1 || month > 12 || day < 1 || day > 31) return null;
        return systemDateAtMidnight(year, month - 1, day).getTime();
    }

    function addDailyContribution(target, contribution) {
        return helpers.addDailyProfitContribution(target, contribution);
    }

    async function verifyDailyProfitSummaries() {
        var button = $('verifyDailyProfitSummaries');
        var repairButton = $('repairDailyProfitSummaries');
        var status = $('dailyProfitVerificationStatus');
        var user = auth && auth.currentUser ? auth.currentUser : null;
        if (!db || !user || !user.uid) {
            status.textContent = 'تعذر تحديد المستخدم الحالي للتحقق من ملخصات الأرباح.';
            return;
        }
        button.disabled = true;
        repairButton.hidden = true;
        status.textContent = 'جارٍ مقارنة المستندات اليومية بسجلات البيع المحفوظة...';
        try {
            var results = await Promise.all([
                userCollection('sales').where('source', '==', SOURCE).get(),
                userCollection('stats').where('ownerUid', '==', user.uid).get()
            ]);
            var saleDocs = results[0].docs.filter(function (doc) {
                var sale = doc.data();
                return sale && sale.source === SOURCE && sale.type !== 'invoice-counter' && timestampValue(sale.timestamp) > 0;
            });
            var saleDataById = Object.create(null);
            saleDocs.forEach(function (doc) {
                saleDataById[doc.id] = Object.assign({}, doc.data() || {});
            });
            var invoicesNeedingDetails = saleDocs.filter(function (doc) {
                var sale = saleDataById[doc.id];
                return sale.type === 'invoice' && sale.status !== 'cancelled' &&
                    helpers.profitForSale(sale) === null;
            });
            var invoiceDetails = await Promise.all(invoicesNeedingDetails.map(function (doc) {
                var sale = saleDataById[doc.id];
                return userCollection('sales').doc('_detail_' + (sale.saleId || doc.id)).get();
            }));
            invoicesNeedingDetails.forEach(function (doc, index) {
                var detailSnapshot = invoiceDetails[index];
                if (!detailSnapshot.exists) return;
                var detail = detailSnapshot.data() || {};
                if (Array.isArray(detail.invoiceItems)) {
                    saleDataById[doc.id] = Object.assign({}, saleDataById[doc.id], {
                        invoiceItems: detail.invoiceItems
                    });
                }
            });
            var verifiedSaleDocs = saleDocs.map(function (doc) {
                return { id: doc.id, data: function () { return saleDataById[doc.id]; } };
            });
            var summaryIdPrefix = 'dailyProfit_' + user.uid + '_';
            var existingSummaries = results[1].docs.filter(function (doc) {
                var summary = doc.data() || {};
                return summary.ownerUid === user.uid &&
                    typeof summary.businessDate === 'string' &&
                    doc.id === summaryIdPrefix + summary.businessDate;
            });
            var expectedByDate = Object.create(null);
            verifiedSaleDocs.forEach(function (doc) {
                var sale = doc.data();
                if (!sale) return;
                if (sale.status === 'cancelled') return;
                var key = dayKey(sale.timestamp);
                if (!expectedByDate[key]) expectedByDate[key] = emptyDailyProfitContribution();
                addDailyContribution(expectedByDate[key], dailyProfitContribution(sale));
            });
            var actualByDate = Object.create(null);
            existingSummaries.forEach(function (doc) {
                var summary = doc.data() || {};
                actualByDate[summary.businessDate] = summary;
            });
            var allDates = Array.from(new Set(Object.keys(expectedByDate).concat(Object.keys(actualByDate))));
            var mismatches = allDates.filter(function (dateKey) {
                var expected = expectedByDate[dateKey] || emptyDailyProfitContribution();
                var actual = actualByDate[dateKey] || {};
                return Boolean(actual.needsReconciliation) ||
                    !helpers.dailyProfitContributionsMatch(actual, expected);
            });
            var missingProfitCount = Object.keys(expectedByDate).reduce(function (total, dateKey) {
                return total + expectedByDate[dateKey].missingProfitCount;
            }, 0);
            var missingMarkers = verifiedSaleDocs.filter(function (doc) {
                var sale = doc.data() || {};
                var expectedDayKey = sale.status === 'cancelled' ? null : dayKey(sale.timestamp);
                return sale.dailyProfitSummaryOwnerUid !== user.uid ||
                    (sale.dailyProfitDayKey || null) !== expectedDayKey ||
                    !helpers.dailyProfitContributionsMatch(sale.dailyProfitApplied, dailyProfitContribution(sale));
            });
            dailyProfitVerificationMismatch = mismatches.length > 0 || missingMarkers.length > 0;
            dailyProfitVerificationData = {
                ownerUid: user.uid,
                saleDocs: verifiedSaleDocs,
                existingSummaryDocs: existingSummaries,
                expectedByDate: expectedByDate,
                mismatches: mismatches,
                missingProfitCount: missingProfitCount,
                missingMarkerCount: missingMarkers.length
            };
            repairButton.hidden = !dailyProfitVerificationMismatch;
            status.textContent = dailyProfitVerificationMismatch
                ? 'اكتمل التحقق: اختلاف في ' + money(mismatches.length) + ' يومًا، وسجلات تحتاج مؤشر ملخص ' + money(missingMarkers.length) + '. راجع السجلات قبل الإصلاح.'
                : missingProfitCount
                    ? 'الملخصات مطابقة، لكن تعذر احتساب ربح ' + money(missingProfitCount) + ' عملية بسبب نقص بيانات الربح أو التكلفة.'
                    : 'اكتمل التحقق: ملخصات الأرباح اليومية مطابقة لسجلات البيع.';
            return true;
        } catch (error) {
            dailyProfitVerificationData = null;
            dailyProfitVerificationMismatch = false;
            console.error('Daily-profit summary verification failed:', error);
            status.textContent = 'تعذر التحقق من الملخصات؛ تحقق من صلاحيات التخزين والاتصال.';
            return false;
        } finally {
            button.disabled = false;
        }
    }

    async function repairDailyProfitSummaries() {
        var button = $('repairDailyProfitSummaries');
        var status = $('dailyProfitVerificationStatus');
        var verification = dailyProfitVerificationData;
        if (!dailyProfitVerificationMismatch || !verification) {
            status.textContent = 'نفّذ التحقق أولًا قبل إصلاح أي ملخص.';
            return;
        }
        button.disabled = true;
        status.textContent = 'جارٍ إصلاح ملخصات الأرباح ومؤشرات السجلات...';
        try {
            var now = Date.now();
            var expectedByDate = verification.expectedByDate;
            var dates = Array.from(new Set(Object.keys(expectedByDate).concat(verification.existingSummaryDocs.map(function (doc) {
                return (doc.data() || {}).businessDate;
            }).filter(Boolean))));
            var operations = [];
            dates.forEach(function (dateKey) {
                var contribution = expectedByDate[dateKey] || emptyDailyProfitContribution();
                var data = Object.assign({}, contribution, {
                    ownerUid: verification.ownerUid,
                    businessDate: dateKey,
                    timeZoneOffsetMinutes: 180,
                    needsReconciliation: false,
                    verifiedAt: now,
                    updatedAt: now
                });
                operations.push({ ref: dailyProfitSummaryReference(verification.ownerUid, dateKey), data: data });
            });
            verification.saleDocs.forEach(function (doc) {
                var sale = doc.data();
                var active = sale && sale.status !== 'cancelled';
                var dateKey = active ? dayKey(sale.timestamp) : null;
                var applied = active ? dailyProfitContribution(sale) : emptyDailyProfitContribution();
                operations.push({
                    ref: userCollection('sales').doc(doc.id),
                    data: {
                        dailyProfitDayKey: dateKey,
                        dailyProfitApplied: applied,
                        dailyProfitSummaryOwnerUid: verification.ownerUid
                    }
                });
            });
            for (var index = 0; index < operations.length; index += 450) {
                var batch = db.batch();
                operations.slice(index, index + 450).forEach(function (operation) {
                    batch.set(operation.ref, sanitizeFirestoreData(operation.data), { merge: true });
                });
                await batch.commit();
            }
            var beforeCheck = {
                mismatchCount: verification.mismatches.length,
                missingMarkerCount: verification.missingMarkerCount
            };
            var verificationCompleted = await verifyDailyProfitSummaries();
            var afterCheck = verificationCompleted && dailyProfitVerificationData
                ? {
                    mismatchCount: dailyProfitVerificationData.mismatches.length,
                    missingMarkerCount: dailyProfitVerificationData.missingMarkerCount,
                    verificationCompleted: true
                }
                : { verificationCompleted: false };
            var repairLogSaved = await writeOperationLog({
                timestamp: now,
                businessDate: dayKey(now),
                timeZoneOffsetMinutes: 180,
                actionType: 'updated',
                entity: 'dailyProfitSummary',
                entityId: null,
                details: 'إعادة بناء الملخصات اليومية (' + dates.length + ' يومًا، ' + verification.saleDocs.length + ' سجل بيع تمت مراجعته)',
                actor: currentAuditActor(),
                before: beforeCheck,
                after: afterCheck,
                source: SOURCE
            });
            var repairStatus = !verificationCompleted
                ? 'تم تنفيذ الإصلاح لكن تعذر التحقق من النتيجة.'
                : dailyProfitVerificationMismatch
                    ? 'تم تنفيذ الإصلاح، لكن التحقق وجد اختلافات متبقية.'
                    : dailyProfitVerificationData && dailyProfitVerificationData.missingProfitCount
                        ? 'تم الإصلاح والتحقق من الملخصات، لكن بقيت عمليات لا يمكن احتساب ربحها لنقص بياناتها.'
                        : 'تم الإصلاح والتحقق: الملخصات مطابقة لسجلات البيع.';
            status.textContent = repairStatus + (repairLogSaved ? '' : ' تعذر تسجيل الإصلاح في سجل العمليات.');
            Object.keys(inventoryMonthReports).forEach(function (monthKey) {
                inventoryMonthReports[monthKey].status = 'idle';
            });
            loadInventoryMonth(inventoryMonthKey(new Date()));
            Object.keys(inventoryMonthReports).forEach(function (monthKey) {
                if (monthKey !== inventoryMonthKey(new Date())) loadInventoryMonth(monthKey);
            });
        } catch (error) {
            console.error('Daily-profit summary repair failed:', error);
            status.textContent = 'تعذر إكمال الإصلاح بالكامل. أعد التحقق قبل المحاولة مجددًا.';
        } finally {
            button.disabled = false;
        }
    }

    function inventoryCostForItem(item) {
        var quantity = Math.max(0, number(item.quantity) || 0);
        return quantity * Math.max(0, number(item.purchasePrice) || 0);
    }

    function renderInventoryMonthCard(monthDate, currentMonthKey, now) {
        var monthKey = inventoryMonthKey(monthDate);
        var isCurrentMonth = monthKey === currentMonthKey;
        var range = inventoryMonthRange(monthKey);
        var report = inventoryMonthReports[monthKey] || { status: 'idle', dailySummaries: [] };
        var totals = report.status === 'loaded' ? inventoryPeriodTotals(report.dailySummaries || [], range.start.getTime(), range.end.getTime()) : null;
        var monthName = esc(inventoryMonthLabel(monthDate));
        var title = '<span class="inventory-month-name">' + monthName + '</span>' + (isCurrentMonth ? '<span>الشهر الحالي</span>' : '');
        var summary;
        if (totals) {
            summary = '<span class="inventory-month-profit"><span>ربح الشهر</span><strong>' + esc(inventoryProfitLabel(totals.primary, totals.secondary, totals.missingProfitCount, totals.missingProfitRateCount)) + '</strong><span>' + money(totals.saleCount) + ' عملية بيع' + (totals.needsReconciliation ? ' · يلزم التحقق' : '') + '</span></span>';
        } else {
            var monthStatus = report.status === 'loading' ? 'جارٍ تحميل الملخص...' : report.status === 'error' ? 'تعذر تحميل الملخص' : 'سيظهر الملخص بعد التحميل';
            summary = '<span class="inventory-month-profit inventory-month-unloaded"><span>ملخص الشهر</span><strong>' + monthStatus + '</strong></span>';
        }
        var headerContent = '<span class="inventory-month-heading-content"><span class="inventory-month-title">' + title + '</span>' + summary + '</span>';

        if (!isCurrentMonth) {
            if (!totals || (totals.saleCount === 0 && !totals.needsReconciliation)) return '';
            return '<article class="inventory-month-card inventory-archive-month"><div class="inventory-month-summary">' + headerContent + '</div></article>';
        }

        var body;
        if (report.status === 'loading' || report.status === 'idle') {
            body = '<p class="inventory-month-loading">جارٍ تحميل بيانات الشهر الحالي...</p>';
        } else if (report.status === 'error') {
            body = '<div class="inventory-month-error"><span>تعذر تحميل بيانات الشهر الحالي.</span><button type="button" data-inventory-month-retry="' + monthKey + '">إعادة المحاولة</button></div>';
        } else {
            var todayParts = systemDateParts(now);
            var today = systemDateAtMidnight(todayParts.year, todayParts.month, todayParts.day);
            var weekStart = inventoryWeekStart(now);
            var todayTotals = inventoryPeriodTotals(report.dailySummaries || [], today.getTime(), now.getTime() + 1);
            var weekTotals = inventoryPeriodTotals(report.dailySummaries || [], weekStart.getTime(), now.getTime() + 1);
            var missingProfitCount = todayTotals.missingProfitCount + weekTotals.missingProfitCount;
            var needsReconciliation = todayTotals.needsReconciliation || weekTotals.needsReconciliation;
            var dashboardIssues = [];
            if (helpers.hasBlockingDailyProfitIssue([todayTotals, weekTotals])) {
                if (missingProfitCount) dashboardIssues.push('بعض سجلات البيع لا تتضمن بيانات كافية لحساب الربح');
                if (needsReconciliation) dashboardIssues.push('ملخص الأرباح يحتاج إلى مطابقة مع سجلات البيع');
            }
            body = '<div class="inventory-period-grid">' +
                '<article class="inventory-period-card"><span class="inventory-period-icon"><i class="fas fa-sun" aria-hidden="true"></i></span><div><small>ربح اليوم</small><strong>' + esc(inventoryProfitLabel(todayTotals.primary, todayTotals.secondary, todayTotals.missingProfitCount, todayTotals.missingProfitRateCount)) + '</strong><span>' + money(todayTotals.saleCount) + ' عملية بيع</span></div></article>' +
                '<article class="inventory-period-card"><span class="inventory-period-icon"><i class="fas fa-calendar-week" aria-hidden="true"></i></span><div><small>ربح الأسبوع الحالي</small><strong>' + esc(inventoryProfitLabel(weekTotals.primary, weekTotals.secondary, weekTotals.missingProfitCount, weekTotals.missingProfitRateCount)) + '</strong><span>' + money(weekTotals.saleCount) + ' عملية بيع · منذ ' + esc(dayLabel(weekStart.getTime())) + '</span></div></article>' +
                '</div>' + (dashboardIssues.length ? '<p class="inventory-dashboard-status is-error">' + esc(dashboardIssues.join('؛ ')) + '. استخدم زر التحقق لإعادة المطابقة.</p>' : '');
        }
        return '<article class="inventory-month-card inventory-current-month"><div class="inventory-month-summary">' + headerContent + '</div><div class="inventory-month-body">' + body + '</div></article>';
    }

    function renderInventoryDashboard() {
        var capital = items.reduce(function (sum, item) { return sum + inventoryCostForItem(item); }, 0);
        var availableItemCount = items.filter(function (item) {
            return Math.max(0, number(item.quantity) || 0) > 0;
        }).length;
        var units = items.reduce(function (sum, item) { return sum + Math.max(0, number(item.quantity) || 0); }, 0);
        $('inventoryCapitalValue').textContent = formatCurrentPrice(capital);
        $('inventoryItemCount').textContent = money(availableItemCount);
        $('inventoryUnitCount').textContent = money(units);

        var today = new Date();
        var currentMonthKey = inventoryMonthKey(today);
        var currentMonthDate = inventoryMonthRange(currentMonthKey).start;
        $('inventoryCurrentMonthSummary').innerHTML = renderInventoryMonthCard(currentMonthDate, currentMonthKey, today);
        var months = [];
        inventoryArchiveMonthKeys.forEach(function (monthKey) {
            if (monthKey === currentMonthKey) return;
            var report = inventoryMonthReports[monthKey];
            if (!report || report.status !== 'loaded') return;
            var range = inventoryMonthRange(monthKey);
            var totals = inventoryPeriodTotals(report.dailySummaries || [], range.start.getTime(), range.end.getTime());
            if (totals.saleCount > 0) months.push(range.start);
        });
        months.sort(function (a, b) { return b.getTime() - a.getTime(); });
        $('inventoryMonthlySummaries').innerHTML = months.map(function (monthDate) {
            return renderInventoryMonthCard(monthDate, currentMonthKey, today);
        }).join('');
    }

    async function loadInventoryMonth(monthKey) {
        var report = inventoryMonthReports[monthKey];
        if (report && (report.status === 'loaded' || report.status === 'loading')) return;
        if (!report) report = { status: 'idle', sales: [], dailySummaries: [] };
        report.status = 'loading';
        inventoryMonthReports[monthKey] = report;
        renderInventoryDashboard();
        try {
            var range = inventoryMonthRange(monthKey);
            var currentUser = auth && auth.currentUser ? auth.currentUser : null;
            if (!currentUser || !currentUser.uid) throw new Error('تعذر تحديد المستخدم الحالي لقراءة ملخص الأرباح.');
            var monthParts = monthKey.split('-').map(Number);
            var nextMonthYear = monthParts[1] === 12 ? monthParts[0] + 1 : monthParts[0];
            var nextMonthNumber = monthParts[1] === 12 ? 1 : monthParts[1] + 1;
            var monthStartKey = monthKey + '-01';
            var nextMonthStartKey = String(nextMonthYear).padStart(4, '0') + '-' + String(nextMonthNumber).padStart(2, '0') + '-01';
            var summaryIdPrefix = 'dailyProfit_' + currentUser.uid + '_';
            var snapshot;
            if (isGuestTrialUser()) {
                snapshot = await userCollection('stats')
                    .where('__name__', '>=', summaryIdPrefix + monthStartKey)
                    .where('__name__', '<', summaryIdPrefix + nextMonthStartKey)
                    .get();
            } else {
                var firestore = window.firebase && window.firebase.firestore;
                if (!firestore || !firestore.FieldPath) throw new Error('خدمة Firestore غير متاحة لقراءة ملخص الأرباح.');
                var documentId = firestore.FieldPath.documentId();
                snapshot = await userCollection('stats')
                    .where(documentId, '>=', summaryIdPrefix + monthStartKey)
                    .where(documentId, '<', summaryIdPrefix + nextMonthStartKey)
                    .get();
            }
            report.dailySummaries = snapshot.docs.map(function (doc) { return Object.assign({ id: doc.id }, doc.data()); }).filter(function (summary) {
                if (isGuestTrialUser() &&
                    (summary.id < summaryIdPrefix + monthStartKey || summary.id >= summaryIdPrefix + nextMonthStartKey)) return false;
                var dayStart = businessDateStart(summary.businessDate);
                return dayStart !== null && dayStart >= range.start.getTime() && dayStart < range.end.getTime();
            });
            report.status = 'loaded';
        } catch (error) {
            report.status = 'error';
            console.error('Inventory dashboard month load failed:', monthKey, error);
        }
        renderInventoryDashboard();
    }

    function openInventoryDashboard() {
        openModal('inventoryDashboardModal');
        var today = new Date();
        var todayParts = systemDateParts(today);
        var currentMonthKey = inventoryMonthKey(today);
        var archiveDate = systemDateAtMidnight(todayParts.year, todayParts.month - 1, 1);
        var archiveYearInput = $('inventoryArchiveYear');
        var archiveMonthInput = $('inventoryArchiveMonth');
        var archiveYear = Number(archiveYearInput.value);
        var archiveMonth = Number(archiveMonthInput.value);
        archiveYearInput.max = String(todayParts.year);
        archiveMonthInput.min = '1';
        archiveMonthInput.max = '12';
        var selectedMonthKey = String(archiveYear).padStart(4, '0') + '-' + String(archiveMonth).padStart(2, '0');
        if (!archiveYearInput.value || !archiveMonthInput.value ||
            !Number.isInteger(archiveYear) || archiveYear < 1900 || archiveYear > todayParts.year ||
            !Number.isInteger(archiveMonth) || archiveMonth < 1 || archiveMonth > 12 ||
            selectedMonthKey >= currentMonthKey) {
            var archiveParts = systemDateParts(archiveDate);
            archiveYearInput.value = String(archiveParts.year);
            archiveMonthInput.value = String(archiveParts.month + 1);
        }
        renderInventoryDashboard();
        loadInventoryMonth(inventoryMonthKey(new Date()));
    }

    async function loadSelectedInventoryArchiveMonth() {
        var year = number($('inventoryArchiveYear').value);
        var month = number($('inventoryArchiveMonth').value);
        var currentMonthKey = inventoryMonthKey(new Date());
        var status = $('inventoryArchiveStatus');
        var button = $('loadInventoryArchiveMonth');
        if (year === null || !Number.isInteger(year) || year < 1900 || year > systemDateParts(Date.now()).year) {
            status.textContent = 'أدخل سنة صحيحة لا تتجاوز السنة الحالية.';
            return;
        }
        if (month === null || !Number.isInteger(month) || month < 1 || month > 12) {
            status.textContent = 'أدخل رقم شهر من 1 إلى 12.';
            return;
        }
        var monthKey = String(year).padStart(4, '0') + '-' + String(month).padStart(2, '0');
        if (monthKey >= currentMonthKey) {
            status.textContent = 'اختر شهرًا أقدم من الشهر الحالي.';
            return;
        }
        button.disabled = true;
        button.textContent = 'جارٍ تحميل الشهر...';
        status.textContent = 'جارٍ تحميل بيانات الشهر المحدد...';
        try {
            await loadInventoryMonth(monthKey);
            var report = inventoryMonthReports[monthKey];
            if (!report || report.status !== 'loaded') {
                status.textContent = 'تعذر تحميل بيانات الشهر. تحقق من الاتصال ثم أعد المحاولة.';
                return;
            }
            var range = inventoryMonthRange(monthKey);
            var totals = inventoryPeriodTotals(report.dailySummaries || [], range.start.getTime(), range.end.getTime());
            if (totals.saleCount === 0) {
                inventoryArchiveMonthKeys = inventoryArchiveMonthKeys.filter(function (key) { return key !== monthKey; });
                status.textContent = 'لا توجد عمليات بيع مسجلة في ' + inventoryMonthLabel(range.start) + '.';
                renderInventoryDashboard();
                return;
            }
            if (inventoryArchiveMonthKeys.indexOf(monthKey) < 0) inventoryArchiveMonthKeys.push(monthKey);
            inventoryArchiveMonthKeys.sort().reverse();
            status.textContent = 'تم تحميل ملخص ' + inventoryMonthLabel(range.start) + '.';
            renderInventoryDashboard();
        } finally {
            button.disabled = false;
            button.textContent = 'تحميل الشهر';
        }
    }

    async function exportInvoiceImage(invoice, button) {
        if (!invoice || invoice.type !== 'invoice') return false;
        if (button) button.disabled = true;
        try {
            var exportData = Object.assign({}, invoice, {
                companyProfileAtSale: invoiceCompanyProfileForInvoice(invoice.companyProfileAtSale),
                invoiceOrganizerName: invoiceOrganizerNameForInvoice(invoice)
            });
            var renderer = window.XMetalInvoiceRenderer;
            var pageCount = renderer.pageCount(exportData);
            var exportSuffix = nextImageExportSuffix();
            for (var index = 0; index < pageCount; index += 1) {
                var pages = await renderer.render(exportData, 3, formatInvoicePrice, money, index);
                var canvas = pages[0];
                if (!canvas) throw new Error('تعذر تجهيز صفحة الفاتورة رقم ' + (index + 1) + '.');
                var blob;
                try {
                    blob = await new Promise(function (resolve, reject) {
                    canvas.toBlob(function (blob) {
                        if (blob) resolve(blob);
                        else reject(new Error('تعذر تحويل صفحة الفاتورة إلى صورة.'));
                    }, 'image/png');
                    });
                } finally {
                    canvas.width = 0;
                    canvas.height = 0;
                }
                var url = URL.createObjectURL(blob);
                var link = document.createElement('a');
                link.href = url;
                link.download = formatInvoiceNumber(invoice.invoiceNumber) + '-' + exportSuffix +
                    (pageCount > 1 ? '-صفحة-' + (index + 1) : '') + '.png';
                document.body.appendChild(link);
                link.click();
                link.remove();
                window.setTimeout(function (objectUrl) { URL.revokeObjectURL(objectUrl); }, 1000, url);
            }
            return true;
        } catch (error) {
            console.error('Unable to export sales invoice image:', error);
            notify(error && error.message ? error.message : 'تعذر تصدير صورة الفاتورة.');
            return false;
        } finally {
            if (button) button.disabled = false;
        }
    }

    function historySaleProfit(sale) {
        return helpers.profitForSale(sale);
    }

    function renderInvoiceHistoryRecord(sale, dayNumber) {
        var lines = Array.isArray(sale.invoiceItems) ? sale.invoiceItems : [];
        var gross = number(sale.grossAmount);
        if (gross === null) gross = lines.reduce(function (sum, line) {
            return sum + (Number(line.unitPrice) || 0) * (Number(line.quantity) || 0);
        }, 0);
        var discount = number(sale.discountAmount) || 0;
        var total = number(sale.totalAmount);
        if (total === null) total = Math.max(0, gross - discount);
        var profit = historySaleProfit(sale);
        var invoiceName = String(sale.invoiceTitle || 'فاتورة مبيعات ' + formatInvoiceNumber(sale.invoiceNumber)).replace(/Invoice-/gi, '');
        var totalQuantity = number(sale.totalQuantity);
        if (totalQuantity === null) totalQuantity = lines.reduce(function (sum, line) {
            return sum + (Number(line.quantity) || 0);
        }, 0);
        var productCount = number(sale.productCount);
        if (productCount === null) productCount = lines.length;
        return '<article class="sale-record invoice-sale-record"><div class="sale-record-heading"><span class="sale-number" aria-label="ترتيب العملية في اليوم">' + dayNumber + '</span><h3>' + esc(invoiceName) + '</h3></div>' +
            '<div class="sale-meta"><span>' + esc(date(sale.timestamp)) + '</span><span>رقم الفاتورة: ' + esc(stableSaleNumber(sale)) + '</span><span>الزبون: ' + esc(sale.customerName || '—') + '</span></div>' +
            historicalCurrencyNote(sale) +
            (sale.customerPhone || sale.customerAddress ? '<div class="sale-meta">' + (sale.customerPhone ? '<span>الهاتف: ' + esc(sale.customerPhone) + '</span>' : '') + (sale.customerAddress ? '<span>العنوان: ' + esc(sale.customerAddress) + '</span>' : '') + '</div>' : '') +
            '<div class="invoice-history-summary"><span>عدد الأصناف: <strong>' + money(productCount) + '</strong></span><span>كمية القطع: <strong>' + money(totalQuantity) + '</strong></span></div>' +
            '<div class="invoice-history-totals">' +
            (discount > 0 ? '<div>الإجمالي قبل الخصم: <strong>' + esc(formatInvoicePrice(gross, sale)) + '</strong></div><div>قيمة الخصم: <strong>' + esc(formatInvoicePrice(discount, sale)) + '</strong></div>' : '') +
            '<div>' + (discount > 0 ? 'الإجمالي النهائي بعد الخصم' : 'الإجمالي') + ': <strong>' + esc(formatInvoicePrice(total, sale)) + '</strong></div>' +
            '<div class="invoice-history-profit">الربح: <strong>' + esc(profit === null ? 'غير مسجل' : formatInvoicePrice(profit, sale)) + '</strong></div></div>' +
            '<div class="record-actions"><button type="button" data-export-invoice="' + esc(sale.saleId) + '">معاينة وتصدير</button><button type="button" data-edit-invoice="' + esc(sale.saleId) + '">تعديل الفاتورة</button>' +
            (typeof sale.secondaryCurrencyEnabledAtSale === 'boolean' ? '' : '<button type="button" data-mark-sale-primary-only="' + esc(sale.saleId) + '">تصحيح حالة العملة</button>') +
            '<button type="button" class="cancel-sale" data-cancel-sale="' + esc(sale.saleId) + '">إلغاء الفاتورة</button></div></article>';
    }

    function renderSaleHistoryRecord(sale, dayNumber) {
        var saleProfit = historySaleProfit(sale);
        var saleNote = typeof sale.note === 'string' ? sale.note.trim() : '';
        var saleModeClass = sale.saleMode === 'base' ? ' sale-mode-base' : (sale.saleMode === 'second' ? ' sale-mode-second-price' : '');
        var salePriceLabel = sale.saleMode === 'second' && sale.salePriceNameAtSale ? '<span>نوع السعر: ' + esc(sale.salePriceNameAtSale) + '</span>' : '';
        return '<article class="sale-record' + saleModeClass + '"><div class="sale-record-heading"><span class="sale-number" aria-label="ترتيب العملية في اليوم">' + dayNumber + '</span><h3>' + esc(sale.itemName || 'منتج') + '</h3></div>' +
            '<div class="sale-meta"><span>' + esc(date(sale.timestamp)) + '</span>' + (sale.saleNumber ? '<span>رقم البيع: ' + esc(String(sale.saleNumber).replace(/^Sale-/i, '')) + '</span>' : '') + salePriceLabel + '</div>' +
            (saleNote ? '<p class="sale-record-note">ملاحظة: ' + esc(saleNote) + '</p>' : '') +
            historicalCurrencyNote(sale) +
            '<p class="sale-total"><span class="sale-total-row sale-total-unit"><span>سعر البيع للقطعة</span><bdi class="sale-unit-value" dir="auto">' + esc(formatSalePrice(sale.unitPrice, sale)) + '</bdi></span>' +
            '<span class="sale-total-row sale-total-quantity"><span>الكمية المباعة</span><bdi class="sale-quantity-value" dir="auto">' + money(sale.quantity) + '</bdi></span>' +
            '<span class="sale-total-row sale-total-grand"><span>الإجمالي</span><bdi class="sale-grand-total" dir="auto">' + esc(formatSalePrice((Number(sale.unitPrice) || 0) * (Number(sale.quantity) || 0), sale)) + '</bdi></span>' +
            '<span class="sale-total-row sale-total-profit"><span>قيمة الربح</span><bdi class="sale-profit-value" dir="auto">' + esc(saleProfit === null ? 'غير مسجل' : formatSalePrice(saleProfit, sale)) + '</bdi></span></p>' +
            '<div class="record-actions"><button type="button" data-edit-sale="' + esc(sale.saleId) + '">تعديل الكمية/السعر</button>' +
            (typeof sale.secondaryCurrencyEnabledAtSale === 'boolean' ? '' : '<button type="button" data-mark-sale-primary-only="' + esc(sale.saleId) + '">تصحيح حالة العملة</button>') +
            '<button type="button" class="cancel-sale" data-cancel-sale="' + esc(sale.saleId) + '">إلغاء البيع</button></div></article>';
    }

    async function markHistoricalSalePrimaryOnly(saleId, button) {
        var sale = sales.find(function (entry) { return entry && entry.saleId === saleId; });
        if (!sale || typeof sale.secondaryCurrencyEnabledAtSale === 'boolean') return;
        var saleName = sale.type === 'invoice'
            ? 'الفاتورة ' + formatInvoiceNumber(sale.invoiceNumber)
            : 'البيع للمنتج "' + (sale.itemName || 'منتج') + '"';
        if (!window.confirm(
            'هل كانت العملة الثانوية غير مفعّلة عند إجراء ' + saleName + '؟ سيُعرض السعر والربح بالعملة الأساسية فقط، دون تغيير قيم البيع أو الربح.'
        )) return;
        if (button) button.disabled = true;
        var updatedAt = Date.now();
        var correctedSale = Object.assign({}, sale, {
            secondaryCurrencyEnabledAtSale: false,
            updatedAt: updatedAt
        });
        try {
            await userCollection('sales').doc(String(saleId)).update({
                secondaryCurrencyEnabledAtSale: false,
                updatedAt: updatedAt
            });
            replaceSaleLocally(correctedSale);
            saveCache();
            renderHistory();
            var summarySaved = true;
            try {
                await synchronizeDailyProfitSummary(saleId, sale);
            } catch (summaryError) {
                summarySaved = false;
                console.error('Historical currency corrected but daily-profit summary failed:', summaryError);
            }
            var auditSaved = await recordDataChange(
                'updated',
                'sale',
                saleId,
                'تصحيح حالة تفعيل العملة الثانوية وقت البيع',
                sale,
                correctedSale
            );
            notify('تم تصحيح عرض العملية بالعملة الأساسية فقط' +
                (summarySaved && auditSaved ? '' : '، لكن تعذر تحديث ملخص الأرباح أو سجل العمليات'));
        } catch (error) {
            console.error('Unable to correct historical sale currency:', error);
            if (button) button.disabled = false;
            notify(error && error.message ? error.message : 'تعذر تصحيح حالة العملة لهذه العملية.');
        }
    }

    function renderHistory() {
        try {
        var ordered = (Array.isArray(sales) ? sales : []).slice().sort(function (a, b) { return timestampValue(b.timestamp) - timestampValue(a.timestamp); });
        var dayStats = {};
        ordered.forEach(function (sale) {
            var key = dayKey(sale.timestamp);
            if (!dayStats[key]) dayStats[key] = {
                count: 0,
                totalPrimary: 0,
                totalSecondary: 0,
                profitPrimary: 0,
                profitSecondary: 0,
                missingProfitCount: 0,
                missingProfitRateCount: 0,
                missingSalesRateCount: 0
            };
            dayStats[key].count += 1;
            var saleTotal = sale.type === 'invoice'
                ? (number(sale.totalAmount) === null ? Math.max(0, (number(sale.grossAmount) || 0) - (number(sale.discountAmount) || 0)) : number(sale.totalAmount))
                : (Number(sale.unitPrice) || 0) * (Number(sale.quantity) || 0);
            var saleRate = historicalExchangeRate(sale);
            dayStats[key].totalPrimary += saleTotal;
            if (saleRate !== null) dayStats[key].totalSecondary += saleTotal * saleRate;
            else dayStats[key].missingSalesRateCount += 1;
            var saleProfit = historySaleProfit(sale);
            if (saleProfit === null) {
                dayStats[key].missingProfitCount += 1;
            } else {
                dayStats[key].profitPrimary += saleProfit;
                var profitRate = historicalExchangeRate(sale);
                if (profitRate === null) {
                    dayStats[key].missingProfitRateCount += 1;
                } else {
                    dayStats[key].profitSecondary += saleProfit * profitRate;
                }
            }
        });
        function isCompleteDay() {
            return salesHistoryLoaded && !salesHistoryOffline;
        }
        var secondaryEnabledForDisplay = secondaryCurrencyEnabled();
        var showSecondaryCurrencyWarnings = shouldShowMissingRateNotice();
        var todayKey = dayKey(Date.now());
        var todayStats = dayStats[todayKey] || null;
        var todayComplete = Boolean(todayStats && isCompleteDay());
        var todayTotal = !secondaryEnabledForDisplay
            ? null
            : todayStats && (!todayComplete || todayStats.missingSalesRateCount)
                ? null
                : todayStats ? todayStats.totalSecondary : 0;
        window.xmetalDailySalesTotal = todayTotal;
        window.dispatchEvent(new CustomEvent('xmetal:daily-sales-total', { detail: {
            total: todayTotal,
            primary: todayStats && todayComplete ? todayStats.totalPrimary : todayStats ? null : 0,
            incomplete: Boolean(todayStats && (!todayComplete ||
                (secondaryEnabledForDisplay && todayStats.missingSalesRateCount)))
        } }));
        var dayGroups = [];
        ordered.forEach(function (sale) {
            var currentDay = dayKey(sale.timestamp);
            var group = dayGroups[dayGroups.length - 1];
            if (!group || group.key !== currentDay) {
                group = { key: currentDay, timestamp: sale.timestamp, records: [] };
                dayGroups.push(group);
            }
            group.records.push(sale);
        });
        var html = '';
        dayGroups.forEach(function (group) {
            var currentDayStats = dayStats[group.key];
            var dayComplete = isCompleteDay();
            var daySummaryMarkup = '';
            if (dayComplete || salesHistoryOffline) {
                var salesSummary = dayComplete
                    ? dailySalesTotalLabel(currentDayStats)
                    : 'ملخص اليوم غير متاح دون اتصال';
                var profitSummary = dayComplete
                    ? formatCurrencyAmounts(currentDayStats.profitPrimary, currentDayStats.profitSecondary, secondaryCurrencyName())
                    : 'ملخص اليوم غير متاح دون اتصال';
                if (dayComplete && currentDayStats.missingProfitCount) {
                    profitSummary = 'غير مكتمل: الربح غير مسجل لـ ' + money(currentDayStats.missingProfitCount) + ' عملية';
                } else if (dayComplete && showSecondaryCurrencyWarnings &&
                    (currentDayStats.missingProfitRateCount || currentDayStats.missingSalesRateCount)) {
                    var missingRateCount = Math.max(currentDayStats.missingProfitRateCount, currentDayStats.missingSalesRateCount);
                    profitSummary = price(currentDayStats.profitPrimary) + ' $ / التحويل الثانوي غير مكتمل لـ ' +
                        money(missingRateCount) + ' عملية لعدم وجود سعر صرف تاريخي محفوظ';
                }
                daySummaryMarkup = '<span class="history-day-summary"><span class="day-total"><span>إجمالي المبيعات</span><strong>' +
                    esc(salesSummary) + '</strong></span><span class="day-profit"><span>إجمالي الأرباح</span><strong>' +
                    esc(profitSummary) + '</strong></span></span>';
            }
            var isToday = group.key === todayKey;
            var hasSavedExpansion = Object.prototype.hasOwnProperty.call(salesHistoryExpandedDays, group.key);
            var expanded = hasSavedExpansion ? Boolean(salesHistoryExpandedDays[group.key]) : isToday;
            var dayPanelId = 'salesHistoryDay-' + group.key;
            var dayHeading = '<span class="history-day-heading"><strong>' + esc(dayLabel(group.timestamp)) + '</strong><span class="history-day-count">' +
                money(currentDayStats.count) + ' عمليات</span>' +
                '<i class="fas fa-chevron-down history-day-chevron" aria-hidden="true"></i></span>';
            html += '<button class="history-day history-day-toggle' + (isToday ? ' history-day-current' : '') + '" type="button" data-sales-day-toggle="' + esc(group.key) +
                '" aria-expanded="' + String(expanded) + '" aria-controls="' + dayPanelId + '">' + dayHeading + daySummaryMarkup + '</button>';
            html += '<div class="sales-history-day-records" id="' + dayPanelId + '"' + (expanded ? '' : ' hidden') + '>';
            if (expanded) {
                group.records.forEach(function (sale, index) {
                    var dayNumber = group.records.length - index;
                    html += sale.type === 'invoice'
                        ? renderInvoiceHistoryRecord(sale, dayNumber)
                        : renderSaleHistoryRecord(sale, dayNumber);
                });
            }
            html += '</div>';
        });
        if (!ordered.length) html = '<div class="empty-state">لا توجد عمليات بيع حتى الآن</div>';
        $('salesHistory').innerHTML = html;
        var moreButton = $('loadMoreSales');
        if (moreButton) {
            moreButton.hidden = !salesHistoryLoaded || !salesHistoryHasMore;
            moreButton.disabled = salesHistoryLoading;
        }
        } catch (error) {
            console.warn('تعذر عرض سجل المبيعات:', error);
            var historyElement = $('salesHistory');
            if (historyElement) historyElement.innerHTML = '<div class="empty-state">تعذر عرض السجل حاليًا</div>';
        }
    }

    async function updateQuantity(itemId, delta) {
        var ref = userCollection('items').doc(itemId);
        var result = await db.runTransaction(function (tx) { return tx.get(ref).then(function (doc) {
            if (!doc.exists) throw new Error('المنتج غير موجود');
            var before = doc.data();
            var current = Number(before.quantity) || 0, next = current + Number(delta);
            if (next < 0) throw new Error('الكمية المتوفرة غير كافية');
            var updatedAt = Date.now();
            tx.update(ref, { quantity: next, updatedAt: updatedAt });
            return { before: before, quantity: next, updatedAt: updatedAt };
        }); });
        var localItem = items.find(function (item) { return String(item.id) === String(itemId); });
        var stockBefore = number(result.before.quantity) || 0;
        var movement = {
            itemId: String(itemId),
            itemName: result.before.name || 'منتج',
            quantityChanged: Number((result.quantity - stockBefore).toFixed(6)),
            stockBefore: stockBefore,
            stockAfter: result.quantity
        };
        if (localItem) localItem.quantity = result.quantity;
        return { quantity: result.quantity, movement: movement };
    }

    function confirmBelowCostSale(message) {
        return new Promise(function (resolve) {
            var overlay = document.createElement('div');
            overlay.className = 'below-cost-warning below-cost-warning-global';
            overlay.setAttribute('role', 'alertdialog');
            overlay.setAttribute('aria-modal', 'true');
            overlay.setAttribute('aria-labelledby', 'belowCostSaleWarningTitle');
            overlay.setAttribute('aria-describedby', 'belowCostSaleWarningDescription');
            overlay.innerHTML = '<div class="below-cost-warning-card"><span class="below-cost-warning-icon"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i></span><h2 id="belowCostSaleWarningTitle">تنبيه بشأن البيع</h2><p id="belowCostSaleWarningDescription"></p><div class="below-cost-warning-actions"><button type="button" class="below-cost-confirm-save">إتمام البيع على أي حال</button><button type="button" class="below-cost-cancel-save">إلغاء</button></div></div>';
            overlay.querySelector('#belowCostSaleWarningDescription').textContent = message;
            var confirmButton = overlay.querySelector('.below-cost-confirm-save');
            var cancelButton = overlay.querySelector('.below-cost-cancel-save');
            var previousFocus = document.activeElement;
            var settled = false;
            var finish = function (confirmed) {
                if (settled) return;
                settled = true;
                document.removeEventListener('keydown', handleKeydown, true);
                overlay.remove();
                focusWithoutKeyboard(previousFocus);
                resolve(confirmed);
            };
            var handleKeydown = function (event) {
                if (event.key === 'Escape') {
                    event.preventDefault();
                    event.stopPropagation();
                    finish(false);
                } else if (event.key === 'Tab') {
                    var buttons = [confirmButton, cancelButton];
                    var activeIndex = buttons.indexOf(document.activeElement);
                    if (event.shiftKey && activeIndex <= 0) {
                        event.preventDefault();
                        cancelButton.focus();
                    } else if (!event.shiftKey && activeIndex === buttons.length - 1) {
                        event.preventDefault();
                        confirmButton.focus();
                    }
                }
            };
            confirmButton.addEventListener('click', function () { finish(true); });
            cancelButton.addEventListener('click', function () { finish(false); });
            document.body.appendChild(overlay);
            document.addEventListener('keydown', handleKeydown, true);
            confirmButton.focus();
        });
    }

    async function submitSale(event) {
        event.preventDefault();
        var qtyInput = $('saleQuantity').value;
        var qty = Number(qtyInput);
        var enteredPrice = number($('salePrice').value);
        var oldQty = editingSale ? Number(editingSale.quantity) || 0 : 0;
        var maxAllowedQty = saleQuantityLimit(selectedItem);
        var saleCurrencyMode = effectiveCurrencyMode($('saleModal').dataset.saleCurrency);
        var displayedPrice = enteredPrice === null || !Number.isFinite(qty) || qty <= 0 ? null : enteredPrice / qty;
        var unitPricePrimary = displayedPrice === null ? null : valueToPrimary(displayedPrice, saleCurrencyMode);
        var expectedDefaultTotal = saleDefaultPrice === null ? null : Number((saleDefaultPrice * qty).toFixed(2));
        if (unitPricePrimary !== null && saleDefaultPricePrimary !== null && expectedDefaultTotal !== null && Math.abs(enteredPrice - expectedDefaultTotal) < 0.005) {
            unitPricePrimary = saleDefaultPricePrimary;
        } else if (unitPricePrimary !== null && saleDefaultPricePrimary !== null && window.PriceHelpers && window.PriceHelpers.getPrimaryPriceFromInput) {
            unitPricePrimary = window.PriceHelpers.getPrimaryPriceFromInput(displayedPrice, saleDefaultPricePrimary, saleCurrencyMode === 'secondary', currency.exchangeRate);
        }
        if (!selectedItem || selectedItem.id === undefined || selectedItem.id === null || String(selectedItem.id).trim() === '' || !Number.isFinite(qty) || qty <= 0 || qty > maxAllowedQty || enteredPrice === null || enteredPrice < 0 || displayedPrice === null || displayedPrice < 0) {
            showError('saleError', 'يرجى إدخال كمية صالحة في حدود المخزون المتاح');
            return;
        }
        if (unitPricePrimary === null) {
            showError('saleError', 'تعذر تحويل السعر إلى العملة الأساسية؛ تحقق من سعر الصرف.');
            return;
        }
        var saleOwnerUid = auth && auth.currentUser && auth.currentUser.uid;
        if (!saleOwnerUid) {
            showError('saleError', 'سجّل الدخول قبل تسجيل البيع.');
            return;
        }
        var saleForm = $('saleForm');
        if (saleForm.dataset.belowCostWarningPending === 'true') return;
        var button = saleForm.querySelector('button[type="submit"]');
        var purchasePriceAtSale = editingSale
            ? helpers.finiteNumber(editingSale.purchasePriceAtTime)
            : helpers.finiteNumber(selectedItem.purchasePrice);
        if (purchasePriceAtSale !== null && unitPricePrimary < purchasePriceAtSale - 0.000001) {
            saleForm.dataset.belowCostWarningPending = 'true';
            var confirmedBelowCost;
            try {
                confirmedBelowCost = await confirmBelowCostSale(
                    'سعر البيع للمنتج "' + (selectedItem.name || 'منتج') + '" أقل من سعر الشراء. هل تريد إتمام البيع على أي حال؟'
                );
            } finally {
                saleForm.dataset.belowCostWarningPending = 'false';
            }
            if (!confirmedBelowCost) {
                button.focus();
                return;
            }
        }
        button.disabled = true; showError('saleError', '');
        try {
            if (!editingSale) {
                var guestTrialSale = isGuestTrialUser();
                var cost = helpers.finiteNumber(selectedItem.purchasePrice);
                var secondaryEnabledAtSale = secondaryCurrencyEnabled();
                var sale = { itemId: selectedItem.id, itemName: selectedItem.name, quantity: qty, unitPrice: unitPricePrimary, totalAmount: unitPricePrimary * qty, profit: cost === null ? null : (unitPricePrimary - cost) * qty, purchasePriceAtTime: cost, timestamp: Date.now(), saleCurrency: saleCurrencyMode, exchangeRateAtSale: secondaryEnabledAtSale ? currency.exchangeRate : null, secondaryCurrencyNameAtSale: secondaryEnabledAtSale ? secondaryCurrencyName() : null, secondaryCurrencyEnabledAtSale: secondaryEnabledAtSale, source: SOURCE, saleMode: activeSaleMode, salePriceNameAtSale: activeSaleMode === 'second' ? currency.secondSalePriceName : null, note: String($('saleNote').value || '').trim() };
                sale.saleId = makeMobileSaleId();
                var stockUpdate;
                var inventoryMovements;
                if (guestTrialSale) {
                    stockUpdate = await createGuestSaleAndAdjustInventory(sale);
                    inventoryMovements = [stockUpdate.movement];
                } else {
                    stockUpdate = await createRegisteredSaleAndAdjustInventory(sale);
                    inventoryMovements = [stockUpdate.movement];
                }
                var statsSaved = true, summarySaved = true;
                try { await updateStats(sale.profit); } catch (statsError) { statsSaved = false; console.error('Sale saved but total-profit stats failed:', statsError); }
                try { await synchronizeDailyProfitSummary(sale.saleId); } catch (summaryError) { summarySaved = false; console.error('Sale saved but daily-profit summary failed:', summaryError); }
                var activitySaved = await logMobileActivity('sell', sale, null, inventoryMovements);
                selectedItem.quantity = stockUpdate.quantity;
                upsertSaleLocally(sale); saveCache();
                notify('تم تسجيل البيع بنجاح' + (statsSaved && summarySaved && activitySaved ? '' : '، يلزم التحقق من سجل العمليات أو ملخص الأرباح'));
            } else {
                var diff = qty - oldQty;
                var inventoryMovements = [];
                var newPrice = unitPricePrimary;
                var oldProfit = helpers.profitForSale(editingSale);
                var newProfit = purchasePriceAtSale === null ? null : (newPrice - purchasePriceAtSale) * qty;
                var profitDiff = (newProfit === null ? 0 : newProfit) - (oldProfit === null ? 0 : oldProfit);
                var existingUnitPrice = helpers.finiteNumber(editingSale.unitPrice);
                var secondaryPriceEdited = saleCurrencyMode === 'secondary' &&
                    (existingUnitPrice === null || Math.abs(newPrice - existingUnitPrice) > 0.0000001);
                var updated = stripLegacySaleIdentity(Object.assign({}, editingSale, {
                    saleNumber: stableSaleNumber(editingSale),
                    quantity: qty,
                    note: String($('saleNote').value || '').trim(),
                    unitPrice: newPrice,
                    totalAmount: newPrice * qty,
                    profit: newProfit,
                    saleCurrency: saleCurrencyMode,
                    exchangeRateAtSale: secondaryPriceEdited ? currency.exchangeRate : editingSale.exchangeRateAtSale,
                    secondaryCurrencyNameAtSale: secondaryPriceEdited ? secondaryCurrencyName() : editingSale.secondaryCurrencyNameAtSale,
                    secondaryCurrencyEnabledAtSale: secondaryPriceEdited
                        ? secondaryCurrencyEnabled()
                        : editingSale.secondaryCurrencyEnabledAtSale,
                    updatedAt: Date.now(),
                    source: SOURCE
                }));
                if (isGuestTrialUser()) {
                    if (diff !== 0) {
                        var guestStockUpdate = await updateQuantity(selectedItem.id, -diff);
                        selectedItem.quantity = guestStockUpdate.quantity;
                        inventoryMovements.push(guestStockUpdate.movement);
                    }
                    await userCollection('sales').doc(editingSale.saleId).set(sanitizeFirestoreData(updated));
                } else {
                    var updateResult = await updateRegisteredSaleAndAdjustInventory(updated, diff);
                    if (updateResult.movement) inventoryMovements.push(updateResult.movement);
                    if (updateResult.quantity !== null) selectedItem.quantity = updateResult.quantity;
                }
                var updateStatsSaved = true, updateSummarySaved = true;
                try { await updateStats(profitDiff); } catch (statsError) { updateStatsSaved = false; console.error('Sale updated but total-profit stats failed:', statsError); }
                try { await synchronizeDailyProfitSummary(editingSale.saleId, editingSale); } catch (summaryError) { updateSummarySaved = false; console.error('Sale updated but daily-profit summary failed:', summaryError); }
                var activitySaved = await logMobileActivity('update', updated, editingSale, inventoryMovements);
                replaceSaleLocally(updated); saveCache();
                notify('تم تعديل البيع' + (updateStatsSaved && updateSummarySaved && activitySaved ? '' : '، يلزم التحقق من سجل العمليات أو ملخص الأرباح'));
            }
            closeModal('saleModal'); renderProducts(); renderHistory(); saveUiState();
        } catch (error) { showError('saleError', error.message || 'تعذر حفظ العملية'); }
        button.disabled = false;
    }

    async function updateStats(delta) {
        if (delta) await userCollection('stats').doc('totals').set({ allTimeProfit: databaseFieldValue.increment(delta), updatedAt: Date.now() }, { merge: true });
    }

    function auditSnapshot(value, key) {
        if (key && /(password|passphrase|token|secret|api.?key|authorization|credential)/i.test(key)) return undefined;
        if (key && /^(id|uid|.*Id|.*Uid)$/.test(key)) return undefined;
        if (typeof Blob !== 'undefined' && value instanceof Blob) return value;
        if (key === 'invoiceNumber') return formatInvoiceNumber(value);
        if (key === 'saleNumber') {
            var saleNumber = String(value || '');
            var invoiceMatch = saleNumber.match(/^(?:فاتورة-|Invoice-)(\d+)$/i);
            if (invoiceMatch) return formatInvoiceNumber(invoiceMatch[1]);
            var saleMatch = saleNumber.match(/^(?:بيع-|Sale-)(\d+)$/i);
            return saleMatch ? formatSerialNumber('Sale', saleMatch[1]) : undefined;
        }
        if (value === null || value === undefined || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
        if (value instanceof Date) return value.toISOString();
        if (Array.isArray(value)) return value.map(function (entry) { return auditSnapshot(entry, ''); });
        if (typeof value.toMillis === 'function') return value.toMillis();
        if (typeof value === 'object') {
            var result = {};
            Object.keys(value).forEach(function (childKey) {
                var childValue = auditSnapshot(value[childKey], childKey);
                if (childValue !== undefined) result[childKey] = childValue;
            });
            return result;
        }
        return String(value);
    }

    function currentAuditActor() {
        var currentUser = auth && auth.currentUser ? auth.currentUser : null;
        return {
            uid: currentUser && currentUser.uid || null,
            email: currentUser && currentUser.email || null,
            displayName: currentUser && accountProfile.uid === currentUser.uid ? accountProfile.displayName || '' : currentUser && currentUser.displayName || ''
        };
    }

    function operationNumberPrefix(event) {
        if (event.actionType === 'cancelled') return 'Cancel';
        if ((event.entity === 'sale' || event.entity === 'invoice') && event.actionType === 'updated') return 'Edit';
        if (event.entity === 'sale') return 'SaleEvent';
        if (event.entity === 'invoice') return 'InvoiceEvent';
        var entityPrefixes = {
            item: 'Product',
            category: 'Category',
            settings: 'Settings',
            account: 'Account',
            accountSecurity: 'Security',
            balanceVerification: 'Balance',
            dailyProfitSummary: 'Profit',
            productInvoice: 'ProductInvoice'
        };
        return entityPrefixes[event.entity] || 'Operation';
    }

    function operationCounterReference(prefix) {
        return userCollection('sales').doc('_meta_operation_counter_' + SOURCE + '_' + prefix.toLowerCase());
    }

    function operationLogDocuments(event, logRef) {
        var summaryFields = {
            timestamp: true,
            businessDate: true,
            timeZoneOffsetMinutes: true,
            actionType: true,
            entity: true,
            details: true,
            actor: true,
            eventNumber: true,
            transactionNumber: true,
            relatedTransactionNumber: true,
            source: true
        };
        var summary = { recordType: 'summary' };
        var detail = Object.assign({ recordType: 'detail', summaryId: logRef.id }, event);
        delete detail.timestamp;
        Object.keys(event).forEach(function (key) {
            if (summaryFields[key]) summary[key] = event[key];
        });
        summary.actor = {
            uid: event.actor && event.actor.uid || null,
            displayName: event.actor && event.actor.displayName || ''
        };
        detail.actor = summary.actor;
        return { summary: sanitizeFirestoreData(summary), detail: sanitizeFirestoreData(detail) };
    }

    async function writeOperationLog(event) {
        try {
            var hasBefore = event.before !== null && event.before !== undefined;
            var hasAfter = event.after !== null && event.after !== undefined;
            if (!Array.isArray(event.changes) && hasBefore && hasAfter) {
                event.changes = buildAuditChanges(event.before, event.after);
            }
            if (Array.isArray(event.changes) && hasBefore && hasAfter) {
                delete event.before;
                delete event.after;
            }
            var logTimestamp = Number(event.timestamp);
            if (!Number.isSafeInteger(logTimestamp) || logTimestamp < 1) throw new Error('تاريخ العملية غير صالح؛ تعذر تسجيلها.');
            var reverseTimestamp = String(Number.MAX_SAFE_INTEGER - logTimestamp).padStart(16, '0');
            var logRef = userCollection('activityLog').doc(reverseTimestamp + '_' + userCollection('activityLog').doc().id);
            var detailRef = userCollection('activityLog').doc('_detail_' + logRef.id);
            if (event.eventNumber) {
                var documents = operationLogDocuments(event, logRef);
                await db.runTransaction(function (tx) {
                    tx.set(logRef, documents.summary);
                    tx.set(detailRef, documents.detail);
                });
            } else {
                var prefix = operationNumberPrefix(event);
                var counterRef = operationCounterReference(prefix);
                await db.runTransaction(function (tx) {
                    return tx.get(counterRef).then(function (snapshot) {
                        var counterData = snapshot.exists ? snapshot.data() || {} : {};
                        var currentCounter = snapshot.exists ? Number(counterData.operationCounter) : 0;
                        if (!Number.isSafeInteger(currentCounter) || currentCounter < 0) throw new Error('عداد أرقام العمليات غير صالح.');
                        var operationNumber = currentCounter + 1;
                        if (!Number.isSafeInteger(operationNumber)) throw new Error('وصل عداد أرقام العمليات إلى الحد الأقصى.');
                        tx.set(counterRef, {
                            saleId: counterRef.id,
                            type: 'operation-counter',
                            prefix: prefix,
                            source: SOURCE,
                            timestamp: 0,
                            operationCounter: operationNumber,
                            updatedAt: Date.now()
                        }, { merge: true });
                        var documents = operationLogDocuments(Object.assign({}, event, {
                            eventNumber: formatSerialNumber(prefix, operationNumber)
                        }), logRef);
                        tx.set(logRef, documents.summary);
                        tx.set(detailRef, documents.detail);
                    });
                });
            }
            return true;
        } catch (error) {
            console.error('Unable to write operation log:', error);
            return false;
        }
    }

    function recordDataChange(actionType, entity, entityId, details, before, after) {
        var now = Date.now();
        return writeOperationLog({
            timestamp: now,
            businessDate: dayKey(now),
            timeZoneOffsetMinutes: 180,
            actionType: actionType,
            entity: entity,
            entityId: entityId || null,
            details: details,
            actor: currentAuditActor(),
            before: before === null || before === undefined ? null : auditSnapshot(before),
            after: after === null || after === undefined ? null : auditSnapshot(after),
            source: SOURCE
        });
    }

    async function saveBulkProductInvoice(prepared, traderName, note, referenceImages) {
        var storedLocalImages = [];
        try {
            for (var imageIndex = 0; imageIndex < (Array.isArray(referenceImages) ? referenceImages.length : 0); imageIndex += 1) {
                var referenceImage = referenceImages[imageIndex];
                if (!referenceImage || referenceImage.local !== true || !referenceImage.blob || !referenceImage.localId) continue;
                referenceImage.localId = await makeLocalProductImageId(referenceImage.blob);
                var stageToken = await saveLocalImageBlob(auth.currentUser.uid, referenceImage.localId, referenceImage.blob);
                storedLocalImages.push({ localId: referenceImage.localId, token: stageToken });
            }
        } catch (storageError) {
            throw storageError;
        }
        var timestamp = Date.now();
        var counterRef = operationCounterReference('ProductInvoice');
        var itemsCollection = userCollection('items');
        var itemRefs = prepared.products.map(function (product) {
            return product.isRegistered ? itemsCollection.doc(product.itemId) : itemsCollection.doc();
        });
        var logCollection = userCollection('activityLog');
        var reverseTimestamp = String(Number.MAX_SAFE_INTEGER - timestamp).padStart(16, '0');
        var logRef = logCollection.doc(reverseTimestamp + '_' + logCollection.doc().id);
        var invoicesCollection = userCollection('purchaseInvoices');
        var invoiceRef = invoicesCollection.doc(reverseTimestamp + '_' + invoicesCollection.doc().id);
        var invoiceDetailRef = invoicesCollection.doc('_detail_' + invoiceRef.id);
        var totalQuantity = prepared.products.reduce(function (total, product) {
            return total + (number(product.quantity) || 0);
        }, 0);
        var operationSummary = 'الإجمالي: ' + money(prepared.totalPurchaseAmount) + ' ' + prepared.currencyNameAtEntry +
            ' · عدد الأصناف: ' + money(prepared.products.length) +
            ' · عدد القطع: ' + money(totalQuantity);
        var after = {
            traderName: traderName || '',
            note: note || '',
            referenceImages: Array.isArray(referenceImages) ? referenceImages.map(function (image) {
                if (!image || image.local !== true) return image;
                return {
                    local: true,
                    localKey: registeredLocalImageBlobStateKey(image.localId),
                    contentType: image.contentType || 'image/jpeg'
                };
            }) : [],
            currencyMode: prepared.currencyMode,
            currencyNameAtEntry: prepared.currencyNameAtEntry,
            secondaryCurrencyNameAtEntry: prepared.secondaryCurrencyNameAtEntry,
            exchangeRateAtEntry: prepared.exchangeRateAtEntry,
            totalPurchaseAmount: prepared.totalPurchaseAmount,
            products: prepared.products.map(function (product) {
                return {
                    itemId: product.isRegistered ? product.itemId : null,
                    isRegistered: Boolean(product.isRegistered),
                    name: product.name,
                    note: product.note,
                    quantity: product.quantity,
                    purchasePrice: product.purchasePriceInput,
                    purchaseCurrencyMode: product.purchaseCurrencyMode,
                    purchaseCurrencyNameAtEntry: product.purchaseCurrencyNameAtEntry,
                    purchasePriceExchangeRateAtEntry: product.purchaseExchangeRateAtEntry
                };
            })
        };
        var event = {
            timestamp: timestamp,
            businessDate: dayKey(timestamp),
            timeZoneOffsetMinutes: 180,
            actionType: 'created',
            entity: 'purchaseInvoice',
            details: operationSummary,
            actor: currentAuditActor(),
            source: SOURCE
        };
        var savedItems;
        try {
            savedItems = await db.runTransaction(function (tx) {
            return tx.get(counterRef).then(function (snapshot) {
                var counterData = snapshot.exists ? snapshot.data() || {} : {};
                var currentCounter = snapshot.exists ? Number(counterData.operationCounter) : 0;
                if (!Number.isSafeInteger(currentCounter) || currentCounter < 0) throw new Error('عداد أرقام العمليات غير صالح؛ لم تُحفظ المنتجات.');
                var nextCounter = currentCounter + 1;
                if (!Number.isSafeInteger(nextCounter)) throw new Error('وصل عداد أرقام العمليات إلى الحد الأقصى؛ لم تُحفظ المنتجات.');
                return Promise.all(prepared.products.map(function (product, index) {
                    return product.isRegistered ? tx.get(itemRefs[index]) : Promise.resolve(null);
                })).then(function (itemSnapshots) {
                    var committedItems = prepared.products.map(function (product, index) {
                        if (!product.isRegistered) {
                            var newProductData = {
                                name: product.name,
                                note: product.note,
                                location: '',
                                categoryId: null,
                                categoryName: '',
                                images: [],
                                purchasePrice: product.purchasePrice,
                                salePrice: product.salePrice,
                                quantity: product.quantity,
                                createdAt: timestamp,
                                updatedAt: timestamp
                            };
                            tx.set(itemRefs[index], newProductData);
                            return Object.assign({ id: itemRefs[index].id }, newProductData);
                        }
                        var itemSnapshot = itemSnapshots[index];
                        if (!itemSnapshot || !itemSnapshot.exists) throw new Error('المنتج المسجل «' + product.name + '» لم يعد موجودًا؛ لم تُحفظ الفاتورة.');
                        var currentItem = itemSnapshot.data() || {};
                        if (normalizeProductName(currentItem.name) !== normalizeProductName(product.name)) {
                            throw new Error('تم تغيير اسم المنتج «' + product.name + '»؛ حدّث قائمة المنتجات وحاول مجددًا.');
                        }
                        var currentQuantity = number(currentItem.quantity);
                        if (currentQuantity === null || currentQuantity < 0) throw new Error('كمية المنتج المسجل «' + product.name + '» غير صالحة؛ لم تُحفظ الفاتورة.');
                        var newQuantity = currentQuantity + product.quantity;
                        if (!Number.isFinite(newQuantity)) throw new Error('الكمية الجديدة للمنتج «' + product.name + '» تتجاوز القيمة المسموح بها.');
                        var updateData = {
                            purchasePrice: product.purchasePrice,
                            salePrice: product.salePrice,
                            quantity: newQuantity,
                            updatedAt: timestamp
                        };
                        tx.update(itemRefs[index], updateData);
                        return Object.assign({}, currentItem, updateData, { id: itemRefs[index].id });
                    });
                    tx.set(counterRef, {
                        saleId: counterRef.id,
                        type: 'operation-counter',
                        prefix: 'ProductInvoice',
                        source: SOURCE,
                        timestamp: 0,
                        operationCounter: nextCounter,
                        updatedAt: timestamp
                    }, { merge: true });
                    var eventNumber = formatSerialNumber('ProductInvoice', nextCounter);
                    var loggedEvent = Object.assign({}, event, { eventNumber: eventNumber });
                    var logDocuments = operationLogDocuments(loggedEvent, logRef);
                    tx.set(logRef, logDocuments.summary);
                    tx.set(invoiceRef, sanitizeFirestoreData({
                        recordType: 'summary',
                        timestamp: timestamp,
                        businessDate: event.businessDate,
                        timeZoneOffsetMinutes: event.timeZoneOffsetMinutes,
                        actionType: 'created',
                        eventNumber: eventNumber,
                        traderName: traderName || '',
                        totalPurchaseAmount: prepared.totalPurchaseAmount,
                        currencyNameAtEntry: prepared.currencyNameAtEntry,
                        productCount: prepared.products.length,
                        totalQuantity: totalQuantity,
                        source: SOURCE
                    }));
                    tx.set(invoiceDetailRef, sanitizeFirestoreData({
                        recordType: 'detail',
                        summaryId: invoiceRef.id,
                        after: auditSnapshot(after),
                        source: SOURCE
                    }));
                    return committedItems;
                });
            });
            });
        } catch (writeError) {
            if (storedLocalImages.length) {
                console.warn('Purchase invoice save result could not be confirmed; retained local images in case Firestore committed the write.');
            }
            throw writeError;
        }
        try {
            await commitLocalImageBlobs(auth.currentUser.uid, storedLocalImages);
        } catch (commitError) {
            console.error('Unable to finalize saved purchase invoice images:', commitError);
        }
        return { items: savedItems };
    }

    window.xmetalRecordDataChange = recordDataChange;

    async function logMobileActivity(action, sale, before, inventoryMovements) {
        var saleRecord = sale || {};
        var isInvoice = saleRecord.type === 'invoice';
        var saleNumber = stableSaleNumber(saleRecord);
        var transactionNumber = saleNumber === 'غير محدد' ? null : saleNumber;
        var entityName = isInvoice
            ? 'فاتورة مبيعات ' + saleNumber
            : saleRecord.itemName || saleRecord.name || 'منتج';
        var actionLabels = { sell: 'إنشاء', update: 'تعديل', cancel: 'إلغاء' };
        var after = action === 'cancel' ? Object.assign({}, saleRecord, { status: 'cancelled' }) : saleRecord;
        var beforeSnapshot = before ? auditSnapshot(stripLegacySaleIdentity(before)) : null;
        var afterSnapshot = auditSnapshot(stripLegacySaleIdentity(after));
        if (action === 'cancel' && beforeSnapshot && !beforeSnapshot.status) beforeSnapshot.status = 'completed';
        var cancelDetails = action === 'cancel'
            ? ' وإعادة ' + (number(saleRecord.quantity) || 0) + ' قطعة إلى المخزون'
            : '';
        return writeOperationLog({
            timestamp: Date.now(),
            businessDate: dayKey(Date.now()),
            timeZoneOffsetMinutes: 180,
            actionType: action === 'sell' ? 'created' : action === 'cancel' ? 'cancelled' : 'updated',
            entity: isInvoice ? 'invoice' : 'sale',
            entityId: saleRecord.saleId || null,
            details: actionLabels[action] + ' ' + entityName + cancelDetails,
            actor: currentAuditActor(),
            eventNumber: action === 'sell' ? transactionNumber : null,
            transactionNumber: transactionNumber,
            relatedTransactionNumber: action === 'cancel' || action === 'update' ? transactionNumber : null,
            saleId: saleRecord.saleId || null,
            inventoryMovements: Array.isArray(inventoryMovements)
                ? inventoryMovements
                : action === 'sell' && Array.isArray(saleRecord.initialStockMovements)
                    ? saleRecord.initialStockMovements
                    : [],
            before: beforeSnapshot,
            after: afterSnapshot,
            source: SOURCE
        });
    }

    function auditIsObject(value) {
        return value !== null && typeof value === 'object' && !Array.isArray(value);
    }

    function auditObjectsById(values) {
        return values.every(function (value) {
            return auditIsObject(value) && (value.id !== undefined || value.itemId !== undefined || value.categoryId !== undefined);
        });
    }

    function auditObjectId(value) {
        return String(value.id !== undefined ? value.id : value.itemId !== undefined ? value.itemId : value.categoryId);
    }

    function buildAuditChanges(before, after) {
        var changes = [];
        var ignoredFields = { id: true, updatedAt: true, source: true, pending: true, syncStatus: true, dailyProfitDayKey: true, dailyProfitApplied: true, dailyProfitSummaryOwnerUid: true };

        function visit(previous, next, path, hasPrevious, hasNext) {
            if (hasPrevious && hasNext && previous === next) return;

            if (Array.isArray(previous) && Array.isArray(next)) {
                if (!auditObjectsById(previous) || !auditObjectsById(next)) {
                    if (JSON.stringify(previous) !== JSON.stringify(next)) {
                        changes.push({ path: path.slice(), hasBefore: true, before: previous, hasAfter: true, after: next });
                    }
                    return;
                }
                var previousById = Object.create(null), nextById = Object.create(null);
                previous.forEach(function (entry) { previousById[auditObjectId(entry)] = entry; });
                next.forEach(function (entry) { nextById[auditObjectId(entry)] = entry; });
                Array.from(new Set(Object.keys(previousById).concat(Object.keys(nextById)))).forEach(function (id) {
                    var oldEntry = previousById[id], newEntry = nextById[id];
                    var entry = newEntry || oldEntry;
                    var entryName = entry.itemName || entry.name || id;
                    visit(oldEntry, newEntry, path.concat('@' + entryName), oldEntry !== undefined, newEntry !== undefined);
                });
                return;
            }

            if ((auditIsObject(previous) || !hasPrevious) && (auditIsObject(next) || !hasNext)) {
                var oldObject = auditIsObject(previous) ? previous : {};
                var newObject = auditIsObject(next) ? next : {};
                var keys = Array.from(new Set(Object.keys(oldObject).concat(Object.keys(newObject))));
                keys.forEach(function (key) {
                    if (ignoredFields[key]) return;
                    var oldHasKey = hasPrevious && Object.prototype.hasOwnProperty.call(oldObject, key);
                    var newHasKey = hasNext && Object.prototype.hasOwnProperty.call(newObject, key);
                    visit(oldObject[key], newObject[key], path.concat(key), oldHasKey, newHasKey);
                });
                return;
            }

            if (!hasPrevious || !hasNext || previous !== next) {
                changes.push({
                    path: path.slice(),
                    hasBefore: hasPrevious,
                    before: previous,
                    hasAfter: hasNext,
                    after: next
                });
            }
        }

        visit(before, after, [], before !== null && before !== undefined, after !== null && after !== undefined);
        return changes;
    }

    function auditFieldLabel(key) {
        var labels = {
            id: 'المعرّف', saleId: 'رقم عملية البيع', itemId: 'رقم المنتج', categoryId: 'رقم الفئة',
            invoiceNumber: 'رقم الفاتورة', name: 'الاسم', itemName: 'اسم المنتج', categoryName: 'اسم الفئة',
            quantity: 'الكمية', unitPrice: 'سعر القطعة بالدولار', salePrice: 'سعر البيع بالدولار', purchasePrice: 'سعر الشراء بالدولار',
            purchasePriceAtTime: 'سعر الشراء وقت البيع بالدولار', totalAmount: 'إجمالي المبلغ بالدولار', profit: 'الربح بالدولار',
            profitPrimary: 'الربح بالدولار', profitSecondary: 'الربح بالعملة الثانية', salesPrimary: 'المبيعات بالدولار',
            salesSecondary: 'المبيعات بالعملة الثانية', saleCurrency: 'عملة البيع', exchangeRate: 'سعر الصرف',
            exchangeRateAtSale: 'سعر الصرف وقت البيع',
            secondaryCurrencyEnabledAtSale: 'العملة الثانوية مفعلة وقت البيع',
            timestamp: 'التاريخ والوقت', createdAt: 'تاريخ الإنشاء',
            updatedAt: 'تاريخ التحديث', cancelledAt: 'تاريخ الإلغاء', businessDate: 'تاريخ العمل',
            status: 'الحالة', type: 'النوع', location: 'مكان المنتج', images: 'الصور', image: 'الصورة',
            traderName: 'اسم التاجر',
            category: 'الفئة', products: 'المنتجات', referenceImages: 'صور مرجعية', selectedProductIds: 'المنتجات المحددة',
            enabled: 'التفعيل', secondaryCurrencyEnabled: 'تفعيل العملة الثانية',
            secondaryCurrencyName: 'اسم العملة الثانية', secondaryCurrencySymbol: 'رمز العملة الثانية',
            defaultPurchaseCurrency: 'عملة الشراء الافتراضية', defaultInputCurrency: 'عملة الإدخال الافتراضية',
            defaultSaleCurrency: 'عملة البيع الافتراضية', defaultPriceDisplayCurrency: 'عملة عرض الأسعار',
            secondSalePriceEnabled: 'تفعيل سعر البيع الثاني', secondSalePriceName: 'اسم سعر البيع الثاني',
            secondSalePriceMode: 'طريقة تحديد سعر البيع الثاني', secondSalePricePercent: 'نسبة سعر البيع الثاني',
            mismatchCount: 'عدد الاختلافات', missingMarkerCount: 'عدد عمليات البيع غير المرتبطة بالملخص',
            dayCount: 'عدد الأيام', saleCount: 'عدد عمليات البيع', phoneNumber: 'رقم الهاتف',
            displayName: 'اسم المستخدم', email: 'البريد الإلكتروني', address: 'العنوان',
            offerings: 'الخدمات', details: 'التفاصيل', contacts: 'وسائل التواصل', socialLinks: 'روابط التواصل',
            url: 'الرابط', title: 'العنوان', value: 'القيمة', primary: 'أساسي', categorySettings: 'إعدادات الفئات',
            currencySettings: 'إعدادات العملات', needsReconciliation: 'يتطلب مراجعة', ownerUid: 'معرّف المالك',
            source: 'مصدر العملية', actor: 'منفذ العملية', uid: 'معرّف المستخدم',
            verificationCompleted: 'اكتمل التحقق بعد الإصلاح', invoiceItems: 'منتجات الفاتورة',
            transactionNumber: 'رقم البيع أو الفاتورة', relatedTransactionNumber: 'العملية المرتبطة',
            saleNumber: 'رقم البيع الثابت', relatedSaleNumber: 'رقم البيع المرتبط',
            stockBefore: 'المخزون قبل العملية', stockAfter: 'المخزون بعد العملية',
            quantityChanged: 'التغير في الكمية',
            note: 'الملاحظة', currencyMode: 'عملة الإدخال', currencyNameAtEntry: 'اسم العملة وقت الإدخال',
            exchangeRateAtEntry: 'سعر الصرف وقت الإدخال', totalPurchaseAmount: 'إجمالي سعر الشراء',
            discount: 'الخصم', discountAmount: 'قيمة الخصم',
            passwordChanged: 'تغيير كلمة المرور'
        };
        return labels[key] || String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ');
    }

    function auditPathLabel(path) {
        return (path || []).map(function (segment) {
            return segment.charAt(0) === '@' ? 'منتج: ' + segment.slice(1) : auditFieldLabel(segment);
        }).join(' · ') || 'البيانات';
    }

    function auditValueMarkup(value, key) {
        if (value === null || value === undefined || value === '') return '<span>غير محدد</span>';
        if (Array.isArray(value)) {
            if (!value.length) return '<span>لا يوجد</span>';
            return '<ul>' + value.map(function (entry) {
                return '<li>' + (entry && typeof entry === 'object' ? auditDetailsMarkup(entry) : auditValueMarkup(entry, key)) + '</li>';
            }).join('') + '</ul>';
        }
        if (typeof value === 'object') return auditDetailsMarkup(value);
        if (typeof value === 'boolean') return '<span>' + (value ? 'نعم' : 'لا') + '</span>';
        if (typeof value === 'number' && /(?:At|timestamp)$/.test(key || '') && value > 100000000000) {
            return '<span>' + esc(date(value)) + '</span>';
        }
        if (typeof value === 'number' && /(?:Price|Amount|Profit|Primary|Secondary)$/.test(key || '')) {
            var unit = /Secondary$/.test(key || '') ? secondaryCurrencyName() : '$';
            return '<span>' + esc(String(value) + ' ' + unit) + '</span>';
        }
        if (key === 'status') {
            var statusLabels = { cancelled: 'ملغاة', completed: 'مكتملة', pending: 'قيد الانتظار' };
            if (statusLabels[value]) value = statusLabels[value];
        } else if (key === 'type' && value === 'invoice') {
            value = 'فاتورة';
        } else if (/Currency$/.test(key || '') && (value === 'primary' || value === 'secondary')) {
            value = value === 'primary' ? 'الدولار' : secondaryCurrencyName();
        }
        if (typeof value === 'string') value = value.replace(/Invoice-/gi, '');
        return '<span>' + esc(String(value)) + '</span>';
    }

    function auditDetailsMarkup(value) {
        if (Array.isArray(value)) return auditValueMarkup(value, '');
        if (!value || typeof value !== 'object') return auditValueMarkup(value, '');
        var fields = Object.keys(value);
        if (!fields.length) return '<span>لا توجد تفاصيل</span>';
        return '<dl>' + fields.map(function (key) {
            return '<div><dt>' + esc(auditFieldLabel(key)) + '</dt><dd>' + auditValueMarkup(value[key], key) + '</dd></div>';
        }).join('') + '</dl>';
    }

    function auditChangeMarkup(change) {
        var beforeValue = change.hasBefore
            ? auditValueMarkup(change.before, (change.path || []).slice(-1)[0])
            : '<span>لا توجد قيمة سابقة</span>';
        var afterValue = change.hasAfter
            ? auditValueMarkup(change.after, (change.path || []).slice(-1)[0])
            : '<span>أزيلت هذه القيمة</span>';
        return '<div class="operations-log-change"><strong>' + esc(auditPathLabel(change.path)) + '</strong>' +
            '<div><small>قبل</small>' + beforeValue + '</div><div><small>بعد</small>' + afterValue + '</div></div>';
    }

    function operationLogDetailsMarkup(record) {
        var hasBefore = record.before !== null && record.before !== undefined;
        var hasAfter = record.after !== null && record.after !== undefined;
        if (record.entity === 'productInvoice' && hasAfter) {
            var invoice = record.after || {};
            var products = Array.isArray(invoice.products) ? invoice.products : [];
            var currencyName = String(invoice.currencyNameAtEntry || '$');
            var traderName = typeof invoice.traderName === 'string' ? invoice.traderName.trim() : '';
            var note = typeof invoice.note === 'string' ? invoice.note.trim() : '';
            var referenceImages = Array.isArray(invoice.referenceImages) ? invoice.referenceImages : [];
            var referenceImageOwner = { id: 'product-invoice-' + String(record.eventNumber || record.timestamp || 'unknown') };
            var rows = products.map(function (product) {
                var productCurrency = product && product.purchaseCurrencyNameAtEntry
                    ? String(product.purchaseCurrencyNameAtEntry)
                    : product && product.purchaseCurrencyMode === 'secondary'
                        ? String(invoice.secondaryCurrencyNameAtEntry || currencyName)
                        : currencyName;
                return '<tr><td>' + esc(product && product.name || 'منتج') + '</td><td>' + esc(money(product && product.quantity)) + '</td><td>' + esc(money(product && product.purchasePrice)) + ' ' + esc(productCurrency) + '</td></tr>';
            }).join('');
            var exchangeRate = number(invoice.exchangeRateAtEntry);
            var hasSecondaryPurchase = invoice.currencyMode === 'secondary' || products.some(function (product) {
                return product && product.purchaseCurrencyMode === 'secondary';
            });
            var exchangeMarkup = hasSecondaryPurchase && exchangeRate !== null
                ? '<p class="operations-log-product-invoice-rate">سعر الصرف وقت الإضافة: 1 $ = ' + esc(money(exchangeRate)) + ' ' + esc(invoice.secondaryCurrencyNameAtEntry || currencyName) + '</p>'
                : '';
            var referenceImagesMarkup = referenceImages.map(function (image, index) {
                var imageUrl = productImageUrl(referenceImageOwner, image, index);
                if (!imageUrl && image && image.mediaMissing === true) {
                    return '<span class="operations-log-product-invoice-image-missing">الصورة المرجعية ' + (index + 1) + ' غير متاحة في النسخة</span>';
                }
                if (!imageUrl) return '';
                return '<a class="operations-log-product-invoice-image" href="' + esc(imageUrl) + '" target="_blank" rel="noopener noreferrer" aria-label="عرض صورة الفاتورة المرجعية ' + (index + 1) + '">' +
                    '<img src="' + esc(imageUrl) + '" alt="صورة الفاتورة المرجعية ' + (index + 1) + '" loading="lazy"></a>';
            }).join('');
            return '<details><summary>تفاصيل المنتجات المضافة (' + products.length + ')</summary>' +
                (traderName ? '<p class="operations-log-product-invoice-trader">اسم التاجر: ' + esc(traderName) + '</p>' : '') +
                (note ? '<p class="operations-log-product-invoice-note">الملاحظة: ' + esc(note) + '</p>' : '') +
                (referenceImagesMarkup ? '<div class="operations-log-product-invoice-images">' + referenceImagesMarkup + '</div>' : '') +
                '<div class="operations-log-product-invoice-table-wrap"><table class="operations-log-product-invoice-table"><thead><tr><th>المنتج</th><th>الكمية</th><th>سعر الشراء</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
                '<p class="operations-log-product-invoice-total">إجمالي الفاتورة: ' + esc(money(invoice.totalPurchaseAmount)) + ' ' + esc(currencyName) + '</p>' + exchangeMarkup + '</details>';
        }
        if (record.entity === 'accountSecurity') {
            return '<details><summary>تفاصيل الأمان</summary><p>تم تغيير كلمة مرور الحساب. لا تُخزّن كلمة المرور ولا تُعرض في سجل العمليات.</p></details>';
        }
        if (record.entity === 'dailyProfitSummary' && !Array.isArray(record.changes)) {
            var oldResult = hasBefore
                ? '<details><summary>نتيجة التحقق قبل الإصلاح</summary>' + auditDetailsMarkup(record.before) + '</details>'
                : '';
            var oldRepair = hasAfter
                ? '<details><summary>المعلومات المسجلة بعد الإصلاح</summary>' + auditDetailsMarkup(record.after) + '</details>'
                : '';
            return oldResult + oldRepair;
        }
        if (record.actionType === 'created' && hasAfter) {
            return '<details><summary>تفاصيل الإضافة</summary>' + auditDetailsMarkup(record.after) + '</details>';
        }
        if (record.actionType === 'deleted' && hasBefore) {
            return '<details><summary>البيانات المحذوفة</summary>' + auditDetailsMarkup(record.before) + '</details>';
        }
        if (!hasBefore && hasAfter) {
            return '<details><summary>البيانات المسجلة</summary>' + auditDetailsMarkup(record.after) + '</details>';
        }
        if (hasBefore && !hasAfter) {
            return '<details><summary>البيانات قبل العملية</summary>' + auditDetailsMarkup(record.before) + '</details>';
        }
        var beforeSnapshot = record.before;
        if (record.actionType === 'cancelled' && !Array.isArray(record.changes) && beforeSnapshot && !beforeSnapshot.status) {
            beforeSnapshot = Object.assign({}, beforeSnapshot, { status: 'completed' });
        }
        var changes = Array.isArray(record.changes) ? record.changes : buildAuditChanges(beforeSnapshot, record.after);
        if (!changes.length) return hasBefore || hasAfter ? '<details><summary>التفاصيل</summary><p>لم تتغير الحقول المسجلة.</p></details>' : '';
        var title = record.actionType === 'created'
            ? 'تفاصيل الإضافة'
            : record.actionType === 'deleted'
                ? 'البيانات قبل الحذف'
                : record.actionType === 'cancelled'
                    ? 'ما تغيّر عند الإلغاء'
                    : 'الحقول التي تغيّرت';
        var cancellationEffect = '';
        if (record.actionType === 'cancelled' && record.before && number(record.before.quantity) > 0 && !/إلى المخزون/.test(record.details || '')) {
            cancellationEffect = '<p class="operations-log-effect">أثر الإلغاء: تمت إعادة ' + esc(money(record.before.quantity)) + ' قطعة إلى المخزون.</p>';
        }
        return cancellationEffect + '<details><summary>' + esc(title + ' (' + changes.length + ')') + '</summary><div class="operations-log-changes">' +
            changes.map(auditChangeMarkup).join('') + '</div></details>';
    }

    function operationLogTransactionNumber(record) {
        if (record.entity !== 'sale' && record.entity !== 'invoice') return '';
        var storedNumber = record.transactionNumber || record.relatedTransactionNumber || record.saleNumber || record.relatedSaleNumber;
        if (storedNumber) {
            if (record.entity === 'invoice') {
                var legacyInvoiceMatch = String(storedNumber).match(/^(?:فاتورة-|Invoice-)(\d+)$/i);
                return legacyInvoiceMatch ? formatInvoiceNumber(legacyInvoiceMatch[1]) : '';
            }
            var legacySaleMatch = String(storedNumber).match(/^(?:بيع-|Sale-)(\d+)$/i);
            return legacySaleMatch ? formatSerialNumber('Sale', legacySaleMatch[1]) : '';
        }
        var snapshot = record.after || record.before || {};
        if (snapshot.saleNumber || snapshot.invoiceNumber) return stableSaleNumber(snapshot);
        if (record.entity === 'invoice') {
            var invoiceNumberChange = (record.changes || []).find(function (change) {
                return Array.isArray(change.path) && change.path[change.path.length - 1] === 'invoiceNumber' && change.hasAfter;
            });
            var invoiceNumber = invoiceNumberChange && Number(invoiceNumberChange.after);
            return Number.isSafeInteger(invoiceNumber) && invoiceNumber > 0
                ? formatInvoiceNumber(invoiceNumber)
                : '';
        }
        return '';
    }

    function operationLogInventoryMarkup(record) {
        var inventoryMovements = Array.isArray(record.inventoryMovements) ? record.inventoryMovements : [];
        var movementTitle = record.actionType === 'cancelled'
            ? 'حركة المخزون عند الإلغاء'
            : record.actionType === 'updated'
                ? 'حركة المخزون عند تعديل البيع'
                : 'حركة المخزون عند البيع';
        var inventoryHtml = inventoryMovements.length
            ? '<details class="operations-log-inventory"><summary>' + esc(movementTitle) + '</summary><div class="operations-log-stock-changes">' +
                inventoryMovements.map(function (movement) {
                    var delta = Number(movement.quantityChanged) || 0;
                    var deltaLabel = (delta > 0 ? '+' : '') + String(delta) + ' قطعة';
                    var beforeLabel = record.actionType === 'cancelled' ? 'المخزون قبل الإلغاء' : record.actionType === 'updated' ? 'المخزون قبل التعديل' : 'المخزون قبل البيع';
                    var afterLabel = record.actionType === 'cancelled' ? 'المخزون بعد الإلغاء' : record.actionType === 'updated' ? 'المخزون بعد التعديل' : 'المخزون بعد البيع';
                    var stockBefore = movement.stockBefore === null || movement.stockBefore === undefined ? 'غير مسجل' : String(movement.stockBefore);
                    var stockAfter = movement.stockAfter === null || movement.stockAfter === undefined ? 'غير مسجل' : String(movement.stockAfter);
                    return '<article><strong>' + esc(movement.itemName || 'منتج') + '</strong><span>' + esc(beforeLabel) + ': ' + esc(stockBefore) + ' قطعة</span><span>' + esc(afterLabel) + ': ' + esc(stockAfter) + ' قطعة</span><span>التغير: ' + esc(deltaLabel) + '</span></article>';
                }).join('') + '</div></details>'
            : '';
        return inventoryHtml;
    }

    function operationLogRecordDetails(record) {
        var details = operationLogInventoryMarkup(record) + operationLogDetailsMarkup(record);
        return details || '<p>لا توجد تفاصيل إضافية لهذه العملية.</p>';
    }

    function renderOperationLogRecord(doc, sequenceNumber) {
        var record = doc.data() || {};
        operationsLogSummaries[doc.id] = record;
        var actionLabels = { created: 'إنشاء', updated: 'تعديل', cancelled: 'إلغاء', deleted: 'حذف' };
        var entityLabels = { sale: 'بيع فردي', invoice: 'فاتورة', item: 'منتج', productInvoice: 'فاتورة مشتريات', purchaseInvoice: 'فاتورة مشتريات', category: 'فئة', settings: 'إعدادات', account: 'الحساب', accountSecurity: 'أمان الحساب', balanceVerification: 'تحقق رصيد', dailyProfitSummary: 'ملخص الأرباح' };
        var actorName = record.actor && record.actor.displayName && !/@/.test(record.actor.displayName)
            ? record.actor.displayName
            : 'المستخدم الحالي';
        var isPurchaseInvoice = record.entity === 'productInvoice' || record.entity === 'purchaseInvoice';
        var operationNumber = record.eventNumber || 'غير مرقم';
        var transactionNumber = operationLogTransactionNumber(record);
        var transactionLabel = record.actionType === 'cancelled' || record.actionType === 'updated'
            ? 'مرتبط بـ'
            : record.entity === 'invoice' ? 'رقم الفاتورة' : 'رقم البيع';
        var transactionMarkup = transactionNumber && transactionNumber !== operationNumber
            ? '<small class="operations-log-sale-number">' + transactionLabel + ': ' + esc(transactionNumber) + '</small>'
            : '';
        var title = isPurchaseInvoice
            ? 'إضافة فاتورة'
            : (actionLabels[record.actionType] || record.actionType || 'عملية') + ' · ' + (entityLabels[record.entity] || record.entity || 'بيانات');
        var details = record.entity === 'productInvoice'
            ? 'فاتورة مشتريات سابقة؛ تفاصيلها محفوظة في سجل الفواتير.'
            : record.details || 'تغيير بيانات';
        var detailMarkup = isPurchaseInvoice
            ? ''
            : '<button class="operations-log-detail-button" type="button" data-operation-detail-id="' + esc(doc.id) + '" aria-expanded="false">عرض التفاصيل</button><div class="operations-log-detail-content" hidden></div>';
        return '<article class="operations-log-record"><header><strong class="operations-log-heading"><span class="records-sequence" aria-label="العملية رقم ' + sequenceNumber + '">' + sequenceNumber + '</span><span>' + esc(title) + '</span></strong><time>' + esc(date(record.timestamp)) + '</time></header>' +
            '<p>' + esc(String(details).replace(/Invoice-/gi, '')) + '</p><small>بواسطة: ' + esc(actorName) + '</small><small class="operations-log-event-number">رقم العملية: ' + esc(operationNumber) + '</small>' + transactionMarkup + detailMarkup + '</article>';
    }

    function renderPurchaseInvoiceRecord(doc, sequenceNumber) {
        var record = doc.data() || {};
        purchaseInvoiceSummaries[doc.id] = record;
        var amount = number(record.totalPurchaseAmount);
        var totalLabel = amount === null ? '—' : money(amount) + ' ' + String(record.currencyNameAtEntry || '$');
        var detailsAvailable = record.detailsAvailable !== false;
        var traderName = typeof record.traderName === 'string' ? record.traderName.trim() : '';
        var eventNumber = String(record.eventNumber || '').replace(/^ProductInvoice-/i, '').trim();
        return '<article class="operations-log-record purchase-invoice-record"><header><strong class="purchase-invoice-heading"><span class="records-sequence" aria-label="الفاتورة رقم ' + sequenceNumber + '">' + sequenceNumber + '</span><span>فاتورة مشتريات · ' + esc(eventNumber || 'بدون رقم') + '</span></strong><time>' + esc(date(record.timestamp)) + '</time></header>' +
            (traderName ? '<p class="purchase-invoice-trader">التاجر: ' + esc(traderName) + '</p>' : '') +
            '<div class="purchase-invoice-summary"><div><small>الإجمالي</small><strong>' + esc(totalLabel) + '</strong></div><div><small>عدد الأصناف</small><strong>' + esc(money(record.productCount)) + '</strong></div><div><small>عدد القطع</small><strong>' + esc(money(record.totalQuantity)) + '</strong></div></div>' +
            (detailsAvailable
                ? '<button class="operations-log-detail-button" type="button" data-purchase-invoice-detail-id="' + esc(doc.id) + '" aria-expanded="false">عرض تفاصيل الفاتورة</button><div class="operations-log-detail-content" hidden></div>'
                : '<p class="purchase-invoice-missing-details">تعذر استعادة تفاصيل هذه الفاتورة القديمة.</p>') + '</article>';
    }

    async function migrateLegacyPurchaseInvoices() {
        var user = auth && auth.currentUser ? auth.currentUser : null;
        if (!user || !user.uid || !db) throw new Error('تعذر تحديد المستخدم أو الاتصال بقاعدة البيانات.');
        var uid = user.uid;
        if (purchaseInvoiceMigrationPromise && purchaseInvoiceMigrationUid === uid) {
            await purchaseInvoiceMigrationPromise;
            return;
        }
        var invoicesCollection = userCollection('purchaseInvoices');
        var activityCollection = userCollection('activityLog');
        var migrationMarker = invoicesCollection.doc('_meta_legacy_product_invoices_v1');
        purchaseInvoiceMigrationUid = uid;
        var migration = (async function () {
            var markerSnapshot = await migrationMarker.get();
            if (markerSnapshot.exists) return;
            var legacySnapshot = await activityCollection.where('entity', '==', 'productInvoice').get();
            var legacySummaries = legacySnapshot.docs.filter(function (doc) {
                return (doc.data() || {}).recordType === 'summary';
            });
            for (var startIndex = 0; startIndex < legacySummaries.length; startIndex += 100) {
                var legacyChunk = legacySummaries.slice(startIndex, startIndex + 100);
                var detailSnapshots = await Promise.all(legacyChunk.map(function (legacyDoc) {
                    return activityCollection.doc('_detail_' + legacyDoc.id).get();
                }));
                var batch = db.batch();
                legacyChunk.forEach(function (legacyDoc, index) {
                    var legacySummary = legacyDoc.data() || {};
                    var legacyDetail = detailSnapshots[index].exists ? detailSnapshots[index].data() || {} : legacySummary;
                    var invoiceData = legacyDetail.after && typeof legacyDetail.after === 'object' ? legacyDetail.after : null;
                    var products = invoiceData && Array.isArray(invoiceData.products) ? invoiceData.products : [];
                    var totalQuantity = products.reduce(function (total, product) {
                        return total + (number(product && product.quantity) || 0);
                    }, 0);
                    var invoiceSummary = {
                        recordType: 'summary',
                        timestamp: legacySummary.timestamp,
                        businessDate: legacySummary.businessDate,
                        timeZoneOffsetMinutes: legacySummary.timeZoneOffsetMinutes,
                        eventNumber: legacySummary.eventNumber || '',
                        traderName: invoiceData && invoiceData.traderName || '',
                        totalPurchaseAmount: invoiceData ? number(invoiceData.totalPurchaseAmount) : null,
                        currencyNameAtEntry: invoiceData && invoiceData.currencyNameAtEntry || '$',
                        productCount: products.length,
                        totalQuantity: totalQuantity,
                        detailsAvailable: Boolean(invoiceData && Array.isArray(invoiceData.products)),
                        source: legacySummary.source || SOURCE
                    };
                    var totalLabel = invoiceSummary.totalPurchaseAmount === null
                        ? 'غير متاح'
                        : money(invoiceSummary.totalPurchaseAmount) + ' ' + invoiceSummary.currencyNameAtEntry;
                    var operationDetails = 'الإجمالي: ' + totalLabel +
                        ' · عدد الأصناف: ' + money(invoiceSummary.productCount) +
                        ' · عدد القطع: ' + money(invoiceSummary.totalQuantity);
                    batch.set(invoicesCollection.doc(legacyDoc.id), sanitizeFirestoreData(invoiceSummary));
                    batch.set(invoicesCollection.doc('_detail_' + legacyDoc.id), sanitizeFirestoreData({
                        recordType: 'detail',
                        summaryId: legacyDoc.id,
                        after: invoiceData,
                        source: legacySummary.source || SOURCE
                    }));
                    batch.set(activityCollection.doc(legacyDoc.id), {
                        entity: 'purchaseInvoice',
                        actionType: 'created',
                        details: operationDetails
                    }, { merge: true });
                    batch.set(activityCollection.doc('_detail_' + legacyDoc.id), sanitizeFirestoreData({
                        recordType: 'detail',
                        summaryId: legacyDoc.id,
                        timestamp: legacySummary.timestamp,
                        actionType: 'created',
                        entity: 'purchaseInvoice',
                        details: operationDetails,
                        eventNumber: legacySummary.eventNumber || '',
                        actor: legacySummary.actor || null,
                        source: legacySummary.source || SOURCE
                    }));
                });
                await batch.commit();
            }
            await db.batch().set(migrationMarker, {
                recordType: 'migration',
                version: 1,
                completedAt: Date.now()
            }).commit();
        })();
        purchaseInvoiceMigrationPromise = migration;
        try {
            await migration;
        } catch (error) {
            if (purchaseInvoiceMigrationUid === uid) {
                purchaseInvoiceMigrationPromise = null;
                purchaseInvoiceMigrationUid = '';
            }
            throw error;
        }
    }

    async function togglePurchaseInvoiceDetails(button) {
        var recordElement = button.closest('.purchase-invoice-record');
        var detailsElement = recordElement && recordElement.querySelector('.operations-log-detail-content');
        if (!detailsElement || detailsElement.dataset.loading === 'true') return;
        if (detailsElement.dataset.loaded === 'true') {
            detailsElement.hidden = !detailsElement.hidden;
            button.textContent = detailsElement.hidden ? 'عرض تفاصيل الفاتورة' : 'إخفاء تفاصيل الفاتورة';
            button.setAttribute('aria-expanded', String(!detailsElement.hidden));
            return;
        }
        button.disabled = true;
        button.textContent = 'جارٍ تحميل التفاصيل...';
        detailsElement.dataset.loading = 'true';
        try {
            var invoiceId = button.dataset.purchaseInvoiceDetailId;
            var detailSnapshot = await userCollection('purchaseInvoices').doc('_detail_' + invoiceId).get();
            if (!detailSnapshot.exists) throw new Error('تفاصيل الفاتورة غير موجودة.');
            var summary = purchaseInvoiceSummaries[invoiceId] || {};
            var detail = await hydrateLocalImageMetadata(detailSnapshot.data() || {}, auth.currentUser.uid);
            detailsElement.innerHTML = operationLogDetailsMarkup(Object.assign({}, summary, detail, { entity: 'productInvoice' })) ||
                '<p class="operations-log-detail-error">لا تتوفر تفاصيل إضافية لهذه الفاتورة.</p>';
            detailsElement.dataset.loaded = 'true';
            detailsElement.hidden = false;
            button.textContent = 'إخفاء تفاصيل الفاتورة';
            button.setAttribute('aria-expanded', 'true');
        } catch (error) {
            console.error('Unable to load purchase invoice details:', error);
            detailsElement.innerHTML = '<p class="operations-log-detail-error">تعذر تحميل تفاصيل الفاتورة. أعد المحاولة.</p>';
            detailsElement.hidden = false;
            button.textContent = 'إعادة المحاولة';
            button.setAttribute('aria-expanded', 'true');
        } finally {
            detailsElement.dataset.loading = 'false';
            button.disabled = false;
        }
    }

    async function toggleOperationLogDetails(button) {
        var recordElement = button.closest('.operations-log-record');
        var detailsElement = recordElement && recordElement.querySelector('.operations-log-detail-content');
        if (!detailsElement || detailsElement.dataset.loading === 'true') return;
        if (detailsElement.dataset.loaded === 'true') {
            detailsElement.hidden = !detailsElement.hidden;
            button.textContent = detailsElement.hidden ? 'عرض التفاصيل' : 'إخفاء التفاصيل';
            button.setAttribute('aria-expanded', String(!detailsElement.hidden));
            return;
        }
        button.disabled = true;
        button.textContent = 'جارٍ تحميل التفاصيل...';
        detailsElement.dataset.loading = 'true';
        try {
            var logId = button.dataset.operationDetailId;
            var detailSnapshot = await userCollection('activityLog').doc('_detail_' + logId).get();
            var detailData;
            if (detailSnapshot.exists) {
                detailData = detailSnapshot.data() || {};
            } else {
                var legacySnapshot = await userCollection('activityLog').doc(logId).get();
                if (!legacySnapshot.exists) throw new Error('لم تعد تفاصيل هذه العملية موجودة.');
                detailData = legacySnapshot.data() || {};
            }
            var summary = operationsLogSummaries[logId] || {};
            detailData = await hydrateLocalImageMetadata(detailData, auth.currentUser.uid);
            detailsElement.innerHTML = operationLogRecordDetails(Object.assign({}, summary, detailData));
            detailsElement.dataset.loaded = 'true';
            detailsElement.hidden = false;
            button.textContent = 'إخفاء التفاصيل';
            button.setAttribute('aria-expanded', 'true');
        } catch (error) {
            console.error('Unable to load operation details:', error);
            detailsElement.innerHTML = '<p class="operations-log-detail-error">تعذر تحميل التفاصيل. أعد المحاولة.</p>';
            detailsElement.hidden = false;
            button.textContent = 'إعادة المحاولة';
            button.setAttribute('aria-expanded', 'true');
        } finally {
            detailsElement.dataset.loading = 'false';
            button.disabled = false;
        }
    }

    async function loadPurchaseInvoices(reset) {
        if (purchaseInvoiceLoading) return;
        var user = auth && auth.currentUser ? auth.currentUser : null;
        var status = $('purchaseInvoicesFeedback');
        var list = $('purchaseInvoicesList');
        var moreButton = $('loadMorePurchaseInvoices');
        if (!db || !user || !user.uid) {
            status.textContent = 'تعذر تحديد المستخدم أو الاتصال بقاعدة البيانات.';
            return;
        }
        purchaseInvoiceLoading = true;
        moreButton.disabled = true;
        status.textContent = reset ? 'جارٍ تحميل سجل الفواتير...' : 'جارٍ تحميل فواتير أقدم...';
        if (reset) {
            list.replaceChildren();
            purchaseInvoiceLastDoc = null;
            purchaseInvoiceHasMore = true;
            purchaseInvoiceSummaries = Object.create(null);
            moreButton.hidden = true;
        }
        try {
            if (reset) await migrateLegacyPurchaseInvoices();
            var query = userCollection('purchaseInvoices').where('recordType', '==', 'summary').orderBy('timestamp', 'desc').limit(25);
            if (purchaseInvoiceLastDoc) query = query.startAfter(purchaseInvoiceLastDoc);
            var snapshot = await query.get();
            if (snapshot.docs.length) purchaseInvoiceLastDoc = snapshot.docs[snapshot.docs.length - 1];
            purchaseInvoiceHasMore = snapshot.docs.length === 25;
            var firstSequenceNumber = list.children.length;
            var records = snapshot.docs.map(function (doc, index) {
                return renderPurchaseInvoiceRecord(doc, firstSequenceNumber + index + 1);
            });
            if (records.length) list.insertAdjacentHTML('beforeend', records.join(''));
            moreButton.hidden = !purchaseInvoiceHasMore;
            status.textContent = list.children.length ? '' : 'لا توجد فواتير مشتريات مسجلة بعد.';
        } catch (error) {
            console.error('Unable to load purchase invoices:', error);
            status.textContent = isMissingFirestoreIndexError(error)
                ? 'فهرس سجل الفواتير غير منشور في Firestore. انشر الفهارس ثم أعد المحاولة.'
                : 'تعذر تحميل سجل الفواتير؛ تحقق من صلاحيات قاعدة البيانات والاتصال.';
            moreButton.hidden = true;
        } finally {
            purchaseInvoiceLoading = false;
            moreButton.disabled = false;
        }
    }

    async function loadOperationsLog(reset) {
        if (operationsLogLoading || operationsLogClearing) return;
        var user = auth && auth.currentUser ? auth.currentUser : null;
        var status = $('operationsLogFeedback');
        var list = $('operationsLogList');
        var moreButton = $('loadMoreOperations');
        var clearButton = $('clearOperationsLog');
        if (!db || !user || !user.uid) {
            status.textContent = 'تعذر تحديد المستخدم أو الاتصال بقاعدة البيانات.';
            return;
        }
        operationsLogLoading = true;
        moreButton.disabled = true;
        clearButton.disabled = true;
        status.textContent = reset ? 'جارٍ تحميل سجل العمليات...' : 'جارٍ تحميل عمليات أقدم...';
        if (reset) {
            list.replaceChildren();
            operationsLogLastDoc = null;
            operationsLogHasMore = true;
            operationsLogSummaries = Object.create(null);
        }
        try {
            var query = userCollection('activityLog').where('recordType', '==', 'summary').orderBy('timestamp', 'desc').limit(25);
            if (operationsLogLastDoc) query = query.startAfter(operationsLogLastDoc);
            var snapshot = await query.get();
            if (snapshot.docs.length) operationsLogLastDoc = snapshot.docs[snapshot.docs.length - 1];
            operationsLogHasMore = snapshot.docs.length === 25;
            var firstSequenceNumber = list.children.length;
            var records = snapshot.docs.map(function (doc, index) {
                return renderOperationLogRecord(doc, firstSequenceNumber + index + 1);
            });
            if (records.length) list.insertAdjacentHTML('beforeend', records.join(''));
            moreButton.hidden = !operationsLogHasMore;
            status.textContent = list.children.length ? '' : 'لا توجد عمليات مسجلة بعد.';
        } catch (error) {
            console.error('Unable to load operations log:', error);
            status.textContent = isMissingFirestoreIndexError(error)
                ? 'فهرس سجل العمليات غير منشور في Firestore. انشر الفهارس ثم أعد المحاولة.'
                : 'تعذر تحميل سجل العمليات؛ تحقق من صلاحيات قاعدة البيانات والاتصال.';
            moreButton.hidden = true;
        } finally {
            operationsLogLoading = false;
            moreButton.disabled = false;
            clearButton.disabled = false;
        }
    }

    async function clearOperationsLog() {
        if (operationsLogLoading || operationsLogClearing) return;
        var user = auth && auth.currentUser ? auth.currentUser : null;
        var status = $('operationsLogFeedback');
        var list = $('operationsLogList');
        var moreButton = $('loadMoreOperations');
        var clearButton = $('clearOperationsLog');
        if (!db || !user || !user.uid) {
            status.textContent = 'تعذر تحديد المستخدم أو الاتصال بقاعدة البيانات.';
            return;
        }
        if (!window.confirm('سيتم حذف جميع عملياتك وسجلات تفاصيلها نهائيًا. لا يمكن التراجع. هل تريد المتابعة؟')) return;
        operationsLogClearing = true;
        clearButton.disabled = true;
        moreButton.disabled = true;
        status.textContent = 'جارٍ مسح سجل العمليات...';
        try {
            try {
                await migrateLegacyPurchaseInvoices();
            } catch (migrationError) {
                console.error('Unable to preserve legacy purchase invoices before clearing the operation log:', migrationError);
                status.textContent = 'تعذر نقل الفواتير القديمة إلى سجل الفواتير؛ لم يتم مسح سجل العمليات.';
                return;
            }
            var snapshot = await userCollection('activityLog').get();
            var operationCount = snapshot.docs.filter(function (doc) {
                return doc.data().recordType !== 'detail';
            }).length;
            for (var startIndex = 0; startIndex < snapshot.docs.length; startIndex += 450) {
                var batch = db.batch();
                snapshot.docs.slice(startIndex, startIndex + 450).forEach(function (doc) {
                    batch.delete(doc.ref);
                });
                await batch.commit();
            }
            list.replaceChildren();
            operationsLogLastDoc = null;
            operationsLogHasMore = false;
            operationsLogSummaries = Object.create(null);
            moreButton.hidden = true;
            status.textContent = 'تم مسح ' + operationCount + ' عملية وسجلات تفاصيلها.';
        } catch (error) {
            console.error('Unable to clear operations log:', error);
            status.textContent = 'تعذر إكمال مسح سجل العمليات. قد يكون قد مُسح جزء منه؛ أعد المحاولة.';
        } finally {
            operationsLogClearing = false;
            clearButton.disabled = false;
            moreButton.disabled = false;
        }
    }

    function emptyDailyProfitContribution() {
        return helpers.emptyDailyProfitContribution();
    }

    function dailyProfitContribution(sale) {
        return helpers.dailyProfitContribution(sale);
    }

    function dailyProfitSummaryReference(uid, businessDate) {
        return userCollection('stats').doc('dailyProfit_' + uid + '_' + businessDate);
    }

    function roundedSummaryNumber(value) {
        return helpers.roundedSummaryNumber(value);
    }

    async function synchronizeDailyProfitSummary(saleId, previousSale) {
        var saleRef = userCollection('sales').doc(String(saleId));
        var currentUser = auth && auth.currentUser ? auth.currentUser : null;
        var ownerUid = currentUser && currentUser.uid ? currentUser.uid : 'single-user';
        var updatedSummaries = await db.runTransaction(function (tx) {
            return tx.get(saleRef).then(function (saleSnapshot) {
                if (!saleSnapshot.exists) throw new Error('لا يمكن تحديث ملخص الربح؛ سجل البيع غير موجود.');
                var sale = saleSnapshot.data();
                var nextDayKey = sale.status === 'cancelled' ? null : dayKey(sale.timestamp);
                var nextContribution = dailyProfitContribution(sale);
                var previousDayKey = sale.dailyProfitDayKey || (previousSale ? dayKey(previousSale.timestamp) : null);
                var previousContribution = sale.dailyProfitApplied && typeof sale.dailyProfitApplied === 'object'
                    ? Object.assign(emptyDailyProfitContribution(), sale.dailyProfitApplied)
                    : previousSale ? dailyProfitContribution(previousSale) : emptyDailyProfitContribution();
                var previousContributionIsValid = Boolean(previousSale) &&
                    helpers.dailyProfitContributionsMatch(sale.dailyProfitApplied, dailyProfitContribution(previousSale));
                var dates = Array.from(new Set([previousDayKey, nextDayKey].filter(Boolean)));
                if (!dates.length) {
                    tx.set(saleRef, { dailyProfitDayKey: null, dailyProfitApplied: emptyDailyProfitContribution() }, { merge: true });
                    return [];
                }
                var refs = dates.map(function (dateKey) { return dailyProfitSummaryReference(ownerUid, dateKey); });
                return Promise.all(refs.map(function (ref) { return tx.get(ref); })).then(function (summarySnapshots) {
                    var now = Date.now();
                    var contributionFields = Object.keys(emptyDailyProfitContribution());
                    var summaries = [];
                    dates.forEach(function (dateKey, index) {
                        var oldContribution = dateKey === previousDayKey ? previousContribution : emptyDailyProfitContribution();
                        var newContribution = dateKey === nextDayKey ? nextContribution : emptyDailyProfitContribution();
                        var existing = summarySnapshots[index].exists ? summarySnapshots[index].data() : {};
                        var update = {
                            ownerUid: ownerUid,
                            businessDate: dateKey,
                            timeZoneOffsetMinutes: 180,
                            updatedAt: now,
                            needsReconciliation: helpers.needsDailyProfitReconciliation(
                                existing,
                                summarySnapshots[index].exists,
                                previousSale,
                                previousContributionIsValid
                            )
                        };
                        contributionFields.forEach(function (field) {
                            update[field] = roundedSummaryNumber((number(existing[field]) || 0) - (number(oldContribution[field]) || 0) + (number(newContribution[field]) || 0));
                        });
                        tx.set(refs[index], update, { merge: true });
                        summaries.push(Object.assign({}, existing, update));
                    });
                    tx.set(saleRef, {
                        dailyProfitDayKey: nextDayKey,
                        dailyProfitApplied: nextContribution,
                        dailyProfitSummaryOwnerUid: ownerUid
                    }, { merge: true });
                    return summaries;
                });
            });
        });
        (updatedSummaries || []).forEach(syncInventoryDashboardSummary);
    }

    async function cancelInvoiceSale(sale) {
        var invoiceRef = userCollection('sales').doc(sale.saleId);
        var invoiceDetailRef = userCollection('sales').doc('_detail_' + sale.saleId);
        var statsRef = userCollection('stats').doc('totals');
        try {
            var result = await db.runTransaction(function (tx) {
                return Promise.all([tx.get(invoiceRef), tx.get(invoiceDetailRef)]).then(function (snapshots) {
                    var invoiceSnapshot = snapshots[0];
                    if (!invoiceSnapshot.exists) throw new Error('الفاتورة غير موجودة؛ أعد تحميل السجل.');
                    var currentInvoice = Object.assign({}, invoiceSnapshot.data() || {});
                    if (snapshots[1].exists) {
                        var currentDetails = snapshots[1].data() || {};
                        currentInvoice.invoiceItems = Array.isArray(currentDetails.invoiceItems) ? currentDetails.invoiceItems : currentInvoice.invoiceItems;
                        currentInvoice.invoiceNote = currentDetails.invoiceNote || currentInvoice.invoiceNote || '';
                        currentInvoice.companyProfileAtSale = currentDetails.companyProfileAtSale || currentInvoice.companyProfileAtSale || null;
                    }
                    if (!currentInvoice || currentInvoice.source !== SOURCE || currentInvoice.type !== 'invoice') {
                        throw new Error('سجل الفاتورة غير صالح أو لا يتبع هذا التطبيق.');
                    }
                    if (currentInvoice.status === 'cancelled') throw new Error('تم إلغاء الفاتورة مسبقًا؛ أعد تحميل السجل.');
                    var invoiceLines = Array.isArray(currentInvoice.invoiceItems) ? currentInvoice.invoiceItems : [];
                    if (!invoiceLines.length) throw new Error('لا توجد منتجات مرتبطة بهذه الفاتورة لإعادتها إلى المخزون.');
                    var deltas = helpers.invoiceStockDeltas(invoiceLines, []);
                    var itemIds = Object.keys(deltas);
                    var itemRefs = itemIds.map(function (itemId) { return userCollection('items').doc(itemId); });
                    return Promise.all(itemRefs.map(function (ref) { return tx.get(ref); })).then(function (itemSnapshots) {
                        var now = Date.now();
                        var stockUpdates = {};
                        var inventoryMovements = [];
                        itemSnapshots.forEach(function (itemSnapshot, index) {
                            if (!itemSnapshot.exists) throw new Error('أحد منتجات الفاتورة لم يعد موجودًا في المخزون؛ لم يتم إلغاء الفاتورة.');
                            var itemId = itemIds[index];
                            var itemData = itemSnapshot.data();
                            var stockBefore = number(itemData.quantity) || 0;
                            var nextQuantity = Number((stockBefore + deltas[itemId]).toFixed(6));
                            tx.update(itemRefs[index], { quantity: nextQuantity, updatedAt: now });
                            stockUpdates[itemId] = Object.assign({ id: itemId }, itemData, { quantity: nextQuantity });
                            var invoiceLine = invoiceLines.find(function (line) { return String(line.itemId) === String(itemId); });
                            inventoryMovements.push({
                                itemId: itemId,
                                itemName: itemData.name || invoiceLine && invoiceLine.itemName || 'منتج',
                                quantityChanged: deltas[itemId],
                                stockBefore: stockBefore,
                                stockAfter: nextQuantity
                            });
                        });
                        var cancelledInvoice = stripLegacySaleIdentity(Object.assign({}, currentInvoice, { saleNumber: stableSaleNumber(currentInvoice), status: 'cancelled', cancelledAt: now, updatedAt: now }));
                        tx.set(invoiceRef, sanitizeFirestoreData(saleHistorySummary(cancelledInvoice)));
                        tx.set(statsRef, {
                            allTimeProfit: databaseFieldValue.increment(-(number(currentInvoice.profit) || 0)),
                            updatedAt: now
                        }, { merge: true });
                        return { invoice: currentInvoice, cancelledInvoice: cancelledInvoice, stockUpdates: stockUpdates, inventoryMovements: inventoryMovements };
                    });
                });
            });
            applyInvoiceStockLocally(result.stockUpdates);
            sales = sales.filter(function (entry) { return !entry || entry.saleId !== sale.saleId; });
            salesHistoryStale = true;
            removeInventoryDashboardSale(sale.saleId);
            saveCache();
            var summaryFailed = false;
            try { await synchronizeDailyProfitSummary(sale.saleId, result.invoice); }
            catch (summaryError) { summaryFailed = true; console.error('Invoice cancelled but daily-profit summary failed:', summaryError); }
            var activityFailed = !await logMobileActivity('cancel', result.cancelledInvoice, result.invoice, result.inventoryMovements);
            renderProducts();
            renderHistory();
            notify('تم إلغاء فاتورة مبيعات ' + formatInvoiceNumber(result.invoice.invoiceNumber) + ' وإعادة المنتجات إلى المخزون' + (activityFailed ? '، لكن تعذر تسجيل النشاط.' : '') + (summaryFailed ? ' يلزم التحقق من ملخص الأرباح.' : ''));
        } catch (error) {
            console.error('Unable to cancel sales invoice:', error);
            notify(error && error.message ? error.message : 'تعذر إلغاء الفاتورة؛ لم يتم تغيير المخزون');
        }
    }

    async function cancelSale(saleId) {
        var sale = sales.find(function (entry) { return entry && entry.saleId === saleId; });
        var confirmMessage = sale && sale.type === 'invoice'
            ? 'إلغاء فاتورة مبيعات ' + formatInvoiceNumber(sale.invoiceNumber) + ' وإعادة منتجاتها إلى المخزون؟'
            : 'إلغاء عملية البيع؟';
        if (!sale || sale.source !== SOURCE || !window.confirm(confirmMessage)) return;
        if (sale.type === 'invoice') return cancelInvoiceSale(sale);
        if (!sale.itemId) { notify('معرف المنتج غير موجود في سجل البيع'); return; }
        try {
            var saleRef = userCollection('sales').doc(saleId);
            var itemRef = userCollection('items').doc(String(sale.itemId));
            var statsRef = userCollection('stats').doc('totals');
            var result = await db.runTransaction(function (tx) {
                return Promise.all([tx.get(saleRef), tx.get(itemRef)]).then(function (snapshots) {
                    if (!snapshots[0].exists) throw new Error('سجل البيع غير موجود؛ أعد تحميل السجل.');
                    if (!snapshots[1].exists) throw new Error('المنتج المرتبط بعملية البيع غير موجود.');
                    var currentSale = snapshots[0].data();
                    if (!currentSale || currentSale.source !== SOURCE || currentSale.type === 'invoice') throw new Error('سجل البيع غير صالح.');
                    var itemData = snapshots[1].data();
                    if (currentSale.status === 'cancelled') return { alreadyCancelled: true, sale: currentSale, item: itemData };
                    var now = Date.now();
                    var stockBefore = number(itemData.quantity) || 0;
                    var stockAfter = stockBefore + (Number(currentSale.quantity) || 0);
                    var cancelledSale = stripLegacySaleIdentity(Object.assign({}, currentSale, { saleNumber: stableSaleNumber(currentSale), status: 'cancelled', cancelledAt: now, updatedAt: now }));
                    var updatedItem = Object.assign({}, itemData, { quantity: stockAfter, updatedAt: now });
                    tx.update(itemRef, { quantity: updatedItem.quantity, updatedAt: now });
                    tx.set(saleRef, sanitizeFirestoreData(cancelledSale));
                    tx.set(statsRef, { allTimeProfit: databaseFieldValue.increment(-(Number(currentSale.profit) || 0)), updatedAt: now }, { merge: true });
                    return {
                        alreadyCancelled: false,
                        sale: cancelledSale,
                        before: currentSale,
                        item: updatedItem,
                        inventoryMovements: [{
                            itemId: String(currentSale.itemId),
                            itemName: currentSale.itemName || itemData.name || 'منتج',
                            quantityChanged: Number(currentSale.quantity) || 0,
                            stockBefore: stockBefore,
                            stockAfter: stockAfter
                        }]
                    };
                });
            });
            if (result.alreadyCancelled) throw new Error('تم إلغاء عملية البيع مسبقًا؛ أعد تحميل السجل.');
            var item = Object.assign({ id: String(sale.itemId) }, result.item);
            var localItemIndex = items.findIndex(function (entry) { return entry && String(entry.id) === String(item.id); });
            if (localItemIndex >= 0) items[localItemIndex] = item;
            else items.push(item);
            sales = sales.filter(function (entry) { return !entry || entry.saleId !== saleId; });
            salesHistoryStale = true;
            removeInventoryDashboardSale(saleId);
            saveCache();
            var summarySaved = true;
            try { await synchronizeDailyProfitSummary(saleId, result.before); }
            catch (summaryError) { summarySaved = false; console.error('Sale cancelled but daily-profit summary failed:', summaryError); }
            var activitySaved = await logMobileActivity('cancel', result.sale, result.before, result.inventoryMovements);
            renderProducts(); renderHistory();
            notify('تم إلغاء البيع وإعادة الكمية للمخزون' + (activitySaved && summarySaved ? '' : '، يلزم التحقق من سجل العمليات أو ملخص الأرباح'));
        } catch (error) { notify(error.message || 'تعذر إلغاء البيع'); }
    }

    function startBackgroundAccountRefresh(user, forceRefresh) {
        if (!user || user.isAnonymous || approvedAuthUid !== user.uid ||
            offlineReadOnlyMode || navigator.onLine === false) return;
        var refreshUid = user.uid;
        refreshPrimaryData(Boolean(forceRefresh)).then(function () {
            if (!isCurrentAuthUser(refreshUid) || approvedAuthUid !== refreshUid) return;
            if (!$('historyModal').hidden && activeRecordsTab === 'sales' &&
                (!salesHistoryLoaded || salesHistoryStale)) {
                return loadSalesHistory(true);
            }
        }).catch(function (error) {
            if (isCurrentAuthUser(refreshUid)) console.warn('Unable to synchronize account data in the background:', error);
        });
    }

    function purchaseOrderSetFeedback(message, type) {
        var feedback = $('purchaseOrderFeedback');
        feedback.textContent = message || '';
        feedback.classList.toggle('is-error', type === 'error');
        feedback.classList.toggle('is-success', type === 'success');
    }

    function purchaseOrderDate(timestamp) {
        var value = timestampValue(timestamp);
        if (!Number.isFinite(value) || value <= 0) return 'غير محدد';
        return new Intl.DateTimeFormat('ar-SA-u-nu-latn', {
            dateStyle: 'medium',
            timeStyle: 'short',
            timeZone: SYSTEM_TIME_ZONE
        }).format(new Date(value));
    }

    function purchaseOrderNumberFor(serialNumber) {
        var serial = Number(serialNumber);
        if (!Number.isSafeInteger(serial) || serial < 1) throw new Error('رقم تسلسل طلب الشراء غير صالح.');
        return 'طلبية شراء رقم ' + String(serial);
    }

    function purchaseOrderCounterReference() {
        return userCollection('purchaseOrders').doc(userBackupHelpers.purchaseOrderCounterDocumentId);
    }

    async function getPurchaseOrderSequenceState() {
        var counterSnapshot = await purchaseOrderCounterReference().get();
        if (counterSnapshot.exists) {
            var counterData = counterSnapshot.data() || {};
            var currentCounter = Number(counterData.purchaseOrderCounter);
            var legacyOrderCount = Number(counterData.legacyOrderCount);
            if (!Number.isSafeInteger(currentCounter) || currentCounter < 0 ||
                !Number.isSafeInteger(legacyOrderCount) || legacyOrderCount < 0) {
                throw new Error('عداد أرقام طلبات الشراء غير صالح.');
            }
            if (currentCounter >= Number.MAX_SAFE_INTEGER) throw new Error('وصل عداد طلبات الشراء إلى الحد الأقصى.');
            return { base: currentCounter, legacyOrderCount: legacyOrderCount };
        }

        var existingOrders = await userCollection('purchaseOrders').orderBy('createdAt', 'asc').get();
        var orderCount = 0;
        var legacyOrderCount = 0;
        var maximumSerial = 0;
        existingOrders.docs.forEach(function (document) {
            var data = document.data() || {};
            if (data.recordType !== 'purchaseOrder' && !Array.isArray(data.items)) return;
            orderCount += 1;
            var serial = Number(data.serialNumber);
            if (Number.isSafeInteger(serial) && serial > 0) maximumSerial = Math.max(maximumSerial, serial);
            else legacyOrderCount += 1;
        });
        var base = Math.max(orderCount, maximumSerial);
        if (!Number.isSafeInteger(base) || base >= Number.MAX_SAFE_INTEGER) {
            throw new Error('تعذر تجهيز رقم تسلسلي صالح لطلب الشراء.');
        }
        return { base: base, legacyOrderCount: legacyOrderCount };
    }

    function purchaseOrderFormatAmount(amount, rate, secondaryName, displayModeOverride) {
        var value = Number(amount) || 0;
        var exchangeRate = validExchangeRate(rate);
        var displayMode = displayModeOverride || (secondaryCurrencyEnabled() ? currency.defaultPriceDisplayCurrency : 'primary');
        if (exchangeRate === null) {
            return displayMode === 'primary'
                ? price(value) + ' $'
                : price(value) + ' $ / لا يوجد سعر صرف محفوظ وقت الطلب';
        }
        var converted = price(value * exchangeRate);
        var secondaryLabel = secondaryName || secondaryCurrencyName();
        if (displayMode === 'secondary') return converted + ' ' + secondaryLabel;
        if (displayMode === 'both') return price(value) + ' $ / ' + converted + ' ' + secondaryLabel;
        return price(value) + ' $';
    }

    function purchaseOrderPriceCurrency(mode) {
        return mode === 'secondary'
            ? purchaseOrderSecondaryCurrencyName || secondaryCurrencyName()
            : '$';
    }

    function purchaseOrderPriceInputValue(line) {
        if (line.unitPrice === null || line.unitPrice === undefined) return '';
        var entered = purchaseOrderHelpers.finiteNumber(line.unitPriceInput);
        if (entered !== null) return String(entered);
        var rate = validExchangeRate(line.unitPriceExchangeRate) || validExchangeRate(purchaseOrderExchangeRate);
        if (line.priceCurrencyMode === 'secondary' && rate === null) return '';
        var inputValue = line.priceCurrencyMode === 'secondary' ? line.unitPrice * rate : line.unitPrice;
        return String(purchaseOrderHelpers.roundMoney(inputValue));
    }

    function updatePurchaseOrderPickerToggle() {
        var label = $('purchaseOrderPickerToggle').querySelector('.purchase-order-dropdown-label');
        if (!label) return;
        var count = purchaseOrderLines.filter(function (line) { return line.registered; }).length;
        label.textContent = count
            ? 'اختر المنتجات المسجلة · المحدد: ' + money(count)
            : 'اختر المنتجات المسجلة';
    }

    function renderPurchaseOrderSummary() {
        var summary;
        try {
            summary = purchaseOrderHelpers.summarize(purchaseOrderLines);
        } catch (error) {
            console.error('Unable to calculate purchase order totals:', error);
            purchaseOrderSetFeedback(error.message || 'تعذر حساب إجماليات الطلبية.', 'error');
            return;
        }
        $('purchaseOrderLinesTitle').textContent = 'المنتجات المضافة: ' +
            money(summary.itemCount) + ' صنف / ' + money(summary.quantity) + ' قطعة';
        var amount = function (value) {
            return purchaseOrderFormatAmount(value, purchaseOrderExchangeRate, purchaseOrderSecondaryCurrencyName);
        };
        var total = summary.pricingComplete ? amount(summary.knownTotal) : 'أكمل أسعار الأصناف';
        var html =
            '<div class="purchase-order-summary-total"><span>القيمة الإجمالية</span><strong>' +
            esc(total) + '</strong></div>';
        $('purchaseOrderSummary').innerHTML = html;
        $('purchaseOrderUnpricedWarning').hidden = summary.pricingComplete || !summary.itemCount;
        $('purchaseOrderUnpricedWarning').textContent = summary.pricingComplete
            ? ''
            : 'أدخل سعر شراء لكل صنف لإكمال الإجمالي وحفظ الطلبية.';
    }

    function setPurchaseOrderLineExpanded(toggle, expanded) {
        var index = Number(toggle.dataset.togglePurchaseLine);
        var line = purchaseOrderLines[index];
        var container = $('purchaseOrderLines');
        var details = container.querySelector('[data-purchase-line-details="' + index + '"]');
        if (!Number.isInteger(index) || !line || !details) return false;
        if (expanded) {
            container.querySelectorAll('[data-toggle-purchase-line][aria-expanded="true"]').forEach(function (otherToggle) {
                if (otherToggle !== toggle) setPurchaseOrderLineExpanded(otherToggle, false);
            });
        }
        purchaseOrderExpandedLines[index] = expanded;
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.setAttribute('aria-label', (expanded ? 'طي تفاصيل ' : 'فتح تفاصيل ') + line.productName);
        details.hidden = !expanded;
        toggle.closest('.purchase-order-line').classList.toggle('is-expanded', expanded);
        return true;
    }

    function renderPurchaseOrderLines() {
        var lines = purchaseOrderLines;
        $('purchaseOrderLinesEmpty').hidden = lines.length > 0;
        var rows = lines.map(function (line, index) {
            var lineName = esc(line.productName || 'منتج');
            var expanded = purchaseOrderExpandedLines[index] === true;
            var hasCommercialCode = line.productCode &&
                (!line.productId || String(line.productCode) !== String(line.productId));
            var code = line.registered && hasCommercialCode
                ? '<small>الرمز: <bdi dir="auto">' + esc(line.productCode) + '</bdi></small>'
                : '';
            var unitPriceInput = purchaseOrderPriceInputValue(line);
            var summaryQuantity = line.quantityInputInvalid ? line.quantityInput : money(line.quantity);
            var unitPrice = line.unitPrice === null || line.unitPrice === undefined
                ? 'سعر الشراء مطلوب لإكمال الإجمالي'
                : 'إجمالي التكلفة: ' + purchaseOrderFormatAmount(line.lineTotal, purchaseOrderExchangeRate, purchaseOrderSecondaryCurrencyName);
            var totalClass = line.unitPrice === null || line.unitPrice === undefined ? ' is-unpriced' : '';
            var detailsId = 'purchaseOrderLineDetails-' + index;
            return '<article class="purchase-order-line' + (expanded ? ' is-expanded' : '') + (line.registered ? '' : ' is-unregistered') + '">' +
                '<div class="purchase-order-line-summary"><button class="purchase-order-line-toggle" type="button" data-toggle-purchase-line="' + index +
                '" aria-expanded="' + String(expanded) + '" aria-controls="' + detailsId + '" aria-label="' +
                (expanded ? 'طي تفاصيل ' : 'فتح تفاصيل ') + lineName + '">' +
                '<span class="purchase-order-line-summary-name">' + lineName + '</span>' +
                '<span class="purchase-order-line-summary-quantity">الكمية: <bdi dir="auto" data-purchase-line-summary-quantity="' + index + '">' +
                esc(summaryQuantity) + '</bdi></span><i class="fas fa-chevron-down purchase-order-line-chevron" aria-hidden="true"></i></button>' +
                '<button class="purchase-order-line-remove" type="button" data-remove-purchase-line="' + index + '" aria-label="حذف ' + lineName +
                ' من الطلبية"><i class="fas fa-trash" aria-hidden="true"></i></button></div>' +
                '<div class="purchase-order-line-details" id="' + detailsId + '" data-purchase-line-details="' + index + '"' +
                (expanded ? '' : ' hidden') + '><div class="purchase-order-line-details-meta"><span class="purchase-order-line-badge">' +
                (line.registered ? 'مسجل' : 'غير مسجل') + '</span>' + code + '</div><div class="purchase-order-line-fields">' +
                '<label class="purchase-order-line-field">الكمية المطلوبة<input type="number" min="0.01" step="0.01" inputmode="decimal" data-purchase-line-quantity="' + index + '" value="' +
                esc(line.quantityInput === undefined ? line.quantity : line.quantityInput) + '" aria-invalid="' + (line.quantityInputInvalid ? 'true' : 'false') + '"></label>' +
                '<label class="purchase-order-line-field">سعر الشراء للوحدة (' + esc(purchaseOrderPriceCurrency(line.priceCurrencyMode)) + ')<input type="text" inputmode="decimal" data-currency-amount-input required data-purchase-line-price="' + index + '" value="' +
                esc(currencyAmountInputValue(unitPriceInput)) + '" placeholder="أدخل السعر" aria-invalid="' + (line.priceInputInvalid || line.priceRequiredMissing ? 'true' : 'false') + '"></label>' +
                '<div class="purchase-order-line-total-cell"><p class="purchase-order-line-total' + totalClass + '" data-purchase-line-total="' + index + '">' + esc(unitPrice) + '</p></div>' +
                '</div><label class="purchase-order-line-field purchase-order-line-note-cell">ملاحظات (اختياري)<textarea rows="1" maxlength="1000" data-purchase-line-note="' + index + '" placeholder="أضف ملاحظة للصنف">' +
                esc(line.noteInput === undefined ? line.note || '' : line.noteInput) + '</textarea></label></div></article>';
        }).join('');
        $('purchaseOrderLines').innerHTML = rows || '';
        updatePurchaseOrderPickerToggle();
        renderPurchaseOrderSummary();
        updatePurchaseOrderProductAddButtons();
    }

    function purchaseOrderProductCode(item) {
        var code = String(item && (item.code || item.sku || item.barcode || item.productCode) || '').trim();
        return code && (!item || String(code) !== String(item.id)) ? code : '';
    }

    function updatePurchaseOrderProductAddButtons() {
        $('purchaseOrderProductResults').querySelectorAll('[data-add-purchase-product]').forEach(function (button) {
            var productId = button.dataset.addPurchaseProduct;
            var line = purchaseOrderLines.find(function (item) {
                return item.registered && item.productId === productId;
            });
            var product = items.find(function (item) { return String(item.id) === productId; });
            var productName = product && product.name || 'المنتج';
            var addedQuantity = line ? money(line.quantity) : '';
            var result = button.closest('.purchase-order-product-result');
            if (result) result.classList.toggle('is-added', Boolean(line));
            button.classList.toggle('is-added', Boolean(line));
            button.textContent = line ? 'مضاف +' + addedQuantity : 'إضافة +1';
            button.setAttribute('aria-label', line
                ? 'أضف وحدة أخرى من ' + productName + ' إلى الطلب؛ الكمية المضافة حاليًا ' + addedQuantity
                : 'أضف وحدة واحدة من ' + productName + ' إلى الطلب');
        });
    }

    function setPurchaseOrderProductSort(mode) {
        purchaseOrderProductSortMode = mode === 'name-asc' ? 'name-asc' : 'stock-asc';
        var sortedByQuantity = purchaseOrderProductSortMode === 'stock-asc';
        var toggle = $('purchaseOrderSortToggle');
        toggle.innerHTML = sortedByQuantity
            ? '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 6h8M4 11h6M4 16h4M18 5v14m-3-3 3 3 3-3"></path></svg>'
            : '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 18 9 6l5 12M6 14h6M16 7h5l-5 5h5"></path></svg>';
        toggle.setAttribute('aria-label', sortedByQuantity
            ? 'الترتيب حسب الكمية من الأقل إلى الأكثر'
            : 'الترتيب حسب الاسم');
        toggle.setAttribute('aria-pressed', String(sortedByQuantity));
        renderPurchaseOrderProductResults();
    }

    function renderPurchaseOrderProductResults() {
        updatePurchaseOrderPickerToggle();
        var search = String($('purchaseOrderProductSearch').value || '').trim().toLocaleLowerCase();
        var matching = items.filter(function (item) {
            var code = purchaseOrderProductCode(item);
            return !search || [item.name, code].some(function (value) {
                return String(value || '').toLocaleLowerCase().indexOf(search) !== -1;
            });
        });
        var results = purchaseOrderHelpers.sortProducts(matching, purchaseOrderProductSortMode).slice(0, 60);
        $('purchaseOrderPickerStatus').textContent = matching.length > results.length
            ? 'يعرض أول ' + results.length + ' منتج؛ استخدم البحث لتضييق النتائج.'
            : matching.length
                ? 'عدد المنتجات المطابقة: ' + matching.length
                : '';
        $('purchaseOrderProductResults').innerHTML = results.length
            ? results.map(function (item) {
                var stock = number(item.quantity) || 0;
                var code = purchaseOrderProductCode(item);
                return '<div class="purchase-order-product-result' + (stock <= 0 ? ' is-out-of-stock' : '') + '"><div><strong>' + esc(item.name || 'منتج') +
                    '</strong><small class="purchase-order-product-price">سعر الشراء: ' + formatCurrentPriceInline(item.purchasePrice, true) +
                    '</small><small>' + (code ? 'الرمز: <bdi dir="auto">' + esc(code) + '</bdi> · ' : '') +
                    'الكمية المتوفرة: ' + esc(money(stock)) +
                    '</small></div><button type="button" data-add-purchase-product="' + esc(item.id) + '">إضافة +1</button></div>';
            }).join('')
            : '<p class="purchase-order-results-empty">' + (search ? 'لا توجد منتجات مطابقة.' : 'لا توجد منتجات مسجلة في المخزون.') + '</p>';
        updatePurchaseOrderProductAddButtons();
    }

    function setPurchaseOrderTab(tab) {
        var showHistory = tab === 'history';
        $('purchaseOrderComposePanel').hidden = showHistory;
        $('purchaseOrderHistoryPanel').hidden = !showHistory;
        $('purchaseOrderComposeTab').classList.toggle('active', !showHistory);
        $('purchaseOrderHistoryTab').classList.toggle('active', showHistory);
        $('purchaseOrderComposeTab').setAttribute('aria-selected', String(!showHistory));
        $('purchaseOrderHistoryTab').setAttribute('aria-selected', String(showHistory));
        $('purchaseOrderComposeTab').tabIndex = showHistory ? -1 : 0;
        $('purchaseOrderHistoryTab').tabIndex = showHistory ? 0 : -1;
        if (showHistory) loadPurchaseOrderHistory(true);
        ensureModalSaveFooter($('purchaseOrderModal'));
    }

    function markPurchaseOrderDirty() {
        purchaseOrderDirty = true;
        enableModalSaveButton($('purchaseOrderSaveButton'));
        purchaseOrderSetFeedback('', '');
    }

    async function startNewPurchaseOrder() {
        if (purchaseOrderSaving || purchaseOrderExporting || purchaseOrderStarting) return false;
        if (purchaseOrderDirty && !window.confirm('ستُفقد التغييرات غير المحفوظة في الطلب الحالي. هل تريد بدء طلب جديد؟')) return false;
        var currentUser = auth && auth.currentUser;
        if (!currentUser || !currentUser.uid || approvedAuthUid !== currentUser.uid) {
            notify('سجّل الدخول إلى حساب مصرح به لإنشاء طلب شراء.');
            return false;
        }
        var uid = currentUser.uid;
        var accountGeneration = purchaseOrderAccountGeneration;
        purchaseOrderStarting = true;
        try {
            var sequence = await getPurchaseOrderSequenceState();
            if (!isCurrentAuthUser(uid) || approvedAuthUid !== uid ||
                accountGeneration !== purchaseOrderAccountGeneration) return false;
            var newReference = userCollection('purchaseOrders').doc();
            purchaseOrderId = newReference.id;
            purchaseOrderCreatedAt = 0;
            purchaseOrderSerialNumber = null;
            purchaseOrderSerialBase = sequence.base;
            purchaseOrderLegacyOrderCount = sequence.legacyOrderCount;
            purchaseOrderLegacyHistoryOffset = 0;
            purchaseOrderIsNew = true;
            purchaseOrderLines = [];
            purchaseOrderExpandedLines = Object.create(null);
            purchaseOrderSupplierName = '';
            purchaseOrderNote = '';
            purchaseOrderCurrencyMode = defaultCurrencyMode('purchase');
            purchaseOrderExchangeRate = validExchangeRate(currency.exchangeRate);
            purchaseOrderSecondaryCurrencyName = secondaryCurrencyName();
            purchaseOrderDirty = false;
            $('purchaseOrderSaveButton').disabled = true;
            $('purchaseOrderSupplier').value = '';
            $('purchaseOrderNote').value = '';
            $('purchaseOrderMetadata').open = false;
            $('purchaseOrderProductSearch').value = '';
            $('purchaseOrderPickerDropdown').hidden = true;
            $('purchaseOrderPickerToggle').setAttribute('aria-expanded', 'false');
            setPurchaseOrderProductSort('stock-asc');
            $('purchaseOrderUnregisteredName').value = '';
            $('purchaseOrderUnregisteredQuantity').value = '1';
            $('purchaseOrderUnregisteredPrice').value = '';
            $('purchaseOrderUnregisteredNote').value = '';
            $('purchaseOrderUnregisteredPrice').setAttribute('aria-invalid', 'false');
            $('purchaseOrderUnregisteredModal').hidden = true;
            $('purchaseOrderUnregisteredToggle').setAttribute('aria-expanded', 'false');
            $('purchaseOrderModal').querySelector('[role="dialog"]').removeAttribute('aria-hidden');
            $('purchaseOrderModal').querySelector('[role="dialog"]').removeAttribute('inert');
            $('purchaseOrderSaveButton').innerHTML = '<i class="fas fa-floppy-disk" aria-hidden="true"></i> حفظ الطلب';
            $('purchaseOrderUnregisteredCurrency').textContent = purchaseOrderPriceCurrency(purchaseOrderCurrencyMode);
            purchaseOrderSetFeedback('', '');
            renderPurchaseOrderProductResults();
            renderPurchaseOrderLines();
            setPurchaseOrderTab('compose');
            return true;
        } catch (error) {
            console.error('Unable to prepare purchase order number:', error);
            var message = error && error.message ? error.message : 'تعذر تجهيز رقم طلب الشراء.';
            purchaseOrderSetFeedback(message, 'error');
            notify(message);
            return false;
        } finally {
            if (accountGeneration === purchaseOrderAccountGeneration) purchaseOrderStarting = false;
        }
    }

    async function openPurchaseOrder() {
        var currentUser = auth && auth.currentUser;
        if (!currentUser || !currentUser.uid || approvedAuthUid !== currentUser.uid) {
            notify('سجّل الدخول إلى حساب مصرح به لاستخدام طلبات الشراء.');
            return;
        }
        if (!$('purchaseOrderModal').hidden) {
            setPurchaseOrderTab('compose');
            return;
        }
        if (!await startNewPurchaseOrder()) return;
        openModal('purchaseOrderModal');
    }

    function purchaseOrderFromSnapshot(snapshot) {
        var data = snapshot.data() || {};
        var lines = Array.isArray(data.items) ? data.items.map(function (line) {
            return purchaseOrderHelpers.normalizeLine(line);
        }) : [];
        var serialNumber = Number(data.serialNumber);
        if (!Number.isSafeInteger(serialNumber) || serialNumber < 1) serialNumber = null;
        return {
            id: snapshot.id,
            orderId: String(data.orderId || snapshot.id),
            serialNumber: serialNumber,
            orderNumber: serialNumber ? purchaseOrderNumberFor(serialNumber) : 'طلبية شراء محفوظة',
            createdAt: timestampValue(data.createdAt),
            updatedAt: timestampValue(data.updatedAt),
            supplierName: String(data.supplierName || ''),
            note: String(data.note || '').trim(),
            items: lines,
            summary: purchaseOrderHelpers.summarize(lines),
            purchaseCurrencyMode: data.purchaseCurrencyMode === 'secondary' ? 'secondary' : 'primary',
            exchangeRateAtCreation: validExchangeRate(data.exchangeRateAtCreation),
            secondaryCurrencyNameAtCreation: String(data.secondaryCurrencyNameAtCreation || '')
        };
    }

    function renderPurchaseOrderHistory() {
        var list = $('purchaseOrderHistoryList');
        if (!purchaseOrderHistory.length) {
            list.innerHTML = '<p class="purchase-order-results-empty">لا توجد طلبات شراء محفوظة بعد.</p>';
            return;
        }
        list.innerHTML = purchaseOrderHistory.map(function (order) {
            var summary = order.summary;
            return '<article class="purchase-order-history-card"><h4><bdi dir="auto">' + esc(order.orderNumber) + '</bdi></h4>' +
                '<div class="purchase-order-history-meta"><span>تاريخ الإنشاء: ' + esc(purchaseOrderDate(order.createdAt)) + '</span>' +
                (order.supplierName ? '<span>المورد: ' + esc(order.supplierName) + '</span>' : '') + '</div>' +
                (order.note ? '<p class="purchase-order-history-note">ملاحظة الطلب: ' + esc(order.note) + '</p>' : '') +
                '<div class="purchase-order-history-totals"><span>الأصناف: ' + esc(money(summary.itemCount)) +
                '</span><span>القطع: ' + esc(money(summary.quantity)) + '</span><span class="purchase-order-history-expected-total">الإجمالي المتوقع: ' +
                esc(purchaseOrderFormatAmount(summary.knownTotal, order.exchangeRateAtCreation, order.secondaryCurrencyNameAtCreation)) +
                '</span></div><div class="purchase-order-history-actions"><button type="button" data-preview-purchase-order="' + esc(order.id) + '">معاينة وتصدير</button>' +
                '<button type="button" data-open-purchase-order="' + esc(order.id) + '">فتح وتعديل</button>' +
                '<button type="button" class="is-delete" data-delete-purchase-order="' + esc(order.id) + '">حذف</button></div></article>';
        }).join('');
    }

    async function loadPurchaseOrderHistory(reset) {
        var currentUser = auth && auth.currentUser;
        if (!currentUser || !currentUser.uid || approvedAuthUid !== currentUser.uid) return;
        if (purchaseOrderHistoryLoading) return;
        if (purchaseOrderHistoryUid !== currentUser.uid) reset = true;
        if (reset) {
            purchaseOrderHistoryGeneration += 1;
            purchaseOrderHistory = [];
            purchaseOrderHistoryLastDoc = null;
            purchaseOrderHistoryHasMore = true;
            purchaseOrderLegacyHistoryOffset = 0;
            purchaseOrderHistoryUid = currentUser.uid;
        } else if (!purchaseOrderHistoryHasMore) {
            return;
        }
        var loadGeneration = purchaseOrderHistoryGeneration;
        var loadUid = currentUser.uid;
        purchaseOrderHistoryLoading = true;
        var moreButton = $('purchaseOrderLoadMore');
        if (moreButton) {
            moreButton.hidden = !purchaseOrderHistory.length && reset;
            moreButton.disabled = true;
        }
        try {
            var pageSize = 5;
            var query = userCollection('purchaseOrders').orderBy('createdAt', 'desc').limit(pageSize);
            if (!reset && purchaseOrderHistoryLastDoc) query = query.startAfter(purchaseOrderHistoryLastDoc);
            var snapshot = await query.get();
            if (loadGeneration !== purchaseOrderHistoryGeneration || !isCurrentAuthUser(loadUid) ||
                approvedAuthUid !== loadUid) return;
            var loadedOrders = snapshot.docs.map(purchaseOrderFromSnapshot);
            loadedOrders.forEach(function (order) {
                if (order.serialNumber !== null) return;
                var legacySerial = purchaseOrderLegacyOrderCount - purchaseOrderLegacyHistoryOffset;
                purchaseOrderLegacyHistoryOffset += 1;
                if (legacySerial > 0) {
                    order.serialNumber = legacySerial;
                    order.orderNumber = purchaseOrderNumberFor(legacySerial);
                }
            });
            purchaseOrderHistory = reset ? loadedOrders : purchaseOrderHistory.concat(loadedOrders);
            purchaseOrderHistoryLastDoc = snapshot.docs.length ? snapshot.docs[snapshot.docs.length - 1] : purchaseOrderHistoryLastDoc;
            purchaseOrderHistoryHasMore = snapshot.docs.length === pageSize;
            renderPurchaseOrderHistory();
        } catch (error) {
            if (loadGeneration !== purchaseOrderHistoryGeneration || !isCurrentAuthUser(loadUid)) return;
            console.error('Unable to load purchase order history:', error);
            notify(error && error.message ? error.message : 'تعذر تحميل سجل طلبات الشراء.');
        } finally {
            if (loadGeneration === purchaseOrderHistoryGeneration) {
                purchaseOrderHistoryLoading = false;
                if (moreButton) {
                    moreButton.hidden = !purchaseOrderHistoryHasMore || !purchaseOrderHistory.length;
                    moreButton.disabled = false;
                }
            }
        }
    }

    function openSavedPurchaseOrder(orderId) {
        if (purchaseOrderSaving || purchaseOrderExporting || purchaseOrderStarting) return;
        var order = purchaseOrderHistory.find(function (entry) { return entry.id === orderId; });
        if (!order) {
            notify('لم يتم العثور على طلب الشراء المحدد. حدّث السجل وحاول مجددًا.');
            return;
        }
        if (purchaseOrderDirty && !window.confirm('ستُفقد التغييرات غير المحفوظة في الطلب الحالي. هل تريد فتح الطلب المحدد؟')) return;
        purchaseOrderId = order.id;
        purchaseOrderSerialNumber = order.serialNumber;
        purchaseOrderIsNew = false;
        purchaseOrderCreatedAt = order.createdAt;
        purchaseOrderLines = order.items.map(function (line) { return purchaseOrderHelpers.normalizeLine(line); });
        purchaseOrderExpandedLines = Object.create(null);
        purchaseOrderSupplierName = order.supplierName;
        purchaseOrderNote = order.note;
        purchaseOrderExchangeRate = validExchangeRate(order.exchangeRateAtCreation);
        purchaseOrderCurrencyMode = order.purchaseCurrencyMode === 'secondary' && purchaseOrderExchangeRate !== null
            ? 'secondary'
            : 'primary';
        if (purchaseOrderExchangeRate === null) {
            purchaseOrderLines.forEach(function (line) {
                line.priceCurrencyMode = 'primary';
                line.unitPriceInput = line.unitPrice === null || line.unitPrice === undefined ? '' : String(line.unitPrice);
                line.unitPriceExchangeRate = null;
            });
        }
        purchaseOrderSecondaryCurrencyName = order.secondaryCurrencyNameAtCreation || secondaryCurrencyName();
        purchaseOrderDirty = false;
        $('purchaseOrderSaveButton').disabled = true;
        $('purchaseOrderSupplier').value = purchaseOrderSupplierName;
        $('purchaseOrderNote').value = purchaseOrderNote;
        $('purchaseOrderMetadata').open = Boolean(purchaseOrderSupplierName || purchaseOrderNote);
        $('purchaseOrderProductSearch').value = '';
        $('purchaseOrderPickerDropdown').hidden = true;
        $('purchaseOrderPickerToggle').setAttribute('aria-expanded', 'false');
        setPurchaseOrderProductSort('stock-asc');
        $('purchaseOrderUnregisteredName').value = '';
        $('purchaseOrderUnregisteredQuantity').value = '1';
        $('purchaseOrderUnregisteredPrice').value = '';
        $('purchaseOrderUnregisteredNote').value = '';
        $('purchaseOrderUnregisteredPrice').setAttribute('aria-invalid', 'false');
        $('purchaseOrderUnregisteredModal').hidden = true;
        $('purchaseOrderUnregisteredToggle').setAttribute('aria-expanded', 'false');
        $('purchaseOrderModal').querySelector('[role="dialog"]').removeAttribute('aria-hidden');
        $('purchaseOrderModal').querySelector('[role="dialog"]').removeAttribute('inert');
        $('purchaseOrderSaveButton').innerHTML = '<i class="fas fa-floppy-disk" aria-hidden="true"></i> حفظ التعديل';
        $('purchaseOrderUnregisteredCurrency').textContent = purchaseOrderPriceCurrency(purchaseOrderCurrencyMode);
        purchaseOrderSetFeedback('', '');
        renderPurchaseOrderProductResults();
        renderPurchaseOrderLines();
        setPurchaseOrderTab('compose');
        openModal('purchaseOrderModal');
    }

    function purchaseOrderValidatedLines() {
        if (!purchaseOrderLines.length) throw new Error('أضف منتجًا واحدًا على الأقل قبل حفظ الطلبية.');
        if (purchaseOrderCurrencyMode === 'secondary' && validExchangeRate(purchaseOrderExchangeRate) === null) {
            throw new Error('لا يوجد سعر صرف محفوظ؛ اختر العملة الأساسية أو أدخل سعر الصرف من إعدادات العملة.');
        }
        var unregisteredFormHasDraft = String($('purchaseOrderUnregisteredName').value || '').trim() ||
            String($('purchaseOrderUnregisteredPrice').value || '').trim() ||
            String($('purchaseOrderUnregisteredNote').value || '').trim() ||
            String($('purchaseOrderUnregisteredQuantity').value || '1') !== '1';
        if (unregisteredFormHasDraft) {
            throw new Error('أضف المنتج غير المسجل إلى الطلبية أو امسح حقوله قبل الحفظ أو التصدير.');
        }
        var seenRegistered = Object.create(null);
        var missingPriceFields = [];
        purchaseOrderLines.forEach(function (sourceLine, index) {
            if (sourceLine.quantityInputInvalid || sourceLine.priceInputInvalid) {
                throw new Error('تحقق من الكميات والأسعار المدخلة قبل المتابعة.');
            }
            var line = purchaseOrderHelpers.normalizeLine(sourceLine);
            sourceLine.priceRequiredMissing = line.unitPrice === null;
            var field = $('purchaseOrderLines').querySelector('[data-purchase-line-price="' + index + '"]');
            if (field) {
                field.setAttribute('aria-invalid', String(sourceLine.priceRequiredMissing));
                if (sourceLine.priceRequiredMissing) missingPriceFields.push(field);
            } else if (sourceLine.priceRequiredMissing) {
                missingPriceFields.push(null);
            }
        });
        if (missingPriceFields.length) {
            throw new Error('أدخل سعر شراء صحيحًا لكل منتج قبل الحفظ أو التصدير.');
        }
        return purchaseOrderLines.map(function (sourceLine) {
            if (sourceLine.quantityInputInvalid || sourceLine.priceInputInvalid) {
                throw new Error('تحقق من الكميات والأسعار المدخلة قبل المتابعة.');
            }
            var line = purchaseOrderHelpers.requireUnitPrice(sourceLine);
            if (line.registered) {
                if (seenRegistered[line.productId]) throw new Error('يوجد منتج مسجل مكرر في الطلبية؛ أعد تحميل الطلب ثم حاول مجددًا.');
                seenRegistered[line.productId] = true;
            } else if (!line.lineId) {
                line.lineId = 'unregistered-' + (window.crypto && window.crypto.randomUUID
                    ? window.crypto.randomUUID()
                    : Date.now().toString(36) + Math.random().toString(36).slice(2));
            }
            return line;
        });
    }

    function savePurchaseOrderRecord(orderData, requestId, serialBase, legacyOrderCount, existingSerial) {
        var counterRef = purchaseOrderCounterReference();
        var orderRef = userCollection('purchaseOrders').doc(requestId);
        return db.runTransaction(function (transaction) {
            return transaction.get(counterRef).then(function (snapshot) {
                var counterData = snapshot.exists ? snapshot.data() || {} : {};
                var currentCounter = snapshot.exists ? Number(counterData.purchaseOrderCounter) : Number(serialBase);
                var storedLegacyCount = snapshot.exists ? Number(counterData.legacyOrderCount) : Number(legacyOrderCount);
                if (!Number.isSafeInteger(currentCounter) || currentCounter < 0 ||
                    !Number.isSafeInteger(storedLegacyCount) || storedLegacyCount < 0) {
                    throw new Error('عداد أرقام طلبات الشراء غير صالح.');
                }
                var serialNumber = Number(existingSerial);
                if (!Number.isSafeInteger(serialNumber) || serialNumber < 1) {
                    serialNumber = currentCounter + 1;
                }
                if (!Number.isSafeInteger(serialNumber) || serialNumber < 1) {
                    throw new Error('وصل عداد طلبات الشراء إلى الحد الأقصى.');
                }
                var nextCounter = Math.max(currentCounter, serialNumber);
                var savedOrder = Object.assign({}, orderData, {
                    serialNumber: serialNumber,
                    orderNumber: purchaseOrderNumberFor(serialNumber)
                });
                transaction.set(counterRef, {
                    type: 'purchase-order-counter',
                    source: SOURCE,
                    purchaseOrderCounter: nextCounter,
                    legacyOrderCount: storedLegacyCount,
                    updatedAt: Date.now()
                }, { merge: true });
                transaction.set(orderRef, sanitizeFirestoreData(savedOrder));
                return { serialNumber: serialNumber, orderNumber: savedOrder.orderNumber };
            });
        });
    }

    async function savePurchaseOrder() {
        if (purchaseOrderSaving || purchaseOrderExporting || purchaseOrderStarting) return;
        var currentUser = auth && auth.currentUser;
        if (!currentUser || !currentUser.uid || approvedAuthUid !== currentUser.uid) {
            purchaseOrderSetFeedback('انتهت صلاحية الجلسة؛ أعد تسجيل الدخول قبل الحفظ.', 'error');
            return;
        }
        if (!isGuestTrialUser() && offlineReadOnlyMode) {
            purchaseOrderSetFeedback('البيانات للقراءة فقط حتى يكتمل التحقق من الحساب والاتصال.', 'error');
            return;
        }
        var lines;
        var summary;
        try {
            lines = purchaseOrderValidatedLines();
            summary = purchaseOrderHelpers.summarize(lines);
        } catch (error) {
            purchaseOrderSetFeedback(error.message || 'تحقق من بيانات الطلبية.', 'error');
            return;
        }
        var uid = currentUser.uid;
        var requestId = purchaseOrderId;
        var orderData = {
            schemaVersion: 1,
            recordType: 'purchaseOrder',
            orderId: requestId,
            supplierName: String($('purchaseOrderSupplier').value || '').trim(),
            note: String($('purchaseOrderNote').value || '').trim(),
            createdAt: purchaseOrderIsNew ? Date.now() : purchaseOrderCreatedAt,
            updatedAt: Date.now(),
            createdByUid: uid,
            purchaseCurrencyMode: purchaseOrderCurrencyMode,
            exchangeRateAtCreation: purchaseOrderExchangeRate,
            secondaryCurrencyNameAtCreation: purchaseOrderSecondaryCurrencyName,
            items: lines,
            summary: summary
        };
        purchaseOrderSaving = true;
        $('purchaseOrderSaveButton').disabled = true;
        $('purchaseOrderSaveButton').dataset.saving = 'true';
        purchaseOrderSetFeedback('جارٍ حفظ طلب الشراء…', '');
        try {
            var savedOrder = await savePurchaseOrderRecord(
                orderData,
                requestId,
                purchaseOrderSerialBase,
                purchaseOrderLegacyOrderCount,
                purchaseOrderIsNew ? null : purchaseOrderSerialNumber
            );
            if (!isCurrentAuthUser(uid) || approvedAuthUid !== uid || purchaseOrderId !== requestId) return;
            purchaseOrderSerialNumber = savedOrder.serialNumber;
            purchaseOrderIsNew = false;
            purchaseOrderLines = lines;
            purchaseOrderSupplierName = orderData.supplierName;
            purchaseOrderNote = orderData.note;
            purchaseOrderCreatedAt = orderData.createdAt;
            purchaseOrderDirty = false;
            $('purchaseOrderSaveButton').innerHTML = '<i class="fas fa-floppy-disk" aria-hidden="true"></i> حفظ التعديل';
            purchaseOrderSetFeedback('تم حفظ الطلبية في سجل طلبات الشراء دون تغيير المخزون أو المبيعات.', 'success');
            renderPurchaseOrderLines();
            loadPurchaseOrderHistory(true);
            notify('تم حفظ طلبية الشراء.');
        } catch (error) {
            console.error('Unable to save purchase order:', error);
            purchaseOrderSetFeedback(error && error.message ? error.message : 'تعذر حفظ طلبية الشراء.', 'error');
        } finally {
            purchaseOrderSaving = false;
            $('purchaseOrderSaveButton').dataset.saving = 'false';
            $('purchaseOrderSaveButton').disabled = !purchaseOrderDirty;
        }
    }

    async function deletePurchaseOrder(orderId) {
        if (purchaseOrderSaving || purchaseOrderExporting || purchaseOrderStarting) return;
        var order = purchaseOrderHistory.find(function (entry) { return entry.id === orderId; });
        if (!order) return;
        var message = 'حذف طلب الشراء ' + order.orderNumber + ' نهائيًا من السجل؟';
        if (purchaseOrderId === orderId && purchaseOrderDirty) message += ' ستُحذف أيضًا التعديلات غير المحفوظة.';
        if (!window.confirm(message)) return;
        var currentUser = auth && auth.currentUser;
        if (!currentUser || !currentUser.uid || approvedAuthUid !== currentUser.uid) {
            notify('انتهت صلاحية الجلسة؛ أعد تسجيل الدخول قبل الحذف.');
            return;
        }
        if (!isGuestTrialUser() && offlineReadOnlyMode) {
            notify('لا يمكن حذف طلب شراء قبل اكتمال التحقق من الحساب والاتصال.');
            return;
        }
        var uid = currentUser.uid;
        try {
            await userCollection('purchaseOrders').doc(orderId).delete();
            if (!isCurrentAuthUser(uid) || approvedAuthUid !== uid) return;
            purchaseOrderHistory = purchaseOrderHistory.filter(function (entry) { return entry.id !== orderId; });
            renderPurchaseOrderHistory();
            notify('تم حذف الطلبية.');
            if (purchaseOrderId === orderId) {
                purchaseOrderDirty = false;
                await startNewPurchaseOrder();
                setPurchaseOrderTab('history');
            }
        } catch (error) {
            console.error('Unable to delete purchase order:', error);
            notify(error && error.message ? error.message : 'تعذر حذف طلب الشراء.');
        }
    }

    function updatePurchaseOrderLineTotal(index) {
        var line = purchaseOrderLines[index];
        var total = $('purchaseOrderLines').querySelector('[data-purchase-line-total="' + index + '"]');
        if (!line || !total) return;
        if (line.unitPrice === null || line.unitPrice === undefined) {
            total.textContent = 'سعر الشراء مطلوب لإكمال الإجمالي';
            total.classList.add('is-unpriced');
            return;
        }
        try {
            var normalized = purchaseOrderHelpers.normalizeLine(line);
            line.lineTotal = normalized.lineTotal;
            total.textContent = 'إجمالي التكلفة: ' + purchaseOrderFormatAmount(
                normalized.lineTotal,
                purchaseOrderExchangeRate,
                purchaseOrderSecondaryCurrencyName
            );
            total.classList.remove('is-unpriced');
        } catch (error) {
            total.textContent = error.message || 'تحقق من بيانات الصنف.';
            total.classList.add('is-unpriced');
        }
    }

    function handlePurchaseOrderLineInput(event) {
        var field = event.target;
        var quantityField = field.closest('[data-purchase-line-quantity]');
        var priceField = field.closest('[data-purchase-line-price]');
        var noteField = field.closest('[data-purchase-line-note]');
        if (!quantityField && !priceField && !noteField) return;
        var lineField = quantityField || priceField || noteField;
        var lineFieldIndex = quantityField
            ? lineField.dataset.purchaseLineQuantity
            : priceField ? lineField.dataset.purchaseLinePrice : lineField.dataset.purchaseLineNote;
        var index = Number(lineFieldIndex);
        if (!Number.isInteger(index) || !purchaseOrderLines[index]) return;
        var line = purchaseOrderLines[index];
        markPurchaseOrderDirty();
        if (noteField) {
            line.note = noteField.value;
            line.noteInput = noteField.value;
            return;
        }
        if (quantityField) {
            var quantity = purchaseOrderHelpers.finiteNumber(quantityField.value);
            line.quantityInput = quantityField.value;
            line.quantityInputInvalid = quantity === null || quantity <= 0;
            quantityField.setAttribute('aria-invalid', String(line.quantityInputInvalid));
            if (!line.quantityInputInvalid) {
                line.quantity = quantity;
                delete line.quantityInputInvalid;
                delete line.quantityInput;
            } else {
                purchaseOrderSetFeedback('أدخل كمية أكبر من صفر لكل صنف.', 'error');
            }
            var summaryQuantity = $('purchaseOrderLines').querySelector('[data-purchase-line-summary-quantity="' + index + '"]');
            if (summaryQuantity) {
                summaryQuantity.textContent = line.quantityInputInvalid ? line.quantityInput : money(line.quantity);
            }
        } else {
            var inputText = String(priceField.value || '').trim();
            var inputPrice = purchaseOrderHelpers.finiteNumber(inputText);
            line.priceInputDraft = priceField.value;
            line.priceInputInvalid = inputText !== '' && (inputPrice === null || inputPrice < 0);
            if (inputText === '') {
                line.unitPrice = null;
                line.unitPriceInput = null;
                line.priceInputInvalid = false;
                line.priceRequiredMissing = true;
                delete line.priceInputDraft;
            } else if (line.priceInputInvalid) {
                line.unitPrice = null;
                line.unitPriceInput = null;
                purchaseOrderSetFeedback('أدخل سعرًا صحيحًا غير سالب.', 'error');
            } else {
                var rate = validExchangeRate(line.unitPriceExchangeRate) || validExchangeRate(purchaseOrderExchangeRate);
                if (line.priceCurrencyMode === 'secondary' && rate === null) {
                    line.unitPrice = null;
                    line.unitPriceInput = null;
                    line.priceInputInvalid = true;
                    purchaseOrderSetFeedback('لا يوجد سعر صرف محفوظ لتحويل السعر إلى العملة الأساسية.', 'error');
                } else {
                    line.unitPriceInput = inputPrice;
                    line.unitPrice = line.priceCurrencyMode === 'secondary' ? inputPrice / rate : inputPrice;
                    line.unitPriceExchangeRate = line.priceCurrencyMode === 'secondary' ? rate : null;
                    line.priceInputInvalid = false;
                    delete line.priceRequiredMissing;
                    delete line.priceInputDraft;
                }
            }
            priceField.setAttribute('aria-invalid', String(line.priceInputInvalid || line.priceRequiredMissing));
        }
        updatePurchaseOrderLineTotal(index);
        renderPurchaseOrderSummary();
        if (quantityField) updatePurchaseOrderProductAddButtons();
    }

    function addRegisteredProductToPurchaseOrder(productId) {
        if (purchaseOrderLines.some(function (line) { return line.quantityInputInvalid || line.priceInputInvalid; })) {
            purchaseOrderSetFeedback('صحح الكمية أو السعر غير الصالح قبل إضافة منتج آخر.', 'error');
            return;
        }
        var product = items.find(function (item) { return String(item.id) === String(productId); });
        if (!product) {
            purchaseOrderSetFeedback('لم يعد المنتج متاحًا في بيانات المخزون الحالية. حدّث المنتجات وحاول مجددًا.', 'error');
            return;
        }
        try {
            var existingLineIndex = purchaseOrderLines.findIndex(function (line) {
                return line.registered && line.productId === String(product.id);
            });
            var existingLine = existingLineIndex >= 0 ? purchaseOrderLines[existingLineIndex] : null;
            var shouldApplyDefaultPrice = !existingLine || existingLine.unitPrice === null || existingLine.unitPrice === undefined;
            var storedPurchasePrice = purchaseOrderHelpers.finiteNumber(product.purchasePrice);
            purchaseOrderLines = purchaseOrderHelpers.upsertRegisteredLine(purchaseOrderLines, product, 1)
                .map(function (line) {
                    if (!line.registered || line.productId !== String(product.id) || !shouldApplyDefaultPrice) return line;
                    return purchaseOrderHelpers.normalizeLine(Object.assign({}, line, {
                        unitPrice: line.unitPrice === null || line.unitPrice === undefined
                            ? storedPurchasePrice
                            : line.unitPrice,
                        priceCurrencyMode: purchaseOrderCurrencyMode,
                        unitPriceExchangeRate: purchaseOrderExchangeRate
                    }));
                });
            purchaseOrderExpandedLines[existingLineIndex >= 0 ? existingLineIndex : purchaseOrderLines.length - 1] = false;
            markPurchaseOrderDirty();
            renderPurchaseOrderLines();
        } catch (error) {
            purchaseOrderSetFeedback(error.message || 'تعذر إضافة المنتج إلى الطلبية.', 'error');
        }
    }

    function addUnregisteredProductToPurchaseOrder() {
        if (purchaseOrderLines.some(function (line) { return line.quantityInputInvalid || line.priceInputInvalid; })) {
            purchaseOrderSetFeedback('صحح الكمية أو السعر غير الصالح قبل إضافة منتج آخر.', 'error');
            return;
        }
        var productName = String($('purchaseOrderUnregisteredName').value || '').trim();
        var productNote = String($('purchaseOrderUnregisteredNote').value || '').trim();
        var quantity = purchaseOrderHelpers.finiteNumber($('purchaseOrderUnregisteredQuantity').value);
        var inputText = String($('purchaseOrderUnregisteredPrice').value || '').trim();
        var inputPrice = purchaseOrderHelpers.finiteNumber(inputText);
        if (!productName) {
            purchaseOrderSetFeedback('أدخل اسم المنتج غير المسجل.', 'error');
            return;
        }
        if (quantity === null || quantity <= 0) {
            purchaseOrderSetFeedback('أدخل كمية مطلوبة أكبر من صفر.', 'error');
            return;
        }
        if (inputText === '' || inputPrice === null || inputPrice < 0) {
            $('purchaseOrderUnregisteredPrice').setAttribute('aria-invalid', 'true');
            purchaseOrderSetFeedback('أدخل سعر شراء صحيحًا للمنتج قبل إضافته.', 'error');
            return;
        }
        $('purchaseOrderUnregisteredPrice').setAttribute('aria-invalid', 'false');
        var rate = validExchangeRate(purchaseOrderExchangeRate);
        if (purchaseOrderCurrencyMode === 'secondary' && rate === null) {
            purchaseOrderSetFeedback('لا يوجد سعر صرف محفوظ. اختر العملة الأساسية أو أدخل سعر الصرف من إعدادات العملة.', 'error');
            return;
        }
        var unitPrice = inputPrice === null
            ? null
            : purchaseOrderCurrencyMode === 'secondary' ? inputPrice / rate : inputPrice;
        try {
            var addedLineIndex = purchaseOrderLines.length;
            purchaseOrderLines.push(purchaseOrderHelpers.normalizeLine({
                lineId: 'unregistered-' + (window.crypto && window.crypto.randomUUID
                    ? window.crypto.randomUUID()
                    : Date.now().toString(36) + Math.random().toString(36).slice(2)),
                registered: false,
                productName: productName,
                note: productNote,
                quantity: quantity,
                unitPrice: unitPrice,
                unitPriceInput: inputPrice,
                unitPriceExchangeRate: purchaseOrderCurrencyMode === 'secondary' ? rate : null,
                priceCurrencyMode: purchaseOrderCurrencyMode
            }));
            purchaseOrderExpandedLines[addedLineIndex] = false;
            markPurchaseOrderDirty();
            $('purchaseOrderUnregisteredName').value = '';
            $('purchaseOrderUnregisteredQuantity').value = '1';
            $('purchaseOrderUnregisteredPrice').value = '';
            $('purchaseOrderUnregisteredNote').value = '';
            $('purchaseOrderUnregisteredPrice').setAttribute('aria-invalid', 'false');
            closeModal('purchaseOrderUnregisteredModal');
            renderPurchaseOrderLines();
        } catch (error) {
            purchaseOrderSetFeedback(error.message || 'تعذر إضافة المنتج غير المسجل.', 'error');
        }
    }

    function purchaseOrderPreviewSetStatus(message, isError) {
        var status = $('purchaseOrderPreviewStatus');
        status.textContent = message || '';
        status.classList.toggle('is-error', Boolean(isError));
        status.classList.toggle('is-success', Boolean(message) && !isError);
    }

    function purchaseOrderCanvasTextLines(context, value, maxWidth) {
        var lines = [];
        String(value).split(/\r?\n/).forEach(function (paragraph) {
            var words = paragraph.split(/\s+/).filter(Boolean);
            if (!words.length) {
                lines.push('');
                return;
            }
            var line = '';
            words.forEach(function (word) {
                var candidate = line ? line + ' ' + word : word;
                if (context.measureText(candidate).width <= maxWidth) {
                    line = candidate;
                    return;
                }
                if (line) lines.push(line);
                line = '';
                Array.from(word).forEach(function (character) {
                    var next = line + character;
                    if (context.measureText(next).width <= maxWidth) line = next;
                    else {
                        if (line) lines.push(line);
                        line = character;
                    }
                });
            });
            if (line) lines.push(line);
        });
        return lines;
    }

    function raisePurchaseOrderHeaderContent(canvas, imageScale) {
        var scale = imageScale === 3 ? 3 : 1;
        var sourceStart = 120 * scale;
        var destinationStart = 82 * scale;
        var contentShift = sourceStart - destinationStart;
        var result = document.createElement('canvas');
        result.width = canvas.width;
        result.height = canvas.height - contentShift;
        var context = result.getContext('2d');
        if (!context) throw new Error('Canvas غير متاح لرفع بيانات ترويسة الطلب.');
        context.drawImage(canvas, 0, 0, canvas.width, sourceStart, 0, 0, canvas.width, sourceStart);
        context.fillStyle = '#ffffff';
        context.fillRect(22 * scale, 80 * scale, 796 * scale, 28 * scale);
        context.drawImage(
            canvas,
            0,
            sourceStart,
            canvas.width,
            canvas.height - sourceStart,
            0,
            destinationStart,
            canvas.width,
            canvas.height - sourceStart
        );
        return result;
    }

    function removePurchaseOrderContinuationMarker(canvas, imageScale, rowHeight, originalHeight) {
        var scale = imageScale === 3 ? 3 : 1;
        var context = canvas.getContext('2d');
        if (!context) throw new Error('Canvas غير متاح لنقل تنبيه متابعة الطلبية.');
        var markerY = 286 + rowHeight + canvas.height / scale - originalHeight;
        context.fillStyle = '#ffffff';
        context.fillRect(200 * scale, (markerY - 14) * scale, 440 * scale, 24 * scale);
        return canvas;
    }

    function fitPurchaseOrderCanvasToA4(canvas, imageScale) {
        var scale = imageScale === 3 ? 3 : 1;
        var pageWidth = 840 * scale;
        var pageHeight = 1188 * scale;
        var copyWidth = Math.min(canvas.width, pageWidth);
        var copyHeight = Math.min(canvas.height, pageHeight);
        var result = document.createElement('canvas');
        result.width = pageWidth;
        result.height = pageHeight;
        var context = result.getContext('2d');
        if (!context) throw new Error('Canvas غير متاح لضبط أبعاد صورة طلب الشراء.');
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, pageWidth, pageHeight);
        context.drawImage(canvas, 0, 0, copyWidth, copyHeight, 0, 0, copyWidth, copyHeight);
        context.fillStyle = '#ffffff';
        context.fillRect(0, 1148 * scale, pageWidth, 40 * scale);
        var previousBorderY = canvas.height - 20 * scale;
        if (previousBorderY < pageHeight) {
            context.fillRect(0, previousBorderY - 2 * scale, pageWidth, 4 * scale);
        }
        context.strokeStyle = '#c6a253';
        context.lineWidth = 2 * scale;
        context.strokeRect(20 * scale, 20 * scale, pageWidth - 40 * scale, pageHeight - 40 * scale);
        return result;
    }

    function addPurchaseOrderDeveloperCredit(canvas, imageScale, continues) {
        var scale = imageScale === 3 ? 3 : 1;
        var context = canvas.getContext('2d');
        if (!context) throw new Error('Canvas غير متاح لإضافة اسم المطور إلى الصورة.');
        context.textBaseline = 'alphabetic';
        context.direction = 'rtl';
        context.fillStyle = '#555555';
        context.font = '400 ' + (7 * scale) + 'px CairoLocal, Cairo, Arial, sans-serif';
        if (continues) {
            context.textAlign = 'left';
            context.font = '700 ' + (7 * scale) + 'px CairoLocal, Cairo, Arial, sans-serif';
            context.fillText('يتبع في الصفحة التالية', 40 * scale, 1161 * scale);
        }
        context.textAlign = 'right';
        context.font = '400 ' + (7 * scale) + 'px CairoLocal, Cairo, Arial, sans-serif';
        context.fillText(
            'تم التطوير بواسطة: Bosranos +963 9377 086 49',
            800 * scale,
            1161 * scale
        );
        return canvas;
    }

    function purchaseOrderMetadataLayout(order, scale) {
        var supplier = String(order.supplierName || '').trim();
        var note = String(order.note || '').trim();
        var sourceContext = document.createElement('canvas').getContext('2d');
        if (!sourceContext) throw new Error('Canvas غير متاح لإضافة بيانات الطلب إلى الصورة.');
        sourceContext.direction = 'rtl';
        sourceContext.font = '700 ' + (13 * scale) + 'px CairoLocal, Cairo, Arial, sans-serif';
        var allSupplierLines = supplier
            ? purchaseOrderCanvasTextLines(sourceContext, 'اسم المورد: ' + supplier, 740 * scale)
            : [];
        sourceContext.font = '700 ' + (13 * scale) + 'px CairoLocal, Cairo, Arial, sans-serif';
        var noteLabel = 'ملاحظة: ';
        var noteLabelWidth = sourceContext.measureText(noteLabel).width;
        sourceContext.font = '400 ' + (13 * scale) + 'px CairoLocal, Cairo, Arial, sans-serif';
        var allNoteLines = note
            ? purchaseOrderCanvasTextLines(sourceContext, note, 740 * scale - noteLabelWidth)
            : [];
        var metadataLineCount = allSupplierLines.length + allNoteLines.length;
        return {
            supplierLines: allSupplierLines,
            noteLines: allNoteLines,
            noteLabel: noteLabel,
            noteLabelWidth: noteLabelWidth,
            contentShift: metadataLineCount
                ? (24 + Math.max(0, metadataLineCount - 1) * 18) * scale
                : 0
        };
    }

    function addPurchaseOrderMetadataToCanvas(canvas, order, imageScale, options) {
        options = options || {};
        var scale = imageScale === 3 ? 3 : 1;
        var layout = purchaseOrderMetadataLayout(order, scale);
        if (!layout.contentShift) return canvas;
        var supplierLines = options.supplier ? layout.supplierLines : [];
        var noteLines = options.note ? layout.noteLines : [];
        var noteLabel = layout.noteLabel;
        var noteLabelWidth = layout.noteLabelWidth;
        var contentShift = layout.contentShift;
        var headerEnd = 170 * scale;
        var contentStart = 178 * scale;
        var result = document.createElement('canvas');
        result.width = canvas.width;
        result.height = canvas.height + contentShift;
        var context = result.getContext('2d');
        if (!context) throw new Error('Canvas غير متاح لإضافة بيانات الطلب إلى الصورة.');
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, result.width, result.height);
        context.drawImage(canvas, 0, 0, canvas.width, headerEnd, 0, 0, canvas.width, headerEnd);
        context.drawImage(
            canvas,
            0,
            contentStart,
            canvas.width,
            canvas.height - contentStart,
            0,
            contentStart + contentShift,
            canvas.width,
            canvas.height - contentStart
        );
        context.strokeStyle = '#c6a253';
        context.lineWidth = 2 * scale;
        context.strokeRect(20 * scale, 20 * scale, result.width - 40 * scale, result.height - 40 * scale);
        context.textBaseline = 'alphabetic';
        context.direction = 'rtl';
        context.fillStyle = '#243449';
        context.textAlign = 'right';
        context.font = '700 ' + (13 * scale) + 'px CairoLocal, Cairo, Arial, sans-serif';
        supplierLines.forEach(function (line, index) {
            context.fillText(line, 792 * scale, (160 + index * 18) * scale, 740 * scale);
        });
        if (noteLines.length) {
            var noteTop = 160 + supplierLines.length * 18 + 2;
            var noteRightEdge = 792 * scale;
            context.fillStyle = '#243449';
            context.font = '700 ' + (13 * scale) + 'px CairoLocal, Cairo, Arial, sans-serif';
            context.fillText(noteLabel, noteRightEdge, noteTop * scale, noteLabelWidth);
            context.fillStyle = '#c66d72';
            context.font = '400 ' + (13 * scale) + 'px CairoLocal, Cairo, Arial, sans-serif';
            context.fillText(noteLines[0], noteRightEdge - noteLabelWidth, noteTop * scale, 740 * scale - noteLabelWidth);
            context.textAlign = 'right';
            noteLines.slice(1).forEach(function (line, index) {
                context.fillText(line, 792 * scale, (noteTop + (index + 1) * 18) * scale, 740 * scale);
            });
        }
        return result;
    }

    function addPurchaseOrderSummaryToCanvas(canvas, order, prepared, imageScale, includeTotal) {
        var summary = purchaseOrderHelpers.summarize(order.items);
        var totalText = summary.pricingComplete
            ? purchaseOrderFormatAmount(summary.knownTotal, order.exchangeRateAtCreation, order.secondaryCurrencyNameAtCreation)
            : 'غير مكتملة';
        var scale = imageScale === 3 ? 3 : 1;
        var lastPage = prepared.pages[prepared.pages.length - 1] || [];
        var rowsHeight = lastPage.reduce(function (height, row) {
            return height + (Number(row.height) || 0);
        }, 0);
        // Keep these table dimensions aligned with the renderer's summary position.
        var summaryTop = 220 + 42 + rowsHeight + 10;
        var result = document.createElement('canvas');
        result.width = canvas.width;
        result.height = canvas.height;
        var context = result.getContext('2d');
        if (!context) throw new Error('Canvas غير متاح لإضافة ملخص الطلبية إلى الصورة.');
        context.drawImage(canvas, 0, 0);
        context.fillStyle = '#ffffff';
        context.fillRect(32 * scale, summaryTop * scale, 776 * scale, 88 * scale);
        context.direction = 'rtl';
        context.textAlign = 'right';
        context.textBaseline = 'alphabetic';
        context.fillStyle = '#0f766e';
        context.font = '800 ' + (15 * scale) + 'px CairoLocal, Cairo, Arial, sans-serif';
        context.fillText('ملخص الطلبية', 796 * scale, (summaryTop + 22) * scale);

        var gap = 12;
        var metricY = (summaryTop + 32) * scale;
        var metricHeight = 43 * scale;
        var metricWidth = includeTotal ? (760 - gap) / 2 : 760;
        var itemCountText = money(summary.itemCount) + ' صنف / ' + money(summary.quantity) + ' قطعة';

        function drawMetric(x, width, label, value, isTotal) {
            var left = x * scale;
            var scaledWidth = width * scale;
            context.fillStyle = isTotal
                ? (summary.pricingComplete ? '#eaf6ef' : '#fff3f2')
                : '#ffffff';
            context.fillRect(left, metricY, scaledWidth, metricHeight);
            context.strokeStyle = isTotal
                ? (summary.pricingComplete ? '#a7d7b8' : '#e5a5a5')
                : '#cbd5df';
            context.lineWidth = scale;
            context.strokeRect(left, metricY, scaledWidth, metricHeight);
            context.textAlign = 'center';
            context.fillStyle = '#53657a';
            context.font = '600 ' + (9 * scale) + 'px CairoLocal, Cairo, Arial, sans-serif';
            context.fillText(label, left + scaledWidth / 2, (summaryTop + 47) * scale, scaledWidth - 10 * scale);
            context.fillStyle = isTotal
                ? (summary.pricingComplete ? '#176b59' : '#b42318')
                : '#0f766e';
            context.font = '800 ' + (11 * scale) + 'px CairoLocal, Cairo, Arial, sans-serif';
            context.fillText(value, left + scaledWidth / 2, (summaryTop + 65) * scale, scaledWidth - 10 * scale);
        }

        if (includeTotal) {
            drawMetric(40 + metricWidth + gap, metricWidth, 'إجمالي عدد الأصناف', itemCountText, false);
            drawMetric(40, metricWidth, 'القيمة الإجمالية', totalText, true);
        } else {
            drawMetric(40, metricWidth, 'إجمالي عدد الأصناف', itemCountText, false);
        }
        return result;
    }

    function purchaseOrderPreviewOptions() {
        return {
            supplier: $('purchaseOrderPreviewSupplierOption').checked,
            note: $('purchaseOrderPreviewNoteOption').checked,
            total: $('purchaseOrderPreviewTotalOption').checked
        };
    }

    function setPurchaseOrderPreviewOptionsDisabled(disabled) {
        [
            'purchaseOrderPreviewSupplierOption',
            'purchaseOrderPreviewNoteOption',
            'purchaseOrderPreviewTotalOption'
        ].forEach(function (id) {
            var input = $(id);
            input.disabled = Boolean(disabled);
            input.closest('label').classList.toggle('is-checked', input.checked);
        });
    }

    function resetPurchaseOrderPreviewOptions() {
        [
            'purchaseOrderPreviewSupplierOption',
            'purchaseOrderPreviewNoteOption',
            'purchaseOrderPreviewTotalOption'
        ].forEach(function (id) {
            var input = $(id);
            input.checked = false;
            input.disabled = false;
            input.closest('label').classList.remove('is-checked');
        });
    }

    function purchaseOrderUseFullPageLayout(prepared, order) {
        if (!prepared || !Array.isArray(prepared.rows)) {
            throw new Error('تعذر تجهيز صفوف طلب الشراء لتوزيعها على الصفحة.');
        }
        var metadataShift = purchaseOrderMetadataLayout(order, 1).contentShift;
        var maxContinuationRowHeight = Math.min(880, 914 - metadataShift);
        var maxSummaryRowHeight = Math.min(810, 826 - metadataShift);
        if (maxContinuationRowHeight <= 0 || maxSummaryRowHeight <= 0) {
            throw new Error('بيانات الطلب لا تترك مساحة كافية لملخص الصورة وتذييلها.');
        }
        var rowHeights = prepared.rows.map(function (row) {
            var height = purchaseOrderHelpers.finiteNumber(row && row.height);
            if (height === null || height <= 0) throw new Error('ارتفاع صف طلب الشراء غير صالح.');
            return height;
        });
        var pages = [];
        var startIndex = 0;
        while (startIndex < prepared.rows.length) {
            var remainingHeight = rowHeights.slice(startIndex).reduce(function (total, height) {
                return total + height;
            }, 0);
            if (remainingHeight <= maxSummaryRowHeight || startIndex === prepared.rows.length - 1) {
                pages.push(prepared.rows.slice(startIndex));
                break;
            }
            var pageRows = [];
            var pageHeight = 0;
            while (startIndex + pageRows.length < prepared.rows.length - 1) {
                var nextIndex = startIndex + pageRows.length;
                var nextHeight = rowHeights[nextIndex];
                if (pageHeight + nextHeight > maxContinuationRowHeight) break;
                pageRows.push(prepared.rows[nextIndex]);
                pageHeight += nextHeight;
            }
            if (!pageRows.length) pageRows.push(prepared.rows[startIndex]);
            pages.push(pageRows);
            startIndex += pageRows.length;
        }
        if (!pages.length) pages.push([]);
        return Object.assign({}, prepared, { pages: pages });
    }

    function renderPurchaseOrderPreviewCanvases(prepared, order, imageScale, options) {
        var renderer = window.IdaraPurchaseOrderRenderer;
        var pageTotal = renderer.pageCount(prepared);
        if (!pageTotal) throw new Error('لم يتم إنشاء صفحات لمعاينة طلب الشراء.');
        var canvases = [];
        for (var pageIndex = 0; pageIndex < pageTotal; pageIndex += 1) {
            var canvas = renderer.renderPage(prepared, pageIndex, imageScale);
            var scale = imageScale === 3 ? 3 : 1;
            var originalHeight = canvas.height / scale;
            var rowHeight = prepared.pages[pageIndex].reduce(function (total, row) {
                return total + row.height;
            }, 0);
            if (pageIndex === pageTotal - 1) {
                canvas = addPurchaseOrderSummaryToCanvas(canvas, order, prepared, imageScale, options.total);
            }
            canvas = addPurchaseOrderMetadataToCanvas(canvas, order, imageScale, options);
            canvas = raisePurchaseOrderHeaderContent(canvas, imageScale);
            if (pageIndex < pageTotal - 1) {
                canvas = removePurchaseOrderContinuationMarker(canvas, imageScale, rowHeight, originalHeight);
            }
            canvas = fitPurchaseOrderCanvasToA4(canvas, imageScale);
            canvas = addPurchaseOrderDeveloperCredit(canvas, imageScale, pageIndex < pageTotal - 1);
            canvas.classList.add('invoice-preview-canvas');
            canvas.setAttribute('role', 'img');
            canvas.setAttribute('aria-label', 'معاينة صفحة طلب الشراء ' + (pageIndex + 1));
            canvases.push(canvas);
        }
        return canvases;
    }

    function refreshPurchaseOrderPreview() {
        if (!purchaseOrderPreviewPrepared || !purchaseOrderPreviewOrder || $('purchaseOrderPreviewModal').hidden) return;
        try {
            var canvases = renderPurchaseOrderPreviewCanvases(
                purchaseOrderPreviewPrepared,
                purchaseOrderPreviewOrder,
                1,
                purchaseOrderPreviewOptions()
            );
            $('purchaseOrderPreviewContent').replaceChildren.apply($('purchaseOrderPreviewContent'), canvases);
            updateModalScrollNavigation();
            $('exportSavedPurchaseOrderButton').disabled = false;
            purchaseOrderPreviewSetStatus('', false);
        } catch (error) {
            console.error('Unable to update purchase order preview:', error);
            $('exportSavedPurchaseOrderButton').disabled = true;
            purchaseOrderPreviewSetStatus(error && error.message ? error.message : 'تعذر تحديث معاينة الطلبية.', true);
        }
    }

    async function openPurchaseOrderHistoryPreview(orderId, sourceButton) {
        if (purchaseOrderExporting || purchaseOrderSaving || purchaseOrderStarting) return false;
        var order = purchaseOrderHistory.find(function (entry) { return entry.id === orderId; });
        if (!order) {
            notify('لم يتم العثور على طلب الشراء المحدد. حدّث السجل وحاول مجددًا.');
            return false;
        }
        var renderer = window.IdaraPurchaseOrderRenderer;
        if (!renderer || typeof renderer.prepare !== 'function' || typeof renderer.renderPage !== 'function') {
            notify('أداة معاينة الطلبات غير متاحة؛ أعد تحميل التطبيق.');
            return false;
        }

        var revision = ++purchaseOrderPreviewRevision;
        purchaseOrderPreviewOrder = order;
        purchaseOrderPreviewPrepared = null;
        purchaseOrderPreviewReturnFocus = sourceButton;
        var content = $('purchaseOrderPreviewContent');
        var exportButton = $('exportSavedPurchaseOrderButton');
        resetPurchaseOrderPreviewOptions();
        setPurchaseOrderPreviewOptionsDisabled(true);
        $('purchaseOrderPreviewTitle').textContent = 'معاينة طلب الشراء ' + order.orderNumber;
        content.innerHTML = '<p class="invoice-preview-loading">جارٍ تجهيز معاينة الطلبية...</p>';
        purchaseOrderPreviewSetStatus('', false);
        exportButton.disabled = true;
        openModal('purchaseOrderPreviewModal');
        $('purchaseOrderPreviewModal').querySelector('.close-button').focus();
        $('purchaseOrderModal').querySelector('[role="dialog"]').setAttribute('aria-hidden', 'true');
        $('purchaseOrderModal').querySelector('[role="dialog"]').setAttribute('inert', '');

        try {
            var prepared = purchaseOrderUseFullPageLayout(await renderer.prepare(order), order);
            if (revision !== purchaseOrderPreviewRevision || $('purchaseOrderPreviewModal').hidden) return false;
            purchaseOrderPreviewPrepared = prepared;
            var canvases = renderPurchaseOrderPreviewCanvases(prepared, order, 1, purchaseOrderPreviewOptions());
            if (revision !== purchaseOrderPreviewRevision || $('purchaseOrderPreviewModal').hidden) return false;
            content.replaceChildren.apply(content, canvases);
            updateModalScrollNavigation();
            setPurchaseOrderPreviewOptionsDisabled(false);
            exportButton.disabled = false;
            return true;
        } catch (error) {
            if (revision !== purchaseOrderPreviewRevision || $('purchaseOrderPreviewModal').hidden) return false;
            console.error('Unable to render purchase order preview:', error);
            purchaseOrderPreviewPrepared = null;
            setPurchaseOrderPreviewOptionsDisabled(true);
            content.innerHTML = '';
            purchaseOrderPreviewSetStatus(error && error.message ? error.message : 'تعذر تجهيز معاينة الطلبية.', true);
            return false;
        }
    }

    async function exportSavedPurchaseOrderImage(button) {
        if (purchaseOrderExporting || purchaseOrderSaving || purchaseOrderStarting) return;
        var order = purchaseOrderPreviewOrder;
        var renderer = window.IdaraPurchaseOrderRenderer;
        var currentUser = auth && auth.currentUser;
        if (!order) {
            purchaseOrderPreviewSetStatus('تعذر العثور على طلب الشراء المطلوب.', true);
            return;
        }
        if (!renderer || typeof renderer.prepare !== 'function' || typeof renderer.renderPage !== 'function') {
            purchaseOrderPreviewSetStatus('أداة تصدير الصور غير متاحة؛ أعد تحميل التطبيق.', true);
            return;
        }
        if (!currentUser || !currentUser.uid || approvedAuthUid !== currentUser.uid) {
            purchaseOrderPreviewSetStatus('انتهت صلاحية الجلسة؛ أعد تسجيل الدخول قبل التصدير.', true);
            return;
        }

        var revision = purchaseOrderPreviewRevision;
        var accountGeneration = purchaseOrderAccountGeneration;
        var exportUid = currentUser.uid;
        var previewOptions = purchaseOrderPreviewOptions();
        purchaseOrderExporting = true;
        setPurchaseOrderPreviewOptionsDisabled(true);
        button.disabled = true;
        purchaseOrderPreviewSetStatus('جارٍ تجهيز صورة الطلبية...', false);
        try {
            var prepared = purchaseOrderUseFullPageLayout(await renderer.prepare(order), order);
            if (revision !== purchaseOrderPreviewRevision || $('purchaseOrderPreviewModal').hidden) return;
            var orderPageTotal = renderer.pageCount(prepared);
            if (!orderPageTotal) throw new Error('لم يتم إنشاء صفحات لتصدير طلب الشراء.');
            var pageTotal = orderPageTotal;
            var exportSuffix = nextImageExportSuffix();
            var safeOrderName = String(order.serialNumber || order.id || 'saved').replace(/[^a-zA-Z0-9_-]/g, '-');
            for (var pageIndex = 0; pageIndex < pageTotal; pageIndex += 1) {
                if (accountGeneration !== purchaseOrderAccountGeneration || revision !== purchaseOrderPreviewRevision ||
                    !isCurrentAuthUser(exportUid)) return;
                var canvas = renderer.renderPage(prepared, pageIndex, 3);
                var originalHeight = canvas.height / 3;
                var rowHeight = prepared.pages[pageIndex].reduce(function (total, row) {
                    return total + row.height;
                }, 0);
                if (pageIndex === pageTotal - 1) {
                    canvas = addPurchaseOrderSummaryToCanvas(canvas, order, prepared, 3, previewOptions.total);
                }
                canvas = addPurchaseOrderMetadataToCanvas(canvas, order, 3, previewOptions);
                canvas = raisePurchaseOrderHeaderContent(canvas, 3);
                if (pageIndex < pageTotal - 1) {
                    canvas = removePurchaseOrderContinuationMarker(canvas, 3, rowHeight, originalHeight);
                }
                canvas = fitPurchaseOrderCanvasToA4(canvas, 3);
                canvas = addPurchaseOrderDeveloperCredit(canvas, 3, pageIndex < pageTotal - 1);
                var blob;
                try {
                    blob = await new Promise(function (resolve, reject) {
                        canvas.toBlob(function (imageBlob) {
                            if (imageBlob) resolve(imageBlob);
                            else reject(new Error('تعذر تحويل صورة الطلبية إلى ملف.'));
                        }, 'image/png');
                    });
                } finally {
                    canvas.width = 0;
                    canvas.height = 0;
                }
                var objectUrl = URL.createObjectURL(blob);
                var link = document.createElement('a');
                link.href = objectUrl;
                link.download = 'purchase-order-' + safeOrderName + '-' + exportSuffix +
                    (pageTotal > 1 ? '-page-' + (pageIndex + 1) : '') + '.png';
                document.body.appendChild(link);
                link.click();
                link.remove();
                window.setTimeout(function (url) { URL.revokeObjectURL(url); }, 1000, objectUrl);
            }
            if (accountGeneration === purchaseOrderAccountGeneration && revision === purchaseOrderPreviewRevision) {
                purchaseOrderPreviewSetStatus('تم تصدير ' + pageTotal + ' صورة للطلبية.', false);
            }
        } catch (error) {
            if (revision !== purchaseOrderPreviewRevision) return;
            console.error('Unable to export purchase order image:', error);
            purchaseOrderPreviewSetStatus(error && error.message ? error.message : 'تعذر تصدير صورة الطلبية.', true);
        } finally {
            if (accountGeneration === purchaseOrderAccountGeneration) {
                purchaseOrderExporting = false;
                if (revision === purchaseOrderPreviewRevision && !$('purchaseOrderPreviewModal').hidden) {
                    setPurchaseOrderPreviewOptionsDisabled(false);
                    button.disabled = false;
                }
            }
        }
    }

    async function loadData() {
        if (dataLoaded) return;
        if (dataLoadPromise) return dataLoadPromise;
        if (!auth || !auth.currentUser || !auth.currentUser.uid) return;
        var loadUid = auth.currentUser.uid;
        var loadGeneration = dataLoadGeneration;
        var loadPromise = (async function () {
            discardLegacySalesQueue(loadUid).catch(function (error) {
                console.error('Unable to remove a legacy offline sales queue:', error);
            });
            var hasCache = await restoreCache(loadUid, loadGeneration);
            if (!isCurrentDataLoad(loadUid, loadGeneration)) return;
            await loadSavedUiState(loadUid, loadGeneration);
            if (!isCurrentDataLoad(loadUid, loadGeneration)) return;
            sales = uniqueSales(sales.filter(function (sale) { return sale && sale.status !== 'cancelled'; }));
            if (hasCache) { renderProducts(); renderHistory(); renderInvoiceProductChoices(); }
            restoreUiState();
            if (isGuestTrialUser()) {
                startLiveListeners();
                dataLoaded = true;
                hideSplash();
                if (!$('historyModal').hidden && activeRecordsTab === 'sales') {
                    loadSalesHistory(true).catch(function (error) {
                        console.warn('Unable to restore guest sales history:', error);
                    });
                }
                return;
            }
            if (!hasCache) {
                try {
                    await loadCachedFirestoreData(loadUid, loadGeneration);
                } catch (cacheError) {
                    if (isCurrentDataLoad(loadUid, loadGeneration)) {
                        console.warn('Unable to load cached Firestore data:', cacheError);
                    }
                }
            }
            if (!isCurrentDataLoad(loadUid, loadGeneration)) return;
            renderProducts();
            renderHistory();
            renderInvoiceProductChoices();
            restoreUiState();
            dataLoaded = true;
            hideSplash();
            saveCache();
            if (!isGuestTrialUser()) scheduleLocalImageCleanup(loadUid);
        })();
        dataLoadPromise = loadPromise;
        try {
            await loadPromise;
        } finally {
            if (dataLoadGeneration === loadGeneration && dataLoadPromise === loadPromise) {
                dataLoadPromise = null;
            }
        }
    }

    function startLiveListeners() {
        if (listenersStarted) return;
        var listenerUid = auth && auth.currentUser && auth.currentUser.uid;
        if (!listenerUid) return;
        listenersStarted = true;
        liveListenerUnsubscribers.push(userCollection('items').onSnapshot(function (snap) {
            if (!isCurrentAuthUser(listenerUid)) return;
            var nextItems = snap.docs.map(function (doc) { return itemFromDocument(doc.id, doc.data() || {}); }).filter(Boolean);
            var firstProductsSnapshot = !productsLoaded;
            productsLoaded = true;
            var changed = nextItems.length !== items.length || nextItems.some(function (next) {
                var previous = items.find(function (item) { return item.id === next.id; });
                return !previous || JSON.stringify(previous) !== JSON.stringify(next);
            });
            if (changed) {
                items = nextItems;
                renderProducts();
                renderAdminCategorySettings();
                renderInvoiceProductChoices();
                if (!$('invoiceSaleModal').hidden) refreshInvoiceLineValidation();
                if (!$('inventoryDashboardModal').hidden) renderInventoryDashboard();
                saveCache();
                restoreUiState();
            } else if (firstProductsSnapshot) {
                renderProducts();
                renderInvoiceProductChoices();
                if (!$('invoiceSaleModal').hidden) refreshInvoiceLineValidation();
                saveCache();
            }
            hydrateProductImagesInBackground(items, listenerUid);
            if (!snap.metadata || !snap.metadata.fromCache) lastSyncAt = Date.now();
        }));
        liveListenerUnsubscribers.push(userCollection('categories').onSnapshot(function (snap) {
            if (!isCurrentAuthUser(listenerUid)) return;
            categories = snap.docs.map(function (doc) { return normalizeCategoryData(doc.id, doc.data() || {}); }).filter(Boolean);
            categoriesLoaded = true;
            renderProducts();
            renderAdminCategorySettings();
            if (!snap.metadata || !snap.metadata.fromCache) lastSyncAt = Date.now();
            saveCache();
        }, function (error) {
            if (!isCurrentAuthUser(listenerUid)) return;
            console.error('Mobile admin category sync failed:', error);
            categoriesLoaded = true;
            renderProducts();
            renderAdminCategorySettings();
            if (!$('categorySettingsModal').hidden) notify('تعذر تحديث الفئات؛ تحقق من الاتصال');
        }));
        liveListenerUnsubscribers.push(userCollection('categorySettings').doc('settings').onSnapshot(function (doc) {
            if (!isCurrentAuthUser(listenerUid)) return;
            var data = doc.exists ? doc.data() : null;
            var nextEnabled = Boolean(data && data.enabled === true);
            if (nextEnabled !== categoriesEnabled) applyCategoriesEnabled(nextEnabled);
            else renderCategoryFeatureControls();
            if (!doc.metadata || !doc.metadata.fromCache) lastSyncAt = Date.now();
            saveCache();
        }, function (error) {
            if (!isCurrentAuthUser(listenerUid)) return;
            console.error('Category feature settings sync failed:', error);
            if (!$('categorySettingsModal').hidden) notify('تعذر تحديث إعدادات الفئات؛ تحقق من الاتصال');
        }));
        liveListenerUnsubscribers.push(userCollection('currencySettings').doc('settings').onSnapshot(function (doc) {
            if (!isCurrentAuthUser(listenerUid)) return;
            if (doc.exists) {
                var nextCurrency = normalizeCurrencySettings(doc.data());
                if (JSON.stringify(nextCurrency) !== JSON.stringify(currency)) {
                    currency = nextCurrency;
                    renderCurrencySettings();
                    renderProducts();
                    renderHistory();
                    if (!$('inventoryDashboardModal').hidden) renderInventoryDashboard();
                    saveCache();
                }
            }
            if (!doc.metadata || !doc.metadata.fromCache) lastSyncAt = Date.now();
            saveCache();
        }));
    }

    function updateSearchClearButton() {
        $('clearProductSearch').hidden = !$('productSearch').value;
    }

    $('clearProductSearch').addEventListener('click', function () {
        $('productSearch').value = '';
        $('productSearch').dispatchEvent(new Event('input', { bubbles: true }));
    });
    $('productSearch').addEventListener('input', updateSearchClearButton);
    updateSearchClearButton();

    function authErrorMessage(error) {
        var code = error && error.code;
        if (code === 'auth/email-already-in-use') return 'هذا البريد الإلكتروني مسجل مسبقًا';
        if (code === 'auth/invalid-email') return 'صيغة البريد الإلكتروني غير صحيحة';
        if (code === 'auth/weak-password') return 'كلمة المرور ضعيفة؛ استخدم 6 أحرف على الأقل';
        if (code === 'auth/operation-not-allowed') return 'إنشاء الحسابات غير مفعّل في إعدادات Firebase';
        if (code === 'auth/network-request-failed') return 'تعذر الاتصال بالإنترنت؛ تحقق من اتصالك وحاول مجددًا';
        if (code === 'auth/user-not-found') return 'لم يتم العثور على حساب بهذا البريد الإلكتروني.';
        if (code === 'auth/wrong-password') return 'كلمة المرور غير صحيحة.';
        if (code === 'auth/invalid-credential' || code === 'auth/invalid-login-credentials') {
            return 'تعذر الدخول بالبريد وكلمة المرور. تحقق من بياناتك أو تواصل مع الإدارة للمساعدة.';
        }
        console.error('Firebase authentication failed:', error);
        return 'تعذر إكمال العملية. حاول مرة أخرى';
    }

    function invitationErrorMessage(error) {
        if (error && error.code === 'invitation/invalid') return 'صيغة رمز الدعوة غير صحيحة.';
        if (error && error.code === 'invitation/expired') return 'انتهت صلاحية رمز الدعوة.';
        if (error && error.code === 'invitation/used') return 'تم استخدام رمز الدعوة مسبقًا.';
        if (error && error.code === 'permission-denied') return 'لم يُقبل الرمز؛ قد يكون غير صحيح أو مستخدمًا أو منتهي الصلاحية.';
        if (error && error.code === 'unauthenticated') return 'سجّل الدخول أولًا لإدخال رمز الدعوة.';
        return 'تعذر التحقق من رمز الدعوة. تحقق من الاتصال وحاول مجددًا.';
    }

    async function redeemInvitation(code) {
        var user = auth && auth.currentUser;
        if (!db || !user || !user.uid) {
            var authError = new Error('سجّل الدخول أولًا لإدخال رمز الدعوة.');
            authError.code = 'unauthenticated';
            throw authError;
        }
        if (user.isAnonymous) throw new Error('الحساب التجريبي لا يستخدم رموز الدعوة.');
        var normalizedCode = typeof code === 'string' ? code.trim().replace(/\s+/g, '').toUpperCase() : '';
        if (!/^(?:[A-Z][0-9]{6}|INV-[0-9A-F]{36})$/.test(normalizedCode)) {
            var invalidCodeError = new Error('صيغة رمز الدعوة غير صحيحة.');
            invalidCodeError.code = 'invitation/invalid';
            throw invalidCodeError;
        }

        var invitationRef = db.collection('invitation_codes').doc(normalizedCode);
        var accessRef = db.collection('account_access').doc(user.uid);
        return db.runTransaction(async function (transaction) {
            var accessSnapshot = await transaction.get(accessRef);
            if (accessSnapshot.exists && accessSnapshot.data().status === 'approved') return { status: 'approved' };
            if (accessSnapshot.exists && accessSnapshot.data().status === 'revoked') {
                var revokedError = new Error('تم إيقاف صلاحية هذا الحساب.');
                revokedError.code = 'invitation/revoked';
                throw revokedError;
            }

            var invitationSnapshot = await transaction.get(invitationRef);
            if (!invitationSnapshot.exists) {
                var missingCodeError = new Error('رمز الدعوة غير موجود.');
                missingCodeError.code = 'invitation/invalid';
                throw missingCodeError;
            }
            var invitation = invitationSnapshot.data();
            if (invitation.status !== 'valid') {
                var usedCodeError = new Error('رمز الدعوة غير متاح للاستخدام.');
                usedCodeError.code = invitation.status === 'expired' ? 'invitation/expired' : 'invitation/used';
                throw usedCodeError;
            }
            var serverTimestamp = databaseFieldValue.serverTimestamp();
            transaction.update(invitationRef, {
                status: 'used',
                usedByUid: user.uid,
                usedByEmail: user.email || '',
                usedAt: serverTimestamp
            });
            var createdAt = accessSnapshot.exists ? accessSnapshot.data().createdAt : null;
            if (!createdAt || typeof createdAt.toDate !== 'function') createdAt = serverTimestamp;
            transaction.set(accessRef, {
                uid: user.uid,
                email: user.email || '',
                status: 'approved',
                role: 'user',
                invitationCodeId: normalizedCode,
                createdAt: createdAt,
                approvedAt: serverTimestamp,
                updatedAt: serverTimestamp
            });
            return { status: 'approved' };
        });
    }

    async function ensurePendingAccount(user) {
        if (!user || user.isAnonymous) throw new Error('لا يتم تهيئة حساب الضيف عبر Firestore.');
        var accountDb = typeof window.getFirebaseDb === 'function' ? window.getFirebaseDb() : null;
        if (!accountDb) throw new Error('خدمة Firestore غير متاحة.');
        // This server transaction must run while cached data is deliberately read-only during account verification.
        var accessRef = accountDb.collection('account_access').doc(user.uid);
        return accountDb.runTransaction(async function (transaction) {
            var accessSnapshot = await transaction.get(accessRef);
            if (accessSnapshot.exists) return accessSnapshot.data().status || 'pending';

            var serverTimestamp = window.firebase.firestore.FieldValue.serverTimestamp();
            transaction.set(accessRef, {
                uid: user.uid,
                email: user.email || '',
                status: 'pending',
                role: 'user',
                createdAt: serverTimestamp,
                updatedAt: serverTimestamp
            });
            return 'pending';
        });
    }

    async function ensureGuestAccount(user) {
        if (!user || !user.uid || !user.isAnonymous) {
            throw new Error('تعذر التحقق من حساب الضيف.');
        }
        if (!window.XMetalGuestLocalStore) throw new Error('طبقة التخزين المحلي للحساب التجريبي غير متاحة.');
        var creationTime = user.metadata && user.metadata.creationTime
            ? Date.parse(user.metadata.creationTime)
            : NaN;
        var state = await window.XMetalGuestLocalStore.ensureGuestAccount(
            user.uid,
            Number.isFinite(creationTime) ? creationTime : undefined,
            Boolean(user.requiresGuestCreationTime)
        );
        scheduleGuestTrialExpiryCheck(user, state.expiresAt);
        return state.status;
    }

    function setForgotPasswordFeedback(message, state) {
        var feedback = $('forgotPasswordFeedback');
        feedback.textContent = message || '';
        feedback.classList.toggle('is-error', state === 'error');
        feedback.classList.toggle('is-success', state === 'success');
    }

    async function sendPasswordReset() {
        setForgotPasswordFeedback('', '');
        var emailInput = $('email');
        var email = emailInput.value.trim();
        if (!email) {
            setForgotPasswordFeedback('أدخل بريدك الإلكتروني أولًا.', 'error');
            return;
        }
        if (!emailInput.checkValidity()) {
            setForgotPasswordFeedback('تحقق من صيغة البريد الإلكتروني.', 'error');
            return;
        }
        if (!auth || typeof auth.sendPasswordResetEmail !== 'function') {
            setForgotPasswordFeedback('خدمة إعادة تعيين كلمة المرور غير متاحة حاليًا.', 'error');
            return;
        }

        var button = $('forgotPasswordButton');
        button.disabled = true;
        button.textContent = 'جارٍ إرسال رسالة إعادة التعيين...';
        try {
            await auth.sendPasswordResetEmail(email);
            setForgotPasswordFeedback(
                'إذا كان البريد مرتبطًا بحساب، فستصلك رسالة برابط إعادة التعيين. افحص البريد غير المرغوب فيه أيضًا.',
                'success'
            );
        } catch (error) {
            var code = error && error.code;
            console.error('Password reset email failed:', code || 'unknown');
            if (code === 'auth/invalid-email' || code === 'auth/missing-email') {
                setForgotPasswordFeedback('تحقق من صيغة البريد الإلكتروني.', 'error');
            } else if (code === 'auth/too-many-requests') {
                setForgotPasswordFeedback('طلبات كثيرة. انتظر قليلًا ثم حاول مجددًا.', 'error');
            } else if (code === 'auth/network-request-failed') {
                setForgotPasswordFeedback('تعذر الاتصال بالإنترنت. تحقق من اتصالك وحاول مجددًا.', 'error');
            } else if (code === 'auth/operation-not-allowed') {
                setForgotPasswordFeedback('إعادة تعيين كلمات المرور بالبريد غير مفعّلة في إعدادات Firebase.', 'error');
            } else {
                setForgotPasswordFeedback('تعذر إرسال رسالة إعادة التعيين. تحقق من البريد والاتصال وحاول مجددًا.', 'error');
            }
        } finally {
            button.disabled = false;
            button.textContent = 'هل نسيت كلمة المرور؟';
        }
    }

    function googleAuthErrorMessage(error) {
        var code = error && error.code;
        if (code === 'auth/operation-not-supported-in-this-environment') return 'افتح التطبيق عبر نطاق http أو https؛ تسجيل Google لا يعمل من ملف محلي.';
        if (code === 'auth/unauthorized-domain') return 'نطاق الموقع غير مصرح به في Firebase Authentication. أضفه إلى النطاقات المصرح بها.';
        if (code === 'auth/operation-not-allowed') return 'تسجيل الدخول باستخدام Google غير مفعّل في إعدادات Firebase Authentication.';
        if (code === 'auth/account-exists-with-different-credential') return 'هذا البريد مسجل بطريقة دخول أخرى. سجّل الدخول بالطريقة السابقة أولًا.';
        if (code === 'auth/popup-blocked') return 'حُظرت نافذة Google المنبثقة. اسمح بالنوافذ المنبثقة أو افتح التطبيق في المتصفح.';
        if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return 'تم إلغاء تسجيل الدخول باستخدام Google.';
        if (code === 'auth/network-request-failed') return 'تعذر الاتصال بالإنترنت؛ تحقق من اتصالك وحاول مجددًا.';
        console.error('Google authentication failed:', error);
        return 'تعذر تسجيل الدخول باستخدام Google. تحقق من إعدادات Firebase والاتصال.';
    }

    function supportsGoogleAuthEnvironment() {
        return window.location.protocol === 'http:' || window.location.protocol === 'https:';
    }

    function shouldUseGoogleRedirect() {
        var userAgent = navigator.userAgent || '';
        var standalone = navigator.standalone === true ||
            (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
        return /Android|iPhone|iPad|iPod/i.test(userAgent) || Boolean(standalone);
    }

    async function finishGoogleSignIn(user) {
        if (!user || !user.uid) throw new Error('تعذر تحديد حساب Google بعد المصادقة.');
        await applyAuthState(user, true);
    }

    async function signInWithGoogle() {
        showError('googleAuthError', '');
        if (!supportsGoogleAuthEnvironment()) {
            showError('googleAuthError', 'افتح التطبيق عبر عنوان يبدأ بـ http أو https، وأضف نطاقه إلى النطاقات المصرح بها في Firebase.');
            return;
        }
        if (!auth || !firebase.auth || !firebase.auth.GoogleAuthProvider) {
            showError('googleAuthError', 'خدمة تسجيل الدخول باستخدام Google غير متاحة حاليًا.');
            return;
        }
        var button = $('googleSignInButton');
        button.disabled = true;
        var provider = new firebase.auth.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        try {
            if (shouldUseGoogleRedirect()) {
                await auth.signInWithRedirect(provider);
                return;
            }
            var result = await auth.signInWithPopup(provider);
            await finishGoogleSignIn(result.user);
        } catch (error) {
            showError('googleAuthError', googleAuthErrorMessage(error));
        } finally {
            button.disabled = false;
        }
    }

    async function signInAsGuest() {
        showError('guestAuthError', '');
        var button = $('guestSignInButton');
        button.disabled = true;
        try {
            var storedUid = storedOfflineGuestUid();
            if (navigator.onLine === false || !firebaseAuth ||
                typeof firebaseAuth.signInAnonymously !== 'function' ||
                storedUid.indexOf('offline-guest-') === 0) {
                if (!window.XMetalGuestLocalStore) throw new Error('التخزين المحلي للحساب التجريبي غير متاح.');
                await applyAuthState(activateOfflineGuest(offlineGuestUid()), true);
                return;
            }
            try {
                var credential = await firebaseAuth.signInAnonymously();
                await applyAuthState(credential.user, true);
            } catch (error) {
                if (!isNetworkAccessError(error)) throw error;
                if (!window.XMetalGuestLocalStore) throw new Error('التخزين المحلي للحساب التجريبي غير متاح.');
                await applyAuthState(activateOfflineGuest(offlineGuestUid()), true);
            }
        } catch (error) {
            showError('guestAuthError', authErrorMessage(error));
        } finally {
            button.disabled = false;
        }
    }

    function renderAccountProfile(user) {
        var currentUser = user || (auth && auth.currentUser ? auth.currentUser : null);
        $('accountEmail').value = currentUser && currentUser.email ? currentUser.email : '';
        $('accountName').value = accountProfile.uid === (currentUser && currentUser.uid) ? accountProfile.displayName : (currentUser && currentUser.displayName || '');
        $('accountPhone').value = accountProfile.uid === (currentUser && currentUser.uid) ? accountProfile.phoneNumber : '';
        $('saveAccountButton').disabled = true;
        showError('accountError', accountProfileLoadError);
        $('accountError').classList.toggle('is-error', Boolean(accountProfileLoadError));
    }

    function companySocialPlatform(platformId) {
        return COMPANY_SOCIAL_PLATFORMS.find(function (platform) { return platform.id === platformId; }) || null;
    }

    function normalizeCompanySocialLinks(value) {
        var seen = Object.create(null);
        return Array.isArray(value) ? value.slice(0, COMPANY_SOCIAL_PLATFORMS.length).map(function (link) {
            if (!link || typeof link !== 'object' || Array.isArray(link) || !companySocialPlatform(link.platform)) return null;
            return {
                platform: link.platform,
                url: typeof link.url === 'string' ? link.url.trim().slice(0, 300) : ''
            };
        }).filter(function (link) {
            if (!link || !link.url.trim() || seen[link.platform]) return false;
            seen[link.platform] = true;
            return true;
        }) : [];
    }

    function normalizeAccountCompanyProfile(value) {
        var data = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
        var text = function (entry, maxLength) { return typeof entry === 'string' ? entry.slice(0, maxLength) : ''; };
        var contacts = Array.isArray(data.contacts) ? data.contacts.slice(0, 3).map(function (contact) {
            if (!contact || typeof contact !== 'object' || Array.isArray(contact)) return null;
            return { name: text(contact.name, 60), phone: text(contact.phone, 30) };
        }).filter(function (contact) { return contact && (contact.name.trim() || contact.phone.trim()); }) : [];
        return {
            name: text(data.name, 100),
            offerings: text(data.offerings, 300),
            details: text(data.details, 500),
            address: text(data.address, 200),
            contacts: contacts,
            socialLinks: normalizeCompanySocialLinks(data.socialLinks)
        };
    }

    function renderAccountCompanyProfile() {
        $('companyName').value = accountCompanyProfile.name;
        $('companyOfferings').value = accountCompanyProfile.offerings;
        $('companyAddress').value = accountCompanyProfile.address;
        $('companyDetails').value = accountCompanyProfile.details;
        $('saveCompanyProfileButton').disabled = !accountCompanyProfileDirty;
        renderAccountCompanyContacts();
        renderAccountCompanySocialLinks();
    }

    function renderAccountCompanyContacts() {
        $('companyContacts').innerHTML = accountCompanyProfile.contacts.map(function (contact, index) {
            return '<div class="company-contact-row">' +
                '<label for="companyContactName' + index + '">الاسم (اختياري)<input id="companyContactName' + index + '" data-company-contact-name="' + index + '" type="text" maxlength="60" value="' + esc(contact.name) + '" placeholder="اسم الشخص (اختياري)"></label>' +
                '<label for="companyContactPhone' + index + '">رقم الهاتف<input id="companyContactPhone' + index + '" data-company-contact-phone="' + index + '" type="tel" inputmode="tel" maxlength="30" value="' + esc(contact.phone) + '" placeholder="رقم الهاتف"></label>' +
                '<button class="company-remove-contact" type="button" data-modal-save-change data-remove-company-contact="' + index + '" aria-label="إزالة رقم التواصل">إزالة</button>' +
                '</div>';
        }).join('');
        $('addCompanyContactButton').disabled = accountCompanyProfile.contacts.length >= 3;
    }

    function renderAccountCompanySocialLinks() {
        var selectedPlatforms = new Set(accountCompanyProfile.socialLinks.map(function (link) { return link.platform; }));
        var selectedCount = selectedPlatforms.size;
        $('companySocialLinks').innerHTML = accountCompanyProfile.socialLinks.map(function (link, index) {
            var platform = companySocialPlatform(link.platform);
            return '<div class="company-social-link-row">' +
                '<div class="company-social-link-platform"><span class="company-social-icon company-social-icon--' + esc(platform.id) + '" aria-hidden="true"><i class="fa-brands ' + esc(platform.icon) + '"></i></span><strong>' + esc(platform.name) + '</strong></div>' +
                '<label for="companySocialUrl' + index + '">بيانات التواصل<input id="companySocialUrl' + index + '" data-company-social-url="' + index + '" type="text" dir="auto" maxlength="300" value="' + esc(link.url) + '" placeholder="رابط أو رقم أو اسم مستخدم"></label>' +
                '<button class="company-remove-social" type="button" data-modal-save-change data-remove-company-social="' + index + '" aria-label="إزالة وسيلة التواصل: ' + esc(platform.name) + '">إزالة</button>' +
                '</div>';
        }).join('') || '<p class="company-social-empty">لم تتم إضافة وسائل تواصل بعد.</p>';
        $('companySocialPlatforms').querySelector('.company-social-platforms').innerHTML = COMPANY_SOCIAL_PLATFORMS.map(function (platform) {
            var selected = selectedPlatforms.has(platform.id);
            return '<button class="company-social-platform' + (selected ? ' is-added' : '') + '" type="button" data-modal-save-change data-add-company-social="' + platform.id + '" aria-pressed="' + String(selected) + '" ' + (selected ? 'disabled' : '') + '>' +
                '<span class="company-social-icon company-social-icon--' + esc(platform.id) + '" aria-hidden="true"><i class="fa-brands ' + esc(platform.icon) + '"></i></span>' +
                '<span>' + esc(platform.name) + '</span>' +
                '<small>' + (selected ? 'تمت الإضافة' : 'إضافة') + '</small></button>';
        }).join('');
        $('companySocialPickerCount').textContent = selectedCount + ' / ' + COMPANY_SOCIAL_PLATFORMS.length;
        $('companySocialPickerSummary').textContent = selectedCount
            ? selectedCount + ' من ' + COMPANY_SOCIAL_PLATFORMS.length + ' وسائل مضافة'
            : 'اختر المنصات التي تريد إضافتها';
        $('companySocialPickerToggle').setAttribute('aria-label', 'إضافة وسيلة تواصل اجتماعي، ' + selectedCount + ' من ' + COMPANY_SOCIAL_PLATFORMS.length + ' وسائل مضافة');
    }

    function setCompanySocialPickerOpen(open, restoreFocus) {
        $('companySocialPlatforms').hidden = !open;
        $('companySocialPickerToggle').setAttribute('aria-expanded', String(open));
        $('companySocialPicker').classList.toggle('is-open', open);
        if (!open && restoreFocus) $('companySocialPickerToggle').focus();
    }

    function activateCompanyTab(tab) {
        $('companyTabs').querySelectorAll('[data-company-tab]').forEach(function (button) {
            var active = button === tab;
            button.classList.toggle('active', active);
            button.setAttribute('aria-selected', String(active));
            button.tabIndex = active ? 0 : -1;
            var panel = $(button.dataset.companyTab);
            if (panel) panel.hidden = !active;
        });
    }

    async function loadAccountProfile(user, skipRemote, strictRemote) {
        if (!user || !user.uid) return;
        accountProfile = {
            uid: user.uid,
            displayName: String(user.displayName || ''),
            phoneNumber: ''
        };
        accountCompanyProfile = { name: '', offerings: '', details: '', address: '', contacts: [], socialLinks: [] };
        accountCompanyProfileDirty = false;
        accountProfileLoadError = '';
        renderAccountProfile(user);
        renderAccountCompanyProfile();
        if (!user.isAnonymous) {
            try {
                var cachedProfile = await window.XMetalGuestLocalStore.getLocalState(
                    user.uid,
                    localStateKey('account-profile-v1', user.uid)
                );
                if (cachedProfile && cachedProfile.uid === user.uid && isCurrentAuthUser(user.uid)) {
                    accountProfile.displayName = String(cachedProfile.displayName || user.displayName || '');
                    accountProfile.phoneNumber = String(cachedProfile.phoneNumber || '');
                    accountCompanyProfile = normalizeAccountCompanyProfile(cachedProfile.companyProfile);
                    renderAccountProfile(user);
                    renderAccountCompanyProfile();
                }
            } catch (error) {
                console.error('Unable to restore the local account profile:', error);
            }
        }
        if (skipRemote || offlineReadOnlyMode || !navigator.onLine) return;
        if (!db) {
            accountProfileLoadError = 'قاعدة البيانات غير متاحة؛ تعذر تحميل بيانات الحساب.';
            renderAccountProfile(user);
            if (strictRemote) throw new Error(accountProfileLoadError);
            return;
        }
        try {
            var profileReference = db.collection('users').doc(user.uid);
            var snapshot = await profileReference.get({ source: 'server' });
            if (!auth || !auth.currentUser || auth.currentUser.uid !== user.uid) return;
            if (snapshot.exists) {
                var data = snapshot.data() || {};
                accountProfile.displayName = String(data.displayName || user.displayName || '');
                accountProfile.phoneNumber = String(data.phoneNumber || '');
                if (!accountCompanyProfileDirty) {
                    accountCompanyProfile = normalizeAccountCompanyProfile(data.companyProfile);
                    renderAccountCompanyProfile();
                }
            }
            if (!user.isAnonymous) {
                await window.XMetalGuestLocalStore.setLocalState(user.uid, localStateKey('account-profile-v1', user.uid), {
                    uid: user.uid,
                    displayName: accountProfile.displayName,
                    phoneNumber: accountProfile.phoneNumber,
                    companyProfile: accountCompanyProfile,
                    savedAt: Date.now()
                });
            }
            renderAccountProfile(user);
        } catch (error) {
            console.error('Unable to load account profile:', error);
            accountProfileLoadError = error && error.code === 'permission-denied'
                ? 'تعذر قراءة بيانات الحساب؛ تحقق من صلاحيات Firestore للمستخدم.'
                : 'تعذر تحميل بيانات الحساب حاليًا.';
            renderAccountProfile(user);
            if (strictRemote) throw error;
        }
    }

    function accountProfilePersistenceErrorDetails(stage, error, user, pendingProfile) {
        var privateValues = [
            user && user.uid,
            user && user.email,
            user && user.displayName,
            accountProfile && accountProfile.displayName,
            accountProfile && accountProfile.phoneNumber,
            pendingProfile && pendingProfile.displayName,
            pendingProfile && pendingProfile.phoneNumber
        ];
        function sanitize(value) {
            var text = value === null || value === undefined ? '' : String(value);
            privateValues.forEach(function (privateValue) {
                var sensitiveText = String(privateValue || '');
                if (sensitiveText) text = text.split(sensitiveText).join('[redacted]');
            });
            return text.slice(0, 500);
        }
        var errorName = sanitize(error && error.name || 'Error');
        var errorMessage = sanitize(error && error.message || '');
        var errorCode = sanitize(error && error.code || '');
        var service = stage.indexOf('indexeddb/') === 0 || errorName === 'InvalidStateError'
            ? 'IndexedDB'
            : stage.indexOf('firebase-auth/') === 0 || errorCode.indexOf('auth/') === 0
                ? 'Firebase Auth'
                : stage.indexOf('firestore/') === 0 || errorCode === 'permission-denied' || errorCode === 'unavailable'
                    ? 'Firestore'
                    : 'application';
        return {
            stage: stage,
            service: service,
            errorName: errorName,
            errorMessage: errorMessage,
            errorCode: errorCode
        };
    }

    function logAccountProfilePersistenceError(label, stage, error, user, pendingProfile) {
        console.error(label, accountProfilePersistenceErrorDetails(stage, error, user, pendingProfile));
    }

    async function saveAccountProfileCache(user, pendingProfile) {
        try {
            await window.XMetalGuestLocalStore.setLocalState(user.uid, localStateKey('account-profile-v1', user.uid), {
                uid: user.uid,
                displayName: accountProfile.displayName,
                phoneNumber: accountProfile.phoneNumber,
                companyProfile: accountCompanyProfile,
                savedAt: Date.now()
            });
        } catch (error) {
            logAccountProfilePersistenceError(
                'Unable to persist the local account profile:',
                'indexeddb/write-account-profile-cache',
                error,
                user,
                pendingProfile
            );
        }
        saveCache();
    }

    async function persistAccountProfile(user, displayName, phoneNumber, isNewAccount, onStage, pendingProfile) {
        if (typeof onStage === 'function') onStage('application/validate-profile-write');
        if (!user || !user.uid || !db) throw new Error('خدمة قاعدة البيانات غير متاحة.');
        assertRegisteredWriteAllowed();
        var previousProfile = Object.assign({}, accountProfile);
        if (typeof onStage === 'function') onStage('firebase-auth/update-profile');
        await user.updateProfile({ displayName: displayName });
        if (typeof onStage === 'function') onStage('application/prepare-firestore-profile');
        var profile = {
            uid: user.uid,
            email: user.email || '',
            displayName: displayName,
            phoneNumber: phoneNumber,
            updatedAt: databaseFieldValue.serverTimestamp()
        };
        if (isNewAccount) profile.createdAt = databaseFieldValue.serverTimestamp();
        if (typeof onStage === 'function') onStage('firestore/write-account-profile');
        await db.collection('users').doc(user.uid).set(profile, { merge: true });
        accountProfile = { uid: user.uid, displayName: displayName, phoneNumber: phoneNumber };
        accountProfileLoadError = '';
        if (typeof onStage === 'function') onStage('indexeddb/write-account-profile-cache');
        await saveAccountProfileCache(user, pendingProfile);
        if (typeof onStage === 'function') onStage('firestore/write-operation-log');
        var logSaved = await recordDataChange(isNewAccount ? 'created' : 'updated', 'account', user.uid, 'تحديث بيانات الحساب', previousProfile, accountProfile);
        if (!logSaved) notify('تم حفظ بيانات الحساب، لكن تعذر تسجيل العملية');
        if (typeof onStage === 'function') onStage('application/render-account-profile');
        renderAccountProfile(user);
    }

    function pendingRegistrationProfileKey(uid) {
        return localStateKey('pending-registration-profile-v1', uid);
    }

    async function storePendingRegistrationProfile(user, displayName, phoneNumber) {
        var pendingProfile = { uid: user.uid, displayName: displayName, phoneNumber: phoneNumber };
        pendingRegistrationProfile = pendingProfile;
        try {
            await window.XMetalGuestLocalStore.setLocalState(user.uid, pendingRegistrationProfileKey(user.uid), pendingProfile);
        } catch (error) {
            console.error('Unable to persist pending registration details locally:', error);
            notify('تعذر حفظ بيانات التسجيل مؤقتًا؛ أكمل إدخال رمز الدعوة دون إغلاق التطبيق.');
        }
    }

    async function persistPendingRegistrationProfileBeforeActivation(user) {
        if (!user || user.isAnonymous || navigator.onLine === false) return false;
        var stage = 'indexeddb/read-pending-registration-profile';
        var pendingProfile = pendingRegistrationProfile && pendingRegistrationProfile.uid === user.uid
            ? pendingRegistrationProfile
            : null;
        try {
            if (!pendingProfile) {
                pendingProfile = await window.XMetalGuestLocalStore.getLocalState(
                    user.uid,
                    pendingRegistrationProfileKey(user.uid)
                );
            }
            if (!pendingProfile || pendingProfile.uid !== user.uid) return false;
            var displayName = String(pendingProfile.displayName || '').trim();
            var phoneNumber = String(pendingProfile.phoneNumber || '').trim();
            if (!displayName || !phoneNumber) return false;
            if (!isCurrentAuthUser(user.uid)) return false;

            var accountDb = window.getFirebaseDb();
            var profileReference = accountDb.collection('users').doc(user.uid);
            var fieldValue = window.firebase && window.firebase.firestore &&
                window.firebase.firestore.FieldValue;
            if (!fieldValue || typeof fieldValue.serverTimestamp !== 'function') {
                throw new Error('خدمة الطوابع الزمنية في Firestore غير متاحة.');
            }
            return await accountDb.runTransaction(async function (transaction) {
                stage = 'firestore/read-pending-account-profile';
                var profileSnapshot = await transaction.get(profileReference);
                if (!isCurrentAuthUser(user.uid)) return false;
                var savedProfile = profileSnapshot.exists ? profileSnapshot.data() || {} : {};
                if (String(savedProfile.displayName || '').trim() === displayName &&
                    String(savedProfile.phoneNumber || '').trim() === phoneNumber) {
                    return true;
                }

                var profile = {
                    uid: user.uid,
                    email: user.email || '',
                    displayName: displayName,
                    phoneNumber: phoneNumber,
                    updatedAt: fieldValue.serverTimestamp()
                };
                if (!profileSnapshot.exists) profile.createdAt = fieldValue.serverTimestamp();
                stage = 'firestore/write-pending-account-profile';
                transaction.set(profileReference, profile, { merge: true });
                return true;
            });
        } catch (error) {
            logAccountProfilePersistenceError(
                'Unable to save the pending registration profile:',
                stage,
                error,
                user,
                pendingProfile
            );
            throw error;
        }
    }

    async function persistPendingRegistrationProfile(user) {
        if (!user || user.isAnonymous || !db || approvedAuthUid !== user.uid ||
            offlineReadOnlyMode || navigator.onLine === false) return false;
        if (pendingRegistrationProfileWrite && pendingRegistrationProfileWrite.uid === user.uid) {
            return pendingRegistrationProfileWrite.promise;
        }

        var stage = 'application/load-pending-registration-profile';
        var pendingProfile = null;
        var operation = (async function () {
            try {
                if (pendingRegistrationProfile && pendingRegistrationProfile.uid === user.uid) {
                    pendingProfile = pendingRegistrationProfile;
                } else {
                    stage = 'indexeddb/read-pending-registration-profile';
                    pendingProfile = await window.XMetalGuestLocalStore.getLocalState(user.uid, pendingRegistrationProfileKey(user.uid));
                }
                if (!pendingProfile || pendingProfile.uid !== user.uid) return false;
                stage = 'application/validate-pending-profile';
                var displayName = String(pendingProfile.displayName || '').trim();
                var phoneNumber = String(pendingProfile.phoneNumber || '').trim();
                if (!displayName || !phoneNumber) return false;

                stage = 'firestore/read-account-profile';
                var profileReference = db.collection('users').doc(user.uid);
                var profileSnapshot = await profileReference.get({ source: 'server' });
                if (!isCurrentAuthUser(user.uid) || approvedAuthUid !== user.uid) return false;
                stage = 'application/process-account-profile';
                var savedProfile = profileSnapshot.exists ? profileSnapshot.data() || {} : {};
                if (String(savedProfile.displayName || '').trim() && String(savedProfile.phoneNumber || '').trim()) {
                    accountProfile = {
                        uid: user.uid,
                        displayName: String(savedProfile.displayName || ''),
                        phoneNumber: String(savedProfile.phoneNumber || '')
                    };
                    accountProfileLoadError = '';
                    if (!accountCompanyProfileDirty) {
                        accountCompanyProfile = normalizeAccountCompanyProfile(savedProfile.companyProfile);
                        renderAccountCompanyProfile();
                    }
                    stage = 'indexeddb/write-account-profile-cache';
                    await saveAccountProfileCache(user, pendingProfile);
                    renderAccountProfile(user);
                } else {
                    await persistAccountProfile(
                        user,
                        displayName,
                        phoneNumber,
                        !profileSnapshot.exists,
                        function (nextStage) { stage = nextStage; },
                        pendingProfile
                    );
                }

                if (!isCurrentAuthUser(user.uid)) return false;
                if (pendingRegistrationProfile && pendingRegistrationProfile.uid === user.uid) {
                    pendingRegistrationProfile = null;
                }
                stage = 'indexeddb/delete-pending-registration-profile';
                try {
                    await window.XMetalGuestLocalStore.deleteLocalState(user.uid, pendingRegistrationProfileKey(user.uid));
                } catch (error) {
                    logAccountProfilePersistenceError(
                        'Unable to clear the saved registration details:',
                        stage,
                        error,
                        user,
                        pendingProfile
                    );
                }
                pendingRegistrationProfileWarningUid = '';
                return true;
            } catch (error) {
                logAccountProfilePersistenceError(
                    'Unable to persist the new account profile:',
                    stage,
                    error,
                    user,
                    pendingProfile
                );
                if (pendingRegistrationProfileWarningUid !== user.uid) {
                    pendingRegistrationProfileWarningUid = user.uid;
                    notify('تم تفعيل الحساب، لكن تعذر حفظ بيانات الاسم والهاتف. أعد المحاولة من قسم بياناتك.');
                }
                return false;
            }
        })();
        var operationState = { uid: user.uid, promise: operation };
        pendingRegistrationProfileWrite = operationState;
        try {
            return await operation;
        } finally {
            if (pendingRegistrationProfileWrite === operationState) pendingRegistrationProfileWrite = null;
        }
    }

    function accountSaveErrorMessage(error) {
        console.error('Unable to save account profile:', error);
        if (error && error.code === 'permission-denied') return 'تعذر حفظ البيانات؛ تحقق من صلاحيات Firestore للمستخدم.';
        return 'تعذر حفظ بيانات الحساب. تحقق من الاتصال وحاول مجددًا.';
    }

    function passwordChangeErrorMessage(error) {
        console.error('Unable to change account password:', error);
        var code = error && error.code;
        if (code === 'auth/wrong-password' || code === 'auth/invalid-credential' || code === 'auth/invalid-login-credentials') return 'كلمة المرور الحالية غير صحيحة.';
        if (code === 'auth/weak-password') return 'كلمة المرور الجديدة ضعيفة؛ استخدم 6 أحرف على الأقل.';
        if (code === 'auth/requires-recent-login') return 'انتهت صلاحية التحقق؛ سجّل الخروج ثم الدخول مجددًا وحاول مرة أخرى.';
        if (code === 'auth/too-many-requests') return 'محاولات كثيرة؛ انتظر قليلًا ثم حاول مجددًا.';
        if (code === 'auth/network-request-failed') return 'تعذر الاتصال بالإنترنت؛ تحقق من اتصالك وحاول مجددًا.';
        return 'تعذر تغيير كلمة المرور. تحقق من البيانات والاتصال وحاول مجددًا.';
    }

    $('showRegisterButton').addEventListener('click', function () {
        $('loginForm').hidden = true;
        $('showRegisterButton').hidden = true;
        $('install-app-auth').hidden = true;
        $('installAuthFeedback').hidden = true;
        $('loginHeader').hidden = true;
        $('registerHeader').hidden = false;
        $('registerForm').hidden = false;
        $('authProviderOptions').hidden = true;
        $('password').type = 'password';
        $('showLoginPassword').textContent = 'إظهار كلمة المرور';
        $('showLoginPassword').setAttribute('aria-pressed', 'false');
        showError('loginError', '');
        showError('registerError', '');
    });
    $('showLoginButton').addEventListener('click', function () {
        $('registerForm').hidden = true;
        $('registerHeader').hidden = true;
        $('loginHeader').hidden = false;
        $('loginForm').hidden = false;
        $('showRegisterButton').hidden = false;
        $('install-app-auth').hidden = isInstalledAsPwa();
        $('authProviderOptions').hidden = false;
        $('registerPassword').type = 'password';
        $('registerPasswordConfirm').type = 'password';
        $('showRegisterPasswords').textContent = 'إظهار كلمة المرور';
        $('showRegisterPasswords').setAttribute('aria-pressed', 'false');
        showError('registerError', '');
    });
    $('showLoginPassword').addEventListener('click', function () {
        var show = $('password').type === 'password';
        $('password').type = show ? 'text' : 'password';
        this.textContent = show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور';
        this.setAttribute('aria-pressed', show ? 'true' : 'false');
    });
    $('showRegisterPasswords').addEventListener('click', function () {
        var show = $('registerPassword').type === 'password';
        var type = show ? 'text' : 'password';
        $('registerPassword').type = type;
        $('registerPasswordConfirm').type = type;
        this.textContent = show ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور';
        this.setAttribute('aria-pressed', show ? 'true' : 'false');
    });
    $('loginForm').addEventListener('submit', function (event) {
        event.preventDefault();
        showError('loginError', '');
        setForgotPasswordFeedback('', '');
        if (!auth) {
            showError('loginError', 'خدمة الحسابات غير متاحة حاليًا');
            return;
        }
        auth.signInWithEmailAndPassword($('email').value.trim(), $('password').value).catch(function (error) {
            showError('loginError', authErrorMessage(error));
        });
    });
    $('forgotPasswordButton').addEventListener('click', sendPasswordReset);
    $('email').addEventListener('input', function () { setForgotPasswordFeedback('', ''); });
    $('googleSignInButton').addEventListener('click', signInWithGoogle);
    $('guestSignInButton').addEventListener('click', signInAsGuest);
    document.querySelectorAll('[data-open-privacy]').forEach(function (button) {
        button.addEventListener('click', function (event) {
            event.preventDefault();
            var modal = $('privacyPolicyModal');
            if (modal) {
                var registeredAppSession = auth && auth.currentUser && !auth.currentUser.isAnonymous && !$('appShell').hidden;
                $('acceptPrivacyFromModal').hidden = Boolean(registeredAppSession);
                document.querySelector('.privacy-modal-actions').classList.toggle('is-single-action', Boolean(registeredAppSession));
                modal.hidden = false;
            }
        });
    });
    $('acceptPrivacyFromModal').addEventListener('click', function () {
        if (!$('registerForm').hidden) {
            $('registerPrivacyConsent').checked = true;
        }
        $('privacyPolicyModal').hidden = true;
    });
    if (auth && typeof auth.getRedirectResult === 'function' && supportsGoogleAuthEnvironment()) {
        auth.getRedirectResult().then(function (result) {
            if (result && result.user) return finishGoogleSignIn(result.user);
        }).catch(function (error) {
            showError('googleAuthError', googleAuthErrorMessage(error));
        });
    }
    $('registerForm').addEventListener('submit', async function (event) {
        event.preventDefault();
        showError('registerError', '');
        if (!$('registerPrivacyConsent').checked) {
            showError('registerError', 'يرجى الموافقة على سياسة الخصوصية وشروط الاستخدام لإكمال إنشاء الحساب');
            $('registerPrivacyConsent').focus();
            return;
        }
        if ($('registerPassword').value !== $('registerPasswordConfirm').value) {
            showError('registerError', 'كلمتا المرور غير متطابقتين');
            return;
        }
        if (!auth) {
            showError('registerError', 'خدمة الحسابات غير متاحة حاليًا');
            return;
        }
        var displayName = $('registerName').value.trim();
        var phoneNumber = $('registerPhone').value.trim();
        if (!displayName || !phoneNumber) {
            showError('registerError', 'أدخل الاسم أو اللقب ورقم الهاتف');
            return;
        }
        var submitButton = $('registerForm').querySelector('[type="submit"]');
        submitButton.disabled = true;
        try {
            var credential = await auth.createUserWithEmailAndPassword($('registerEmail').value.trim(), $('registerPassword').value);
            var createdUser = credential.user;
            await storePendingRegistrationProfile(createdUser, displayName, phoneNumber);
            $('registerPassword').type = 'password';
            $('registerPasswordConfirm').type = 'password';
            $('showRegisterPasswords').textContent = 'إظهار كلمة المرور';
            $('showRegisterPasswords').setAttribute('aria-pressed', 'false');
            await applyAuthState(createdUser, true);
        } catch (error) {
            showError('registerError', authErrorMessage(error));
        } finally {
            submitButton.disabled = false;
        }
    });
    $('invitationCodeForm').addEventListener('submit', async function (event) {
        event.preventDefault();
        showError('invitationCodeError', '');
        var user = auth && auth.currentUser;
        var code = $('invitationCode').value.trim();
        if (!user || !user.uid) {
            showError('invitationCodeError', 'انتهت جلسة الدخول. سجّل الدخول مجددًا.');
            return;
        }
        if (!code) {
            showError('invitationCodeError', 'أدخل رمز الدعوة للمتابعة.');
            return;
        }
        var button = $('redeemInvitationButton');
        button.disabled = true;
        try {
            await redeemInvitation(code);
            await applyAuthState(user, true);
            if (approvedAuthUid !== user.uid) {
                showError('invitationCodeError', 'تعذر التحقق من اعتماد الحساب. أعد المحاولة.');
                return;
            }
        } catch (error) {
            showError('invitationCodeError', invitationErrorMessage(error));
        } finally {
            button.disabled = false;
        }
    });
    $('retryAccessStatusButton').addEventListener('click', function () {
        if (auth && auth.currentUser) applyAuthState(auth.currentUser, true);
    });
    $('signOutPendingButton').addEventListener('click', function () {
        if (auth) auth.signOut().catch(function (error) {
            console.error('Unable to sign out pending invitation account:', error);
            showError('invitationCodeError', 'تعذر تسجيل الخروج. حاول مجددًا.');
        });
    });
    $('accountForm').addEventListener('submit', async function (event) {
        event.preventDefault();
        showError('accountError', '');
        $('accountError').classList.remove('is-error');
        var user = auth && auth.currentUser;
        var displayName = $('accountName').value.trim();
        var phoneNumber = $('accountPhone').value.trim();
        if (!user) {
            showError('accountError', 'سجّل الدخول أولًا لإدارة بيانات الحساب.');
            $('accountError').classList.add('is-error');
            return;
        }
        if (!displayName || !phoneNumber) {
            showError('accountError', 'أدخل الاسم أو اللقب ورقم الهاتف.');
            $('accountError').classList.add('is-error');
            return;
        }
        var button = $('saveAccountButton');
        button.disabled = true;
        button.dataset.saving = 'true';
        var saved = false;
        try {
            await persistAccountProfile(user, displayName, phoneNumber, false);
            saved = true;
            showError('accountError', 'تم حفظ بيانات الحساب.');
            $('accountError').classList.remove('is-error');
        } catch (error) {
            showError('accountError', accountSaveErrorMessage(error));
            $('accountError').classList.add('is-error');
        } finally {
            button.dataset.saving = 'false';
            button.disabled = saved;
        }
    });
    $('accountLogoutButton').addEventListener('click', async function () {
        var status = $('accountLogoutStatus');
        var button = $('accountLogoutButton');
        status.textContent = '';
        status.hidden = true;
        if (!auth) {
            status.textContent = 'خدمة الحسابات غير متاحة حاليًا.';
            status.hidden = false;
            return;
        }
        button.disabled = true;
        try {
            var signingOutGuest = isGuestTrialUser();
            await auth.signOut();
            if (signingOutGuest) clearOfflineGuestUid();
            setToolbarMenuOpen(false);
            closeModal('userProfileModal');
            closeModal('accountModal');
        } catch (error) {
            status.textContent = authErrorMessage(error);
            status.hidden = false;
            setToolbarMenuOpen(true);
        } finally {
            button.disabled = false;
        }
    });
    $('passwordChangeForm').addEventListener('submit', async function (event) {
        event.preventDefault();
        var status = $('passwordChangeStatus');
        var button = $('changePasswordButton');
        var user = auth && auth.currentUser;
        var currentPassword = $('currentPassword').value;
        var newPassword = $('newPassword').value;
        status.textContent = '';
        status.classList.remove('is-error', 'is-success');
        if (!user) {
            status.textContent = 'سجّل الدخول أولًا لتغيير كلمة المرور.';
            status.classList.add('is-error');
            return;
        }
        var hasPasswordProvider = Array.isArray(user.providerData) && user.providerData.some(function (provider) {
            return provider.providerId === 'password';
        });
        if (!hasPasswordProvider || !user.email) {
            status.textContent = 'هذا الحساب لا يستخدم تسجيل الدخول بالبريد وكلمة المرور.';
            status.classList.add('is-error');
            return;
        }
        if (newPassword !== $('confirmNewPassword').value) {
            status.textContent = 'كلمتا المرور الجديدتان غير متطابقتين.';
            status.classList.add('is-error');
            return;
        }
        if (newPassword === currentPassword) {
            status.textContent = 'اختر كلمة مرور جديدة تختلف عن الحالية.';
            status.classList.add('is-error');
            return;
        }
        button.disabled = true;
        try {
            assertRegisteredWriteAllowed();
            var credential = firebase.auth.EmailAuthProvider.credential(user.email, currentPassword);
            await user.reauthenticateWithCredential(credential);
            if (!auth || !auth.currentUser || auth.currentUser.uid !== user.uid) {
                status.textContent = 'تغير الحساب الحالي؛ سجّل الدخول مجددًا وحاول مرة أخرى.';
                status.classList.add('is-error');
                return;
            }
            await user.updatePassword(newPassword);
            var logSaved = await recordDataChange('updated', 'accountSecurity', user.uid, 'تغيير كلمة مرور الحساب', null, { passwordChanged: true });
            $('passwordChangeForm').reset();
            status.textContent = 'تم تغيير كلمة المرور بنجاح.' + (logSaved ? '' : ' تعذر تسجيل العملية.');
            status.classList.add('is-success');
        } catch (error) {
            status.textContent = passwordChangeErrorMessage(error);
            status.classList.add('is-error');
        } finally {
            button.disabled = false;
        }
    });
    $('companyTabs').addEventListener('click', function (event) {
        var tab = event.target.closest('[data-company-tab]');
        if (tab) activateCompanyTab(tab);
    });
    $('companyTabs').addEventListener('keydown', function (event) {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        var tabs = Array.from(this.querySelectorAll('[data-company-tab]'));
        var current = tabs.indexOf(document.activeElement);
        if (current === -1) return;
        event.preventDefault();
        var direction = event.key === 'ArrowRight' ? 1 : -1;
        var next = tabs[(current + direction + tabs.length) % tabs.length];
        activateCompanyTab(next);
        next.focus();
    });
    $('companyProfileForm').addEventListener('input', function (event) {
        var target = event.target;
        if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return;
        var profileField = {
            companyName: 'name',
            companyOfferings: 'offerings',
            companyAddress: 'address',
            companyDetails: 'details'
        }[target.id];
        if (!profileField) return;
        accountCompanyProfileDirty = true;
        accountCompanyProfile[profileField] = target.value;
    });
    $('addCompanyContactButton').addEventListener('click', function () {
        if (accountCompanyProfile.contacts.length >= 3) return;
        accountCompanyProfileDirty = true;
        accountCompanyProfile.contacts.push({ name: '', phone: '' });
        renderAccountCompanyContacts();
    });
    $('companyContacts').addEventListener('input', function (event) {
        var target = event.target;
        if (!(target instanceof HTMLInputElement)) return;
        var index = Number(target.dataset.companyContactName || target.dataset.companyContactPhone);
        if (!Number.isInteger(index) || !accountCompanyProfile.contacts[index]) return;
        accountCompanyProfileDirty = true;
        if (target.dataset.companyContactName !== undefined) accountCompanyProfile.contacts[index].name = target.value;
        if (target.dataset.companyContactPhone !== undefined) accountCompanyProfile.contacts[index].phone = target.value;
    });
    $('companyContacts').addEventListener('click', function (event) {
        var button = event.target.closest('[data-remove-company-contact]');
        if (!button) return;
        var index = Number(button.dataset.removeCompanyContact);
        if (!Number.isInteger(index) || !accountCompanyProfile.contacts[index]) return;
        accountCompanyProfileDirty = true;
        accountCompanyProfile.contacts.splice(index, 1);
        renderAccountCompanyContacts();
    });
    $('companySocialPlatforms').addEventListener('click', function (event) {
        var button = event.target.closest('[data-add-company-social]');
        if (!button) return;
        event.stopPropagation();
        var platformId = button.dataset.addCompanySocial;
        if (!companySocialPlatform(platformId) || accountCompanyProfile.socialLinks.some(function (link) { return link.platform === platformId; })) return;
        accountCompanyProfileDirty = true;
        accountCompanyProfile.socialLinks.push({ platform: platformId, url: '' });
        renderAccountCompanySocialLinks();
    });
    $('companySocialPickerToggle').addEventListener('click', function () {
        setCompanySocialPickerOpen(this.getAttribute('aria-expanded') !== 'true');
    });
    $('companySocialPicker').addEventListener('keydown', function (event) {
        if (event.key !== 'Escape' || $('companySocialPlatforms').hidden) return;
        event.preventDefault();
        event.stopPropagation();
        setCompanySocialPickerOpen(false, true);
    });
    $('accountModal').addEventListener('keydown', function (event) {
        if (event.key !== 'Escape' || $('companySocialPlatforms').hidden) return;
        event.preventDefault();
        event.stopPropagation();
        setCompanySocialPickerOpen(false, true);
    });
    document.addEventListener('click', function (event) {
        if ($('companySocialPlatforms').hidden || $('companySocialPicker').contains(event.target)) return;
        setCompanySocialPickerOpen(false);
    });
    $('companySocialLinks').addEventListener('input', function (event) {
        var input = event.target;
        if (!(input instanceof HTMLInputElement) || input.dataset.companySocialUrl === undefined) return;
        var index = Number(input.dataset.companySocialUrl);
        if (!Number.isInteger(index) || !accountCompanyProfile.socialLinks[index]) return;
        accountCompanyProfileDirty = true;
        accountCompanyProfile.socialLinks[index].url = input.value;
    });
    $('companySocialLinks').addEventListener('click', function (event) {
        var button = event.target.closest('[data-remove-company-social]');
        if (!button) return;
        var index = Number(button.dataset.removeCompanySocial);
        if (!Number.isInteger(index) || !accountCompanyProfile.socialLinks[index]) return;
        accountCompanyProfileDirty = true;
        accountCompanyProfile.socialLinks.splice(index, 1);
        renderAccountCompanySocialLinks();
    });
    $('companyProfileForm').addEventListener('submit', async function (event) {
        event.preventDefault();
        var user = auth && auth.currentUser;
        var status = $('companyProfileStatus');
        var button = $('saveCompanyProfileButton');
        if (!user || !db) {
            status.textContent = !user ? 'سجّل الدخول أولًا لإدارة بيانات الشركة.' : 'قاعدة البيانات غير متاحة؛ تعذر حفظ بيانات الشركة.';
            status.classList.add('is-error');
            return;
        }
        var incompleteContact = accountCompanyProfile.contacts.some(function (contact) {
            return Boolean(contact.name.trim()) && !contact.phone.trim();
        });
        if (incompleteContact) {
            activateCompanyTab($('companyPhonesTab'));
            status.textContent = 'أدخل رقم هاتف لكل جهة اتصال؛ الاسم اختياري.';
            status.classList.add('is-error');
            return;
        }
        var emptySocialLinkIndex = accountCompanyProfile.socialLinks.findIndex(function (link) {
            return !link.url.trim();
        });
        if (emptySocialLinkIndex !== -1) {
            activateCompanyTab($('companySocialTab'));
            status.textContent = 'أدخل بيانات التواصل للوسيلة المضافة، أو احذفها إذا لم تكن مطلوبة.';
            status.classList.add('is-error');
            return;
        }
        var companyProfile = normalizeAccountCompanyProfile({
            name: $('companyName').value.trim(),
            offerings: $('companyOfferings').value.trim(),
            address: $('companyAddress').value.trim(),
            details: $('companyDetails').value.trim(),
            contacts: accountCompanyProfile.contacts.filter(function (contact) {
                return contact.phone.trim();
            }),
            socialLinks: accountCompanyProfile.socialLinks
        });
        var previousCompanyProfile = auditSnapshot(accountCompanyProfile);
        button.disabled = true;
        button.dataset.saving = 'true';
        var saved = false;
        status.classList.remove('is-error');
        status.textContent = 'جارٍ حفظ بيانات الشركة...';
        try {
            await db.collection('users').doc(user.uid).set({
                companyProfile: companyProfile,
                updatedAt: databaseFieldValue.serverTimestamp()
            }, { merge: true });
            if (!auth || !auth.currentUser || auth.currentUser.uid !== user.uid) return;
            accountCompanyProfile = companyProfile;
            accountCompanyProfileDirty = false;
            saved = true;
            await saveAccountProfileCache(user);
            var logSaved = await recordDataChange('updated', 'account', user.uid, 'تحديث بيانات الشركة ووسائل التواصل', previousCompanyProfile, companyProfile);
            status.textContent = 'تم حفظ بيانات الشركة بنجاح.' + (logSaved ? '' : ' تعذر تسجيل العملية.');
        } catch (error) {
            console.error('Unable to save company profile:', error);
            status.textContent = error && error.code === 'permission-denied'
                ? 'تعذر حفظ بيانات الشركة؛ تحقق من صلاحيات Firestore للمستخدم.'
                : 'تعذر حفظ بيانات الشركة. تحقق من الاتصال وحاول مجددًا.';
            status.classList.add('is-error');
        } finally {
            button.dataset.saving = 'false';
            button.disabled = !accountCompanyProfileDirty || saved;
        }
    });
    $('productSearch').addEventListener('input', function () { renderProducts(); scrollToProductsTop(); });
    $('productFilters').addEventListener('click', function (event) {
        var button = event.target.closest('[data-product-filter]');
        if (!button) return;
        productFilter = button.dataset.productFilter || 'available';
        renderProducts();
        saveUiState();
        scrollToProductsTop();
    });
    $('categoryFilters').addEventListener('click', function (event) {
        var button = event.target.closest('[data-category-filter]');
        if (!button) return;
        activeProductCategoryId = button.dataset.categoryFilter || '';
        renderProducts();
        saveUiState();
        scrollToProductsTop();
    });
    $('saleQuantity').addEventListener('input', function () {
        var quantity = number($('saleQuantity').value);
        var available = saleQuantityLimit(selectedItem);
        if (quantity !== null && available !== null && available > 0 && quantity > available) {
            $('saleQuantity').value = available;
        }
        updateSalePriceGuide();
    });
    $('salePrice').addEventListener('input', function () { salePriceManuallyEdited = true; updateSalePriceGuide(); });
    $('saleCurrencyToggle').addEventListener('click', function () {
        if (!secondaryCurrencyEnabled()) return;
        var currentMode = effectiveCurrencyMode($('saleModal').dataset.saleCurrency);
        var nextMode = currentMode === 'primary' ? 'secondary' : 'primary';
        var quantity = number($('saleQuantity').value) || 0;
        var enteredPrice = number($('salePrice').value);
        var defaultTotal = saleDefaultPrice === null ? null : Number((saleDefaultPrice * quantity).toFixed(2));
        var usingDefaultPrice = !salePriceManuallyEdited && enteredPrice !== null && defaultTotal !== null && Math.abs(enteredPrice - defaultTotal) < 0.005;
        if (saleDefaultPrice !== null) saleDefaultPrice = valueFromPrimary(valueToPrimary(saleDefaultPrice, currentMode), nextMode);
        if (enteredPrice !== null) {
            setCurrencyAmountInput($('salePrice'), usingDefaultPrice
                ? Number((saleDefaultPrice * quantity).toFixed(2))
                : valueFromPrimary(valueToPrimary(enteredPrice, currentMode), nextMode));
        }
        setSaleCurrencyMode(nextMode);
        updateSalePriceGuide();
    });
    $('resetSalePrice').addEventListener('click', function () {
        salePriceManuallyEdited = false;
        if (saleDefaultPrice === null && selectedItem) {
            saleDefaultPricePrimary = Number(selectedItem.salePrice) || 0;
            saleDefaultPrice = valueFromPrimary(saleDefaultPricePrimary, $('saleModal').dataset.saleCurrency);
        }
        updateSalePriceGuide(true);
    });
    $('quickQuantityButtons').addEventListener('click', function (event) {
        var button = event.target.closest('[data-quick-quantity]');
        if (!button || button.disabled || button.hidden) return;
        var quickValue = Number(button.dataset.quickQuantity);
        var maxQuantity = saleQuantityLimit(selectedItem);
        if (!Number.isFinite(quickValue) || quickValue <= 0 || maxQuantity === null || quickValue > Math.min(10, maxQuantity)) return;
        $('saleQuantity').value = quickValue;
        $('saleQuantity').dispatchEvent(new Event('input', { bubbles: true }));
    });
    window.addEventListener('scroll', function () {
        scheduleUiStateSave();
        updateCustomScrollbar();
    }, { passive: true });
    function activateRecordsTab(tabName) {
        var tabs = Array.from(document.querySelectorAll('[data-records-tab]'));
        var panels = {
            sales: $('salesHistoryPanel'),
            invoices: $('purchaseInvoicesPanel'),
            operations: $('operationsLogPanel')
        };
        if (!panels[tabName]) return;
        activeRecordsTab = tabName;
        tabs.forEach(function (tab) {
            var selected = tab.dataset.recordsTab === tabName;
            tab.classList.toggle('active', selected);
            tab.setAttribute('aria-selected', String(selected));
            tab.tabIndex = selected ? 0 : -1;
        });
        Object.keys(panels).forEach(function (key) { panels[key].hidden = key !== tabName; });
        if (tabName === 'sales') {
            if (!salesHistoryLoaded || salesHistoryStale) loadSalesHistory(true);
            else renderHistory();
        }
        else if (tabName === 'invoices') loadPurchaseInvoices(true);
        else loadOperationsLog(true);
    }
    $('recordsButton').addEventListener('click', function () {
        openModal('historyModal');
        activateRecordsTab('sales');
    });
    $('recordsTabs').addEventListener('click', function (event) {
        var tab = event.target.closest('[data-records-tab]');
        if (tab) activateRecordsTab(tab.dataset.recordsTab);
    });
    $('loadMorePurchaseInvoices').addEventListener('click', function () { loadPurchaseInvoices(false); });
    $('purchaseInvoicesList').addEventListener('click', function (event) {
        var button = event.target.closest('[data-purchase-invoice-detail-id]');
        if (button) togglePurchaseInvoiceDetails(button);
    });
    $('loadMoreOperations').addEventListener('click', function () { loadOperationsLog(false); });
    $('clearOperationsLog').addEventListener('click', clearOperationsLog);
    $('operationsLogList').addEventListener('click', function (event) {
        var button = event.target.closest('[data-operation-detail-id]');
        if (button) toggleOperationLogDetails(button);
    });
    $('invoiceSaleButton').addEventListener('click', function () { openInvoiceSale(null); });
    $('invoiceSaleHelpToggle').addEventListener('click', function () {
        $('invoiceSaleHelpDialog').showModal();
        this.setAttribute('aria-expanded', 'true');
    });
    $('invoiceSaleHelpDialog').addEventListener('close', function () {
        $('invoiceSaleHelpToggle').setAttribute('aria-expanded', 'false');
    });
    $('inventoryDashboardButton').addEventListener('click', openInventoryDashboard);
    $('purchaseOrderButton').addEventListener('click', openPurchaseOrder);
    $('purchaseOrderHelpToggle').addEventListener('click', function () {
        $('purchaseOrderHelpDialog').showModal();
        this.setAttribute('aria-expanded', 'true');
    });
    $('purchaseOrderHelpDialog').addEventListener('close', function () {
        $('purchaseOrderHelpToggle').setAttribute('aria-expanded', 'false');
    });
    $('purchaseOrderComposeTab').addEventListener('click', function () { setPurchaseOrderTab('compose'); });
    $('purchaseOrderHistoryTab').addEventListener('click', function () { setPurchaseOrderTab('history'); });
    document.querySelector('.purchase-order-tabs').addEventListener('keydown', function (event) {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight' && event.key !== 'Home' && event.key !== 'End') return;
        event.preventDefault();
        var composeIsSelected = $('purchaseOrderComposeTab').getAttribute('aria-selected') === 'true';
        var target = event.key === 'Home'
            ? $('purchaseOrderComposeTab')
            : event.key === 'End'
                ? $('purchaseOrderHistoryTab')
                : composeIsSelected
                    ? $('purchaseOrderHistoryTab')
                    : $('purchaseOrderComposeTab');
        target.focus();
        target.click();
    });
    $('purchaseOrderLoadMore').addEventListener('click', function () { loadPurchaseOrderHistory(false); });
    $('purchaseOrderProductSearch').addEventListener('input', renderPurchaseOrderProductResults);
    $('purchaseOrderPickerToggle').addEventListener('click', function () {
        var dropdown = $('purchaseOrderPickerDropdown');
        dropdown.hidden = !dropdown.hidden;
        this.setAttribute('aria-expanded', String(!dropdown.hidden));
    });
    document.addEventListener('click', function (event) {
        var picker = document.querySelector('.purchase-order-picker');
        if (picker && picker.contains(event.target)) return;
        $('purchaseOrderPickerDropdown').hidden = true;
        $('purchaseOrderPickerToggle').setAttribute('aria-expanded', 'false');
    });
    document.addEventListener('click', function (event) {
        var metadata = $('purchaseOrderMetadata');
        if (!metadata.open || metadata.contains(event.target)) return;
        metadata.open = false;
    });
    $('purchaseOrderSortToggle').addEventListener('click', function (event) {
        event.stopPropagation();
        setPurchaseOrderProductSort(purchaseOrderProductSortMode === 'stock-asc' ? 'name-asc' : 'stock-asc');
    });
    $('purchaseOrderProductResults').addEventListener('click', function (event) {
        var button = event.target.closest('[data-add-purchase-product]');
        if (button) addRegisteredProductToPurchaseOrder(button.dataset.addPurchaseProduct);
    });
    $('purchaseOrderUnregisteredToggle').addEventListener('click', function () {
        if (!$('purchaseOrderUnregisteredModal').hidden) return;
        openModal('purchaseOrderUnregisteredModal');
        this.setAttribute('aria-expanded', 'true');
        $('purchaseOrderModal').querySelector('[role="dialog"]').setAttribute('aria-hidden', 'true');
        $('purchaseOrderModal').querySelector('[role="dialog"]').setAttribute('inert', '');
        focusWithoutKeyboard($('purchaseOrderUnregisteredModal').querySelector('.close-button'));
    });
    ['purchaseOrderUnregisteredName', 'purchaseOrderUnregisteredQuantity', 'purchaseOrderUnregisteredPrice', 'purchaseOrderUnregisteredNote'].forEach(function (id) {
        $(id).addEventListener('input', function () {
            markPurchaseOrderDirty();
            if (id === 'purchaseOrderUnregisteredPrice' && String(this.value || '').trim()) {
                this.setAttribute('aria-invalid', 'false');
            }
        });
    });
    $('purchaseOrderAddUnregistered').addEventListener('click', addUnregisteredProductToPurchaseOrder);
    $('purchaseOrderSupplier').addEventListener('input', function () {
        purchaseOrderSupplierName = String(this.value || '').trim();
        markPurchaseOrderDirty();
    });
    $('purchaseOrderNote').addEventListener('input', function () {
        purchaseOrderNote = String(this.value || '').trim();
        markPurchaseOrderDirty();
    });
    $('purchaseOrderLines').addEventListener('input', handlePurchaseOrderLineInput);
    $('purchaseOrderLines').addEventListener('click', function (event) {
        var toggle = event.target.closest('[data-toggle-purchase-line]');
        if (toggle) {
            var expanded = toggle.getAttribute('aria-expanded') !== 'true';
            setPurchaseOrderLineExpanded(toggle, expanded);
            return;
        }
        var button = event.target.closest('[data-remove-purchase-line]');
        if (!button) return;
        var index = Number(button.dataset.removePurchaseLine);
        if (!Number.isInteger(index) || !purchaseOrderLines[index]) return;
        purchaseOrderLines.splice(index, 1);
        purchaseOrderExpandedLines = Object.create(null);
        markPurchaseOrderDirty();
        renderPurchaseOrderLines();
    });
    document.addEventListener('click', function (event) {
        $('purchaseOrderLines').querySelectorAll('[data-toggle-purchase-line][aria-expanded="true"]').forEach(function (toggle) {
            var line = toggle.closest('.purchase-order-line');
            if (line && line.contains(event.target)) return;
            setPurchaseOrderLineExpanded(toggle, false);
        });
    });
    $('purchaseOrderSaveButton').addEventListener('click', savePurchaseOrder);
    $('purchaseOrderPreviewOptions').addEventListener('change', function (event) {
        var checkbox = event.target.closest('input[type="checkbox"]');
        if (!checkbox || checkbox.disabled) return;
        checkbox.closest('label').classList.toggle('is-checked', checkbox.checked);
        refreshPurchaseOrderPreview();
    });
    $('exportSavedPurchaseOrderButton').addEventListener('click', function () {
        exportSavedPurchaseOrderImage(this);
    });
    $('purchaseOrderHistoryList').addEventListener('click', function (event) {
        var previewButton = event.target.closest('[data-preview-purchase-order]');
        if (previewButton) {
            openPurchaseOrderHistoryPreview(previewButton.dataset.previewPurchaseOrder, previewButton);
            return;
        }
        var openButton = event.target.closest('[data-open-purchase-order]');
        if (openButton) {
            openSavedPurchaseOrder(openButton.dataset.openPurchaseOrder);
            return;
        }
        var deleteButton = event.target.closest('[data-delete-purchase-order]');
        if (deleteButton) deletePurchaseOrder(deleteButton.dataset.deletePurchaseOrder);
    });
    $('verifyDailyProfitSummaries').addEventListener('click', verifyDailyProfitSummaries);
    $('repairDailyProfitSummaries').addEventListener('click', repairDailyProfitSummaries);
    $('inventoryCurrentMonthSummary').addEventListener('click', function (event) {
        var retryButton = event.target.closest('[data-inventory-month-retry]');
        if (retryButton) {
            event.stopPropagation();
            loadInventoryMonth(retryButton.dataset.inventoryMonthRetry);
            return;
        }
    });
    $('loadInventoryArchiveMonth').addEventListener('click', loadSelectedInventoryArchiveMonth);
    var toolbarMenu = $('toolbarMenu');
    var toolbarMenuButton = $('toolbarMenuButton');
    var toolbarMenuWrap = toolbarMenuButton.parentElement;
    function setToolbarMenuOpen(open) {
        toolbarMenu.hidden = !open;
        toolbarMenuButton.setAttribute('aria-expanded', String(open));
    }
    setToolbarMenuOpen(false);
    toolbarMenuButton.addEventListener('click', function () {
        setToolbarMenuOpen(toolbarMenu.hidden);
    });
    toolbarMenu.addEventListener('click', function (event) {
        var clickedButton = event.target.closest('button');
        if (clickedButton && clickedButton.id !== 'accountLogoutButton') {
            setToolbarMenuOpen(false);
            if (toolbarMenu.contains(document.activeElement)) toolbarMenuButton.focus();
        }
    });
    $('refreshDataButton').addEventListener('click', async function () {
        var button = $('refreshDataButton');
        if (button.disabled) return;
        if (!navigator.onLine || offlineReadOnlyMode) {
            notify('اتصل بالإنترنت لتحديث البيانات.');
            return;
        }
        button.disabled = true;
        try {
            var refreshed = await refreshPrimaryData(true);
            notify(refreshed ? 'تم تحديث البيانات من الخادم.' : 'يجري تحديث البيانات بالفعل؛ حاول بعد لحظات.');
        } catch (error) {
            console.error('Unable to refresh account data:', error);
            notify(error && error.message ? error.message : 'تعذر تحديث البيانات؛ تحقق من الاتصال وحاول مجددًا.');
        } finally {
            button.disabled = false;
        }
    });
    document.addEventListener('click', function (event) {
        if (!toolbarMenu.contains(event.target) && !toolbarMenuButton.contains(event.target)) setToolbarMenuOpen(false);
    });
    document.addEventListener('keydown', function (event) {
        if (event.key === 'Escape' && !toolbarMenu.hidden) {
            setToolbarMenuOpen(false);
            toolbarMenuButton.focus();
        }
    });
    document.addEventListener('keyup', function (event) {
        if (event.key === 'Tab' && !toolbarMenuWrap.contains(document.activeElement)) setToolbarMenuOpen(false);
    });
    function backupCurrentUser() {
        var user = auth && auth.currentUser;
        if (user && user.isAnonymous) {
            throw new Error('النسخ الاحتياطي غير متاح في الحساب التجريبي.');
        }
        if (!user || !user.uid || approvedAuthUid !== user.uid || !isCurrentAuthUser(user.uid)) {
            throw new Error('يلزم تسجيل الدخول إلى حساب مصرح به لاستخدام النسخ الاحتياطي.');
        }
        if (!userBackupHelpers) throw new Error('أدوات النسخ الاحتياطي غير متاحة؛ أعد تحميل التطبيق.');
        return user;
    }

    function backupPreferencesStorageKey(uid) {
        return STORAGE_PREFIX + localStateKey(BACKUP_REMINDER_KEY, uid);
    }

    function readBackupPreferences(uid) {
        var raw = localStorage.getItem(backupPreferencesStorageKey(uid));
        if (raw === null) {
            return {
                enabled: true,
                interval: 'weekly',
                lastBackupAt: 0,
                nextReminderAt: 0,
                firstReminderNotBefore: 0
            };
        }
        var preferences;
        try {
            preferences = JSON.parse(raw);
        } catch (error) {
            throw new Error('تعذر قراءة تفضيلات التذكير المحفوظة؛ غيّر إعداد التذكير لإعادة حفظها.');
        }
        var firstReminderNotBefore = preferences && preferences.firstReminderNotBefore !== undefined
            ? preferences.firstReminderNotBefore
            : 0;
        if (!userBackupHelpers.isPlainObject(preferences) || typeof preferences.enabled !== 'boolean' ||
            ['daily', 'weekly', 'monthly'].indexOf(preferences.interval) === -1 ||
            !Number.isFinite(preferences.lastBackupAt) || preferences.lastBackupAt < 0 ||
            !Number.isFinite(preferences.nextReminderAt) || preferences.nextReminderAt < 0 ||
            !Number.isFinite(firstReminderNotBefore) || firstReminderNotBefore < 0) {
            throw new Error('تفضيلات التذكير المحفوظة غير صالحة؛ غيّر إعداد التذكير لإعادة حفظها.');
        }
        return {
            enabled: preferences.enabled,
            interval: preferences.interval,
            lastBackupAt: preferences.lastBackupAt,
            nextReminderAt: preferences.nextReminderAt,
            firstReminderNotBefore: firstReminderNotBefore
        };
    }

    function saveBackupPreferences(uid, preferences) {
        localStorage.setItem(backupPreferencesStorageKey(uid), JSON.stringify(preferences));
    }

    function formatBackupDate(timestamp) {
        if (!timestamp) return '';
        return new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(timestamp));
    }

    function setBackupStatus(message, state) {
        var status = $('backupStatus');
        status.textContent = message || '';
        status.classList.toggle('is-error', state === 'error');
        status.classList.toggle('is-success', state === 'success');
        status.classList.toggle('is-warning', state === 'warning');
    }

    function updateBackupScheduleView(user) {
        var enabledInput = $('backupReminderEnabled');
        var intervalInput = $('backupReminderInterval');
        var status = $('backupScheduleStatus');
        var lastBackup = $('backupLastSuccess');
        status.classList.remove('is-error');
        try {
            var preferences = readBackupPreferences(user.uid);
            if (preferences.enabled && !preferences.lastBackupAt && !preferences.firstReminderNotBefore) {
                preferences = userBackupHelpers.ensureInitialReminderDelay(preferences, Date.now());
                saveBackupPreferences(user.uid, preferences);
            }
            enabledInput.checked = preferences.enabled;
            intervalInput.value = preferences.interval;
            intervalInput.disabled = !preferences.enabled;
            if (!preferences.enabled) {
                status.textContent = 'التذكير التلقائي متوقف على هذا الجهاز.';
            } else if (!preferences.nextReminderAt || preferences.nextReminderAt <= Date.now()) {
                status.textContent = 'التذكير مستحق؛ سيظهر عند فتح التطبيق.';
            } else {
                status.textContent = 'موعد التذكير القادم: ' + formatBackupDate(preferences.nextReminderAt);
            }
            lastBackup.textContent = preferences.lastBackupAt
                ? 'آخر نسخة نُزّلت من هذا الجهاز: ' + formatBackupDate(preferences.lastBackupAt)
                : 'لم تُنزّل نسخة احتياطية من هذا الجهاز بعد.';
            return preferences;
        } catch (error) {
            console.error('Unable to read backup reminder settings:', error);
            status.textContent = error.message || 'تعذر قراءة تفضيلات التذكير.';
            status.classList.add('is-error');
            intervalInput.disabled = !enabledInput.checked;
            lastBackup.textContent = '';
            return null;
        }
    }

    function saveBackupScheduleSettings() {
        if (isGuestTrialUser()) return;
        var user;
        try {
            user = backupCurrentUser();
            var preferences = readBackupPreferences(user.uid);
            var previousInterval = preferences.interval;
            preferences = userBackupHelpers.ensureInitialReminderDelay(preferences, Date.now());
            preferences.enabled = $('backupReminderEnabled').checked;
            preferences.interval = $('backupReminderInterval').value;
            if (['daily', 'weekly', 'monthly'].indexOf(preferences.interval) === -1) {
                throw new Error('اختر فترة تذكير صحيحة.');
            }
            if (preferences.enabled && (preferences.interval !== previousInterval || !preferences.nextReminderAt)) {
                var intervalReminderAt = userBackupHelpers.nextReminderAt(
                    preferences.lastBackupAt || Date.now(),
                    preferences.interval
                );
                preferences.nextReminderAt = preferences.lastBackupAt
                    ? intervalReminderAt
                    : Math.max(intervalReminderAt, preferences.firstReminderNotBefore);
            }
            saveBackupPreferences(user.uid, preferences);
            updateBackupScheduleView(user);
        } catch (error) {
            console.error('Unable to save backup reminder settings:', error);
            $('backupScheduleStatus').textContent = error.message || 'تعذر حفظ تفضيلات التذكير على هذا الجهاز.';
            $('backupScheduleStatus').classList.add('is-error');
        }
    }

    function activateSettingsTab(tab) {
        if (tab.dataset.settingsTab === 'backupSettingsPanel' && isGuestTrialUser()) return;
        var tabs = $('settingsModalTabs').querySelectorAll('[data-settings-tab]');
        tabs.forEach(function (tabButton) {
            var active = tabButton === tab;
            tabButton.classList.toggle('active', active);
            tabButton.setAttribute('aria-selected', String(active));
            tabButton.tabIndex = active ? 0 : -1;
            $(tabButton.dataset.settingsTab).hidden = !active;
        });
        if (tab.dataset.settingsTab === 'backupSettingsPanel') {
            var currentUser = auth && auth.currentUser;
            if (currentUser && approvedAuthUid === currentUser.uid) updateBackupScheduleView(currentUser);
        }
    }

    function openBackupSettingsModal(isReminder) {
        if (isGuestTrialUser()) return;
        var user;
        try {
            user = backupCurrentUser();
        } catch (error) {
            notify(error.message);
            return;
        }
        backupImportCandidate = null;
        $('backupImportFile').value = '';
        $('backupImportPreview').hidden = true;
        $('backupReminderNotice').hidden = !isReminder;
        setBackupStatus('', '');
        activateSettingsTab($('settingsBackupTab'));
        openModal('settingsModal');
        setTimeout(function () { $('downloadBackupButton').focus(); }, 0);
    }

    function maybeShowBackupReminder(user) {
        if (!user || user.isAnonymous || isGuestTrialUser() || !user.uid || !isCurrentAuthUser(user.uid) || approvedAuthUid !== user.uid ||
            backupReminderShownUid === user.uid || !$('settingsModal').hidden) return;
        var preferences;
        try {
            preferences = readBackupPreferences(user.uid);
        } catch (error) {
            console.error('Unable to check backup reminder:', error);
            notify(error.message || 'تعذر التحقق من موعد النسخ الاحتياطي.');
            return;
        }
        if (!preferences.enabled) return;
        if (!preferences.lastBackupAt && !preferences.firstReminderNotBefore) {
            preferences = userBackupHelpers.ensureInitialReminderDelay(preferences, Date.now());
            try {
                saveBackupPreferences(user.uid, preferences);
            } catch (error) {
                console.error('Unable to save the initial backup reminder delay:', error);
                notify('تعذر حفظ موعد تذكير النسخ الاحتياطي؛ لن تظهر النافذة قبل إعادة التحقق.');
                return;
            }
        }
        var now = Date.now();
        if ((!preferences.lastBackupAt && preferences.firstReminderNotBefore > now) ||
            (preferences.nextReminderAt && preferences.nextReminderAt > now)) return;
        backupReminderShownUid = user.uid;
        preferences.nextReminderAt = userBackupHelpers.nextReminderAt(now, preferences.interval);
        try {
            saveBackupPreferences(user.uid, preferences);
        } catch (error) {
            console.error('Unable to advance backup reminder:', error);
        }
        openBackupSettingsModal(true);
    }

    async function backupMapWithConcurrency(values, concurrency, callback) {
        var results = new Array(values.length);
        var nextIndex = 0;
        var workerCount = Math.min(values.length, Math.max(1, concurrency));
        async function worker() {
            while (nextIndex < values.length) {
                var index = nextIndex;
                nextIndex += 1;
                results[index] = await callback(values[index], index);
            }
        }
        var workers = [];
        for (var index = 0; index < workerCount; index += 1) workers.push(worker());
        await Promise.all(workers);
        return results;
    }

    async function readBackupCollectionDocuments(collectionReference, user) {
        if (user.isAnonymous) {
            var localSnapshot = await collectionReference.get();
            if (localSnapshot.docs.length > userBackupHelpers.maxDocuments) throw new Error('عدد السجلات أكبر من الحد الآمن لإنشاء النسخة.');
            return localSnapshot.docs;
        }
        var documentId = window.firebase.firestore.FieldPath.documentId();
        var documents = [];
        var query = collectionReference.orderBy(documentId).limit(500);
        while (true) {
            var snapshot = await query.get();
            documents = documents.concat(snapshot.docs);
            if (documents.length > userBackupHelpers.maxDocuments) throw new Error('عدد السجلات أكبر من الحد الآمن لإنشاء النسخة.');
            if (snapshot.docs.length < 500) break;
            query = collectionReference.orderBy(documentId).startAfter(snapshot.docs[snapshot.docs.length - 1]).limit(500);
        }
        return documents;
    }

    function backupFirestoreTypes() {
        var firestore = window.firebase && window.firebase.firestore;
        return {
            Timestamp: firestore && firestore.Timestamp,
            GeoPoint: firestore && firestore.GeoPoint,
            FirestoreBlob: firestore && firestore.Blob,
            Blob: window.Blob
        };
    }

    async function createUserBackup(user) {
        if (!user || user.isAnonymous || isGuestTrialUser()) {
            throw new Error('النسخ الاحتياطي غير متاح في الحساب التجريبي.');
        }
        var userReference = db.collection('users').doc(user.uid);
        var profileSnapshot = await userReference.get();
        var profileData = profileSnapshot.exists ? profileSnapshot.data() || {} : {};
        var profile = {};
        ['displayName', 'phoneNumber', 'companyProfile'].forEach(function (field) {
            if (Object.prototype.hasOwnProperty.call(profileData, field)) profile[field] = profileData[field];
        });
        var rawCollections = {};
        await backupMapWithConcurrency(userBackupHelpers.collections, 4, async function (name) {
            rawCollections[name] = await readBackupCollectionDocuments(userReference.collection(name), user);
        });
        var totalDocuments = userBackupHelpers.collections.reduce(function (total, name) {
            return total + rawCollections[name].filter(function (doc) {
                return (name !== 'settings' || doc.id !== 'cloudinary') &&
                    (name !== 'stats' || doc.id !== '_sync');
            }).length;
        }, 0);
        if (totalDocuments > userBackupHelpers.maxDocuments) throw new Error('عدد السجلات أكبر من الحد الآمن لإنشاء النسخة.');
        var types = backupFirestoreTypes();
        var collections = {};
        var missingMedia = [];
        await backupMapWithConcurrency(userBackupHelpers.collections, 3, async function (name) {
            var documents = rawCollections[name].filter(function (doc) {
                return (name !== 'settings' || doc.id !== 'cloudinary') &&
                    (name !== 'stats' || doc.id !== '_sync');
            });
            collections[name] = await backupMapWithConcurrency(documents, 5, async function (doc) {
                var data = doc.data();
                if (!user.isAnonymous) {
                    data = await hydrateLocalImageMetadata(data, user.uid);
                    data = userBackupHelpers.prepareUnavailableMedia(
                        data,
                        { collection: name, documentId: doc.id },
                        missingMedia,
                        window.Blob
                    );
                }
                return { id: doc.id, data: await userBackupHelpers.encodeValue(data, types) };
            });
        });
        var verificationDocuments = rawCollections.balanceVerifications;
        var balanceVerificationDetails = await backupMapWithConcurrency(verificationDocuments, 5, async function (doc) {
            var detailSnapshot = await userReference.collection('balanceVerifications').doc(doc.id).collection('details').get();
            return backupMapWithConcurrency(detailSnapshot.docs, 5, async function (detail) {
                var detailData = detail.data();
                if (!user.isAnonymous) {
                    detailData = await hydrateLocalImageMetadata(detailData, user.uid);
                    detailData = userBackupHelpers.prepareUnavailableMedia(
                        detailData,
                        { collection: 'balanceVerificationDetails', documentId: detail.id, parentId: doc.id },
                        missingMedia,
                        window.Blob
                    );
                }
                return {
                    parentId: doc.id,
                    id: detail.id,
                    data: await userBackupHelpers.encodeValue(detailData, types)
                };
            });
        });
        balanceVerificationDetails = balanceVerificationDetails.reduce(function (all, details) {
            return all.concat(details);
        }, []);
        var payload = {
            format: userBackupHelpers.format,
            version: userBackupHelpers.version,
            exportedAt: new Date().toISOString(),
            sourceUid: user.uid,
            sourceAccountType: user.isAnonymous ? 'guest' : 'registered',
            profile: await userBackupHelpers.encodeValue(profile, types),
            collections: collections,
            balanceVerificationDetails: balanceVerificationDetails,
            missingMedia: missingMedia
        };
        userBackupHelpers.validatePayload(payload);
        return payload;
    }

    async function downloadUserBackup() {
        if (isGuestTrialUser()) return;
        var button = $('downloadBackupButton');
        var importButton = $('chooseBackupFileButton');
        button.disabled = true;
        importButton.disabled = true;
        setBackupStatus('جارٍ جمع بيانات الحساب وتجهيز الملف...', '');
        try {
            if (navigator.onLine === false || offlineReadOnlyMode) {
                throw new Error('إنشاء نسخة كاملة يتطلب اتصالًا موثوقًا بقاعدة البيانات.');
            }
            var user = backupCurrentUser();
            var payload = await createUserBackup(user);
            if (!isCurrentAuthUser(user.uid) || approvedAuthUid !== user.uid) {
                throw new Error('تغير الحساب أثناء تجهيز النسخة؛ سجّل الدخول مجددًا ثم أعد المحاولة.');
            }
            if (payload.missingMedia.length && !window.confirm(
                'توجد ' + payload.missingMedia.length + ' مراجع صور محلية لا تتوفر ملفاتها. ستشمل النسخة بقية البيانات، وستُسجل الصور الناقصة بوضوح دون مراجع تخزين مكسورة. هل تريد متابعة التنزيل؟'
            )) {
                setBackupStatus('أُلغي تنزيل النسخة. لم تتغير بيانات الحساب.', 'warning');
                return;
            }
            var json = JSON.stringify(payload, null, 2);
            var blob = new Blob([json], { type: 'application/json;charset=utf-8' });
            if (blob.size > BACKUP_MAX_FILE_BYTES) {
                throw new Error('حجم ملف النسخة تجاوز 100 ميغابايت؛ احذف ملفات صور غير لازمة أو اطلب المساعدة قبل إعادة المحاولة.');
            }
            var downloadUrl = URL.createObjectURL(blob);
            var link = document.createElement('a');
            link.href = downloadUrl;
            link.download = 'idara-pos-backup-' + new Date().toISOString().slice(0, 10) + '.json';
            link.style.display = 'none';
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(function () { URL.revokeObjectURL(downloadUrl); }, 60000);
            var completedAt = Date.now();
            try {
                var preferences = readBackupPreferences(user.uid);
                preferences.lastBackupAt = completedAt;
                preferences.nextReminderAt = userBackupHelpers.nextReminderAt(completedAt, preferences.interval);
                saveBackupPreferences(user.uid, preferences);
                updateBackupScheduleView(user);
            } catch (preferenceError) {
                console.error('Backup downloaded, but reminder settings could not be updated:', preferenceError);
                $('backupScheduleStatus').textContent = 'تم تنزيل النسخة، لكن تعذر تحديث موعد التذكير على هذا الجهاز.';
                $('backupScheduleStatus').classList.add('is-error');
            }
            setBackupStatus(payload.missingMedia.length
                ? 'تم تنزيل نسخة البيانات. مراجع الصور غير المتاحة: ' + payload.missingMedia.length + '. راجع قائمة النواقص داخل الملف.'
                : 'تم تجهيز النسخة وبدء تنزيلها. احتفظ بالملف في مكان آمن.',
            payload.missingMedia.length ? 'warning' : 'success');
        } catch (error) {
            console.error('User backup export failed:', error);
            setBackupStatus(error.message || 'تعذر إنشاء النسخة الاحتياطية. تحقق من الاتصال وحاول مجددًا.', 'error');
        } finally {
            button.disabled = false;
            importButton.disabled = false;
        }
    }

    function backupSummaryText(summary) {
        var labels = {
            items: 'المنتجات',
            sales: 'المبيعات',
            categories: 'الفئات',
            categorySettings: 'إعدادات الفئات',
            currencySettings: 'إعدادات العملة',
            settings: 'الإعدادات',
            stats: 'ملخصات التقارير',
            activityLog: 'سجل العمليات',
            purchaseInvoices: 'فواتير الشراء',
            purchaseOrders: 'طلبات الشراء',
            balanceVerifications: 'سجلات التحقق',
            balanceVerificationDetails: 'تفاصيل التحقق'
        };
        return Object.keys(labels).filter(function (name) {
            return (summary.visibleCounts || summary.counts)[name] > 0;
        }).map(function (name) {
            return labels[name] + ': ' + (summary.visibleCounts || summary.counts)[name];
        }).join(' · ') || 'الملف صالح ولا يحتوي على سجلات.';
    }

    async function selectBackupFile(file) {
        if (isGuestTrialUser()) {
            backupImportCandidate = null;
            $('backupImportFile').value = '';
            $('backupImportPreview').hidden = true;
            return;
        }
        backupImportCandidate = null;
        $('backupImportPreview').hidden = true;
        setBackupStatus('جارٍ فحص ملف النسخة...', '');
        try {
            backupCurrentUser();
            if (!file) return;
            if (file.size <= 0 || file.size > BACKUP_MAX_FILE_BYTES) {
                throw new Error('يجب اختيار ملف غير فارغ ولا يتجاوز حجمه 100 ميغابايت.');
            }
            var payload;
            try {
                payload = JSON.parse(await file.text());
            } catch (error) {
                throw new Error('تعذر قراءة الملف؛ اختر ملف JSON صالحًا صادرًا من التطبيق.');
            }
            var summary = userBackupHelpers.validatePayload(payload);
            backupImportCandidate = { payload: payload, summary: summary, fileName: file.name || 'نسخة احتياطية' };
            $('backupImportSummaryTitle').textContent = 'تم التحقق من الملف: ' + backupImportCandidate.fileName;
            $('backupImportSummary').textContent = 'تاريخ إنشاء النسخة: ' + formatBackupDate(Date.parse(payload.exportedAt)) +
                ' · الحساب المصدر: ' + (payload.sourceAccountType === 'guest' ? 'تجريبي' : 'مسجل') +
                ' · إجمالي المستندات المستوردة (تشمل التفاصيل والعدادات الداخلية): ' + summary.total +
                (summary.total ? ' · ' + backupSummaryText(summary) : '') +
                (summary.missingMediaCount ? ' · مراجع صور غير متاحة: ' + summary.missingMediaCount : '');
            $('backupImportPreview').hidden = false;
            setBackupStatus(
                summary.missingMediaCount
                    ? 'النسخة صالحة، لكنها لا تحتوي على بعض الصور. راجع العدد قبل الاستعادة.'
                    : 'راجع ملخص النسخة، ثم أكد الاستيراد عند جاهزيتك.',
                summary.missingMediaCount ? 'warning' : 'success'
            );
        } catch (error) {
            console.error('Backup file validation failed:', error);
            setBackupStatus(error.message || 'تعذر فحص ملف النسخة.', 'error');
        } finally {
            $('backupImportFile').value = '';
        }
    }

    function countBackupBlobs(value) {
        if (userBackupHelpers.isTagged(value, 'blob')) return 1;
        if (Array.isArray(value)) return value.reduce(function (total, entry) { return total + countBackupBlobs(entry); }, 0);
        if (!userBackupHelpers.isPlainObject(value)) return 0;
        if (userBackupHelpers.isTagged(value, 'object')) {
            return value.entries.reduce(function (total, entry) { return total + countBackupBlobs(entry[1]); }, 0);
        }
        return Object.keys(value).reduce(function (total, key) { return total + countBackupBlobs(value[key]); }, 0);
    }

    async function uploadBackupImage(blobValue, config, uid) {
        if (!isCurrentAuthUser(uid)) throw new Error('تغير الحساب أثناء تجهيز الصور؛ أوقف الاستيراد لحماية بيانات الحساب.');
        var blob = await userBackupHelpers.decodeValue(blobValue, { Blob: window.Blob });
        if (!(blob instanceof Blob) || ['image/jpeg', 'image/png', 'image/webp'].indexOf(blob.type) === -1) {
            throw new Error('تحتوي النسخة على صورة محلية بصيغة غير مدعومة.');
        }
        var file = new File([blob], 'backup-image.' + (blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg'), { type: blob.type });
        var compressed = await compressProductImage(file, function () { return false; });
        var request = uploadProductImage(compressed, config, function () {});
        return request.promise;
    }

    function setBackupObjectValue(target, key, value) {
        Object.defineProperty(target, key, {
            value: value,
            enumerable: true,
            configurable: true,
            writable: true
        });
    }

    async function restoreBackupValue(value, targetIsGuest, cloudinaryConfig, uid, imageProgress) {
        if (Array.isArray(value)) {
            return backupMapWithConcurrency(value, 3, function (entry) {
                return restoreBackupValue(entry, targetIsGuest, cloudinaryConfig, uid, imageProgress);
            });
        }
        if (!userBackupHelpers.isPlainObject(value)) return value;
        if (userBackupHelpers.isTagged(value, 'blob')) {
            throw new Error('تحتوي النسخة على صورة خارج سجل الصور؛ أُوقف الاستيراد لمنع فقدانها.');
        }
        if (userBackupHelpers.isTagged(value, 'object')) {
            var restoredWrappedObject = {};
            for (var wrappedIndex = 0; wrappedIndex < value.entries.length; wrappedIndex += 1) {
                var wrappedEntry = value.entries[wrappedIndex];
                setBackupObjectValue(restoredWrappedObject, wrappedEntry[0], await restoreBackupValue(wrappedEntry[1], targetIsGuest, cloudinaryConfig, uid, imageProgress));
            }
            return restoredWrappedObject;
        }
        if (value.local === true && value.mediaMissing === true) {
            var unavailableImage = {};
            var unavailableKeys = Object.keys(value);
            for (var unavailableIndex = 0; unavailableIndex < unavailableKeys.length; unavailableIndex += 1) {
                var unavailableKey = unavailableKeys[unavailableIndex];
                if (['localId', 'localKey', 'blob', 'localMissing'].indexOf(unavailableKey) !== -1) continue;
                setBackupObjectValue(unavailableImage, unavailableKey, await restoreBackupValue(value[unavailableKey], targetIsGuest, cloudinaryConfig, uid, imageProgress));
            }
            unavailableImage.local = true;
            unavailableImage.mediaMissing = true;
            return unavailableImage;
        }
        if (targetIsGuest && userBackupHelpers.isTagged(value, 'timestamp')) {
            return new Date(value.seconds * 1000 + value.nanoseconds / 1000000);
        }
        if (targetIsGuest && userBackupHelpers.isTagged(value, 'geopoint')) {
            return userBackupHelpers.decodeValue(value);
        }
        if (targetIsGuest && userBackupHelpers.isTagged(value, 'firestoreBlob')) {
            return userBackupHelpers.decodeValue(value, { Blob: window.Blob });
        }
        if (['date', 'timestamp', 'geopoint', 'number', 'bytes', 'firestoreBlob'].some(function (type) {
            return userBackupHelpers.isTagged(value, type);
        })) {
            return userBackupHelpers.decodeValue(value, backupFirestoreTypes());
        }
        if (Object.prototype.hasOwnProperty.call(value, '__xmetalBackupValue')) {
            throw new Error('تحتوي النسخة على نوع بيانات غير معروف.');
        }
        if (userBackupHelpers.isTagged(value.blob, 'blob')) {
            if (targetIsGuest) {
                var localImage = {};
                var localImageKeys = Object.keys(value);
                for (var localIndex = 0; localIndex < localImageKeys.length; localIndex += 1) {
                    var localKey = localImageKeys[localIndex];
                    setBackupObjectValue(localImage, localKey, localKey === 'blob'
                        ? await userBackupHelpers.decodeValue(value.blob, { Blob: window.Blob })
                        : await restoreBackupValue(value[localKey], targetIsGuest, cloudinaryConfig, uid, imageProgress));
                }
                return localImage;
            }
            if (!cloudinaryConfig) {
                var localBlob = await userBackupHelpers.decodeValue(value.blob, { Blob: window.Blob });
                var localId = await makeLocalProductImageId(localBlob);
                var stageToken = await saveLocalImageBlob(uid, localId, localBlob);
                if (Array.isArray(imageProgress.stagedLocalImageIds)) {
                    imageProgress.stagedLocalImageIds.push({ localId: localId, token: stageToken });
                }
                imageProgress.localStorageFallback = true;
                imageProgress.completed += 1;
                $('backupStatus').textContent = 'جارٍ حفظ الصور محليًا في المتصفح (' +
                    imageProgress.completed + ' من ' + imageProgress.total + ')...';
                var localFallbackImage = {};
                var fallbackKeys = Object.keys(value);
                for (var fallbackIndex = 0; fallbackIndex < fallbackKeys.length; fallbackIndex += 1) {
                    var fallbackKey = fallbackKeys[fallbackIndex];
                    if (['blob', 'localId', 'localKey', 'contentType', 'local'].indexOf(fallbackKey) !== -1) continue;
                    setBackupObjectValue(localFallbackImage, fallbackKey, await restoreBackupValue(value[fallbackKey], targetIsGuest, cloudinaryConfig, uid, imageProgress));
                }
                localFallbackImage.localId = localId;
                localFallbackImage.local = true;
                localFallbackImage.contentType = localBlob.type || 'image/jpeg';
                return localFallbackImage;
            }
            imageProgress.completed += 1;
            $('backupStatus').textContent = 'جارٍ رفع الصور المحلية إلى مساحة الحساب المستهدف (' +
                imageProgress.completed + ' من ' + imageProgress.total + ')...';
            var imageUrl = await uploadBackupImage(value.blob, cloudinaryConfig, uid);
            var remoteImage = {};
            var remoteKeys = Object.keys(value);
            for (var remoteIndex = 0; remoteIndex < remoteKeys.length; remoteIndex += 1) {
                var remoteKey = remoteKeys[remoteIndex];
                if (['blob', 'localId', 'localKey', 'contentType', 'local'].indexOf(remoteKey) !== -1) continue;
                setBackupObjectValue(remoteImage, remoteKey, await restoreBackupValue(value[remoteKey], targetIsGuest, cloudinaryConfig, uid, imageProgress));
            }
            remoteImage.url = imageUrl;
            remoteImage.isPrimary = Boolean(value.isPrimary);
            return remoteImage;
        }
        var restoredObject = {};
        var keys = Object.keys(value);
        for (var keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
            var key = keys[keyIndex];
            setBackupObjectValue(restoredObject, key, await restoreBackupValue(value[key], targetIsGuest, cloudinaryConfig, uid, imageProgress));
        }
        return restoredObject;
    }

    function validateBackupIdsForTarget(payload, targetUid) {
        userBackupHelpers.collections.forEach(function (name) {
            var ids = new Set();
            payload.collections[name].forEach(function (document) {
                var mapped = userBackupHelpers.remapDocument(name, document, payload.sourceUid, targetUid);
                if (ids.has(mapped.id)) throw new Error('يتعارض ترقيم بعض سجلات ملخص الأرباح بعد الاستعادة؛ لم تُكتب أي بيانات.');
                ids.add(mapped.id);
            });
        });
    }

    async function restoreBackupPurchaseOrderCounter(userReference, payload, uid) {
        var orders = payload.collections.purchaseOrders;
        var counterDocument = orders.find(function (document) {
            return document.id === userBackupHelpers.purchaseOrderCounterDocumentId;
        });
        var hasPurchaseOrders = orders.some(function (document) {
            return document.id !== userBackupHelpers.purchaseOrderCounterDocumentId &&
                document.data &&
                (document.data.recordType === 'purchaseOrder' || Array.isArray(document.data.items));
        });
        if (!counterDocument && !hasPurchaseOrders) return false;

        var importedCounter = counterDocument
            ? await restoreBackupValue(counterDocument.data, false, null, uid, { completed: 0, total: 0 })
            : {};
        var counterReference = userReference.collection('purchaseOrders')
            .doc(userBackupHelpers.purchaseOrderCounterDocumentId);
        var highestSerialQuery = userReference.collection('purchaseOrders')
            .orderBy('serialNumber', 'desc')
            .limit(1);
        var highestSerialSnapshot = await highestSerialQuery.get({ source: 'server' });
        var existingMaxSerial = 0;
        highestSerialSnapshot.docs.forEach(function (document) {
            var serialNumber = Number((document.data() || {}).serialNumber);
            if (Number.isSafeInteger(serialNumber) && serialNumber > 0) {
                existingMaxSerial = Math.max(existingMaxSerial, serialNumber);
            }
        });
        await db.runTransaction(async function (transaction) {
            if (!isCurrentAuthUser(uid) || approvedAuthUid !== uid) {
                throw new Error('تغير الحساب أثناء الاستيراد؛ أُوقف العمل لحماية بيانات الحساب.');
            }
            var counterSnapshot = await transaction.get(counterReference);
            var mergedCounter = userBackupHelpers.mergePurchaseOrderCounter(
                counterSnapshot.exists ? counterSnapshot.data() || {} : {},
                importedCounter,
                existingMaxSerial,
                orders
            );
            if (mergedCounter) transaction.set(counterReference, mergedCounter, { merge: true });
        });
        return true;
    }

    async function importUserBackup() {
        if (isGuestTrialUser()) return;
        var confirmButton = $('confirmBackupImportButton');
        var downloadButton = $('downloadBackupButton');
        var chooseButton = $('chooseBackupFileButton');
        if (!backupImportCandidate) {
            setBackupStatus('اختر ملف نسخة احتياطية صالحًا أولًا.', 'error');
            return;
        }
        confirmButton.disabled = true;
        downloadButton.disabled = true;
        chooseButton.disabled = true;
        setBackupStatus('جارٍ تجهيز الاستيراد والتحقق من الحساب...', '');
        var committedDocuments = 0;
        var pendingWriteCount = 0;
        try {
            var user = backupCurrentUser();
            assertRegisteredWriteAllowed();
            var candidate = backupImportCandidate;
            var payload = candidate.payload;
            validateBackupIdsForTarget(payload, user.uid);
            var userReference = db.collection('users').doc(user.uid);
            var targetIsGuest = Boolean(user.isAnonymous);
            var imageCount = countBackupBlobs(payload);
            var cloudinaryConfig = null;
            if (imageCount && !targetIsGuest) {
                cloudinaryConfig = await resolveCloudinaryConfig(user.uid);
            }
            var imageProgress = { completed: 0, total: imageCount, stagedLocalImageIds: [] };
            var sourceCounterIncluded = payload.collections.purchaseOrders.some(function (document) {
                return document.id === userBackupHelpers.purchaseOrderCounterDocumentId;
            });
            var counterRestored = await restoreBackupPurchaseOrderCounter(userReference, payload, user.uid);
            if (counterRestored) committedDocuments += 1;
            var totalWrites = candidate.summary.total + (Object.keys(payload.profile).length ? 1 : 0) +
                (counterRestored && !sourceCounterIncluded ? 1 : 0);
            var batch = db.batch();
            var batchSize = 0;
            async function flushImportBatch() {
                if (!batchSize) return;
                if (!isCurrentAuthUser(user.uid) || approvedAuthUid !== user.uid) {
                    throw new Error('تغير الحساب أثناء الاستيراد؛ أُوقف العمل لحماية بيانات الحساب.');
                }
                var committedSize = batchSize;
                await batch.commit();
                committedDocuments += committedSize;
                batch = db.batch();
                batchSize = 0;
                setBackupStatus('تم استيراد ' + committedDocuments + ' من ' + totalWrites + ' سجلًا...', '');
            }
            async function queueImportWrite(reference, data, merge) {
                if (!isCurrentAuthUser(user.uid) || approvedAuthUid !== user.uid) {
                    throw new Error('تغير الحساب أثناء الاستيراد؛ أُوقف العمل لحماية بيانات الحساب.');
                }
                if (merge) batch.set(reference, data, { merge: true });
                else batch.set(reference, data);
                batchSize += 1;
                pendingWriteCount += 1;
                if (batchSize >= BACKUP_BATCH_SIZE) await flushImportBatch();
            }
            for (var collectionIndex = 0; collectionIndex < userBackupHelpers.collections.length; collectionIndex += 1) {
                var collectionName = userBackupHelpers.collections[collectionIndex];
                var documents = payload.collections[collectionName];
                for (var documentIndex = 0; documentIndex < documents.length; documentIndex += 1) {
                    if (collectionName === 'purchaseOrders' &&
                        documents[documentIndex].id === userBackupHelpers.purchaseOrderCounterDocumentId) continue;
                    var mapped = userBackupHelpers.remapDocument(collectionName, documents[documentIndex], payload.sourceUid, user.uid);
                    var data = await restoreBackupValue(mapped.data, targetIsGuest, cloudinaryConfig, user.uid, imageProgress);
                    await queueImportWrite(userReference.collection(collectionName).doc(mapped.id), data, false);
                }
            }
            var verificationDetails = payload.balanceVerificationDetails;
            for (var detailIndex = 0; detailIndex < verificationDetails.length; detailIndex += 1) {
                var detail = verificationDetails[detailIndex];
                var detailData = await restoreBackupValue(detail.data, targetIsGuest, cloudinaryConfig, user.uid, imageProgress);
                var detailReference = userReference.collection('balanceVerifications').doc(detail.parentId).collection('details').doc(detail.id);
                await queueImportWrite(detailReference, detailData, false);
            }
            if (Object.keys(payload.profile).length) {
                var profileData = await restoreBackupValue(payload.profile, targetIsGuest, cloudinaryConfig, user.uid, imageProgress);
                await queueImportWrite(userReference, profileData, true);
            }
            await flushImportBatch();
            if (!isCurrentAuthUser(user.uid) || approvedAuthUid !== user.uid) {
                throw new Error('تغير الحساب بعد الاستيراد؛ سجّل الدخول مجددًا للتحقق من البيانات.');
            }
            if (imageProgress.stagedLocalImageIds.length) {
                try {
                    await commitLocalImageBlobs(user.uid, imageProgress.stagedLocalImageIds);
                } catch (commitError) {
                    console.error('Unable to finalize restored local images:', commitError);
                }
            }
            stopLiveListeners();
            sales = [];
            salesHistoryLastDoc = null;
            salesHistoryHasMore = false;
            salesHistoryLoaded = false;
            salesHistoryOffline = false;
            salesHistoryStale = true;
            salesInvoiceDetailsCache = Object.create(null);
            if (isGuestTrialUser()) startLiveListeners();
            renderHistory();
            inventoryMonthReports = Object.create(null);
            inventoryArchiveMonthKeys = [];
            if (isGuestTrialUser()) await loadAccountProfile(user);
            else await refreshPrimaryData(true);
            backupImportCandidate = null;
            $('backupImportPreview').hidden = true;
            setBackupStatus(
                'اكتملت الاستعادة بنجاح. حُدّثت السجلات المتطابقة وأُضيفت السجلات الجديدة دون حذف بيانات أخرى.' +
                (imageProgress.localStorageFallback ? ' ' + localImageStorageNotice() : '') +
                (candidate.summary.missingMediaCount ? ' صور النسخة غير المتاحة: ' + candidate.summary.missingMediaCount + '، وعُرضت كصور مفقودة بدل مراجع معطوبة.' : ''),
                candidate.summary.missingMediaCount ? 'warning' : 'success'
            );
        } catch (error) {
            console.error('User backup import failed:', error);
            var message = error.message || 'تعذر استيراد النسخة الاحتياطية.';
            if (committedDocuments) {
                message += ' تم حفظ ' + committedDocuments + ' سجلًا قبل التوقف. يمكنك إعادة استيراد الملف نفسه؛ فالاستعادة قابلة للتكرار ولا تحذف السجلات.';
            } else if (pendingWriteCount) {
                message += ' لم تُحفظ أي دفعة قبل التوقف. يمكنك إعادة المحاولة باستيراد الملف نفسه.';
            }
            setBackupStatus(message, 'error');
        } finally {
            confirmButton.disabled = false;
            downloadButton.disabled = false;
            chooseButton.disabled = false;
        }
    }

    $('downloadBackupButton').addEventListener('click', downloadUserBackup);
    $('chooseBackupFileButton').addEventListener('click', function () {
        if (!isGuestTrialUser()) $('backupImportFile').click();
    });
    $('backupImportFile').addEventListener('change', function () {
        if (isGuestTrialUser()) {
            this.value = '';
            return;
        }
        selectBackupFile(this.files && this.files[0]);
    });
    $('confirmBackupImportButton').addEventListener('click', importUserBackup);
    $('backupReminderEnabled').addEventListener('change', saveBackupScheduleSettings);
    $('backupReminderInterval').addEventListener('change', saveBackupScheduleSettings);
    $('themeModeSelect').addEventListener('change', function () {
        applyMobileTheme(this.value, true);
    });
    $('themeToggleButton').addEventListener('click', function () {
        applyMobileTheme(currentTheme === 'dark' ? 'light' : 'dark', true);
    });
    $('settingsModalTabs').addEventListener('click', function (event) {
        var tab = event.target.closest('[data-settings-tab]');
        if (tab) activateSettingsTab(tab);
    });
    $('settingsModalTabs').addEventListener('keydown', function (event) {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        var tabs = Array.from(this.querySelectorAll('[data-settings-tab]')).filter(function (tabButton) {
            return !tabButton.hidden;
        });
        var current = tabs.indexOf(document.activeElement);
        if (current === -1) return;
        event.preventDefault();
        var direction = event.key === 'ArrowRight' ? 1 : -1;
        var next = tabs[(current + direction + tabs.length) % tabs.length];
        activateSettingsTab(next);
        next.focus();
    });
    $('settingsButton').addEventListener('click', function () {
        backupImportCandidate = null;
        $('backupImportFile').value = '';
        $('backupImportPreview').hidden = true;
        setBackupStatus('', '');
        $('backupReminderNotice').hidden = true;
        activateSettingsTab($('settingsDisplayTab'));
        openModal('settingsModal');
    });
    $('categorySettingsButton').addEventListener('click', function () {
        openModal('categorySettingsModal');
        $('categorySettingsStatus').textContent = '';
        renderCategoryFeatureControls();
        activateCategoryTab($('manageCategoriesTab'));
        renderAdminCategorySettings();
    });
    $('currencySettingsButton').addEventListener('click', function () {
        renderCurrencySettings();
        activateCurrencyPanel('currencySecondaryPanel');
        openModal('currencySettingsModal');
    });
    $('secondSalePriceTab').addEventListener('click', function () {
        requestCurrencySettingsAction(function () {
            renderCurrencySettings();
            activateCurrencyPanel('secondSalePricePanel');
            openModal('currencySettingsModal');
        });
    });
    $('secondSalePriceHelpToggle').addEventListener('click', function () {
        $('secondSalePriceHelpDialog').showModal();
        this.setAttribute('aria-expanded', 'true');
    });
    $('secondSalePriceHelpDialog').addEventListener('close', function () {
        $('secondSalePriceHelpToggle').setAttribute('aria-expanded', 'false');
    });
    $('companyProfileHelpToggle').addEventListener('click', function () {
        $('companyProfileHelpDialog').showModal();
        this.setAttribute('aria-expanded', 'true');
    });
    $('companyProfileHelpDialog').addEventListener('close', function () {
        $('companyProfileHelpToggle').setAttribute('aria-expanded', 'false');
    });
    $('accountButton').addEventListener('click', async function () {
        var user = auth && auth.currentUser;
        activateCompanyTab($('companyInfoTab'));
        $('companyProfileStatus').textContent = '';
        $('companyProfileStatus').classList.remove('is-error');
        renderAccountCompanyProfile();
        openModal('accountModal');
        if (user) {
            await persistPendingRegistrationProfile(user);
            await loadAccountProfile(user, true);
        }
    });
    $('userProfileButton').addEventListener('click', async function () {
        var user = auth && auth.currentUser;
        renderAccountProfile(user);
        openModal('userProfileModal');
        if (user) {
            await persistPendingRegistrationProfile(user);
            await loadAccountProfile(user, true);
        }
    });
    $('secondaryCurrencyEnabled').addEventListener('change', function () {
        if (this.checked) {
            $('currencyExchangeRate').value = '';
            $('defaultPurchaseCurrency').value = 'secondary';
            $('defaultSaleCurrency').value = 'secondary';
            $('defaultPriceDisplayCurrency').value = 'secondary';
        }
        updateCurrencySettingsControls();
    });
    $('secondaryCurrencyName').addEventListener('input', updateCurrencySettingsControls);
    $('secondSalePriceEnabled').addEventListener('change', updateCurrencySettingsControls);
    $('secondSalePriceMode').addEventListener('change', updateCurrencySettingsControls);
    $('secondSalePriceName').addEventListener('input', updateSecondSalePriceExample);
    $('secondSalePricePercent').addEventListener('input', updateSecondSalePriceExample);
    $('saveCurrencySettings').addEventListener('click', saveCurrencySettings);
    $('saveCurrencyChangesBeforeExit').addEventListener('click', function () {
        resolveCurrencySettingsAction(true);
    });
    $('exitCurrencyChangesWithoutSaving').addEventListener('click', function () {
        resolveCurrencySettingsAction(false);
    });
    $('currencyUnsavedChangesDialog').addEventListener('cancel', function () {
        pendingCurrencySettingsAction = null;
    });
    $('currencyUnsavedChangesDialog').addEventListener('keydown', function (event) {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        pendingCurrencySettingsAction = null;
        this.close();
    });
    $('toggleCategoriesButton').addEventListener('click', toggleCategoriesEnabled);
    $('categorySettingsPanel').querySelector('[role="tablist"]').addEventListener('click', function (event) {
        var tab = event.target.closest('[data-category-tab]');
        if (tab) activateCategoryTab(tab);
    });
    $('categorySettingsPanel').querySelector('[role="tablist"]').addEventListener('keydown', function (event) {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        var tabs = Array.from(this.querySelectorAll('[data-category-tab]'));
        var current = tabs.indexOf(document.activeElement);
        if (current === -1) return;
        event.preventDefault();
        var direction = event.key === 'ArrowRight' ? 1 : -1;
        var next = tabs[(current + direction + tabs.length) % tabs.length];
        activateCategoryTab(next);
        next.focus();
    });
    $('addCategoryButton').addEventListener('click', function () {
        $('newCategoryName').value = '';
        $('newCategoryProductSearch').value = '';
        $('categoryCreateError').textContent = '';
        newCategoryProductSelection = new Set();
        renderAdminCategorySettings();
        openModal('categoryCreateModal');
        renderCategoryProductChecklist('', 'newCategoryProductsChecklist', newCategoryProductSelection, '', false);
    });
    $('saveNewCategory').addEventListener('click', createAdminCategory);
    $('saveEditedCategory').addEventListener('click', updateAdminCategory);
    $('deleteEditedCategory').addEventListener('click', async function () {
        var button = this;
        var saveButton = $('saveEditedCategory');
        button.disabled = true;
        saveButton.disabled = true;
        try {
            await deleteAdminCategory($('categoryEditModal').dataset.categoryId);
        } finally {
            button.disabled = false;
            saveButton.disabled = false;
        }
    });
    $('newCategoryProductSearch').addEventListener('input', function () {
        renderCategoryProductChecklist('', 'newCategoryProductsChecklist', newCategoryProductSelection, this.value, false);
    });
    $('newCategoryProductsChecklist').addEventListener('change', function (event) {
        var checkbox = event.target.closest('[data-category-product-id]');
        if (!checkbox) return;
        if (checkbox.checked) newCategoryProductSelection.add(checkbox.dataset.categoryProductId);
        else newCategoryProductSelection.delete(checkbox.dataset.categoryProductId);
    });
    $('manageCategorySelect').addEventListener('change', function () {
        managedCategoryId = this.value;
        managedCategorySelection = new Set(items.filter(function (item) { return item.categoryId === managedCategoryId && managedCategoryId; }).map(function (item) { return item.id; }));
        $('categoryManageError').textContent = '';
        renderCategoryProductChecklist(managedCategoryId, 'manageProductsChecklist', managedCategorySelection, $('manageProductSearch').value, true);
    });
    $('manageProductSearch').addEventListener('input', function () {
        renderCategoryProductChecklist(managedCategoryId, 'manageProductsChecklist', managedCategorySelection, this.value, true);
    });
    $('manageProductsChecklist').addEventListener('change', function (event) {
        var checkbox = event.target.closest('[data-category-product-id]');
        if (!checkbox) return;
        if (checkbox.checked) managedCategorySelection.add(checkbox.dataset.categoryProductId);
        else managedCategorySelection.delete(checkbox.dataset.categoryProductId);
    });
    $('saveCategoryProducts').addEventListener('click', saveAdminCategoryProducts);
    $('adminCategoriesList').addEventListener('click', function (event) {
        var button = event.target.closest('[data-category-action]');
        if (!button) return;
        if (button.dataset.categoryAction === 'edit') openAdminCategoryEditor(button.dataset.categoryId);
    });
    document.addEventListener('keydown', function (event) {
        if (event.key !== 'Escape' || event.defaultPrevented || $('currencyUnsavedChangesDialog').open) return;
        var topLayer = getTopmostModalLayer();
        if (!topLayer || !topLayer.classList.contains('modal-backdrop')) return;
        event.preventDefault();
        closeModal(topLayer.id);
    });
    window.addEventListener('beforeunload', function (event) {
        if ($('currencySettingsModal').hidden || !currencySettingsHaveUnsavedChanges()) return;
        event.preventDefault();
        event.returnValue = '';
    });
    $('productsGrid').addEventListener('click', function (event) {
        var purchasePriceToggle = event.target.closest('.purchase-price-visibility');
        if (purchasePriceToggle) {
            var purchasePriceValue = purchasePriceToggle.parentElement.querySelector('.product-purchase-price-value');
            var purchasePriceVisible = purchasePriceToggle.getAttribute('aria-pressed') !== 'true';
            purchasePriceValue.classList.toggle('is-blurred', !purchasePriceVisible);
            purchasePriceValue.setAttribute('aria-hidden', String(!purchasePriceVisible));
            purchasePriceToggle.setAttribute('aria-pressed', String(purchasePriceVisible));
            purchasePriceToggle.setAttribute('aria-label', purchasePriceVisible ? 'إخفاء سعر الشراء' : 'إظهار سعر الشراء');
            purchasePriceToggle.title = purchasePriceVisible ? 'إخفاء سعر الشراء' : 'إظهار سعر الشراء';
            purchasePriceToggle.innerHTML = '<i class="fas ' + (purchasePriceVisible ? 'fa-eye' : 'fa-eye-slash') + '" aria-hidden="true"></i>';
            return;
        }
        var locationEditButton = event.target.closest('[data-edit-location]');
        if (locationEditButton) {
            var locationEditItem = items.find(function (entry) { return entry.id === locationEditButton.dataset.editLocation; });
            if (locationEditItem) openProductLocationEditor(locationEditItem);
            return;
        }
        var replaceImageButton = event.target.closest('[data-image-replace]');
        if (replaceImageButton) {
            var replaceImageItem = items.find(function (entry) { return entry.id === replaceImageButton.dataset.imageReplace; });
            if (replaceImageItem) openProductImagePicker(replaceImageItem, false);
            return;
        }
        var locationButton = event.target.closest('[data-edit-product]');
        if (locationButton) {
            var locationItem = items.find(function (entry) { return entry.id === locationButton.dataset.editProduct; });
            if (locationItem) openLocationEdit(locationItem);
            return;
        }
        var button = event.target.closest('[data-sell-item]');
        if (button && !button.disabled) {
            var item = items.find(function (entry) { return entry.id === button.dataset.sellItem; });
            if (item) openNewSale(item, number(button.dataset.sellPrice), button.dataset.sellMode);
            return;
        }
        var imageButton = event.target.closest('[data-image-view]');
        if (imageButton) {
            var product = items.find(function (entry) { return entry.id === imageButton.dataset.imageView; });
            if (!product) return;
            var images = Array.isArray(product.images) ? product.images.map(function (img, imageIndex) {
                return { image: img, url: productImageUrl(product, img, imageIndex) };
            }).filter(function (entry) { return Boolean(entry.url); }) : [];
            var primaryImage = images.find(function (entry) { return entry.image && entry.image.isPrimary; }) || images[0] || null;
            if (!primaryImage) return;
            var modal = ensureProductImageModal();
            modal.dataset.itemId = product.id;
            modal.querySelector('.product-image-replace').hidden = false;
            var imageElement = modal.querySelector('img');
            imageElement.src = primaryImage.url;
            imageElement.alt = product.name || 'صورة المنتج';
            if (modal.hidden) modalReturnFocus.productImageModal = document.activeElement;
            modal.hidden = false;
            focusModalInitialElement(modal);
            return;
        }
    });
    $('addProductButton').addEventListener('click', function () { openNewProduct(); });
    $('salesHistory').addEventListener('click', async function (event) {
        var dayToggle = event.target.closest('[data-sales-day-toggle]');
        if (dayToggle) {
            var dayKeyToToggle = dayToggle.dataset.salesDayToggle;
            salesHistoryExpandedDays[dayKeyToToggle] = dayToggle.getAttribute('aria-expanded') !== 'true';
            renderHistory();
            return;
        }
        var edit = event.target.closest('[data-edit-sale]');
        var editInvoice = event.target.closest('[data-edit-invoice]');
        var exportInvoice = event.target.closest('[data-export-invoice]');
        var markPrimaryOnly = event.target.closest('[data-mark-sale-primary-only]');
        var cancel = event.target.closest('[data-cancel-sale]');
        if (markPrimaryOnly) {
            await markHistoricalSalePrimaryOnly(markPrimaryOnly.dataset.markSalePrimaryOnly, markPrimaryOnly);
            return;
        }
        if (exportInvoice || editInvoice) {
            var invoiceId = exportInvoice ? exportInvoice.dataset.exportInvoice : editInvoice.dataset.editInvoice;
            if (exportInvoice) exportInvoice.disabled = true;
            try {
                var invoiceSummary = sales.find(function (entry) { return entry.saleId === invoiceId; });
                var invoice = await loadSalesInvoiceDetails(invoiceId, invoiceSummary);
                if (exportInvoice) await openSalesInvoicePreview(invoice, exportInvoice);
                else { closeModal('historyModal'); openInvoiceSale(invoice); }
            } catch (error) {
                console.error('Unable to load sales invoice:', error);
                notify('تعذر تحميل تفاصيل الفاتورة؛ تحقق من الاتصال وحاول مجددًا');
            } finally {
                if (exportInvoice) exportInvoice.disabled = false;
            }
        } else if (edit) {
            var sale = sales.find(function (entry) { return entry.saleId === edit.dataset.editSale; });
            if (sale) { closeModal('historyModal'); openEditSale(sale); }
        }
        if (cancel) cancelSale(cancel.dataset.cancelSale);
    });
    $('loadMoreSales').addEventListener('click', function () { loadSalesHistory(false); });
    $('backToTop').addEventListener('click', function () { window.scrollTo({ top: 0, behavior: 'smooth' }); });
    $('backToBottom').addEventListener('click', function () {
        var products = document.querySelectorAll('.product-card');
        var lastProduct = products[products.length - 1];
        var target = lastProduct ? lastProduct.getBoundingClientRect().bottom + window.scrollY - window.innerHeight + 16 : document.documentElement.scrollHeight - window.innerHeight;
        window.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
    });
    var pageScrollNavigationHideTimer = null;
    var pageScrollNavigationManualActive = false;
    function hidePageScrollNavigation() {
        clearTimeout(pageScrollNavigationHideTimer);
        pageScrollNavigationHideTimer = null;
        pageScrollNavigationManualActive = false;
        $('backToTop').classList.remove('show');
        $('backToBottom').classList.remove('show');
    }
    window.addEventListener('scroll', function () {
        if (window.scrollY <= 220) {
            hidePageScrollNavigation();
            return;
        }
        if (!pageScrollNavigationManualActive && !hasManualScrollIntent()) return;
        pageScrollNavigationManualActive = true;
        $('backToTop').classList.add('show');
        $('backToBottom').classList.add('show');
        clearTimeout(pageScrollNavigationHideTimer);
        pageScrollNavigationHideTimer = setTimeout(hidePageScrollNavigation, 2000);
    }, { passive: true });
    window.addEventListener('resize', updateCustomScrollbar);
    setupCustomScrollbar();
    setupModalScrollNavigation();
    updateCustomScrollbar();
    $('saleForm').addEventListener('submit', submitSale);
    $('invoiceSaleForm').addEventListener('submit', function (event) {
        event.preventDefault();
        continueInvoiceSetup();
    });
    $('continueInvoiceSetup').addEventListener('click', continueInvoiceSetup);
    $('backToInvoicePreparation').addEventListener('click', backToInvoicePreparation);
    $('previewInvoiceButton').addEventListener('click', openInvoicePreview);
    $('backFromInvoiceExportPreview').addEventListener('click', function () {
        closeModal('invoicePreviewModal');
    });
    $('confirmInvoiceExport').addEventListener('click', async function () {
        if (!invoicePreviewExportInvoice || this.disabled) return;
        if (await exportInvoiceImage(invoicePreviewExportInvoice, this)) closeModal('invoicePreviewModal');
    });
    $('saveInvoiceButton').addEventListener('click', submitInvoice);
    $('invoiceProductDropdownToggle').addEventListener('click', function () {
        var dropdown = $('invoiceProductDropdown');
        dropdown.hidden = !dropdown.hidden;
        this.setAttribute('aria-expanded', String(!dropdown.hidden));
        if (!dropdown.hidden) renderInvoiceProductChoices();
    });
    document.addEventListener('click', function (event) {
        var dropdown = $('invoiceProductDropdown');
        if (dropdown.hidden || event.target.closest('.invoice-product-picker')) return;
        dropdown.hidden = true;
        $('invoiceProductDropdownToggle').setAttribute('aria-expanded', 'false');
    });
    $('invoiceProductSearch').addEventListener('input', renderInvoiceProductChoices);
    $('invoiceProductChoices').addEventListener('click', function (event) {
        var priceOption = event.target.closest('[data-invoice-sale-price-mode]');
        if (priceOption) {
            event.stopPropagation();
            setInvoiceProductSaleMode(priceOption.dataset.invoiceSalePriceItem, priceOption.dataset.invoiceSalePriceMode);
            return;
        }
        var addButton = event.target.closest('[data-invoice-add-product]');
        if (addButton) {
            event.stopPropagation();
            if (!addButton.disabled) addInvoiceProduct(addButton.dataset.invoiceAddProduct);
        }
    });
    $('invoiceSaleLines').addEventListener('input', function (event) {
        var input = event.target;
        var itemId = input.dataset.invoiceQuantity || input.dataset.invoicePrice;
        if (!itemId) return;
        var line = invoiceDraftLines.find(function (entry) { return String(entry.itemId) === String(itemId); });
        if (!line) return;
        if (input.dataset.invoiceQuantity) line.quantityInput = input.value;
        else {
            line.priceInput = input.value;
            line.priceEdited = true;
        }
        var quantity = number(line.quantityInput);
        var unitPrice = invoiceDraftUnitPricePrimary(line);
        var lineCard = input.closest('.invoice-line-card');
        var lineTotal = lineCard.querySelector('.invoice-line-total');
        var summaryQuantity = lineCard.querySelector('[data-invoice-line-summary-quantity]');
        var summaryPrice = lineCard.querySelector('.invoice-line-summary-price');
        lineTotal.textContent = quantity === null || unitPrice === null
            ? 'إجمالي المنتج: —'
            : 'إجمالي المنتج: ' + formatInvoicePrice(quantity * unitPrice, {
                exchangeRateAtSale: editingInvoice ? editingInvoice.exchangeRateAtSale : currency.exchangeRate,
                secondaryCurrencyNameAtSale: editingInvoice ? editingInvoice.secondaryCurrencyNameAtSale : secondaryCurrencyName(),
                secondaryCurrencyEnabledAtSale: editingInvoice
                    ? editingInvoice.secondaryCurrencyEnabledAtSale
                    : secondaryCurrencyEnabled(),
                invoiceDisplayCurrency: invoiceDisplayCurrency
            });
        if (summaryQuantity) summaryQuantity.textContent = 'الكمية: ' + line.quantityInput;
        if (summaryPrice) {
            var salePriceLabel = line.saleMode === 'second' ? line.salePriceNameAtSale || currency.secondSalePriceName : 'سعر البيع الأساسي';
            summaryPrice.textContent = salePriceLabel + ': ' + (unitPrice === null ? '—' : formatInvoicePrice(unitPrice, {
                exchangeRateAtSale: currency.exchangeRate,
                secondaryCurrencyNameAtSale: secondaryCurrencyName(),
                secondaryCurrencyEnabledAtSale: secondaryCurrencyEnabled(),
                invoiceDisplayCurrency: invoiceDisplayCurrency
            }));
        }
        refreshInvoiceLineValidation();
        renderInvoiceProductChoices();
        renderInvoicePreview();
    });
    $('invoiceSaleLines').addEventListener('click', function (event) {
        var lineToggle = event.target.closest('[data-toggle-invoice-line]');
        if (lineToggle) {
            var itemId = lineToggle.dataset.toggleInvoiceLine;
            var expanded = invoiceExpandedLines[itemId] !== true;
            setInvoiceLineExpanded(itemId, expanded);
            return;
        }
        var currencyToggle = event.target.closest('[data-invoice-price-currency-toggle]');
        if (currencyToggle) {
            if (!secondaryCurrencyEnabled() || invoiceDisplayCurrency !== 'both') return;
            toggleInvoiceLineCurrency(currencyToggle.dataset.invoicePriceCurrencyToggle);
            renderInvoiceLines();
            return;
        }
        var removeButton = event.target.closest('[data-remove-invoice-item]');
        if (!removeButton) return;
        delete invoiceExpandedLines[removeButton.dataset.removeInvoiceItem];
        invoiceDraftLines = invoiceDraftLines.filter(function (line) {
            return String(line.itemId) !== String(removeButton.dataset.removeInvoiceItem);
        });
        setInvoiceError('');
        renderInvoiceProductChoices();
        renderInvoiceLines();
    });
    ['invoiceCustomerName', 'invoiceCustomerPhone', 'invoiceCustomerAddress', 'invoiceOrganizerName', 'invoiceNote', 'invoiceAmountDiscount', 'invoicePercentDiscount'].forEach(function (id) {
        $(id).addEventListener('input', function () {
            if (id === 'invoiceAmountDiscount' || id === 'invoicePercentDiscount') {
                invoiceDiscountEdited = true;
                var inputValue = number(this.value);
                var maximum = id === 'invoicePercentDiscount' ? 100 : number($('invoiceAmountDiscount').max);
                if (inputValue !== null && maximum !== null && inputValue > maximum) this.value = String(maximum);
            }
            renderInvoicePreview();
        });
    });
    $('invoiceAmountDiscountCurrencyToggle').addEventListener('click', function () {
        if (!secondaryCurrencyEnabled() || invoiceDisplayCurrency !== 'both') return;
        setInvoiceDiscountCurrencyMode(invoiceDiscountCurrencyMode === 'secondary' ? 'primary' : 'secondary');
        updateInvoiceDiscountUi();
        renderInvoicePreview();
    });
    document.querySelectorAll('#invoiceDetailsModal [data-invoice-discount-mode]').forEach(function (button) {
        button.addEventListener('click', function () {
            var mode = button.dataset.invoiceDiscountMode;
            var previousMode = invoiceDiscountMode;
            invoiceDiscountEdited = true;
            invoiceDiscountMode = mode === 'none' || previousMode === mode ? null : mode;
            if (previousMode && previousMode !== invoiceDiscountMode) {
                $(previousMode === 'amount' ? 'invoiceAmountDiscount' : 'invoicePercentDiscount').value = '';
            }
            updateInvoiceDiscountUi();
            renderInvoicePreview();
        });
    });
    document.querySelectorAll('#invoiceDisplayOptions input[name="invoiceDisplayCurrency"]').forEach(function (input) {
        input.addEventListener('change', function () {
            if (!input.checked) return;
            var nextDisplayCurrency = normalizeInvoiceDisplayCurrency(input.value);
            var nextEntryCurrency = invoiceEntryCurrencyForDisplay(nextDisplayCurrency);
            setInvoiceCurrencyMode(nextEntryCurrency);
            invoiceDisplayCurrency = nextDisplayCurrency;
            updateInvoiceDiscountUi();
            renderInvoiceLines();
        });
    });
    document.querySelectorAll('[data-close-modal]').forEach(function (button) { button.addEventListener('click', function () { closeModal(button.dataset.closeModal); }); });
    document.querySelectorAll('.modal-backdrop').forEach(function (backdrop) { backdrop.addEventListener('click', function (event) { if (event.target === backdrop) closeModal(backdrop.id); }); });
    setupAppSelects();

    var splashHideTimer = null;
    function showSplash() {
        clearTimeout(splashHideTimer);
        splashHideTimer = null;
        $('splashScreen').classList.remove('ready');
    }
    function hideSplash() {
        clearTimeout(splashHideTimer);
        splashHideTimer = setTimeout(function () {
            $('splashScreen').classList.add('ready');
            splashHideTimer = null;
        }, 180);
    }
    var authStateObserved = false;
    var authStateResolved = false;
    var authObserverStarted = false;
    var authUiInitialized = false;
    var appliedAuthUid = null;
    var appliedAuthIsAnonymous = false;
    var approvedAuthUid = null;
    var authGateGeneration = 0;
    var authGateInFlightUid = null;
    var authGateRetryRequestedUid = null;
    var authReconnectRetryTimer = null;
    var authReconnectRetryCount = 0;
    var guestTrialExpiryTimer = null;

    function clearAuthReconnectRetry() {
        if (authReconnectRetryTimer) window.clearTimeout(authReconnectRetryTimer);
        authReconnectRetryTimer = null;
        authReconnectRetryCount = 0;
    }

    function clearGuestTrialExpiryCheck() {
        if (guestTrialExpiryTimer) window.clearTimeout(guestTrialExpiryTimer);
        guestTrialExpiryTimer = null;
    }

    function scheduleGuestTrialExpiryCheck(user, expiresAt) {
        clearGuestTrialExpiryCheck();
        if (!user || !Number.isFinite(expiresAt)) return;
        guestTrialExpiryTimer = window.setTimeout(function () {
            guestTrialExpiryTimer = null;
            if (isCurrentAuthUser(user.uid) && isGuestTrialUser()) applyAuthState(user, true);
        }, Math.max(0, expiresAt - Date.now()));
    }

    function scheduleAuthReconnectRetry(user) {
        if (!user || user.isAnonymous || navigator.onLine === false || authReconnectRetryTimer || authReconnectRetryCount >= 3) return;
        var delays = [1000, 2500, 5000];
        var delay = delays[authReconnectRetryCount++];
        authReconnectRetryTimer = window.setTimeout(function () {
            authReconnectRetryTimer = null;
            if (isCurrentAuthUser(user.uid)) applyAuthState(user, true);
        }, delay);
    }

    function scheduleUiStateSave() {
        clearTimeout(uiStateSaveTimer);
        uiStateSaveTimer = setTimeout(saveUiState, 200);
    }

    document.addEventListener('input', scheduleUiStateSave);
    document.addEventListener('change', scheduleUiStateSave);
    document.addEventListener('click', scheduleUiStateSave);
    document.addEventListener('visibilitychange', function () {
        if (document.hidden) {
            saveUiState();
        } else if (authStateObserved && auth && auth.currentUser) {
            applyAuthState(auth.currentUser, true);
        }
    });
    window.addEventListener('pagehide', saveUiState);

    function showInvitationGate(message, showForm, showRetry) {
        $('loginScreen').hidden = true;
        $('appShell').hidden = true;
        $('invitationGateScreen').hidden = false;
        $('invitationGateStatus').textContent = message;
        var currentUser = auth && auth.currentUser;
        var email = currentUser && currentUser.email ? currentUser.email : '';
        $('invitationGateEmailValue').textContent = email;
        $('invitationGateEmail').hidden = !email;
        $('invitationCodeForm').hidden = !showForm;
        $('retryAccessStatusButton').hidden = !showRetry;
    }

    function setGuestTrialNoticeVisible(visible) {
        var isVisible = Boolean(visible);
        $('guestTrialNotice').hidden = !isVisible;
        $('appShell').classList.toggle('has-guest-trial', isVisible);
        $('settingsBackupTab').hidden = isVisible;
        if (isVisible) {
            if ($('settingsBackupTab').classList.contains('active')) {
                activateSettingsTab($('settingsDisplayTab'));
            }
            $('backupSettingsPanel').hidden = true;
            $('backupReminderNotice').hidden = true;
            $('backupImportPreview').hidden = true;
            $('backupImportFile').value = '';
            backupImportCandidate = null;
        }
    }

    async function applyAuthState(user, forceCheck) {
        var currentUser = user || (auth && auth.currentUser ? auth.currentUser : null);
        authStateResolved = true;

        if (currentUser) {
            if (currentUser.isAnonymous) saveOfflineGuestUid(currentUser.uid);
            var authUserChanged = !authUiInitialized ||
                appliedAuthUid !== currentUser.uid ||
                appliedAuthIsAnonymous !== Boolean(currentUser.isAnonymous);
            if (authUserChanged) {
                clearGuestTrialExpiryCheck();
                if (appliedAuthUid && appliedAuthUid !== currentUser.uid) resetUserDataState();
                authGateRetryRequestedUid = null;
                clearAuthReconnectRetry();
                setOfflineReadOnlyMode(false);
                setUserStorageScope(currentUser.uid);
                authUiInitialized = true;
                appliedAuthUid = currentUser.uid;
                appliedAuthIsAnonymous = Boolean(currentUser.isAnonymous);
                approvedAuthUid = null;
                $('appShell').hidden = true;
                $('invitationGateScreen').hidden = true;
                setGuestTrialNoticeVisible(false);
                showSplash();
            }
            $('loginScreen').hidden = true;
            if (approvedAuthUid === currentUser.uid && !forceCheck) {
                await persistPendingRegistrationProfile(currentUser);
                $('invitationGateScreen').hidden = true;
                setGuestTrialNoticeVisible(currentUser.isAnonymous);
                $('appShell').hidden = false;
                await loadData();
                hideSplash();
                maybeShowBackupReminder(currentUser);
                return;
            }
            if (approvedAuthUid === currentUser.uid && forceCheck && !currentUser.isAnonymous &&
                !offlineReadOnlyMode && navigator.onLine &&
                Date.now() - lastAccountAccessCheckAt < ACCOUNT_ACCESS_CHECK_INTERVAL) {
                await persistPendingRegistrationProfile(currentUser);
                $('invitationGateScreen').hidden = true;
                $('appShell').hidden = false;
                await loadData();
                startBackgroundAccountRefresh(currentUser, false);
                maybeShowBackupReminder(currentUser);
                return;
            }
            if (authGateInFlightUid === currentUser.uid) {
                if (forceCheck) authGateRetryRequestedUid = currentUser.uid;
                return;
            }

            var gateGeneration = ++authGateGeneration;
            authGateInFlightUid = currentUser.uid;
            if (approvedAuthUid !== currentUser.uid) {
                $('appShell').hidden = true;
                $('invitationGateScreen').hidden = true;
                showSplash();
            }
            var cachedBootPromise = null;
            try {
                if (!db) {
                    throw new Error('قاعدة البيانات غير متاحة للتحقق من صلاحية الحساب.');
                }
                if (!currentUser.isAnonymous && window.firebaseDbPersistenceReady) {
                    var persistenceStatus = await window.firebaseDbPersistenceReady;
                    if (persistenceStatus && persistenceStatus.error) throw persistenceStatus.error;
                }
                if (!currentUser.isAnonymous && navigator.onLine && approvedAuthUid !== currentUser.uid) {
                    var hasCachedApproval = false;
                    try {
                        hasCachedApproval = await readOfflineApproval(currentUser.uid);
                    } catch (approvalReadError) {
                        console.warn('Unable to read cached account approval:', approvalReadError);
                    }
                    if (hasCachedApproval && gateGeneration === authGateGeneration &&
                        isCurrentAuthUser(currentUser.uid)) {
                        approvedAuthUid = currentUser.uid;
                        setOfflineReadOnlyMode(true, 'جارٍ التحقق من الحساب؛ البيانات للقراءة فقط مؤقتًا.');
                        $('invitationGateScreen').hidden = true;
                        $('appShell').hidden = false;
                        setGuestTrialNoticeVisible(false);
                        cachedBootPromise = loadData().catch(function (cacheBootError) {
                            console.error('Unable to restore the cached account view:', cacheBootError);
                        });
                    }
                }
                var accountStatus = 'pending';
                var accountVerifiedOnline = false;
                if (currentUser.isAnonymous) {
                    accountStatus = await ensureGuestAccount(currentUser);
                } else if (navigator.onLine === false) {
                    if (!(await readOfflineApproval(currentUser.uid))) {
                        throw new Error('لإعادة التحقق من صلاحية هذا الحساب، اتصل بالإنترنت مرة واحدة على الأقل.');
                    }
                    accountStatus = 'approved';
                    setOfflineReadOnlyMode(true);
                } else if (currentUser.uid === window.firebaseAdminUid) {
                    await db.collection('account_access').doc(currentUser.uid).get({ source: 'server' });
                    accountStatus = 'approved';
                    accountVerifiedOnline = true;
                } else {
                    try {
                        accountStatus = await ensurePendingAccount(currentUser);
                        accountVerifiedOnline = true;
                    } catch (accessError) {
                        if (!isNetworkAccessError(accessError) || !(await readOfflineApproval(currentUser.uid))) {
                            throw accessError;
                        }
                        accountStatus = 'approved';
                        setOfflineReadOnlyMode(true);
                    }
                }
                if (gateGeneration !== authGateGeneration || !isCurrentAuthUser(currentUser.uid)) return;
                if (accountStatus === 'pending') {
                    try {
                        if (await persistPendingRegistrationProfileBeforeActivation(currentUser)) {
                            pendingRegistrationProfilePreActivationWarningUid = '';
                        }
                    } catch (profileError) {
                        if (pendingRegistrationProfilePreActivationWarningUid !== currentUser.uid) {
                            pendingRegistrationProfilePreActivationWarningUid = currentUser.uid;
                            notify('تعذر حفظ الاسم ورقم الهاتف قبل التفعيل؛ ستُعاد المحاولة بعد إدخال رمز الدعوة.');
                        }
                    }
                }
                if (accountStatus !== 'approved') {
                    clearAuthReconnectRetry();
                    if (approvedAuthUid === currentUser.uid) {
                        resetUserDataState();
                        setOfflineReadOnlyMode(false);
                    }
                    approvedAuthUid = null;
                    try {
                        await clearOfflineApproval(currentUser.uid);
                    } catch (approvalClearError) {
                        console.error('Unable to clear cached approval after account access was denied:', approvalClearError);
                    }
                    setGuestTrialNoticeVisible(false);
                    showInvitationGate(
                        accountStatus === 'revoked'
                            ? 'تم إيقاف صلاحية هذا الحساب. تواصل مع المسؤول.'
                            : 'أدخل رمز الدعوة للمتابعة.',
                        accountStatus !== 'revoked',
                        false
                    );
                    hideSplash();
                    return;
                }

                approvedAuthUid = currentUser.uid;
                if (!currentUser.isAnonymous && !accountVerifiedOnline) setOfflineReadOnlyMode(true);
                if (!currentUser.isAnonymous && accountVerifiedOnline) {
                    clearAuthReconnectRetry();
                    setOfflineReadOnlyMode(false);
                    lastAccountAccessCheckAt = Date.now();
                    try {
                        await saveOfflineApproval(currentUser.uid);
                    } catch (cacheError) {
                        console.error('Unable to persist the approved account state for offline access:', cacheError);
                        notify('تعذر حفظ حالة التحقق محليًا؛ قد يتطلب فتح التطبيق اتصالًا بالإنترنت.');
                    }
                }
                await persistPendingRegistrationProfile(currentUser);
                $('invitationGateScreen').hidden = true;
                setGuestTrialNoticeVisible(currentUser.isAnonymous);
                $('appShell').hidden = false;
                if (gateGeneration === authGateGeneration && isCurrentAuthUser(currentUser.uid) && approvedAuthUid === currentUser.uid) {
                    if (cachedBootPromise) await cachedBootPromise;
                    await loadData();
                    if (gateGeneration === authGateGeneration && isCurrentAuthUser(currentUser.uid) && approvedAuthUid === currentUser.uid) {
                        startBackgroundAccountRefresh(currentUser, false);
                    }
                    maybeShowBackupReminder(currentUser);
                }
            } catch (error) {
                if (gateGeneration !== authGateGeneration || !isCurrentAuthUser(currentUser.uid)) return;
                var persistenceSetupFailed = Boolean(error && String(error.code || '').indexOf('local/') === 0);
                if (!currentUser.isAnonymous && !persistenceSetupFailed) {
                    try {
                        if (await readOfflineApproval(currentUser.uid)) {
                            approvedAuthUid = currentUser.uid;
                            setOfflineReadOnlyMode(true);
                            $('invitationGateScreen').hidden = true;
                            $('appShell').hidden = false;
                            setGuestTrialNoticeVisible(false);
                            if (gateGeneration === authGateGeneration && isCurrentAuthUser(currentUser.uid)) {
                                await loadData();
                            }
                            hideSplash();
                            scheduleAuthReconnectRetry(currentUser);
                            return;
                        }
                    } catch (offlineCacheError) {
                        console.error('Unable to verify cached account access:', offlineCacheError);
                    }
                }
                if (approvedAuthUid === currentUser.uid) {
                    resetUserDataState();
                    setOfflineReadOnlyMode(false);
                }
                approvedAuthUid = null;
                setGuestTrialNoticeVisible(false);
                console.error('Unable to verify account access:', error);
                showInvitationGate(
                    currentUser.isAnonymous
                        ? error && error.code === 'guest/expired'
                            ? error.message
                            : 'تعذر فتح التخزين المحلي للحساب التجريبي. ' + (error && error.message ? error.message : 'تحقق من دعم IndexedDB ثم أعد المحاولة.')
                        : persistenceSetupFailed
                            ? error.message
                        : error && error.code === 'permission-denied'
                            ? 'رفضت قواعد Firestore التحقق من الحساب. تحقق من نشر القواعد على مشروع Firebase الصحيح.'
                        : isNetworkAccessError(error)
                            ? 'لا يوجد اتصال بالإنترنت أو لم يسبق التحقق من هذا الحساب على هذا الجهاز.'
                            : 'تعذر التحقق من صلاحية الحساب. تحقق من الاتصال وحاول مجددًا.',
                    false,
                    true
                );
                hideSplash();
            } finally {
                var retryRequested = authGateRetryRequestedUid === currentUser.uid;
                if (retryRequested) authGateRetryRequestedUid = null;
                if (gateGeneration === authGateGeneration && authGateInFlightUid === currentUser.uid) {
                    authGateInFlightUid = null;
                }
                if (retryRequested && gateGeneration === authGateGeneration && isCurrentAuthUser(currentUser.uid)) {
                    window.setTimeout(function () {
                        if (isCurrentAuthUser(currentUser.uid) && !document.hidden) applyAuthState(currentUser, true);
                    }, 0);
                }
            }
        } else if (authStateObserved || authStateResolved) {
            authGateGeneration += 1;
            authGateInFlightUid = null;
            authGateRetryRequestedUid = null;
            clearGuestTrialExpiryCheck();
            clearAuthReconnectRetry();
            if (appliedAuthUid) resetUserDataState();
            setUserStorageScope('');
            authUiInitialized = true;
            appliedAuthUid = null;
            appliedAuthIsAnonymous = false;
            approvedAuthUid = null;
            setOfflineReadOnlyMode(false);
            accountProfile = { uid: '', displayName: '', phoneNumber: '' };
            accountProfileLoadError = '';
            $('loginScreen').hidden = false;
            $('loginForm').hidden = false;
            $('registerForm').hidden = true;
            $('loginHeader').hidden = false;
            $('registerHeader').hidden = true;
            $('showRegisterButton').hidden = false;
            $('authProviderOptions').hidden = false;
            $('password').type = 'password';
            $('showLoginPassword').textContent = 'إظهار كلمة المرور';
            $('showLoginPassword').setAttribute('aria-pressed', 'false');
            $('registerPassword').type = 'password';
            $('registerPasswordConfirm').type = 'password';
            $('showRegisterPasswords').textContent = 'إظهار كلمة المرور';
            $('showRegisterPasswords').setAttribute('aria-pressed', 'false');
            $('invitationGateScreen').hidden = true;
            setGuestTrialNoticeVisible(false);
            $('appShell').hidden = true;
        }
        hideSplash();
    }

    function observeAuthState() {
        if (authObserverStarted) return;
        authObserverStarted = true;
        if (!auth) {
            authStateObserved = true;
            authStateResolved = true;
            applyAuthState(restoreOfflineGuestIfNeeded());
            return;
        }
        try {
            // Firebase's initial observer callback is authoritative; currentUser may be null during restoration.
            auth.onAuthStateChanged(function (user) {
                authStateObserved = true;
                authStateResolved = true;
                if (offlineGuestUser) {
                    if (!user || user.isAnonymous) return;
                    offlineGuestUser = null;
                    auth = firebaseAuth;
                    clearOfflineGuestUid();
                }
                applyAuthState(user || restoreOfflineGuestIfNeeded());
            });
        } catch (error) {
            authObserverStarted = false;
            console.error('Unable to initialize the Firebase Auth observer:', error);
        }
    }

    observeAuthState();

    window.addEventListener('offline', function () {
        if (auth && auth.currentUser) return;
        var offlineUser = restoreOfflineGuestIfNeeded();
        if (offlineUser) applyAuthState(offlineUser, true);
    });

    window.addEventListener('pageshow', function () {
        if (!authStateObserved) {
            observeAuthState();
            return;
        }
        if (auth && auth.currentUser) {
            applyAuthState(auth.currentUser, true);
        }
    });

    function isInstalledAsPwa() {
        return navigator.standalone === true ||
            Boolean(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    }
    async function promptAppInstall() {
        if (!installPrompt) return null;
        var promptEvent = installPrompt;
        promptEvent.prompt();
        var choice = await promptEvent.userChoice;
        installPrompt = null;
        $('installButton').hidden = true;
        return choice;
    }
    $('install-app-auth').hidden = isInstalledAsPwa();
    $('installButton').addEventListener('click', async function () {
        await promptAppInstall();
    });
    $('install-app-auth').addEventListener('click', async function () {
        $('installAuthFeedback').hidden = true;
        if (!installPrompt) {
            var userAgent = navigator.userAgent || '';
            $('installAuthFeedback').textContent = /iPhone|iPad|iPod/i.test(userAgent)
                ? 'لتثبيت التطبيق، اضغط «مشاركة» ثم اختر «إضافة إلى الشاشة الرئيسية».'
                : 'لتثبيت التطبيق، افتح قائمة المتصفح واختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية».';
            $('installAuthFeedback').hidden = false;
            return;
        }
        var choice = await promptAppInstall();
        if (choice && choice.outcome === 'accepted') {
            $('install-app-auth').hidden = true;
        } else {
            $('installAuthFeedback').textContent = 'لم يكتمل التثبيت. يمكنك استخدام قائمة المتصفح لإضافة التطبيق إلى الشاشة الرئيسية.';
            $('installAuthFeedback').hidden = false;
        }
    });
    window.addEventListener('beforeinstallprompt', function (event) {
        event.preventDefault();
        installPrompt = event;
        $('installButton').hidden = false;
    });
    window.addEventListener('appinstalled', function () {
        $('installButton').hidden = true;
        $('install-app-auth').hidden = true;
    });

    if ('serviceWorker' in navigator) {
        navigator.serviceWorker.register('mob-admin-sw.js').catch(function () {});
    }

    document.addEventListener('visibilitychange', function () {
        if (!document.hidden) {
            if (!authStateObserved) {
                observeAuthState();
            }
        }
    });
}());
