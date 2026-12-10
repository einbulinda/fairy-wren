/**
 * Customer name for a new bill, with the customer's credit standing.
 *
 * As the name is typed, matching customer profiles (by name or alias) are
 * suggested. Picking one, or typing a name that belongs to exactly one
 * profile, shows the customer's outstanding balance, credit score and any
 * warnings: written-off history (cash only), red or amber score, credit
 * limit, pending bills. A director's profile shows its balance, no warnings.
 *
 * The parent owns the name; this reports the picked profile id and the
 * credit (or null) so the bill can be opened for that customer.
 */
import { useEffect, useRef, useState } from "react";
import { AlertOctagon, AlertTriangle, CheckCircle2, Crown, Banknote, UserRound } from "lucide-react";
import { CustomersService } from "@/services/customers.service";
import { formatCurrency, titleCase } from "@/utils/common";

const BAND = {
  green: { label: "Good payer", icon: CheckCircle2, cls: "text-emerald-400 bg-emerald-500/10 border-emerald-500/30" },
  amber: { label: "Amber", icon: AlertTriangle, cls: "text-amber-400 bg-amber-500/10 border-amber-500/30" },
  red: { label: "Red", icon: AlertOctagon, cls: "text-red-400 bg-red-500/10 border-red-500/30" },
  new: { label: "No history", icon: UserRound, cls: "text-gray-300 bg-gray-500/10 border-gray-500/30" },
};

function BandChip({ band, director }) {
  if (director) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium text-purple-300 bg-purple-500/10 border-purple-500/30">
        <Crown size={11} aria-hidden /> Director
      </span>
    );
  }
  const b = BAND[band] || BAND.new;
  const Icon = b.icon;
  return (
    <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${b.cls}`}>
      <Icon size={11} aria-hidden /> {b.label}
    </span>
  );
}

function CreditPanel({ credit, matchedByName }) {
  const { customer, outstanding, openBills, warnings, cashOnly, avgDaysToPay } = credit;
  return (
    <div className="rounded-xl border border-gray-700/60 bg-gray-800/40 p-3 space-y-2" role="status" aria-live="polite">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-white truncate">{titleCase(customer.name)}</p>
          <p className="text-[11px] text-gray-400">
            {matchedByName ? "Matched by name" : "Customer profile"}
            {avgDaysToPay != null && !customer.isDirector ? ` · pays in ${avgDaysToPay} days on average` : ""}
          </p>
        </div>
        <BandChip band={credit.band} director={customer.isDirector} />
      </div>

      {/* The balance is always shown, directors included */}
      <div className="flex items-baseline justify-between rounded-lg bg-gray-900/60 px-3 py-2">
        <span className="text-xs text-gray-400">Outstanding balance</span>
        <span className={`text-base font-bold tabular-nums ${outstanding > 0 ? "text-white" : "text-gray-400"}`}>
          {outstanding > 0 ? formatCurrency(outstanding) : "Nothing owed"}
          {openBills > 0 && <span className="ml-1 text-[11px] font-normal text-gray-400">on {openBills} bill{openBills === 1 ? "" : "s"}</span>}
        </span>
      </div>
      {customer.creditLimit != null && !customer.isDirector && (
        <p className="text-[11px] text-gray-400 px-1">Credit limit {formatCurrency(customer.creditLimit)}</p>
      )}

      {cashOnly && (
        <div className="flex items-center gap-2 rounded-lg border border-red-500/40 bg-red-500/15 px-3 py-2">
          <Banknote size={16} className="text-red-300 shrink-0" aria-hidden />
          <p className="text-sm font-semibold text-red-200">Cash only advised</p>
        </div>
      )}

      {warnings.length > 0 && (
        <ul className="space-y-1.5">
          {warnings.map((w) => {
            const critical = w.severity === "critical";
            const Icon = critical ? AlertOctagon : AlertTriangle;
            return (
              <li key={w.code} className="flex gap-2">
                <Icon size={14} className={`mt-0.5 shrink-0 ${critical ? "text-red-400" : "text-amber-400"}`} aria-hidden />
                <div>
                  <p className="text-xs font-medium text-white">{w.title}</p>
                  <p className="text-[11px] text-gray-400">{w.detail}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export default function CustomerCreditPicker({
  value, onChange, onCredit, onSubmit, onCancel, disabled,
}) {
  const [suggestions, setSuggestions] = useState([]);
  const [open, setOpen] = useState(false);
  const [highlight, setHighlight] = useState(-1);
  const [picked, setPicked] = useState(null); // profile id chosen from the list
  const [credit, setCredit] = useState(null);
  const [matchedByName, setMatchedByName] = useState(false);
  const [checking, setChecking] = useState(false);
  const onCreditRef = useRef(onCredit);
  onCreditRef.current = onCredit;

  const report = (c, byName) => {
    setCredit(c);
    setMatchedByName(byName);
    onCreditRef.current?.(c);
  };

  // Suggestions and typed-name match, debounced, cancelled when typing on
  useEffect(() => {
    if (picked) return undefined;
    const q = value.trim();
    if (!q) {
      setSuggestions([]);
      report(null, false);
      return undefined;
    }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      setChecking(true);
      try {
        const [list, c] = await Promise.all([
          CustomersService.lookup(q, ctrl.signal),
          CustomersService.creditCheck(q, ctrl.signal),
        ]);
        setSuggestions(list);
        setHighlight(-1);
        report(c, true);
      } catch {
        // A failed check never blocks opening the bill
      } finally {
        if (!ctrl.signal.aborted) setChecking(false);
      }
    }, 250);
    return () => {
      ctrl.abort();
      clearTimeout(t);
    };
  }, [value, picked]);

  const pick = async (s) => {
    setPicked(s.id);
    setOpen(false);
    onChange(titleCase(s.name));
    setChecking(true);
    try {
      report(await CustomersService.credit(s.id), false);
    } catch {
      report(null, false);
    } finally {
      setChecking(false);
    }
  };

  const onType = (text) => {
    if (picked) setPicked(null);
    onChange(text);
    setOpen(true);
  };

  const onKeyDown = (e) => {
    const showing = open && suggestions.length > 0;
    if (e.key === "ArrowDown" && showing) {
      e.preventDefault();
      setHighlight((h) => Math.min(h + 1, suggestions.length - 1));
    } else if (e.key === "ArrowUp" && showing) {
      e.preventDefault();
      setHighlight((h) => Math.max(h - 1, -1));
    } else if (e.key === "Enter") {
      if (showing && highlight >= 0) {
        e.preventDefault();
        pick(suggestions[highlight]);
      } else if (value.trim()) {
        onSubmit?.();
      }
    } else if (e.key === "Escape") {
      if (showing) setOpen(false);
      else onCancel?.();
    }
  };

  const showList = open && !picked && suggestions.length > 0;

  return (
    <div className="space-y-3">
      <div className="relative">
        <input
          type="text"
          placeholder="Customer name or table number"
          value={value}
          onChange={(e) => onType(e.target.value)}
          onKeyDown={onKeyDown}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          autoFocus
          autoComplete="off"
          disabled={disabled}
          role="combobox"
          aria-expanded={showList}
          aria-controls="customer-suggestions"
          aria-autocomplete="list"
          className="w-full px-4 py-3 bg-gray-800/60 border border-purple-500/30 rounded-lg text-white placeholder-gray-500 focus:outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-500/20 transition-all disabled:opacity-50"
          aria-label="Customer name"
        />
        {checking && (
          <div className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 border-2 border-gray-600 border-t-purple-400 rounded-full animate-spin" />
        )}
        {showList && (
          <ul
            id="customer-suggestions"
            role="listbox"
            className="absolute z-10 mt-1 w-full max-h-64 overflow-y-auto rounded-lg border border-gray-700 bg-gray-900 shadow-2xl"
          >
            {suggestions.map((s, i) => (
              <li key={s.id} role="option" aria-selected={i === highlight}>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => pick(s)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 text-left ${
                    i === highlight ? "bg-purple-500/20" : "hover:bg-gray-800"
                  }`}
                >
                  <span className="min-w-0">
                    <span className="block text-sm text-white truncate">{titleCase(s.name)}</span>
                    <span className="block text-[11px] text-gray-400">
                      {s.matchedAlias ? `also "${s.matchedAlias}" · ` : ""}
                      {s.outstanding > 0 ? `owes ${formatCurrency(s.outstanding)}` : "nothing owed"}
                    </span>
                  </span>
                  <BandChip band={s.band} director={s.isDirector} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {credit && <CreditPanel credit={credit} matchedByName={matchedByName} />}
    </div>
  );
}
