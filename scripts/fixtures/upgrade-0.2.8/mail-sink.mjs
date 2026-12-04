// A throwaway SMTP sink for generate.sh: 0.2.8 requires a verified address before sign-in, and sends
// the verification link by email. This accepts every message on port 2525 (no TLS, no auth: it lives
// only on the generator's private network) and lists them as JSON on port 8025, so the driver can
// follow each link exactly as a person would. It stores nothing anywhere else and writes no data.
import { createServer } from "node:http";
import { createRequire } from "node:module";

// generate.sh mounts this checkout's pnpm store here; ES modules do not read NODE_PATH.
const { SMTPServer } = createRequire("/sink/.pnpm/node_modules/")("smtp-server");

const delivered = [];
const smtp = new SMTPServer({
  authOptional: true,
  disabledCommands: ["STARTTLS"],
  onData(stream, session, callback) {
    let data = "";
    stream.on("data", (chunk) => {
      data += chunk.toString("utf8");
    });
    stream.on("end", () => {
      delivered.push({ data, to: session.envelope.rcptTo.map((recipient) => recipient.address) });
      callback();
    });
  },
});
smtp.listen(2525, "0.0.0.0");
createServer((_request, response) => {
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify(delivered));
}).listen(8025, "0.0.0.0");
