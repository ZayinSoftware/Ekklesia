"""The published release and the published page in the acceptance runs, instead of what stands in for them."""
def put(path, changes):
    text = open(path).read()
    for old, new in changes:
        assert text.count(old) == 1, (path, old[:60], text.count(old))
        text = text.replace(old, new)
    open(path, "w").write(text)

put("surfaces/setup/scripts/person.mjs", [(
    '    await route.fulfill({ path: path.join(options.pages, path.normalize(`/${file}`)) });\n',
    '''    const answer = await route.fetch();
    say("from the internet:", answer.status(), answer.headers().server, file);
    if (answer.status() !== 200 || answer.headers().server !== "GitHub.com") throw new Error("not GitHub Pages");
    await route.fulfill({ response: answer });
''')])

script = open("scripts/test-setup-servers.sh").read()
begin = script.index("to_the_candidate() {\n")
end = script.index("\n}\n", begin) + 3
script = script[:begin] + '''to_the_candidate() {
  lab_run "$1" "umask 077; printf '%s\\\\n' PRERELEASE=yes >/root/upgrade.env
    test -z \\"\\$(git -C /root/ekklesia-${published} status --porcelain)\\"" </dev/null || lab_fail "release ${published} was changed."
}
''' + script[end:]
open("scripts/test-setup-servers.sh", "w").write(script)

# What asks GitHub is asked again while it answers no more strangers from this address.
put("scripts/test-setup-servers.sh", [
    ('upgrading first --plan >"$log" 2>&1 ||', ': >"$log"; patiently "$log" upgrading first --plan ||'),
    ('    upgrading first --confirm main >>"$log" 2>&1 &\n', '    patiently "$log" upgrading first --confirm main &\n'),
    ('  upgrading first --confirm main >>"$log" 2>&1 ||', '  patiently "$log" upgrading first --confirm main ||'),
])

# 0.2.14 can't be brought back after a move without the consent to an early version, which its saved answers
# leave out. Given here as its next version gives it, so that all that comes after is tried too.
put("scripts/test-setup-servers.sh", [(
    '  lab_person phone cancel --link "$old"\n',
    """  lab_run first "printf 'PRERELEASE=yes\\\\n' >>/etc/ekklesia/main/answers" </dev/null
  lab_person phone cancel --link "$old"
""",
)])
