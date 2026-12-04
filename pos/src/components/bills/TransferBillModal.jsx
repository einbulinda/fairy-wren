import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowRightLeft, Delete, Loader2, Send, UserRound, X } from "lucide-react";
import toast from "react-hot-toast";
import { BillsService } from "@/services/bills.service";
import { useBillOwners } from "@/hooks/useBillOwners";
import { titleCase } from "@/utils/common";
import { MAX_BILL_TRANSFERS, transfersLeft } from "@/utils/billTransfer";

const MIN_PIN = 4;
const MAX_PIN = 8;

const errText = (err, fallback) => err?.error?.message || err?.message || fallback;

/** Digits pad with dots; keyboard digits / Backspace / Enter work while `active`. */
const PinPad = ({ pin, setPin, onSubmit, busy, active }) => {
  const press = useCallback((d) => !busy && setPin((p) => (p.length < MAX_PIN ? p + d : p)), [busy, setPin]);
  const back = useCallback(() => !busy && setPin((p) => p.slice(0, -1)), [busy, setPin]);

  useEffect(() => {
    if (!active) return undefined;
    const onKey = (e) => {
      if (/^[0-9]$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") back();
      else if (e.key === "Enter") onSubmit();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, press, back, onSubmit]);

  const key =
    "h-12 rounded-xl text-xl font-bold bg-gray-800 hover:bg-gray-700 transition-colors active:scale-95 disabled:opacity-50";
  return (
    <div className="space-y-3">
      <div className="flex justify-center gap-2.5 py-1">
        {Array.from({ length: Math.max(MIN_PIN, pin.length) }).map((_, i) => (
          <span
            key={i}
            className={`w-3 h-3 rounded-full border-2 ${i < pin.length ? "bg-yellow-400 border-yellow-400" : "border-gray-600"}`}
          />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <button key={d} onClick={() => press(d)} disabled={busy} className={key}>
            {d}
          </button>
        ))}
        <button onClick={() => setPin("")} disabled={busy} className={`${key} text-sm text-gray-300`}>
          Clear
        </button>
        <button onClick={() => press("0")} disabled={busy} className={key}>
          0
        </button>
        <button onClick={back} disabled={busy} className={`${key} flex items-center justify-center`} aria-label="Delete">
          <Delete size={20} />
        </button>
      </div>
    </div>
  );
};

/**
 * Move a bill to another waiter (the bill's debt goes with it).
 *
 * mode "request": pick the new owner; they enter their PIN now (done at once)
 *                 or the request waits for their PIN or an Owner's approval.
 * mode "pending": a request is waiting; the new owner accepts with their PIN,
 *                 or it is cancelled.
 */
const TransferBillModal = ({ bill, mode, onClose, onDone }) => {
  const owners = useBillOwners();
  const pending = bill.pending_transfer;
  const currentOwnerId = bill.owner_id ?? bill.owner_user?.id ?? bill.created_by_user?.id;

  const [target, setTarget] = useState(null); // { id, name }
  const [note, setNote] = useState("");
  const [step, setStep] = useState(mode === "pending" ? "pin" : "pick"); // pick | pin
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const newOwner = mode === "pending" ? pending?.to_user : target;
  const left = transfersLeft(bill);
  const used = MAX_BILL_TRANSFERS - left;
  const choices = owners.filter((o) => o.id !== currentOwnerId);

  const finish = (msg) => {
    toast.success(msg);
    onDone?.();
    onClose();
  };

  const submitPin = useCallback(async () => {
    if (busy || pin.length < MIN_PIN) return;
    setBusy(true);
    setError("");
    try {
      if (mode === "pending") await BillsService.acceptTransfer(pending.id, pin);
      else await BillsService.transferOwner(bill.id, { toUserId: target.id, pin, note: note.trim() || undefined });
      finish(`Bill now belongs to ${titleCase(newOwner?.name)}`);
    } catch (err) {
      setError(errText(err, "Could not transfer the bill"));
      setPin("");
      setBusy(false);
    }
    // finish/newOwner are derived from props and state read here
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, pin, mode, pending, bill.id, target, note]);

  const sendForApproval = async () => {
    if (busy || !target) return;
    setBusy(true);
    setError("");
    try {
      await BillsService.transferOwner(bill.id, { toUserId: target.id, note: note.trim() || undefined });
      finish(`Transfer to ${titleCase(target.name)} sent: waiting for their PIN or an Owner's approval`);
    } catch (err) {
      setError(errText(err, "Could not send the transfer"));
      setBusy(false);
    }
  };

  const cancelPending = async () => {
    if (busy || !pending) return;
    setBusy(true);
    try {
      await BillsService.cancelTransfer(pending.id);
      finish("Transfer cancelled");
    } catch (err) {
      setError(errText(err, "Could not cancel the transfer"));
      setBusy(false);
    }
  };

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && !busy && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  return createPortal(
    <div
      className="fixed inset-0 z-60 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => e.target === e.currentTarget && !busy && onClose()}
    >
      <div className="w-full sm:max-w-sm bg-gray-900 border-2 border-purple-500/30 rounded-t-2xl sm:rounded-2xl p-4 space-y-3 text-white shadow-2xl max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-semibold flex items-center gap-2">
              <ArrowRightLeft size={18} className="text-purple-300" /> Transfer bill
            </p>
            <p className="text-xs text-gray-400 mt-0.5 truncate">
              {titleCase(bill.customer_name)} · <span className="font-mono">{bill.invoice_number}</span> · now{" "}
              {titleCase(bill.owner_user?.name || bill.created_by_user?.name) || "—"}
            </p>
          </div>
          <button onClick={onClose} disabled={busy} className="p-1.5 rounded-lg hover:bg-gray-800 text-gray-400" aria-label="Close">
            <X size={20} />
          </button>
        </div>

        <p className={`text-xs ${left > 0 ? "text-gray-400" : "text-red-300"}`}>
          {left > 0
            ? `Transfer ${used + 1} of ${MAX_BILL_TRANSFERS} for this bill${left === 1 ? ": the last one allowed" : ""}.`
            : `This bill has already changed owner ${MAX_BILL_TRANSFERS} times, the most allowed.`}
        </p>

        {step === "pick" && left === 0 && (
          <button onClick={onClose} className="w-full h-11 rounded-xl bg-gray-800 hover:bg-gray-700 text-sm font-semibold">
            Close
          </button>
        )}

        {step === "pick" && left > 0 && (
          <>
            <p className="text-sm text-gray-300">Who is taking over this table? The bill's debt goes with it.</p>
            <div className="grid grid-cols-2 gap-2 max-h-56 overflow-y-auto">
              {choices.map((o) => (
                <button
                  key={o.id}
                  onClick={() => setTarget(o)}
                  className={`px-3 py-2.5 rounded-lg text-sm text-left border transition-colors ${
                    target?.id === o.id
                      ? "border-yellow-400 bg-yellow-500/15 text-yellow-300"
                      : "border-gray-700 bg-gray-800 hover:bg-gray-700 text-gray-200"
                  }`}
                >
                  <span className="block font-semibold truncate">{titleCase(o.name)}</span>
                  <span className="block text-[10px] uppercase text-gray-500">{o.role}</span>
                </button>
              ))}
              {choices.length === 0 && <p className="col-span-2 text-sm text-gray-500">Loading staff…</p>}
            </div>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={300}
              placeholder="Note (optional), e.g. shift change"
              className="w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-purple-400/60"
            />
            {error && <p className="text-sm text-red-400">{error}</p>}
            <div className="grid gap-2">
              <button
                onClick={() => target && setStep("pin")}
                disabled={!target || busy}
                className="h-12 rounded-xl bg-yellow-500 hover:bg-yellow-400 text-gray-900 font-bold disabled:opacity-40 flex items-center justify-center gap-2"
              >
                <UserRound size={18} /> {target ? `${titleCase(target.name)} enters PIN now` : "Choose the new owner"}
              </button>
              <button
                onClick={sendForApproval}
                disabled={!target || busy}
                className="h-11 rounded-xl bg-gray-800 hover:bg-gray-700 text-sm font-semibold disabled:opacity-40 flex items-center justify-center gap-2"
              >
                {busy ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />} Send for acceptance / Owner approval
              </button>
            </div>
          </>
        )}

        {step === "pin" && newOwner && (
          <>
            <p className="text-sm text-gray-300">
              <span className="font-semibold text-yellow-300">{titleCase(newOwner.name)}</span>, enter your PIN to take over
              this bill.
            </p>
            {mode === "pending" && pending?.requested_by && (
              <p className="text-xs text-gray-500">
                Requested by {titleCase(pending.requested_by.name)}
                {pending.note ? `: "${pending.note}"` : ""}. An Owner can also approve it in ERP.
              </p>
            )}
            <PinPad pin={pin} setPin={setPin} onSubmit={submitPin} busy={busy} active />
            {error && <p className="text-center text-sm text-red-400">{error}</p>}
            <button
              onClick={submitPin}
              disabled={busy || pin.length < MIN_PIN}
              className="w-full h-12 rounded-xl bg-yellow-500 hover:bg-yellow-400 text-gray-900 font-bold disabled:opacity-40 flex items-center justify-center gap-2"
            >
              {busy && <Loader2 size={18} className="animate-spin" />} {busy ? "Checking…" : "Take over the bill"}
            </button>
            {mode === "pending" ? (
              <button
                onClick={cancelPending}
                disabled={busy}
                className="w-full h-10 rounded-xl text-sm text-red-300 hover:bg-red-500/10 disabled:opacity-40"
              >
                Cancel this transfer
              </button>
            ) : (
              <button
                onClick={() => {
                  setStep("pick");
                  setPin("");
                  setError("");
                }}
                disabled={busy}
                className="w-full h-10 rounded-xl text-sm text-gray-400 hover:bg-gray-800 disabled:opacity-40"
              >
                Back
              </button>
            )}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
};

export default TransferBillModal;
