---
name: Speech provider boundaries
description: Durable rules for voice identity, cache compatibility, and fallback routing across speech providers.
---

Canonical narrator and character voice identities belong to the engine. Provider voice IDs, including provider fallback IDs, belong only in typed mappings selected for the adapter that will actually run.

**Why:** Reusing provider voice IDs as canonical identities makes provider changes unsafe, and forwarding primary mappings to a fallback adapter can select invalid voices or silently break continuity.

**How to apply:** Send every participating voice as a typed engine selection. Attach a provider mapping only when it matches the selected adapter, and strip incompatible mappings before fallback execution.

Cache eligibility must include the full provider route, including every possible fallback provider/model/configuration. Persist both routing identity and actual producer identity, and gate legacy-cache reuse through registry-declared compatibility plus provenance checks.

**Why:** A primary-only routing key can reuse output from an obsolete fallback configuration, while unconditional legacy lookup can reuse heuristic output under an unrelated provider.

**How to apply:** Change route fingerprints whenever any provider in the route changes. Keep historical key reconstruction exact, and let configuration layers—not core stages—declare which legacy identities remain compatible.