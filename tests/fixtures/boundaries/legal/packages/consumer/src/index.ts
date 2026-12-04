import type { HealthContract } from "@ekklesia/contracts";
import { conditional } from "@ekklesia/conditional";
import {
  publicValue,
} from "@ekklesia/contracts/public/value";

export const health: HealthContract = { status: "ok" };
export { conditional };
export { publicValue };
