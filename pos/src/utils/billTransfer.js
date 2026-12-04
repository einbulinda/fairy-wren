/** A bill changes owner at most this many times (the API enforces it too). */
export const MAX_BILL_TRANSFERS = 3;

/** Transfers a bill has left; accepts POS bills (transfer_count) or report bills (transferCount). */
export const transfersLeft = (bill) =>
  Math.max(0, MAX_BILL_TRANSFERS - Number(bill?.transfer_count ?? bill?.transferCount ?? 0));

/** Bills can be voided only in their first 24 hours (the API enforces it too). */
export const VOID_WINDOW_HOURS = 24;

export const voidExpired = (bill) => {
  if (bill?.void_expired != null || bill?.voidExpired != null) return !!(bill.void_expired ?? bill.voidExpired);
  const at = new Date(bill?.created_at ?? bill?.createdAt ?? NaN).getTime();
  return Number.isFinite(at) && Date.now() - at > VOID_WINDOW_HOURS * 3600 * 1000;
};

/**
 * TransferBillModal works on POS bills (snake_case). Report and checkpoint
 * bills are camelCase: adapt one.
 * @param {object} b  bill with id, invoiceNumber, customerName, pendingTransfer
 * @param {{ id: string, name: string }} owner  the bill's current owner
 */
export const toTransferBill = (b, owner) => ({
  id: b.id,
  invoice_number: b.invoiceNumber,
  customer_name: b.customerName,
  owner_id: owner?.id,
  owner_user: owner?.id ? { id: owner.id, name: owner.name } : null,
  transfer_count: b.transferCount ?? 0,
  pending_transfer: b.pendingTransfer
    ? {
        id: b.pendingTransfer.id,
        to_user: b.pendingTransfer.toUser ?? b.pendingTransfer.to_user,
        requested_by: b.pendingTransfer.requestedBy ?? b.pendingTransfer.requested_by,
        note: b.pendingTransfer.note,
      }
    : null,
});
