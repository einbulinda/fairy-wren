import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { apiErrorMessage } from "@/services/mpesa.service";
import { fetchBillTransfers } from "@/services/billTransfers.service";
import {
  decideCheckpoint,
  fetchCollectionApprovals,
  fetchCollectionPendingCount,
} from "@/services/collections.service";

/** Checkpoints for the Owners; the waiting list refreshes every 30 s. */
export const useCollectionApprovals = (status = "pending") =>
  useQuery({
    queryKey: ["collection-approvals", status],
    queryFn: () => fetchCollectionApprovals(status),
    refetchInterval: status === "pending" ? 30 * 1000 : false,
    staleTime: 15 * 1000,
  });

/** Waiting checkpoints + waiting bill transfers (sidebar badge). Owners only. */
export const usePendingApprovalCount = (enabled) =>
  useQuery({
    queryKey: ["approvals-pending-count"],
    queryFn: async () => {
      const [cp, transfers] = await Promise.all([fetchCollectionPendingCount(), fetchBillTransfers("pending")]);
      return (cp?.pending || 0) + (transfers?.length || 0);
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
