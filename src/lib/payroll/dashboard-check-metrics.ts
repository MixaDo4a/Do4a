type CheckReport = {
  net_revenue: number | string | null;
  receipt_count: number | null;
  items_sold_count: number | null;
};

// Keep known counts available for inspection, but do not publish ratios from partial data.
export function summarizeDashboardChecks(reports: Array<CheckReport | null>) {
  let receipts = 0, items = 0, knownItems = 0, net = 0;
  let missingReceipts = 0, missingItems = 0, missingRevenue = 0;
  for (const report of reports) {
    const revenue = report?.net_revenue;
    const validRevenue = revenue !== null && revenue !== undefined
      && String(revenue).trim() !== "" && Number.isFinite(Number(revenue));
    const count = report?.receipt_count;
    const validCount = typeof count === "number" && Number.isInteger(count) && count >= 0
      && !(count === 0 && validRevenue && Number(revenue) > 0);
    const sold = report?.items_sold_count;
    const validItems = typeof sold === "number" && Number.isInteger(sold) && sold >= 0;
    if (validRevenue) net += Number(revenue); else missingRevenue++;
    if (validCount) receipts += count; else missingReceipts++;
    if (validItems) { items += sold; knownItems++; } else missingItems++;
  }
  return {
    receipts, items: knownItems ? items : null,
    missingReceipts, missingItems, missingRevenue,
    averageCheck: receipts && !missingReceipts && !missingRevenue ? net / receipts : null,
    checkDepth: receipts && !missingReceipts && !missingItems ? items / receipts : null,
  };
}
