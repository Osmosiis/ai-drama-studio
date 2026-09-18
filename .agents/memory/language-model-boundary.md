---
name: Language-model boundary
description: Durable architecture lesson for generic language-model integrations.
---

Text-producing stages should own their exact prompts, JSON shapes, schemas, and domain postchecks. They pass rendered content and explicit prompt/schema identities to a provider-neutral language-model capability.

Adapters own endpoint, authentication, model selection, response-format transport, vendor response parsing, malformed-output handling, and normalized provider errors. The registry owns compatibility environment selection and fallback routing.

**Why:** Keeping prompts and domain validation in the engine preserves current story behavior while making transport/provider changes adapter-only.

Structured output must be parsed and schema-validated inside the generic adapter before a typed value reaches a stage. Malformed JSON and schema failures are explicit non-retryable language-model errors; transport failures use normalized retryability.

Every successful generation should carry a normalized descriptor containing the actual provider, model, configuration fingerprint, prompt/schema identities, meaningful parameters, usage, warnings, and fallback route/reason. Persist that descriptor inside existing JSON metadata rather than introducing capability-specific schema columns. A heuristic result has source `heuristic`, no model attribution, and must never inherit the configured provider's identity.

Configuration resolution should support registered non-vendor adapters without requiring a vendor key, while retaining legacy environment-variable precedence for the default vendor. Registries must be injectable in tests so provider selection, fallback policy, identity fingerprints, and request semantics can be characterized without network calls.