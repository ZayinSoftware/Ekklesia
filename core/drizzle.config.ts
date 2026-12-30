import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "postgresql",
  schema: [
    "./src/identity/schema.ts",
    "./src/authorization/schema.ts",
    "./src/dashboard/schema.ts",
    "./src/modules/lifecycle-schema.ts",
    "./src/modules/configuration-schema.ts",
    "./src/modules/inventory-schema.ts",
    "./src/devices/schema.ts",
    "./src/account/schema.ts",
    "./src/audit/schema.ts",
    "./src/events/log-schema.ts",
    "./src/installation/schema.ts",
    "./src/encryption/schema.ts",
  ],
  out: "./drizzle",
  migrations: {
    prefix: "index",
  },
  breakpoints: true,
});
