import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { deleteApp, initializeApp } from 'firebase/app';
import {
    connectAuthEmulator,
    createUserWithEmailAndPassword,
    GoogleAuthProvider,
    inMemoryPersistence,
    initializeAuth,
    signInAnonymously,
    signInWithCredential,
    signInWithEmailAndPassword,
    signOut
} from 'firebase/auth';
import {
    assertFails,
    assertSucceeds,
    initializeTestEnvironment
} from '@firebase/rules-unit-testing';
import {
    Timestamp,
    collection,
    connectFirestoreEmulator,
    deleteDoc,
    doc,
    getDoc,
    getDocs,
    getFirestore,
    limit,
    orderBy,
    query,
    runTransaction,
    serverTimestamp,
    setDoc,
    updateDoc
} from 'firebase/firestore';
import backup from '../js/user-backup-helpers.js';

const projectId = 'demo-idara-purchase-backup-tests';
const authEmulatorPort = 19099;
const firestoreEmulatorPort = 18080;
const storageEmulatorPort = 19199;
const adminUid = 'BTuawNTXPaZrbSgFt9CswCgLgV92';
const rulesPath = fileURLToPath(new URL('../firestore.rules', import.meta.url));
const storageRulesPath = fileURLToPath(new URL('../storage.rules', import.meta.url));
let testEnv;

function randomCode() {
    const letter = String.fromCharCode(65 + randomBytes(1)[0] % 26);
    const digits = String(randomBytes(4).readUInt32BE(0) % 1_000_000).padStart(6, '0');
    return `${letter}${digits}`;
}

function legacyCode() {
    return `INV-${randomBytes(18).toString('hex').toUpperCase()}`;
}

function userContext(uid) {
    return testEnv.authenticatedContext(uid, { email: `${uid}@example.test` });
}

async function withAuthClient(callback) {
    const app = initializeApp({
        apiKey: 'demo-api-key',
        authDomain: `${projectId}.firebaseapp.com`,
        projectId,
        appId: '1:000000000000:web:0000000000000000'
    }, `security-test-${randomBytes(8).toString('hex')}`);
    const auth = initializeAuth(app, { persistence: inMemoryPersistence });
    connectAuthEmulator(auth, `http://127.0.0.1:${authEmulatorPort}`, { disableWarnings: true });
    const db = getFirestore(app);
    connectFirestoreEmulator(db, '127.0.0.1', firestoreEmulatorPort);
    try {
        await callback({ auth, db });
    } finally {
        if (auth.currentUser) await signOut(auth);
        await deleteApp(app);
    }
}

async function seedInvitation(code, expiresAt) {
    await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'invitation_codes', code), {
            status: 'valid',
            createdAt: Timestamp.now(),
            createdByUid: adminUid,
            expiresAt: expiresAt === undefined ? null : expiresAt
        });
    });
}

async function createPendingAccount(db, uid, email = `${uid}@example.test`) {
    await setDoc(doc(db, 'account_access', uid), {
        uid,
        email,
        status: 'pending',
        role: 'user',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
    });
}

async function redeemInvitation(db, uid, email, code) {
    const invitationRef = doc(db, 'invitation_codes', code);
    const accessRef = doc(db, 'account_access', uid);
    return runTransaction(db, async (transaction) => {
        const accessSnapshot = await transaction.get(accessRef);
        if (accessSnapshot.exists() && accessSnapshot.data().status === 'approved') return;
        if (accessSnapshot.exists() && accessSnapshot.data().status === 'revoked') {
            throw new Error('Account access was revoked.');
        }

        const invitationSnapshot = await transaction.get(invitationRef);
        if (!invitationSnapshot.exists() || invitationSnapshot.data().status !== 'valid') {
            throw new Error('Invitation is unavailable.');
        }
        transaction.update(invitationRef, {
            status: 'used',
            usedByUid: uid,
            usedByEmail: email,
            usedAt: serverTimestamp()
        });
        transaction.set(accessRef, {
            uid,
            email,
            status: 'approved',
            role: 'user',
            invitationCodeId: code,
            createdAt: accessSnapshot.exists() && accessSnapshot.data().createdAt
                ? accessSnapshot.data().createdAt
                : serverTimestamp(),
            approvedAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
    });
}

before(async () => {
    const [firestoreRules, storageRules] = await Promise.all([
        readFile(rulesPath, 'utf8'),
        readFile(storageRulesPath, 'utf8')
    ]);
    testEnv = await initializeTestEnvironment({
        projectId,
        firestore: {
            host: '127.0.0.1',
            port: firestoreEmulatorPort,
            rules: firestoreRules
        },
        storage: {
            host: '127.0.0.1',
            port: storageEmulatorPort,
            rules: storageRules
        }
    });
});

beforeEach(async () => {
    await Promise.all([testEnv.clearFirestore(), testEnv.clearStorage()]);
});

after(async () => {
    if (testEnv) await testEnv.cleanup();
});

test('purchase-order backups restore records and a monotonic counter without changing other collections', async () => {
    const uid = `backup-user-${randomBytes(8).toString('hex')}`;
    const otherUid = `backup-other-${randomBytes(8).toString('hex')}`;
    await testEnv.withSecurityRulesDisabled(async (context) => {
        await Promise.all([uid, otherUid].map((userId) => setDoc(
            doc(context.firestore(), 'account_access', userId),
            { uid: userId, status: 'approved' }
        )));
    });

    const db = userContext(uid).firestore();
    const otherDb = userContext(otherUid).firestore();
    const userReference = doc(db, 'users', uid);
    const purchaseOrderReference = (userId, id) => doc(db, 'users', userId, 'purchaseOrders', id);
    const orderData = {
        schemaVersion: 1,
        recordType: 'purchaseOrder',
        orderId: 'purchase-order-1',
        serialNumber: 8,
        orderNumber: 'طلبية شراء رقم 8',
        supplierName: 'مورد الاختبار',
        createdAt: Timestamp.fromDate(new Date('2026-12-01T10:00:00.000Z')),
        updatedAt: Timestamp.fromDate(new Date('2026-12-02T10:00:00.000Z')),
        createdByUid: uid,
        purchaseCurrencyMode: 'primary',
        exchangeRateAtCreation: 1,
        secondaryCurrencyNameAtCreation: '',
        status: 'draft',
        items: [{
            lineId: 'item-1',
            registered: true,
            productId: 'item-1',
            productName: 'منتج الاختبار',
            productCode: 'TEST-1',
            stockAtCreation: 12,
            quantity: 3.5,
            unitPrice: 2.75,
            unitPriceInput: 2.75,
            unitPriceExchangeRate: 1,
            priceCurrencyMode: 'primary',
            lineTotal: 9.625
        }],
        summary: { itemCount: 1, quantity: 3.5, knownTotal: 9.625, pricingComplete: true }
    };
    const counterData = {
        type: 'purchase-order-counter',
        source: 'mob-admin',
        purchaseOrderCounter: 8,
        legacyOrderCount: 0,
        updatedAt: Date.now()
    };

    await setDoc(doc(db, 'users', uid, 'items', 'item-1'), { name: 'منتج الاختبار', quantity: 12 });
    await setDoc(doc(db, 'users', uid, 'sales', 'sale-1'), { status: 'completed', timestamp: 1000 });
    await setDoc(doc(db, 'users', uid, 'purchaseInvoices', 'invoice-1'), {
        recordType: 'summary',
        totalPurchaseAmount: 50
    });
    await setDoc(purchaseOrderReference(uid, 'purchase-order-1'), orderData);
    await setDoc(purchaseOrderReference(uid, backup.purchaseOrderCounterDocumentId), counterData);
    await setDoc(doc(otherDb, 'users', otherUid, 'purchaseOrders', 'purchase-order-1'), {
        recordType: 'purchaseOrder',
        serialNumber: 21,
        orderNumber: 'طلبية حساب آخر',
        items: [{ productName: 'بيانات منفصلة', quantity: 99 }]
    });
    await setDoc(doc(otherDb, 'users', otherUid, 'purchaseOrders', backup.purchaseOrderCounterDocumentId), {
        type: 'purchase-order-counter',
        purchaseOrderCounter: 21,
        legacyOrderCount: 0
    });

    const collections = {};
    for (const name of backup.collections) {
        const snapshot = await getDocs(collection(db, 'users', uid, name));
        collections[name] = await Promise.all(snapshot.docs.map(async (document) => ({
            id: document.id,
            data: await backup.encodeValue(document.data(), { Timestamp })
        })));
    }
    const payload = {
        format: backup.format,
        version: backup.version,
        exportedAt: new Date().toISOString(),
        sourceUid: uid,
        sourceAccountType: 'registered',
        profile: {},
        collections,
        balanceVerificationDetails: []
    };
    const summary = backup.validatePayload(payload);
    assert.deepEqual(
        collections.purchaseOrders.map((document) => document.id).sort(),
        [backup.purchaseOrderCounterDocumentId, 'purchase-order-1'].sort()
    );
    assert.equal(summary.counts.purchaseOrders, 2);
    assert.equal(summary.visibleCounts.purchaseOrders, 1);
    assert.deepEqual(
        collections.purchaseOrders.find((document) => document.id === 'purchase-order-1').data,
        await backup.encodeValue(orderData, { Timestamp })
    );
    assert.deepEqual(
        collections.purchaseOrders.find((document) => document.id === backup.purchaseOrderCounterDocumentId).data,
        counterData
    );

    const unaffectedNames = ['items', 'sales', 'purchaseInvoices'];
    const readEncodedCollection = async (database, userId, name) => {
        const snapshot = await getDocs(collection(database, 'users', userId, name));
        return Promise.all(snapshot.docs.map(async (document) => ({
            id: document.id,
            data: await backup.encodeValue(document.data(), { Timestamp })
        })));
    };
    const unaffectedBeforeRestore = {};
    for (const name of unaffectedNames) {
        unaffectedBeforeRestore[name] = await readEncodedCollection(db, uid, name);
    }

    const restoreCounter = async () => {
        const purchaseOrders = payload.collections.purchaseOrders;
        const sourceCounter = purchaseOrders.find((document) => (
            document.id === backup.purchaseOrderCounterDocumentId
        ));
        const importedCounter = sourceCounter
            ? await backup.decodeValue(sourceCounter.data, { Timestamp })
            : {};
        const counterReference = purchaseOrderReference(uid, backup.purchaseOrderCounterDocumentId);
        const highestSerialQuery = query(
            collection(db, 'users', uid, 'purchaseOrders'),
            orderBy('serialNumber', 'desc'),
            limit(1)
        );
        const highestSerial = await getDocs(highestSerialQuery);
        const existingMaxSerial = highestSerial.docs.reduce((maximum, document) => {
            const serialNumber = Number(document.data().serialNumber);
            return Number.isSafeInteger(serialNumber) && serialNumber > 0
                ? Math.max(maximum, serialNumber)
                : maximum;
        }, 0);
        await runTransaction(db, async (transaction) => {
            const existingCounter = await transaction.get(counterReference);
            const mergedCounter = backup.mergePurchaseOrderCounter(
                existingCounter.exists() ? existingCounter.data() : {},
                importedCounter,
                existingMaxSerial,
                purchaseOrders
            );
            if (mergedCounter) transaction.set(counterReference, mergedCounter, { merge: true });
        });
    };
    const restoreCollections = async () => {
        await restoreCounter();
        for (const name of backup.collections) {
            for (const document of payload.collections[name]) {
                if (name === 'purchaseOrders' &&
                    document.id === backup.purchaseOrderCounterDocumentId) continue;
                await setDoc(
                    doc(db, 'users', uid, name, document.id),
                    await backup.decodeValue(document.data, { Timestamp })
                );
            }
        }
    };

    await restoreCollections();
    const newOrderReference = purchaseOrderReference(uid, 'purchase-order-after-restore');
    const nextSerial = await runTransaction(db, async (transaction) => {
        const counterReference = purchaseOrderReference(uid, backup.purchaseOrderCounterDocumentId);
        const snapshot = await transaction.get(counterReference);
        const serialNumber = snapshot.data().purchaseOrderCounter + 1;
        transaction.set(counterReference, {
            purchaseOrderCounter: serialNumber,
            updatedAt: Date.now()
        }, { merge: true });
        transaction.set(newOrderReference, {
            recordType: 'purchaseOrder',
            serialNumber,
            orderNumber: `طلبية شراء رقم ${serialNumber}`,
            items: []
        });
        return serialNumber;
    });
    assert.equal(nextSerial, 9);

    await restoreCollections();
    const restoredOrders = await getDocs(collection(db, 'users', uid, 'purchaseOrders'));
    const restoredOrderData = restoredOrders.docs
        .filter((document) => document.id !== backup.purchaseOrderCounterDocumentId)
        .map((document) => document.data());
    assert.equal(restoredOrders.size, 3);
    assert.deepEqual(
        restoredOrderData.map((document) => document.serialNumber).sort((left, right) => left - right),
        [8, 9]
    );
    assert.equal(
        (await getDoc(purchaseOrderReference(uid, backup.purchaseOrderCounterDocumentId)))
            .data().purchaseOrderCounter,
        9
    );
    assert.deepEqual(
        await backup.encodeValue(
            (await getDoc(purchaseOrderReference(uid, 'purchase-order-1'))).data(),
            { Timestamp }
        ),
        collections.purchaseOrders.find((document) => document.id === 'purchase-order-1').data
    );
    for (const name of unaffectedNames) {
        assert.deepEqual(await readEncodedCollection(db, uid, name), unaffectedBeforeRestore[name]);
    }
    assert.equal(
        (await getDoc(doc(otherDb, 'users', otherUid, 'purchaseOrders', 'purchase-order-1')))
            .data().orderNumber,
        'طلبية حساب آخر'
    );
    assert.equal(
        (await getDoc(doc(otherDb, 'users', otherUid, 'purchaseOrders', backup.purchaseOrderCounterDocumentId)))
            .data().purchaseOrderCounter,
        21
    );
});

test('only the configured administrator can create, list, revoke, and delete unused invitations', async () => {
    const code = randomCode();
    const adminDb = userContext(adminUid).firestore();
    const otherDb = userContext('regular-user').firestore();
    const invitationRef = doc(adminDb, 'invitation_codes', code);

    await assertSucceeds(setDoc(invitationRef, {
        status: 'valid',
        createdAt: serverTimestamp(),
        createdByUid: adminUid,
        expiresAt: null
    }));
    await assertSucceeds(getDocs(collection(adminDb, 'invitation_codes')));
    await assertFails(getDocs(collection(otherDb, 'invitation_codes')));
    await assertFails(setDoc(doc(otherDb, 'invitation_codes', randomCode()), {
        status: 'valid',
        createdAt: serverTimestamp(),
        createdByUid: 'regular-user',
        expiresAt: null
    }));
    const guardedCode = randomCode();
    await assertSucceeds(setDoc(doc(adminDb, 'invitation_codes', guardedCode), {
        status: 'valid',
        createdAt: serverTimestamp(),
        createdByUid: adminUid,
        expiresAt: null
    }));
    await assertFails(updateDoc(doc(otherDb, 'invitation_codes', guardedCode), {
        status: 'revoked',
        revokedByUid: 'regular-user',
        revokedAt: serverTimestamp()
    }));

    await assertSucceeds(updateDoc(invitationRef, {
        status: 'revoked',
        revokedByUid: adminUid,
        revokedAt: serverTimestamp()
    }));
    await assertSucceeds(deleteDoc(invitationRef));
});

test('only the administrator can revoke and reactivate another approved account', async () => {
    const targetUid = 'account-revocation-target';
    const accountRef = doc(userContext(adminUid).firestore(), 'account_access', targetUid);
    const ownerRef = doc(userContext(targetUid).firestore(), 'account_access', targetUid);
    const otherRef = doc(userContext('unrelated-user').firestore(), 'account_access', targetUid);
    const adminSelfRef = doc(userContext(adminUid).firestore(), 'account_access', adminUid);

    await testEnv.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore();
        await Promise.all([
            setDoc(doc(db, 'account_access', targetUid), {
                uid: targetUid,
                email: `${targetUid}@example.test`,
                status: 'approved',
                role: 'user',
                createdAt: Timestamp.now(),
                approvedAt: Timestamp.now()
            }),
            setDoc(doc(db, 'account_access', adminUid), {
                uid: adminUid,
                email: 'admin@example.test',
                status: 'approved',
                role: 'admin'
            })
        ]);
    });

    const revokeUpdate = {
        status: 'revoked',
        revokedByUid: adminUid,
        revokedAt: serverTimestamp()
    };
    await assertFails(updateDoc(ownerRef, revokeUpdate));
    await assertFails(updateDoc(otherRef, revokeUpdate));
    await assertFails(updateDoc(adminSelfRef, revokeUpdate));
    await assertFails(updateDoc(accountRef, {
        ...revokeUpdate,
        email: 'changed@example.test'
    }));
    await assertSucceeds(updateDoc(accountRef, revokeUpdate));
    assert.equal((await getDoc(accountRef)).data().status, 'revoked');

    await assertFails(updateDoc(ownerRef, {
        status: 'approved',
        reactivatedByUid: targetUid,
        reactivatedAt: serverTimestamp()
    }));
    await assertSucceeds(updateDoc(accountRef, {
        status: 'approved',
        reactivatedByUid: adminUid,
        reactivatedAt: serverTimestamp()
    }));
    assert.equal((await getDoc(accountRef)).data().status, 'approved');
});

test('an unapproved account cannot read or write application data or approve itself', async () => {
    const uid = 'pending-user';
    const db = userContext(uid).firestore();
    const code = randomCode();

    await assertSucceeds(createPendingAccount(db, uid));
    await testEnv.withSecurityRulesDisabled(async (context) => {
        const adminDb = context.firestore();
        await Promise.all([
            setDoc(doc(adminDb, 'users', uid), { displayName: 'Private profile' }),
            setDoc(doc(adminDb, 'users', uid, 'sales', 'private-sale'), { total: 100 })
        ]);
    });
    await assertFails(getDoc(doc(db, 'users', uid)));
    await assertFails(updateDoc(doc(db, 'users', uid), { displayName: 'Changed by pending user' }));
    await assertFails(getDoc(doc(db, 'users', uid, 'sales', 'private-sale')));
    await assertFails(updateDoc(doc(db, 'users', uid, 'sales', 'private-sale'), { total: 1 }));
    await assertFails(setDoc(doc(db, 'users', uid, 'purchaseInvoices', 'private-invoice'), { recordType: 'summary' }));
    await assertFails(setDoc(doc(db, 'users', uid, 'purchaseOrders', 'private-order'), { recordType: 'purchaseOrder' }));
    await assertFails(updateDoc(doc(db, 'account_access', uid), {
        uid,
        email: `${uid}@example.test`,
        status: 'approved',
        role: 'user',
        invitationCodeId: code,
        approvedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
    }));

    const adminDb = userContext(adminUid).firestore();
    await assertSucceeds(setDoc(doc(adminDb, 'users', adminUid), { displayName: 'Administrator' }));
});

test('a new account can create its pending access record in a server transaction', async () => {
    const uid = 'pending-transaction-user';
    const db = userContext(uid).firestore();
    const accountRef = doc(db, 'account_access', uid);

    await assertSucceeds(runTransaction(db, async (transaction) => {
        const accountSnapshot = await transaction.get(accountRef);
        assert.equal(accountSnapshot.exists(), false);
        transaction.set(accountRef, {
            uid,
            email: `${uid}@example.test`,
            status: 'pending',
            role: 'user',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        });
    }));

    const account = (await getDoc(accountRef)).data();
    assert.equal(account.status, 'pending');
    assert.ok(account.createdAt instanceof Timestamp);
    assert.ok(account.updatedAt instanceof Timestamp);
});

test('a pending account can only create and update its own limited profile', async () => {
    const uid = 'pending-profile-user';
    const email = `${uid}@example.test`;
    const db = userContext(uid).firestore();
    const profileRef = doc(db, 'users', uid);

    await assertSucceeds(createPendingAccount(db, uid, email));
    const profile = {
        uid,
        email,
        displayName: 'Pending User',
        phoneNumber: '+963900000000',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
    };

    await assertFails(runTransaction(db, async (transaction) => {
        await transaction.get(profileRef);
        transaction.set(profileRef, { ...profile, role: 'admin' });
    }));
    await assertSucceeds(runTransaction(db, async (transaction) => {
        const profileSnapshot = await transaction.get(profileRef);
        assert.equal(profileSnapshot.exists(), false);
        transaction.set(profileRef, profile);
    }));
    await assertSucceeds(getDoc(profileRef));
    await assertSucceeds(updateDoc(profileRef, {
        displayName: 'Updated Pending User',
        phoneNumber: '+963911111111',
        updatedAt: serverTimestamp()
    }));
    await assertFails(updateDoc(profileRef, {
        role: 'admin',
        updatedAt: serverTimestamp()
    }));
    await assertFails(getDoc(doc(userContext('unrelated-user').firestore(), 'users', uid)));
});

test('a valid invitation atomically consumes the code and approves its owner', async () => {
    const uid = 'approved-user';
    const email = `${uid}@example.test`;
    const code = randomCode();
    const db = userContext(uid).firestore();
    await createPendingAccount(db, uid);
    await seedInvitation(code);
    const registrationTimestamp = (await getDoc(doc(db, 'account_access', uid))).data().createdAt;

    await assertSucceeds(redeemInvitation(db, uid, email, code));
    const access = await assertSucceeds(getDoc(doc(db, 'account_access', uid)));
    assert.equal(access.data().status, 'approved');
    assert.equal(access.data().createdAt.toMillis(), registrationTimestamp.toMillis());
    assert.equal(access.data().invitationCodeId, code);
    let invitation;
    await testEnv.withSecurityRulesDisabled(async (context) => {
        invitation = await getDoc(doc(context.firestore(), 'invitation_codes', code));
    });
    assert.ok(invitation.exists());
    assert.equal(invitation.data().status, 'used');
    assert.equal(invitation.data().usedByUid, uid);
    assert.equal(invitation.data().usedByEmail, email);
    await assertSucceeds(setDoc(doc(db, 'users', uid), { displayName: 'Approved' }));
    await assertSucceeds(setDoc(doc(db, 'users', uid, 'items', 'item-1'), { name: 'Approved item' }));
    await assertSucceeds(setDoc(doc(db, 'users', uid, 'sales', 'sale-1'), { totalAmount: 10 }));
    await assertSucceeds(setDoc(doc(db, 'users', uid, 'categories', 'category-1'), { name: 'Approved category' }));
    await assertSucceeds(setDoc(doc(db, 'users', uid, 'settings', 'preferences'), { theme: 'dark' }));
    await assertSucceeds(setDoc(doc(db, 'users', uid, 'stats', 'daily'), { saleCount: 1 }));
    await assertSucceeds(setDoc(doc(db, 'users', uid, 'activityLog', 'operation-1'), { recordType: 'summary' }));
    await assertSucceeds(setDoc(doc(db, 'users', uid, 'purchaseInvoices', 'invoice-1'), { recordType: 'summary' }));
    await assertSucceeds(setDoc(doc(db, 'users', uid, 'purchaseOrders', 'order-1'), {
        recordType: 'purchaseOrder',
        orderNumber: 'PO-order-1',
        items: []
    }));
    await assertSucceeds(setDoc(doc(db, 'users', uid, 'balanceVerifications', 'check-1'), { status: 'matched' }));
    await assertSucceeds(setDoc(
        doc(db, 'users', uid, 'balanceVerifications', 'check-1', 'details', 'entry'),
        { difference: 0 }
    ));

    const otherUid = 'approved-other-user';
    await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'account_access', otherUid), {
            uid: otherUid,
            email: `${otherUid}@example.test`,
            status: 'approved',
            role: 'user',
            createdAt: Timestamp.now(),
            approvedAt: Timestamp.now(),
            updatedAt: Timestamp.now()
        });
    });
    const otherDb = userContext(otherUid).firestore();
    await assertFails(getDoc(doc(otherDb, 'users', uid, 'purchaseOrders', 'order-1')));
    await assertFails(setDoc(doc(otherDb, 'users', uid, 'purchaseOrders', 'order-2'), {
        recordType: 'purchaseOrder'
    }));
});

test('direct invitation redemption assigns a registration timestamp', async () => {
    const uid = 'direct-approval-user';
    const email = `${uid}@example.test`;
    const code = randomCode();
    const db = userContext(uid).firestore();
    await seedInvitation(code);

    await assertSucceeds(redeemInvitation(db, uid, email, code));
    const access = await assertSucceeds(getDoc(doc(db, 'account_access', uid)));
    assert.equal(access.data().status, 'approved');
    assert.equal(access.data().createdAt.toMillis(), access.data().approvedAt.toMillis());
});

test('only the administrator can configure a user Cloudinary account', async () => {
    const uid = 'cloudinary-target';
    await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'account_access', uid), { status: 'approved' });
    });

    const adminDb = userContext(adminUid).firestore();
    const ownerDb = userContext(uid).firestore();
    const otherDb = userContext('other-user').firestore();
    const settingsPath = ['users', uid, 'settings', 'cloudinary'];
    const adminSettingsRef = doc(adminDb, ...settingsPath);
    const ownerSettingsRef = doc(ownerDb, ...settingsPath);

    await assertSucceeds(setDoc(adminSettingsRef, {
        enabled: true,
        cloudName: 'sample-cloud',
        uploadPreset: 'unsigned_preset',
        updatedAt: serverTimestamp()
    }));
    const adminSettings = await assertSucceeds(getDoc(adminSettingsRef));
    assert.equal(adminSettings.data().enabled, true);
    const ownerSettings = await assertSucceeds(getDoc(ownerSettingsRef));
    assert.equal(ownerSettings.data().enabled, true);
    await assertFails(setDoc(ownerSettingsRef, {
        enabled: false,
        cloudName: 'sample-cloud',
        uploadPreset: 'unsigned_preset',
        updatedAt: serverTimestamp()
    }));
    await assertFails(getDoc(doc(otherDb, ...settingsPath)));
    await assertFails(setDoc(adminSettingsRef, {
        enabled: true,
        cloudName: 'invalid/cloud',
        uploadPreset: 'unsigned_preset',
        updatedAt: serverTimestamp()
    }));
    await assertSucceeds(setDoc(adminSettingsRef, {
        enabled: false,
        cloudName: '',
        uploadPreset: '',
        updatedAt: serverTimestamp()
    }));
});

test('approved accounts can read the global Cloudinary settings but only the administrator can change them', async () => {
    const uid = 'global-cloudinary-approved';
    await testEnv.withSecurityRulesDisabled(async (context) => {
        await setDoc(doc(context.firestore(), 'account_access', uid), { status: 'approved' });
    });

    const adminDb = userContext(adminUid).firestore();
    const ownerDb = userContext(uid).firestore();
    const pendingDb = userContext('global-cloudinary-pending').firestore();
    const settingsRef = doc(adminDb, 'system_settings', 'cloudinary');
    const ownerSettingsRef = doc(ownerDb, 'system_settings', 'cloudinary');

    await assertSucceeds(setDoc(settingsRef, {
        enabled: true,
        cloudName: 'shared-cloud',
        uploadPreset: 'shared_unsigned',
        updatedAt: serverTimestamp()
    }));
    const settings = await assertSucceeds(getDoc(ownerSettingsRef));
    assert.equal(settings.data().cloudName, 'shared-cloud');
    await assertFails(getDoc(doc(pendingDb, 'system_settings', 'cloudinary')));
    await assertFails(setDoc(ownerSettingsRef, {
        enabled: false,
        cloudName: '',
        uploadPreset: '',
        updatedAt: serverTimestamp()
    }));
    await assertFails(setDoc(settingsRef, {
        enabled: true,
        cloudName: 'invalid/cloud',
        uploadPreset: 'shared_unsigned',
        updatedAt: serverTimestamp()
    }));
});

test('only the administrator can list accounts and read another user profile', async () => {
    const uid = 'user-management-target';
    await testEnv.withSecurityRulesDisabled(async (context) => {
        const db = context.firestore();
        await setDoc(doc(db, 'account_access', uid), {
            uid,
            email: `${uid}@example.test`,
            status: 'approved'
        });
        await setDoc(doc(db, 'users', uid), {
            uid,
            email: `${uid}@example.test`,
            displayName: 'Target User',
            createdAt: serverTimestamp()
        });
    });

    const adminDb = userContext(adminUid).firestore();
    const ownerDb = userContext(uid).firestore();
    const otherDb = userContext('unrelated-user').firestore();
    const adminAccountList = await assertSucceeds(getDocs(collection(adminDb, 'account_access')));
    assert.ok(adminAccountList.docs.some((account) => account.id === uid));
    const adminProfile = await assertSucceeds(getDoc(doc(adminDb, 'users', uid)));
    assert.equal(adminProfile.data().displayName, 'Target User');
    await assertSucceeds(getDoc(doc(ownerDb, 'users', uid)));
    await assertFails(getDoc(doc(otherDb, 'users', uid)));
    await assertFails(getDocs(collection(ownerDb, 'account_access')));
    await assertFails(getDocs(collection(otherDb, 'account_access')));
    await assertFails(getDocs(collection(adminDb, 'users', uid, 'items')));
});

test('a redeemed invitation records only the authenticated email', async () => {
    const uid = 'email-bound-user';
    const email = `${uid}@example.test`;
    const code = randomCode();
    const db = userContext(uid).firestore();
    await createPendingAccount(db, uid);
    await seedInvitation(code);

    await assertFails(redeemInvitation(db, uid, 'someone-else@example.test', code));
    await assertSucceeds(redeemInvitation(db, uid, email, code));
    let invitation;
    await testEnv.withSecurityRulesDisabled(async (context) => {
        invitation = await getDoc(doc(context.firestore(), 'invitation_codes', code));
    });
    assert.equal(invitation.data().usedByEmail, email);
});

test('existing long-format invitations remain redeemable', async () => {
    const uid = 'legacy-invite-user';
    const email = `${uid}@example.test`;
    const code = legacyCode();
    const db = userContext(uid).firestore();
    await createPendingAccount(db, uid);
    await seedInvitation(code);

    await assertSucceeds(redeemInvitation(db, uid, email, code));
    const access = await assertSucceeds(getDoc(doc(db, 'account_access', uid)));
    assert.equal(access.data().invitationCodeId, code);
});

test('invalid and expired invitations are rejected by the rules', async () => {
    const uid = 'invalid-user';
    const db = userContext(uid).firestore();
    await createPendingAccount(db, uid);

    await assertFails(redeemInvitation(db, uid, `${uid}@example.test`, 'INV-INVALID'));
    await assertFails(redeemInvitation(db, uid, `${uid}@example.test`, 'AB123456'));
    await assertFails(redeemInvitation(
        db,
        uid,
        `${uid}@example.test`,
        randomCode()
    ));

    const expiredCode = randomCode();
    await seedInvitation(expiredCode, Timestamp.fromMillis(Date.now() - 60_000));
    await assertFails(redeemInvitation(db, uid, `${uid}@example.test`, expiredCode));
});

test('a code cannot be redeemed twice or by two accounts concurrently', async () => {
    const code = randomCode();
    const firstUid = 'first-racer';
    const secondUid = 'second-racer';
    await Promise.all([
        createPendingAccount(userContext(firstUid).firestore(), firstUid),
        createPendingAccount(userContext(secondUid).firestore(), secondUid)
    ]);
    await seedInvitation(code);

    const results = await Promise.allSettled([
        redeemInvitation(userContext(firstUid).firestore(), firstUid, `${firstUid}@example.test`, code),
        redeemInvitation(userContext(secondUid).firestore(), secondUid, `${secondUid}@example.test`, code)
    ]);
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(results.filter((result) => result.status === 'rejected').length, 1);

    const firstAccess = await getDoc(doc(userContext(firstUid).firestore(), 'account_access', firstUid));
    const secondAccess = await getDoc(doc(userContext(secondUid).firestore(), 'account_access', secondUid));
    const firstApproved = firstAccess.data().status === 'approved';
    const secondApproved = secondAccess.data().status === 'approved';
    assert.equal(Number(firstApproved) + Number(secondApproved), 1);

    const winnerUid = firstApproved ? firstUid : secondUid;
    const reuseUid = winnerUid === firstUid ? secondUid : firstUid;
    await assertFails(redeemInvitation(
        userContext(reuseUid).firestore(),
        reuseUid,
        `${reuseUid}@example.test`,
        code
    ));
});

test('Firebase Storage rejects uploads for authenticated users', async () => {
    const storage = userContext('storage-user').storage();
    const guestStorage = testEnv.authenticatedContext('storage-guest', {
        firebase: { sign_in_provider: 'anonymous' }
    }).storage();
    await assertFails(storage.ref('private/test.txt').put(new Uint8Array([1, 2, 3])));
    await assertFails(guestStorage.ref('guest/test.txt').put(new Uint8Array([1, 2, 3])));
});

test('email/password registration and sign-in stay pending until a valid invitation is redeemed', async () => {
    await withAuthClient(async ({ auth, db }) => {
        const email = `${randomBytes(8).toString('hex')}@example.test`;
        const password = 'Test-Password-21!';
        const created = await createUserWithEmailAndPassword(auth, email, password);
        assert.equal(created.user.email, email);
        assert.equal(created.user.providerData[0].providerId, 'password');

        await createPendingAccount(db, created.user.uid, email);
        const pending = await getDoc(doc(db, 'account_access', created.user.uid));
        assert.equal(pending.data().status, 'pending');
        const pendingProfile = await assertSucceeds(getDoc(doc(db, 'users', created.user.uid)));
        assert.equal(pendingProfile.exists(), false);

        await signOut(auth);
        const signedIn = await signInWithEmailAndPassword(auth, email, password);
        assert.equal(signedIn.user.uid, created.user.uid);
        assert.equal((await getDoc(doc(db, 'account_access', created.user.uid))).data().status, 'pending');

        const code = randomCode();
        await seedInvitation(code);
        await assertSucceeds(redeemInvitation(db, created.user.uid, email, code));
        await assertSucceeds(setDoc(doc(db, 'users', created.user.uid), { displayName: 'Email user' }));
    });
});

test('Google authentication creates a pending account that can be approved by invitation', async () => {
    await withAuthClient(async ({ auth, db }) => {
        const email = `${randomBytes(8).toString('hex')}@example.test`;
        const googleToken = JSON.stringify({
            sub: randomBytes(16).toString('hex'),
            email,
            email_verified: true
        });
        const credential = GoogleAuthProvider.credential(googleToken);
        const signedIn = await signInWithCredential(auth, credential);
        assert.equal(signedIn.user.email, email);
        assert.ok(signedIn.user.providerData.some((provider) => provider.providerId === 'google.com'));

        await createPendingAccount(db, signedIn.user.uid, email);
        const pendingProfile = await assertSucceeds(getDoc(doc(db, 'users', signedIn.user.uid)));
        assert.equal(pendingProfile.exists(), false);
        const code = randomCode();
        await seedInvitation(code);
        await assertSucceeds(redeemInvitation(db, signedIn.user.uid, email, code));
        await assertSucceeds(setDoc(doc(db, 'users', signedIn.user.uid), { displayName: 'Google user' }));
    });
});

test('anonymous guest accounts cannot access Firestore, including legacy guest records', async () => {
    await withAuthClient(async ({ auth, db }) => {
        const signedIn = await signInAnonymously(auth);
        const uid = signedIn.user.uid;
        const accountRef = doc(db, 'account_access', uid);
        const userRef = doc(db, 'users', uid);
        const itemRef = doc(db, 'users', uid, 'items', 'legacy-item');
        const saleRef = doc(db, 'users', uid, 'sales', 'legacy-sale');
        const categoryRef = doc(db, 'users', uid, 'categories', 'legacy-category');
        const activityRef = doc(db, 'users', uid, 'activityLog', 'legacy-operation');
        const verificationRef = doc(db, 'users', uid, 'balanceVerifications', 'legacy-check');
        const verificationDetailRef = doc(verificationRef, 'details', 'entry');

        await assertFails(getDoc(accountRef));
        await assertFails(setDoc(accountRef, {
            uid,
            email: '',
            status: 'approved',
            role: 'user',
            accountType: 'guest',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp()
        }));

        await testEnv.withSecurityRulesDisabled(async (context) => {
            const adminDb = context.firestore();
            await Promise.all([
                setDoc(doc(adminDb, 'account_access', uid), {
                    uid,
                    email: '',
                    status: 'approved',
                    role: 'user',
                    accountType: 'guest',
                    createdAt: Timestamp.now(),
                    updatedAt: Timestamp.now(),
                    quotaVersion: 1,
                    productCount: 10,
                    saleCount: 25,
                    categoryCount: 5,
                    balanceVerificationCount: 5
                }),
                setDoc(doc(adminDb, 'users', uid), { displayName: 'Legacy guest' }),
                setDoc(doc(adminDb, 'users', uid, 'items', 'legacy-item'), { name: 'Legacy item' }),
                setDoc(doc(adminDb, 'users', uid, 'sales', 'legacy-sale'), { totalAmount: 1 }),
                setDoc(doc(adminDb, 'users', uid, 'categories', 'legacy-category'), { name: 'Legacy category' }),
                setDoc(doc(adminDb, 'users', uid, 'activityLog', 'legacy-operation'), { recordType: 'summary' }),
                setDoc(doc(adminDb, 'users', uid, 'balanceVerifications', 'legacy-check'), { status: 'matched' }),
                setDoc(doc(adminDb, 'users', uid, 'balanceVerifications', 'legacy-check', 'details', 'entry'), {
                    difference: 0
                })
            ]);
        });

        await assertFails(getDoc(accountRef));
        await assertFails(updateDoc(accountRef, { updatedAt: serverTimestamp() }));
        await assertFails(getDoc(userRef));
        await assertFails(setDoc(userRef, { displayName: 'Changed guest' }));
        await assertFails(getDoc(itemRef));
        await assertFails(getDocs(collection(db, 'users', uid, 'items')));
        await assertFails(setDoc(doc(db, 'users', uid, 'items', 'new-item'), { name: 'New item' }));
        await assertFails(updateDoc(saleRef, { totalAmount: 2 }));
        await assertFails(deleteDoc(categoryRef));
        await assertFails(deleteDoc(activityRef));
        await assertFails(getDoc(verificationRef));
        await assertFails(getDoc(verificationDetailRef));

        const invitationCode = randomCode();
        await seedInvitation(invitationCode);
        await assertFails(getDoc(doc(db, 'invitation_codes', invitationCode)));
    });
});
