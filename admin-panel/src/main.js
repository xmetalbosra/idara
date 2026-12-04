import {
    GoogleAuthProvider,
    getRedirectResult,
    onAuthStateChanged,
    signInWithPopup,
    signInWithEmailAndPassword,
    signInWithRedirect,
    signOut
} from 'firebase/auth';
import {
    Timestamp,
    collection,
    deleteDoc,
    doc,
    documentId,
    getDoc,
    getDocs,
    limit,
    orderBy,
    query,
    runTransaction,
    serverTimestamp,
    setDoc,
    startAfter
} from 'firebase/firestore';
import { adminUid, auth, db } from './firebase.js';
import { createInvitationCode } from './invitation-code.js';
import './style.css';

const $ = (id) => document.getElementById(id);
const pageSize = 30;
let currentUser = null;
let currentCursor = null;
let nextCursor = null;
let cursorHistory = [];
let loading = false;
let authCheckVersion = 0;
let newlyCreatedCode = '';
let selectedCloudinaryTarget = null;
let cloudinaryDialogRequestVersion = 0;
let globalCloudinarySettingsLoaded = false;
let globalCloudinarySettingsLoading = false;
let userRecords = [];
let usersLoading = false;
let usersLoaded = false;

function setMessage(element, message, isError) {
    element.textContent = message || '';
    element.classList.toggle('is-error', Boolean(message && isError));
    element.classList.toggle('is-success', Boolean(message && !isError));
}

function validCloudinaryCredentials(cloudName, uploadPreset) {
    return /^[a-z0-9][a-z0-9-]*$/i.test(cloudName)
        && /^[a-z0-9_-]+$/i.test(uploadPreset);
}

function cloudinaryIsEnabled(settings) {
    if (typeof settings?.enabled === 'boolean') return settings.enabled;
    const cloudName = typeof settings?.cloudName === 'string' ? settings.cloudName.trim() : '';
    const uploadPreset = typeof settings?.uploadPreset === 'string' ? settings.uploadPreset.trim() : '';
    return validCloudinaryCredentials(cloudName, uploadPreset);
}

function timestampMillis(value) {
    if (!value) return 0;
    if (typeof value.toMillis === 'function') return value.toMillis();
    const millis = new Date(value).getTime();
    return Number.isFinite(millis) ? millis : 0;
}

function friendlyError(error) {
    if (error?.code === 'permission-denied') return 'لا يملك هذا الحساب صلاحية تنفيذ العملية.';
    if (error?.code === 'unauthenticated') return 'انتهت جلسة الدخول؛ سجّل الدخول مجددًا.';
    if (error?.code === 'not-found') return 'لم يتم العثور على رمز الدعوة.';
    if (error?.code === 'failed-precondition') return error.message || 'لا يمكن تنفيذ الإجراء على هذا الرمز.';
    console.error('Admin panel operation failed:', error);
    return 'تعذر إكمال العملية. تحقق من الاتصال وحاول مجددًا.';
}

function emailSignInError(error) {
    if (error?.code === 'auth/invalid-email') return 'صيغة البريد الإلكتروني غير صحيحة.';
    if (['auth/invalid-credential', 'auth/invalid-login-credentials', 'auth/user-not-found', 'auth/wrong-password'].includes(error?.code)) {
        return 'البريد الإلكتروني أو كلمة المرور غير صحيحة.';
    }
    if (error?.code === 'auth/too-many-requests') return 'محاولات كثيرة؛ انتظر قليلًا ثم حاول مجددًا.';
    if (error?.code === 'auth/operation-not-allowed') return 'تسجيل الدخول بالبريد وكلمة المرور غير مفعّل في Firebase.';
    return friendlyError(error);
}

function invitationStatus(data) {
    if (data.status === 'valid' && data.expiresAt && data.expiresAt.toMillis() <= Date.now()) {
        return 'expired';
    }
    return data.status;
}

function formatDate(value) {
    if (!value) return '—';
    const date = typeof value.toDate === 'function' ? value.toDate() : new Date(value);
    return new Intl.DateTimeFormat('ar', {
        dateStyle: 'medium',
        timeStyle: 'short'
    }).format(date);
}

function statusLabel(status) {
    const labels = {
        valid: 'صالح',
        used: 'مستخدم',
        expired: 'منتهي الصلاحية',
        revoked: 'مُبطل'
    };
    return labels[status] || 'غير معروف';
}

function makeCell(text, className, label) {
    const cell = document.createElement('td');
    if (className) cell.className = className;
    cell.textContent = text;
    if (label) cell.dataset.label = label;
    return cell;
}

function makeAction(label, action, id, className) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `button button-small ${className || ''}`;
    if (action === 'copy') {
        button.classList.add('button-icon');
        button.setAttribute('aria-label', `نسخ الرمز ${id}`);
        button.title = 'نسخ الرمز';
        const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        icon.setAttribute('viewBox', '0 0 24 24');
        icon.setAttribute('aria-hidden', 'true');
        icon.setAttribute('focusable', 'false');
        const back = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
        back.setAttribute('x', '8');
        back.setAttribute('y', '8');
        back.setAttribute('width', '13');
        back.setAttribute('height', '13');
        back.setAttribute('rx', '2');
        const front = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        front.setAttribute('d', 'M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3');
        icon.append(back, front);
        button.appendChild(icon);
    } else {
        button.textContent = label;
    }
    button.dataset.action = action;
    button.dataset.id = id;
    return button;
}

function renderCodes(invitations) {
    const body = $('codesBody');
    body.replaceChildren();
    $('emptyState').hidden = invitations.length > 0;

    invitations.forEach((invitation) => {
        const row = document.createElement('tr');
        const codeCell = document.createElement('td');
        codeCell.dataset.label = 'رمز الدعوة';
        const code = document.createElement('code');
        code.dir = 'ltr';
        code.textContent = invitation.id;
        const copyButton = makeAction('نسخ', 'copy', invitation.id);
        codeCell.append(code, copyButton);

        const statusCell = document.createElement('td');
        statusCell.dataset.label = 'الحالة';
        const badge = document.createElement('span');
        badge.className = `status-badge status-${invitation.status}`;
        badge.textContent = statusLabel(invitation.status);
        statusCell.appendChild(badge);

        const actions = document.createElement('td');
        actions.className = 'actions-cell';
        actions.dataset.label = 'الإجراءات';
        if (invitation.status === 'valid' || invitation.status === 'expired') {
            actions.appendChild(makeAction('إبطال', 'revoke', invitation.id, 'button-warning'));
        }
        if (invitation.status !== 'used') {
            actions.appendChild(makeAction('حذف', 'delete', invitation.id, 'button-danger'));
        }
        if (!actions.childElementCount) {
            const emptyActions = document.createElement('span');
            emptyActions.className = 'no-actions';
            emptyActions.textContent = '—';
            emptyActions.setAttribute('aria-label', 'لا توجد إجراءات');
            actions.appendChild(emptyActions);
        }

        const displayedEmail = invitation.usedByEmail || (invitation.usedByUid ? 'غير محفوظ (رمز قديم)' : '—');
        const userCell = makeCell('', 'user-cell', 'المستخدم');
        const userEmail = document.createElement('span');
        userEmail.className = 'user-email';
        userEmail.textContent = displayedEmail;
        if (invitation.usedByEmail) {
            userEmail.dir = 'ltr';
            userEmail.title = invitation.usedByEmail;
            userEmail.setAttribute('aria-label', `البريد الإلكتروني: ${invitation.usedByEmail}`);
        }
        userCell.appendChild(userEmail);

        row.append(
            codeCell,
            statusCell,
            makeCell(formatDate(invitation.createdAt), '', 'تاريخ الإنشاء'),
            makeCell(formatDate(invitation.expiresAt), '', 'ينتهي في'),
            makeCell(formatDate(invitation.usedAt), '', 'تاريخ الاستهلاك'),
            userCell,
            actions
        );
        body.appendChild(row);
    });
}

function userStatus(status) {
    const statuses = {
        approved: { label: 'مفعّل', className: 'user-status-active', filter: 'active' },
        pending: { label: 'بانتظار التفعيل', className: 'user-status-pending', filter: 'pending' },
        revoked: { label: 'موقوف', className: 'user-status-revoked', filter: 'revoked' }
    };
    return statuses[status] || { label: 'غير معروف', className: 'user-status-unknown', filter: 'pending' };
}

function renderUsers() {
    const body = $('usersBody');
    const searchText = $('userSearch').value.trim().toLocaleLowerCase();
    const statusFilter = $('userStatusFilter').value;
    const activeCount = userRecords.filter((user) => user.status === 'approved').length;
    const pendingCount = userRecords.filter((user) => user.status === 'pending').length;
    const cloudinaryCount = userRecords.filter((user) => cloudinaryIsEnabled(user.cloudinarySettings)).length;

    $('usersTotalStat').textContent = new Intl.NumberFormat('ar').format(userRecords.length);
    $('usersActiveStat').textContent = new Intl.NumberFormat('ar').format(activeCount);
    $('usersPendingStat').textContent = new Intl.NumberFormat('ar').format(pendingCount);
    $('usersCloudinaryStat').textContent = new Intl.NumberFormat('ar').format(cloudinaryCount);

    const filteredUsers = userRecords.filter((user) => {
        const status = userStatus(user.status);
        const profile = user.profile || {};
        const email = user.email || profile.email || '';
        const name = profile.displayName || user.displayName || '';
        const matchesSearch = !searchText
            || `${name} ${email} ${user.uid}`.toLocaleLowerCase().includes(searchText);
        return matchesSearch && (statusFilter === 'all' || status.filter === statusFilter);
    });

    body.replaceChildren();
    $('usersEmptyState').hidden = filteredUsers.length > 0;
    if (!filteredUsers.length) {
        $('usersEmptyState').textContent = userRecords.length
            ? 'لا توجد حسابات تطابق البحث أو التصفية المحددة.'
            : 'لا يوجد مستخدمون مسجلون حتى الآن.';
    }

    filteredUsers.forEach((user) => {
        const profile = user.profile || {};
        const email = user.email || profile.email || '';
        const name = profile.displayName || user.displayName || 'الاسم غير مسجل';
        const accountStatus = userStatus(user.status);
        const cloudinarySettings = user.cloudinarySettings;
        const cloudinaryEnabled = cloudinaryIsEnabled(cloudinarySettings);
        const cloudinaryLabel = cloudinarySettings
            ? (cloudinaryEnabled ? 'مفعّل' : 'معطّل')
            : 'غير مضبوط';
        const cloudinaryClass = cloudinarySettings
            ? (cloudinaryEnabled ? 'user-status-active' : 'user-status-disabled')
            : 'user-status-unknown';
        const row = document.createElement('tr');

        const nameCell = makeCell('', 'user-name-cell', 'اسم المستخدم');
        const nameContent = document.createElement('span');
        nameContent.className = 'user-name-content';
        const nameText = document.createElement('strong');
        nameText.textContent = name;
        const uidText = document.createElement('small');
        uidText.textContent = user.uid;
        uidText.dir = 'ltr';
        nameContent.append(nameText, uidText);
        nameCell.appendChild(nameContent);

        const emailCell = makeCell('', 'user-email-cell', 'البريد الإلكتروني');
        const emailText = document.createElement('span');
        emailText.textContent = email || '—';
        emailText.dir = 'ltr';
        emailCell.appendChild(emailText);

        const statusCell = makeCell('', 'user-status-cell', 'حالة الحساب');
        const statusBadge = document.createElement('span');
        statusBadge.className = `user-status-badge ${accountStatus.className}`;
        statusBadge.textContent = accountStatus.label;
        statusCell.appendChild(statusBadge);

        const cloudinaryCell = makeCell('', 'user-status-cell', 'Cloudinary');
        const cloudinaryBadge = document.createElement('span');
        cloudinaryBadge.className = `user-status-badge ${cloudinaryClass}`;
        cloudinaryBadge.textContent = cloudinaryLabel;
        cloudinaryCell.appendChild(cloudinaryBadge);

        const actionsCell = makeCell('', 'actions-cell user-actions-cell', 'الإجراءات');
        const cloudinaryButton = makeAction('إعداد Cloudinary', 'cloudinary', user.uid, 'button-cloudinary');
        cloudinaryButton.dataset.email = email;
        actionsCell.appendChild(cloudinaryButton);

        row.append(
            nameCell,
            emailCell,
            makeCell(formatDate(user.createdAt || profile.createdAt), '', 'تاريخ التسجيل'),
            makeCell(formatDate(user.approvedAt), '', 'تاريخ التفعيل'),
            statusCell,
            cloudinaryCell,
            actionsCell
        );
        body.appendChild(row);
    });
}

async function openCloudinarySettings(userUid, userEmail) {
    const dialog = $('cloudinarySettingsDialog');
    const cloudNameInput = $('cloudinaryCloudName');
    const uploadPresetInput = $('cloudinaryUploadPreset');
    const enabledInput = $('cloudinaryEnabled');
    const saveButton = $('saveCloudinarySettingsButton');
    const requestVersion = ++cloudinaryDialogRequestVersion;
    selectedCloudinaryTarget = { uid: userUid, email: userEmail };
    $('cloudinarySettingsUser').textContent = userEmail || `معرف المستخدم: ${userUid}`;
    cloudNameInput.value = '';
    uploadPresetInput.value = '';
    enabledInput.checked = false;
    cloudNameInput.disabled = true;
    uploadPresetInput.disabled = true;
    enabledInput.disabled = true;
    saveButton.disabled = true;
    setMessage($('cloudinarySettingsMessage'), 'جارٍ تحميل إعدادات Cloudinary...', false);
    if (!dialog.open) dialog.showModal();

    try {
        const settingsSnapshot = await getDoc(doc(db, 'users', userUid, 'settings', 'cloudinary'));
        if (requestVersion !== cloudinaryDialogRequestVersion || !dialog.open) return;
        const settings = settingsSnapshot.exists() ? settingsSnapshot.data() : {};
        const cloudName = typeof settings.cloudName === 'string' ? settings.cloudName.trim() : '';
        const uploadPreset = typeof settings.uploadPreset === 'string' ? settings.uploadPreset.trim() : '';
        cloudNameInput.value = cloudName;
        uploadPresetInput.value = uploadPreset;
        enabledInput.checked = typeof settings.enabled === 'boolean'
            ? settings.enabled
            : validCloudinaryCredentials(cloudName, uploadPreset);
        cloudNameInput.disabled = false;
        uploadPresetInput.disabled = false;
        enabledInput.disabled = false;
        saveButton.disabled = false;
        setMessage($('cloudinarySettingsMessage'), '', false);
    } catch (error) {
        if (requestVersion === cloudinaryDialogRequestVersion && dialog.open) {
            setMessage($('cloudinarySettingsMessage'), friendlyError(error), true);
        }
    }
}

async function loadCodes() {
    if (!currentUser || currentUser.uid !== adminUid || loading) return;
    loading = true;
    $('refreshButton').disabled = true;
    $('nextPageButton').disabled = true;
    $('previousPageButton').disabled = true;
    setMessage($('pageMessage'), 'جارٍ تحميل الرموز...', false);
    try {
        let codesQuery = query(
            collection(db, 'invitation_codes'),
            orderBy('createdAt', 'desc'),
            limit(pageSize + 1)
        );
        if (currentCursor) codesQuery = query(codesQuery, startAfter(currentCursor));
        const snapshot = await getDocs(codesQuery);
        const documents = snapshot.docs.slice(0, pageSize);
        renderCodes(documents.map((snapshotDoc) => ({
            id: snapshotDoc.id,
            ...snapshotDoc.data(),
            status: invitationStatus(snapshotDoc.data())
        })));
        nextCursor = snapshot.docs.length > pageSize ? documents[documents.length - 1] : null;
        $('nextPageButton').disabled = !nextCursor;
        $('previousPageButton').disabled = cursorHistory.length === 0;
        $('pageLabel').textContent = `الصفحة ${cursorHistory.length + 1}`;
        setMessage($('pageMessage'), '', false);
    } catch (error) {
        setMessage($('pageMessage'), friendlyError(error), true);
    } finally {
        loading = false;
        $('refreshButton').disabled = false;
    }
}

async function loadUsers(force = false) {
    if (!currentUser || currentUser.uid !== adminUid || usersLoading || (usersLoaded && !force)) return;
    usersLoading = true;
    $('refreshUsersButton').disabled = true;
    setMessage($('usersMessage'), 'جارٍ تحميل بيانات المستخدمين...', false);
    const globalSettingsRequest = loadGlobalCloudinarySettings(force);
    try {
        const accountSnapshot = await getDocs(query(
            collection(db, 'account_access'),
            orderBy(documentId())
        ));
        const loadedUsers = await Promise.all(accountSnapshot.docs.map(async (accountDoc) => {
            const [profileSnapshot, cloudinarySnapshot] = await Promise.all([
                getDoc(doc(db, 'users', accountDoc.id)),
                getDoc(doc(db, 'users', accountDoc.id, 'settings', 'cloudinary'))
            ]);
            return {
                uid: accountDoc.id,
                ...accountDoc.data(),
                profile: profileSnapshot.exists() ? profileSnapshot.data() : null,
                cloudinarySettings: cloudinarySnapshot.exists() ? cloudinarySnapshot.data() : null
            };
        }));
        if (!currentUser || currentUser.uid !== adminUid) return;
        userRecords = loadedUsers.sort((left, right) => (
            timestampMillis(right.createdAt || right.profile?.createdAt)
            - timestampMillis(left.createdAt || left.profile?.createdAt)
        ));
        usersLoaded = true;
        renderUsers();
        setMessage($('usersMessage'), '', false);
    } catch (error) {
        setMessage($('usersMessage'), friendlyError(error), true);
    } finally {
        await globalSettingsRequest;
        usersLoading = false;
        $('refreshUsersButton').disabled = false;
    }
}

async function loadGlobalCloudinarySettings(force = false) {
    if (globalCloudinarySettingsLoading || (globalCloudinarySettingsLoaded && !force)) return;
    globalCloudinarySettingsLoading = true;
    const controls = [
        $('globalCloudinaryEnabled'),
        $('globalCloudinaryCloudName'),
        $('globalCloudinaryUploadPreset'),
        $('saveGlobalCloudinaryButton')
    ];
    controls.forEach((control) => { control.disabled = true; });
    setMessage($('globalCloudinarySettingsMessage'), 'جارٍ تحميل الإعداد العام...', false);
    try {
        const snapshot = await getDoc(doc(db, 'system_settings', 'cloudinary'));
        const settings = snapshot.exists() ? snapshot.data() : {};
        const cloudName = typeof settings.cloudName === 'string' ? settings.cloudName.trim() : '';
        const uploadPreset = typeof settings.uploadPreset === 'string' ? settings.uploadPreset.trim() : '';
        $('globalCloudinaryCloudName').value = cloudName;
        $('globalCloudinaryUploadPreset').value = uploadPreset;
        $('globalCloudinaryEnabled').checked = typeof settings.enabled === 'boolean'
            ? settings.enabled
            : validCloudinaryCredentials(cloudName, uploadPreset);
        globalCloudinarySettingsLoaded = true;
        setMessage($('globalCloudinarySettingsMessage'), '', false);
    } catch (error) {
        setMessage($('globalCloudinarySettingsMessage'), friendlyError(error), true);
    } finally {
        globalCloudinarySettingsLoading = false;
        if (currentUser && currentUser.uid === adminUid) {
            controls.forEach((control) => { control.disabled = !globalCloudinarySettingsLoaded; });
        }
    }
}

function activateDashboardTab(tab) {
    document.querySelectorAll('[data-dashboard-tab]').forEach((button) => {
        const active = button === tab;
        button.classList.toggle('active', active);
        button.setAttribute('aria-selected', String(active));
        button.tabIndex = active ? 0 : -1;
        const panel = $(button.dataset.dashboardTab);
        if (panel) panel.hidden = !active;
    });
    if (tab.dataset.dashboardTab === 'usersPanel') loadUsers();
}

async function verifyAdmin(user) {
    const version = ++authCheckVersion;
    currentUser = user;
    $('dashboardView').hidden = true;
    $('authView').hidden = false;
    if (!user) {
        if ($('cloudinarySettingsDialog').open) $('cloudinarySettingsDialog').close();
        return;
    }
    if (user.uid !== adminUid) {
        if ($('cloudinarySettingsDialog').open) $('cloudinarySettingsDialog').close();
        await signOut(auth);
        setMessage($('authMessage'), 'هذا الحساب غير مخوّل لإدارة رموز الدعوة.', true);
        return;
    }

    setMessage($('authMessage'), 'جارٍ التحقق من صلاحيات الحساب...', false);
    if (version !== authCheckVersion || auth.currentUser?.uid !== user.uid) return;
    $('authView').hidden = true;
    $('dashboardView').hidden = false;
    $('signedInEmail').textContent = user.email || '';
    currentCursor = null;
    nextCursor = null;
    cursorHistory = [];
    usersLoaded = false;
    userRecords = [];
    activateDashboardTab($('invitationsTab'));
    await loadCodes();
}

async function copyText(value) {
    if (!navigator.clipboard || !window.isSecureContext) {
        throw new Error('Clipboard access is unavailable in this browser context.');
    }
    await navigator.clipboard.writeText(value);
}

$('signInButton').addEventListener('click', async () => {
    setMessage($('authMessage'), '', false);
    try {
        const provider = new GoogleAuthProvider();
        if (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent)) {
            await signInWithRedirect(auth, provider);
        } else {
            await signInWithPopup(auth, provider);
        }
    } catch (error) {
        setMessage($('authMessage'), friendlyError(error), true);
    }
});

$('emailSignInForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('emailSignInButton');
    button.disabled = true;
    setMessage($('authMessage'), '', false);
    try {
        await signInWithEmailAndPassword(
            auth,
            $('authEmail').value.trim(),
            $('authPassword').value
        );
    } catch (error) {
        setMessage($('authMessage'), emailSignInError(error), true);
    } finally {
        button.disabled = false;
    }
});

$('signOutButton').addEventListener('click', async () => {
    try {
        await signOut(auth);
    } catch (error) {
        setMessage($('pageMessage'), friendlyError(error), true);
    }
});

$('createForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('createButton');
    button.disabled = true;
    $('newCodeNotice').hidden = true;
    setMessage($('pageMessage'), '', false);
    try {
        const value = $('expiresAt').value;
        const expirationDate = value ? new Date(value) : null;
        if (expirationDate && (!Number.isFinite(expirationDate.getTime()) || expirationDate.getTime() <= Date.now())) {
            throw new Error('اختر تاريخ انتهاء في المستقبل.');
        }
        const expiresAt = expirationDate ? Timestamp.fromDate(expirationDate) : null;
        let createdCode = '';
        for (let attempt = 0; attempt < 5 && !createdCode; attempt += 1) {
            const candidate = createInvitationCode();
            const invitationRef = doc(db, 'invitation_codes', candidate);
            const created = await runTransaction(db, async (transaction) => {
                if ((await transaction.get(invitationRef)).exists()) return false;
                transaction.set(invitationRef, {
                    status: 'valid',
                    createdAt: serverTimestamp(),
                    createdByUid: currentUser.uid,
                    expiresAt
                });
                return true;
            });
            if (created) createdCode = candidate;
        }
        if (!createdCode) throw new Error('تعذر إنشاء رمز فريد؛ حاول مجددًا.');
        newlyCreatedCode = createdCode;
        $('newCodeText').textContent = createdCode;
        $('newCodeNotice').hidden = false;
        $('expiresAt').value = '';
        cursorHistory = [];
        currentCursor = null;
        await loadCodes();
    } catch (error) {
        setMessage($('pageMessage'), error.message && !error.code ? error.message : friendlyError(error), true);
    } finally {
        button.disabled = false;
    }
});

$('copyNewCodeButton').addEventListener('click', async () => {
    try {
        await copyText(newlyCreatedCode);
        setMessage($('pageMessage'), 'تم نسخ الرمز.', false);
    } catch (error) {
        console.error('Unable to copy invitation code:', error);
        setMessage($('pageMessage'), 'تعذر النسخ تلقائيًا. حدّد الرمز وانسخه يدويًا.', true);
    }
});

$('codesBody').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button || button.disabled) return;
    const { action, id } = button.dataset;
    const row = button.closest('tr');
    const code = row?.querySelector('code')?.textContent || '';

    if (action === 'copy') {
        try {
            await copyText(code);
            setMessage($('pageMessage'), 'تم نسخ الرمز.', false);
        } catch (error) {
            console.error('Unable to copy invitation code:', error);
            setMessage($('pageMessage'), 'تعذر النسخ تلقائيًا. حدّد الرمز وانسخه يدويًا.', true);
        }
        return;
    }

    if (!window.confirm(action === 'revoke' ? 'إبطال هذا الرمز؟' : 'حذف هذا الرمز نهائيًا؟')) return;
    button.disabled = true;
    try {
        const invitationRef = doc(db, 'invitation_codes', id);
        await runTransaction(db, async (transaction) => {
            const snapshot = await transaction.get(invitationRef);
            if (!snapshot.exists()) throw new Error('لم يتم العثور على رمز الدعوة.');
            const data = snapshot.data();
            if (action === 'revoke') {
                if (data.status !== 'valid') throw new Error('لا يمكن إبطال هذا الرمز.');
                transaction.update(invitationRef, {
                    status: 'revoked',
                    revokedByUid: currentUser.uid,
                    revokedAt: serverTimestamp()
                });
            } else {
                if (data.status === 'used') throw new Error('لا يمكن حذف رمز مستخدم.');
                transaction.delete(invitationRef);
            }
        });
        cursorHistory = [];
        currentCursor = null;
        await loadCodes();
        setMessage($('pageMessage'), action === 'revoke' ? 'تم إبطال الرمز.' : 'تم حذف الرمز.', false);
    } catch (error) {
        setMessage($('pageMessage'), error.message && !error.code ? error.message : friendlyError(error), true);
        button.disabled = false;
    }
});

$('usersBody').addEventListener('click', async (event) => {
    const button = event.target.closest('button[data-action="cloudinary"]');
    if (!button || button.disabled) return;
    await openCloudinarySettings(button.dataset.id, button.dataset.email || '');
});

$('cloudinarySettingsDialog').addEventListener('close', () => {
    cloudinaryDialogRequestVersion += 1;
    selectedCloudinaryTarget = null;
});
$('closeCloudinarySettingsButton').addEventListener('click', () => $('cloudinarySettingsDialog').close());
$('cancelCloudinarySettingsButton').addEventListener('click', () => $('cloudinarySettingsDialog').close());
$('cloudinarySettingsDialog').addEventListener('click', (event) => {
    if (event.target === $('cloudinarySettingsDialog')) $('cloudinarySettingsDialog').close();
});
$('cloudinarySettingsForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const target = selectedCloudinaryTarget;
    if (!target || !currentUser || currentUser.uid !== adminUid) return;

    const enabled = $('cloudinaryEnabled').checked;
    const cloudName = $('cloudinaryCloudName').value.trim();
    const uploadPreset = $('cloudinaryUploadPreset').value.trim();
    if (enabled && !validCloudinaryCredentials(cloudName, uploadPreset)) {
        setMessage($('cloudinarySettingsMessage'), 'أدخل Cloud name وUnsigned upload preset صالحين قبل التفعيل.', true);
        return;
    }

    const saveButton = $('saveCloudinarySettingsButton');
    saveButton.disabled = true;
    setMessage($('cloudinarySettingsMessage'), 'جارٍ حفظ إعدادات Cloudinary...', false);
    try {
        await setDoc(doc(db, 'users', target.uid, 'settings', 'cloudinary'), {
            enabled,
            cloudName,
            uploadPreset,
            updatedAt: serverTimestamp()
        });
        userRecords = userRecords.map((user) => user.uid === target.uid
            ? { ...user, cloudinarySettings: { enabled, cloudName, uploadPreset } }
            : user);
        renderUsers();
        setMessage($('cloudinarySettingsMessage'), 'تم حفظ إعدادات Cloudinary لهذا المستخدم.', false);
    } catch (error) {
        setMessage($('cloudinarySettingsMessage'), friendlyError(error), true);
    } finally {
        if ($('cloudinarySettingsDialog').open) saveButton.disabled = false;
    }
});

$('globalCloudinaryForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!currentUser || currentUser.uid !== adminUid) return;

    const enabled = $('globalCloudinaryEnabled').checked;
    const cloudName = $('globalCloudinaryCloudName').value.trim();
    const uploadPreset = $('globalCloudinaryUploadPreset').value.trim();
    if (enabled && !validCloudinaryCredentials(cloudName, uploadPreset)) {
        setMessage($('globalCloudinarySettingsMessage'), 'أدخل Cloud name وUnsigned upload preset صالحين قبل التفعيل.', true);
        return;
    }

    const saveButton = $('saveGlobalCloudinaryButton');
    saveButton.disabled = true;
    setMessage($('globalCloudinarySettingsMessage'), 'جارٍ حفظ الإعداد العام...', false);
    try {
        await setDoc(doc(db, 'system_settings', 'cloudinary'), {
            enabled,
            cloudName,
            uploadPreset,
            updatedAt: serverTimestamp()
        });
        globalCloudinarySettingsLoaded = true;
        setMessage($('globalCloudinarySettingsMessage'), 'تم حفظ إعداد Cloudinary العام.', false);
    } catch (error) {
        setMessage($('globalCloudinarySettingsMessage'), friendlyError(error), true);
    } finally {
        if (currentUser && currentUser.uid === adminUid) saveButton.disabled = false;
    }
});

$('refreshButton').addEventListener('click', loadCodes);
$('refreshUsersButton').addEventListener('click', () => loadUsers(true));
$('userSearch').addEventListener('input', renderUsers);
$('userStatusFilter').addEventListener('change', renderUsers);
document.querySelectorAll('[data-dashboard-tab]').forEach((tab) => {
    tab.addEventListener('click', () => activateDashboardTab(tab));
});
$('dashboardTabs').addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const tabs = Array.from(document.querySelectorAll('[data-dashboard-tab]'));
    const currentIndex = tabs.indexOf(document.activeElement);
    if (currentIndex < 0) return;
    event.preventDefault();
    const offset = event.key === 'ArrowRight' ? 1 : -1;
    const nextTab = tabs[(currentIndex + offset + tabs.length) % tabs.length];
    nextTab.focus();
    activateDashboardTab(nextTab);
});
$('nextPageButton').addEventListener('click', async () => {
    if (!nextCursor) return;
    cursorHistory.push(currentCursor);
    currentCursor = nextCursor;
    await loadCodes();
});
$('previousPageButton').addEventListener('click', async () => {
    if (!cursorHistory.length) return;
    currentCursor = cursorHistory.pop();
    await loadCodes();
});

getRedirectResult(auth).catch((error) => {
    setMessage($('authMessage'), friendlyError(error), true);
});
onAuthStateChanged(auth, verifyAdmin);
