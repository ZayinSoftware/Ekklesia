# 0119: Church-configured safeguarding rules, lowered only by two people

- Status: **Accepted** (2026-12-11). The maintainer chose this direction on 2026-12-11: safeguarding
  rules are safe defaults that a church may change, and lowering one takes two people. On review of
  DESIGN §20A (pull request #202) he chose to let a church lower the two-adult rule too, through this
  ADR, and confirmed the details §20A had proposed, including the approver exclusion in §2. On a
  further review he made four more protections fixed rather than settings: Accounts bound to the
  real people they claim to be, a minor's own activation of their messaging, no product feature that
  lets a guardian act as the child, and recorded contact restrictions (§4). It takes effect with his
  approval of that pull request, which carries it.
- Date: 2026-12-11
- Amends:
  - [0078](0078-protected-content-and-emergency-access.md) §6: the rules a module must enforce for
    safeguarding are the church's settings, starting at protective defaults. The text of 0078 is
    unchanged.
- Builds on:
  - [0078](0078-protected-content-and-emergency-access.md): protection levels, custodians, and the
    safeguarding access rules, all unchanged;
  - [0080](0080-security-audit.md): the security audit;
  - [0081](0081-encryption-keys-deletion-and-retention.md): safeguarding information is always
    encrypted;
  - ROADMAP §6, Governance & Recovery: designed by the Stage 2 implementation plan's task 21a, whose
    ADR is [0162](0162-governance-protects-the-church.md).
- Product design: DESIGN §20A and PRINCIPLES §17.
- Implementation: **not started.** Nothing here is scheduled.

## Context

0078 §6 says that safeguarding never relies on a platform permission alone. Modules that hold
safeguarding content must enforce "their structural rules: two adults, guardians, and
membership-based access (DESIGN.md §18.4)". As written, those rules are fixed: no church can change
them.

On 2026-12-11 the maintainer set a different direction for safeguarding policy. He wants churches to
decide for themselves, not be told that something cannot be done because Ekklesia chose otherwise.
To guard against a trusted person turning a rule off for a while, to be alone with a child, and
turning it back on, he wants lowering a protection to take two people. Only two things are not
settings: Chat's end-to-end encryption with no hidden readers, and the encryption of safeguarding
records.

The independent review of pull request #202 pointed out that DESIGN §20A made the two-adult rule a
church setting while 0078 §6 still required it. The maintainer chose to keep it configurable and to
record that here, rather than leave the product design and the ADR in conflict.

A further review showed two gaps underneath. The counts these rules rely on, two adults and two
people, mean something only if each Account belongs to a real, distinct person, and guardian consent
does not establish that: a stranger can claim to be a child, and a parent can operate their child's
Account. A recorded family relationship is also not permission to contact a child. The maintainer
made the protections for both fixed rather than settings (§4).

## Decision

### 1. Safeguarding rules are church settings with protective defaults

The safeguarding rules DESIGN §20A describes are settings, apart from what §4 lists. Examples are the two-adult rule for
conversations with minors, the age thresholds, guardian consent for minor accounts, and who may check
a child out. Each starts at its protective value.

One setting is the church's ordinary choice rather than a protection: whether minors may message each
other, with no adult in the conversation (DESIGN §20A.6). It starts on, and one person with the
authority to manage safeguarding settings changes it either way. It is still audited and on the
timeline (§3).

Modules still enforce them structurally, on the server, at the operation that would break them. A
setting changes **which** rule is enforced. It never turns enforcement into a warning someone can
dismiss, and never moves enforcement into the interface alone.

0078 §6 is read with this decision: "two adults, guardians, and membership-based access" are the
defaults a module enforces, and the church's settings decide the rule in force. What does not change
is that the module enforces it, that access to a conversation comes only from visible membership,
and that Core's protection levels decide who may see records.

### 2. Lowering takes two people; raising takes one

Every safeguarding setting is declared with its protective default and with which direction lowers
it. The contract for that declaration is left to the implementation, through Core's module contracts.

- **Lowering a protection** takes two people. One person,
  who holds the authority to manage safeguarding settings, requests the exact change. A second,
  different person approves it before it takes effect. The approval is bound to that change, fresh,
  time-limited, and verified again when the change is applied. The approver is never the
  requester's spouse or a member of the requester's household, so that one household, or one person
  holding a family member's phone, cannot act as both people. Both are verified, different people:
  an unverified Account, or a second Account of the same person, never counts as the second person
  (DESIGN §20A.3). Who the second person may be is still open. 0162, task 21a's decision, does not list this
  among governance's protected changes (0162 §2), so a later decision either adds it there, where two
  keyholders agree (0162 §4), or keeps it with authorization (0162 §3a) (DESIGN §27).
- **Until that is decided and built, nothing can be lowered.** Every setting stays at its
  default. Nothing in this ADR allows one person to lower a protection in the meantime.
- **Raising a protection** takes one person with that authority, and takes effect at once.
- **A lowering may have an end time**, set when it is requested and approved. At that time the
  authorization stops counting, whatever else is happening: enforcement returns to the protective
  rule, or, where a module cannot apply that rule, the operation the lowering allowed is refused.
  Nothing extends a lowering past its approved end, an audit outage included. Restoring it sooner is
  a raise.

### 3. No change is silent

- Every request, approval, refusal, change, expiry, and restoration is a security audit record under
  0080.
- **A lowering never happens unrecorded.** If the record of a request, an approval, or a lowering
  taking effect cannot be written, that step is refused.
- **A return to protection never waits for the record.** A raise, and the end of a lowering at its
  approved time, take effect even when the audit cannot be written. Their records are written as soon
  as they can be, dated when the change happened, as 0078 §5a dates an expiry it notices later.
- A lowering is announced when it is requested and again when it takes effect, to the church's
  safeguarding team and its governance keyholders.
- Settings → Safeguarding shows every change on a timeline: what changed, who requested it, who
  approved it, and when. Restoring a protection never removes the record that it was lowered.
- The church's privacy policy describes its settings as they currently are (DESIGN §20A.11).

### 4. What is not a setting

No church setting reaches:

- **Chat's end-to-end encryption**, with no hidden readers, administrative recovery, or emergency
  reading (0081 §11);
- **the encryption of safeguarding information** (0081 §5: no exception exists);
- **0078's access rules for safeguarding content**, including no emergency access, the recorded
  purpose, and the bounds on requested access;
- **the security audit** (0080);
- **Parent Call never appearing on an output that feeds the livestream** (DESIGN locked decision 83);
- **the binding of Accounts to the real people they claim to be** (DESIGN §20A.3): a church chooses
  its own verification procedure, but no setting makes an unverified Account verified, counts one
  person twice, starts a minor's messaging without the minor activating it in person, or gives a
  guardian a product feature that lets them act as the child;
- **an active contact restriction** that staff recorded (DESIGN §20A.4), which no setting, role,
  membership, or guardian authority overrides.

A configuration choice never manufactures a verified identity or sets aside an individual's active
contact restriction. Changing any of these needs its own decision.

## Consequences

- A church can run its safeguarding its own way, and the people it trusts with safeguarding can see
  every change and who made it.
- One person cannot lower a protection alone, even the lead of the safeguarding team or an
  administrator. Two people acting together can, visibly and on the record, as 0078 §5a accepts for
  its own two-person routes. The count is of verified, different people, not Accounts (DESIGN
  §20A.3), so a second Account of the same person never counts. No software can prove who is holding
  a device, so the announcements and the timeline still exist to make misuse visible.
- A church that lowers a rule is responsible for that choice. Ekklesia makes no legal determination.
- Implementation depends on the two-person approval of §2 being decided and built. Until then the
  defaults are fixed in practice, which is the safe state.
