import { useCallback, useEffect, useState } from "react";
import AuthContext from "@/context/AuthContext";
import { loginWithPin, logoutSession } from "@/services/auth.service";
import { TokenService } from "@/api/token.service";
import { INACTIVITY_TIMEOUT } from "@/api/constants";
import { useInactivityTimeout } from "@/hooks/useInactivityTimeout";
import BillDisciplineModal from "@/components/shared/BillDisciplineModal";

const hasPosAccess = (u) =>
  u.permissions?.includes("pos_access") || u.permissions?.includes("stock_take");

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;

/** The signed-in user saved in this browser, if the session is still valid. */
const restoreUser = () => {
  const storedUser = TokenService.getUser();
  const token = TokenService.getToken();
  if (storedUser && token && !TokenService.isExpired() && hasPosAccess(storedUser)) return storedUser;
  return null;
};

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(restoreUser);
  const [showDisciplineReminder, setShowDisciplineReminder] = useState(false);

  // Housekeeping on start: drop an expired token, and the old Beta UI preference.
  useEffect(() => {
    if (TokenService.getToken() && TokenService.isExpired()) TokenService.clear();
    localStorage.removeItem("pos_ui_version");
  }, []);

  /** Sign in with a PIN: checks POS access, saves the session, returns the user. */
  const signIn = useCallback(async (pin) => {
    const {
      data: { user: next, token, lastSessionEndedAt },
    } = await loginWithPin(pin);

    if (!hasPosAccess(next)) {
      throw new Error("Access denied. Your role does not have POS access.");
    }
    return { next, token, lastSessionEndedAt };
  }, []);

  const startSession = useCallback(({ next, token, lastSessionEndedAt }) => {
    TokenService.save({ token, expiry: Date.now() + INACTIVITY_TIMEOUT, user: next });
    setUser(next);

    // Show discipline reminder if last session ended more than 6 hours ago
    if (lastSessionEndedAt && Date.now() - new Date(lastSessionEndedAt).getTime() > SIX_HOURS_MS) {
      setShowDisciplineReminder(true);
    }
    return next;
  }, []);

  // Login Handler
  const login = useCallback(async (pin) => startSession(await signIn(pin)), [signIn, startSession]);

  /**
   * Quick user switch on a shared till: the new PIN is checked first, so a
   * wrong PIN leaves the current user signed in. Then the current session is
   * closed (as a logout) and the new one starts, without reloading the page.
   */
  const switchUser = useCallback(
    async (pin) => {
      const session = await signIn(pin);
      if (session.next.id !== user?.id) await logoutSession("logout");
      return startSession(session);
    },
    [signIn, startSession, user?.id],
  );

  // Logout Handler
  const logout = useCallback(async () => {
    await logoutSession("logout");
    TokenService.clear();
    setUser(null);
    window.location.replace("/");
  }, []);

  useInactivityTimeout(logout);

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: !!user,
        login,
        logout,
        switchUser,
        loading: false,
      }}
    >
      {children}
      {showDisciplineReminder && (
        <BillDisciplineModal onClose={() => setShowDisciplineReminder(false)} />
      )}
    </AuthContext.Provider>
  );
};
