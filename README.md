# The attended test of an update from the Dashboard

Only for the attended test ADR 0152 asks for before 0.2.15 is published. Nothing here goes into a release, and this branch is never merged.
It is for a disposable server that nobody uses: `assemble.sh` gathers the commit under test and the published modules, `prepare.sh`
gives the server a stand-in for GitHub with test versions and installs the oldest of them, and `kit.sh` offers the next ones.
The throwaway owner's password is in a file `owner-password` beside the scripts, made on that server.
`rehearse.sh` goes through the whole sitting once without anybody, in a real browser, and `again.sh` makes the installation fresh again afterwards.
