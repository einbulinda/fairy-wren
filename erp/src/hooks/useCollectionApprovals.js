import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { apiErrorMessage } from "@/services/mpesa.service";
import { fetchBillTransfers } from "@/services/billTransfers.service";
import {
  decideCheckpoint,
  decideRecovery,
  fetchCollectionApprovals,
  fetchCollectionPendingCount,
  fetchRecoveries,
  fetchRecoveriesCount,
  restoreCreditLimit,
} from "@/services/collections.service";

/** Checkpoints for the Owners; the waiting list refreshes every 30 s. */
export const useCollectionApprovals = (status = "pending") =>
  useQuery({
    queryKey: ["collection-approvals", status],
    queryFn: () => fetchCollectionApprovals(status),
    refetchInterval: status === "pending" ? 30 * 1000 : false,
    staleTime: 15 * 1000,
  });

/**
 * Waiting checkpoints, bill transfers and recoveries to confirm, per Approvals tab
 * (see useApprovalCounts). Owners only.
 */
export const usePendingApprovalCount = (enabled) =>
  useQuery({
    queryKey: ["approvals-pending-count"],
    queryFn: async () => {
      const [cp, transfers, rec] = await Promise.all([
        fetchCollectionPendingCount(),
        fetchBillTransfers("pending"),
        fetchRecoveriesCount(),
      ]);
      return {
        collections: cp?.pending || 0,
        transfers: transfers?.length || 0,
        recoveries: rec?.proposed || 0,
      };
    },
    enabled,
    refetchInterval: 60 * 1000,
    staleTime: 30 * 1000,
  });

export const useDecideCheckpoint = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: decideCheckpoint,
    onSuccess: (r) => {
      toast.success(
        r.status === "approved"
          ? `Plan approved${r.extended ? ` · ${r.extended} extension${r.extended === 1 ? "" : "s"} granted` : ""}`
          : "Sent back to the waiter to change",
      );
      qc.invalidateQueries({ queryKey: ["collection-approvals"] });
      qc.invalidateQueries({ queryKey: ["approvals-pending-count"] });
    },
    onError: (err) => {
      toast.error(apiErrorMessage(err, "Could not save the decision"));
      qc.invalidateQueries({ queryKey: ["collection-approvals"] });
    },
  });
};

export const useRecoveries = (status = "proposed") =>
  useQuery({
    queryKey: ["recoveries", status],
    queryFn: () => fetchRecoveries(status),
    refetchInterval: status === "proposed" ? 60 * 1000 : false,
    staleTime: 15 * 1000,
  });

const RECOVERY_DONE = { confirm: "Recovery confirmed for payroll", deducted: "Marked as deducted", cancel: "Recovery cancelled" };

export const useDecideRecovery = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: decideRecovery,
    onSuccess: (_r, vars) => {
      toast.success(RECOVERY_DONE[vars.action] || "Saved");
      qc.invalidateQueries({ queryKey: ["recoveries"] });
      qc.invalidateQueries({ queryKey: ["approvals-pending-count"] });
    },
    onError: (err) => {
      toast.error(apiErrorMessage(err, "Could not save"));
      qc.invalidateQueries({ queryKey: ["recoveries"] });
    },
  });
};

export const useRestoreCreditLimit = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: restoreCreditLimit,
    onSuccess: (r) => {
      toast.success(
        r.uncoveredLapsed
          ? `Limit restored, but ${r.uncoveredLapsed} lapsed bill${r.uncoveredLapsed === 1 ? "" : "s"} without a confirmed recovery will revoke it again`
          : "Credit limit restored",
        { duration: r.uncoveredLapsed ? 8000 : 4000 },
      );
      qc.invalidateQueries({ queryKey: ["users"] });
    },
    onError: (err) => toast.error(apiErrorMessage(err, "Could not restore the limit")),
  });
};
