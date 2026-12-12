import { useEffect, useState } from "react";
import { getCachedSettings, loadSettings } from "@/services/settings.service";
import { receiptMessage } from "@/utils/receiptMessage";

/** Footer message for a receipt printed now. */
export const useReceiptMessage = () => {
  const [message, setMessage] = useState(() => receiptMessage(getCachedSettings()));
  useEffect(() => {
    let alive = true;
    loadSettings().then((s) => alive && setMessage(receiptMessage(s)));
    return () => {
      alive = false;
    };
  }, []);
  return message;
};
