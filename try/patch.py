"""The phone opens the page that GitHub Pages serves, and one more run: only setting a server up."""
import re, sys
p = "surfaces/setup/scripts/person.mjs"
s = open(p).read()
a = '    await route.fulfill({ path: path.join(options.pages, path.normalize(`/${file}`)) });\n'
assert s.count(a) == 1
s = s.replace(a, '''    const answer = await route.fetch();
    say("from the internet:", answer.status(), answer.headers().server, file);
    if (answer.status() !== 200 || answer.headers().server !== "GitHub.com") throw new Error("not GitHub Pages");
    await route.fulfill({ response: answer });
''')
open(p, "w").write(s)
p = "scripts/test-setup-servers.sh"
s = open(p).read()
a = 'replace | move | upgrade) scenario="$1" ;;'
assert s.count(a) == 1
s = s.replace(a, 'replace | move | upgrade | first_look) scenario="$1" ;;')
b = 'case "${1:-}" in\n'
assert s.count(b) == 1
s = s.replace(b, '''first_look() {
  lab_reads[hope.local]=yes
  lab_server first
  lab_setup first
  lab_person phone install --link "$lab_link" --code "$lab_shown_code" --name hope --storage church-nas \\
    --kit /kits/kit.pdf --certificate /devices/phone/hope.crt || lab_fail "the phone couldn't finish."
  in_charge first hope.local
  closed first
  lab_person phone sign-in --name hope.local --certificate /devices/phone/hope.crt
}

''' + b)
open(p, "w").write(s)
