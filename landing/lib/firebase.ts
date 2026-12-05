"use client";

import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import {
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
  type User,
} from "firebase/auth";

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain?: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId: string;
}

export interface CloudAccountStatus {
  uid: string;
  email: string | null;
  plan: "free" | "pro";
  aiModel: string;
  maxReports: number;
  reportsCount: number;
  aiDailyLimit: number;
  aiRequestsToday: number;
  aiTokensTotal: number;
  disabled: boolean;
}

let cachedAuth: Auth | null = null;
let cachedProjectId: string | null = null;
let initPromise: Promise<Auth | null> | null = null;

function readEnvConfig(): FirebaseWebConfig | null {
  const apiKey = process.env.NEXT_PUBLIC_FIREBASE_API_KEY || "";
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID || "";
  const appId = process.env.NEXT_PUBLIC_FIREBASE_APP_ID || "";
  if (!apiKey || !projectId || !appId) return null;

  return {
    apiKey,
    authDomain:
      process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ||
      `${projectId}.firebaseapp.com`,
    projectId,
    storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET,
    messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID,
    appId,
  };
}

async function resolveFirebaseConfig(): Promise<FirebaseWebConfig | null> {
  const envCfg = readEnvConfig();
  if (envCfg) return envCfg;

  if (typeof window === "undefined") return null;
  try {
    const res = await fetch("/__/firebase/init.json", { cache: "no-store" });
    if (!res.ok) return null;
    const json = (await res.json()) as Partial<FirebaseWebConfig>;
    if (!json.apiKey || !json.projectId || !json.appId) return null;
    return json as FirebaseWebConfig;
  } catch {
    return null;
  }
}

export async function ensureFirebaseAuth(): Promise<Auth | null> {
  if (cachedAuth) return cachedAuth;
  if (!initPromise) {
    initPromise = (async () => {
      const config = await resolveFirebaseConfig();
      if (!config) return null;

      let app: FirebaseApp;
      if (getApps().length > 0) {
        app = getApps()[0];
      } else {
        app = initializeApp(config);
      }
      cachedProjectId = config.projectId;
      cachedAuth = getAuth(app);
      return cachedAuth;
    })();
  }
  return initPromise;
}

export async function signInWithEmail(
  email: string,
  password: string
): Promise<User> {
  const auth = await ensureFirebaseAuth();
  if (!auth) {
    throw new Error(
      "Firebase Auth is not available here. Open the deployed site or configure NEXT_PUBLIC_FIREBASE_*."
    );
  }
  const cred = await signInWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export async function signUpWithEmail(
  email: string,
  password: string
): Promise<User> {
  const auth = await ensureFirebaseAuth();
  if (!auth) {
    throw new Error(
      "Firebase Auth is not available here. Open the deployed site or configure NEXT_PUBLIC_FIREBASE_*."
    );
  }
  const cred = await createUserWithEmailAndPassword(auth, email, password);
  return cred.user;
}

export async function signOutFirebase(): Promise<void> {
  const auth = await ensureFirebaseAuth();
  if (!auth) return;
  await signOut(auth);
}

export async function subscribeAuthState(
  callback: (user: User | null) => void
): Promise<() => void> {
  const auth = await ensureFirebaseAuth();
  if (!auth) {
    callback(null);
    return () => {};
  }
  return onAuthStateChanged(auth, callback);
}

export async function fetchCloudAccountStatus(
  user: User
): Promise<CloudAccountStatus | null> {
  try {
    const token = await user.getIdToken();
    const projectId = cachedProjectId || "physpy-307b4";
    const url = `https://us-central1-${projectId}.cloudfunctions.net/getCloudAccountStatus`;
    const res = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });
    if (!res.ok) return null;
    return (await res.json()) as CloudAccountStatus;
  } catch {
    return null;
  }
}
