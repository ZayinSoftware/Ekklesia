import type { EkklesiaUserId } from "@ekklesia/contracts";
import type { SecurityAuditRequestContext } from "@ekklesia/core/audit";
import {
  type EkklesiaIdentityRuntime,
  TRUSTED_CLIENT_ADDRESS_HEADER,
} from "@ekklesia/core/identity";
import type { Context } from "hono";
import { getRequestId } from "./request-id.js";

/**
 * The request's correlation id and client, as every security audit record this request writes
 * carries them (ADR 0080 §2). The writer keeps only the client's network and a short client kind.
 */
export function requestAuditContext(c: Context): SecurityAuditRequestContext {
  const correlationId = getRequestId(c);
  return {
    client: {
      address: c.req.header(TRUSTED_CLIENT_ADDRESS_HEADER),
      userAgent: c.req.header("user-agent"),
    },
    ...(correlationId === undefined ? {} : { correlationId }),
  };
}

/**
 * The request context plus the acting session's **row id**, for a service record (ADR 0080 §2).
 * Only the session that was just authorized is named, never one belonging to another Account.
 */
export async function serviceAuditContext(
  c: Context,
  runtime: EkklesiaIdentityRuntime,
  userId: EkklesiaUserId,
): Promise<SecurityAuditRequestContext> {
  const context = requestAuditContext(c);
  const session = await runtime.audit?.sessionOf(c.req.raw.headers).catch(() => undefined);
  return session !== undefined && session.accountId === userId
    ? { ...context, actorSessionId: session.sessionId }
    : context;
}
