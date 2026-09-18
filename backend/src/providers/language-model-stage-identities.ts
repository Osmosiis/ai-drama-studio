import { stableHash } from "../lib/cache-key.js";
import type { LanguageModelAttemptContext, LanguageModelPurpose } from "./language-model.js";

const schemaVersions: Record<LanguageModelPurpose, string> = {
  planning: "planning.llm.response.v1",
  continuity: "continuity.llm.response.v1",
  script: "script.llm.response.v1",
  scene_planning: "scene_planning.llm.response.v1",
};

export function stageAttemptContext(
  purpose: LanguageModelPurpose,
  system: string,
  user: string,
  parameters: Record<string, unknown>,
): LanguageModelAttemptContext {
  return {
    purpose,
    promptIdentity: {
      id: `${purpose}.llm.prompt`,
      version: "1",
      fingerprint: stableHash({ system, user }),
    },
    schemaIdentity: {
      id: `${purpose}.llm.response`,
      version: "1",
      fingerprint: stableHash(schemaVersions[purpose]),
    },
    meaningfulParameters: parameters,
  };
}