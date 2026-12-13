import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/**
 * ADR 0101 §2's options builder: every Better Auth instance Core or the API constructs takes its
 * `emailAndPassword` options from `passwordPolicyEmailAndPasswordOptions`, so no instance can set a
 * password outside the seam, and no file sets its own password bounds.
 */
describe("every Better Auth instance takes the password policy's options", () => {
  async function sources(directory: string): Promise<string[]> {
    const files: string[] = [];
    const walk = async (current: string): Promise<void> => {
      for (const item of await readdir(current, { withFileTypes: true })) {
        const full = path.join(current, item.name);
        if (item.isDirectory()) {
          await walk(full);
        } else if (item.name.endsWith(".ts") && !item.name.endsWith(".d.ts")) {
          files.push(full);
        }
      }
    };
    await walk(path.join(root, directory));
    return files;
  }

  it("constructs Better Auth only where the builder is used", async () => {
    const constructing: string[] = [];
    for (const file of [...(await sources("core/src")), ...(await sources("apps/api/src"))]) {
      const text = await readFile(file, "utf8");
      if (/\bbetterAuth\(/u.test(text)) {
        constructing.push(path.relative(root, file));
        expect(text, path.relative(root, file)).toMatch(
          /\.\.\.passwordPolicyEmailAndPasswordOptions\(/u,
        );
      }
    }
    expect(constructing.sort()).toEqual([
      "core/src/identity/bootstrap-identity.ts",
      // The operator's terminal reset of an owner's password (ADR 0117 §4).
      "core/src/identity/owner-password-reset.ts",
      "core/src/identity/runtime.ts",
    ]);
  });

  it("sets password bounds nowhere but the builder", async () => {
    for (const file of [...(await sources("core/src")), ...(await sources("apps/api/src"))]) {
      if (file.endsWith(path.join("identity", "password-enforcement.ts"))) {
        continue;
      }
      const text = await readFile(file, "utf8");
      expect(text, path.relative(root, file)).not.toMatch(/\b(?:min|max)PasswordLength\s*:/u);
    }
  });
});
