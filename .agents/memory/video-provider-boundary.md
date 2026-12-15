---
name: Video provider boundary
description: Durable architecture lesson for generic video-generation provider boundaries and async fallback routing.
---

Video generation adapters must return a discriminated outcome separating pending async jobs (`submitted`/`processing`, no local file required) from completed outputs (`succeeded` with file metadata), and optionally expose status/cancel continuation hooks so durable polling/webhooks can be added later without changing core stages.

**Why:** Video APIs are predominantly asynchronous; forcing pending states to carry final file paths or hard-coding synchronous polling blocks future queue/webhook execution.

**How to apply:**
- Keep capability checks request-aware (`validateVideoRequestCapabilities`): strip optional reference images with a normalized warning for text-only adapters while rejecting explicit required image-to-video or reference requests.
- Share one canonical route fingerprint across resolver, fallback wrapper, persisted provenance, and `routingCacheKey`; compute `outputCacheKey` from the actual producer so fallback output is never reused as if it came from a primary-only route.
- Gate legacy cache dual-read strictly to exact historical default provider/model/configuration with metadata identity checks.
- Validate strict production readiness generically via provider capability metadata plus `validateConfiguration()`, never by provider name.
