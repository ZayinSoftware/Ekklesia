import { moduleDrizzleSchemaMetadata } from "@ekklesia/module-database/drizzle";
import { accountLinks, boardNotes, boards, handledAccountEvents, records } from "./tables.js";

export { accountLinks, boardNotes, boards, handledAccountEvents, records } from "./tables.js";

export default moduleDrizzleSchemaMetadata("example", {
  accountLinks,
  boardNotes,
  boards,
  handledAccountEvents,
  records,
});
