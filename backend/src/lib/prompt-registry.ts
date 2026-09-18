import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PromptRegistrySchema } from "@ai-drama/contracts";

const here = dirname(fileURLToPath(import.meta.url));

let cached: ReturnType<typeof PromptRegistrySchema.parse> | null = null;

export function loadPromptRegistry() {
  if (cached) return cached;
  const path = join(here, "../../../../config/prompt-registry.json");
  const raw = readFileSync(path, "utf-8");
  cached = PromptRegistrySchema.parse(JSON.parse(raw));
  return cached;
}
