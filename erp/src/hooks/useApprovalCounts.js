import { useAuth } from "@/hooks/useAuth";
import { usePendingApprovalCount } from "@/hooks/useCollectionApprovals";
import { usePendingReceipts, usePendingStockTakes } from "@/hooks/useInventory";
import { usePendingExchanges } from "@/hooks/useExchanges";

/** Roles the API lets approve stock takes, goods receipts and exchanges. */
export const INVENTORY_APPROVER_ROLES = ["owner", "director"];

export const canSeeApprovals = (role) => INVENTORY_APPROVER_ROLES.includes(role);

/**
 * What waits on the Approvals page, per tab key, plus the total for the
 * sidebar badge. Collection tabs count for Owners only; inventory tabs for
 * Owners and Directors. Realtime events (useRealtimeSync) refresh these at once;
 * the 60 s refetch is the fallback.
 */
export const useApprovalCounts = () => {
  const { user } = useAuth();
  const isOwner = user?.role === "owner";
  const isApprover = canSeeApprovals(user?.role);

  const { data: collection } = usePendingApprovalCount(isOwner);
  const { data: stockTakes = [] } = usePendingStockTakes({ enabled: isApprover });
  const { data: receipts = [] } = usePendingReceipts({ enabled: isApprover });
  const { data: exchanges = [] } = usePendingExchanges({ enabled: isApprover });

  const counts = {
    collections: isOwner ? collection?.collections || 0 : 0,
    transfers: isOwner ? collection?.transfers || 0 : 0,
    recoveries: isOwner ? collection?.recoveries || 0 : 0,
    "stock-takes": isApprover ? stockTakes.length : 0,
    receipts: isApprover ? receipts.length : 0,
    exchanges: isApprover ? exchanges.length : 0,
  };
  counts.total = Object.values(counts).reduce((t, n) => t + n, 0);
  return counts;
};
