import { useState } from "react";
import { ArrowRightLeft, CheckCircle2, ClipboardCheck, Loader2, ShieldAlert, XCircle } from "lucide-react";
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

/**
 * Approvals (sidebar → Main, Owners only). Today: bill ownership transfers.
 * A transfer is final when the new owner accepts it with their PIN on the POS
 * or an Owner approves it here, whichever comes first.
 * (Collection plans and extensions will be approved here too.)
 */
const ApprovalsPage = () => {
  const { user } = useAuth();
  const [status, setStatus] = useState("pending");
  const { data: transfers = [], isLoading, isFetching } = useBillTransfers(status);
  const approve = useApproveBillTransfer();
  const reject = useRejectBillTransfer();
  const busyId = approve.isPending ? approve.variables?.id : reject.isPending ? reject.variables?.id : null;

  if (user?.role !== "owner") {
    return (
      <div className="flex flex-col items-center justify-center py-24 text-center text-surface-400">
        <ShieldAlert size={40} className="mb-3 text-surface-600" />
        <p className="text-white font-semibold">Owners only</p>
        <p className="text-sm mt-1">Approvals are decided by the business owners.</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-white flex items-center gap-2">
          <ClipboardCheck size={22} className="text-primary-400" /> Approvals
        </h1>
        <p className="text-sm text-surface-400 mt-0.5">
          Bill transfers between waiters. A transfer is final when the new owner accepts it with their PIN on the POS or
          an Owner approves it here, whichever comes first.
        </p>
      </div>

      <div className="flex gap-1 border-b border-surface-700 overflow-x-auto">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.key}
            onClick={() => setStatus(tab.key)}
            className={`px-4 py-2.5 text-sm font-medium border-b-2 whitespace-nowrap transition-colors ${
              status === tab.key ? "border-primary-400 text-white" : "border-transparent text-surface-400 hover:text-white"
            }`}
          >
            {tab.label}
            {tab.key === "pending" && status === "pending" && transfers.length > 0 && (
              <span className="ml-2 px-1.5 py-0.5 rounded-full bg-amber-500 text-[10px] font-bold text-black">
                {transfers.length}
              </span>
            )}
          </button>
        ))}
        {isFetching && <Loader2 size={16} className="ml-auto self-center animate-spin text-surface-500" />}
      </div>

      {isLoading ? (
        <div className="py-16 text-center text-surface-400 text-sm">Loading…</div>
      ) : transfers.length === 0 ? (
        <div className="py-16 text-center text-surface-500 text-sm">
          {status === "pending" ? "Nothing waiting for approval." : "No transfers here yet."}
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

export default ApprovalsPage;
