/**
 * Judge calls for a run: one per resume per requirement. A `yoe` requirement is judged in code
 * from the computed facts, so it costs no model call. (The per-application summary is one more
 * call per resume and is not counted here.)
 */
export function estimateJudgeCalls(
  resumes: number,
  requirements: ReadonlyArray<{ kind: string }>,
): number {
  const judged = requirements.filter((r) => r.kind !== "yoe").length;
  return Math.max(0, resumes) * judged;
}
