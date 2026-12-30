import { text } from "node:stream/consumers";
import type { KitPage, RecoveryKit } from "@ekklesia/setup-link";
import { recoveryKitPage } from "./recovery-kit-page.js";

/**
 * Makes the recovery kit's page for the installer (`deploy/ekklesia-setup`), in a container of its own
 * with no network and nothing it could write (ADR 0135 §7). The kit's values come on standard input,
 * each name and value ended by a NUL, so that none is in an argument, a file or a log; what the page
 * in the browser shows goes to standard output, as JSON on one line.
 */
const words = (await text(process.stdin)).split("\0");
const values: Record<string, string> = {};
for (let at = 0; at + 1 < words.length; at += 2) {
  values[words[at] ?? ""] = words[at + 1] ?? "";
}
const { address, code = "", computer = "", domain, made = "", password = "" } = values;
const kit: RecoveryKit = {
  code,
  computer,
  made,
  number: Number(values.number),
  password,
  share: values.share ?? "",
  username: values.username ?? "",
  ...(address ? { address } : {}),
  ...(domain ? { domain } : {}),
};
const { byHand, pdf } = recoveryKitPage(kit);
const page: KitPage = { byHand, number: kit.number, pdf: Buffer.from(pdf).toString("base64") };
process.stdout.write(`${JSON.stringify(page)}\n`);
