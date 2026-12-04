import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import {
  ArrowRightLeft,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ClipboardCheck,
  Loader2,
  ShieldAlert,
  Wallet,
  XCircle,
  HandCoins,
  PackagePlus,
  ArrowLeftRight,
} from "lucide-react";
import { ExchangeApprovals, ReceiptApprovals, StockTakeApprovals } from "@/components/approvals/InventoryApprovals";
import { canSeeApprovals, useApprovalCounts } from "@/hooks/useApprovalCounts";
import {
  useCollectionApprovals,
  useDecideCheckpoint,
  useDecideRecovery,
  useRecoveries,
} from "@/hooks/useCollectionApprovals";
import { useAuth } from "@/hooks/useAuth";
import { useApproveBillTransfer, useBillTransfers, useRejectBillTransfer } from "@/hooks/useBillTransfers";
import { fmt, fmtDateTime } from "@/utils/formatters";

const titleCase = (s) =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

const STATUS_TABS = [
  { key: "pending", label: "Waiting" },
  { key: "approved", label: "Approved" },
  { key: "accepted", label: "Accepted by PIN" },
  { key: "rejected", label: "Rejected" },
];

const STATUS_STYLE = {
  pending: "bg-amber-500/15 text-amber-300",
  approved: "bg-green-500/15 text-green-300",
  accepted: "bg-sky-500/15 text-sky-300",
  rejected: "bg-red-500/15 text-red-300",
  cancelled: "bg-surface-700 text-surface-300",
};

/** One transfer: bill, who it moves from/to, who asked, and the decision buttons. */
const TransferRow = ({ t, onApprove, onReject, busyId }) => {
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const busy = busyId === t.id;

  return (
    <div className="bg-surface-800/50 border border-surface-700 rounded-xl p-4 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <p className="font-semibold text-white">{titleCase(t.customerName) || "—"}</p>
            <span className="font-mono text-xs text-surface-400">{t.invoiceNumber}</span>
            <span className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${STATUS_STYLE[t.status]}`}>{t.status}</span>
          </div>
          <p className="text-sm text-surface-300 mt-1 flex items-center gap-2 flex-wrap">
            <span>{titleCase(t.fromUser?.name)}</span>
            <ArrowRightLeft size={14} className="text-surface-500" />
            <span className="font-semibold text-white">{titleCase(t.toUser?.name)}</span>
          </p>
          <p className="text-xs text-surface-500 mt-1">
            Requested by {titleCase(t.requestedBy?.name)} · {fmtDateTime(t.createdAt)}
            {t.note ? ` · "${t.note}"` : ""}
          </p>
          {t.decidedBy && (
            <p className="text-xs text-surface-500 mt-0.5">
              {t.status === "accepted" ? "Accepted" : titleCase(t.status)} by {titleCase(t.decidedBy.name)} ·{" "}
              {fmtDateTime(t.decidedAt)}
              {t.decisionNote ? ` · "${t.decisionNote}"` : ""}
            </p>
          )}
        </div>
        <div className="sm:text-right shrink-0">
          <p className="text-[11px] uppercase text-surface-500">Balance on bill</p>
          <p className="text-lg font-bold text-amber-300">{fmt(t.balance)}</p>
          <p className="text-xs text-surface-500">of {fmt(t.total)}</p>
        </div>
      </div>

      {t.status === "pending" && !rejecting && (
        <div className="flex gap-2">
          <button
            onClick={() => onApprove(t)}
            disabled={busy}
            className="flex-1 sm:flex-none px-4 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold disabled:opacity-50 flex items-center justify-center gap-2"
          >
            {busy ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />} Approve
          </button>
          <button
            onClick={() => setRejecting(true)}
            disabled={busy}
            className="flex-1 sm:flex-none px-4 py-2 rounded-lg bg-surface-700 hover:bg-surface-600 text-sm font-semibold disabled:opacity-50 flex items-center justify-center gap-2"
          >
            <XCircle size={16} /> Reject
          </button>
        </div>
      )}

      {t.status === "pending" && rejecting && (
        <div className="space-y-2">
          <textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={2}
            maxLength={300}
            autoFocus
            placeholder="Reason (required), e.g. the bill stays with the original waiter"
            className="w-full bg-surface-900 border border-surface-700 rounded-lg px-3 py-2 text-sm text-white placeholder-surface-500 focus:outline-none focus:border-red-400/60"
          />
          <div className="flex gap-2">
            <button
              onClick={() => onReject(t, reason.trim())}
              disabled={busy || reason.trim().length < 3}
              className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-semibold disabled:opacity-40"
            >
              Reject transfer
            </button>
            <button onClick={() => setRejecting(false)} disabled={busy} className="px-4 py-2 rounded-lg text-sm text-surface-300 hover:bg-surface-700">
              Back
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

/* ======================================================
   BILL TRANSFERS
   ====================================================== */

const TransfersPanel = () => {
  const [status, setStatus] = useState("pending");
  const { data: transfers = [], isLoading, isFetching } = useBillTransfers(status);
  const approve = useApproveBillTransfer();
  const reject = useRejectBillTransfer();
  const busyId = approve.isPending ? approve.variables?.id : reject.isPending ? reject.variables?.id : null;

  return (
    <div className="space-y-4">
      <p className="text-sm text-surface-400">
        A transfer is final when the new owner accepts it with their PIN on the POS or an Owner approves it here,
        whichever comes first.
      </p>
      <StatusTabs tabs={STATUS_TABS} value={status} onChange={setStatus} count={status === "pending" ? transfers.length : 0} busy={isFetching} />
      {isLoading ? (
        <div className="py-16 text-center text-surface-400 text-sm">Loading…</div>
      ) : transfers.length === 0 ? (
        <div className="py-16 text-center text-surface-500 text-sm">
          {status === "pending" ? "No transfers waiting." : "No transfers here yet."}
        </div>
      ) : (
        <div className="grid gap-3 xl:grid-cols-2">
          {transfers.map((t) => (
            <TransferRow
              key={t.id}
              t={t}
              busyId={busyId}
              onApprove={(row) => approve.mutate({ id: row.id })}
              onReject={(row, note) => reject.mutate({ id: row.id, note })}
            />
          ))}
        </div>
      )}
    </div>
  );
};

const StatusTabs = ({ tabs, value, onChange, count, busy }) => (
  <div className="flex gap-1 border-b border-surface-700 overflow-x-auto">
    {tabs.map((tab) => (
      <button
        key={tab.key}
        onClick={() => onChange(tab.key)}
        className={`px-4 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
          value === tab.key ? "border-primary-400 text-white" : "border-transparent text-surface-400 hover:text-white"
        }`}
      >
        {tab.label}
        {tab.key === "pending" && value === "pending" && count > 0 && (
          <span className="ml-2 px-1.5 py-0.5 rounded-full bg-amber-500 text-[10px] font-bold text-black">{count}</span>
        )}
      </button>
    ))}
    {busy && <Loader2 size={16} className="ml-auto self-center animate-spin text-surface-500" />}
  </div>
);

/* ======================================================
   COLLECTION PLANS (daily checkpoint)
   ====================================================== */

const CP_TABS = [
  { key: "pending", label: "Waiting" },
  { key: "approved", label: "Approved" },
  { key: "rejected", label: "Rejected" },
  { key: "auto", label: "Automatic" },
];

/** "2026-12-06" → "Sun 6 Dec" */
const fmtDay = (d) =>
  d
    ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
    : "—";

const KIND = {
  plan: ["Plan", "bg-sky-500/15 text-sky-300"],
  extension: ["Extension", "bg-orange-500/15 text-orange-300"],
  lapsed: ["Past extension", "bg-red-500/15 text-red-300"],
};
const PLAN_STATUS = {
  pending: ["Waiting", "text-amber-300"],
  approved: ["Approved", "text-green-400"],
  auto_approved: ["Auto-approved", "text-green-400"],
  rejected: ["Rejected", "text-red-400"],
};

const customerKey = (p) => {
  const name = String(p.customerName ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return name ? `name:${name}` : `bill:${p.billId}`;
};

/** One customer's plans: a row with the total owed, expandable to each bill. */
const CustomerPlans = ({ plans, choices, setChoice, editable }) => {
  const [open, setOpen] = useState(plans.length === 1);
  const owed = plans.reduce((t, p) => t + p.owedNow, 0);
  const kinds = [...new Set(plans.map((p) => p.kind))];
  const rejected = plans.filter((p) => choices[p.id] === "reject").length;
  const setAll = (v) => plans.forEach((p) => p.status === "pending" && setChoice(p.id, v));

  return (
    <div className="rounded-lg border border-surface-700 bg-surface-900/40">
      <div className="flex items-center gap-3 p-3">
        <button onClick={() => setOpen((o) => !o)} className="flex-1 min-w-0 text-left flex items-center gap-2">
          <ChevronDown size={16} className={`text-surface-400 shrink-0 transition-transform ${open ? "rotate-180" : ""}`} />
          <span className="font-medium text-white truncate">{titleCase(plans[0].customerName) || "—"}</span>
          {plans.length > 1 && (
            <span className="px-1.5 py-0.5 rounded-full bg-surface-700 text-[11px] text-surface-300">{plans.length} bills</span>
          )}
          {kinds.filter((k) => k !== "plan").map((k) => (
            <span key={k} className={`px-1.5 py-0.5 rounded-full text-[11px] ${KIND[k][1]}`}>{KIND[k][0]}</span>
          ))}
          {rejected > 0 && <span className="text-[11px] text-red-300">{rejected} to reject</span>}
        </button>
        <span className="font-semibold text-amber-300 shrink-0">{owed > 0 ? fmt(owed) : "Paid"}</span>
        {editable && plans.length > 1 && (
          <select
            onChange={(e) => e.target.value && setAll(e.target.value)}
            value=""
            className="bg-surface-800 border border-surface-600 rounded-md text-xs text-surface-200 px-2 py-1"
            aria-label="Decide all bills of this customer"
          >
            <option value="">All…</option>
            <option value="approve">Approve all</option>
            <option value="reject">Reject all</option>
          </select>
        )}
      </div>
      {open && (
        <div className="border-t border-surface-700/70 divide-y divide-surface-700/50">
          {plans.map((p) => (
            <div key={p.id} className="p-3 flex flex-col sm:flex-row sm:items-start gap-2 text-sm">
              <div className="flex-1 min-w-0">
                <p className="text-surface-200">
                  <span className="font-mono text-xs text-surface-400">{p.invoiceNumber}</span> · opened {fmtDay(p.opened)} ·
                  due {fmtDay(p.dueDate)}{" "}
                  <span className={`ml-1 px-1.5 py-0.5 rounded-full text-[11px] ${KIND[p.kind][1]}`}>{KIND[p.kind][0]}</span>
                </p>
                <p className="text-surface-300 mt-0.5">
                  &ldquo;{p.reason}&rdquo;
                  {p.promisedDate && (
                    <span className="text-surface-400">
                      {" "}
                      · {p.kind === "extension" ? "new date" : "settle by"} <b className="text-surface-200">{fmtDay(p.promisedDate)}</b>
                    </span>
                  )}
                </p>
                {p.decisionNote && <p className="text-xs text-surface-500 mt-0.5">Owner: &ldquo;{p.decisionNote}&rdquo;</p>}
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-surface-200">{p.owedNow > 0 ? fmt(p.owedNow) : <span className="text-green-400">Paid</span>}</span>
                {editable && p.status === "pending" ? (
                  <div className="inline-flex rounded-md bg-surface-800 p-0.5 text-xs font-semibold">
                    {[
                      ["approve", "Approve", "bg-green-600"],
                      ["reject", "Reject", "bg-red-600"],
                    ].map(([v, label, on]) => (
                      <button
                        key={v}
                        onClick={() => setChoice(p.id, v)}
                        className={`px-2.5 py-1 rounded ${choices[p.id] === v ? `${on} text-white` : "text-surface-400 hover:text-white"}`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                ) : (
                  <span className={`text-xs ${PLAN_STATUS[p.status]?.[1]}`}>{PLAN_STATUS[p.status]?.[0]}</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

/** One waiter's checkpoint: position, history, plans by customer, decision. */
const CheckpointCard = ({ cp, decide, busy }) => {
  const editable = cp.status === "pending";
  const [choices, setChoices] = useState(() =>
    Object.fromEntries(cp.plans.filter((p) => p.status === "pending").map((p) => [p.id, "approve"])),
  );
  const [note, setNote] = useState("");
  const setChoice = (id, v) => setChoices((c) => ({ ...c, [id]: v }));
  const rejecting = Object.values(choices).filter((v) => v === "reject").length;

  const groups = useMemo(() => {
    const map = new Map();
    for (const p of cp.plans) {
      const k = customerKey(p);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(p);
    }
    return [...map.entries()]
      .map(([key, plans]) => ({ key, plans, owed: plans.reduce((t, p) => t + p.owedNow, 0) }))
      .sort((a, b) => b.owed - a.owed);
  }, [cp.plans]);

  const h = cp.history || {};
  const over = cp.creditLimit != null && cp.owedNow > cp.creditLimit;

  const submit = (decision) =>
    decide.mutate({
      id: cp.id,
      decision,
      note: note.trim() || undefined,
      plans: decision === "approve" ? choices : undefined,
    });

  return (
    <div className="bg-surface-800/50 border border-surface-700 rounded-xl p-4 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-start gap-3">
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-white flex items-center gap-2 flex-wrap">
            {titleCase(cp.user?.name)}
            <span className="text-xs font-normal text-surface-400 capitalize">{cp.user?.role}</span>
            {cp.overLimit && <span className="px-2 py-0.5 rounded-full text-[11px] bg-amber-500/15 text-amber-300">Over limit</span>}
            {cp.hasExtension && <span className="px-2 py-0.5 rounded-full text-[11px] bg-orange-500/15 text-orange-300">Extension</span>}
            {cp.hasLapsed && <span className="px-2 py-0.5 rounded-full text-[11px] bg-red-500/15 text-red-300">Past extension</span>}
            {cp.user?.revoked && <span className="px-2 py-0.5 rounded-full text-[11px] bg-red-500/20 text-red-300">Limit revoked</span>}
          </p>
          <p className="text-xs text-surface-500 mt-0.5">
            Business day {fmtDay(cp.businessDate)} · submitted {fmtDateTime(cp.submittedAt)}
          </p>
          <p className="text-xs text-surface-500 mt-0.5">
            Last 30 days: {h.checkpoints ?? 0} checkpoint{h.checkpoints === 1 ? "" : "s"}, {h.approved ?? 0} approved,{" "}
            {h.rejected ?? 0} rejected, {h.over_limit ?? 0} over limit, {h.extensions ?? 0} with extensions
          </p>
        </div>
        <div className="sm:text-right shrink-0">
          <p className="text-[11px] uppercase text-surface-500 flex sm:justify-end items-center gap-1">
            <Wallet size={12} /> Owes now
          </p>
          <p className={`text-lg font-bold ${over ? "text-amber-300" : "text-white"}`}>{fmt(cp.owedNow)}</p>
          <p className="text-xs text-surface-500">
            limit {cp.creditLimit == null ? "—" : fmt(cp.creditLimit)}
            {cp.owedNow !== cp.totalOutstanding && ` · ${fmt(cp.totalOutstanding)} when submitted`}
          </p>
        </div>
      </div>

      <div className="space-y-2">
        {groups.map((g) => (
          <CustomerPlans key={g.key} plans={g.plans} choices={choices} setChoice={setChoice} editable={editable} />
        ))}
      </div>

      {editable ? (
        <div className="space-y-2 pt-1">
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={2}
            maxLength={500}
            placeholder={rejecting ? "Reason (required): what should the waiter change?" : "Note to the waiter (optional)"}
            className="w-full bg-surface-900 border border-surface-700 rounded-lg px-3 py-2 text-sm text-white placeholder-surface-500 focus:outline-none focus:border-primary-400/60"
          />
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => submit("approve")}
              disabled={busy || (rejecting > 0 && note.trim().length < 3)}
              className="px-4 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold disabled:opacity-50 flex items-center gap-2"
            >
              {busy ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />}
              {rejecting ? `Approve the rest, reject ${rejecting}` : "Approve plan"}
            </button>
            <button
              onClick={() => submit("reject")}
              disabled={busy || note.trim().length < 3}
              className="px-4 py-2 rounded-lg bg-surface-700 hover:bg-surface-600 text-sm font-semibold disabled:opacity-50 flex items-center gap-2"
              title={note.trim().length < 3 ? "Write a reason first" : "Send the whole plan back"}
            >
              <XCircle size={16} /> Reject whole plan
            </button>
          </div>
          <p className="text-[11px] text-surface-500">
            Approved extensions move the bill&apos;s due date. Anything rejected goes back to the waiter, who submits again.
          </p>
        </div>
      ) : (
        <p className="text-xs text-surface-400">
          {cp.status === "auto_approved" || cp.status === "cleared"
            ? "Approved automatically (within the limit)."
            : `${cp.status === "approved" ? "Approved" : "Rejected"} by ${titleCase(cp.decidedBy?.name) || "an Owner"} · ${fmtDateTime(cp.decidedAt)}`}
          {cp.decisionNote ? ` · "${cp.decisionNote}"` : ""}
        </p>
      )}
    </div>
  );
};

const CollectionsPanel = () => {
  const [status, setStatus] = useState("pending");
  const { data: checkpoints = [], isLoading, isFetching } = useCollectionApprovals(status);
  const decide = useDecideCheckpoint();

  return (
    <div className="space-y-4">
      <p className="text-sm text-surface-400 flex items-center gap-2">
        <CalendarClock size={16} className="text-surface-500" />
        Daily collection plans that need an Owner: over the waiter&apos;s limit, an extension, or a bill past its extension.
      </p>
      <StatusTabs tabs={CP_TABS} value={status} onChange={setStatus} count={status === "pending" ? checkpoints.length : 0} busy={isFetching} />
      {isLoading ? (
        <div className="py-16 text-center text-surface-400 text-sm">Loading…</div>
      ) : checkpoints.length === 0 ? (
        <div className="py-16 text-center text-surface-500 text-sm">
          {status === "pending" ? "No collection plans waiting." : "Nothing here yet."}
        </div>
      ) : (
        <div className="grid gap-4">
          {checkpoints.map((cp) => (
            <CheckpointCard
              key={cp.id}
              cp={cp}
              decide={decide}
              busy={decide.isPending && decide.variables?.id === cp.id}
            />
          ))}
        </div>
      )}
    </div>
  );
};

/* ======================================================
   PAYROLL RECOVERIES (lapsed bills)
   ====================================================== */

const REC_TABS = [
  { key: "proposed", label: "To confirm" },
  { key: "confirmed", label: "Confirmed" },
  { key: "deducted", label: "Deducted" },
  { key: "cancelled", label: "Cancelled" },
];

/** Payroll period label for this month, e.g. "Dec 2026". */
const thisPeriod = () =>
  new Date().toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "Africa/Nairobi" });

const RecoveryRow = ({ r, decide, busy }) => {
  const [mode, setMode] = useState(null); // null | "cancel" | "deducted"
  const [note, setNote] = useState("");
  const [period, setPeriod] = useState(thisPeriod());
  const paidSince = r.owedNow < r.amount;

  return (
    <div className="bg-surface-800/50 border border-surface-700 rounded-xl p-4 space-y-3">
      <div className="flex flex-col sm:flex-row sm:items-start gap-3">
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-white flex items-center gap-2 flex-wrap">
            {titleCase(r.user?.name)}
            {r.user?.revoked && (
              <span className="px-2 py-0.5 rounded-full text-[11px] bg-red-500/20 text-red-300">Limit revoked</span>
            )}
          </p>
          <p className="text-sm text-surface-300 mt-0.5">
            {titleCase(r.bill.customerName) || "—"} <span className="font-mono text-xs text-surface-500">{r.bill.invoiceNumber}</span>
            {" · "}opened {fmtDay(r.bill.opened)} · final date {fmtDay(r.deadline)}
          </p>
          <p className="text-xs text-surface-500 mt-0.5">
            Raised {fmtDateTime(r.createdAt)}
            {r.decidedBy && ` · ${r.status} by ${titleCase(r.decidedBy.name)} ${fmtDateTime(r.decidedAt)}`}
            {r.payrollPeriod && ` · payroll ${r.payrollPeriod}`}
            {r.note && ` · "${r.note}"`}
          </p>
        </div>
        <div className="sm:text-right shrink-0">
          <p className="text-[11px] uppercase text-surface-500">To recover</p>
          <p className="text-lg font-bold text-amber-300">{fmt(r.amount)}</p>
          <p className={`text-xs ${paidSince ? "text-green-400" : "text-surface-500"}`}>
            {r.owedNow <= 0 ? "Bill since paid" : paidSince ? `${fmt(r.owedNow)} still owed (part paid)` : "still owed in full"}
          </p>
        </div>
      </div>

      {["proposed", "confirmed"].includes(r.status) && !mode && (
        <div className="flex flex-wrap gap-2">
          {r.status === "proposed" && (
            <button
              onClick={() => decide.mutate({ id: r.id, action: "confirm" })}
              disabled={busy}
              className="px-4 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold disabled:opacity-50 flex items-center gap-2"
            >
              {busy ? <Loader2 size={16} className="animate-spin" /> : <CheckCircle2 size={16} />} Confirm for payroll
            </button>
          )}
          {r.status === "confirmed" && (
            <button
              onClick={() => setMode("deducted")}
              disabled={busy}
              className="px-4 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold disabled:opacity-50"
            >
              Mark as deducted
            </button>
          )}
          <button
            onClick={() => setMode("cancel")}
            disabled={busy}
            className="px-4 py-2 rounded-lg bg-surface-700 hover:bg-surface-600 text-sm font-semibold disabled:opacity-50"
          >
            Cancel recovery
          </button>
        </div>
      )}

      {mode === "cancel" && (
        <div className="space-y-2">
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={500}
            autoFocus
            placeholder="Why it won't be recovered, e.g. the customer paid"
            className="w-full bg-surface-900 border border-surface-700 rounded-lg px-3 py-2 text-sm text-white placeholder-surface-500"
          />
          <div className="flex gap-2">
            <button
              onClick={() => decide.mutate({ id: r.id, action: "cancel", note: note.trim() })}
              disabled={busy || note.trim().length < 3}
              className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-700 text-white text-sm font-semibold disabled:opacity-40"
            >
              Cancel recovery
            </button>
            <button onClick={() => setMode(null)} className="px-4 py-2 rounded-lg text-sm text-surface-300 hover:bg-surface-700">
              Back
            </button>
          </div>
        </div>
      )}

      {mode === "deducted" && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-sm text-surface-300">Payroll period</label>
          <input
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            maxLength={20}
            className="w-32 bg-surface-900 border border-surface-700 rounded-lg px-3 py-2 text-sm text-white"
          />
          <button
            onClick={() => decide.mutate({ id: r.id, action: "deducted", payrollPeriod: period.trim() })}
            disabled={busy || !period.trim()}
            className="px-4 py-2 rounded-lg bg-green-600 hover:bg-green-700 text-white text-sm font-semibold disabled:opacity-40"
          >
            Save
          </button>
          <button onClick={() => setMode(null)} className="px-4 py-2 rounded-lg text-sm text-surface-300 hover:bg-surface-700">
            Back
          </button>
        </div>
      )}
    </div>
  );
};

const RecoveriesPanel = () => {
  const [status, setStatus] = useState("proposed");
  const { data: rows = [], isLoading, isFetching } = useRecoveries(status);
  const decide = useDecideRecovery();
  const total = rows.reduce((t, r) => t + r.amount, 0);

  return (
    <div className="space-y-4">
      <p className="text-sm text-surface-400">
        Bills still owed after their final date. Confirming a recovery takes it out of the waiter&apos;s lapse check (so a
        restored limit stays restored); deduct it in payroll, then mark it as deducted.
      </p>
      <StatusTabs tabs={REC_TABS} value={status} onChange={setStatus} count={status === "proposed" ? rows.length : 0} busy={isFetching} />
      {rows.length > 0 && <p className="text-sm text-surface-300">Total: <b className="text-amber-300">{fmt(total)}</b></p>}
      {isLoading ? (
        <div className="py-16 text-center text-surface-400 text-sm">Loading…</div>
      ) : rows.length === 0 ? (
        <div className="py-16 text-center text-surface-500 text-sm">Nothing here.</div>
      ) : (
        <div className="grid gap-3 xl:grid-cols-2">
          {rows.map((r) => (
            <RecoveryRow key={r.id} r={r} decide={decide} busy={decide.isPending && decide.variables?.id === r.id} />
          ))}
        </div>
      )}
    </div>
  );
};

/* ======================================================
   PAGE
   ====================================================== */

// ownerOnly: collection tabs (the API allows Owners only). The inventory tabs
// are open to Owners and Directors, the roles the approve routes allow.
const PAGE_TABS = [
  { key: "collections", label: "Collection plans", icon: CalendarClock, ownerOnly: true },
  { key: "transfers", label: "Bill transfers", icon: ArrowRightLeft, ownerOnly: true },
  { key: "recoveries", label: "Recoveries", icon: HandCoins, ownerOnly: true },
  { key: "stock-takes", label: "Stock takes", icon: ClipboardCheck },
  { key: "receipts", label: "Goods receipts", icon: PackagePlus },
  { key: "exchanges", label: "Exchanges", icon: ArrowLeftRight },
];

/**
 * Approvals (sidebar → Main): collection plans, bill transfers, payroll
 * recoveries (Owners), and stock takes, goods receipts, exchanges (Owners, Directors).
 */
const ApprovalsPage = () => {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const counts = useApprovalCounts();
  const tabs = PAGE_TABS.filter((t) => !t.ownerOnly || user?.role === "owner");
  const tab = tabs.some((t) => t.key === params.get("tab")) ? params.get("tab") : tabs[0]?.key;

  if (!canSeeApprovals(user?.role)) {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center text-surface-400">
        <ShieldAlert size={40} className="mb-3 text-surface-600" />
        <p className="text-white font-semibold">Owners and Directors only</p>
        <p className="text-sm mt-1">Approvals are decided by the business owners and directors.</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-white flex items-center gap-2">
          <ClipboardCheck size={22} className="text-primary-400" /> Approvals
        </h1>
      </div>
      <div className="flex gap-2 flex-wrap">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setParams({ tab: t.key })}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
              tab === t.key ? "bg-primary-600 text-white" : "bg-surface-800 text-surface-300 hover:text-white"
            }`}
          >
            <t.icon size={16} /> {t.label}
            {counts[t.key] > 0 && (
              <span className="min-w-5 h-5 px-1.5 rounded-full bg-amber-500 text-[11px] font-bold text-black flex items-center justify-center">
                {counts[t.key] > 99 ? "99+" : counts[t.key]}
              </span>
            )}
          </button>
        ))}
      </div>
      {tab === "collections" && <CollectionsPanel />}
      {tab === "transfers" && <TransfersPanel />}
      {tab === "recoveries" && <RecoveriesPanel />}
      {tab === "stock-takes" && <StockTakeApprovals />}
      {tab === "receipts" && <ReceiptApprovals />}
      {tab === "exchanges" && <ExchangeApprovals />}
    </div>
  );
};

export default ApprovalsPage;
