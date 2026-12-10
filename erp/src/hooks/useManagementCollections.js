import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import toast from "react-hot-toast";
import { apiErrorMessage } from "@/services/mpesa.service";
import {
  fetchManagementBills,
  fetchSuggestedContact,
  releaseCollection,
  saveCollectionDetails,
} from "@/services/collections.service";

/** Owners and admins, or the "Manage Collections" permission. */
export const canManageCollections = (user) =>
  ["owner", "admin"].includes(user?.role) || !!user?.permissions?.includes("manage_collections");

/** Every bill still owed, with management's collection details. */
export const useManagementBills = () =>
  useQuery({ queryKey: ["management-collections"], queryFn: fetchManagementBills, staleTime: 30 * 1000 });

/** The customer's last paid M-Pesa number (or profile phone), to pre-fill the contact. */
export const useSuggestedContact = (billId, enabled) =>
  useQuery({
    queryKey: ["management-collections", "contact", billId],
    queryFn: () => fetchSuggestedContact(billId),
    enabled: !!billId && enabled,
    staleTime: 5 * 60 * 1000,
  });

const useRefresh = () => {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ["management-collections"] });
    qc.invalidateQueries({ queryKey: ["staff-debts"] });
  };
};

export const useSaveCollectionDetails = () => {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: saveCollectionDetails,
    onSuccess: (b) => {
      toast.success(`${b.invoiceNumber}: collection details saved`);
      refresh();
    },
    onError: (err) => toast.error(apiErrorMessage(err, "Could not save the collection details")),
  });
};

export const useReleaseCollection = () => {
  const refresh = useRefresh();
  return useMutation({
    mutationFn: releaseCollection,
    onSuccess: (b) => {
      toast.success(`${b.invoiceNumber} is back on ${b.owner?.name || "the staff member"}'s checkpoint`);
      refresh();
    },
    onError: (err) => toast.error(apiErrorMessage(err, "Could not hand the bill back")),
  });
};
