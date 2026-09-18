import { z } from "zod";

/** Mirrors Prisma — future Stripe / App Store billing. */
export const SubscriptionPlanTierSchema = z.enum(["free", "pro"]);
export type SubscriptionPlanTierDto = z.infer<typeof SubscriptionPlanTierSchema>;

export const BillingStatusSchema = z.enum([
  "active",
  "trialing",
  "canceled",
  "past_due",
  "unpaid",
]);
export type BillingStatusDto = z.infer<typeof BillingStatusSchema>;
