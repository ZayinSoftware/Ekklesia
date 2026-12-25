// The Cloudflare API's one endpoint (ADR 0109 §3, §10; slice S3c part 1): the fixed origin the
// administrative token may be sent to, and the trust it is verified against, which is the public
// trust Node ships in the installation's image. This module is the only place either is named.
//
// It reads no environment variable, argument or file, and takes nothing from its caller: a test on
// `main` asserts it (tests/cloudflare-api.test.ts). No answer, setting or variable of the installer can
// send the token elsewhere or add a trusted CA. The installer's own test suite, and the backup share's
// host suite in its tunnel part, each install a development composition from a test copy of the source
// and replace this file there with one that names a disposable fake of the API and that fake's
// TEST-ONLY CA (ADR 0109 §10). A release is built from a verified tag, whose copy of this file is this
// one.

import { rootCertificates } from "node:tls";

/** Where every request goes. Redirects are refused, so the token never leaves it. */
export const ORIGIN = "https://api.cloudflare.com";

/** The API's version prefix, before every operation's path. */
export const API_PATH = "/client/v4";

/** The certificates the origin is verified against: Node's bundled public trust, and nothing else. */
export const TRUST = Object.freeze([...rootCertificates]);
