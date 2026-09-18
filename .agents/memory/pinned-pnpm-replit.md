---
name: Pinned pnpm on Replit
description: Toolchain quirk affecting reliable package-manager execution in this Replit environment.
---

Use Corepack-managed pnpm 9.15.4 for this repository. The workspace PATH should resolve `pnpm` through the Corepack shim in the project-local global-bin directory rather than the system pnpm 10 wrapper.

**Why:** The system pnpm 10 wrapper sees the repository's pinned pnpm 9.15.4 and repeatedly tries to install it through pnpm itself, eventually timing out or exhausting process/thread resources. Corepack resolves the pinned version directly and is verified for install, test, typecheck, and build.

**How to apply:** Confirm `pnpm --version` reports 9.15.4 before package operations. If it does not, use `corepack pnpm` or restore the Corepack shim in the writable PATH directory; do not retry the recursive system-wrapper installation.