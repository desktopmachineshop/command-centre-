import type { Queryable } from "@cc/travel";

export interface TripChatLine {
  from: string;
  text: string;
  at: string;
}

/**
 * A trip chat's conversation as it went, oldest first: Dave's messages and the agent's answers
 * (reports from other roles too). The last `limit` lines; for the agent to look back over it.
 */
export async function tripChatLines(db: Queryable, taskId: string, limit = 40): Promise<TripChatLine[]> {
  const [first, replies, runs] = await Promise.all([
    db.query(`select t.created_at, e.payload->>'text' as text from tasks t join events e on e.id = t.event_id where t.id = $1`, [taskId]),
    db.query(`select text, author, kind, created_at from task_replies where task_id = $1`, [taskId]),
    db.query(`select result, coalesce(finished_at, started_at) as at from agent_runs where task_id = $1 and result is not null and result <> ''`, [taskId]),
  ]);
  if (!first.rows[0]) return [];
  const iso = (d: unknown) => new Date(d as string).toISOString();
  const lines: TripChatLine[] = [
    { from: "Dave", text: String(first.rows[0].text ?? ""), at: iso(first.rows[0].created_at) },
    ...replies.rows.map((r) => ({ from: !r.author || r.author === "dave" ? "Dave" : `${r.author} (${r.kind === "followup" ? "follow-up" : "report"})`, text: String(r.text), at: iso(r.created_at) })),
    ...runs.rows.map((r) => ({ from: "You", text: String(r.result), at: iso(r.at) })),
  ];
  return lines.sort((a, b) => a.at.localeCompare(b.at)).slice(-limit);
}

/** The lines as text for an agent, long answers shortened. */
export function tripChatText(lines: TripChatLine[]): string {
  if (!lines.length) return "Nothing has been said in this trip's chat yet.";
  return lines.map((l) => `[${l.at.slice(0, 16).replace("T", " ")}] ${l.from}: ${l.text.length > 2000 ? `${l.text.slice(0, 2000)} […]` : l.text}`).join("\n\n");
}
