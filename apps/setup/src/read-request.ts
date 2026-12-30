import { text } from "node:stream/consumers";
import { readInstallerRequest } from "@ekklesia/setup-link";

/**
 * Reads one request for the installer (`deploy/ekklesia-setup`), in a container of its own with no
 * network: the installer is root and written in Bash, so it reads no JSON, and it does not take the
 * connector's word for what it passes on (ADR 0135 §3).
 *
 * It prints the request's name and fields, each name and value ended by a NUL, which no value holds,
 * and an empty pair at the end, so that a list cut short is not taken for a request. For anything that
 * is not a request it prints nothing.
 */
let value: unknown;
try {
  value = JSON.parse(await text(process.stdin));
} catch {
  process.exit(1);
}
const request = readInstallerRequest(value);
if (!request) {
  process.exit(1);
}
process.stdout.write(
  `${Object.entries(request)
    .map(([name, field]) => `${name}\0${field}\0`)
    .join("")}\0\0`,
);
