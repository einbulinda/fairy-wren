import { useCallback, useEffect, useMemo, useState } from "react";
import {
  FolderOpen,
  RefreshCw,
  Search,
  Smartphone,
  X,
  History,
  CalendarRange,
  Clock,
  AlertTriangle,
  Ban,
  Loader2,
  ChevronDown,
  Layers,
  ArrowRightLeft,
} from "lucide-react";
import toast from "react-hot-toast";
import { useAuth } from "@/hooks/useAuth";
import { useAppStore } from "@/store/app.store";
import { BillsService } from "@/services/bills.service";
import { MpesaService } from "@/services/mpesa.service";
import StkModal from "@/components/mpesa/StkPromptModal";
import BatchPromptModal from "@/components/mpesa/BatchPromptModal";
import TransferBillModal from "@/components/bills/TransferBillModal";
import { toTransferBill, transfersLeft, voidExpired } from "@/utils/billTransfer";
import { groupBillsByCustomer } from "@/utils/billGroups";
import { canSendStk } from "@/utils/mpesa";
import { formatCurrency, titleCase } from "@/utils/common";

/* ── dates (EAT calendar days, YYYY-MM-DD) ─────────────────────────────── */

const ymd = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Nairobi" }).format(d);
const addDays = (s, n) => {
  const d = new Date(`${s}T12:00:00+03:00`);
  d.setUTCDate(d.getUTCDate() + n);
  return ymd(d);
};
const today = () => ymd(new Date());

const PRESETS = [
  { id: "today", label: "Today", range: () => [today(), today()] },
  { id: "yesterday", label: "Yesterday", range: () => [addDays(today(), -1), addDays(today(), -1)] },
  { id: "7d", label: "Last 7 days", range: () => [addDays(today(), -6), today()] },
  { id: "month", label: "This month", range: () => [`${today().slice(0, 8)}01`, today()] },
];

const fmtDay = (s) =>
  new Date(`${s}T12:00:00+03:00`).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Africa/Nairobi",
  });

const fmtOpened = (iso) =>
  new Date(iso).toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Nairobi",
  });

/** Bills open this long need attention (warning colours, own total and filter). */
const OLD_BILL_DAYS = 7;

const ageDays = (billDate) =>
  Math.round((new Date(`${today()}T12:00:00+03:00`) - new Date(`${billDate}T12:00:00+03:00`)) / 86400000);

const PROMPT_LABEL = {
  pending: ["Prompt waiting", "bg-sky-500/20 text-sky-300"],
  waiting: ["Prompt waiting", "bg-sky-500/20 text-sky-300"],
  paid: ["Prompt paid", "bg-green-500/20 text-green-400"],
  cancelled: ["Prompt cancelled", "bg-gray-600/40 text-gray-300"],
  failed: ["Prompt failed", "bg-red-500/20 text-red-400"],
  no_response: ["No answer to prompt", "bg-gray-600/40 text-gray-300"],
  request_failed: ["Prompt not sent", "bg-red-500/20 text-red-400"],
};

/* ── pieces ────────────────────────────────────────────────────────────── */

const SummaryCard = ({ icon, label, count, amount, note, tone }) => (
  <div className="bg-gray-800 border border-gray-700 rounded-xl p-3">
    <p className="text-[11px] uppercase tracking-wide text-gray-400 flex items-center gap-1.5">
      {icon} {label}
    </p>
    <p className={`text-lg font-bold ${tone}`}>{formatCurrency(amount)}</p>
    <p className="text-xs text-gray-500">
      {count} bill{count === 1 ? "" : "s"}
      {note ? ` · ${note}` : ""}
    </p>
  </div>
);

const BillRow = ({ bill, canPrompt, onPrompt, canVoid, onVoid, onTransfer }) => {
  const days = ageDays(bill.billDate);
  const old = days >= OLD_BILL_DAYS;
  const veryOld = days >= OLD_BILL_DAYS * 4;
  const prompt = bill.lastPrompt && PROMPT_LABEL[bill.lastPrompt.status];
  return (
    <div
      className={`bg-gray-800 border rounded-xl p-3 flex flex-col sm:flex-row sm:items-center gap-3 ${
        veryOld ? "border-red-500/50" : old ? "border-amber-500/50" : "border-gray-700"
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-white font-semibold truncate">{titleCase(bill.customerName) || "—"}</p>
          <span className="font-mono text-xs text-gray-400">{bill.invoiceNumber}</span>
          {bill.status === "awaiting_confirmation" && (
            <span className="px-2 py-0.5 rounded-full text-[11px] bg-orange-500/20 text-orange-400">Awaiting confirmation</span>
          )}
          {prompt && <span className={`px-2 py-0.5 rounded-full text-[11px] ${prompt[1]}`}>{prompt[0]}</span>}
          {bill.pendingTransfer && (
            <button
              onClick={() => onTransfer?.(bill, "pending")}
              title="Accept with the new owner's PIN, or cancel"
              className="px-2 py-0.5 rounded-full text-[11px] bg-purple-500/20 text-purple-300 hover:bg-purple-500/30 flex items-center gap-1"
            >
              <ArrowRightLeft size={11} /> Moving to {titleCase(bill.pendingTransfer.to_user?.name)}
            </button>
          )}
          {old && (
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] flex items-center gap-1 ${
                veryOld ? "bg-red-500/20 text-red-400" : "bg-amber-500/20 text-amber-400"
              }`}
            >
              <AlertTriangle size={11} /> Open {days} days
            </span>
          )}
        </div>
        <p className="text-xs text-gray-500 mt-0.5">
          Opened {fmtOpened(bill.createdAt)}
          {days > 0 && ` · ${days} day${days === 1 ? "" : "s"} ago`}
          {bill.servedBy && ` · ${titleCase(bill.servedBy)}`}
          {bill.enteredBy && bill.enteredBy !== bill.servedBy && ` (entered by ${titleCase(bill.enteredBy)})`}
        </p>
        <p className="text-xs text-gray-400 mt-1">
          Total {formatCurrency(bill.total)}
          {bill.paid > 0 && ` · Paid ${formatCurrency(bill.paid)}`}
          {bill.pending > 0 && ` · Being confirmed ${formatCurrency(bill.pending)}`}
        </p>
      </div>
      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
        <div className="text-right">
          <p className="text-[11px] uppercase text-gray-500">Balance</p>
          <p className="text-base font-bold text-yellow-400">{formatCurrency(bill.balance)}</p>
        </div>
        {canPrompt && bill.payable >= 1 && (
          <button
            onClick={() => onPrompt(bill)}
            className="flex items-center gap-1.5 px-3 py-2 bg-green-600 hover:bg-green-700 rounded-lg text-sm font-semibold text-white"
          >
            <Smartphone size={16} /> M-Pesa prompt
          </button>
        )}
        {onTransfer && !bill.pendingTransfer && transfersLeft(bill) > 0 && (
          <button
            onClick={() => onTransfer(bill, "request")}
            title={`Move this bill and its debt to another waiter (${transfersLeft(bill)} transfer${transfersLeft(bill) === 1 ? "" : "s"} left)`}
            aria-label={`Transfer ${bill.invoiceNumber}`}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm font-semibold text-purple-200 bg-purple-500/15 hover:bg-purple-500/25"
          >
            <ArrowRightLeft size={16} /> Transfer
          </button>
        )}
        {canVoid && !voidExpired(bill) && (
          <button
            onClick={() => onVoid(bill)}
            title="Void this bill"
            aria-label={`Void ${bill.invoiceNumber}`}
            className="p-2 rounded-lg text-gray-400 hover:text-red-400 hover:bg-red-500/10 transition-colors"
          >
            <Ban size={18} />
          </button>
        )}
      </div>
    </div>
  );
};

/**
 * A customer's open bills as one card: their total, one M-Pesa prompt for all
 * of them (temporary batch reference), and each bill with its own prompt.
 */
const CustomerBills = ({ group, canPrompt, onPrompt, onPromptAll, canVoid, onVoid, onTransfer }) => {
  const [open, setOpen] = useState(false);
  const balance = group.bills.reduce((t, b) => t + b.balance, 0);
  const promptable = group.bills.filter((b) => b.payable >= 1);
  const promptableTotal = promptable.reduce((t, b) => t + b.payable, 0);
  const oldest = Math.max(...group.bills.map((b) => ageDays(b.billDate)));
  const old = oldest >= OLD_BILL_DAYS;
  const veryOld = oldest >= OLD_BILL_DAYS * 4;

  return (
    <div
      className={`bg-gray-900/60 border rounded-xl overflow-hidden ${
        veryOld ? "border-red-500/50" : old ? "border-amber-500/50" : "border-gray-700"
      }`}
    >
      {/* Header: the customer's totals, tinted to set it apart from the bills */}
      <div className="p-3 flex flex-col sm:flex-row sm:items-center gap-3 bg-yellow-500/10">
        <button onClick={() => setOpen((o) => !o)} className="min-w-0 flex-1 text-left" aria-expanded={open}>
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-white font-semibold truncate">{titleCase(group.name) || "—"}</p>
            <span className="px-2 py-0.5 rounded-full bg-gray-700 text-[11px] font-medium text-gray-300">
              {group.bills.length} bills
            </span>
            {old && (
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] flex items-center gap-1 ${
                  veryOld ? "bg-red-500/20 text-red-400" : "bg-amber-500/20 text-amber-400"
                }`}
              >
                <AlertTriangle size={11} /> Oldest open {oldest} days
              </span>
            )}
            <ChevronDown size={16} className={`text-gray-400 transition-transform ${open ? "rotate-180" : ""}`} />
          </div>
          <p className="text-xs text-gray-500 mt-0.5 font-mono truncate">
            {group.bills.map((b) => b.invoiceNumber).join(" · ")}
          </p>
        </button>
        <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
          <div className="text-right">
            <p className="text-[11px] uppercase text-gray-500">Total balance</p>
            <p className="text-base font-bold text-yellow-400">{formatCurrency(balance)}</p>
          </div>
          {canPrompt && promptable.length >= 2 && (
            <button
              onClick={() => onPromptAll(group, promptable)}
              title="One M-Pesa prompt for all these bills, split oldest first"
              className="flex items-center gap-1.5 px-3 py-2 bg-green-600 hover:bg-green-700 rounded-lg text-sm font-semibold text-white"
            >
              <Layers size={16} /> Prompt all {formatCurrency(promptableTotal)}
            </button>
          )}
        </div>
      </div>
      {open && (
        <div className="border-t border-yellow-500/20 py-2 pr-2 pl-3">
          <div className="grid gap-2 pl-3 border-l-2 border-yellow-500/30">
          {group.bills.map((b) => (
              <BillRow
                key={b.id}
                bill={b}
                canPrompt={canPrompt}
                onPrompt={onPrompt}
                canVoid={canVoid}
                onVoid={onVoid}
                onTransfer={onTransfer}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

/** Bills grouped by customer: one card per customer with two or more bills. */
const GroupedBills = ({ bills, ...rest }) => (
  <div className="grid gap-2 xl:grid-cols-2">
    {groupBillsByCustomer(bills).map((g) =>
      g.bills.length === 1 ? (
        <BillRow
          key={g.key}
          bill={g.bills[0]}
          canPrompt={rest.canPrompt}
          onPrompt={rest.onPrompt}
          canVoid={rest.canVoid}
          onVoid={rest.onVoid}
          onTransfer={rest.onTransfer}
        />
      ) : (
        <CustomerBills key={g.key} group={g} {...rest} />
      ),
    )}
  </div>
);

const Section = ({ title, subtitle, group, empty, children }) => (
  <section className="space-y-2">
    <div className="flex items-end justify-between gap-3 border-b border-gray-700 pb-1.5">
      <div>
        <h2 className="text-sm font-semibold text-white">{title}</h2>
        <p className="text-xs text-gray-500">{subtitle}</p>
      </div>
      <p className="text-sm text-gray-300 shrink-0">
        {group.count} · <span className="font-semibold text-yellow-400">{formatCurrency(group.balance)}</span>
      </p>
    </div>
    {group.bills.length === 0 ? <p className="text-sm text-gray-500 py-4 text-center">{empty}</p> : children}
  </section>
);

/** Void a bill with a reason (kept in the audit log). */
const VoidModal = ({ bill, onClose, onVoided }) => {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ok = reason.trim().length >= 5;

  const submit = async () => {
    if (!ok || busy) return;
    setBusy(true);
    setError("");
    try {
      await BillsService.void(bill.id, undefined, reason.trim());
      toast.success(`${titleCase(bill.customerName) || bill.invoiceNumber}'s bill voided`);
      onVoided();
    } catch (err) {
      setError(err?.error?.message || err?.message || "Could not void the bill");
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 bg-black/70 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
      onClick={(e) => e.target === e.currentTarget && !busy && onClose()}
    >
      <div className="bg-gray-900 border border-red-500/40 w-full sm:max-w-md rounded-t-2xl sm:rounded-2xl p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-white font-semibold flex items-center gap-2">
              <Ban size={18} className="text-red-400" /> Void bill
            </p>
            <p className="text-xs text-gray-400">
              {titleCase(bill.customerName) || "—"} · <span className="font-mono">{bill.invoiceNumber}</span> · balance{" "}
              {formatCurrency(bill.balance)}
            </p>
          </div>
          <button onClick={onClose} disabled={busy} className="p-1.5 rounded-lg hover:bg-gray-800 text-gray-400" aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <div className="text-xs text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
          Voiding cancels the whole sale: the items go back into stock and the sale is removed from the accounts. Use it
          for bills opened by mistake, not for drinks that were served and not paid.
        </div>
        <label className="block text-sm text-gray-300">
          Reason
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            maxLength={300}
            autoFocus
            placeholder="e.g. Duplicate bill, opened by mistake"
            className="mt-1 w-full bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-red-400/60"
          />
        </label>
        {error && <p className="text-sm text-red-400">{error}</p>}
        <div className="flex gap-2">
          <button onClick={onClose} disabled={busy} className="flex-1 py-2.5 rounded-lg bg-gray-800 hover:bg-gray-700 text-sm font-semibold">
            Cancel
          </button>
          <button
            onClick={submit}
            disabled={!ok || busy}
            className="flex-1 py-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-sm font-semibold text-white disabled:opacity-40 flex items-center justify-center gap-2"
          >
            {busy && <Loader2 size={16} className="animate-spin" />} Void bill
          </button>
        </div>
      </div>
    </div>
  );
};

/* ── screen ────────────────────────────────────────────────────────────── */

const OpenBillsView = () => {
  const { user } = useAuth();
  const billsReloadTrigger = useAppStore((s) => s.billsReloadTrigger);
  const mpesaReloadTrigger = useAppStore((s) => s.mpesaReloadTrigger);

  const [range, setRange] = useState(() => [today(), today()]);
  const [preset, setPreset] = useState("today");
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [q, setQ] = useState("");
  const [stkEnabled, setStkEnabled] = useState(false);
  const [promptBill, setPromptBill] = useState(null);
  const [promptGroup, setPromptGroup] = useState(null); // { name, bills }
  const [voidBill, setVoidBill] = useState(null);
  const [transfer, setTransfer] = useState(null); // { bill, mode: "request" | "pending" }
  const openTransfer = (b, mode) =>
    setTransfer({ mode, bill: toTransferBill(b, b.ownerUser ?? { id: b.ownerId, name: b.servedBy }) });
  const [onlyOld, setOnlyOld] = useState(false);
  const canVoid = ["owner", "admin"].includes(user?.role) || !!user?.permissions?.includes("approve_payments");

  const allowPrompt = canSendStk(user);

  useEffect(() => {
    if (!allowPrompt) return undefined;
    let alive = true;
    MpesaService.stkConfig()
      .then((c) => alive && setStkEnabled(!!c?.enabled))
      .catch(() => alive && setStkEnabled(false));
    return () => {
      alive = false;
    };
  }, [allowPrompt]);

  const [from, to] = range;
  const load = useCallback(async () => {
    setLoading(true);
    try {
      setData(await BillsService.openSummary({ from, to }));
      setError("");
    } catch (err) {
      setError(err?.error?.message || err?.message || "Could not load open bills");
    } finally {
      setLoading(false);
    }
  }, [from, to]);

  useEffect(() => {
    load();
  }, [load, billsReloadTrigger, mpesaReloadTrigger]);

  const pickPreset = (p) => {
    setPreset(p.id);
    setRange(p.range());
  };
  const setFrom = (v) => {
    setPreset(null);
    setRange(([, t]) => [v, v > t ? v : t]);
  };
  const setTo = (v) => {
    setPreset(null);
    setRange(([f]) => [v < f ? v : f, v]);
  };

  const filterGroup = useCallback(
    (group) => {
      if (!group) return { count: 0, balance: 0, bills: [] };
      const term = q.trim().toLowerCase();
      if (!term && !onlyOld) return group;
      const bills = group.bills.filter(
        (b) =>
          (!onlyOld || ageDays(b.billDate) >= OLD_BILL_DAYS) &&
          (!term || [b.customerName, b.invoiceNumber, b.servedBy].join(" ").toLowerCase().includes(term)),
      );
      return { ...group, count: bills.length, balance: bills.reduce((s, b) => s + b.balance, 0), bills };
    },
    [q, onlyOld],
  );
  const carried = useMemo(() => filterGroup(data?.carriedForward), [data, filterGroup]);
  const inRange = useMemo(() => filterGroup(data?.inRange), [data, filterGroup]);

  const canPrompt = allowPrompt && stkEnabled;
  const t = data?.totals;
  const oldBills = useMemo(
    () =>
      [...(data?.carriedForward?.bills || []), ...(data?.inRange?.bills || [])].filter(
        (b) => ageDays(b.billDate) >= OLD_BILL_DAYS,
      ),
    [data],
  );
  const oldBalance = oldBills.reduce((sum, b) => sum + b.balance, 0);
  const pendingNote = (g) => (g?.pending > 0 ? `${formatCurrency(g.pending)} being confirmed` : null);

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="text-lg font-bold text-white flex items-center gap-2">
            <FolderOpen size={20} className="text-yellow-400" /> Open Bills
          </h1>
          <p className="text-sm text-gray-400 mt-0.5">
            Bills still open, opened {from === to ? `on ${fmtDay(from)}` : `${fmtDay(from)} – ${fmtDay(to)}`}, and
            those carried forward from before
          </p>
        </div>
        <button
          onClick={load}
          disabled={loading}
          className="flex items-center gap-2 px-3 py-2 bg-gray-700 hover:bg-gray-600 rounded-lg text-sm disabled:opacity-50"
        >
          <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
          <span className="hidden sm:inline">Refresh</span>
        </button>
      </div>

      {/* Range */}
      <div className="flex flex-col lg:flex-row lg:items-center gap-2">
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              onClick={() => pickPreset(p)}
              className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                preset === p.id ? "bg-yellow-500 text-gray-900" : "bg-gray-800 text-gray-300 hover:bg-gray-700"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2 lg:ml-auto">
          <input
            type="date"
            value={from}
            max={today()}
            onChange={(e) => e.target.value && setFrom(e.target.value)}
            className="bg-gray-800 border border-gray-700 rounded-lg px-2 py-1.5 text-sm text-white"
            aria-label="From"
          />
          <span className="text-gray-500 text-sm">to</span>
          <input
            type="date"
            value={to}
            max={today()}
            onChange={(e) => e.target.value && setTo(e.target.value)}
            className="bg-gray-800 border border-gray-700 rounded-lg px-2 py-1.5 text-sm text-white"
            aria-label="To"
          />
        </div>
      </div>

      {/* Totals */}
      {data && (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2">
          <SummaryCard
            icon={<History size={13} />}
            label={`Carried forward (before ${fmtDay(from)})`}
            count={data.carriedForward.count}
            amount={data.carriedForward.balance}
            note={pendingNote(data.carriedForward)}
            tone="text-orange-400"
          />
          <SummaryCard
            icon={<CalendarRange size={13} />}
            label="New in range"
            count={data.inRange.count}
            amount={data.inRange.balance}
            note={pendingNote(data.inRange)}
            tone="text-yellow-400"
          />
          <SummaryCard icon={<Clock size={13} />} label="Total still owed" count={t.count} amount={t.balance} note={pendingNote(t)} tone="text-white" />
          <button
            onClick={() => setOnlyOld((v) => !v)}
            className={`text-left rounded-xl transition-colors ${onlyOld ? "ring-2 ring-red-400" : ""}`}
            title={onlyOld ? "Show all bills" : `Show only bills open ${OLD_BILL_DAYS}+ days`}
          >
            <SummaryCard
              icon={<AlertTriangle size={13} />}
              label={`Open ${OLD_BILL_DAYS}+ days${onlyOld ? " · showing only these" : ""}`}
              count={oldBills.length}
              amount={oldBalance}
              note={oldBills.length ? (onlyOld ? "tap to show all" : "tap to show only these") : null}
              tone={oldBills.length ? "text-red-400" : "text-gray-300"}
            />
          </button>
        </div>
      )}
      {data?.afterRange?.count > 0 && (
        <p className="text-xs text-gray-500">
          Not included: {data.afterRange.count} open bill{data.afterRange.count === 1 ? "" : "s"} opened after{" "}
          {fmtDay(to)} ({formatCurrency(data.afterRange.balance)}).
        </p>
      )}

      <div className="relative">
        <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-500" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search customer, invoice number or waiter"
          className="w-full bg-gray-800 border border-gray-700 rounded-lg pl-9 pr-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-yellow-400/50"
        />
      </div>

      {error && <div className="bg-red-500/10 border border-red-500/30 text-red-300 rounded-lg px-4 py-3 text-sm">{error}</div>}

      {!data && loading ? (
        <div className="flex items-center justify-center py-16 text-gray-400 text-sm">Loading…</div>
      ) : (
        data && (
          <div className="space-y-6">
            <Section
              title="New in range"
              subtitle={from === to ? `Opened on ${fmtDay(from)}` : `Opened ${fmtDay(from)} – ${fmtDay(to)}`}
              group={inRange}
              empty={q ? "No bills match" : "No open bills were opened in this range"}
            >
              <GroupedBills
                bills={inRange.bills}
                canPrompt={canPrompt}
                onPrompt={setPromptBill}
                onPromptAll={(g, bills) => setPromptGroup({ name: g.name, bills })}
                canVoid={canVoid}
                onVoid={setVoidBill}
                onTransfer={openTransfer}
              />
            </Section>
            <Section
              title="Carried forward"
              subtitle={`Opened before ${fmtDay(from)} and still open`}
              group={carried}
              empty={q ? "No bills match" : "Nothing carried forward"}
            >
              <GroupedBills
                bills={carried.bills}
                canPrompt={canPrompt}
                onPrompt={setPromptBill}
                onPromptAll={(g, bills) => setPromptGroup({ name: g.name, bills })}
                canVoid={canVoid}
                onVoid={setVoidBill}
                onTransfer={openTransfer}
              />
            </Section>
          </div>
        )
      )}

      {promptBill && <StkModal bill={promptBill} onClose={() => setPromptBill(null)} onPaid={load} />}
      {promptGroup && (
        <BatchPromptModal
          customerName={promptGroup.name}
          bills={promptGroup.bills}
          onClose={() => setPromptGroup(null)}
          onPaid={load}
        />
      )}
      {transfer && (
        <TransferBillModal
          key={`${transfer.bill.id}-${transfer.mode}`}
          bill={transfer.bill}
          mode={transfer.mode}
          onClose={() => setTransfer(null)}
          onDone={load}
        />
      )}
      {voidBill && (
        <VoidModal
          bill={voidBill}
          onClose={() => setVoidBill(null)}
          onVoided={() => {
            setVoidBill(null);
            load();
          }}
        />
      )}
    </div>
  );
};

export default OpenBillsView;
