export type Recipient = {
  revision: string; kind: "school" | "sales"; org: string; organization: string;
  level: string | null; email: string; contact: string | null; previous: string[];
  state: "approved" | "blocked" | "pending" | "rejected";
};

export function planBatch(rows: Recipient[], file: string) {
  const seen = new Set<string>();
  return rows.map(row => {
    const email = row.email.trim().toLowerCase();
    const reason = row.state !== "approved" ? row.state
      : row.previous.includes(file) ? "previous" : seen.has(email) ? "duplicate" : null;
    if (!reason) seen.add(email);
    return { row, reason };
  });
}
