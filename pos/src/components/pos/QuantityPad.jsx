import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Delete, X } from "lucide-react";
import { formatCurrency } from "@/utils/common";

const PRESETS = [2, 3, 4, 6, 12, 24];
const MAX_DIGITS = 3;

/**
 * Quick quantity pad: type or pick how many of a product to add to the round
 * (mode "add"), or what the round line should be (mode "set").
 *
 * Opened by holding (or right-clicking) a product tile, the # button on a
 * tile, or tapping the quantity on a round line. Keyboard: digits, Backspace,
 * Enter, Esc.
 *
 * @param {object} props
 * @param {{ name: string, price: number|string, current_stock?: number }} props.product
 * @param {"add"|"set"} props.mode
 * @param {number} props.inRound   units already in this round (for the stock check)
 * @param {number} [props.initial]
 * @param {(qty: number) => void} props.onConfirm
 * @param {() => void} props.onClose
 */
const QuantityPad = ({ product, mode, inRound = 0, initial, onConfirm, onClose }) => {
  const [value, setValue] = useState(initial ? String(initial) : "");
  const qty = Number(value || 0);
  const price = Number(product.price) || 0;

  // Stock left for this pick: adding → what isn't already in the round.
  const stock = typeof product.current_stock === "number" && product.current_stock >= 0 ? product.current_stock : null;
  const max = stock == null ? null : mode === "add" ? Math.max(0, stock - inRound) : stock;
  const overStock = max != null && qty > max;
  const valid = qty >= 1 && !overStock;

  const press = useCallback((d) => setValue((v) => (v === "0" ? d : (v + d).slice(0, MAX_DIGITS))), []);
  const back = useCallback(() => setValue((v) => v.slice(0, -1)), []);
  const confirm = useCallback(() => valid && onConfirm(qty), [valid, qty, onConfirm]);

  useEffect(() => {
    const onKey = (e) => {
      if (/^[0-9]$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") back();
      else if (e.key === "Enter") confirm();
      else if (e.key === "Escape") onClose();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [press, back, confirm, onClose]);

  const key = "h-14 rounded-xl text-2xl font-bold transition-colors active:scale-95 touch-manipulation";

  return createPortal(
    <div
      className="fixed inset-0 z-60 bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      <div className="w-full sm:max-w-sm bg-gray-900 border-2 border-purple-500/30 rounded-t-2xl sm:rounded-2xl p-4 space-y-3 text-white shadow-2xl">
        {/* Product */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-wide text-purple-300">
              {mode === "add" ? "Add to round" : "Change quantity"}
            </p>
            <p className="font-semibold truncate">{product.name}</p>
            <p className="text-xs text-gray-400">
              {formatCurrency(price)} each
              {max != null && ` · ${max} available`}
              {mode === "add" && inRound > 0 && ` · ${inRound} already in round`}
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-gray-800 text-gray-400" aria-label="Close">
            <X size={20} />
          </button>
        </div>

        {/* Display */}
        <div
          className={`flex items-baseline justify-between rounded-xl px-4 py-3 border-2 ${
            overStock ? "border-red-500/60 bg-red-500/10" : "border-purple-500/30 bg-gray-800/60"
          }`}
        >
          <span className="text-4xl font-extrabold tabular-nums">{value || "0"}</span>
          <span className="text-lg font-bold text-pink-400 tabular-nums">{formatCurrency((qty * price))}</span>
        </div>
        {overStock && <p className="text-xs text-red-400">Only {max} available.</p>}

        {/* Presets */}
        <div className="grid grid-cols-6 gap-1.5">
          {PRESETS.map((n) => (
            <button
              key={n}
              onClick={() => setValue(String(n))}
              disabled={max != null && n > max}
              className={`h-10 rounded-lg text-sm font-bold transition-colors disabled:opacity-30 ${
                qty === n ? "bg-purple-600 text-white" : "bg-gray-800 text-purple-200 hover:bg-gray-700"
              }`}
            >
              ×{n}
            </button>
          ))}
        </div>

        {/* Keypad */}
        <div className="grid grid-cols-3 gap-2">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
            <button key={d} onClick={() => press(d)} className={`${key} bg-gray-800 hover:bg-gray-700`}>
              {d}
            </button>
          ))}
          <button onClick={() => setValue("")} className={`${key} bg-gray-800 hover:bg-gray-700 text-base text-gray-300`}>
            Clear
          </button>
          <button onClick={() => press("0")} className={`${key} bg-gray-800 hover:bg-gray-700`}>
            0
          </button>
          <button onClick={back} className={`${key} bg-gray-800 hover:bg-gray-700 flex items-center justify-center`} aria-label="Delete">
            <Delete size={22} />
          </button>
        </div>

        <button
          onClick={confirm}
          disabled={!valid}
          className="w-full h-14 rounded-xl bg-linear-to-r from-green-600 to-emerald-600 hover:from-green-500 hover:to-emerald-500 font-bold text-lg disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {mode === "add" ? (qty >= 1 ? `Add ${qty}` : "Add") : qty >= 1 ? `Set to ${qty}` : "Set"}
        </button>
      </div>
    </div>,
    document.body,
  );
};

export default QuantityPad;
