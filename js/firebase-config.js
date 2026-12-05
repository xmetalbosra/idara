var firebaseConfig = {
    apiKey: "AIzaSyCMMPXFPgX2jQRUUFoc085f9WCdBQSyXLI",
    authDomain: "sall-8001c.firebaseapp.com",
    projectId: "sall-8001c",
    storageBucket: "sall-8001c.firebasestorage.app",
    messagingSenderId: "684674907008",
    appId: "1:684674907008:web:6f02b81b8a442c49ed5f65"
};

var firebaseAppName = 'sall-8001c';
var firebaseAppInstance = null;
var firebaseAuthInstance = null;
var firebaseDbInstance = null;
var firebaseAuthPersistenceReady = Promise.resolve();
var firebaseDbPersistenceReady = Promise.resolve(false);
var FIRESTORE_ONLINE_WRITE_POLICY_KEY = 'idaraFirestoreOnlineWritesV1:' + firebaseConfig.projectId;

try {
    if (window.firebase && window.firebase.initializeApp) {
        firebaseAppInstance = window.firebase.apps.find(function (app) { return app.name === firebaseAppName; }) ||
            window.firebase.initializeApp(firebaseConfig, firebaseAppName);
        firebaseAuthInstance = firebaseAppInstance.auth();
        if (firebaseAuthInstance && firebaseAuthInstance.setPersistence && window.firebase.auth.Auth.Persistence.LOCAL) {
            firebaseAuthPersistenceReady = firebaseAuthInstance.setPersistence(window.firebase.auth.Auth.Persistence.LOCAL).catch(function(error) {
                console.warn('Firebase Auth local persistence could not be enabled.', error);
            });
        }
    } else {
        console.warn('Firebase compat SDK not loaded; please ensure the compat scripts are included in index.html');
    }
} catch (error) {
    console.error('Firebase initialization error:', error);
}

function getFirebaseDb() {
    if (firebaseDbInstance) return firebaseDbInstance;
    if (!firebaseAppInstance || !firebaseAppInstance.firestore) {
        throw new Error('خدمة Firestore غير متاحة.');
    }
    firebaseDbInstance = firebaseAppInstance.firestore();
    firebaseDbPersistenceReady = (async function () {
        var migrationComplete = false;
        try {
            migrationComplete = localStorage.getItem(FIRESTORE_ONLINE_WRITE_POLICY_KEY) === '1';
        } catch (error) {
            console.error('Unable to read the Firestore write-policy migration state.', error);
            var storageStateError = new Error('تعذر التحقق من إعدادات التخزين المحلي.');
            storageStateError.code = 'local/storage-unavailable';
            throw storageStateError;
        }
        if (!migrationComplete) {
            if (typeof firebaseDbInstance.clearPersistence !== 'function') {
                var unsupportedPersistenceError = new Error('لا يدعم هذا المتصفح تنظيف طابور الكتابات القديم؛ استخدم متصفحًا حديثًا.');
                unsupportedPersistenceError.code = 'local/persistence-unsupported';
                throw unsupportedPersistenceError;
            }
            try {
                await firebaseDbInstance.clearPersistence();
                localStorage.setItem(FIRESTORE_ONLINE_WRITE_POLICY_KEY, '1');
            } catch (error) {
                console.error('Unable to clear legacy Firestore writes:', error);
                var migrationError = new Error('أغلق جميع نوافذ التطبيق ثم أعد فتحه لإكمال إعداد التخزين الآمن.');
                migrationError.code = 'local/legacy-cache-cleanup-failed';
                throw migrationError;
            }
        }
        if (typeof firebaseDbInstance.enablePersistence !== 'function') return false;
        try {
            await firebaseDbInstance.enablePersistence({ synchronizeTabs: true });
            return true;
        } catch (error) {
            console.warn('Firestore persistent cache is unavailable; the app-local snapshot remains available.', error);
            return false;
        }
    }()).catch(function (error) {
        return { error: error };
    });
    window.firebaseDb = firebaseDbInstance;
    return firebaseDbInstance;
}

window.firebaseApp = firebaseAppInstance;
window.firebaseProjectId = firebaseConfig.projectId;
window.firebaseAuth = firebaseAuthInstance;
window.firebaseDb = firebaseDbInstance;
window.firebaseDbPersistenceReady = firebaseDbPersistenceReady;
window.getFirebaseDb = getFirebaseDb;
window.firebaseAdminUid = 'Bflk7ZD8nfWMuIIKGK3FkCVXzHX2';
if (firebaseAppInstance && firebaseAppInstance.firestore) getFirebaseDb();
window.firebaseDbPersistenceReady = firebaseDbPersistenceReady;
