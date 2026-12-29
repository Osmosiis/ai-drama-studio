---
name: Provider readiness and safety
description: Why tests are forced offline, how the dev database was baselined, and provider API traps mocked tests miss.
---
- A real OpenAI key can be present in the workspace, so tests strip provider keys and block the network. Keep the paid gate free of any test-environment bypass.
  **Why:** a NODE_ENV=test bypass once let legacy "auto" routes reach a paid API.
- The dev database was first built with db push and the repo has no initial migration; existing databases are baselined with `prisma migrate resolve --applied` after checking `migrate diff`.
  **Why:** `migrate dev` can offer a destructive reset on an unbaselined database. An empty database cannot be built from migrations alone.
- Verify request fields against current provider docs; fetch mocks accept anything. Claude structured output rejects free-form maps; a resubmitted Runway task is billed again.
- Never auto-regenerate paid video; only an explicit manual repair may.
- Model IDs that pass offline tests can already be shut down. Check the provider's deprecation page before proposing a live run.
  **Why:** the default reference-conditioned image model had been retired and every mocked test still passed. The legacy text-only image default is retired too.
- Paid requests are limited per scene by a ledger written before sending; an unknown outcome needs explicit approval. Keep new paid call sites behind it.
