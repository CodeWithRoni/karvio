// Excel exports start with a few report lines (shop, title, period, printed by) above the table:
// these tests read the table itself, from its header row on.
export const xlsxTable = (rows) => rows.slice(Math.max(0, rows.findIndex((r) => r.filter((v) => v !== undefined && v !== null && v !== '').length > 1)));
