import { serverEnv } from "../config/env.js";
import { loadConfig } from "../lib/config.js";
import { prisma } from "../lib/prisma.js";

/**
 * Durable attempt limit for billable provider requests. A row is written before each request,
 * so the count survives retries, repairs, new pipeline runs and restarts.
 * This limits the number of requests. It is not a dollar limit.
 */
const PAID_PROVIDERS = new Set(["openai", "anthropic", "runway", "elevenlabs"]);
const UNRESOLVED = ["reserved", "submitted", "ambiguous"];

export class PaidAttemptBlockedError extends Error {
  readonly code = "paid_attempt_blocked";
  readonly retryable = false;
  constructor(message: string) {
    super(message);
    this.name = "PaidAttemptBlockedError";
  }
}

export function paidAttemptLimit(): number {
  return Math.max(1, serverEnv.PIPELINE_MAX_SCENE_RETRIES ?? loadConfig().pipeline.maxSceneRetries);
}

export type PaidCall = {
  projectId: string;
  scopeId: string;
  capability: string;
  provider: string;
  model: string;
  /** Identifies the inputs, so an existing provider job is only collected for the same request. */
  requestKey?: string;
};

export type PaidJobHandle = {
  resumeProviderJobId?: string;
  onJobSubmitted: (providerJobId: string) => Promise<void>;
};

/** True only when the provider is known not to be working on, or billing for, the request. */
function isDefinitiveFailure(error: unknown): boolean {
  const e = error as { code?: unknown; providerCode?: unknown; message?: unknown } | null;
  const codes = [e?.code, e?.providerCode].filter((x): x is string => typeof x === "string");
  if (
    codes.some((c) =>
      /^(authentication_error|invalid_request|context_limit|rate_limit|moderation_rejection|unsupported_\w+|invalid_reference|configuration_error|provider_job_failure|malformed_output|schema_validation_failure)$/.test(c),
    )
  ) {
    return true;
  }
  const message = typeof e?.message === "string" ? e.message : "";
  return /(failed|failure):? ?4(?!08)\d\d\b/i.test(message);
}

async function reserve(call: PaidCall): Promise<{ id: string; resumeProviderJobId?: string }> {
  const where = { projectId: call.projectId, scopeId: call.scopeId, capability: call.capability };
  const [rows, approvals] = await Promise.all([
    prisma.paidAttempt.findMany({ where, orderBy: { attempt: "asc" } }),
    prisma.paidAttemptApproval.findMany({ where }),
  ]);
  const approvedSince = (at: Date) => approvals.some((a) => a.createdAt >= at);

  const job = [...rows].reverse().find(
    (r) =>
      r.providerJobId &&
      r.requestKey === (call.requestKey ?? null) &&
      r.provider === call.provider &&
      (r.status === "submitted" || r.status === "succeeded"),
  );
  if (job && !approvedSince(job.updatedAt)) return { id: job.id, resumeProviderJobId: job.providerJobId! };

  const label = `${call.capability} (${call.provider}) for ${call.scopeId === call.projectId ? "this project" : `scene ${call.scopeId}`}`;
  if (rows.some((r) => UNRESOLVED.includes(r.status) && !approvedSince(r.updatedAt))) {
    throw new PaidAttemptBlockedError(
      `Paid attempt blocked: the outcome of an earlier ${label} request is unknown and it may have been billed. Check the provider account, then approve another paid attempt.`,
    );
  }
  const allowed = paidAttemptLimit() + approvals.length;
  if (rows.length >= allowed) {
    throw new PaidAttemptBlockedError(
      `Paid attempt limit reached (${rows.length}/${allowed}) for ${label}. Approve another paid attempt to continue.`,
    );
  }
  try {
    const row = await prisma.paidAttempt.create({
      data: {
        ...where,
        attempt: rows.length + 1,
        status: "reserved",
        provider: call.provider,
        model: call.model,
        requestKey: call.requestKey,
      },
    });
    return { id: row.id };
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      throw new PaidAttemptBlockedError(`Paid attempt blocked: another ${label} request is already in progress.`);
    }
    throw error;
  }
}

export async function runPaidAttempt<T>(call: PaidCall, send: (job: PaidJobHandle) => Promise<T>): Promise<T> {
  if (!PAID_PROVIDERS.has(call.provider)) return send({ onJobSubmitted: async () => {} });
  // A disabled gate means nothing can be sent, so it must not consume an attempt.
  if (!serverEnv.PAID_PROVIDER_GENERATION_ENABLED) return send({ onJobSubmitted: async () => {} });

  const { id, resumeProviderJobId } = await reserve(call);
  let jobId = resumeProviderJobId;
  try {
    const result = await send({
      resumeProviderJobId,
      onJobSubmitted: async (providerJobId) => {
        jobId = providerJobId;
        await prisma.paidAttempt.update({ where: { id }, data: { status: "submitted", providerJobId } });
      },
    });
    await prisma.paidAttempt.update({ where: { id }, data: { status: "succeeded", error: null } });
    return result;
  } catch (error) {
    const terminalJob = (error as { code?: string }).code === "provider_job_failure";
    const status = jobId ? (terminalJob ? "failed" : "submitted") : isDefinitiveFailure(error) ? "failed" : "ambiguous";
    await prisma.paidAttempt.update({
      where: { id },
      data: { status, error: (error instanceof Error ? error.message : String(error)).slice(0, 500) },
    });
    throw error;
  }
}

/** A provider result that failed local checks must not be collected again. */
export async function rejectPaidResult(call: Pick<PaidCall, "projectId" | "scopeId" | "capability">, error: string) {
  const last = await prisma.paidAttempt.findFirst({ where: call, orderBy: { attempt: "desc" } });
  if (last) await prisma.paidAttempt.update({ where: { id: last.id }, data: { status: "failed", error } });
}

export async function listPaidAttempts(projectId: string) {
  const [rows, approvals] = await Promise.all([
    prisma.paidAttempt.findMany({ where: { projectId }, orderBy: { attempt: "asc" } }),
    prisma.paidAttemptApproval.findMany({ where: { projectId } }),
  ]);
  const limit = paidAttemptLimit();
  const groups = new Map<string, typeof rows>();
  for (const row of rows) {
    const key = `${row.scopeId}|${row.capability}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return {
    limit,
    items: [...groups.values()].map((attempts) => {
      const last = attempts[attempts.length - 1]!;
      const mine = approvals.filter((a) => a.scopeId === last.scopeId && a.capability === last.capability);
      const unknown = attempts.some(
        (r) => (r.status === "reserved" || r.status === "ambiguous") && !mine.some((a) => a.createdAt >= r.updatedAt),
      );
      const collectable = last.status === "submitted" && Boolean(last.providerJobId);
      return {
        scopeId: last.scopeId,
        capability: last.capability,
        provider: last.provider,
        used: attempts.length,
        allowed: limit + mine.length,
        lastStatus: last.status,
        lastError: last.error,
        providerJobId: last.providerJobId,
        needsApproval: !collectable && (unknown || attempts.length >= limit + mine.length),
        /** A pending job can also be given up, e.g. after the scene's inputs changed. */
        canAbandonJob: collectable && !mine.some((a) => a.createdAt >= last.updatedAt),
      };
    }),
  };
}

export async function approvePaidAttempt(projectId: string, scopeId: string, capability: string) {
  const { items } = await listPaidAttempts(projectId);
  if (!items.some((i) => i.scopeId === scopeId && i.capability === capability && (i.needsApproval || i.canAbandonJob))) {
    return false;
  }
  await prisma.paidAttemptApproval.create({ data: { projectId, scopeId, capability } });
  return true;
}
