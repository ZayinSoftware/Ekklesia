// A recovery kit on paper, for the guided setup's laboratory: what somebody reads on its page, who has
// nothing but that page. `lab_paper` (scripts/lib/setup-lab.sh) prints the kit and says what its page
// shows, one line for each line; the kit's file, with the values it carries for a computer, stays behind.
//
//   node paper.mjs <what the page shows> <the kit's file>
//
// says whether the page shows the values that the file has. It prints none of them.

import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { readRecoveryKitFile } from "@ekklesia/setup-link";

/** What is read on the page: `text` is what it shows. A page that doesn't say something once has none. */
export function readPaper(text) {
  const lines = text.split(/\r?\n/u);
  const only = (what, found) => {
    if (found.length !== 1) {
      throw new Error(`the page says ${what} ${found.length} times`);
    }
    return found[0];
  };
  const value = (label) =>
    only(
      label,
      lines.flatMap((line) => {
        const [, read] = new RegExp(`^\\s*${label}\\s{2,}(\\S.*?)\\s*$`, "u").exec(line) ?? [];
        return read === undefined ? [] : [read];
      }),
    );
  const rows = lines
    .map((line) => line.trim().split(/\s+/u))
    .filter((row) => row.length === 4 && row.every((group) => /^[A-Z2-7]{4}$/u.test(group)));
  if (rows.length !== 2) {
    throw new Error(`the page shows ${rows.length} rows of its code`);
  }
  const [storage, folder, ...more] = value("Backups are on").split(" / ");
  if (folder === undefined || more.length > 0) {
    throw new Error("the page doesn't say a storage and a folder");
  }
  return {
    address: value("Address"),
    computer: value("Computer's name"),
    folder,
    groups: rows.flat(),
    login: value("User name"),
    number: Number(/^\d+/u.exec(value("Kit"))?.[0]),
    password: value("Password"),
    storage,
  };
}

/** What a page would show that is right about `kit`, which came from the file. */
export const onPaper = (kit) => ({
  address: kit.address,
  computer: kit.computer,
  folder: kit.share.split("/")[3],
  groups: kit.code.match(/.{4}/gu),
  login: kit.domain === undefined ? kit.username : `${kit.domain}\\${kit.username}`,
  number: kit.number,
  password: kit.password,
  storage: kit.share.split("/")[2],
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [page, file] = process.argv.slice(2);
  const paper = readPaper(await readFile(page, "utf8"));
  const kit = readRecoveryKitFile(await readFile(file));
  const right = kit === undefined ? {} : onPaper(kit);
  const wrong = Object.keys(paper).filter(
    (name) => JSON.stringify(paper[name]) !== JSON.stringify(right[name]),
  );
  if (wrong.length > 0) {
    console.error(`the page doesn't show the kit's own: ${wrong.join(", ")}`);
    process.exit(1);
  }
  console.log(`the page shows kit ${paper.number}, with everything a restore needs`);
}
