import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, type Auth } from 'firebase/auth';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || 'AIzaSyCGzack1aR1tqLEBFIHRjL2JkgUyfGRPQI',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || 'rhive-quantum-quoter.firebaseapp.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || 'rhive-quantum-quoter',
  storageBucket:
    import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || 'rhive-quantum-quoter.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '910835773728',
  appId:
    import.meta.env.VITE_FIREBASE_APP_ID || '1:910835773728:web:b48e537f3a653a2c96a745',
};

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;

export function getFirebaseAuth(): Auth | null {
  try {
    if (!cachedApp) {
      cachedApp = getApps().length > 0 ? getApps()[0] : initializeApp(firebaseConfig);
    }
    if (!cachedAuth) {
      cachedAuth = getAuth(cachedApp);
    }
    return cachedAuth;
  } catch {
    return null;
  }
}

export function createGoogleProvider(): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return provider;
}

export const ALLOWED_WORK_DOMAIN = '@rhiveconstruction.com';
