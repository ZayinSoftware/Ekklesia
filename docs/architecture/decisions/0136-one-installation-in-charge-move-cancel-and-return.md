# 0136: One installation in charge: moving to a new server, cancelling, and coming back

- Status: Accepted on the maintainer's approval of the pull request that adds it. Nothing built on it
  merged before that. It records the maintainer's requirements of 2026-12-25, 16:41 UTC: moving is a
  feature of the product; the old server can take over again when the move fails; and two servers are
  kept from accidentally operating as the same installation, by more than the administrator's answer,
  with the limits of what keeps them apart written down. §8 has the one limit that is a choice.
- Amended by [0167](0167-changes-reach-the-backup-within-seconds.md) (2026-12-30), once it is built: §4, right
  after its claim a server that takes over also closes the old one's copy of changes, and looks once more
  whether something came after what it restored.
- Date: 2026-12-25
- **Amends:**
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
- **Numbers only go up, and each has one lasting outcome:** it counts, or it was given up. A claim is made
  in three steps, each on the file server's disk before the next begins (a flush):
  1. **take the next number,** by creating its file, `<number>.claim`;
  2. **write the whole claim** into it, authenticated. From here on it is never written again;
  3. **decide it,** by creating `<number>.outcome`, **as a file: the claim counts.** Only the server that
     did steps 1 and 2 ever makes that file, and only once step 2 is known to be on the disk, so a claim
     that counts is always the finished one.
- **A number without an outcome is given up by creating the same name as a directory.** The file server
  creates a name in one step and only where there is none, a file or a directory alike (SMB's create). So
  of a server that decides its claim and all that would give it up, exactly one succeeds, once, for good.
- **Every reader sees the same,** at any time and after any restart, since the outcome says it by what it
  is, not by who made it or who remembers what. A file: the claim counts. A directory: it is void,
  whatever is written in it, and can never count later. Neither yet: it counts for nothing so far.
  **The highest claim that counts says who is in charge.** Nothing removes or changes an earlier one: they
  are the history of where the installation ran, and each names the digest of the one that counted
  before it.
- **No number is taken above one without an outcome,** nor before the outcome of the highest is on the
  file server's disk, which whoever goes on above it makes sure of. So a claim always follows the one its
  server saw. The server that took a number without an outcome may have been cut off, or only be slow:
  another one waits a minute, then gives the number up. The minute only spares a slow writer. It decides
  nothing: whenever the first server goes on, a minute or a day later, it finds the directory there and
  knows that its claim is void.
- **A server that was cut off while it claimed, or got no answer, reads what became of it.** It counts:
  this server goes on from it. It was given up, or this server gives it up itself now: then what counted
  before still stands, for this server as for every other. Before a server starts or stops anything by a
  claim of its own, that claim's outcome is on the file server's disk.
- **While it can't be told, nothing starts.** When the file server doesn't answer, or a claim that counts
  can't be read or doesn't check out, no earlier claim is taken in its place: a move, a cancel and a
  takeover stop there, and the server stays offline or isolated. Only the server that was running the
  installation all along goes on, and says so, as when the backup place can't be read at all (§2): one
  damaged file must not take a church offline. What leads out of it is a person who confirms that no other
  server runs (§8). Then the one that goes on, or a takeover, makes a claim of its own above the one that
  can't be read.
- **Nothing else is asked of the file server** than that create and that flush. Renaming a complete file
  onto a free name would look simpler, but a file server may carry that out as a look and then a rename,
  between which another one fits. What a mount remembers of the share does not matter either: a server that
  acts on an old view finds the number taken, or its outcome made.
- **A server whose backups go to another place** from now on (0135 §7) says so in its last claim at the
  old one: it stays in charge, and its reason is that it left. At the new place it makes a first claim.
- **Claims are authenticated** with a key made with the first one. It is kept in the installation's
  configuration, so each backup carries it to the next server. A file that does not check out is
  reported, and never says who is in charge.
- **The server** is known by its machine's identity, as a storage verification is (0102 §16), with a
  random number of its own that no backup holds.
- **Every installation with backups has claims:** the first is written when its backups are set up,
  or by the first run of an installer that knows them. Without a backup place there are none, and
  the page says what that means (§8).
- **Releases from before claims** never read one and give no sign of life, so nothing here says of a
  server that runs one that it stops by itself. It has to be off before another takes over, and 0102
  §15 applies to it as it stands, the share's new password included, which also keeps it out of the
  repositories.
  - **An upgrade from one** writes the first claim only when it can't be rolled back any more. So no
    claim ever stands for a server whose release doesn't look. If there are claims by then that its key
    doesn't open, a copy of this server made them: it stops there until a person confirms that no other one
    runs.
  - **A backup made by one** is restored by that release, at the terminal (0135 §10), under 0102 §15 as
    it stands. Claims that are there already are not that release's to read: the server that has them
    has to be turned off.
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
as before; after it, it stays offline until it is cancelled. Cut off in the claim itself, it stays
offline until the backup place says which of the two it is. If it can say neither yet, that number is
given up first, and then the server starts as before (§1).

### 4. The new server takes over

1. **It restores isolated and verifies,** as 0102 §15 has it. The old server can still cancel.
2. **It looks for a server that is still running,** before anything is asked:

| What it finds | What happens |
| --- | --- |
| The highest claim is *released* | A move. It goes on with the run the claim names. Another run can be chosen, and the page says what is lost |
| *In charge*, its last sign of life is older than three minutes, and nothing answers at the installation's address | **Silence is no proof that it stopped.** The page says since when nothing was heard of it, and asks the person to confirm that it is switched off and stays off (§8). At the terminal, the instance's name typed confirms that, as today. Then it goes on |
| *In charge*, and its sign of life is younger | **"The old server is still running."** The page leads to **Move** on that server, so nothing is lost. Restoring anyway needs a second confirmation that names the time of the backup and what will be missing |
| *In charge*, with an older sign of life, and the address answers | The old server runs and cannot see the backup place, so it would not stop by itself. It has to be turned off first |
| *In charge*, and it left for another backup place | These backups end there. The page says since when newer ones are elsewhere, and that the old server has to stay off: it does not look here any more, so nothing would stop it |
| No claims, or a release from before them | The old server would not stop by itself. The address is checked, and the person confirms the same |

   **Once the old server has stopped or moved, the newest backup is looked for again,** unless an older
   one was chosen: it may have made one since, and a move always does.

   How old a sign of life is, the backup place's own clock tells: a directory made there now and the
   sign both have its time. Two servers' clocks are never compared. With an account that can only read
   there, the sign is watched for three minutes instead: one that changes is alive.
3. **It claims to be in charge** (§1), with the next number, only once Doctor's required checks have
   passed. It takes over from the claim it found in step 2 alone: when another server has claimed since,
   or the old one runs again, this one stays isolated, says so, and has changed nothing. From there it
   can look for the newest backup, which brings it back to step 2.
4. **If the old server was still running,** it waits for its note that it has stopped. If the old one
   falls silent for five minutes without that note, it may be off, or cut off from the backup place just
   then. So the new one stays isolated, and the person is asked to confirm that it is switched off, as
   for a silent one. While it still gives signs of life, no answer makes the new one go on. Its `.local`
   names (0135 §6) are free from then on, so they are looked for here, not before the claim.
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
- **If another server's claim is there, it does not start.** It says which server is in charge and since
  when, and offers §6.
- **So a cancel and a takeover never both succeed,** and one of them always can. Cut off in the middle
  of it, by a power cut or a backup place that stops answering, the server stays offline, and the same
  button goes on: from the claim that it made, if that counts, or else with the next number.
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

### 8. What is guaranteed, and what is not

The page and the deployment guide say these plainly.

**Guaranteed, whatever a person answers and however slow a server is:**
- of all the servers that take over or cancel, one gets the claim (§1);
- after a move, the new server goes on only once the old one has stopped and has written that it did;
- a server that can read the backup place stops itself within about a minute of another's claim, and
  does not start again (§2);
- a tunnel that the installer made leads to the server in charge alone (0123).

**Not guaranteed: that an old server which let go of nothing and can't be asked has stopped.** It may
be broken, or running in a network of its own. Nothing outside it can tell which, and time does not
either. **This is a choice between two dangers, and accepting this ADR makes it:**
- **A server that can't reach the backup place goes on.** Cheap storage breaks more often than anything
  else here, and a church should not go offline with it.
- **So a server that takes over from a silent one needs three things:** no sign of life for three
  minutes, no answer at the installation's address, and a person who confirms that the old one is
  switched off. None of them is enough alone, and the page never calls the first two proof. The same
  holds for one that falls silent before it has written that it stopped (§4).
- **What remains:** the person is wrong, *and* the old server is cut off from the backup place, *and* it
  still has a network of its own. Then both run until it can read the backup place again, and it stops
  within a minute of that. Until then it could send mail and run its modules' work, and whoever still
  reaches it would enter things that the installation in charge doesn't have. Its copy keeps them.
- **The other way,** a server that stops itself after a day without the backup place, is under
  *Alternatives*.

**Also not covered:**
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
- A person's answer about the old server is no longer the only thing between a church and two live
  copies. Where the old server can't be asked, it is one of three (§8).
- The backup share holds one more thing than repositories. Its account can already read and write it
  all, so nothing new is exposed: claims hold no secret.
- The API's container start gets a gate. A mistake there would keep a church offline after a restart,
  so the gate opens by itself after a few minutes unless it has read a claim that forbids it.
- One minute's timer and one small file written each time, on the backup share.

## Alternatives considered

- **Only ask the person,** as today. The requirement rules it out.
- **A service on the internet that remembers who is in charge.** A dependency of every church on one
  company, and no help at church when the internet is down.
- **Stop after a day without the backup place,** with a takeover that waits as long. No second copy
  could ever run, whatever a person confirms. But every storage device that breaks and is not replaced
  within a day would take its church offline, and a church whose server broke would wait a day for its
  own backup. A shorter time makes the first worse, a longer one the second (§8).
- **One file for a claim, passed over after a minute.** A server that hangs for longer than that and
  then goes on would find its claim complete, while another has taken over.
- **One and the same mark for a claim that is made and for one that is given up.** The server that made it
  knows which of the two it meant, and no other does: one server would go on from a claim that others
  take for void, and the next claim would name a different one before it, depending on who writes it.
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
- a server held up between any two of the three steps of a claim for longer than another one waits, and
  then let go, one that is cut off there for good, and one that gets no answer to any of them: at most one
  is ever in charge, the late one says that it is not, and a claim can still be made after;
- **the same history for everybody,** after each of those and for a claim that counts as well as one that
  was given up: both servers, a third one that was not there, and a reader that shares no code with them
  name the same claims, the same one in charge, and the same one before each, also once each server was
  restarted. A server that decides its claim at the same moment as another gives it up, repeated, on two
  mounts of a real SMB server: one of the two, and both mounts and a third say which;
- a claim that counts and can't be read: no move, cancel or takeover goes on from the one before it;
- **a partition:** the old server cut off from the backup place and still serving, while the new one
  reaches it. Where its address answers, the new one refuses. Where it does not, nothing goes on without
  the person's confirmation, and once the old one can read the backup place again it stops within a
  minute. The same with the old one cut off just after the new one claimed;
- an upgrade from a release without claims, rolled back: no claim is left behind;
- the old server switched off, restored elsewhere, then switched on again: it stops itself, sends
  nothing, and adds nothing to the repositories;
- the same with the backup place unreachable at the start, then back;
- power cut at every step of both servers;
- each row of §6.
