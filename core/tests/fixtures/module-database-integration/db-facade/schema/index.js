import { moduleTableName } from "@ekklesia/contracts";
import { pgTableCreator, text, uuid } from "drizzle-orm/pg-core";

const moduleTable = pgTableCreator((localName) => moduleTableName("db-facade", localName));

export const records = moduleTable("records", {
  id: uuid("id").primaryKey(),
  value: text("value").notNull(),
});

export default {
  moduleId: "db-facade",
  tables: { records },
};
