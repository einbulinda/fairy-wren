import { useState } from "react";
import { useSearchParams } from "react-router";
import {
  CalendarCheck,
  ChevronDown,
  ClipboardList,
  FileX2,
  Loader2,
  ShieldAlert,
  UserX,
  Users,
  Wallet,
} from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import {
  useCheckpointLog,
  usePromiseReport,
  useStaffDebts,
  useWriteOffBill,
  useWriteOffs,
} from "@/hooks/useStaffDebts";
import { fmt, fmtDateTime } from "@/utils/formatters";

const titleCase = (s) =>
  String(s ?? "")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

/** "2026-12-06" → "6 Dec 2026" */
const fmtDay = (d) =>
  d
    ? new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    : "—";

const DUE_STATE = {
  ok: ["Not yet due", "bg-sky-500/15 text-sky-300"],
  overdue: ["Overdue", "bg-orange-500/15 text-orange-300"],
  lapsed: ["Lapsed", "bg-red-500/15 text-red-300"],
};

const AGES = [
  ["d0_5", "0–5 days"],
  ["d6_10", "6–10"],
  ["d11_30", "11–30"],
  ["d31_90", "31–90"],
  ["d90plus", "90+"],
];

const Card = ({ label, value, sub, tone = "text-white" }) => (
  <div className="bg-surface-800/50 border border-surface-700 rounded-xl p-4">
    <p className="text-[11px] uppercase tracking-wide text-surface-500">{label}</p>
    <p className={`text-xl font-bold mt-1 ${tone}`}>{value}</p>
    {sub && <p className="text-xs text-surface-500 mt-0.5">{sub}</p>}
  </div>
);

const Empty = ({ loading, children = "Nothing here." }) => (
  <div className="py-16 text-center text-surface-500 text-sm">{loading ? "Loading…" : children}</div>
);

/** From / to dates for a report. */
const RangePicker = ({ range, onChange, busy }) => (
  <div className="flex flex-wrap items-end gap-3">
    {["from", "to"].map((k) => (
      <label key={k} className="text-xs text-surface-400">
        {k === "from" ? "From" : "To"}
        <input
          type="date"
          value={range[k] || ""}
          onChange={(e) => onChange({ ...range, [k]: e.target.value })}
          className="block mt-1 bg-surface-900 border border-surface-700 rounded-lg px-3 py-2 text-sm text-white"
        />
      </label>
    ))}
    {busy && <Loader2 size={16} className="mb-3 animate-spin text-surface-500" />}
  </div>
);

/* ======================================================
   DEBTS BY STAFF MEMBER
   ====================================================== */

const WriteOff = ({ bill }) => {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const writeOff = useWriteOffBill();

  if (bill.pending > 0) {
    return <span className="text-[11px] text-surface-500">payment waiting</span>;
  }
  if (bill.recoveryStatus === "deducted") {
    return <span className="text-[11px] text-green-400">deducted in payroll</span>;
  }
  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="px-2.5 py-1 rounded-lg bg-surface-700 hover:bg-red-600 text-xs font-semibold text-surface-200 hover:text-white transition-colors"
      >
        Write off
      </button>
    );
  }
  return (
    <div className="flex flex-col gap-2 min-w-64">
      <input
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        maxLength={500}
        autoFocus
        placeholder="Why it can't be collected (required)"
        className="w-full bg-surface-900 border border-surface-700 rounded-lg px-3 py-1.5 text-xs text-white placeholder-surface-500"
      />
      <div className="flex gap-2 justify-end">
        <button onClick={() => setOpen(false)} className="px-2.5 py-1 rounded-lg text-xs text-surface-300 hover:bg-surface-700">
          Back
        </button>
        <button
          onClick={() => writeOff.mutate({ billId: bill.id, reason: reason.trim() })}
          disabled={writeOff.isPending || reason.trim().length < 3}
          className="px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-xs font-semibold text-white disabled:opacity-40 flex items-center gap-1"
        >
          {writeOff.isPending && <Loader2 size={12} className="animate-spin" />} Write off {fmt(bill.owed)}
        </button>
      </div>
    </div>
  );
};

const StateBar = ({ state, owed }) => (
  <div className="flex h-1.5 rounded-full overflow-hidden bg-surface-700 w-full">
    <div className="bg-sky-500" style={{ width: `${(state.ok / owed) * 100}%` }} />
    <div className="bg-orange-500" style={{ width: `${(state.overdue / owed) * 100}%` }} />
    <div className="bg-red-500" style={{ width: `${(state.lapsed / owed) * 100}%` }} />
  </div>
);

const StaffDebt = ({ g }) => {
  const [open, setOpen] = useState(g.user?.departed && g.bills.length <= 30);
  const u = g.user;
  return (
    <div className={`border rounded-xl ${u?.departed ? "border-red-500/30 bg-red-500/5" : "border-surface-700 bg-surface-800/50"}`}>
      <button onClick={() => setOpen(!open)} className="w-full text-left p-4 flex flex-col sm:flex-row sm:items-center gap-3">
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-white flex items-center gap-2 flex-wrap">
            {u ? titleCase(u.name) : "No owner"}
            <span className="text-xs font-normal text-surface-500">{u?.role}</span>
            {u?.departed && <span className="px-2 py-0.5 rounded-full text-[11px] bg-red-500/20 text-red-300">Left</span>}
            {u?.revoked && <span className="px-2 py-0.5 rounded-full text-[11px] bg-amber-500/20 text-amber-300">Limit revoked</span>}
          </p>
          <p className="text-xs text-surface-500 mt-1">
            {g.bills.length} bill{g.bills.length === 1 ? "" : "s"}
            {u?.creditLimit != null && !u.departed && ` · limit ${fmt(u.creditLimit)}`}
            {AGES.filter(([k]) => g.buckets.age[k] > 0).map(([k, l]) => ` · ${l}${k === "d0_5" ? "" : " days"}: ${fmt(g.buckets.age[k])}`)}
          </p>
          <div className="mt-2 max-w-md">
            <StateBar state={g.buckets.state} owed={g.owed} />
          </div>
        </div>
        <div className="flex items-center gap-3 sm:text-right">
          <div>
            <p className="text-[11px] uppercase text-surface-500">Owed</p>
            <p className="text-lg font-bold text-amber-300">{fmt(g.owed)}</p>
          </div>
          <ChevronDown size={18} className={`text-surface-400 transition-transform ${open ? "rotate-180" : ""}`} />
        </div>
      </button>
      {open && (
        <div className="border-t border-surface-700 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase text-surface-500">
                <th className="px-4 py-2">Bill</th>
                <th className="px-4 py-2">Opened</th>
                <th className="px-4 py-2">Due</th>
                <th className="px-4 py-2 text-right">Total</th>
                <th className="px-4 py-2 text-right">Owed</th>
                <th className="px-4 py-2 text-right" />
              </tr>
            </thead>
            <tbody>
              {g.bills.map((b) => (
                <tr key={b.id} className="border-t border-surface-700/50 align-top">
                  <td className="px-4 py-2">
                    <p className="text-white">{titleCase(b.customerName) || "—"}</p>
                    <p className="font-mono text-[11px] text-surface-500">{b.invoiceNumber}</p>
                  </td>
                  <td className="px-4 py-2 text-surface-300 whitespace-nowrap">
                    {fmtDay(b.opened)}
                    <p className="text-[11px] text-surface-500">{b.ageDays} days ago</p>
                  </td>
                  <td className="px-4 py-2 whitespace-nowrap">
                    <span className={`px-2 py-0.5 rounded-full text-[11px] ${DUE_STATE[b.dueState][1]}`}>{DUE_STATE[b.dueState][0]}</span>
                    <p className="text-[11px] text-surface-500 mt-1">
                      {fmtDay(b.dueDate)}
                      {b.extended && " (extended)"}
                    </p>
                    {b.recoveryStatus && <p className="text-[11px] text-amber-300">recovery {b.recoveryStatus}</p>}
                    {b.management && (
                      <p className="text-[11px] text-sky-300">
                        Management: {titleCase(b.management.responsibleName)} by {fmtDay(b.management.dueDate)}
                      </p>
                    )}
                  </td>
                  <td className="px-4 py-2 text-right text-surface-300">{fmt(b.total)}</td>
                  <td className="px-4 py-2 text-right font-semibold text-amber-300">{fmt(b.owed)}</td>
                  <td className="px-4 py-2 text-right">
                    <WriteOff bill={b} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

const DebtsPanel = () => {
  const { data, isLoading, isFetching } = useStaffDebts();
  if (isLoading || !data) return <Empty loading={isLoading}>Could not load debts.</Empty>;
  const { totals, departed, staff } = data;
  const left = staff.filter((g) => g.user?.departed);
  const current = staff.filter((g) => !g.user?.departed);
  const over30 = totals.age.d31_90 + totals.age.d90plus;

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card label="Owed on open bills" value={fmt(totals.owed)} sub={`${totals.bills} bills`} tone="text-amber-300" />
        <Card
          label="Staff who have left"
          value={fmt(departed.owed)}
          sub={`${departed.bills} bills · ${departed.staff} staff`}
          tone={departed.owed > 0 ? "text-red-300" : "text-white"}
        />
        <Card label="Overdue / lapsed" value={fmt(totals.state.overdue + totals.state.lapsed)} sub={`lapsed ${fmt(totals.state.lapsed)}`} />
        <Card label="Older than 30 days" value={fmt(over30)} sub={`90+ days: ${fmt(totals.age.d90plus)}`} />
      </div>
      <div className="flex items-center gap-4 text-xs text-surface-400 flex-wrap">
        <span className="flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-full bg-sky-500" /> Not yet due</span>
        <span className="flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-full bg-orange-500" /> Overdue (extension possible)</span>
        <span className="flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-full bg-red-500" /> Lapsed</span>
        {isFetching && <Loader2 size={14} className="animate-spin" />}
      </div>

      {left.length > 0 && (
        <section className="space-y-3">
          <div>
            <h2 className="text-sm font-semibold text-white flex items-center gap-2">
              <UserX size={16} className="text-red-400" /> Staff who have left
            </h2>
            <p className="text-xs text-surface-400 mt-0.5">
              These bills can&apos;t be collected through the checkpoint or payroll. Collect them, or write off what can&apos;t
              be collected (posted to 7209 Bad Debts).
            </p>
          </div>
          {left.map((g) => (
            <StaffDebt key={g.user.id} g={g} />
          ))}
        </section>
      )}

      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-white flex items-center gap-2">
          <Users size={16} className="text-primary-400" /> Current staff
        </h2>
        {current.length === 0 ? (
          <Empty>No open debts.</Empty>
        ) : (
          current.map((g) => <StaffDebt key={g.user?.id || "none"} g={g} />)
        )}
      </section>
    </div>
  );
};

/* ======================================================
   PROMISES KEPT VS MISSED
   ====================================================== */

const OUTCOME = {
  kept: ["Kept", "bg-green-500/15 text-green-300"],
  missed: ["Missed", "bg-red-500/15 text-red-300"],
  due: ["Not yet due", "bg-sky-500/15 text-sky-300"],
};

const PromiseStaff = ({ g }) => {
  const [open, setOpen] = useState(false);
  return (
    <>
      <tr onClick={() => setOpen(!open)} className="border-t border-surface-700/50 cursor-pointer hover:bg-surface-800/60">
        <td className="px-4 py-2.5 text-white">
          <span className="flex items-center gap-2">
            <ChevronDown size={14} className={`text-surface-500 transition-transform ${open ? "rotate-180" : ""}`} />
            {titleCase(g.user.name)}
            {!g.user.active && <span className="px-2 py-0.5 rounded-full text-[10px] bg-red-500/20 text-red-300">Left</span>}
          </span>
        </td>
        <td className="px-4 py-2.5 text-right text-green-300">{g.kept}</td>
        <td className="px-4 py-2.5 text-right text-red-300">{g.missed}</td>
        <td className="px-4 py-2.5 text-right text-surface-300">{g.due}</td>
        <td className="px-4 py-2.5 text-right font-semibold text-white">{g.keptRate == null ? "—" : `${g.keptRate}%`}</td>
        <td className="px-4 py-2.5 text-right text-red-300">{fmt(g.missedAmount)}</td>
      </tr>
      {open &&
        g.promises.map((p) => (
          <tr key={`${p.billId}-${p.promisedDate}`} className="bg-surface-900/40 text-xs">
            <td className="pl-11 pr-4 py-1.5 text-surface-300">
              {titleCase(p.customerName) || "—"} <span className="font-mono text-surface-500">{p.invoiceNumber}</span>
              {p.kind === "extension" && <span className="ml-2 text-orange-300">extension</span>}
            </td>
            <td colSpan={3} className="px-4 py-1.5 text-surface-400">
              promised on {fmtDay(p.promisedOn)} for {fmtDay(p.promisedDate)}
              {p.lastPaidOn && ` · last paid ${fmtDay(p.lastPaidOn)}`}
              {p.billStatus === "written_off" && " · written off"}
            </td>
            <td className="px-4 py-1.5 text-right">
              <span className={`px-2 py-0.5 rounded-full text-[10px] ${OUTCOME[p.outcome][1]}`}>{OUTCOME[p.outcome][0]}</span>
            </td>
            <td className="px-4 py-1.5 text-right text-surface-300">{fmt(p.amount)}</td>
          </tr>
        ))}
    </>
  );
};

const PromisesPanel = () => {
  const [range, setRange] = useState({});
  const { data, isLoading, isFetching } = usePromiseReport(range);
  const t = data?.totals;
  return (
    <div className="space-y-4">
      <p className="text-sm text-surface-400">
        Settlement dates given at the daily checkpoint (approved plans and extensions) falling in the period. Kept means the
        bill was fully paid by that date.
      </p>
      <RangePicker range={{ from: data?.from, to: data?.to, ...range }} onChange={setRange} busy={isFetching} />
      {!data ? (
        <Empty loading={isLoading}>Could not load the report.</Empty>
      ) : (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Card label="Kept" value={t.kept} sub={fmt(t.keptAmount)} tone="text-green-300" />
            <Card label="Missed" value={t.missed} sub={fmt(t.missedAmount)} tone="text-red-300" />
            <Card label="Not yet due" value={t.due} sub={fmt(t.dueAmount)} />
            <Card label="Kept rate" value={t.keptRate == null ? "—" : `${t.keptRate}%`} sub="of promises now due" />
          </div>
          {data.staff.length === 0 ? (
            <Empty>No promises fall due in this period.</Empty>
          ) : (
            <div className="border border-surface-700 rounded-xl overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-[11px] uppercase text-surface-500">
                    <th className="px-4 py-2">Staff member</th>
                    <th className="px-4 py-2 text-right">Kept</th>
                    <th className="px-4 py-2 text-right">Missed</th>
                    <th className="px-4 py-2 text-right">Not yet due</th>
                    <th className="px-4 py-2 text-right">Kept rate</th>
                    <th className="px-4 py-2 text-right">Missed amount</th>
                  </tr>
                </thead>
                <tbody>
                  {data.staff.map((g) => (
                    <PromiseStaff key={g.user.id} g={g} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
};

/* ======================================================
   DAILY CHECKPOINTS
   ====================================================== */

const CP_STATUS = {
  cleared: ["Nothing owed", "bg-green-500/15 text-green-300"],
  auto_approved: ["Auto-approved", "bg-green-500/15 text-green-300"],
  pending: ["Waiting", "bg-amber-500/15 text-amber-300"],
  approved: ["Approved", "bg-green-500/15 text-green-300"],
  rejected: ["Rejected", "bg-red-500/15 text-red-300"],
  partial: ["Partly saved (trial)", "bg-sky-500/15 text-sky-300"],
};

const CheckpointsPanel = () => {
  const [range, setRange] = useState({});
  const { data, isLoading, isFetching } = useCheckpointLog(range);
  return (
    <div className="space-y-4">
      <p className="text-sm text-surface-400">Who submitted their checkpoint each business day, what they owed, and who decided.</p>
      <RangePicker range={{ from: data?.from, to: data?.to, ...range }} onChange={setRange} busy={isFetching} />
      {!data?.items?.length ? (
        <Empty loading={isLoading}>No checkpoints in this period.</Empty>
      ) : (
        <div className="border border-surface-700 rounded-xl overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase text-surface-500">
                <th className="px-4 py-2">Business day</th>
                <th className="px-4 py-2">Staff member</th>
                <th className="px-4 py-2">Status</th>
                <th className="px-4 py-2 text-right">Owed</th>
                <th className="px-4 py-2 text-right">Bills</th>
                <th className="px-4 py-2">Submitted</th>
                <th className="px-4 py-2">Decided</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((c) => (
                <tr key={c.id} className="border-t border-surface-700/50 align-top">
                  <td className="px-4 py-2 text-surface-300 whitespace-nowrap">{fmtDay(c.businessDate)}</td>
                  <td className="px-4 py-2 text-white">{titleCase(c.user.name)}</td>
                  <td className="px-4 py-2 whitespace-nowrap">
                    <span className={`px-2 py-0.5 rounded-full text-[11px] ${CP_STATUS[c.status]?.[1] || ""}`}>
                      {CP_STATUS[c.status]?.[0] || c.status}
                    </span>
                    {c.mode === "record" && <span className="ml-2 text-[10px] text-surface-500">record mode</span>}
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap">
                    <span className={c.overLimit ? "text-red-300 font-semibold" : "text-surface-200"}>{fmt(c.totalOutstanding)}</span>
                    {c.creditLimit != null && <p className="text-[11px] text-surface-500">limit {fmt(c.creditLimit)}</p>}
                  </td>
                  <td className="px-4 py-2 text-right text-surface-300 whitespace-nowrap">
                    {c.plans}
                    {c.extensions > 0 && <p className="text-[11px] text-orange-300">{c.extensions} extension</p>}
                    {c.lapsed > 0 && <p className="text-[11px] text-red-300">{c.lapsed} lapsed</p>}
                  </td>
                  <td className="px-4 py-2 text-surface-400 text-xs whitespace-nowrap">{fmtDateTime(c.submittedAt)}</td>
                  <td className="px-4 py-2 text-surface-400 text-xs">
                    {c.decidedBy ? (
                      <>
                        {titleCase(c.decidedBy.name)} · {fmtDateTime(c.decidedAt)}
                        {c.decisionNote && <p className="text-surface-500">&quot;{c.decisionNote}&quot;</p>}
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

/* ======================================================
   WRITE-OFFS
   ====================================================== */

const WriteOffsPanel = () => {
  const [range, setRange] = useState({});
  const { data, isLoading, isFetching } = useWriteOffs(range);
  return (
    <div className="space-y-4">
      <p className="text-sm text-surface-400">Bills written off as bad debt (Dr 7209 Bad Debts / Cr 1201 A/R Open Bills).</p>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <RangePicker range={{ from: data?.from, to: data?.to, ...range }} onChange={setRange} busy={isFetching} />
        {data && (
          <p className="text-sm text-surface-300">
            Total written off: <b className="text-red-300">{fmt(data.total)}</b>
          </p>
        )}
      </div>
      {!data?.items?.length ? (
        <Empty loading={isLoading}>No write-offs in this period.</Empty>
      ) : (
        <div className="border border-surface-700 rounded-xl overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase text-surface-500">
                <th className="px-4 py-2">Date</th>
                <th className="px-4 py-2">Bill</th>
                <th className="px-4 py-2">Owned by</th>
                <th className="px-4 py-2">Reason</th>
                <th className="px-4 py-2">Written off by</th>
                <th className="px-4 py-2 text-right">Amount</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((w) => (
                <tr key={w.id} className="border-t border-surface-700/50 align-top">
                  <td className="px-4 py-2 text-surface-300 whitespace-nowrap">{fmtDateTime(w.createdAt)}</td>
                  <td className="px-4 py-2">
                    <p className="text-white">{titleCase(w.bill.customerName) || "—"}</p>
                    <p className="text-[11px] text-surface-500">
                      <span className="font-mono">{w.bill.invoiceNumber}</span> · opened {fmtDay(w.bill.opened)}
                    </p>
                  </td>
                  <td className="px-4 py-2 text-surface-200">
                    {titleCase(w.owner?.name) || "—"}
                    {w.owner && !w.owner.active && <span className="ml-2 text-[10px] text-red-300">left</span>}
                  </td>
                  <td className="px-4 py-2 text-surface-300 max-w-xs">{w.reason}</td>
                  <td className="px-4 py-2 text-surface-300">{titleCase(w.writtenOffBy?.name)}</td>
                  <td className="px-4 py-2 text-right font-semibold text-red-300">{fmt(w.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

/* ======================================================
   PAGE
   ====================================================== */

const PAGE_TABS = [
  { key: "debts", label: "Pending by staff", icon: Wallet, Panel: DebtsPanel },
  { key: "promises", label: "Promises kept", icon: CalendarCheck, Panel: PromisesPanel },
  { key: "checkpoints", label: "Daily checkpoints", icon: ClipboardList, Panel: CheckpointsPanel },
  { key: "write-offs", label: "Write-offs", icon: FileX2, Panel: WriteOffsPanel },
];

/** Pending Bills (sidebar → Main, Owners only): open debt by staff member, bad debts, collection reports. */
const StaffDebtsPage = () => {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = PAGE_TABS.find((t) => t.key === params.get("tab")) || PAGE_TABS[0];

  if (user?.role !== "owner") {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center text-surface-400">
        <ShieldAlert size={40} className="mb-3 text-surface-600" />
        <p className="text-white font-semibold">Owners only</p>
        <p className="text-sm mt-1">Pending bills and write-offs are handled by the business owners.</p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <h1 className="text-xl font-bold text-white flex items-center gap-2">
        <Wallet size={22} className="text-primary-400" /> Pending Bills
      </h1>
      <div className="flex gap-2 flex-wrap">
        {PAGE_TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setParams({ tab: t.key })}
            className={`flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors ${
              tab.key === t.key ? "bg-primary-600 text-white" : "bg-surface-800 text-surface-300 hover:text-white"
            }`}
          >
            <t.icon size={16} /> {t.label}
          </button>
        ))}
      </div>
      <tab.Panel />
    </div>
  );
};

export default StaffDebtsPage;
