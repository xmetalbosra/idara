import { initializeApp } from 'firebase/app';
import { getAuth } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const firebaseConfig = {
    apiKey: 'AIzaSyCMMPXFPgX2jQRUUFoc085f9WCdBQSyXLI',
    authDomain: 'sall-8001c.firebaseapp.com',
    projectId: 'sall-8001c',
    storageBucket: 'sall-8001c.firebasestorage.app',
    messagingSenderId: '684674907008',
    appId: '1:684674907008:web:6f02b81b8a442c49ed5f65'
};

const app = initializeApp(firebaseConfig);

export const auth = getAuth(app);
export const db = getFirestore(app);
export const adminUid = 'Bflk7ZD8nfWMuIIKGK3FkCVXzHX2';
