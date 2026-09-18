import { z } from "zod";

/** Loose JSON for persisted Prisma Json columns at API boundaries. */
export const JsonBlobSchema: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(JsonBlobSchema),
    z.record(z.string(), JsonBlobSchema),
  ]),
);
