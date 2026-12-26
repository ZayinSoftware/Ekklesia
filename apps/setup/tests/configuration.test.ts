import { describe, expect, it } from "vitest";
import { readConfiguration } from "../src/index.js";

const GOOD = {
  address: "192.168.1.20",
  code: "R3HNV6EC",
  door: "/tmp/door",
  page: "main",
  port: 8443,
};
const read = (value: unknown) => readConfiguration(JSON.stringify(value), () => "172.18.0.2");

describe("the connector's configuration", () => {
  it("is read from the installer's JSON", () => {
    expect(read(GOOD)).toEqual(GOOD);
    expect(read({ code: GOOD.code, page: "0.2.12" })).toEqual({
      address: "172.18.0.2",
      code: GOOD.code,
      door: "/run/setup",
      page: "0.2.12",
      port: 8443,
    });
  });

  it("is refused when a value is not what it says, without repeating it", () => {
    for (const [field, value] of [
      ["address", "0.0.0.0"],
      ["address", "church.example"],
      ["port", 0],
      ["port", "8443"],
      ["port", 80.5],
      ["code", "r3hnv6ec"],
      ["code", "R3HN-V6EC"],
      ["code", undefined],
      ["door", "../door"],
      ["door", 7],
      ["page", "../main"],
      ["page", "https://example.org"],
      ["page", undefined],
    ] as const) {
      let message = "";
      try {
        read({ ...GOOD, [field]: value });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, field).toMatch(/^The setup configuration/);
      expect(message).not.toContain(String(value ?? GOOD.code));
      expect(message).not.toContain(GOOD.code);
    }
    expect(() => readConfiguration("{")).toThrow("not JSON");
    expect(() => readConfiguration("null", () => "172.18.0.2")).toThrow("pairing code");
    expect(() => readConfiguration("{}", () => undefined)).toThrow("address");
  });
});
