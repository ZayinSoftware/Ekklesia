import { z } from "zod";

/** One line of visible text that a person reads: no control characters, nothing that turns or breaks it. */
export const visibleTextSchema = (maximum: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maximum)
    .regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u, { message: "This must be one line of visible text." });
