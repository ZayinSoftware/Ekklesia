import net from "node:net";
import { describe, expect, it } from "vitest";
import {
  downloadModulePackage,
  LIMITS,
  readModuleRelease,
  validateModuleRelease,
} from "../deploy/scripts/module-package.mjs";
import { ReleaseMetadataError } from "../deploy/scripts/release-metadata.mjs";

/**
 * The installer's module helper (ADR 0102 S2b): what a module's release says is judged here, and the
 * read's bounds. The package itself is judged by the installer's digest check and the image's own
 * verifier, against a real server, in scripts/test-installer.sh.
 */

const FILE = "example-0.1.0-any.tar.gz";

function code(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error) {
    return error instanceof ReleaseMetadataError ? error.code : "OTHER";
  }
  return undefined;
}

function release(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    assets: [{ name: FILE }, { name: `${FILE}.sha256` }],
    draft: false,
    prerelease: true,
    tag_name: "v0.1.0",
    ...overrides,
  });
}

describe("a module's release", () => {
  it("reports whether a published release carrying the package is a prerelease", () => {
    expect(validateModuleRelease(release(), "v0.1.0", FILE)).toEqual({ prerelease: true });
    expect(validateModuleRelease(release({ prerelease: false }), "v0.1.0", FILE)).toEqual({
      prerelease: false,
    });
  });

  it("never accepts a draft", () => {
    expect(code(() => validateModuleRelease(release({ draft: true }), "v0.1.0", FILE))).toBe(
      "RELEASE_IS_DRAFT",
    );
  });

  it("refuses another tag, a missing or doubled package, and anything malformed", () => {
    expect(code(() => validateModuleRelease(release(), "v0.1.1", FILE))).toBe("RELEASE_MALFORMED");
    expect(code(() => validateModuleRelease(release({ assets: [] }), "v0.1.0", FILE))).toBe(
      "PACKAGE_MISSING",
    );
    expect(
      code(() =>
        validateModuleRelease(
          release({ assets: [{ name: FILE }, { name: FILE }] }),
          "v0.1.0",
          FILE,
        ),
      ),
    ).toBe("PACKAGE_MISSING");
    for (const body of ["not json", "[]", JSON.stringify({ draft: "no" })]) {
      expect(code(() => validateModuleRelease(body, "v0.1.0", FILE))).toBe("RELEASE_MALFORMED");
    }
  });

  it("refuses a package file name that is not <id>-<version>-<target>.tar.gz, before any request", async () => {
    for (const name of [
      "../x.tar.gz",
      "example.tar.gz",
      "Example-0.1.0-any.tar.gz",
      "example-0.1.0-any.zip",
    ]) {
      await expect(
        readModuleRelease("https://127.0.0.1:1/Zayin/Example", "v0.1.0", name),
      ).rejects.toMatchObject({
        code: "PACKAGE_NAME_INVALID",
      });
    }
  });

  it("bounds what it reads", () => {
    expect(LIMITS.packageBytes).toBe(256 * 1024 * 1024);
    expect(LIMITS.releaseBytes).toBeLessThanOrEqual(1024 * 1024);
    expect(LIMITS.redirects).toBeLessThanOrEqual(3);
  });
});

describe("the download", () => {
  it("ends at its deadline, even while the server keeps the connection busy", async () => {
    const sockets = new Set<net.Socket>();
    const drips = new Set<NodeJS.Timeout>();
    const server = net.createServer((socket) => {
      sockets.add(socket);
      socket.on("error", () => undefined);
      socket.write(Buffer.from([0x16, 0x03, 0x03, 0x40, 0x00]));
      drips.add(setInterval(() => socket.write(Buffer.from([0])), 50));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as net.AddressInfo;
    const written: Buffer[] = [];
    try {
      const started = Date.now();
      const error = await downloadModulePackage(
        `https://127.0.0.1:${port}/Zayin/Example`,
        "v0.1.0",
        FILE,
        undefined,
        { write: (chunk) => written.push(chunk) > 0, once: () => undefined },
        { deadlineMs: 400 },
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ReleaseMetadataError);
      expect((error as ReleaseMetadataError).code).toBe("TIMEOUT");
      expect(Date.now() - started).toBeLessThan(LIMITS.timeoutMs);
      expect(written).toEqual([]);
    } finally {
      for (const drip of drips) clearInterval(drip);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
