import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { apiErrorMessage } from "@/services/mpesa.service";
import { approveBillTransfer, fetchBillTransfers, rejectBillTransfer } from "@/services/billTransfers.service";

/** Bill ownership transfers; pending ones refresh every 30 s (a waiter may accept by PIN meanwhile). */
export const useBillTransfers = (status = "pending") =>
  useQuery({
    queryKey: ["bill-transfers", status],
    queryFn: () => fetchBillTransfers(status),
    refetchInterval: status === "pending" ? 30 * 1000 : false,
    staleTime: 15 * 1000,
  });

const useDecision = (fn, verb) => {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      toast.success(`Transfer ${verb}`);
      qc.invalidateQueries({ queryKey: ["bill-transfers"] });
    },
    onError: (err) => {
      toast.error(apiErrorMessage(err, `Could not ${verb === "approved" ? "approve" : "reject"} the transfer`));
      // Someone else may have decided it already: refresh the list.
      qc.invalidateQueries({ queryKey: ["bill-transfers"] });
    },
  });
};

export const useApproveBillTransfer = () => useDecision(approveBillTransfer, "approved");
export const useRejectBillTransfer = () => useDecision(rejectBillTransfer, "rejected");
