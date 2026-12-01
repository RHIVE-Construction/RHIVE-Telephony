import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut as firebaseSignOut } from 'firebase/auth';
import { apiClient } from '../api/client';
import { RHIVE_INVITES, RHIVE_TEAM_USERS } from '../api/mockData';
import { ALLOWED_WORK_DOMAIN, createGoogleProvider, getFirebaseAuth } from './firebase';
import type { NavViewId, PresenceMode, UserProfile, UserRole } from '../types/telephony';

const DEV_SESSION_STORAGE_KEY = 'rhive_v2_dev_session';

export const VIEW_ACCESS_MATRIX: Record<NavViewId, readonly UserRole[]> = {
  inbox: ['owner_admin', 'office_dispatcher', 'field_rep'],
  copilot: ['owner_admin', 'office_dispatcher', 'field_rep'],
  swarm: ['owner_admin'],
  admin: ['owner_admin'],
};

export function canRoleAccessView(role: UserRole | null | undefined, view: NavViewId): boolean {
  if (!role) return false;
  return VIEW_ACCESS_MATRIX[view].includes(role);
}

export function getAllowedViewsForRole(role: UserRole | null | undefined): NavViewId[] {
  if (!role) return [];
  return (Object.keys(VIEW_ACCESS_MATRIX) as NavViewId[]).filter((view) =>
    VIEW_ACCESS_MATRIX[view].includes(role)
  );
}

export function isLocalDevHost(): boolean {
  if (typeof window === 'undefined') return true;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || import.meta.env.DEV;
}

export interface AuthContextValue {
  user: UserProfile | null;
  role: UserRole | null;
  assignedNumberIds: string[];
  presenceMode: PresenceMode;
  twilioIdentity: string | null;
  twilioToken: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  isDevSession: boolean;
  isOfflinePreview: boolean;
  authError: string | null;
  canAccessView: (view: NavViewId) => boolean;
  allowedViews: NavViewId[];
  signInWithGoogle: () => Promise<void>;
  signInDevRole: (role: UserRole, customEmail?: string) => Promise<void>;
  setPresenceMode: (mode: PresenceMode) => Promise<void>;
  signOut: () => Promise<void>;
  clearAuthError: () => void;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

interface AuthProviderProps {
  children: React.ReactNode;
  initialUser?: UserProfile | null;
}

function buildDevProfileForRole(role: UserRole, customEmail?: string): UserProfile {
  if (customEmail) {
    const existing = RHIVE_TEAM_USERS.find(
      (u) => u.email.toLowerCase() === customEmail.trim().toLowerCase()
    );
    if (existing) {
      return { ...existing, role };
    }
  }
  const byRole = RHIVE_TEAM_USERS.find((u) => u.role === role);
  if (byRole) {
    return { ...byRole };
  }
  return {
    uid: `uid-dev-${role}`,
    email: customEmail ?? `${role}@rhiveconstruction.com`,
    displayName: role === 'owner_admin' ? 'Michael Robinson' : role === 'office_dispatcher' ? 'Kara Robinson' : 'Cole Vance',
    role,
    assignedNumberIds: ['+18398676637'],
    presenceMode: 'ring_me',
    twilioIdentity: `client:uid-dev-${role}`,
    status: 'active',
    avatarInitials: role === 'owner_admin' ? 'MR' : role === 'office_dispatcher' ? 'KR' : 'CV',
  };
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children, initialUser = null }) => {
  const [user, setUser] = useState<UserProfile | null>(initialUser);
  const [twilioToken, setTwilioToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(!initialUser);
  const [isDevSession, setIsDevSession] = useState<boolean>(Boolean(initialUser));
  const [authError, setAuthError] = useState<string | null>(null);

  const hydrateFromBackend = useCallback(async (email: string, idToken: string | null) => {
    apiClient.configure({
      getAuthToken: async () => idToken,
    });
    const me = await apiClient.getMe(email);
    setUser(me.profile);
    setTwilioToken(me.twilioToken ?? me.voiceToken ?? null);
  }, []);

  useEffect(() => {
    if (initialUser) {
      setIsLoading(false);
      return;
    }

    // Restore local dev session when explicitly initiated on localhost
    if (isLocalDevHost()) {
      try {
        const saved = window.localStorage.getItem(DEV_SESSION_STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved) as { role: UserRole; email?: string };
          const profile = buildDevProfileForRole(parsed.role, parsed.email);
          apiClient.configure({ forceMock: true, getAuthToken: async () => null });
          setUser(profile);
          setIsDevSession(true);
          setIsLoading(false);
          return;
        }
      } catch {
        // Ignore malformed local storage
      }
    }

    const auth = getFirebaseAuth();
    if (!auth) {
      setIsLoading(false);
      return;
    }

    const unsubscribe = onAuthStateChanged(auth, async (fbUser) => {
      if (!fbUser || !fbUser.email) {
        setUser(null);
        setTwilioToken(null);
        setIsLoading(false);
        return;
      }

      try {
        const idToken = await fbUser.getIdToken();
        await hydrateFromBackend(fbUser.email, idToken);
        setIsDevSession(false);
        setAuthError(null);
      } catch (err) {
        setAuthError(
          err instanceof Error
            ? err.message
            : 'Unauthorized account. Sign in with @rhiveconstruction.com or an admin-invited email.'
        );
        setUser(null);
      } finally {
        setIsLoading(false);
      }
    });

    return () => unsubscribe();
  }, [hydrateFromBackend, initialUser]);

  const signInWithGoogle = useCallback(async () => {
    setAuthError(null);
    const auth = getFirebaseAuth();
    if (!auth) {
      setAuthError('Firebase Auth is unavailable in this environment. Use Local Dev Access below.');
      return;
    }

    setIsLoading(true);
    try {
      const provider = createGoogleProvider();
      const result = await signInWithPopup(auth, provider);
      const email = result.user.email?.toLowerCase() ?? '';
      if (!email) {
        throw new Error('Google account did not return an email address.');
      }

      const isWorkDomain = email.endsWith(ALLOWED_WORK_DOMAIN);
      const knownInvite = RHIVE_INVITES.some(
        (inv) => inv.email.toLowerCase() === email && inv.status !== 'revoked'
      );
      const knownTeam = RHIVE_TEAM_USERS.some((u) => u.email.toLowerCase() === email);

      const idToken = await result.user.getIdToken();
      try {
        await hydrateFromBackend(email, idToken);
        if (!isWorkDomain && !knownInvite && !knownTeam && apiClient.isOfflinePreview()) {
          await firebaseSignOut(auth);
          throw new Error(
            `${email} is not on ${ALLOWED_WORK_DOMAIN} and has no active Admin invite.`
          );
        }
        setIsDevSession(false);
      } catch (backendErr) {
        await firebaseSignOut(auth);
        throw backendErr;
      }
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Google Sign-In failed.');
      setUser(null);
    } finally {
      setIsLoading(false);
    }
  }, [hydrateFromBackend]);

  const signInDevRole = useCallback(async (role: UserRole, customEmail?: string) => {
    setAuthError(null);
    const profile = buildDevProfileForRole(role, customEmail);
    apiClient.configure({ forceMock: true, getAuthToken: async () => null });
    setUser(profile);
    setTwilioToken(null);
    setIsDevSession(true);
    setIsLoading(false);
    try {
      window.localStorage.setItem(
        DEV_SESSION_STORAGE_KEY,
        JSON.stringify({ role, email: profile.email })
      );
    } catch {
      // Ignore storage quota issues
    }
  }, []);

  const setPresenceMode = useCallback(
    async (mode: PresenceMode) => {
      if (!user) return;
      const previous = user.presenceMode;
      setUser((curr) => (curr ? { ...curr, presenceMode: mode } : curr));
      try {
        await apiClient.updatePresence(mode, user.uid);
      } catch {
        setUser((curr) => (curr ? { ...curr, presenceMode: previous } : curr));
      }
    },
    [user]
  );

  const signOut = useCallback(async () => {
    setAuthError(null);
    try {
      window.localStorage.removeItem(DEV_SESSION_STORAGE_KEY);
    } catch {
      // Ignore
    }
    const auth = getFirebaseAuth();
    if (auth && !isDevSession) {
      try {
        await firebaseSignOut(auth);
      } catch {
        // Ignore signOut error
      }
    }
    setUser(null);
    setTwilioToken(null);
    setIsDevSession(false);
  }, [isDevSession]);

  const role = user?.role ?? null;
  const allowedViews = useMemo(() => getAllowedViewsForRole(role), [role]);
  const canAccessView = useCallback((view: NavViewId) => canRoleAccessView(role, view), [role]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      role,
      assignedNumberIds: user?.assignedNumberIds ?? [],
      presenceMode: user?.presenceMode ?? 'ring_me',
      twilioIdentity: user?.twilioIdentity ?? null,
      twilioToken,
      isAuthenticated: Boolean(user),
      isLoading,
      isDevSession,
      isOfflinePreview: isDevSession || apiClient.isOfflinePreview(),
      authError,
      canAccessView,
      allowedViews,
      signInWithGoogle,
      signInDevRole,
      setPresenceMode,
      signOut,
      clearAuthError: () => setAuthError(null),
    }),
    [
      user,
      role,
      twilioToken,
      isLoading,
      isDevSession,
      authError,
      canAccessView,
      allowedViews,
      signInWithGoogle,
      signInDevRole,
      setPresenceMode,
      signOut,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside <AuthProvider>');
  }
  return ctx;
}
