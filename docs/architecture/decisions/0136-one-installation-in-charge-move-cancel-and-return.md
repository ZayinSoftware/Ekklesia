# 0136: One installation in charge: moving to a new server, cancelling, and coming back

- Status: **Proposed** (2026-12-25). It is built and tried on branches, as the maintainer asked on
  2026-12-25, and nothing of it merges before the maintainer accepts it. It records the maintainer's
  requirements of 2026-12-25, 16:41 UTC: moving is a feature of the product;
  the old server can take over again when the move fails; and two servers must not run as the same
  installation, whatever a person answers.
- Date: 2026-12-25
- **On acceptance it amends:**
  - [0102](0102-stage-2-5a-installation-and-operational-setup.md) **§15:** `fence` for good is no
    longer the only way to stop an old host; a planned move, and a lost server that nobody else
    holds, no longer need the share account's password changed first; and *planned migration* gets a
    way back;
  - 0102 **§5:** `discard` also removes a copy that stayed on a server another one took over from, once
    the installation is back there and a backup of it was checked (§6);
  - [0109](0109-api-managed-cloudflare-tunnel.md) **§8** and [0113](0113-existing-cloudflare-tunnel-c1.md):
    only `tunnel-provision` lifts a tunnel's fence. A cancelled move lifts the one it made itself.
- **Builds on:** [0103](0103-backup-responsibility-boundary.md) (the
  encrypted share), [0123](0123-managed-tunnel-ledger-backups-and-takeover-rebind.md) (a takeover's
  new tunnel, the old one deleted) and [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md)
  (the page, the kit, and who may ask for these actions).
- **Unchanged:** compromise recovery (0102 §15). A server that may be in someone else's hands is
  handled there, with new passwords, keys and repositories. Nothing here protects against it.

## Context

- **`fence` has no undo.** The attended test on 2026-12-25 showed what that means: the old server was
  off for good, the new one could not be finished by the person, and the church would have had none.
- **Whether the old server is off is the person's answer.** `restore --mode takeover` asks for the
  instance's name typed. Nothing looks.
- **An old server that was only switched off starts again by itself.** Its services are
  `restart: unless-stopped`. It would send mail, run its modules' work, write backups to the same
  repositories, and answer to the same name wherever its DNS or tunnel still leads to it.
- **What exists already helps.** A restore runs isolated until it is verified, with no way out and no
  mail. A managed tunnel is made again on the new server and the old one deleted (0123). Backups
  close with a manifest, and a quiesced one loses nothing.
- **Both servers can reach one thing besides the internet:** the backup place. A move goes through it
  anyway.

## Decision

### 1. Claims: who is in charge, written on the backup place

- **A claim is a small file,** in a directory of the installation's own beside the repositories, and
  outside them. It names the installation, a number, a state, the server, the time, the reason, and
  the backup run it follows. The states are:
  - **in charge:** this server runs the installation;
  - **released:** this server has stopped, and its last backup is the run named.
- **Numbers only go up, and each exists once.** A claim is made by creating the file of its number,
  which the file server does in one step and only where there is none (SMB's create), so **when two
  servers claim the same number, exactly one gets it.** The writer reads the file back to see whether
  it is its own. A number whose writer was cut off holds no claim, never counts, and is passed over
  after a minute, which is longer than writing one may take.
- **The highest number counts.** Nothing removes or changes an earlier one: they are the history of
  where the installation ran.
- **A server whose backups go to another place** from now on (0135 §7) says so in its last claim at the
  old one: it stays in charge, and its reason is that it left. At the new place it claims anew.
- **Claims are authenticated** with a key made with the first one. It is kept in the installation's
  configuration, so each backup carries it to the next server. A file that does not check out is
  reported, and never counts as a claim. Each names the digest of the one before.
- **The server** is known by its machine's identity, as a storage verification is (0102 §16), with a
  random number of its own that no backup holds.
- **Every installation with backups has claims:** the first is written when its backups are set up,
  or by the first run of an installer that knows them. Without a backup place there are none, and
  the page says what that means (§8).
- **A proof restore never claims.** An upgrade, a rollback and an in-place restore change nothing:
  the same server stays in charge.

### 2. A server that is not in charge stops

- **Every minute,** a timer on the server reads the highest claim and leaves a sign of life beside it.
- **When a higher claim is another server's,** this server stops itself at once, as `fence` stops one:
  services, tunnel, timers, backup service. It deletes nothing, and leaves a note that it has stopped.
- **At a start,** the services that act on their own, the API with the modules' work and the audit
  worker, wait until that check has passed. The mechanism is the one the backup service has: a gate in
  the container's start. PostgreSQL and object storage start as before.
- **When the backup place cannot be read,** a running server goes on, and a starting one waits a few
  minutes and then starts. Both say so in the Dashboard, and stop as soon as they can read a claim
  that is not theirs. A backup device that is down must not take a church offline (0102 §11).
- **A backup or an anchor upload** checks the claim first, so an old server never adds to the
  repositories of the one in charge.

### 3. Move to a new server

On the old server, from the setup page (0135 §8), or `ekklesia-install move`:
1. **Check first, with nothing stopped:** Doctor's required checks, a backup place both servers can
   use, with room for one more backup, a backup that was checked by restoring it, a recovery kit that
   was confirmed, no upgrade or rotation under way. Say how long Ekklesia will be unavailable, from
   the last backup's size and time.
2. **Stop the writers** and take the final quiesced backup. If it fails, the writers start again and
   nothing has changed.
3. **Check the backup** by restoring it, as the weekly check does. If that fails, the writers start
   again.
4. **Write the claim: released,** naming that run.
5. **Go offline:** what `fence` stops, recorded as a move instead of a fence. Nothing is deleted.
6. The page shows the line for the new server, and stays open for **Cancel** (§5).

A loss of power in between is finished or undone by the next run: before the claim, the server starts
as before; after it, it stays offline until it is cancelled.

### 4. The new server takes over

1. **It restores isolated and verifies,** as 0102 §15 has it. The old server can still cancel.
2. **It looks for a server that is still running,** before anything is asked:

| What it finds | What happens |
| --- | --- |
| The highest claim is *released* | A move. It goes on with the run the claim names. Another run can be chosen, and the page says what is lost |
| *In charge*, its last sign of life is older than three minutes, and nothing answers at the installation's address | The old server is gone. It goes on |
| *In charge*, and its sign of life is younger | **"The old server is still running."** The page leads to **Move** on that server, so nothing is lost. Restoring anyway needs a second confirmation that names the time of the backup and what will be missing |
| *In charge*, with an older sign of life, and the address answers | The old server runs and cannot see the backup place, so it would not stop by itself. It has to be turned off first |
| *In charge*, and it left for another backup place | These backups end there. The page says since when newer ones are elsewhere, and that the old server has to stay off: it does not look here any more, so nothing would stop it |
| No claims (an installation from before this) | The address is checked, and the person is asked, as today |

   **Once the old server has stopped or moved, the newest backup is looked for again,** unless an older
   one was chosen: it may have made one since, and a move always does.

   How old a sign of life is, the backup place's own clock tells: a directory made there now and the
   sign both have its time. Two servers' clocks are never compared. With an account that can only read
   there, the sign is watched for three minutes instead: one that changes is alive.
3. **It claims to be in charge,** with the next number, only once Doctor's required checks have
   passed. It takes over from the claim it found in step 2 alone: when another server has claimed since,
   or the old one runs again, this one stays isolated, says so, and has changed nothing. From there it
   can look for the newest backup, which brings it back to step 2.
4. **If the old server was still running,** it waits for its note that it has stopped, or for its sign
   of life to stay still for five minutes. Its `.local` names (0135 §6) are free from then on, so they
   are looked for here, not before the claim.
5. **Only then does it leave isolation,** change the name's records or make its tunnel, publish, and
   take its first own backup at once.

**The claim is the moment the new server becomes authoritative.** Before it, the new server cannot
have accepted anything: nothing reaches it and it reaches nothing.

### 5. Cancel the move

On the old server, while its page is open, or by running the line there again:
- It asks again for an owner's password or the kit (0135 §8).
- **It claims to be in charge with the next number.** If it gets the number, no other server can take
  over from this move any more, and it starts everything it stopped, passes Doctor and publishes
  again. The tunnel fence the move made is lifted, when it is still that one, on the same server and
  for the same tunnel. Nothing is lost, because nothing was written since.
- **If the number is taken, it does not start.** It says which server is in charge and since when,
  and offers §6.
- **So a cancel and a takeover never both succeed,** and one of them always can.
- If the backup place cannot be reached, there is no claim to win. The page says so, and offers §6's
  last row.

### 6. Bringing the old server back later

Once another server has been in charge, its data is newer. The old server never simply starts again:

| The situation | What brings it back |
| --- | --- |
| The new server works | **Move** on the new server, then restore here, from the page. Nothing is lost |
| The new server is gone, and it had made a backup | Restore that backup here, from the page |
| It is gone and made none | Restore this server's own last backup, from the page. Or, at the terminal, `move --back` starts the copy that stayed here with what it had when it stopped. It names both servers and times first: everything entered on the new server is lost |
| The backup place cannot be reached | Nothing starts, since nothing shows which server is in charge. A place that is gone for good is replaced first (0135 §9) |

- **The page asks for the kit,** which the backup needs, and takes no other installation's backup.
- **The copy that stayed is never overwritten.** The installation comes back beside it, as an instance with
  a name of its own, by the same restore as on any other server, with its checks. That copy serves
  nothing, so its names and its address are free for the one that comes back.
- **It can be discarded** once a backup of the one that is back was checked by restoring it. This changes
  0102 §5 once more, which has `discard` refuse once there is an Account.
- It ends with a claim, as every other change of server does. A server that was given up on stops by
  itself when it is ever switched on.

### 7. `fence` stays

`ekklesia-install fence` still stops a server for good, at the terminal, with no undo. It is for
compromise recovery, and for a server that has no backup place. A move does not use it. Its last sign
of life goes from the backup place, so a restore elsewhere does not take it for a running server.

### 8. What this does not protect against

The page and the deployment guide say these plainly:
- **An old server that cannot reach the backup place keeps running,** and so may two servers, if the
  old one still has a network of its own. Names and tunnels usually lead to only one of them. The
  managed tunnel always does.
- **For about a minute** a server that was started while another is in charge may not know yet. A
  restore waits for it (§4), and a start waits for the check (§2).
- **A copy of a virtual machine** has the same identity as its original, and passes for it. Moving by
  copying the machine is not a move in this sense, and the guide says to switch the original off.
- **Whoever can write to the backup place can remove claims.** The servers remember the highest number
  they have seen and report a missing one, but do not stop for it.
- **An installation without a backup place has no claims.** Move asks for a place first.
- **This is for accidents.** A stolen or broken-into server needs compromise recovery.

## Consequences

- A failed move ends with the old server running again, by one button, without the terminal.
- A person's answer about the old server is no longer what stands between a church and two live
  copies.
- The backup share holds one more thing than repositories. Its account can already read and write it
  all, so nothing new is exposed: claims hold no secret.
- The API's container start gets a gate. A mistake there would keep a church offline after a restart,
  so the gate opens by itself after a few minutes unless it has read a claim that forbids it.
- One minute's timer and one small file written each time, on the backup share.

## Alternatives considered

- **Only ask the person,** as today. The requirement rules it out.
- **A service on the internet that remembers who is in charge.** A dependency of every church on one
  company, and no help at church when the internet is down.
- **Stop whenever the backup place is unreachable.** No second copy could ever run, but every fault
  of a cheap storage device would take the church offline.
- **A lock file with a time limit.** It has to compare clocks, and a server that slept past its limit
  still believes it holds the lock. Numbers that only go up need no clock.
- **restic's own locks.** They protect a repository during an operation, and are removed by hand when
  stale.
- **Let DNS or the tunnel decide.** They decide who is reached, not who sends mail or runs jobs, and
  many churches have neither.

## Tests

On two running servers and one share, in the plan's scenarios:
- a move, end to end, with every kind of data checked on the new server;
- a move cancelled before, during and after a failed restore on the new server, with the old one back
  and nothing lost;
- cancel and takeover at the same moment, repeated: exactly one succeeds, every time, on the real
  mount and against more than one SMB server;
- the old server switched off, restored elsewhere, then switched on again: it stops itself, sends
  nothing, and adds nothing to the repositories;
- the same with the backup place unreachable at the start, then back;
- power cut at every step of both servers;
- each row of §6.
