// The fake GitHub's pre-receive hook (TEST-ONLY). Git runs it for every push, inside the push's
// quarantine, before any ref moves. It asks the fake whether the pusher may make each ref change (the
// same rules as the REST API: permissions, rulesets, immutable release tags), and refuses the whole
// push with GitHub's GH013 wording when any change is refused.
import { execFileSync } from "node:child_process";
import process from "node:process";

const ZERO = "0000000000000000000000000000000000000000";

function readInput(): Promise<string> {
  return new Promise((resolve) => {
    let text = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      text += chunk;
    });
    process.stdin.on("end", () => resolve(text));
  });
}

function fastForward(oldSha: string, newSha: string): boolean {
  if (oldSha === ZERO || newSha === ZERO) return true;
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", oldSha, newSha], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

const changes = (await readInput())
  .split("\n")
  .filter((line) => line.trim() !== "")
  .map((line) => {
    const [oldSha, newSha, ref] = line.trim().split(" ") as [string, string, string];
    return { ref, oldSha, newSha, fastForward: fastForward(oldSha, newSha) };
  });

const response = await fetch(process.env.FAKE_GITHUB_HOOK_URL as string, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-fake-github-hook-key": process.env.FAKE_GITHUB_HOOK_KEY ?? "",
  },
  body: JSON.stringify({
    actor: process.env.FAKE_GITHUB_ACTOR ?? "",
    repository: process.env.FAKE_GITHUB_REPOSITORY ?? "",
    changes,
  }),
}).catch(() => undefined);

if (response === undefined || !response.ok) {
  process.stderr.write("error: the fake GitHub could not check this push.\n");
  process.exit(1);
}
const verdict = (await response.json()) as { refused: Array<{ ref: string; reasons: string[] }> };
for (const refusal of verdict.refused) {
  process.stderr.write(`error: GH013: Repository rule violations found for ${refusal.ref}.\n`);
  for (const reason of refusal.reasons) process.stderr.write(`- ${reason}\n`);
}
process.exit(verdict.refused.length === 0 ? 0 : 1);
