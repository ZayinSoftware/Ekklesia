// The fake GitHub's Actions OIDC provider (TEST-ONLY): what a job with `id-token: write` reaches
// through ACTIONS_ID_TOKEN_REQUEST_URL and ACTIONS_ID_TOKEN_REQUEST_TOKEN. It signs RS256 JSON Web
// Tokens with a key made for this process, publishes the public half as a JWKS, and lets a test say
// exactly which claims a job's token carries (repository, workflow_ref, environment, ...), so a
// registry fake can accept or refuse a trusted-publishing exchange the way npm does.
import {
  createPublicKey,
  createSign,
  createVerify,
  generateKeyPairSync,
  type JsonWebKey,
  type KeyObject,
  randomUUID,
} from "node:crypto";

export interface IdTokenClaims {
  readonly repository: string;
  readonly repository_owner: string;
  readonly repository_visibility: "public" | "private";
  readonly ref: string;
  readonly sha: string;
  readonly workflow_ref: string;
  readonly job_workflow_ref: string;
  readonly event_name: string;
  readonly actor: string;
  readonly run_id: string;
  readonly run_attempt: string;
  readonly environment?: string;
  readonly [claim: string]: unknown;
}

const base64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");

export class OidcIssuer {
  readonly #privateKey: KeyObject;
  readonly #publicJwk: JsonWebKey;
  readonly keyId = randomUUID();
  readonly issuer: string;

  constructor(issuer: string) {
    this.issuer = issuer;
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    this.#privateKey = privateKey;
    this.#publicJwk = publicKey.export({ format: "jwk" });
  }

  /** The JWKS a relying party verifies tokens against. */
  jwks(): { keys: JsonWebKey[] } {
    return { keys: [{ ...this.#publicJwk, kid: this.keyId, alg: "RS256", use: "sig" }] };
  }

  /** A signed token for `audience`, valid for five minutes. */
  sign(claims: IdTokenClaims, audience: string): string {
    const now = Math.floor(Date.now() / 1000);
    const environment = claims.environment;
    const payload = {
      jti: randomUUID(),
      sub:
        environment === undefined
          ? `repo:${claims.repository}:ref:${claims.ref}`
          : `repo:${claims.repository}:environment:${environment}`,
      aud: audience,
      iss: this.issuer,
      iat: now,
      nbf: now - 5,
      exp: now + 300,
      ...claims,
    };
    const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: this.keyId }));
    const body = base64url(JSON.stringify(payload));
    const signature = createSign("RSA-SHA256").update(`${header}.${body}`).sign(this.#privateKey);
    return `${header}.${body}.${base64url(signature)}`;
  }
}

/**
 * Verifies `token` against `jwks` and returns its claims, or undefined when the signature, the
 * issuer, the audience or the validity window is wrong.
 */
export function verifyIdToken(
  token: string,
  jwks: { keys: readonly JsonWebKey[] },
  expected: { issuer: string; audience: string },
): Record<string, unknown> | undefined {
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  try {
    const header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8")) as {
      alg?: string;
      kid?: string;
    };
    if (header.alg !== "RS256") return undefined;
    const jwk = jwks.keys.find((key) => (key as { kid?: string }).kid === header.kid);
    if (jwk === undefined) return undefined;
    const valid = createVerify("RSA-SHA256")
      .update(`${headerPart}.${payloadPart}`)
      .verify(
        createPublicKey({ key: jwk, format: "jwk" }),
        Buffer.from(signaturePart, "base64url"),
      );
    if (!valid) return undefined;
    const claims = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== expected.issuer || claims.aud !== expected.audience) return undefined;
    if (typeof claims.exp !== "number" || claims.exp < now) return undefined;
    if (typeof claims.nbf === "number" && claims.nbf > now) return undefined;
    return claims;
  } catch {
    return undefined;
  }
}
