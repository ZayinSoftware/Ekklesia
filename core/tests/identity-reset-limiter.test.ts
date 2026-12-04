import { Pool } from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { TRUSTED_CLIENT_ADDRESS_HEADER } from "../src/identity/client-address.js";
import { createIdentityConfig } from "../src/identity/config.js";
import { createIdentityDrizzleView } from "../src/identity/database.js";
import { createIdentityRuntime } from "../src/identity/runtime.js";

/**
 * ADR 0101 §7's reset rule on the real runtime and real Better Auth: 5 `POST /reset-password` a
 * minute, keyed on the trusted client address and nothing a caller controls. The limiter answers
 * before the endpoint runs, so no database is needed: the pool points at a closed port, and an
 * admitted request fails on its first query, which is counted as admitted.
 *
 * Better Auth keeps its limiter in one process-wide map; Vitest runs this file in its own module
 * graph, so the counts start empty.
 */
const pool = new Pool({
  connectionString: "postgresql://nobody@127.0.0.1:1/nothing",
  connectionTimeoutMillis: 500,
});

pool.on("error", () => undefined);

afterAll(async () => {
  await pool.end().catch(() => undefined);
});

const runtime = createIdentityRuntime({
  config: createIdentityConfig(
    {
      baseUrl: "http://127.0.0.1:3000",
      secret: "reset-limiter-test-secret-0123456789abcdef",
      trustedOrigins: ["http://127.0.0.1:3000"],
    },
    { environment: "development" },
  ),
  db: createIdentityDrizzleView(pool),
});

async function submit(headers: Record<string, string>): Promise<"admitted" | "limited"> {
  try {
    const response = await runtime.handleAuthRequest(
      new Request("http://127.0.0.1:3000/api/auth/reset-password", {
        body: JSON.stringify({ newPassword: "tangerine bicycle lantern", token: "t" }),
        headers: {
          "content-type": "application/json",
          origin: "http://127.0.0.1:3000",
          ...headers,
        },
        method: "POST",
      }),
    );
    return response.status === 429 ? "limited" : "admitted";
  } catch {
    // Admitted, then failed on the unreachable database.
    return "admitted";
  }
}

describe("the reset limiter's key (ADR 0101 §7, ADR 0017)", () => {
  it("shares one bucket when no trusted address is present, whatever a forwarded header says", async () => {
    const outcomes: string[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      outcomes.push(await submit({ "x-forwarded-for": `198.51.100.${attempt + 1}` }));
    }
    expect(outcomes).toEqual([
      "admitted",
      "admitted",
      "admitted",
      "admitted",
      "admitted",
      "limited",
    ]);
  });

  it("gives each trusted client address its own bucket", async () => {
    const outcomes: string[] = [];
    for (let attempt = 0; attempt < 6; attempt += 1) {
      outcomes.push(await submit({ [TRUSTED_CLIENT_ADDRESS_HEADER]: "203.0.113.50" }));
    }
    expect(outcomes).toEqual([
      "admitted",
      "admitted",
      "admitted",
      "admitted",
      "admitted",
      "limited",
    ]);
    expect(await submit({ [TRUSTED_CLIENT_ADDRESS_HEADER]: "203.0.113.51" })).toBe("admitted");
  });
});
