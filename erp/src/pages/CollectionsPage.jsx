import { useMemo, useState } from "react";
import { AlertTriangle, ClipboardList, Loader2, Pencil, Phone, Search, Undo2, UserCheck, X } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import {
  canManageCollections,
  useManagementBills,
  useReleaseCollection,
  useSaveCollectionDetails,
  useSuggestedContact,
} from "@/hooks/useManagementCollections";
import { fmt, fmtDateTime } from "@/utils/formatters";

/*
 * Management collection checkpoint: management takes over the collection of
 * an open bill (who collects it, the customer's contact, remarks and a due
 * date). A bill with details here is out of its staff member's POS checkpoint
 * until it is paid or handed back.
 */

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

const addDays = (d, n) => {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

const STAFF_DUE = {
  ok: ["Not yet due", "bg-sky-500/15 text-sky-300"],
  overdue: ["Overdue", "bg-orange-500/15 text-orange-300"],
  lapsed: ["Lapsed", "bg-red-500/15 text-red-300"],
};

const TABS = [
  { key: "needs", label: "Needs details", total: "needsDetails" },
  { key: "managed", label: "With management", total: "withManagement" },
  { key: "pastDue", label: "Past due date", total: "pastDue" },
];

const inputCls =
  "w-full bg-surface-900 border border-surface-700 rounded-lg px-3 py-2 text-sm text-white placeholder-surface-500 focus:outline-none focus:border-primary-500";

const Card = ({ label, value, sub, tone = "text-white", active, onClick }) => (
  <button
    onClick={onClick}
    className={`text-left bg-surface-800/50 border rounded-xl p-4 transition-colors ${
      active ? "border-primary-500/60" : "border-surface-700 hover:border-surface-600"
    }`}
  >
    <p className="text-[11px] uppercase tracking-wide text-surface-500">{label}</p>
    <p className={`text-xl font-bold mt-1 ${tone}`}>{value}</p>
    {sub && <p className="text-xs text-surface-500 mt-0.5">{sub}</p>}
  </button>
);

const DueChip = ({ a }) => {
  const tone = a.overdue
    ? "bg-red-500/15 text-red-300"
    : a.daysLeft <= 2
      ? "bg-amber-500/15 text-amber-300"
      : "bg-green-500/15 text-green-300";
  const text = a.overdue
    ? `${-a.daysLeft} day${a.daysLeft === -1 ? "" : "s"} past`
    : a.daysLeft === 0
      ? "Due today"
      : `${a.daysLeft} day${a.daysLeft === 1 ? "" : "s"} left`;
  return <span className={`px-2 py-0.5 rounded-full text-[11px] whitespace-nowrap ${tone}`}>{text}</span>;
};

const StaffCell = ({ owner }) =>
  owner ? (
    <>
      <p className="text-white">{titleCase(owner.name)}</p>
      <p className="text-[11px] text-surface-500">
        {owner.role}
        {!owner.active && <span className="ml-1.5 px-1.5 py-px rounded-full bg-red-500/20 text-red-300">Left</span>}
      </p>
    </>
  ) : (
    <span className="text-surface-500">No owner</span>
  );

/* ── Form ─────────────────────────────────────────────────────────────── */

const OTHER = "__other__";

const DetailsForm = ({ bill, staff, today, maxDueDate, onClose }) => {
  const a = bill.assignment;
  const [who, setWho] = useState(a ? a.responsible.profileId || OTHER : "");
  const [otherName, setOtherName] = useState(a && !a.responsible.profileId ? a.responsible.name : "");
  const [typedContact, setTypedContact] = useState(a?.customerContact ?? null); // null: not typed yet
  const [remarks, setRemarks] = useState(a?.remarks || "");
  const [dueDate, setDueDate] = useState(a?.dueDate || addDays(today, 7));
  const save = useSaveCollectionDetails();
  const suggestion = useSuggestedContact(bill.id, !a?.customerContact);

  // Until something is typed, the contact is the customer's M-Pesa / profile number.
  const suggested = suggestion.data?.contact || "";
  const contact = typedContact ?? suggested;

  const responsibleOk = who && (who !== OTHER || otherName.trim().length >= 2);
  const dateOk = dueDate && dueDate >= today && dueDate <= maxDueDate;
  const canSave = responsibleOk && remarks.trim().length >= 3 && dateOk && !save.isPending;
  const fromSuggestion = typedContact === null && !!suggested;

  const submit = (e) => {
    e.preventDefault();
    if (!canSave) return;
    save.mutate(
      {
        billId: bill.id,
        ...(who === OTHER ? { responsibleName: otherName.trim() } : { responsibleProfileId: who }),
        customerContact: contact.trim(),
        remarks: remarks.trim(),
        dueDate,
      },
      { onSuccess: onClose },
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4" onClick={onClose}>
      <form
        onSubmit={submit}
        onClick={(e) => e.stopPropagation()}
        className="w-full sm:max-w-lg max-h-[92vh] overflow-y-auto bg-surface-900 border border-surface-700 rounded-t-2xl sm:rounded-2xl shadow-xl"
      >
        <div className="flex items-start gap-3 p-4 border-b border-surface-700">
          <div className="flex-1 min-w-0">
            <h2 className="font-semibold text-white">{a ? "Edit collection details" : "Collection details"}</h2>
            <p className="text-xs text-surface-400 mt-0.5">
              {titleCase(bill.customerName) || "No name"} · <span className="font-mono">{bill.invoiceNumber}</span> ·{" "}
              <span className="text-amber-300 font-semibold">{fmt(bill.outstanding)}</span> owed
            </p>
            <p className="text-[11px] text-surface-500 mt-0.5">
              Staff: {bill.owner ? titleCase(bill.owner.name) : "none"} · opened {fmtDay(bill.businessDate)} ({bill.ageDays} days)
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 rounded-lg text-surface-400 hover:bg-surface-800" aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="p-4 space-y-4">
          <label className="block text-xs text-surface-400">
            Responsible for collecting
            <select value={who} onChange={(e) => setWho(e.target.value)} className={`${inputCls} mt-1`}>
              <option value="">Choose…</option>
              {staff.map((s) => (
                <option key={s.id} value={s.id}>
                  {titleCase(s.name)} ({s.role})
                </option>
              ))}
              <option value={OTHER}>Someone else…</option>
            </select>
          </label>
          {who === OTHER && (
            <input
              value={otherName}
              onChange={(e) => setOtherName(e.target.value)}
              maxLength={120}
              autoFocus
              placeholder="Name, e.g. a collector or the customer's employer"
              className={inputCls}
            />
          )}

          <label className="block text-xs text-surface-400">
            Customer contact <span className="text-surface-500">(if available)</span>
            <div className="relative mt-1">
              <Phone size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-surface-500" />
              <input
                value={contact}
                onChange={(e) => setTypedContact(e.target.value)}
                maxLength={100}
                inputMode="tel"
                placeholder="07XX XXX XXX"
                className={`${inputCls} pl-9 font-mono`}
              />
            </div>
            {fromSuggestion && (
              <span className="block mt-1 text-[11px] text-sky-300">
                {suggestion.data.source === "stk" ? "From their M-Pesa payments" : "From the customer's profile"}
              </span>
            )}
          </label>

          <label className="block text-xs text-surface-400">
            Remarks
            <textarea
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              maxLength={1000}
              rows={3}
              placeholder="What was agreed, or what is being done to collect it"
              className={`${inputCls} mt-1 resize-y`}
            />
          </label>

          <div>
            <label className="block text-xs text-surface-400">
              To be settled by
              <input
                type="date"
                value={dueDate}
                min={today}
                max={maxDueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className={`${inputCls} mt-1`}
              />
            </label>
            <div className="flex flex-wrap gap-1.5 mt-2">
              {[3, 7, 14, 30].map((n) => (
                <button
                  key={n}
                  type="button"
                  onClick={() => setDueDate(addDays(today, n))}
                  className={`px-2.5 py-1 rounded-lg text-xs border ${
                    dueDate === addDays(today, n)
                      ? "border-primary-500 text-primary-300 bg-primary-600/10"
                      : "border-surface-700 text-surface-300 hover:bg-surface-800"
                  }`}
                >
                  {n} days
                </button>
              ))}
            </div>
            {dueDate && !dateOk && (
              <p className="text-[11px] text-red-300 mt-1">
                Between {fmtDay(today)} and {fmtDay(maxDueDate)}.
              </p>
            )}
          </div>

          {!a && bill.owner?.role !== "owner" && (
            <p className="text-[11px] text-surface-500 flex gap-1.5">
              <UserCheck size={13} className="shrink-0 mt-px" />
              Once saved, {bill.owner ? titleCase(bill.owner.name) : "the staff member"} no longer plans this bill at the POS
              checkpoint, and it no longer counts against their limit.
            </p>
          )}
        </div>

        <div className="flex gap-2 justify-end p-4 border-t border-surface-700">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-lg text-sm text-surface-300 hover:bg-surface-800">
            Cancel
          </button>
          <button
            type="submit"
            disabled={!canSave}
            className="px-4 py-2 rounded-lg bg-primary-600 hover:bg-primary-700 text-sm font-semibold text-white disabled:opacity-40 flex items-center gap-2"
          >
            {save.isPending && <Loader2 size={14} className="animate-spin" />} Save details
          </button>
        </div>
      </form>
    </div>
  );
};

/* ── Rows ─────────────────────────────────────────────────────────────── */

const HandBack = ({ bill }) => {
  const [confirm, setConfirm] = useState(false);
  const release = useReleaseCollection();
  if (!confirm) {
    return (
      <button
        onClick={() => setConfirm(true)}
        title="Hand back to the staff member's checkpoint"
        className="px-2.5 py-1 rounded-lg text-xs text-surface-300 hover:bg-surface-700 flex items-center gap-1"
      >
        <Undo2 size={12} /> Return to staff
      </button>
    );
  }
  return (
    <span className="flex items-center gap-1.5">
      <button onClick={() => setConfirm(false)} className="px-2 py-1 rounded-lg text-xs text-surface-400 hover:bg-surface-700">
        Back
      </button>
      <button
        onClick={() => release.mutate({ billId: bill.id })}
        disabled={release.isPending}
        className="px-2.5 py-1 rounded-lg bg-amber-600 hover:bg-amber-700 text-xs font-semibold text-white disabled:opacity-40 flex items-center gap-1"
      >
        {release.isPending && <Loader2 size={12} className="animate-spin" />} Return
      </button>
    </span>
  );
};

const Actions = ({ bill, onEdit, ownBill }) => {
  if (ownBill) return <span className="text-[11px] text-surface-500">your bill: an Owner decides</span>;
  if (!bill.assignment) {
    return (
      <button
        onClick={onEdit}
        className="px-3 py-1.5 rounded-lg bg-primary-600 hover:bg-primary-700 text-xs font-semibold text-white whitespace-nowrap"
      >
        Add details
      </button>
    );
  }
  return (
    <span className="flex items-center gap-1 justify-end flex-wrap">
      <button onClick={onEdit} className="px-2.5 py-1 rounded-lg text-xs text-primary-300 hover:bg-surface-700 flex items-center gap-1">
        <Pencil size={12} /> Edit
      </button>
      <HandBack bill={bill} />
    </span>
  );
};

const AssignmentCell = ({ a }) => (
  <div className="space-y-0.5 min-w-48">
    <p className="text-white flex items-center gap-2 flex-wrap">
      {titleCase(a.responsible.name)}
      <DueChip a={a} />
    </p>
    <p className="text-[11px] text-surface-400">
      by {fmtDay(a.dueDate)}
      {a.customerContact && <span className="font-mono"> · {a.customerContact}</span>}
    </p>
    <p className="text-xs text-surface-300 line-clamp-2" title={a.remarks}>
      {a.remarks}
    </p>
    <p className="text-[10px] text-surface-500">
      {a.updatedBy ? `Edited by ${titleCase(a.updatedBy.name)} ${fmtDateTime(a.updatedAt)}` : `By ${titleCase(a.createdBy.name)} ${fmtDateTime(a.createdAt)}`}
    </p>
  </div>
);

const StaffDueCell = ({ bill }) =>
  bill.staffDue ? (
    <>
      <span className={`px-2 py-0.5 rounded-full text-[11px] ${STAFF_DUE[bill.staffDue.state][1]}`}>
        {STAFF_DUE[bill.staffDue.state][0]}
      </span>
      <p className="text-[11px] text-surface-500 mt-1">{fmtDay(bill.staffDue.dueDate)}</p>
    </>
  ) : (
    <span className="text-[11px] text-surface-500">Owner's bill</span>
  );

/* ── Page ─────────────────────────────────────────────────────────────── */

const CollectionsPage = () => {
  const { user } = useAuth();
  const allowed = canManageCollections(user);
  const { data, isLoading, isError } = useManagementBills();
  const [tab, setTab] = useState("needs");
  const [q, setQ] = useState("");
  const [editing, setEditing] = useState(null);

  const list = useMemo(() => {
    if (!data) return [];
    const term = q.trim().toLowerCase();
    const rows = data.bills.filter((b) =>
      tab === "needs" ? !b.assignment : tab === "managed" ? !!b.assignment : b.assignment?.overdue,
    );
    const hits = term
      ? rows.filter((b) =>
          [b.customerName, b.invoiceNumber, b.owner?.name, b.assignment?.responsible.name, b.assignment?.customerContact]
            .filter(Boolean)
            .some((s) => s.toLowerCase().includes(term)),
        )
      : rows;
    // Oldest debts first; managed bills by their due date.
    return [...hits].sort((x, y) =>
      tab === "needs" ? y.ageDays - x.ageDays : x.assignment.dueDate.localeCompare(y.assignment.dueDate),
    );
  }, [data, tab, q]);

  if (!allowed) {
    return (
      <div className="p-6 text-center text-surface-400 text-sm">
        You need the "Manage Collections" permission to use this page.
      </div>
    );
  }

  const isOwn = (b) => b.owner?.id === user?.id && user?.role !== "owner";
  const editingBill = editing && data?.bills.find((b) => b.id === editing);

  return (
    <div className="p-4 sm:p-6 space-y-5 max-w-7xl mx-auto">
      <div>
        <h1 className="text-xl font-bold text-white flex items-center gap-2">
          <ClipboardList size={20} className="text-primary-400" /> Collections
        </h1>
        <p className="text-sm text-surface-400 mt-1 max-w-3xl">
          Take over the collection of open bills: who collects, the customer's contact, remarks and the date it should be
          settled by. Bills with details here leave the staff member's POS checkpoint.
        </p>
      </div>

      {isLoading || !data ? (
        <div className="py-16 text-center text-surface-500 text-sm">{isError ? "Could not load the bills." : "Loading…"}</div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {TABS.map((t) => {
              const tot = data.totals[t.total];
              const tone =
                t.key === "pastDue" && tot.count > 0 ? "text-red-300" : t.key === "needs" ? "text-amber-300" : "text-white";
              return (
                <Card
                  key={t.key}
                  label={t.label}
                  value={fmt(tot.owed)}
                  sub={`${tot.count} bill${tot.count === 1 ? "" : "s"}`}
                  tone={tone}
                  active={tab === t.key}
                  onClick={() => setTab(t.key)}
                />
              );
            })}
          </div>

          <div className="flex flex-col sm:flex-row sm:items-center gap-3">
            <div className="flex gap-1 p-1 bg-surface-800/60 border border-surface-700 rounded-xl overflow-x-auto">
              {TABS.map((t) => (
                <button
                  key={t.key}
                  onClick={() => setTab(t.key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap ${
                    tab === t.key ? "bg-primary-600 text-white" : "text-surface-300 hover:bg-surface-700"
                  }`}
                >
                  {t.label} <span className="opacity-70">{data.totals[t.total].count}</span>
                </button>
              ))}
            </div>
            <div className="relative sm:ml-auto sm:w-72">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-surface-500" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Customer, bill, staff, contact…"
                className={`${inputCls} pl-9`}
              />
            </div>
          </div>

          {tab === "pastDue" && list.length > 0 && (
            <p className="text-xs text-red-300 flex items-center gap-1.5">
              <AlertTriangle size={13} /> These are past the date management set. Follow up, set a new date, or return them to
              staff.
            </p>
          )}

          {list.length === 0 ? (
            <div className="py-16 text-center text-surface-500 text-sm">
              {q ? "No bill matches." : tab === "needs" ? "Every open bill has collection details." : "Nothing here."}
            </div>
          ) : (
            <>
              {/* Desktop */}
              <div className="hidden md:block border border-surface-700 rounded-xl overflow-x-auto bg-surface-800/30">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-[11px] uppercase text-surface-500">
                      <th className="px-4 py-2.5">Bill</th>
                      <th className="px-4 py-2.5">Staff</th>
                      <th className="px-4 py-2.5">Opened</th>
                      <th className="px-4 py-2.5">{tab === "needs" ? "Staff due" : "Management"}</th>
                      <th className="px-4 py-2.5 text-right">Owed</th>
                      <th className="px-4 py-2.5" />
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((b) => (
                      <tr key={b.id} className="border-t border-surface-700/50 align-top">
                        <td className="px-4 py-2.5">
                          <p className="text-white">{titleCase(b.customerName) || "—"}</p>
                          <p className="font-mono text-[11px] text-surface-500">{b.invoiceNumber}</p>
                        </td>
                        <td className="px-4 py-2.5">
                          <StaffCell owner={b.owner} />
                        </td>
                        <td className="px-4 py-2.5 whitespace-nowrap text-surface-300">
                          {fmtDay(b.businessDate)}
                          <p className="text-[11px] text-surface-500">{b.ageDays} days ago</p>
                        </td>
                        <td className="px-4 py-2.5">{b.assignment ? <AssignmentCell a={b.assignment} /> : <StaffDueCell bill={b} />}</td>
                        <td className="px-4 py-2.5 text-right whitespace-nowrap">
                          <p className="font-semibold text-amber-300">{fmt(b.outstanding)}</p>
                          {b.pending > 0 && <p className="text-[11px] text-surface-500">{fmt(b.pending)} waiting</p>}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <Actions bill={b} ownBill={isOwn(b)} onEdit={() => setEditing(b.id)} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Phones and tablets */}
              <div className="md:hidden space-y-3">
                {list.map((b) => (
                  <div key={b.id} className="border border-surface-700 rounded-xl bg-surface-800/40 p-4 space-y-3">
                    <div className="flex items-start gap-3">
                      <div className="flex-1 min-w-0">
                        <p className="text-white font-medium truncate">{titleCase(b.customerName) || "—"}</p>
                        <p className="text-[11px] text-surface-500">
                          <span className="font-mono">{b.invoiceNumber}</span> · {fmtDay(b.businessDate)} ({b.ageDays} days)
                        </p>
                        <p className="text-[11px] text-surface-400 mt-0.5">
                          Staff: {b.owner ? titleCase(b.owner.name) : "none"}
                          {b.owner && !b.owner.active && <span className="text-red-300"> (left)</span>}
                        </p>
                      </div>
                      <p className="font-semibold text-amber-300 whitespace-nowrap">{fmt(b.outstanding)}</p>
                    </div>
                    {b.assignment ? <AssignmentCell a={b.assignment} /> : <StaffDueCell bill={b} />}
                    <div className="flex justify-end">
                      <Actions bill={b} ownBill={isOwn(b)} onEdit={() => setEditing(b.id)} />
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}

      {editingBill && (
        <DetailsForm
          bill={editingBill}
          staff={data.staff}
          today={data.today}
          maxDueDate={data.maxDueDate}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
};

export default CollectionsPage;
