import { Readable } from "node:stream";
import { type KitPage, readRecoveryKitFile, readSetupAnswer } from "@ekklesia/setup-link";
import { afterEach, describe, expect, it, vi } from "vitest";

/** The kit's page for the installer: its values on standard input, the page on standard output. */
const CODE = "ABCADEFDGHI3JKL2MNOGPQR7STUJVWXH";

async function writes(values: Record<string, string>): Promise<KitPage> {
  const input = Object.entries(values)
    .map(([name, value]) => `${name}\0${value}\0`)
    .join("");
  vi.resetModules();
  vi.spyOn(process, "stdin", "get").mockReturnValue(
    Readable.from([Buffer.from(input)]) as unknown as typeof process.stdin,
  );
  let said = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    said += String(chunk);
    return true;
  });
  await import("../src/write-kit.js");
  vi.restoreAllMocks();
  expect(said).toMatch(/^\{[^\n]*\}\n$/u);
  // As the browser reads it.
  const answer = readSetupAnswer({ kit: JSON.parse(said), ok: true });
  return (answer?.ok && answer.kit) as KitPage;
}
afterEach(() => {
  vi.restoreAllMocks();
});

describe("the recovery kit's page", () => {
  const values = {
    address: "https://church.local",
    code: CODE,
    computer: "church-ab2c",
    domain: "",
    made: "2026-12-25",
    number: "1",
    password: 'maple "orbit" $(id) \\ ü',
    share: "//192.168.1.40/backups",
    username: "keeper",
  };

  it("has every value, and can be read back", async () => {
    const page = await writes(values);
    expect({ byHand: page.byHand, number: page.number }).toEqual({ byHand: [], number: 1 });
    const { domain: _none, ...kit } = values;
    expect(readRecoveryKitFile(Buffer.from(page.pdf, "base64"))).toEqual({ ...kit, number: 1 });
  });

  it("says what its letters can't show, and has it all the same", async () => {
    const page = await writes({ ...values, domain: "CHURCH", password: "пароль" });
    expect(page.byHand).toEqual(["password"]);
    expect(readRecoveryKitFile(Buffer.from(page.pdf, "base64"))).toMatchObject({
      domain: "CHURCH",
      password: "пароль",
    });
  });
});
