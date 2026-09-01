/**
 * Price formatting with adaptive precision for low-priced pairs.
 * - 2 leading zeros after the decimal  -> 5 decimals (0.0052 -> 0.00521)
 * - 3+ leading zeros after the decimal -> 7 decimals (0.0005 -> 0.0005211)
 */
export function formatPrice(n: number): string {
  if (!Number.isFinite(n) || n === 0) return "—";
  const abs = Math.abs(n);
  if (abs >= 1000) return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (abs >= 1) return n.toFixed(4);

  // Count zeros between the decimal point and the first significant digit.
  const zeros = Math.max(0, Math.floor(-Math.log10(abs)) - 0) - 1 + 1;
  const leadingZeros = Math.max(0, Math.floor(-Math.log10(abs)));
  void zeros;
  if (leadingZeros >= 3) return n.toFixed(7);
  if (leadingZeros === 2) return n.toFixed(5);
  return n.toFixed(4);
}
