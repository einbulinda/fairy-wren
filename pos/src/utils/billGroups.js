/** "steve", "Steve ", "STEVE" → one customer. Bills with no name stay apart. */
export const customerKey = (name, billId) => {
  const n = String(name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  return n ? `name:${n}` : `bill:${billId}`;
};

/**
 * Group bills by customer name, in the order the customers first appear.
 * @param {{ id: string, customerName?: string }[]} bills
 * @returns {{ key: string, name: string, bills: object[] }[]}
 */
export function groupBillsByCustomer(bills) {
  const map = new Map();
  for (const b of bills) {
    const key = customerKey(b.customerName, b.id);
    if (!map.has(key)) map.set(key, { key, name: b.customerName, bills: [] });
    map.get(key).bills.push(b);
  }
  return [...map.values()];
}
