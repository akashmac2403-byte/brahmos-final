// Match same stock, direction and IST session; blocked S1 setups are labelled separately.
export function annotateConfluence(rows) {
  const groups = new Map();
  for (const row of rows) {
    if (!row.candleTime || !row.symbol || !row.side) continue;
    const key = [row.symbol, row.side, new Date(Date.parse(row.candleTime) + 330 * 60000).toISOString().slice(0, 10)].join("|");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  let confirmed = 0;
  let filtered = 0;
  for (const group of groups.values()) {
    const brahmos = group.filter((row) => row.strategy === "BRAHMOS" && row.status === "SIGNAL");
    const s1Valid = group.filter((row) => row.strategy === "S1" && ["SIGNAL", "CONFIRMS"].includes(row.status));
    const s1Blocked = group.filter((row) => row.strategy === "S1" && row.status === "BLOCKED");
    if (!brahmos.length) continue;
    if (s1Valid.length) {
      for (const row of [...brahmos, ...s1Valid]) row.confluence = "confirmed";
      confirmed++;
    } else if (s1Blocked.length) {
      for (const row of [...brahmos, ...s1Blocked]) row.confluence = "filtered";
      filtered++;
    }
  }
  return { confirmed, filtered };
}
