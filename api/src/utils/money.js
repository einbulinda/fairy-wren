/** "KSh 1,500", or "KSh 1,500.50" with cents: the same format as the POS. */
const formatKsh = (value) => {
  const n = Number(value) || 0;
  const hasCents = Math.round(Math.abs(n) * 100) % 100 !== 0;
  return `KSh ${n.toLocaleString("en-KE", { minimumFractionDigits: hasCents ? 2 : 0, maximumFractionDigits: 2 })}`;
};

module.exports = { formatKsh };
