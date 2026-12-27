import { describe, expect, it } from "vitest";

import { parseApplyArguments } from "../src/cli/apply-migrations.js";

const CHECKSUM = "a".repeat(64);

describe("apply-migrations' approvals, ADR 0143", () => {
  it("has none unless one is stated", () => {
    expect(parseApplyArguments([])).toEqual({ approvals: [], onlyApproved: false });
  });

  it("reads each approval as exactly one migration and its checksum", () => {
    expect(
      parseApplyArguments([
        "--approve",
        `calendar:0003_drop_old@${CHECKSUM}`,
        "--approve",
        `signage:0010_rebuild@${"b".repeat(64)}`,
      ]),
    ).toEqual({
      approvals: [
        { checksum: CHECKSUM, identity: "calendar:0003_drop_old", moduleId: "calendar" },
        { checksum: "b".repeat(64), identity: "signage:0010_rebuild", moduleId: "signage" },
      ],
      onlyApproved: false,
    });
  });

  it("can hold every pending migration to them", () => {
    expect(parseApplyArguments(["--only-approved"])).toEqual({ approvals: [], onlyApproved: true });
    expect(
      parseApplyArguments(["--approve", `calendar:0000_first@${CHECKSUM}`, "--only-approved"]),
    ).toEqual({
      approvals: [{ checksum: CHECKSUM, identity: "calendar:0000_first", moduleId: "calendar" }],
      onlyApproved: true,
    });
  });

  it("refuses anything else, so a mistyped approval never approves something wider", () => {
    for (const argv of [
      ["--approve"],
      ["--approve", ""],
      ["--approve", "calendar"],
      ["--approve", "calendar:0003_drop_old"],
      ["--approve", `calendar:*@${CHECKSUM}`],
      ["--approve", `calendar:0003_drop_old@${CHECKSUM.slice(1)}`],
      ["--approve", `calendar:0003_drop_old@${CHECKSUM.toUpperCase()}`],
      ["--approve-all"],
      ["--only-approved", "--approve", `calendar:0003_drop_old@${CHECKSUM}`],
      [`calendar:0003_drop_old@${CHECKSUM}`],
      ["--approve", `calendar:0003_drop_old@${CHECKSUM}`, "--yes"],
    ]) {
      expect(() => parseApplyArguments(argv), argv.join(" ")).toThrow("Usage:");
    }
  });
});
