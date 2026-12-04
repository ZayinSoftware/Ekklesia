import { sql } from "@ekklesia/module-database";
import { decodeEkklesiaUserId, defineModuleRuntime } from "@ekklesia/module-sdk";

/** A Module Database ABI v1 module with no ORM: SQL through the executor Core provides. */
export default defineModuleRuntime({
  database: { abi: 1 },
  id: "standalone-proof",
  version: "0.1.0",
  register({ http }) {
    http.route({
      method: "GET",
      path: "/notes",
      permission: "standalone-proof.notes.read",
      maxBodyBytes: 0,
      async handler(_request, { services }) {
        const result = await services.database.query(
          sql`SELECT id, body FROM standalone_proof_notes ORDER BY id LIMIT ${50}`,
        );
        return Response.json(result.rows);
      },
    });
    // An Account named in a URL by its encoded form (ADR 0100 §8), decoded strictly, server side.
    http.route({
      method: "GET",
      path: "/owners/:encoded",
      permission: "standalone-proof.notes.read",
      maxBodyBytes: 0,
      async handler(request) {
        const encoded = new URL(request.url).pathname.split("/").at(-1);
        return Response.json({ accountId: decodeEkklesiaUserId(encoded) ?? null });
      },
    });
  },
});
