import { useEffect } from "react";
import { useAuth } from "@clerk/clerk-react";
import { claimOf, setExternalSession, setExternalSignOut } from "../lib/auth";

/**
 * Keeps the app's session store in step with Clerk. Clerk session tokens are short-lived, so the
 * token is refreshed well before it expires. Must render inside ClerkProvider.
 */
export function ClerkSessionBridge() {
  const { getToken, isSignedIn, signOut, userId } = useAuth();

  useEffect(() => {
    setExternalSignOut(() => signOut());
    return () => setExternalSignOut(null);
  }, [signOut]);

  useEffect(() => {
    if (!isSignedIn) {
      setExternalSession(null);
      return;
    }
    let cancelled = false;
    const refresh = async () => {
      try {
        const token = await getToken();
        if (cancelled || !token) return;
        const exp = Number(claimOf(token, "exp"));
        setExternalSession({
          accessToken: token,
          expiresAt: exp * 1000,
          subject: userId ?? claimOf(token, "sub"),
        });
      } catch {
        if (!cancelled) setExternalSession(null);
      }
    };
    void refresh();
    const id = window.setInterval(() => void refresh(), 20_000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, [isSignedIn, getToken, userId]);

  return null;
}
