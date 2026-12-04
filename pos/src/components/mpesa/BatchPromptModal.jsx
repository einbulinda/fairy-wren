import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Layers, Loader2, X } from "lucide-react";
import MpesaStkPanel from "@/components/mpesa/MpesaStkPanel";
import { MpesaService, mpesaErrorMessage } from "@/services/mpesa.service";
import { formatCurrency, titleCase } from "@/utils/common";

/**
 * One M-Pesa prompt for all of a customer's open bills (Open Bills page,
 * daily checkpoint). Opening it gives the bills a temporary batch reference
 * (FB…): the prompt carries it, and a till payment quoting it is applied to
 * the same bills. The money is split over the bills, oldest first.
 *
 * @param {{ customerName?: string, bills: { id: string }[], onClose: () => void, onPaid?: () => void }} props
 */
const BatchPromptModal = ({ customerName, bills, onClose, onPaid }) => {
  const [batch, setBatch] = useState(null);
  const [error, setError] = useState("");
  const billIds = bills.map((b) => b.id).join(",");

  useEffect(() => {
    let alive = true;
    MpesaService.stkCreateBatch(billIds.split(","))
      .then((b) => alive && setBatch(b))
      .catch((err) => alive && setError(mpesaErrorMessage(err, "Could not prepare the prompt")));
    return () => {
      alive = false;
    };
  }, [billIds]);

  const batchId = batch?.id;
  const paid = useCallback(async () => {
    try {
      if (batchId) setBatch(await MpesaService.stkGetBatch(batchId));
    } catch {
      /* the screen refreshes anyway */
    }
    onPaid?.();
  }, [batchId, onPaid]);

  return createPortal(
    <div
      className="fixed inset-0 bg-black/70 z-60 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="bg-gray-900 border border-gray-700 w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 space-y-3 max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-white font-semibold flex items-center gap-2">
              <Layers size={18} className="text-green-400" /> {titleCase(customerName) || "—"}: all bills
            </p>
            <p className="text-xs text-gray-400">
              {bills.length} bills{batch ? ` · can take ${formatCurrency(batch.payable)}` : ""}
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-gray-800 text-gray-400" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        {error && <p className="text-sm text-red-300">{error}</p>}
        {!batch && !error && (
          <p className="flex items-center gap-2 text-sm text-gray-400 py-4 justify-center">
            <Loader2 size={16} className="animate-spin" /> Preparing the reference…
          </p>
        )}

        {batch && (
          <>
            <div className="rounded-lg border border-green-500/30 bg-gray-800/60 px-3 py-2.5">
              <p className="text-[11px] uppercase text-gray-400">Temporary reference for these bills</p>
              <p className="font-mono text-2xl font-bold text-green-300 tracking-wider">{batch.reference}</p>
              <p className="text-[11px] text-gray-500 mt-0.5">
                On the customer&apos;s M-Pesa message. A till payment quoting it also clears these bills.
              </p>
            </div>

            <div className="rounded-lg border border-gray-700 divide-y divide-gray-700/70">
              {batch.bills.map((b) => (
                <div key={b.billId} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <span className="font-mono text-gray-300">{b.invoiceNumber}</span>
                  <span className={b.payable > 0 ? "text-yellow-400 font-semibold" : "text-green-400"}>
                    {b.payable > 0 ? formatCurrency(b.payable) : "Paid"}
                  </span>
                </div>
              ))}
              <div className="flex items-center justify-between gap-3 px-3 py-2 text-sm font-semibold">
                <span className="text-gray-300">Total</span>
                <span className="text-yellow-400">{formatCurrency(batch.payable)}</span>
              </div>
            </div>

            {batch.payable >= 1 ? (
              <MpesaStkPanel batchId={batch.id} amountToCover={batch.payable} onPaid={paid} />
            ) : (
              <p className="text-sm text-green-400 text-center py-2">All these bills are paid.</p>
            )}
          </>
        )}
      </div>
    </div>,
    document.body,
  );
};

export default BatchPromptModal;
