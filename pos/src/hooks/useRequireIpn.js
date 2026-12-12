import { useEffect, useState } from "react";
import { getCachedSettings, loadSettings } from "@/services/settings.service";

// Owner setting (ERP → Accounting → M-Pesa). The API enforces it regardless,
// this only hides the typed M-Pesa input.
const isRequired = (settings) => settings.mpesa_require_ipn === "true";

/** true when M-Pesa must be matched to a KCB notification (no typed amounts). */
export const useRequireIpn = () => {
  const [requireIpn, setRequireIpn] = useState(() => isRequired(getCachedSettings()));
  useEffect(() => {
    let alive = true;
    loadSettings().then((s) => alive && setRequireIpn(isRequired(s)));
    return () => {
      alive = false;
    };
  }, []);
  return requireIpn;
};
