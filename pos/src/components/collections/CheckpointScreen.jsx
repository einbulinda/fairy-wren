import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  Clock,
  Loader2,
  LogOut,
  Moon,
  Repeat,
  ShieldAlert,
  Smartphone,
  Sun,
  Wallet,
} from "lucide-react";
import toast from "react-hot-toast";
import fwLogo from "/fairy-logo-only.png";
import { useAuth } from "@/hooks/useAuth";
import { useTheme } from "@/hooks/useTheme";
import { CollectionsService } from "@/services/collections.service";
import { MpesaService } from "@/services/mpesa.service";
import StkPromptModal from "@/components/mpesa/StkPromptModal";
import SwitchUserModal from "@/components/layout/SwitchUserModal";
import { canSendStk } from "@/utils/mpesa";
import { formatCurrency, titleCase } from "@/utils/common";

/** "2026-12-06" → "Sun 6 Dec" (calendar date, no time zone shift). */
const fmtDay = (d) =>
  d
    ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", {
        weekday: "short",
        day: "numeric",
        month: "short",
        timeZone: "UTC",
      })
    : "—";

const DUE_BADGE = {
  ok: (b) =>
    b.daysLeft === 0
      ? ["Due today", "bg-amber-500/20 text-amber-300"]
      : [`Due ${fmtDay(b.dueDate)} · ${b.daysLeft} day${b.daysLeft === 1 ? "" : "s"}`, "bg-sky-500/15 text-sky-300"],
  overdue: (b) => [`Overdue since ${fmtDay(b.dueDate)}: ask for an extension`, "bg-orange-500/20 text-orange-300"],
  lapsed: (b) => [`Past its extension (${fmtDay(b.dueDate)}): an Owner must decide`, "bg-red-500/20 text-red-300"],
};

const PLAN_STATUS = {
  auto_approved: ["Approved", "text-green-400"],
  approved: ["Approved by Owner", "text-green-400"],
  pending: ["Waiting for an Owner", "text-amber-300"],
  rejected: ["Rejected", "text-red-400"],
};

/* ── pieces ──────────────────────────────────────────────────────────── */

const Section = ({ title, subtitle, right, children, defaultOpen = true }) => {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className="bg-gray-800/60 border border-gray-700 rounded-xl">
      <button onClick={() => setOpen((o) => !o)} className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-white">{title}</h2>
          {subtitle && <p className="text-xs text-gray-400">{subtitle}</p>}
        </div>
        <div className="flex items-center gap-3 shrink-0">
          {right}
          <ChevronDown size={16} className={`text-gray-400 transition-transform ${open ? "rotate-180" : ""}`} />
        </div>
      </button>
      {open && <div className="px-4 pb-4">{children}</div>}
    </section>
  );
};

/** Last night's bills, all staff: handover view. */
const PreviousNight = ({ day }) => {
  const t = day.totals;
  return (
    <Section
      title={`Last night · ${fmtDay(day.date)}`}
      subtitle="Every bill from the previous business day, for the handover"
      right={
        <span className="text-xs text-gray-300">
          {t.count} bills · <span className="text-green-400">{t.paidCount} paid</span> ·{" "}
          <span className="text-yellow-400">{t.openCount} open</span>
        </span>
      }
      defaultOpen={t.count > 0 && t.count <= 30}
    >
      {day.bills.length === 0 ? (
        <p className="text-sm text-gray-500 py-2">No bills last night.</p>
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2 mb-3 text-center">
            <div className="bg-gray-900/50 rounded-lg p-2">
              <p className="text-[11px] uppercase text-gray-400">Total</p>
              <p className="font-bold text-white">{formatCurrency(t.total)}</p>
            </div>
            <div className="bg-gray-900/50 rounded-lg p-2">
              <p className="text-[11px] uppercase text-gray-400">Paid</p>
              <p className="font-bold text-green-400">{formatCurrency(t.paid)}</p>
            </div>
            <div className="bg-gray-900/50 rounded-lg p-2">
              <p className="text-[11px] uppercase text-gray-400">Outstanding</p>
              <p className="font-bold text-yellow-400">{formatCurrency(t.outstanding)}</p>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase text-gray-500 border-b border-gray-700">
                  <th className="py-2 pr-3 font-medium">Customer</th>
                  <th className="py-2 pr-3 font-medium">Served by</th>
                  <th className="py-2 pr-3 font-medium text-right">Total</th>
                  <th className="py-2 pr-3 font-medium text-right">Paid</th>
                  <th className="py-2 font-medium text-right">Outstanding</th>
                </tr>
              </thead>
              <tbody>
                {day.bills.map((b) => (
                  <tr key={b.id} className="border-b border-gray-700/50">
                    <td className="py-2 pr-3">
                      <span className="text-white">{titleCase(b.customerName) || "—"}</span>{" "}
                      <span className="font-mono text-[11px] text-gray-500">{b.invoiceNumber}</span>
                    </td>
                    <td className="py-2 pr-3 text-gray-300">{titleCase(b.ownerName) || "—"}</td>
                    <td className="py-2 pr-3 text-right text-gray-200">{formatCurrency(b.total)}</td>
                    <td className="py-2 pr-3 text-right text-green-400">{formatCurrency(b.paid)}</td>
                    <td className={`py-2 text-right font-semibold ${b.outstanding > 0 ? "text-yellow-400" : "text-gray-500"}`}>
                      {b.outstanding > 0 ? formatCurrency(b.outstanding) : "Paid"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Section>
  );
};

/** One of my open bills: prompt, or reason + date. */
const BillPlan = ({ bill, value, onChange, today, canPrompt, onPrompt, readOnlyPlan }) => {
  const [label, tone] = DUE_BADGE[bill.dueState](bill);
  const owed = bill.outstanding >= 1;
  return (
    <div
      className={`rounded-xl border p-3 space-y-2.5 ${
        bill.dueState === "lapsed" ? "border-red-500/40" : bill.dueState === "overdue" ? "border-orange-500/40" : "border-gray-700"
      } bg-gray-900/40`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-white font-semibold truncate">
            {titleCase(bill.customerName) || "—"} <span className="font-mono text-xs text-gray-500">{bill.invoiceNumber}</span>
          </p>
          <p className="text-xs text-gray-500">
            Opened {fmtDay(bill.businessDate)} · total {formatCurrency(bill.total)}
            {bill.paid > 0 && ` · paid ${formatCurrency(bill.paid)}`}
          </p>
          <span className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[11px] ${tone}`}>{label}</span>
        </div>
        <div className="text-right shrink-0">
          <p className="text-[11px] uppercase text-gray-500">Owed</p>
          <p className="text-lg font-bold text-yellow-400">{formatCurrency(bill.outstanding)}</p>
          {canPrompt && owed && (
            <button
              onClick={() => onPrompt(bill)}
              className="mt-1 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-green-600 hover:bg-green-700 text-xs font-semibold text-white"
            >
              <Smartphone size={14} /> M-Pesa prompt
            </button>
          )}
        </div>
      </div>

      {readOnlyPlan ? (
        <p className="text-xs text-gray-400">
          {readOnlyPlan.reason}
          {readOnlyPlan.promisedDate && ` · by ${fmtDay(readOnlyPlan.promisedDate)}`}
          {" · "}
          <span className={PLAN_STATUS[readOnlyPlan.status]?.[1]}>{PLAN_STATUS[readOnlyPlan.status]?.[0]}</span>
          {readOnlyPlan.decisionNote && ` · "${readOnlyPlan.decisionNote}"`}
        </p>
      ) : (
        owed && (
          <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
            <input
              value={value.reason}
              onChange={(e) => onChange({ ...value, reason: e.target.value })}
              maxLength={500}
              placeholder={
                bill.dueState === "overdue" ? "Why does it need more time?" : "Why is it still open? e.g. regular, pays on Friday"
              }
              className="bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-yellow-400/50"
              aria-label={`Reason for ${bill.invoiceNumber}`}
            />
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-400 whitespace-nowrap">
                {bill.dueState === "overdue" ? "New date" : bill.dueState === "lapsed" ? "Date (optional)" : "Settle by"}
              </span>
              <input
                type="date"
                value={value.promisedDate}
                min={today}
                max={bill.latestAllowedDate}
                onChange={(e) => onChange({ ...value, promisedDate: e.target.value })}
                className="bg-gray-800 border border-gray-700 rounded-lg px-2 py-2 text-sm text-white"
                aria-label={`Settlement date for ${bill.invoiceNumber}`}
              />
            </div>
          </div>
        )
      )}
    </div>
  );
};

/* ── grouping by customer ────────────────────────────────────────────── */

/** "steve", "Steve ", "STEVE" → one customer. Bills with no name stay apart. */
const customerKey = (b) => {
  const name = String(b.customerName ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return name ? `name:${name}` : `bill:${b.id}`;
};

const STATE_RANK = { lapsed: 0, overdue: 1, ok: 2 };

/** Group my owed bills by customer: largest total first; bills oldest first. */
function groupByCustomer(bills) {
  const map = new Map();
  for (const b of bills) {
    const key = customerKey(b);
    if (!map.has(key)) map.set(key, { key, bills: [] });
    map.get(key).bills.push(b);
  }
  return [...map.values()]
    .map((g) => {
      const sorted = [...g.bills].sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
      // The most urgent bill decides the group's badge.
      const worst = [...sorted].sort(
        (a, b) => STATE_RANK[a.dueState] - STATE_RANK[b.dueState] || a.daysLeft - b.daysLeft,
      )[0];
      return {
        ...g,
        bills: sorted,
        name: sorted[0].customerName,
        outstanding: sorted.reduce((t, b) => t + b.outstanding, 0),
        worst,
        // One date valid for every bill: the earliest of their limits.
        latestAllowedDate: sorted.map((b) => b.latestAllowedDate).sort()[0],
      };
    })
    .sort((a, b) => b.outstanding - a.outstanding);
}

const planMissing = (b, p) => p.reason.trim().length < 3 || (b.dueState !== "lapsed" && !p.promisedDate);

/**
 * One customer's bills as a single expandable row: total owed, the most
 * urgent due date, and one reason + date applied to all of them. Expanded,
 * each bill can be prompted or given its own plan.
 */
const CustomerGroup = ({ group, planFor, setPlan, today, canPrompt, onPrompt, readOnlyPlans, editing }) => {
  const [open, setOpen] = useState(false);
  const [label, tone] = DUE_BADGE[group.worst.dueState](group.worst);
  const values = group.bills.map(planFor);
  const same = (k) => values.every((v) => v[k] === values[0][k]);
  const groupReason = same("reason") ? values[0].reason : "";
  const groupDate = same("promisedDate") ? values[0].promisedDate : "";
  const missing = editing ? group.bills.filter((b) => planMissing(b, planFor(b))).length : 0;
  const decided = readOnlyPlans ? group.bills.map((b) => readOnlyPlans.get(b.id)).filter(Boolean) : [];

  const applyAll = (patch) => group.bills.forEach((b) => setPlan(b.id, { ...planFor(b), ...patch }));

  return (
    <div
      className={`rounded-xl border bg-gray-900/40 ${
        group.worst.dueState === "lapsed"
          ? "border-red-500/40"
          : group.worst.dueState === "overdue"
            ? "border-orange-500/40"
            : "border-gray-700"
      }`}
    >
      <button
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-start justify-between gap-3 p-3 text-left"
        aria-expanded={open}
      >
        <div className="min-w-0">
          <p className="text-white font-semibold truncate flex items-center gap-2">
            {titleCase(group.name) || "—"}
            <span className="px-2 py-0.5 rounded-full bg-gray-700 text-[11px] font-medium text-gray-300">
              {group.bills.length} bills
            </span>
          </p>
          <div className="flex flex-wrap items-center gap-1.5 mt-1">
            <span className={`px-2 py-0.5 rounded-full text-[11px] ${tone}`}>{label}</span>
            {missing > 0 && (
              <span className="px-2 py-0.5 rounded-full text-[11px] bg-amber-500/15 text-amber-300">
                {missing} need a plan
              </span>
            )}
            {decided.length > 0 && (
              <span className="text-[11px] text-gray-400">
                {decided.filter((d) => d.status === "pending").length
                  ? `${decided.filter((d) => d.status === "pending").length} waiting for an Owner`
                  : "Plans approved"}
              </span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <div className="text-right">
            <p className="text-[11px] uppercase text-gray-500">Total owed</p>
            <p className="text-lg font-bold text-yellow-400">{formatCurrency(group.outstanding)}</p>
          </div>
          <ChevronDown size={18} className={`text-gray-400 transition-transform ${open ? "rotate-180" : ""}`} />
        </div>
      </button>

      {editing && (
        <div className="px-3 pb-3 grid gap-2 sm:grid-cols-[1fr_auto]">
          <input
            value={groupReason}
            onChange={(e) => applyAll({ reason: e.target.value })}
            maxLength={500}
            placeholder={same("reason") ? `Reason for all ${group.bills.length} bills` : "Different reasons per bill (open to see)"}
            className="bg-gray-800 border border-gray-700 rounded-lg px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-yellow-400/50"
            aria-label={`Reason for all bills of ${group.name}`}
          />
          <div className="flex items-center gap-2">
            <span className="text-xs text-gray-400 whitespace-nowrap">All settled by</span>
            <input
              type="date"
              value={groupDate}
              min={today}
              max={group.latestAllowedDate}
              onChange={(e) => applyAll({ promisedDate: e.target.value })}
              className="bg-gray-800 border border-gray-700 rounded-lg px-2 py-2 text-sm text-white"
              aria-label={`Settlement date for all bills of ${group.name}`}
            />
          </div>
        </div>
      )}

      {open && (
        <div className="border-t border-gray-700/70 p-3 space-y-2">
          {group.bills.map((b) => (
            <BillPlan
              key={b.id}
              bill={b}
              today={today}
              value={planFor(b)}
              onChange={(v) => setPlan(b.id, v)}
              canPrompt={canPrompt}
              onPrompt={onPrompt}
              readOnlyPlan={readOnlyPlans ? readOnlyPlans.get(b.id) : null}
            />
          ))}
        </div>
      )}
    </div>
  );
};

/* ── screen ──────────────────────────────────────────────────────────── */

/**
 * Daily collection checkpoint. Shown by CollectionGate before the POS:
 * last night's bills (handover), then my open bills, each cleared by
 * M-Pesa prompt or given a reason and a settlement date.
 */
const CheckpointScreen = ({ status, onRefresh, onContinue }) => {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [plans, setPlans] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [promptBill, setPromptBill] = useState(null);
  const [switching, setSwitching] = useState(false);
  const [stkEnabled, setStkEnabled] = useState(false);

  const allowPrompt = canSendStk(user);
  useEffect(() => {
    if (!allowPrompt) return undefined;
    let alive = true;
    MpesaService.stkConfig()
      .then((c) => alive && setStkEnabled(!!c?.enabled))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [allowPrompt]);

  const today = status.businessDate;
  const owed = useMemo(() => status.myBills.filter((b) => b.outstanding >= 1), [status.myBills]);
  const groups = useMemo(() => groupByCustomer(owed), [owed]);
  const pos = status.position;
  const cp = status.checkpoint;
  const planFor = (b) => plans[b.id] ?? { reason: "", promisedDate: b.dueState === "lapsed" ? "" : "" };

  // Waiting / done: show what was submitted, read-only.
  const submittedPlans = useMemo(() => new Map((cp?.plans || []).map((p) => [p.billId, p])), [cp]);
  const editing = ["due", "rejected"].includes(status.state);

  const needsOwner = pos.overLimit || pos.revoked || owed.some((b) => b.dueState !== "ok");
  const missing = owed.filter((b) => planMissing(b, planFor(b)));
  const setPlan = (billId, v) => setPlans((p) => ({ ...p, [billId]: v }));

  // While waiting, refresh: payments may bring me back within my limit.
  useEffect(() => {
    if (status.state !== "waiting") return undefined;
    const id = setInterval(onRefresh, 20000);
    return () => clearInterval(id);
  }, [status.state, onRefresh]);

  const submit = async () => {
    if (busy || missing.length) return;
    setBusy(true);
    setError("");
    try {
      const next = await CollectionsService.submit(
        owed.map((b) => ({ billId: b.id, reason: planFor(b).reason.trim(), promisedDate: planFor(b).promisedDate || undefined })),
      );
      if (next.state === "done") toast.success("Collection plan approved");
      else if (next.state === "waiting") toast("Sent to the Owners for approval", { icon: "⏳" });
      onRefresh(next);
    } catch (err) {
      const e = err?.error;
      setError(e?.details?.[0] || e?.message || err?.message || "Could not submit");
    } finally {
      setBusy(false);
    }
  };

  const dayLabel = new Date(`${today}T12:00:00Z`).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });

  return (
    <div className="h-screen flex flex-col bg-linear-to-br from-gray-900 via-gray-800 to-gray-900 text-white overflow-hidden">
      <header className="shrink-0 bg-gray-800/95 border-b-2 border-yellow-400">
        <div className="px-3 lg:px-4 py-2 flex items-center gap-3">
          <img src={fwLogo} alt="Fairy Wren" className="h-8 w-auto" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold text-yellow-400 leading-none">Daily checkpoint</p>
            <p className="text-[11px] text-gray-400 truncate">{dayLabel}</p>
          </div>
          <button onClick={toggleTheme} className="p-2 bg-gray-700 hover:bg-gray-600 rounded-lg" title="Theme">
            {theme === "dark" ? <Sun size={18} className="text-yellow-400" /> : <Moon size={18} className="text-purple-400" />}
          </button>
          <button
            onClick={() => setSwitching(true)}
            className="flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs text-gray-300 hover:text-white hover:bg-gray-700/60"
            title="Switch user"
          >
            {titleCase(user?.name)} <Repeat size={13} className="text-gray-500" />
          </button>
          <button onClick={logout} className="p-2 bg-red-600 hover:bg-red-700 rounded-lg" title="Logout">
            <LogOut size={18} />
          </button>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto">
        <div className="max-w-4xl mx-auto p-4 space-y-4">
          {/* Where I stand */}
          {status.state === "revoked" ? (
            <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 flex gap-3">
              <ShieldAlert className="text-red-400 shrink-0" />
              <div>
                <p className="font-semibold text-red-300">Your credit limit has been revoked</p>
                <p className="text-sm text-red-200/80 mt-0.5">
                  Contact the system administrators for clearance.
                  {pos.revokedReason ? ` Reason: ${pos.revokedReason}.` : ""}
                </p>
              </div>
            </div>
          ) : (
            <div
              className={`rounded-xl border p-4 flex flex-col sm:flex-row sm:items-center gap-3 ${
                pos.overLimit ? "border-amber-500/40 bg-amber-500/10" : "border-gray-700 bg-gray-800/60"
              }`}
            >
              <Wallet className={pos.overLimit ? "text-amber-400" : "text-yellow-400"} />
              <div className="flex-1">
                <p className="font-semibold">
                  You owe {formatCurrency(pos.outstanding)} on {pos.billsOwed} bill{pos.billsOwed === 1 ? "" : "s"}
                </p>
                <p className="text-sm text-gray-400">
                  Your limit is {formatCurrency(pos.limit)}.{" "}
                  {pos.billsOwed === 0
                    ? "Nothing to plan today."
                    : pos.overLimit
                      ? "You are over it: an Owner must approve your plan. Clearing bills by M-Pesa prompt brings you back under it."
                      : "Plans within your limit are approved automatically."}
                </p>
              </div>
            </div>
          )}

          {/* Decision banners */}
          {status.state === "waiting" && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 flex gap-3">
              <Clock className="text-amber-400 shrink-0" />
              <div className="flex-1">
                <p className="font-semibold text-amber-200">Waiting for an Owner&apos;s approval</p>
                <p className="text-sm text-amber-100/80">
                  The Owners have been notified. You can still send M-Pesa prompts; if your debt drops within your limit
                  {cp?.hasExtension || cp?.hasLapsed ? " (extensions still need an Owner)" : ""}, it is approved automatically.
                </p>
              </div>
            </div>
          )}
          {status.state === "rejected" && (
            <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4">
              <p className="font-semibold text-red-300">Your plan was rejected</p>
              <p className="text-sm text-red-200/80">
                {cp?.decisionNote ? `"${cp.decisionNote}" ` : ""}
                {cp?.decidedBy?.name ? `(${titleCase(cp.decidedBy.name)}) ` : ""}Clear the bills or submit a new plan.
              </p>
            </div>
          )}

          <PreviousNight day={status.previousDay} />

          <Section
            title="My open bills"
            subtitle="Grouped by customer. Clear bills by M-Pesa prompt, or say why they're open and when they'll be settled"
            right={<span className="text-xs text-yellow-400 font-semibold">{formatCurrency(pos.outstanding)}</span>}
          >
            {owed.length === 0 ? (
              <p className="text-sm text-gray-400 py-2 flex items-center gap-2">
                <CheckCircle2 size={16} className="text-green-400" /> You have no open bills to plan. Submit to continue.
              </p>
            ) : (
              <div className="space-y-2">
                {groups.map((g) =>
                  g.bills.length === 1 ? (
                    <BillPlan
                      key={g.key}
                      bill={g.bills[0]}
                      today={today}
                      value={planFor(g.bills[0])}
                      onChange={(v) => setPlan(g.bills[0].id, v)}
                      canPrompt={allowPrompt && stkEnabled}
                      onPrompt={setPromptBill}
                      readOnlyPlan={editing ? null : submittedPlans.get(g.bills[0].id)}
                    />
                  ) : (
                    <CustomerGroup
                      key={g.key}
                      group={g}
                      planFor={planFor}
                      setPlan={setPlan}
                      today={today}
                      canPrompt={allowPrompt && stkEnabled}
                      onPrompt={setPromptBill}
                      readOnlyPlans={editing ? null : submittedPlans}
                      editing={editing}
                    />
                  ),
                )}
              </div>
            )}
          </Section>

          {error && <div className="rounded-lg bg-red-500/10 border border-red-500/30 text-red-300 text-sm px-4 py-3">{error}</div>}

          {/* Actions */}
          <div className="flex flex-col sm:flex-row gap-2 pb-6">
            {editing && (
              <button
                onClick={submit}
                disabled={busy || missing.length > 0}
                className="flex-1 h-12 rounded-xl bg-yellow-500 hover:bg-yellow-400 text-gray-900 font-bold disabled:opacity-40 flex items-center justify-center gap-2"
              >
                {busy ? <Loader2 size={18} className="animate-spin" /> : <CalendarClock size={18} />}
                {owed.length === 0
                  ? "Submit and continue"
                  : missing.length
                    ? `${missing.length} bill${missing.length === 1 ? "" : "s"} still need a reason and date`
                    : needsOwner
                      ? "Submit for Owner approval"
                      : "Submit (approved automatically)"}
              </button>
            )}
            {status.state === "waiting" && (
              <button onClick={() => onRefresh()} className="h-12 px-5 rounded-xl bg-gray-700 hover:bg-gray-600 font-semibold">
                Check again
              </button>
            )}
            {!status.blocking && onContinue && (
              <button onClick={onContinue} className="h-12 px-5 rounded-xl bg-gray-800 hover:bg-gray-700 text-sm text-gray-300">
                {status.state === "waiting" ? "Continue to the POS" : "Later: continue to the POS"}
              </button>
            )}
          </div>
          {!status.blocking && (
            <p className="text-xs text-gray-500 -mt-4 pb-6 flex items-center gap-1.5">
              <AlertTriangle size={12} /> Trial period: the checkpoint is being recorded and does not block the POS yet.
            </p>
          )}
        </div>
      </main>

      {promptBill && (
        <StkPromptModal
          bill={{ ...promptBill, payable: promptBill.outstanding }}
          onClose={() => setPromptBill(null)}
          onPaid={() => onRefresh()}
        />
      )}
      {switching && <SwitchUserModal onClose={() => setSwitching(false)} />}
    </div>
  );
};

export default CheckpointScreen;
