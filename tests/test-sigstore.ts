import { createHash, generateKeyPairSync, type KeyObject, sign } from "node:crypto";

/**
 * A test Sigstore instance (ADR 0108 §15, §18): a certificate authority, a certificate transparency
 * log and a transparency log, each with its own key, made fresh for each test run. It issues
 * Fulcio-shaped certificates for a GitHub Actions identity and returns version 0.3 bundles that the
 * real `gh attestation verify` accepts when it is given this instance's trusted root, and only then.
 *
 * Nothing here is product code. The certificate authority's organisation is `sigstore.dev` because
 * `gh` chooses its verification policy from that name: this way the test bundles go through the same
 * public-good policy (a certificate timestamp, a log entry and a log timestamp) as a real one.
 */

// --- DER ----------------------------------------------------------------------------------------

function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

const sequence = (...items: Buffer[]) => tlv(0x30, Buffer.concat(items));
const set = (...items: Buffer[]) => tlv(0x31, Buffer.concat(items));
const octets = (content: Buffer) => tlv(0x04, content);
const utf8 = (text: string) => tlv(0x0c, Buffer.from(text, "utf8"));
const explicit = (number: number, content: Buffer) => tlv(0xa0 | number, content);
const TRUE = tlv(0x01, Buffer.from([0xff]));

function objectIdentifier(dotted: string): Buffer {
  const parts = dotted.split(".").map(Number);
  const bytes = [40 * (parts[0] as number) + (parts[1] as number)];
  for (const part of parts.slice(2)) {
    const encoded = [part % 128];
    for (let rest = Math.floor(part / 128); rest > 0; rest = Math.floor(rest / 128)) {
      encoded.unshift((rest % 128) | 0x80);
    }
    bytes.push(...encoded);
  }
  return tlv(0x06, Buffer.from(bytes));
}

function integer(value: bigint): Buffer {
  let hex = value.toString(16);
  if (hex.length % 2 === 1) hex = `0${hex}`;
  let bytes = Buffer.from(hex, "hex");
  if ((bytes[0] as number) & 0x80) bytes = Buffer.concat([Buffer.from([0]), bytes]);
  return tlv(0x02, bytes);
}

/** A BIT STRING of whole bytes, such as a signature. */
const bits = (content: Buffer) => tlv(0x03, Buffer.concat([Buffer.from([0]), content]));

/** A named-bit BIT STRING (a key usage): its unused trailing bits are counted, as DER requires. */
function namedBits(content: Buffer): Buffer {
  const last = content[content.length - 1] ?? 0;
  let unused = 0;
  while (unused < 7 && last !== 0 && (last & (1 << unused)) === 0) unused += 1;
  return tlv(0x03, Buffer.concat([Buffer.from([unused]), content]));
}

function utcTime(date: Date): Buffer {
  const two = (value: number) => String(value).padStart(2, "0");
  const text = `${two(date.getUTCFullYear() % 100)}${two(date.getUTCMonth() + 1)}${two(date.getUTCDate())}${two(date.getUTCHours())}${two(date.getUTCMinutes())}${two(date.getUTCSeconds())}Z`;
  return tlv(0x17, Buffer.from(text, "ascii"));
}

function name(organization: string, commonName: string): Buffer {
  return sequence(
    set(sequence(objectIdentifier("2.5.4.10"), utf8(organization))),
    set(sequence(objectIdentifier("2.5.4.3"), utf8(commonName))),
  );
}

function extension(id: string, value: Buffer, critical = false): Buffer {
  return critical
    ? sequence(objectIdentifier(id), TRUE, octets(value))
    : sequence(objectIdentifier(id), octets(value));
}

const ECDSA_WITH_SHA256 = sequence(objectIdentifier("1.2.840.10045.4.3.2"));
const CODE_SIGNING = "1.3.6.1.5.5.7.3.3";

// --- Keys and certificates ----------------------------------------------------------------------

interface KeyPair {
  readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;
  /** The public key as a DER SubjectPublicKeyInfo. */
  readonly spki: Buffer;
}

function keyPair(): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  return { privateKey, publicKey, spki: publicKey.export({ format: "der", type: "spki" }) };
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest();

let lastSerial = 1000n;
const nextSerial = () => {
  lastSerial += 1n;
  return lastSerial;
};

interface Validity {
  readonly notBefore: Date;
  readonly notAfter: Date;
}

/** A TBSCertificate, in exactly the encoding Go's asn1 package writes back when it re-encodes one. */
function tbsCertificate(
  serial: bigint,
  issuer: Buffer,
  subject: Buffer,
  validity: Validity,
  spki: Buffer,
  extensions: readonly Buffer[],
): Buffer {
  return sequence(
    explicit(0, integer(2n)),
    integer(serial),
    ECDSA_WITH_SHA256,
    issuer,
    sequence(utcTime(validity.notBefore), utcTime(validity.notAfter)),
    subject,
    spki,
    explicit(3, sequence(...extensions)),
  );
}

function certificate(tbs: Buffer, signer: KeyObject): Buffer {
  return sequence(tbs, ECDSA_WITH_SHA256, bits(sign("sha256", tbs, signer)));
}

const CA_VALIDITY: Validity = {
  notAfter: new Date("2049-12-31T00:00:00Z"),
  notBefore: new Date("2020-01-01T00:00:00Z"),
};

// --- The GitHub Actions identity ----------------------------------------------------------------

/** Fulcio's certificate extensions for a GitHub Actions identity (v2: DER UTF8String values). */
export const FULCIO = Object.freeze({
  issuer: "1.3.6.1.4.1.57264.1.8",
  buildSignerURI: "1.3.6.1.4.1.57264.1.9",
  buildSignerDigest: "1.3.6.1.4.1.57264.1.10",
  runnerEnvironment: "1.3.6.1.4.1.57264.1.11",
  sourceRepositoryURI: "1.3.6.1.4.1.57264.1.12",
  sourceRepositoryDigest: "1.3.6.1.4.1.57264.1.13",
  sourceRepositoryRef: "1.3.6.1.4.1.57264.1.14",
  sourceRepositoryIdentifier: "1.3.6.1.4.1.57264.1.15",
  sourceRepositoryOwnerURI: "1.3.6.1.4.1.57264.1.16",
  sourceRepositoryOwnerIdentifier: "1.3.6.1.4.1.57264.1.17",
  buildConfigURI: "1.3.6.1.4.1.57264.1.18",
  buildConfigDigest: "1.3.6.1.4.1.57264.1.19",
  buildTrigger: "1.3.6.1.4.1.57264.1.20",
  runInvocationURI: "1.3.6.1.4.1.57264.1.21",
  sourceRepositoryVisibilityAtSigning: "1.3.6.1.4.1.57264.1.22",
});

export type FulcioField = keyof typeof FULCIO;

/** Who a GitHub Actions workflow run is, as Fulcio would certify it. */
export interface WorkflowRun {
  readonly repository: string;
  readonly repositoryId: string;
  readonly ownerId: string;
  readonly workflow: string;
  readonly ref: string;
  readonly commit: string;
  readonly trigger: string;
  readonly runner: string;
  readonly runId: string;
  readonly runAttempt: string;
}

/** The certificate a run would get: its subject alternative name and every extension. */
export function workflowCertificate(run: WorkflowRun): {
  readonly san: string;
  readonly extensions: Record<FulcioField, string>;
} {
  const repositoryUri = `https://github.com/${run.repository}`;
  const workflowUri = `${repositoryUri}/${run.workflow}@${run.ref}`;
  return {
    extensions: {
      buildConfigDigest: run.commit,
      buildConfigURI: workflowUri,
      buildSignerDigest: run.commit,
      buildSignerURI: workflowUri,
      buildTrigger: run.trigger,
      issuer: "https://token.actions.githubusercontent.com",
      runInvocationURI: `${repositoryUri}/actions/runs/${run.runId}/attempts/${run.runAttempt}`,
      runnerEnvironment: run.runner,
      sourceRepositoryDigest: run.commit,
      sourceRepositoryIdentifier: run.repositoryId,
      sourceRepositoryOwnerIdentifier: run.ownerId,
      sourceRepositoryOwnerURI: `https://github.com/${run.repository.split("/")[0]}`,
      sourceRepositoryRef: run.ref,
      sourceRepositoryURI: repositoryUri,
      sourceRepositoryVisibilityAtSigning: "public",
    },
    san: workflowUri,
  };
}

// --- Certificate transparency ---------------------------------------------------------------------

function uint(value: number | bigint, size: number): Buffer {
  const bytes = Buffer.alloc(size);
  let rest = BigInt(value);
  for (let index = size - 1; index >= 0; index -= 1) {
    bytes[index] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return bytes;
}

/** An embedded SCT list for a precertificate whose TBSCertificate is `tbs` (RFC 6962 §3.2). */
function signedCertificateTimestamps(
  log: KeyPair,
  issuerSpki: Buffer,
  tbs: Buffer,
  timestamp: number,
): Buffer {
  const signed = Buffer.concat([
    Buffer.from([0, 0]), // v1, certificate_timestamp
    uint(timestamp, 8),
    uint(1, 2), // precert_entry
    sha256(issuerSpki),
    uint(tbs.length, 3),
    tbs,
    uint(0, 2), // no extensions
  ]);
  const signature = sign("sha256", signed, log.privateKey);
  const sct = Buffer.concat([
    Buffer.from([0]),
    sha256(log.spki),
    uint(timestamp, 8),
    uint(0, 2),
    Buffer.from([4, 3]), // sha256, ecdsa
    uint(signature.length, 2),
    signature,
  ]);
  const list = Buffer.concat([uint(sct.length, 2), sct]);
  return Buffer.concat([uint(list.length, 2), list]);
}

// --- The transparency log ----------------------------------------------------------------------

/** RFC 8785 for the plain JSON values used here: object keys in code-unit order. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

const pem = (der: Buffer) =>
  `-----BEGIN CERTIFICATE-----\n${(der.toString("base64").match(/.{1,64}/gu) ?? []).join("\n")}\n-----END CERTIFICATE-----\n`;

export const IN_TOTO_PAYLOAD_TYPE = "application/vnd.in-toto+json";

function pae(type: string, payload: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(`DSSEv1 ${Buffer.byteLength(type)} ${type} ${payload.length} `),
    payload,
  ]);
}

// --- The instance ----------------------------------------------------------------------------------

export interface SignOptions {
  /** Replaces or removes (`null`) certificate extensions after they are derived from the run. */
  readonly extensions?: Partial<Record<FulcioField, string | null>>;
  /** Replaces the certificate's subject alternative name. */
  readonly san?: string;
  /** Changes one byte of the envelope's signature. */
  readonly tamperSignature?: boolean;
  /** Changes the statement after it was signed. */
  readonly tamperPayload?: (statement: Record<string, unknown>) => void;
}

export interface TestSigstore {
  /** The trusted root, as `gh attestation verify --custom-trusted-root` reads it: one JSON line. */
  readonly trustedRoot: string;
  /** A version 0.3 bundle of `statement`, signed for `run`. */
  signStatement(
    statement: Record<string, unknown>,
    run: WorkflowRun,
    options?: SignOptions,
  ): Record<string, unknown>;
}

const LOG_ORIGIN = "rekor.test.invalid";
const LOG_TREE = "1193050959916656506";

export function testSigstore(): TestSigstore {
  const root = keyPair();
  const intermediate = keyPair();
  const ctLog = keyPair();
  const log = keyPair();
  const rootName = name("sigstore.dev", "sigstore");
  const intermediateName = name("sigstore.dev", "sigstore-intermediate");
  const caExtensions = (pathLength?: bigint) => [
    extension(
      "2.5.29.19",
      sequence(TRUE, ...(pathLength === undefined ? [] : [integer(pathLength)])),
      true,
    ),
    extension("2.5.29.15", namedBits(Buffer.from([0x06])), true), // keyCertSign, cRLSign
  ];
  const rootCertificate = certificate(
    tbsCertificate(nextSerial(), rootName, rootName, CA_VALIDITY, root.spki, caExtensions(1n)),
    root.privateKey,
  );
  const intermediateCertificate = certificate(
    tbsCertificate(nextSerial(), rootName, intermediateName, CA_VALIDITY, intermediate.spki, [
      ...caExtensions(0n),
      extension("2.5.29.37", sequence(objectIdentifier(CODE_SIGNING))),
    ]),
    root.privateKey,
  );
  const key = (pair: KeyPair) => ({
    keyDetails: "PKIX_ECDSA_P256_SHA_256",
    rawBytes: pair.spki.toString("base64"),
    validFor: { start: "2020-01-01T00:00:00Z" },
  });
  const trustedRoot = `${JSON.stringify({
    certificateAuthorities: [
      {
        certChain: {
          certificates: [
            { rawBytes: intermediateCertificate.toString("base64") },
            { rawBytes: rootCertificate.toString("base64") },
          ],
        },
        subject: { commonName: "sigstore", organization: "sigstore.dev" },
        uri: "https://fulcio.test.invalid",
        validFor: { start: "2020-01-01T00:00:00Z" },
      },
    ],
    ctlogs: [
      {
        baseUrl: "https://ctfe.test.invalid",
        hashAlgorithm: "SHA2_256",
        logId: { keyId: sha256(ctLog.spki).toString("base64") },
        publicKey: key(ctLog),
      },
    ],
    mediaType: "application/vnd.dev.sigstore.trustedroot+json;version=0.1",
    timestampAuthorities: [],
    tlogs: [
      {
        baseUrl: `https://${LOG_ORIGIN}`,
        hashAlgorithm: "SHA2_256",
        logId: { keyId: sha256(log.spki).toString("base64") },
        publicKey: key(log),
      },
    ],
  })}\n`;

  function signStatement(
    statement: Record<string, unknown>,
    run: WorkflowRun,
    options: SignOptions = {},
  ): Record<string, unknown> {
    const now = Date.now();
    const integratedTime = Math.floor(now / 1000);
    const leaf = keyPair();
    const derived = workflowCertificate(run);
    const fields = { ...derived.extensions, ...(options.extensions ?? {}) };
    const extensions = [
      extension("2.5.29.15", namedBits(Buffer.from([0x80])), true), // digitalSignature
      extension("2.5.29.37", sequence(objectIdentifier(CODE_SIGNING))),
      extension("2.5.29.17", sequence(tlv(0x86, Buffer.from(options.san ?? derived.san))), true),
      ...Object.entries(fields)
        .filter((entry): entry is [FulcioField, string] => typeof entry[1] === "string")
        .map(([field, value]) => extension(FULCIO[field], utf8(value))),
    ];
    const validity = { notAfter: new Date(now + 600_000), notBefore: new Date(now - 60_000) };
    const serial = nextSerial();
    const precertificate = tbsCertificate(
      serial,
      intermediateName,
      sequence(),
      validity,
      leaf.spki,
      extensions,
    );
    // The final certificate is the precertificate with its SCT list added as the last extension.
    const sctList = signedCertificateTimestamps(ctLog, intermediate.spki, precertificate, now);
    const tbs = tbsCertificate(serial, intermediateName, sequence(), validity, leaf.spki, [
      ...extensions,
      extension("1.3.6.1.4.1.11129.2.4.2", octets(sctList)),
    ]);
    const leafCertificate = certificate(tbs, intermediate.privateKey);

    const payload = Buffer.from(JSON.stringify(statement));
    let signature = sign("sha256", pae(IN_TOTO_PAYLOAD_TYPE, payload), leaf.privateKey);
    if (options.tamperSignature) {
      signature = Buffer.from(signature);
      const index = signature.length - 2;
      signature[index] = ((signature[index] as number) + 1) % 256;
    }
    let signedPayload = payload;
    if (options.tamperPayload !== undefined) {
      const changed = JSON.parse(payload.toString("utf8")) as Record<string, unknown>;
      options.tamperPayload(changed);
      signedPayload = Buffer.from(JSON.stringify(changed));
    }
    const envelope = {
      payload: signedPayload.toString("base64"),
      payloadType: IN_TOTO_PAYLOAD_TYPE,
      signatures: [{ sig: signature.toString("base64") }],
    };
    const body = Buffer.from(
      canonicalJson({
        apiVersion: "0.0.1",
        kind: "dsse",
        spec: {
          envelopeHash: {
            algorithm: "sha256",
            value: sha256(JSON.stringify(envelope)).toString("hex"),
          },
          payloadHash: { algorithm: "sha256", value: sha256(payload).toString("hex") },
          signatures: [
            {
              signature: signature.toString("base64"),
              verifier: Buffer.from(pem(leafCertificate)).toString("base64"),
            },
          ],
        },
      }),
    );
    // Each bundle is the only entry of a log of its own: index 0 of a tree of one.
    const index = 0;
    const logId = sha256(log.spki);
    const signedEntryTimestamp = sign(
      "sha256",
      Buffer.from(
        canonicalJson({
          body: body.toString("base64"),
          integratedTime,
          logID: logId.toString("hex"),
          logIndex: index,
        }),
      ),
      log.privateKey,
    );
    // A tree of this one entry: its root is the entry's leaf hash (RFC 6962 §2.1).
    const rootHash = sha256(Buffer.concat([Buffer.from([0]), body]));
    const note = `${LOG_ORIGIN} - ${LOG_TREE}\n1\n${rootHash.toString("base64")}\n`;
    const noteSignature = Buffer.concat([
      sha256(log.spki).subarray(0, 4),
      sign("sha256", Buffer.from(note), log.privateKey),
    ]);
    return {
      dsseEnvelope: envelope,
      mediaType: "application/vnd.dev.sigstore.bundle.v0.3+json",
      verificationMaterial: {
        certificate: { rawBytes: leafCertificate.toString("base64") },
        tlogEntries: [
          {
            canonicalizedBody: body.toString("base64"),
            inclusionPromise: { signedEntryTimestamp: signedEntryTimestamp.toString("base64") },
            inclusionProof: {
              checkpoint: {
                envelope: `${note}\n— ${LOG_ORIGIN} ${noteSignature.toString("base64")}\n`,
              },
              hashes: [],
              logIndex: String(index),
              rootHash: rootHash.toString("base64"),
              treeSize: "1",
            },
            integratedTime: String(integratedTime),
            kindVersion: { kind: "dsse", version: "0.0.1" },
            logId: { keyId: logId.toString("base64") },
            logIndex: String(index),
          },
        ],
      },
    };
  }

  return { signStatement, trustedRoot };
}
