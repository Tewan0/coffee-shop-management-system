"use client";

import React, { createContext, useContext, useEffect, useState } from "react";
import {
  User as FirebaseUser,
  getRedirectResult,
  onIdTokenChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut as firebaseSignOut,
} from "firebase/auth";
import { auth, googleProvider } from "@/lib/firebase";
import { fetchCurrentUser, ApiError, getApiBaseUrl } from "@/lib/api";
import { UserProfile } from "@/types";

interface AuthContextType {
  user: UserProfile | null;
  firebaseUser: FirebaseUser | null;
  token: string | null;
  loading: boolean;
  error: string | null;
  loginWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  clearError: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const getFriendlyErrorMessage = (err: any): string => {
    if (err instanceof ApiError && err.status === 403) {
      return "บัญชี Google นี้ไม่ได้รับอนุญาตให้เข้าใช้งานระบบ (เฉพาะเจ้าของร้านที่กำหนดใน OWNER_EMAIL เท่านั้น)";
    }
    if (err?.code === "auth/operation-not-allowed") {
      return "ยังไม่ได้เปิดใช้งาน Google Sign-In ใน Firebase Console (ไปที่ Firebase Console -> Authentication -> Sign-in method -> เปิดใช้งาน Google)";
    }
    if (err?.code === "auth/popup-closed-by-user") {
      return "หน้าต่างเข้าสู่ระบบ Google ถูกปิดก่อนทำรายการเสร็จ";
    }
    if (err?.code === "auth/popup-blocked") {
      return "บราวเซอร์บล็อกป๊อปอัป กรุณาอนุญาตป๊อปอัปสำหรับหน้านี้แล้วลองใหม่อีกครั้ง";
    }
    if (err?.code === "auth/redirect-cancelled-by-user") {
      return "การเข้าสู่ระบบด้วย Google ถูกยกเลิกก่อนทำรายการเสร็จ";
    }
    if (err?.code === "auth/unauthorized-domain") {
      return "โดเมนนี้ยังไม่ได้รับอนุญาตใน Firebase Authentication (ไปที่ Firebase Console -> Authentication -> Settings -> Authorized domains)";
    }
    if (err?.message?.includes("Failed to fetch") || err?.message?.includes("NetworkError")) {
      const isLocal =
        typeof window !== "undefined" &&
        (window.location.hostname === "localhost" ||
          window.location.hostname === "127.0.0.1");
      if (isLocal) {
        return "ไม่สามารถเชื่อมต่อกับ Go Backend ได้ (กรุณาเปิด Terminal แล้วรัน 'cd backend' และคำสั่ง 'go run ./cmd/server/main.go' ที่พอร์ต 8080)";
      }
      const currentApiUrl = getApiBaseUrl();
      if (currentApiUrl.includes("localhost")) {
        return `ยังไม่ได้ตั้งค่า NEXT_PUBLIC_API_BASE_URL บน Vercel ให้ชี้ไปที่ Go Backend (ปัจจุบันชี้ไปที่ ${currentApiUrl}) หรือตั้งแล้วแต่ยังไม่ได้กด Redeploy`;
      }
      return `ไม่สามารถเชื่อมต่อกับ Go Backend ที่ ${currentApiUrl} ได้ (หากใช้ Render Free tier โปรดรอสักครู่เนื่องจากเซิร์ฟเวอร์กำลังตื่น หรือตรวจสอบว่าสถานะบน Render ขึ้น Live แล้ว)`;
    }
    return err?.message || "เกิดข้อผิดพลาดในการเข้าสู่ระบบ";
  };

  useEffect(() => {
    let active = true;

    // Handle redirect sign-in result when returning from signInWithRedirect fallback
    getRedirectResult(auth).catch((err) => {
      if (!active) return;
      console.error("Redirect login error:", err);
      setError(getFriendlyErrorMessage(err));
      setLoading(false);
    });

    // Listen to Firebase client auth & token change events (auto-refreshes every hour in background)
    const unsubscribe = onIdTokenChanged(auth, async (fbUser) => {
      if (!active) return;
      setLoading(true);
      if (fbUser) {
        try {
          const idToken = await fbUser.getIdToken();
          if (!active) return;
          setToken(idToken);
          setFirebaseUser(fbUser);

          // Verify with Go backend and sync profile if not already cached
          setUser((currentUser) => {
            if (!currentUser) {
              fetchCurrentUser(idToken)
                .then((profile) => {
                  if (active) setUser(profile);
                })
                .catch((err) => {
                  if (!active) return;
                  console.error("Auth verification with Go backend failed:", err);
                  setError(getFriendlyErrorMessage(err));
                  firebaseSignOut(auth).catch(() => {});
                  setUser(null);
                  setToken(null);
                  setFirebaseUser(null);
                });
            }
            return currentUser;
          });
          setError(null);
        } catch (err: any) {
          console.error("Token refresh failed:", err);
        }
      } else {
        setUser(null);
        setToken(null);
        setFirebaseUser(null);
      }
      if (active) setLoading(false);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const loginWithGoogle = async () => {
    setLoading(true);
    setError(null);
    let isRedirecting = false;
    try {
      const result = await signInWithPopup(auth, googleProvider);
      const idToken = await result.user.getIdToken();
      setToken(idToken);
      setFirebaseUser(result.user);

      // Verify with Go Backend
      const profile = await fetchCurrentUser(idToken);
      setUser(profile);
    } catch (err: any) {
      if (
        err?.code === "auth/popup-blocked" ||
        err?.code === "auth/operation-not-supported-in-this-environment"
      ) {
        try {
          isRedirecting = true;
          await signInWithRedirect(auth, googleProvider);
          return;
        } catch (redirectErr: any) {
          isRedirecting = false;
          console.error("Redirect login error:", redirectErr);
          setError(getFriendlyErrorMessage(redirectErr));
          await firebaseSignOut(auth).catch(() => {});
          setUser(null);
          setToken(null);
          setFirebaseUser(null);
          throw redirectErr;
        }
      }

      console.error("Login error:", err);
      setError(getFriendlyErrorMessage(err));
      await firebaseSignOut(auth).catch(() => {});
      setUser(null);
      setToken(null);
      setFirebaseUser(null);
      throw err;
    } finally {
      if (!isRedirecting) {
        setLoading(false);
      }
    }
  };

  const logout = async () => {
    setLoading(true);
    try {
      await firebaseSignOut(auth);
    } catch (err) {
      console.error("Logout error:", err);
    } finally {
      setUser(null);
      setFirebaseUser(null);
      setToken(null);
      setError(null);
      setLoading(false);
    }
  };

  const clearError = () => setError(null);

  return (
    <AuthContext.Provider
      value={{
        user,
        firebaseUser,
        token,
        loading,
        error,
        loginWithGoogle,
        logout,
        clearError,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}

