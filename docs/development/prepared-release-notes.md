# Prepared release notes

Notes written with the change that needs them, for the maintainer to paste into the **notes** of the
`Release Ekklesia` run (or the Gitea draft) that first publishes that change
([releases.md](releases.md#release-notes)). An entry is removed once a release carries it. Nothing
here is a version number: which release carries a change is decided when it is released.

## Before you use it: what has not been tried yet (ADR 0102, slice S11; ADR 0123 §7)

This entry stays, shortened, until each check below is recorded on #50.

- **Setting up and restoring in the browser were done by hand once, moving only on virtual servers.** One
  person with an iPhone set up a new server in about 8 minutes, from a development build of 0.2.14,
  then switched it off and brought it back on a second server with the recovery kit. Trusting the
  installation's certificate on the iPhone was skipped. The runs on GitHub's machines also lose power, make
  a new kit, move and cancel a move, and the page paired with a server in Chromium, Firefox and WebKit.
- **Setting up from this release itself can only be tried once it is published.** Until now the runs
  used test releases of the same source.
- **Installing a published release by hand hasn't been done yet.**
- **A Cloudflare tunnel made by the installer has not been tried on a real Cloudflare account,** only
  against a stand-in for Cloudflare's API. A new installation can't have one in this release. Certificates
  through Cloudflare's DNS were tested for real, and worked.
- **No upgrade between two published releases has been done yet.** The published 0.2.13, with Calendar
  and a grown database, was upgraded on virtual servers to a build of 0.2.14, through two power
  cuts, and nothing was lost. Rollback has only been tested between test releases.
- **Backups have not been tried on a real NAS.** The share must support SMB 3 with encryption, and the
  installer refuses one that doesn't.
- **Recovering after a break-in** has only been tested automatically.
