import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { apiErrorMessage } from "@/services/mpesa.service";
import {
  fetchCheckpointLog,
  fetchDebts,
  fetchDepartedDebts,
  fetchPromiseReport,
  fetchWriteOffs,
  writeOffBill,
} from "@/services/collections.service";

/** Every bill still owed, by staff member (Owners). */
export const useStaffDebts = () =>
  useQuery({ queryKey: ["staff-debts"], queryFn: fetchDebts, staleTime: 30 * 1000 });

/** Bills of staff who have left (dashboard card). Owners only. */
export const useDepartedDebts = (enabled) =>
  useQuery({ queryKey: ["staff-debts", "departed"], queryFn: fetchDepartedDebts, enabled, staleTime: 60 * 1000 });

export const useWriteOffs = (range) =>
  useQuery({ queryKey: ["bad-debt-write-offs", range], queryFn: () => fetchWriteOffs(range), staleTime: 30 * 1000 });

export const usePromiseReport = (range) =>
  useQuery({ queryKey: ["collection-promises", range], queryFn: () => fetchPromiseReport(range), staleTime: 60 * 1000 });

export const useCheckpointLog = (range) =>
  useQuery({ queryKey: ["collection-checkpoint-log", range], queryFn: () => fetchCheckpointLog(range), staleTime: 60 * 1000 });

/** Write a bill off as bad debt (Dr 7209 / Cr 1201). */
export const useWriteOffBill = () => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: writeOffBill,
    onSuccess: (r) => {
      toast.success(`${r.invoiceNumber} written off as bad debt`);
      qc.invalidateQueries({ queryKey: ["staff-debts"] });
      qc.invalidateQueries({ queryKey: ["bad-debt-write-offs"] });
      qc.invalidateQueries({ queryKey: ["recoveries"] });
      qc.invalidateQueries({ queryKey: ["approvals-pending-count"] });
    },
    onError: (err) => toast.error(apiErrorMessage(err, "Could not write the bill off")),
  });
};
