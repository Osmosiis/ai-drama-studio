/** Collapse whitespace and trim — cheap normalization before planning / LLM. */
export function normalizeStoryText(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

export function validateIntakeStory(sourceStory: string): { ok: true } | { ok: false; reason: string } {
  const n = normalizeStoryText(sourceStory);
  if (n.length < 24) {
    return { ok: false, reason: "Story is too short — add at least a few sentences (24+ characters)." };
  }
  return { ok: true };
}
