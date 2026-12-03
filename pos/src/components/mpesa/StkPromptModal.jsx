import { createPortal } from "react-dom";
import { X } from "lucide-react";
import MpesaStkPanel from "@/components/mpesa/MpesaStkPanel";
import { formatCurrency, titleCase } from "@/utils/common";

/**
 * M-Pesa prompt for one bill, as a dialog (Open Bills page, daily checkpoint).
 * @param {{ id: string, customerName?: string, invoiceNumber?: string, payable: number }} props.bill
 */
const StkPromptModal = ({ bill, onClose, onPaid }) =>
  createPortal(
    <div
      className="fixed inset-0 bg-black/70 z-60 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="bg-gray-900 border border-gray-700 w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-white font-semibold">{titleCase(bill.customerName) || "—"}</p>
            <p className="text-xs text-gray-400">
              <span className="font-mono">{bill.invoiceNumber}</span> · can take {formatCurrency(bill.payable)}
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-gray-800 text-gray-400" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <MpesaStkPanel billId={bill.id} amountToCover={bill.payable} onPaid={onPaid} />
      </div>
    </div>,
    document.body,
  );

export default StkPromptModal;
