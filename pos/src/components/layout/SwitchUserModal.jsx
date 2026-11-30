import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Delete, Loader2, UserRound, X } from "lucide-react";
import toast from "react-hot-toast";
import { useAuth } from "@/hooks/useAuth";
import { titleCase } from "@/utils/common";

const MAX_PIN = 8;
const MIN_PIN = 4;

/**
 * Quick user switch on a shared till: the next person types their PIN and
 * takes over without a full logout. A wrong PIN keeps the current user.
 * Keyboard: digits, Backspace, Enter, Esc.
 */
const SwitchUserModal = ({ onClose }) => {
  const { user, switchUser } = useAuth();
  const currentId = user?.id;
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const press = useCallback(
    (d) => {
      if (busy) return;
      setError("");
      setPin((p) => (p.length < MAX_PIN ? p + d : p));
    },
    [busy],
  );
  const back = useCallback(() => !busy && setPin((p) => p.slice(0, -1)), [busy]);

  const submit = useCallback(async () => {
    if (busy || pin.length < MIN_PIN) return;
    setBusy(true);
    try {
      const next = await switchUser(pin);
      toast.success(next.id === currentId ? "Still signed in" : `Signed in as ${titleCase(next.name)}`);
      onClose();
    } catch (err) {
      setError(err?.message?.startsWith("Access denied") ? err.message : "Wrong PIN or inactive user");
      setPin("");
      setBusy(false);
    }
  }, [busy, pin, switchUser, currentId, onClose]);

  useEffect(() => {
    const onKey = (e) => {
      if (/^[0-9]$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") back();
      else if (e.key === "Enter") submit();
      else if (e.key === "Escape") onClose();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [press, back, submit, onClose]);

  const key =
    "h-14 rounded-xl text-2xl font-bold bg-gray-800 hover:bg-gray-700 transition-colors active:scale-95 touch-manipulation disabled:opacity-50";

  return createPortal(
    <div
      className="fixed inset-0 z-60 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => e.target === e.currentTarget && !busy && onClose()}
    >
      <div className="w-full sm:max-w-xs bg-gray-900 border-2 border-yellow-400/40 rounded-t-2xl sm:rounded-2xl p-4 space-y-4 text-white shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="font-semibold flex items-center gap-2">
              <UserRound size={18} className="text-yellow-400" /> Switch user
            </p>
            <p className="text-xs text-gray-400 mt-0.5">
              {titleCase(user?.name)} is signed in. Next person, enter your PIN.
            </p>
          </div>
          <button onClick={onClose} disabled={busy} className="p-1.5 rounded-lg hover:bg-gray-800 text-gray-400" aria-label="Close">
            <X size={20} />
          </button>
        </div>

        {/* PIN dots */}
        <div className="flex justify-center gap-2.5 py-2" aria-label={`${pin.length} digits entered`}>
          {Array.from({ length: Math.max(MIN_PIN, pin.length) }).map((_, i) => (
            <span
              key={i}
              className={`w-3.5 h-3.5 rounded-full border-2 ${
                i < pin.length ? "bg-yellow-400 border-yellow-400" : "border-gray-600"
              }`}
            />
          ))}
        </div>
        {error && <p className="text-center text-sm text-red-400 -mt-2">{error}</p>}

        <div className="grid grid-cols-3 gap-2">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
            <button key={d} onClick={() => press(d)} disabled={busy} className={key}>
              {d}
            </button>
          ))}
          <button onClick={() => setPin("")} disabled={busy} className={`${key} text-base text-gray-300`}>
            Clear
          </button>
          <button onClick={() => press("0")} disabled={busy} className={key}>
            0
          </button>
          <button onClick={back} disabled={busy} className={`${key} flex items-center justify-center`} aria-label="Delete">
            <Delete size={22} />
          </button>
        </div>

        <button
          onClick={submit}
          disabled={busy || pin.length < MIN_PIN}
          className="w-full h-14 rounded-xl bg-yellow-500 hover:bg-yellow-400 text-gray-900 font-bold text-lg disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
        >
          {busy && <Loader2 size={20} className="animate-spin" />}
          {busy ? "Checking…" : "Switch"}
        </button>
      </div>
    </div>,
    document.body,
  );
};

export default SwitchUserModal;
