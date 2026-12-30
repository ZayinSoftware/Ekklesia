import { text } from "node:stream/consumers";
import { qrText } from "./qr-text.js";

/**
 * Shows setup's link as a QR code on the server's own screen, for the installer
 * (`deploy/ekklesia-setup`), in a container of its own with no network. The link comes on standard
 * input, because the pairing code is in it and an argument is there for every user to read.
 */
process.stdout.write(qrText(await text(process.stdin)));
