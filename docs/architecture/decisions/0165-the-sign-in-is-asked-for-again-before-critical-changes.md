# 0165: The sign-in is asked for again before critical changes

- Status: Accepted on the maintainer's approval of the pull request that adds it. Nothing built on it merges
  before that.
  It records the maintainer's decision of 2026-12-29, 12:38 UTC: ask again before something is installed or
  updated, always, whether or not the Dashboard has a public address.
- Date: 2026-12-29
- It is the first part of Stage 2's task 26a ([0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md)
  §8). The strict form that emergency access and approvals need (0078 §5) is the rest of 26a and comes later (§5).
- Amends:
  - [0143](0143-modules-are-installed-from-the-dashboard.md) §3 and §4, and
    [0152](0152-the-platform-is-updated-from-the-dashboard.md) §2: the owner is asked again before a module or
    the platform is installed, updated, taken back or removed. The maintainer decided on 2026-12-28 not to ask,
    when a Dashboard could only be reached inside the church. 0152 §2 already said that the second step's
    confirmation applies once it exists;
  - [0107](0107-dashboard-mail-settings.md): changing the mail server asks again;
  - [0131](0131-two-step-sign-in-and-the-8-character-minimum.md), which was still Proposed, is changed in its
    own text and accepted with this ADR: app codes and recovery codes come first, the owner needs them while
    there is a public address, and changing them asks as decided here.
- Leaves unchanged: [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md) §8 (setup asks for the
  password, and the second step where it is on, each time, because it can move or replace the whole
  installation), and the terminal, where root on the server is the proof.

## Context

Somebody who is signed in can do everything their Account may do, until they sign out. Two ordinary things turn
that against a church: a computer in the office that was left open, and a stolen sign-in, taken from a browser
or a device. With a public address (0161) a stolen one works from anywhere.

Most of what an owner does can be undone, and the audit history shows it. A few things can't, or they change who
gets in from then on. For those, one more proof that it is the same person costs a few seconds.

## Decision

### 1. What asks again

**The rule:** an action asks again when it brings in code, when it changes how somebody gets in, or when it takes
a protection away.

| Asks | Doesn't ask |
| --- | --- |
| Installing, updating, taking back or removing a module | Looking for updates; turning a module on or off; restarting |
| Updating the platform, now or at a planned time | Cancelling a planned update |
| Changing or removing the mail server, because it carries password resets | Sending a test message |
| Setting up another authenticator app, or making new recovery codes | Turning two-step sign-in on or off: 0131 §3 and §4 ask more, each time |
| Opening a public address that the owner had closed | Closing it, or signing out other devices: making something safer never waits |

- **Roles, permissions and Accounts** follow with the rest of 26a, when there are Accounts of other people to
  give them to. What needs a second person is 0162's.
- **Every route that changes something is on one list in Core** that says whether it asks, and why. A new one
  without an entry fails a test. So this table is where it starts, not where it is forgotten.

### 2. What is asked

- **With two-step sign-in on: the six digits from the authenticator app,** and nothing else. The phone is what
  somebody at an open computer doesn't have. A password may be filled in by the browser itself.
- **Without two-step sign-in: the password.**
- **Never a recovery code,** with the one exception in §3, and never a code by email.
- **It is asked in the action's own window** (0059), after the review of what will happen: the module's access, the
  update's changes. Confirming and proving is one step, not two windows.

### 3. For how long

- **One answer counts for ten minutes,** for this sign-in in this browser, and for every action in the table. So
  somebody who installs three modules in a row is asked once.
- **It ends earlier** when the person signs out, when the password or a second step changes, or when the sign-in
  is ended from elsewhere.
- **Core keeps it in the database** with the sign-in it belongs to, because installing a module restarts the API.
- **Planned updates** ask when they are planned, not at night when they run.
- **Losing the app:** a person who signed in with a recovery code may use another one to set up a new app, and
  for nothing else. Otherwise the codes would let them in and leave them stuck.

### 4. Wrong answers

- **Five wrong answers in 15 minutes** for one Account, and it waits. They count together with setup's (0135 §8),
  so neither is a way to go on guessing. Failed sign-ins don't count here: they come from anybody, and a stranger
  could keep the owner from ever answering.
- **It never locks the person out of the rest:** the sign-in they have goes on.
- **A code counts once** (0131 §4), here and at sign-in together.
- **The audit history** has each answer, right or wrong, and the action's own record says that it was asked.

### 5. What this is, and what it isn't

- **It is checked by the server.** A request without a valid answer gets one fixed refusal, and the interface then
  asks. Hiding a button protects nothing.
- **It protects an open computer and a stolen sign-in.** It doesn't protect against a module's own code, or
  against somebody who controls the API: that code runs in the same place, and could wait for an answer or skip
  the check. What an offer contains is verified by the installer, outside the API (0143 §4, 0152 §3), and who may
  bring in code is 0163's.
- **It isn't 0078 §5's step-up.** That one asks for the password **and** a second step in the same request, from a
  sign-in that is at most ten minutes old. An answer from here never counts for it, and never counts as a second
  person.

## Consequences

- The owner types six digits before an installation or an update, at most every ten minutes.
- An owner without two-step sign-in types the password there. That is the same on an installation without a public
  address, so there is one behaviour to learn and to test.
- A stolen sign-in can still read what the owner reads. Two-step sign-in, the end of old sign-ins, and the list of
  signed-in devices ([#310](https://github.com/ZayinSoftware/Ekklesia/issues/310)) are for that.

## What proves it

- Each action in the left column, called directly: refused without an answer, with a wrong one, with one that is
  too old, with one from another sign-in of the same person, and with one from before the password changed.
  Allowed with a right one, and again within ten minutes, also after the API restarted.
- Each route that changes something is on the list, and the test fails when one is added without.
- With two-step on, the password alone, a recovery code and a code that was used already are refused. A recovery
  code sets up a new app, and does nothing else.
- Five wrong answers, here and at setup together, stop the next one, and the person stays signed in. Failed
  sign-ins from elsewhere stop nothing here.
- The audit records, without the password or a code in them.

## Alternatives considered

- **Not asking, as decided on 2026-12-28.** Right for a Dashboard that only the building can reach. Not for one
  that opens from anywhere.
- **Asking only while a public address is open.** Not chosen: a different behaviour for each installation, and an
  office computer is left open in both.
- **Password and code, each time.** Kept for what 0078 and 0135 guard. For an ordinary update it teaches people to
  type a password whenever a window asks, and a code can't be used twice within its half minute.
- **Signing in again instead.** Not chosen: it throws away what somebody had open, for the same proof.

## Sources

- [OWASP's authentication guide](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html),
  read on 2026-12-29: ask again before sensitive changes, with something that already belongs to the Account.
- NIST SP 800-63B-4, as read for 0131.
