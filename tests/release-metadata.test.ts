import net from "node:net";
import { describe, expect, it } from "vitest";
import {
  LIMITS,
  parseRepository,
  ReleaseMetadataError,
  readReleaseMetadata,
  validateManifest,
  validateRelease,
} from "../deploy/scripts/release-metadata.mjs";

/**
 * The installer's release helper (ADR 0102 S2a): what the release server says is judged here, and so is
 * the whole read's deadline. The rest of the transport (HTTPS, the CA, redirects, sizes) is proved
 * against a real server by scripts/test-installer.sh.
 */

const revision = "a".repeat(40);

function manifest(overrides: Record<string, unknown> = {}): Buffer {
  return Buffer.from(
    JSON.stringify({
      packageTrain: 1,
      version: "0.9.0",
      source: { modified: false, revision },
      packages: [
        {
          file: "ekklesia-contracts-0.9.0.tgz",
          integrity: "sha512-x",
          name: "@ekklesia/contracts",
          role: "implementation",
          sha256: "b".repeat(64),
          size: 1,
          version: "0.9.0",
        },
      ],
      ...overrides,
    }),
  );
}

function code(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error) {
    return error instanceof ReleaseMetadataError ? error.code : "OTHER";
  }
  return undefined;
}

describe("the release repository", () => {
  it("accepts an https repository on a host, with an optional port", () => {
    expect(parseRepository("https://git.example.org/Zayin/Ekklesia")).toEqual({
      name: "Ekklesia",
      origin: "https://git.example.org",
      owner: "Zayin",
    });
    expect(parseRepository("https://127.0.0.1:8443/Zayin/Ekklesia").origin).toBe(
      "https://127.0.0.1:8443",
    );
  });

  it("refuses http, credentials, a query, a trailing slash, and any other path", () => {
    for (const url of [
      "http://git.example.org/Zayin/Ekklesia",
      "https://user:secret@git.example.org/Zayin/Ekklesia",
      "https://git.example.org/Zayin/Ekklesia?x=1",
      "https://git.example.org/Zayin/Ekklesia/",
      "https://git.example.org/Zayin",
      "https://git.example.org/Zayin/Ekklesia/releases",
      "not a url",
    ]) {
      expect(
        code(() => parseRepository(url)),
        url,
      ).toBe("REPOSITORY_INVALID");
    }
  });
});

describe("the release", () => {
  const release = (overrides: Record<string, unknown> = {}) =>
    JSON.stringify({
      tag_name: "v0.9.0",
      draft: false,
      prerelease: true,
      assets: [{ name: "ekklesia-package-train.json" }],
      ...overrides,
    });

  it("reports whether a published release is a prerelease", () => {
    expect(validateRelease(release(), "v0.9.0")).toEqual({ prerelease: true });
    expect(validateRelease(release({ prerelease: false }), "v0.9.0")).toEqual({
      prerelease: false,
    });
  });

  it("never accepts a draft", () => {
    expect(code(() => validateRelease(release({ draft: true }), "v0.9.0"))).toBe(
      "RELEASE_IS_DRAFT",
    );
  });

  it("refuses another tag, a missing or doubled manifest, and anything malformed", () => {
    expect(code(() => validateRelease(release({ tag_name: "v0.9.1" }), "v0.9.0"))).toBe(
      "RELEASE_MALFORMED",
    );
    expect(code(() => validateRelease(release({ assets: [] }), "v0.9.0"))).toBe("MANIFEST_MISSING");
    expect(
      code(() =>
        validateRelease(
          release({
            assets: [
              { name: "ekklesia-package-train.json" },
              { name: "ekklesia-package-train.json" },
            ],
          }),
          "v0.9.0",
        ),
      ),
    ).toBe("MANIFEST_MISSING");
    for (const body of ["", "[]", "null", "{", JSON.stringify({ tag_name: "v0.9.0" })]) {
      expect(
        code(() => validateRelease(body, "v0.9.0")),
        body,
      ).toBe("RELEASE_MALFORMED");
    }
    expect(code(() => validateRelease(release({ draft: "false" }), "v0.9.0"))).toBe(
      "RELEASE_MALFORMED",
    );
  });
});

describe("the package-train manifest", () => {
  it("reports its version, commit, whether it was modified, and its own digest", () => {
    const result = validateManifest(manifest());
    expect(result).toMatchObject({ modified: false, packages: 1, revision, version: "0.9.0" });
    expect(result.sha256).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("reports a modified source, for the installer to refuse", () => {
    expect(validateManifest(manifest({ source: { modified: true, revision } })).modified).toBe(
      true,
    );
  });

  it("refuses anything malformed: not JSON, another format, a short commit, no packages, a package of another version", () => {
    const cases: Buffer[] = [
      Buffer.from("not json"),
      manifest({ packageTrain: 2 }),
      manifest({ version: "latest" }),
      manifest({ source: { modified: false, revision: "abc" } }),
      manifest({ source: { modified: "no", revision } }),
      manifest({ packages: [] }),
      manifest({
        packages: [
          { file: "x", integrity: "y", name: "z", sha256: "c".repeat(64), version: "0.9.1" },
        ],
      }),
      manifest({
        packages: [{ file: "x", integrity: "y", name: "z", sha256: "short", version: "0.9.0" }],
      }),
    ];
    for (const bytes of cases)
      expect(code(() => validateManifest(bytes))).toBe("MANIFEST_MALFORMED");
  });

  it("bounds what it reads", () => {
    expect(LIMITS.manifestBytes).toBeLessThanOrEqual(1024 * 1024);
    expect(LIMITS.releaseBytes).toBeLessThanOrEqual(1024 * 1024);
    expect(LIMITS.redirects).toBeLessThanOrEqual(3);
    expect(LIMITS.deadlineMs).toBeLessThanOrEqual(120_000);
  });
});

describe("the read", () => {
  it("ends at its deadline, even while the server keeps the connection busy", async () => {
    // A server that starts a TLS record and then sends one byte every 50 ms: the connection is never
    // idle, so its idle timeout never fires, and the handshake never completes.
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
    try {
      const started = Date.now();
      const error = await readReleaseMetadata(
        `https://127.0.0.1:${port}/Zayin/Ekklesia`,
        "v0.9.0",
        undefined,
        { deadlineMs: 400 },
      ).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ReleaseMetadataError);
      expect((error as ReleaseMetadataError).code).toBe("TIMEOUT");
      expect(Date.now() - started).toBeLessThan(LIMITS.timeoutMs);
    } finally {
      for (const drip of drips) clearInterval(drip);
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
