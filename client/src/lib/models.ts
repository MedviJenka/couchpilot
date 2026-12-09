/** Static Claude metadata, kept apart from lib/claude.ts so the SDK itself loads only when Claude is actually used. */

export const MODELS = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", note: "Default. Deepest reasoning" },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", note: "Faster, cheaper" },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", note: "Fastest, cheapest" },
] as const;

export function modelLabel(id: string): string {
  return MODELS.find((m) => m.id === id)?.label ?? id;
}

export type AnalysisKind = "prep" | "second_opinion" | "questions";

export const ANALYSES: Record<AnalysisKind, { label: string; ask: string }> = {
  prep: {
    label: "Interview prep",
    ask:
      "Prepare me for an interview for this role. Give: (1) 5-7 likely technical questions specific to this posting, (2) what they will probe given the gaps, " +
      "(3) 3 talking points to prepare. Ground everything in the posting and the stored fit analysis. Do not invent my experience: phrase talking points as " +
      "'If you have done X, lead with it' rather than claiming it.",
  },
  second_opinion: {
    label: "Second opinion",
    ask:
      "Give an independent read of this fit: the strongest matches, the real risks, anything the stored score may have missed, and a one-line verdict " +
      "(apply / maybe / skip) with the reason. Be direct and brief.",
  },
  questions: {
    label: "Questions to ask them",
    ask: "Write 6 sharp questions I could ask the hiring team that are specific to this posting (team, stack, scope, success in 90 days). One line each.",
  },
};

/** Lazy handle on the SDK-backed module. */
export const loadClaude = () => import("./claude");
