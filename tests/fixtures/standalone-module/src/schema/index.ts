import { defineModuleSchemaMetadata } from "@ekklesia/module-database";

export default defineModuleSchemaMetadata({
  moduleId: "standalone-proof",
  tables: [{ name: "standalone_proof_notes", foreignKeys: [] }],
});
