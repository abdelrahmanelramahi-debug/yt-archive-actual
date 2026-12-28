"use client";

import { createContext, useContext, useEffect, useState, ReactNode } from "react";
import {
  onIdTokenChanged,
  GoogleAuthProvider,
  signInWithPopup,
  signInWithCredential,
  linkWithPopup,
  linkWithCredential,
  EmailAuthProvider,
  signInAnonymously,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut as fbSignOut,
  type User,
} from "firebase/auth";
import { auth } from "./firebase";

type AuthState = { user: User | null; loading: boolean };
const AuthCtx = createContext<AuthState>({ user: null, loading: true });

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>({ user: null, loading: true });
  // (id token, not just auth state: a guest who makes an account stays the same user, with a new token)
  useEffect(() => onIdTokenChanged(auth, (user) => setState({ user, loading: false })), []);
  return <AuthCtx.Provider value={state}>{children}</AuthCtx.Provider>;
}

export const useAuth = () => useContext(AuthCtx);

// sign-in helpers (used by the sign-in screen)
// A guest who makes an account keeps their questions: the guest session itself becomes the account. When the
// Google account already has one here, it is signed in to instead.
export async function signInWithGoogle() {
  const guest = auth.currentUser?.isAnonymous ? auth.currentUser : null;
  if (!guest) return signInWithPopup(auth, new GoogleAuthProvider());
  try {
    const r = await linkWithPopup(guest, new GoogleAuthProvider());
    await r.user.getIdToken(true);
    return r;
  } catch (e) {
    const known = GoogleAuthProvider.credentialFromError(e as Parameters<typeof GoogleAuthProvider.credentialFromError>[0]);
    if (!known) throw e;
    return signInWithCredential(auth, known);
  }
}
export const continueAsGuest = () => signInAnonymously(auth); // guest mode (a real anonymous session)
export async function signUpEmail(email: string, pw: string) {
  const guest = auth.currentUser?.isAnonymous ? auth.currentUser : null;
  if (!guest) return createUserWithEmailAndPassword(auth, email, pw);
  const r = await linkWithCredential(guest, EmailAuthProvider.credential(email, pw));
  await r.user.getIdToken(true);
  return r;
}
export const signInEmail = (email: string, pw: string) => signInWithEmailAndPassword(auth, email, pw);
export const resetPassword = (email: string) => sendPasswordResetEmail(auth, email);
export const signOutUser = () => fbSignOut(auth);

// the Firebase ID token for the current user, sent to the API so the server can verify who's asking
export const idToken = () => auth.currentUser?.getIdToken() ?? Promise.resolve(null);
