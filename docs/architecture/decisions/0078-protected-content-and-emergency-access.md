# 0078: Protected content: classification, access requests, and emergency access

- Status: Accepted
- Amended by [0162](0162-governance-protects-the-church.md) (2026-12-30), once it is built: §1 and §11, contact details of adults are `personal`, and
  their history stays as long as before. §3, only somebody with the right to give a permission agrees that somebody gets it. §5, a key
  with user verification is a way of asking again. §10, two keyholders agree to a lower level.
- Amended by [0154](0154-privacy-is-a-property-of-the-platform.md) (2026-12-28), once it is built: §5, §5a and
  §6: somebody independent always agrees before `sensitive` or `safeguarding` information is opened, also in a
  church with one administrator.
- Amended by [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) (2026-12-28), once it is built:
  §9: every opening of protected information is recorded before it happens, and depends on that. §7a: live
  channels carry change notices only, at every protected level.
- Amended by [0169](0169-young-people-serve-by-name.md) (2026-12-30), once it is built: §1 and §11: the name,
  team, duty and time of a young person who serves are `personal`, like an adult's. What says that they are young
  stays `sensitive`.
- Date: 2026-11-10
- Builds on:
  - [0074](0074-account-and-person-boundary.md)
  - [0076](0076-roles-grants-and-effective-authorization.md): sources, scopes, `implies`, and the
    granting, revoking, and editing rules
  - [0077](0077-administrative-authority-without-a-permanent-owner.md): administration is not content
    access, module-access delegation, recovery, and the cutover
- Constrains:
  - [0031](0031-direct-object-delivery.md): read URLs for protected objects
  - [0032](0032-native-module-realtime-transport.md): protected realtime channels
  - [0036](0036-managed-device-identity-and-pairing.md) and
    [0065](0065-display-setup-phone-forms-and-drawer-scroll-lock.md): device permissions
- Leaves to later decisions:
  - the security audit store (A7, issue #148);
  - encryption, key ownership, deletion, retention, and legal hold (A8, #149);
  - the minor-messaging policy engine and end-to-end encryption design (Stage 8).
- Implementation: **not started.** The sequence is at the end.

> **Update — see [ADR 0080](0080-security-audit.md).** §9's requirements are met by the unified
> security audit: service and decision records that fail closed, a sealed chain with signed
> checkpoints, and redaction for readers without full access.

> **Update — see [ADR 0081](0081-encryption-keys-deletion-and-retention.md).** §7a: a `sensitive`
> bucket encrypted by the platform uses controlled delivery only. §8's platform-held keys,
> crypto-shredding, and legal hold are designed there, and its end-to-end boundary is restated
> without change. §1's four levels are unchanged. ADR 0081 adds a separate field-level data
> classification, including `personal`, which decides encryption.

> **Update — manifest version 10's contract.** §1's `protection` on permissions, its baseline and
> upward-`implies` rules, the protected display-permission rule (§7), bucket `protection` (§7a), and
> the purpose value are defined in `@ekklesia/contracts` (Stage 2 implementation plan, task 3). Core
> does not load version 10 yet.

> **Update — Core reads manifest version 10.** Implementation step 1's runtime part is in place
> (Stage 2 implementation plan, task 5). Core's permissions are classified `internal`. A manifest 8
> or 9 permission is reported as unclassified, and a declared display permission as an
> "unclassified display permission". Discovery refuses a protected level on any permission, bucket,
> or audit action while the owner bypass exists, and in production until encryption is activated.

> **Update — see [ADR 0083](0083-two-phase-key-destruction-and-rules-before-activation.md).** In
> production, protected levels become usable from the cutover **and** encryption's activation, not the
> cutover alone (§2).

> **Update — see [ADR 0119](0119-church-configured-safeguarding-rules.md).** §6: the structural
> rules a module enforces (two adults, guardians, membership-based access) are the church's
> settings, starting at those defaults. Lowering one takes two people. The module still enforces the
> rule in force, and the rest of §6 is unchanged.

## Context

Roadmap §6 requires protection tiers (public, normal internal, sensitive, highly
sensitive/safeguarding), and that "running the installation must not automatically mean an owner can
read protected ministry content". PRINCIPLES.md §17 makes the same commitment: "System ownership must
not imply unrestricted access to protected ministry content … Chat must preserve end-to-end
encryption without hidden readers." DESIGN.md §18.4 requires structural, not advisory, safeguards for
minors.

ADRs 0074–0077 built the pieces this needs:

- **Roles, scopes, and sources** (ADR 0076): one evaluator, no deny rules, delegable-authority checks,
  and dormant and pending-review permissions.
- **Administration without ownership** (ADR 0077): administrators hold Core permissions only. They may
  grant **classified, non-protected** module permissions deliberately, under module-access
  delegation. Unclassified and protected permissions were left for this decision, along with the
  cutover's carry-over rule.

**What still contradicts the separation, or would let protected content escape it:**

| Today | Why it matters for protected content |
| --- | --- |
| The platform-owner bypass (`core/src/authorization/evaluator.ts`) | Until ADR 0077's cutover it satisfies **every** restricted permission, so it would satisfy a protected one too. |
| Device permissions (ADR 0036, 0065) | They have no notion of protection. A screen in a foyer could be granted any module's display permission. |
| Direct object URLs (ADR 0031) | Anyone holding a URL can read that one object until it expires, 15 minutes by default, regardless of later revocation. |
| Module configuration (ADR 0029) | Readable by anyone holding `core.modules.configuration.manage`, which is operational administration. |
| Realtime channels (ADR 0032) | A connection re-authorizes only when it reconnects, at most every 5 minutes. |
| The shared database role (`security.md`) | Every installed module, and every operator with `DATABASE_URL`, can read every table. |

The last row is a hard limit, not a defect. Everything in this ADR is enforced by the platform's own
APIs, for cooperating modules and for people using the product. It is **not** isolation from a
malicious installed module, or from someone with unrestricted database access. Section 8 says
exactly what that means.

## Decision

### 1. Four protection levels

Every permission carries one **protection level**:

| Level | Meaning | Typical examples |
| --- | --- | --- |
| `public` | Meant to be seen by anyone, including people who are not signed in | Published announcements, the public calendar, sermon audio |
| `internal` | Ordinary church operations, seen by the people doing the work | Signage timelines, rosters, room bookings, volunteer schedules, the member directory's basic fields |
| `sensitive` | Confidential personal or financial information that a role legitimately needs but most people must not see | Contact details beyond the directory, giving records, pastoral **notes**, HR and staff records, check-in medical and allergy notes, data about minors that is not safeguarding |
| `safeguarding` | Highly sensitive information about harm, risk, or confidential care, where wrongful access itself causes harm | Abuse and safeguarding reports, case files, confidential care and counselling records, minors' protection plans, disclosures |

`sensitive` and `safeguarding` are **protected**. The roadmap's "highly sensitive" is
`safeguarding`, and "confidential" is `sensitive`. There is deliberately no fifth level: small churches
need a choice a volunteer can make correctly. A module that needs finer distinctions uses
**separate permissions**, not more levels.

**Rules tied to the level, validated at manifest time:**

- A protected permission must have the baseline `restricted` (ADR 0013). `public` and `internal` may
  have any baseline their meaning allows.
- **`implies` may point only to a permission of the same or a lower level** (ADR 0076, §2).
  - `pastoral.notes.edit` (sensitive) may imply `pastoral.notes.view` (sensitive), or
    `people.directory.view` (internal).
  - `signage.timelines.manage` (internal) may **not** imply anything sensitive.
  - Holding a less-protected permission can therefore never yield a more-protected one. A cycle or an
    upward implication fails validation.
- **A permission must be at least as protected as anything returned under it.** A route, channel,
  or delivery may not expose content above its permission's level. Modules split permissions by the
  highest level they expose, and assemble mixed responses with in-handler checks (§7a).
- **The level belongs to the permission, not to the scope.** A scope narrows *where* a permission
  applies. It never changes *how protected* it is. Content that is more protected than its
  neighbours, such as one confidential note in an otherwise internal record, needs its own permission.

**How modules declare it.** Manifest version 10 (ADRs 0075 and 0076) adds a **required**
`protection` field to every module permission declaration.

- A version 10 manifest without it fails validation, so every new or updated module classifies.
- Core's own permissions are classified by Core. Its operational and administrative permissions are
  `internal`. `core.accounts.display-names.read` (ADR 0075) is `internal`.
- "Administrative" (ADR 0077) is a separate marker, not a level.

**Missing or uncertain classification defaults to protection.** A permission from a manifest 8 or 9
module has no level. It is **unclassified**, and is treated as `sensitive` everywhere Core would
otherwise **widen** access:

- module-access delegation (already excluded by ADR 0077);
- the owner carry-over at the cutover (§11);
- the access-request and emergency procedures (§§4–5), which apply as for `sensitive`.

**One explicit, visible exception:** a manifest 8 or 9 module's **declared display permission** keeps
today's pairing behaviour (§7). Such a permission was declared by its module specifically for screens,
and refusing it would break existing installations' displays, or force a release of every legacy
display module. Diagnostics list it as "unclassified display permission".

Existing explicit grants of an unclassified permission keep working, because they were made by
people who held it. **Nothing already granted is withdrawn by being unclassified.**

### 2. Administration is not content access, and nothing makes it so

This keeps ADR 0077's separation, made exhaustive for protected permissions.

- **No administrative permission, role template, or recovery yields a protected permission.** The
  Administrator template contains Core permissions only (ADR 0077), and Core never marks a protected
  permission administrative.
- **Module-access delegation never applies** to `sensitive`, `safeguarding`, or unclassified
  permissions (ADR 0077, §4), and therefore never to a closure containing one.
- **Granting protected access needs someone who holds it.** ADR 0076's delegable-authority rule
  applies unchanged:
  - the delegator holds the permission, and its closure, at a covering scope, from delegable sources
    lasting at least as long;
  - in addition, for `safeguarding`, the delegator records a **purpose** (§6).

  The only other ways in are an approved access request (§4), emergency access for `sensitive` (§5),
  and custodian appointment (§6). Each is narrower, audited, and announced.
- **Indirect routes are closed by the rules already in force:**
  - **Role edits.** Expanding a role is a grant to every holder (ADR 0076, §6). The editor must hold
    the added protected permission unscoped and without expiry. An administrator who does not hold it
    cannot add it.
  - **Dependencies.** No implication can point upward (§1). An upgrade that adds an `implies`, or
    lowers a level, is held for review (§10).
  - **Scope changes.** A role's scope type cannot change while it is assigned (ADR 0076). A scope
    never changes a level.
  - **Delegated administration.** A delegated access manager grants only what they hold (ADR 0076),
    and protected access is never delegable from an access-request, emergency, recovery, or
    relationship source (§4).
  - **Module configuration.** Configuration values are operational data readable by configuration
    administrators (ADR 0029). **A module must never store protected content in configuration**, and
    module review and the module CI harness check for configuration keys typed or named for content.
- **Revoking protected access never requires holding it** (ADR 0076). An access administrator can
  remove someone's safeguarding access without being able to read it.
- **The owner bypass is incompatible with protected levels.** Until ADR 0077's cutover removes it,
  module discovery **refuses** any permission declared `sensitive` or `safeguarding`, so no protected
  permission can exist while an owner could satisfy it. Classification as `public` or `internal` may
  ship earlier. Protected levels become usable from the cutover release onward.

### 3. Who is an eligible approver, or a custodian

A **custodian** of permission P at scope S is an Account that:

1. is active, meaning not deleted and not deactivated;
2. holds P, **and every permission in P's `implies` closure**, at a scope covering S (ADR 0076's
   coverage, including module-confirmed containment);
3. holds them through **ordinary sources only**:
   - role assignments and explicit direct grants count;
   - **access-request, emergency, recovery, and relationship sources do not**;
   - dormant, revoked, and expired sources do not.

Being a custodian is computed at the moment of the question, like "active administrator" (ADR 0077).
**Being unreachable does not stop someone being a custodian.** Core has no inactivity heuristic.

**An eligible approver** for a request by Account R is any custodian of P at a scope covering the
request, **other than R**. Their source must last at least until the access requested would end. For
`safeguarding`, the approver must also hold P through a source that **records a purpose** (§6).

**Having many Accounts does not mean having approvers.** Eligibility is computed from who holds P,
never from the size of the church. A church of 300 members may have exactly one safeguarding
custodian, or none.

### 4. Access requests: the ordinary path into protected content

Anyone signed in may ask for protected access they lack. Modules offer the request from their own
"you don't have access" state, through a Core contract, and Core runs the flow.

**A request records:**

- the requesting Account;
- the permission;
- the **scope**: required whenever the permission accepts scopes, and as narrow as the module can
  name, preferably a single resource's scope;
- a **reason**, mandatory free text, shown to approvers and kept in the audit;
- a **duration**:
  - `sensitive`: default 7 days, maximum 30;
  - `safeguarding`: default 24 hours, maximum 7 days.

**What the requester sees:** the eligible approvers, by display name (ADR 0075, resolved for the
requester), or "no one can approve this; see emergency access" (§5) or "custodian appointment" (§6).

**Approval:**

- **Any one** eligible approver may approve, deny, or narrow the request: a shorter duration, or a
  narrower scope. Approval is **independent by construction**, because the requester is never an
  eligible approver.
- For `safeguarding`, the approver also records the **purpose** under which access is given.
- Approval creates **one direct grant** with `source_kind: access-request`:
  - exactly the approved permission (with its closure, all at the same or a lower level), scope, and
    expiry;
  - never a role assignment;
  - never renewable. Extending it is a new request;
  - **never delegable.** It cannot satisfy ADR 0076's granting test, cannot make its holder an
    approver or a custodian, and cannot be used to expand a role.
- **No loops.** Access obtained through a request never counts towards approving anything (§3). A
  chain of mutual approvals is impossible, because every approver needs an ordinary source.
- **Concurrency.** Approve, deny, cancel, and revoke on one request are serialized by a lock on the
  request (ADR 0019's pattern). The first decision wins. A concurrent approval after a cancellation
  or denial affects nothing, and produces exactly one audit outcome.

**Lifecycle:**

- A **pending** request expires after 72 hours. The requester may cancel it at any time.
- Approved access ends at its expiry, which is never silent: the holder is told 24 hours before, or at
  the halfway point for short grants.
- It can be **revoked** at any time by the requester, the approver, any custodian of P, or an access
  administrator under ADR 0076's revoking rule. Revocation takes effect at the next authorization
  check (§7 covers the exceptions).

**When approvers exist but don't answer**, the request waits and expires. Every eligible approver is
notified when it is made, and again at the halfway point. The emergency procedure is **not**
available while any custodian exists (§5).

**When no eligible approver exists**, nobody can approve. The requester is pointed to §5 (for
`sensitive`, if they qualify and no custodian exists, §5a) or §6.

### 5. Emergency access: protected `sensitive` content with nobody to approve

**For a one-administrator church**, or any church whose only custodian has left, emergency access lets
an **active administrator** (ADR 0077) reach `sensitive` content, one permission and one scope at a
time, under strict controls. **It is never available for `safeguarding`** (§6).

**It is available only when no custodian of that permission exists at a scope covering the request**
(§3), other than the person invoking it, **and** that person is not responsible for an open
custodianship gap on it (§5a). A custodian who exists but cannot be reached does not count as none
(see the risk assessment below).

**Safeguards, all enforced by the server:**

| Control | Default |
| --- | --- |
| Step-up authentication | The password is re-entered in the same request, and the session must be fresh, created within the last 10 minutes. Once MFA exists, a second factor is required. A session from before an ADR 0077 recovery never qualifies. |
| Justification | Mandatory, at least 20 characters. Kept in the audit, and shown to reviewers. |
| Acknowledgement | An explicit statement, in the in-product confirmation (ADR 0059), that this is elevated, recorded, and reviewed access. |
| Narrowest scope | Exactly one permission, with its closure. A single scope is required if the permission accepts scopes. Unscoped is allowed only for a permission that accepts none. |
| Duration | **2 hours** by default, **4 hours** at most. It never renews: another emergency means another invocation, with a new justification. |
| Visibility | A persistent "emergency access active" indicator for the holder, with a countdown and a "stop now" button that revokes it immediately. |
| Revocation | Immediate, by the holder, any other active administrator, or any custodian who appears later. |
| Notification | At invocation, every active administrator and every custodian of that permission, if any appear later, is notified by email and a banner. |
| Review | The event stays **unreviewed** until a reviewer acknowledges it. A reviewer is a custodian of that permission, or another active administrator, but **never the person who used it**. Until then, every administrator sees it in Settings. If no reviewer exists, it waits, visibly, for the first one. |
| Audit | Every invocation, use, revocation, expiry, and review is recorded (§9). **If the audit record cannot be written, emergency access is refused.** |

**What emergency access is not:**

- A source with `source_kind: emergency` is **never delegable**. It cannot grant, approve, appoint, or
  expand a role.
- It never satisfies ADR 0076's granting or editing tests, so it cannot be turned into a permanent role
  or a grant for anyone.
- It is not a general administrator override: it opens one permission at one scope. It never applies
  to `safeguarding`, to dormant permissions (ADR 0076, §11), or to anything the platform cannot
  technically read (§8).
- It cannot be invoked **from** recovery authority during a contested recovery (ADR 0077).

**No approver exists vs an approver is unreachable.** These carry different risks:

- **No approver exists.** The content is genuinely ownerless: someone left, or the church has one
  person. Refusing access could stall legitimate work. The risk is one person reading confidential
  information unchecked, and the controls above bound it: narrow, short, step-up, justified, visible,
  and reviewed later. The risk is **acceptable** for `sensitive` and **not** for `safeguarding`.
- **An approver exists but is unreachable.** Emergency access would let anyone holding administration
  bypass the people the church chose to hold that information, simply by asserting urgency. That is
  exactly the separation this stage exists to create. So, by default, emergency access is
  **unavailable** while any custodian exists. The request waits, and is re-notified. The maintainers
  approved this as the default; no contested variant exists.

### 5a. Losing the last custodian is a recovery state, not an opening

Without this section, an administrator with access-management authority could revoke the last
custodian of a `sensitive` permission, then invoke emergency access because "nobody can approve". A
**manufactured** gap must not be an entrance.

**Emergency availability is judged on custodians, not on approver durations.** §5's condition is: no
custodian of P at a scope covering S exists other than the invoker (§3). A custodian counts however
soon their own access ends. Otherwise, asking for a long duration could exclude a custodian whose
access expires sooner.

**A custodianship gap is recorded, never inferred later.**

- Any change that leaves a protected permission P with **no custodian at some scope** where it had
  one opens a **custodianship gap** for (P, that scope).
- The gap is written in the same transaction as the change, with an audit entry.
- Every change that can remove a custodian counts:
  - revoking an assignment or grant;
  - shortening or setting an expiry;
  - narrowing or archiving a role (removing P, or something P needs in its closure);
  - re-assigning at a narrower scope (assignment scopes cannot change in place, so this is a revoke
    plus a new assignment);
  - deactivating or deleting the custodian's Account;
  - the custodian giving up their own access.
- A server-enforced acknowledgement, `acknowledgeCustodianshipGap`, is required for any change that
  would open a gap. ADR 0077's last-administrator warning works the same way. The confirmation says
  what follows: "Afterwards nobody can approve access to *X*. You will not be able to use emergency
  access for it yourself. Recovering it will need *…*".
- **Expiry** is noticed when it is evaluated, with no operation to hang it on. The first evaluation,
  or a periodic sweep, that finds P custodian-less where an unexpired source existed before records
  the gap, dated at the moment the source expired.

**Who is responsible: decided by cause, never by elapsed time.**

- **Every change that can end a custodian's custodianship records who made it, when it is made.**
  That means each change listed above:
  - the revoker;
  - the person who **sets or shortens an expiry**, recorded when they set it, however far ahead the
    expiry lies, including an expiry set when the assignment or grant was created;
  - the role editor;
  - the person who deactivates or deletes the custodian's Account;
  - the person who re-assigns at a narrower scope.
- **When a custodian of P at a scope stops counting**, the loss is added to that (P, scope)'s
  **custodian-loss record**, with its causing Account. For a lapsed expiry, the causing Account is
  whoever last set that expiry.
- **When the last custodian goes**, the gap's **responsible** Accounts are the causing Accounts of
  **every loss recorded since custodianship of (P, scope) was last established**: since it first had
  a custodian, or since its previous gap was resolved.
  - There is no cutoff. Removing one custodian months ago and the last one today makes both actors
    responsible.
  - So does scheduling the final custodian's expiry a year ahead.
- **Responsibility lasts until the gap is resolved.** Time never clears it. A responsible Account
  cannot wait out a window and then take the immediate route.
- **A loss caused only by the custodian themselves** (giving up their own access, or deleting their
  own Account) makes nobody else responsible.

Over-inclusion is the deliberate failure mode. An administrator who legitimately removed one of
three custodians long ago is also responsible if the other two later leave. That costs them only the
emergency shortcut: other administrators keep it, and the appointment route stays open to them too.

**While the gap is open:**

| Who | Emergency access to (P, S) | Custodian appointment for P |
| --- | --- | --- |
| **An Account responsible for the gap** | **Refused** | May start one, never approve one. When the start is approved by another administrator, it proceeds normally. **With no other administrator**, it proceeds only after the announced waiting period (`sensitive`: 72 hours; `safeguarding`: host-verified plus 72 hours, §6). |
| **Any other active administrator** | Available under §5, unchanged | Under §6, unchanged. They may approve an appointment started by a responsible Account. |

- The gap is announced to every active administrator, and to every custodian of P at other scopes,
  when it opens.
- It is **resolved** only when a custodian exists again, through an appointment that takes effect or
  an ordinary grant by someone who holds P elsewhere. Resolution is audited.
- A gap never closes by being forgotten. Open gaps are listed in Settings and in `pnpm doctor`.

**Why this keeps a one-person church recoverable without a second approver that doesn't exist:**

- **If the gap was not caused by the one administrator** (the custodian left, deleted their own
  account, or an old expiry lapsed), that administrator uses emergency access immediately, under §5.
- **If the one administrator caused it**, for example by correctly revoking a departing pastor, they
  recover through an **appointment**: of themselves or of a successor, after the announced 72-hour
  wait (plus host verification for `safeguarding`). They lose only the *instant* route.
  - A single person who wants to read confidential notes cannot shorten that to two minutes by
    revoking the custodian first, or by scheduling the custodian's expiry in advance and waiting.
  - A genuine succession costs three days, all of it on the record.

**What it cannot prevent.** Two administrators acting together, one revoking and the other invoking,
are two people. Their actions are audited, notified, and reviewed, and that is the separation two
people provide. One person holding two administrator Accounts defeats any count of people. That is an
identity problem, outside what authorization can solve, and the reviews and notifications exist to
make it visible.

### 6. Safeguarding: stricter, and never weaker in a small church

On top of everything for `sensitive`, `safeguarding` adds:

- **Purpose binding.** Every assignment, grant, or approved request yielding a `safeguarding`
  permission records a **purpose**: free text, required, and audited. Modules may offer a fixed list,
  such as "designated safeguarding lead", "case worker for case X", or "statutory referral". The
  purpose is shown in explanations and access reviews. It does not change the decision, so it never
  becomes a hidden rule.
- **A scope where one exists.** A request for a `safeguarding` permission that accepts scopes must
  name one. Unscoped `safeguarding` access comes only from a deliberately assigned role, such as a
  safeguarding lead, never from a request.
- **No emergency access.** §5 never applies. A church with one administrator gets no shortcut into
  safeguarding records, because "only one person was available" is exactly the situation in which
  safeguarding exists to require a second.
- **Custodian appointment when nobody holds it.** When a protected permission has **no custodian at
  all**, an administrator may start an **appointment** of a named Account as custodian. That creates
  an ordinary, permanent assignment of a role containing that permission, with a purpose recorded for
  `safeguarding`. Appointment is the only way protected access reaches someone who does not hold it,
  without an existing holder approving:

| Situation | `sensitive` | `safeguarding` |
| --- | --- | --- |
| Another active administrator exists | Another administrator approves it, independently. The appointing administrator cannot approve their own appointment. | The same, **plus** a 72-hour waiting period, announced to all administrators, which any of them can cancel |
| Only one active administrator exists | The appointment takes effect after a **72-hour waiting period**, announced in Settings and by email, with a justification and step-up authentication | **It cannot be completed in the app.** It needs the **host-verified** procedure of ADR 0077, §6: a shell on the host, the installation identifier, a reason, and the recovery code where one exists. It is then followed by the 72-hour waiting period. |

- The appointee need not be the appointing administrator. An administrator may appoint themselves
  only in the one-administrator case, and only through the path above.
- Every appointment is audited. The banner stays until a later custodian or administrator reviews it.
- **Appointment never decrypts anything.** It grants a permission. Whether the content can be read
  depends on keys (§8).
- **Safeguarding never relies on a single platform permission alone.** Modules that hold
  safeguarding content (People's protected fields, Check-In, Groups and Chat, Forms) **must** enforce
  their structural rules: two adults, guardians, and membership-based access (DESIGN.md §18.4).
  Core's levels decide who may *see* records. They do not replace a module's rules about who may
  *take part*.

### 7. Where protected content could leak around a permission, and the rule for each

| Channel | Rule |
| --- | --- |
| **Devices and displays** (ADR 0036, 0065) | A device may hold only `public` or `internal` permissions. A version 10 manifest may not declare a protected display permission, and pairing refuses one. The single exception is a manifest 8 or 9 module's declared display permission, which keeps today's behaviour (§1) and is listed in diagnostics. Signage displays are unaffected. |
| **Objects in storage** (ADR 0030, 0031) | By the bucket's declared level: `sensitive` uses per-request URLs at the 1-minute minimum lifetime, reusable until they expire and not revocable, or controlled delivery. `safeguarding` uses controlled delivery only. **§7a.** |
| **Realtime** (ADR 0032) | `sensitive` channels close on any authorization change. `safeguarding` channels re-authorize **before every delivery**, failing closed. **§7a.** |
| **Module configuration** (ADR 0029) | It never holds protected content (§2). |
| **Event payloads** (ADR 0075) | Identifiers only, already. Nothing protected. |
| **Explanations** (ADR 0076, §8) | Show sources, levels, and purposes. Never content, and never a scope label the viewer may not see. |
| **Logs and diagnostics** | Never protected content, as already required for every log. Justifications and purposes live in the audit store, not in logs. |

### 7a. Revocation and protected delivery

**What revocation reaches, and when.** Authorization is evaluated per request with no caching
(ADR 0076), so an ordinary HTTP request is refused from the **next** request after a revocation,
expiry, role edit, deactivation, or level change. Two delivery paths hold an authorization across
time, and each gets an explicit rule.

**Authorization epochs.** Core keeps an **authorization epoch** per Account: a counter in the
database. It is incremented in the **same transaction** as any change that could reduce what that
Account may do:

- revoking a source, or changing its expiry;
- a role edit or archive (every holder's epoch);
- deactivating or deleting the Account;
- a raised protection level or a suspension (§10; every holder of that permission);
- stopping or revoking emergency access.

Each increment is also announced to every API process (PostgreSQL `NOTIFY`). The notification is for
speed only. Correctness comes from the checks below, which read the epoch from the database whenever
it matters.

**Realtime subscriptions** (ADR 0032):

| Channel protected by | Before each delivery | Also |
| --- | --- | --- |
| `public` / `internal` | Nothing extra: today's behaviour, with re-authorization at the 5-minute reconnection | Signage and other existing channels are unchanged |
| `sensitive` | The subscription holds the epoch it was authorized under. A changed epoch, whether learnt by notification or by a read at least every 10 seconds, **closes the stream before the next delivery**. The client reconnects, and the reconnection is a fresh authorization. | The stream is closed at the **earliest expiry** among the sources that authorized it. The maximum connection age is 60 seconds. |
| `safeguarding` | **The decision is evaluated again, against the database, before every single delivery.** Nothing cached, no epoch shortcut. If the evaluation fails, errors, or times out, the stream is **closed, not delivered to** (fail closed). | Also closed on any epoch notification and at the earliest source expiry. Payloads carry identifiers and change notices only. The content itself is fetched by an authorized request. |

The cost of evaluating per delivery is acceptable because safeguarding channels are few and quiet.
Making it a design rule rather than an optimisation is what lets a revocation stop the very next
delivery, not merely the next minute's.

**Objects in storage** (ADR 0030, 0031). A signed (S3-compatible presigned) read URL is a **bearer
credential**:

- It is **reusable**, not single-use. Any number of requests, from anyone who holds it, succeed until
  it expires (1 minute to 6 hours), because presigning has no use counter.
- **Nothing can revoke an already-issued URL earlier.** Revoking the person's access changes nothing
  for a URL they, or anyone they passed it to, already hold.
- "Minted per request" below means each authorized viewer receives their own URL, minted after their
  own authorization. It does **not** mean the URL can be used only once.

ADR 0031 says so, and this ADR claims nothing more. So, by the bucket's protection level:

| Bucket level | Delivery | Revocation reaches |
| --- | --- | --- |
| `public`, `internal` | Signed URLs as today (ADR 0031: default 15 minutes) | URL expiry. **Signage, its displays, and public media are unchanged.** |
| `sensitive` | **Either** a signed URL minted per request, after authorization, at the **1-minute minimum lifetime**, never shared, cached, logged, or placed in payloads, **or** controlled delivery (below). Modules must use controlled delivery for anything needing prompt revocation or single use, such as documents, recordings, and exports. | **Signed URL: not until it expires.** For up to 1 minute after minting, plus the clock-skew allowance, any holder can still read the object, repeatedly. The module's documentation states this. **Controlled delivery:** on the next request. |
| `safeguarding` | **Controlled delivery only.** Core **refuses** to mint a signed URL for a `safeguarding` bucket. | On the next request |

**Controlled delivery** is the module serving the object's bytes through **its own authorized route**:

- The route is gated by the protecting permission, plus in-handler checks for the resource
  (ADR 0076).
- The handler streams the object with the existing storage facade, `bucket.get(key)`, which returns a
  stream body. No new storage capability is needed.
- Every response carries `Cache-Control: no-store, private`, so neither a browser nor an intermediary
  keeps a copy.
- Every request, including every HTTP `Range` request a media player makes, is authorized afresh.
- **One-time redemption, for clients that cannot send the session.** Some clients cannot present
  the session cookie to the module's route: a download link opened in another context, a native
  player, or a split API origin (ADR 0045). The route may then accept a **redemption token** instead
  of a signed URL.
  - The token is generated by Core: 32 random bytes, stored only as a hash.
  - It is bound to one Account, one bucket, and one object key, and expires within 1 minute.
  - It is **consumed atomically on its first redemption.** Of any concurrent presentations, exactly
    one succeeds, and a later presentation is refused.
  - Redemption **re-evaluates the Account's authorization** before streaming, so a revocation after
    the token was issued still refuses it.
  - It is for one-shot downloads. Media that needs repeated `Range` requests uses the session-based
    route instead, because a single-use token cannot serve a seek.
- **Its limit:** a response already being streamed when access is revoked finishes, and bytes
  already delivered to a device cannot be recalled. Screenshots, downloads, and open tabs are outside
  any server's reach. Revocation stops **further** deliveries, and the documentation says exactly
  that.

**Buckets declare a level.** Manifest version 10 adds a required `protection` to each storage bucket
declaration. This is the same field as on permissions, and it means the highest level of content that
bucket may hold.

- A manifest 8 or 9 bucket is unclassified and keeps today's behaviour. That keeps Signage, which
  stores only `internal` images, unchanged.
- Once classified, Core enforces the rules above **structurally**:
  - Minting a URL for a `safeguarding` bucket is refused.
  - Minting one for a `sensitive` bucket is allowed **only** inside a request authorized by a
    permission at the bucket's level or higher.
  - A handler authorized only by an `internal` permission cannot mint a URL into a `sensitive` bucket.

**One endpoint never exposes content above its permission's level.** Core cannot see content, so
this is a module obligation with structural support:

- **Every route, channel, and delivery is protected by a permission at least as high as the most
  protected content it can return.** A module separates permissions by the highest level of content
  they expose. `people.directory.view` (`internal`) and `people.contacts.view` (`sensitive`) are
  different permissions, not one permission with a "show more" flag.
- **A mixed response** (a directory entry that may include a phone number) is assembled by checking
  the **higher** permission in the handler (`authorization.check`, ADR 0076) before including the
  higher-level fields. Without it, those fields are left out. There is no response that is merely
  "mostly internal".
- A module's realtime channel must not publish content above its channel permission's level.
- Its storage buckets are split by level, and the minting guard above enforces the split for objects.
- The module CI harness (ADR 0047) gains checks:
  - a route gated by a lower-level permission that reads from a higher-level bucket without an
    in-handler check of a higher permission;
  - a channel whose declared permission is lower than the bucket or level its handler publishes from.

  These are review aids, not proofs. A trusted module can still disregard them (§8).

### 8. Cryptographic and trust boundaries

**End-to-end encrypted content** (Stage 8 Chat, and any future end-to-end feature):

- The platform does not hold the keys, and **no** platform permission, role, administrator, recovery,
  approval, emergency access, or appointment yields them.
- Nothing in Ekklesia adds a member, a device, or a "compliance" key to an encrypted conversation
  without that conversation's own visible membership change, under its own safeguarding rules (MLS
  membership is visible to its members).
- There is **no hidden participant**. That is a design invariant, not a configuration.
- Reporting relies on participants: a member forwards or reports what they can already read.
- Recovering one's own history is the user's device-and-key recovery (Stage 8). It is never an
  administrator's action.

**Content encrypted under platform-held keys** (A8) is readable through these procedures **only if**
A8's design for that class of data gives the platform the key:

- Data that has been crypto-shredded is gone, and no procedure here pretends otherwise.
- Data under legal hold follows A8.
- Emergency access and appointment state, in their confirmation, when the content they would open is
  not technically recoverable, and they refuse rather than grant a permission that cannot be used.

**Trusted in-process modules, and the shared database role.** These levels are enforced by Core's
authorization, by module route gates and in-handler checks (ADR 0076), and by Core's own administration
APIs. They **do not**:

- isolate protected tables from another installed module's code. Every module runs in the API process
  with the same PostgreSQL role, and can read any table;
- protect against an operator holding `DATABASE_URL`, a database administrator, or anyone with a
  backup;
- stop a module that disregards its own checks.

Protection against those threats comes from:

- choosing which modules to install, since installation is a trust decision (`security.md`);
- module review;
- operational control of the host and backups;
- **A8's field encryption with keys held outside the database**, for data whose exposure in a dump
  would be unacceptable.

`security.md` will state this alongside the existing trust-boundary section when the first protected
level ships. No user-facing text may describe protected levels as "encrypted" or "isolated" unless A8
actually makes them so.

### 9. Audit and accountability (requirements for A7)

**Events.** All of them record identifiers, levels, and timestamps only, never content.

| Area | Events |
| --- | --- |
| Requests | `request.create`, with reason, duration, and scope; `request.cancel`; `request.expire`; `request.approve`, with approver, effective duration and scope, and purpose for safeguarding; `request.deny` |
| Grants from requests | the grant's creation, its revocation (by whom), and its end at expiry |
| Emergency access | `emergency.invoke`, with justification and step-up method; `emergency.revoke`; `emergency.end`; `emergency.review`, with reviewer and outcome |
| Appointments | `appointment.start`, `appointment.approve`, `appointment.cancel`, `appointment.effective`, with mode (approval, waiting period, or host-verified) |
| Classification | `permission.protection.lowered` (pending review), `.accepted`, `.raised` |
| Custodianship gaps | `custodianship.gap.open`, with permission, scope, the change that caused it, and the **responsible** Accounts; `custodianship.gap.resolved`, with how it was resolved; a refused emergency attempt by a responsible Account |
| Delivery | A `safeguarding` realtime delivery refused, or a stream closed because re-authorization failed; a refused URL mint for a protected bucket |
| Use | `protected.access.use`, see below |

**Recording use.** Core records use at the authorization decision:

- **every** allowed decision on a `safeguarding` permission;
- every allowed decision on a `sensitive` permission whose matching source is an **access-request** or
  **emergency** source.

Ordinary `sensitive` use is not logged per request by Core, because a congregation's normal work would
flood the store. A module may log finer resource-level use itself, through A7's API.

**Durability, and when the audit cannot be written.** A7 must provide append-only, **tamper-evident**
storage for these events, at least for emergency, appointment, and safeguarding events.

- Creating a request grant, an emergency grant, or an appointment writes its audit record **in the same
  transaction**. If the record cannot be written, the operation fails.
- A `safeguarding` use, or an emergency or request-sourced use, whose use record cannot be written is
  **denied** (fail closed).
- Ordinary access never depends on the audit store.

**Reviewing without exposing content.**

- Reviewers see who, what permission, which scope (labelled only if they may see it), when, for how
  long, and why, as justification or purpose. They never see the content itself.
- Justifications are free text the user wrote. The interface warns: "Don't include case details here."
- Who may read these events is A7's decision. The recommended default is holders of a Core
  audit-reading permission, plus the custodians of the permission concerned.

**Notifications** go to administrators and custodians by email and in Settings. They carry the
permission's description and a scope label resolved for each recipient, and never the content or the
justification. Recipients follow the link to read those.

### 10. Classification changes are reviewed, and never silently widen access

This uses ADR 0076, §11's review, with the level as part of the approved declaration.

- **Raising a level**, for example internal to sensitive, applies **at once**:
  - sources created through module-access delegation are suspended (ADR 0077);
  - device grants of it are suspended;
  - ordinary sources stay, because their delegators held the permission;
  - grants from requests and emergency access are capped at the new level's maximum duration.
- **Lowering a level**, for example safeguarding to sensitive, or sensitive to internal, is
  **pending review**. The old, stricter level stays in force until accepted.
  - The accepting reviewer must hold `core.authorization.roles.manage` **and** be a custodian of the
    permission at the old level.
  - If no custodian exists, the lowering waits, visible in diagnostics.
- **An unclassified permission becoming classified** (a module adopting manifest version 10) is a
  lowering when the new level is `public` or `internal`. It is reviewed like any other lowering, but
  an **administrator** may accept it, because unclassified carried no custodian. It applies at once
  when the new level is `sensitive` or `safeguarding`.

### 11. Compatibility

- **Core permissions** become `internal`, with ADR 0077's administrative marker where it applies.
  Their behaviour is unchanged.
- **ADR 0076.** The levels add validation (upward `implies`, baselines) and source rules. They add no
  deny rules: evaluation is still the union of active sources, plus the new source kinds
  (`access-request`, `emergency`). The `purpose` field joins assignments and grants.
- **ADR 0077.**
  - "Protected" means `sensitive` and `safeguarding`. "Unclassified" means a manifest 8 or 9 module's
    permission.
  - **The carry-over at the cutover excludes protected *and* unclassified permissions.** Unclassified
    is treated as protected, as this decision promised.
  - Recovery authority never yields, approves, appoints, or invokes anything here while a recovery is
    contested. Even when uncontested, recovery yields administration only, never content.
- **Signage needs nothing for this decision.** Its six permissions stay unclassified, and its existing
  grants and paired displays keep working. Signage consumes none of the new contracts.
  - Signage is already expected to adopt manifest version 10 before ADR 0077's cutover, classifying
    every permission `internal`, so that administrators can grant it through module-access
    delegation. That is ADR 0077's requirement, not this one's.
  - Until then, new and existing Signage display pairings keep working, through the legacy
    display-permission exception (§1, §7). Once Signage classifies `signage.display.view` as
    `internal`, the ordinary device rule covers it with no change in behaviour.
- **Future modules.**
  - **People:** directory fields `internal`; contact details, household notes, and minors' details
    `sensitive`; protection plans `safeguarding`.
  - **Chat:** membership-based access plus end-to-end encryption (§8). Its moderation and reporting
    permissions are classified, and never yield message keys.
  - **Forms:** classified per form category, with separate permissions for sensitive forms such as
    pastoral requests.
  - **Media:** mostly `public` and `internal`.
  - **Check-In:** attendance `internal`; medical and allergy notes `sensitive`.
- **Manifest version 10** carries `protection` together with ADR 0075's and ADR 0076's declarations.
  Modules release independently, and classifying is their own release.

## Scenarios

**A one-person church.** Pastor Dana is the only administrator. People is installed. Dana holds a
"Pastor" role containing the `sensitive` permission `people.contacts.view` and the `safeguarding`
permission `people.protection-plans.view`, with the purpose "designated safeguarding lead".

- **Dana goes on sabbatical, and Kim, the secretary, needs a family's phone number.** Kim requests
  `people.contacts.view` at that household's scope for one day, with a reason. Dana is the only
  eligible approver, approves from a phone, and Kim gets a one-day grant.
- **The same need, while Dana is unreachable.** Dana is still an eligible approver, so Kim's request
  waits, and Kim has no emergency route. Kim is also not an administrator, so §5 would not apply even
  if no approver existed.
- **Dana leaves the church and deletes Dana's own account,** after the last-administrator warning
  (ADR 0077). The church's IT helper recovers administration for Kim (ADR 0077, uncontested).
  - Kim, now the only administrator, has **no** contact or protection-plan access.
  - For a family emergency, Kim uses **emergency access** to `people.contacts.view` at one household
    scope, for 2 hours, with a re-entered password and a justification. It ends on its own, and stays
    visible in Settings as "unreviewed".
  - For protection plans there is **no** emergency route. Kim starts an **appointment** of the new
    safeguarding lead, Lee. With one administrator, that needs the **host-verified** procedure, run by
    the IT helper, then a 72-hour announced wait.
  - Lee becomes custodian, with the purpose recorded, and reviews Kim's earlier emergency access.
- **Had Kim, already the only administrator, revoked a departing pastor's `people.contacts.view`
  role herself**, she would be responsible for that gap, so emergency access would be refused.
  - She appoints herself, or a successor, after the announced 72-hour wait, and the appointment is on
    the record.
  - The church is never stuck. It loses only the instant route.

**A church with several administrators.** Administrators Pat and Sam, safeguarding lead Jo, and
pastors Ana and Ben, who hold the sensitive pastoral permissions. Pat and Sam hold no protected
permissions.

- **Pat tries to add `people.protection-plans.view` to the "Staff" role.** It is refused: Pat does not
  hold it, unscoped and without expiry (ADR 0076, §6).
- **Pat grants it to themselves through module-access delegation.** Refused: it is `safeguarding`
  (ADR 0077, §4).
- **Pat tries emergency access to `pastoral.notes.view`.** Refused: Ana and Ben are eligible
  approvers.
- **Pat tries to manufacture an emergency.** Pat revokes Ana's and Ben's pastoral roles, which
  requires acknowledging the gap, and then invokes emergency access to `pastoral.notes.view`.
  - It is **refused**: Pat is responsible for the gap (§5a).
  - Sam was notified when the gap opened. Sam can restore Ana's role or start an appointment, and
    Pat cannot approve either.
- **Pat requests it, for one counselling case scope, for one day, with a reason.**
  - Ben approves, narrowing it to 12 hours.
  - Ana tries to revoke it at the same moment as Ben approves. The request's lock serializes the two,
    so exactly one outcome is recorded.
  - Pat's grant cannot be used to approve anyone else.
- **Jo leaves.** Another safeguarding custodian is needed. Sam starts an appointment of Mia. Pat
  approves it independently, and Pat cannot be the one who started it. The 72-hour wait runs, Ana
  could cancel, and Mia becomes custodian with the purpose recorded.

**No custodian remains for sensitive content.** A church's only treasurer, the sole holder of
`giving.records.view` (`sensitive`), dies.

- **Two administrators exist.**
  - Any administrator may use **emergency access** for a single scope, such as this month's batch,
    for urgent statutory reporting. The other administrator is notified, and is a reviewer.
  - For a permanent successor, one administrator starts an **appointment** of the new treasurer, and
    the other approves it.
- **If the giving records are encrypted under keys only the treasurer held** (an A8 choice for that
  data class), appointment and emergency access both say plainly that the content cannot be read,
  and grant nothing. Recovering it would depend on A8's key-recovery design, if A8 chose to provide
  one.

## Alternatives

- **Three levels** (public, internal, protected). Rejected: it collapses giving records and abuse
  reports into one rule, so either safeguarding is weakened or ordinary confidential work becomes
  impossible.
- **Six or more levels, or numeric scores.** Rejected: small churches classify by people they know,
  not by matrices. Finer distinctions are separate permissions.
- **Classifying content or resources rather than permissions.** Rejected: Core would need to
  understand module content, which ADR 0074 rules out. Permissions are where Core already decides.
- **Treating unclassified as `internal`.** Rejected: a module's silence would become access. Defaulting
  to protection costs only that legacy modules must classify before administrators can delegate them.
- **Break-glass for administrators over everything**, the usual enterprise pattern. Rejected: it is
  the owner bypass with paperwork. Emergency access here is one permission, one scope, `sensitive`
  only, only when no custodian exists, and never for whoever caused that (§5a).
- **Emergency access whenever approvers are unreachable.** Not adopted by default: it lets urgency
  override the church's chosen custodians. The maintainers confirmed that it is not available.
- **Emergency access for safeguarding, with stronger logging.** Rejected: logging records harm, it
  does not prevent it. Appointment, with a second administrator or host verification and a waiting
  period, is the safeguarding path.
- **Key escrow so that administrators can always recover encrypted content.** Rejected: it creates the
  hidden reader that PRINCIPLES.md §17 forbids. It belongs to A8 for platform-encrypted data classes
  only, and never to end-to-end encryption.
- **Requests that grant roles.** Rejected: a role is standing, broad, and delegable. A request should
  give exactly what was asked, for as long as approved.

## Decisions confirmed in review

The maintainers approved all three recommended defaults:

1. **No contested emergency access.** While a custodian exists, even one who cannot be reached,
   emergency access is unavailable.
2. **Appointing a safeguarding custodian in a one-administrator church** requires ADR 0077's
   host-verified procedure plus a 72-hour announced wait.
3. **Durations:**
   - requests: 7 days (maximum 30) for `sensitive`, 24 hours (maximum 7 days) for `safeguarding`;
   - pending requests: 72 hours;
   - emergency access: 2 hours (maximum 4);
   - appointment wait: 72 hours.

   A church may **shorten** any of these by policy. Nothing can lengthen them.

## Consequences

- The roadmap's protection tiers exist as a declaration every module makes. Core enforces them at every
  point where access is created, delegated, or carried, without knowing any module's content.
- Administrators manage systems and access, and see protected content only through a request someone
  approved, a narrow and reviewed emergency for `sensitive`, or an announced appointment.
- A one-administrator church stays operable for ordinary and `sensitive` work, and its safeguarding
  records stay behind a second factor of human or host verification.
- Losing the last custodian opens an audited gap, and whoever caused it cannot turn it into emergency
  access. A one-person church still recovers through an announced appointment.
- Revocation reaches `safeguarding` content before its next delivery: per-delivery realtime
  re-authorization, and controlled delivery with no bearer URLs. What is not guaranteed is stated, not
  hidden: `sensitive` signed URLs are reusable and unrevocable for their lifetime (1 minute at
  least), and bytes already delivered cannot be recalled.
- Protected levels cannot exist while the owner bypass does. They arrive with, or after, ADR 0077's
  cutover.
- Modules gain duties: classify every permission, never imply upward, keep protected content out of
  configuration, logs, payloads, and long-lived URLs, and keep their structural safeguarding rules.
- What application-level checks cannot do is stated plainly, and left to A8 and to operational trust.

## Implementation sequence (each its own pull request, none started)

All of this follows ADR 0076's slices. Steps 3 onwards follow ADR 0077's cutover.

1. **Contracts.**
   - `protection` (required in manifest version 10), validation of baselines and upward `implies`,
     the source kinds, and `purpose`. Core permissions become `internal`.
   - Discovery refuses protected levels while the owner bypass exists.
   - *Tests:* every level and baseline combination; an upward `implies` is rejected, directly and
     transitively; a manifest 8 or 9 permission is unclassified; a protected level is refused before
     the cutover.
2. **Classification in permission records and review** (ADR 0076, §11).
   - *Tests:* raising applies at once and suspends module-access-delegated and device sources;
     lowering is pending until accepted by a custodian administrator; adopting a classification on
     upgrade.
3. **Granting rules.**
   - Protected permissions excluded from delegation, the carry-over, and devices; purpose for
     `safeguarding`.
   - *Tests (unauthorized escalation):* an administrator adding a protected permission to a role, a
     self-grant through delegation, a delegated manager granting what they don't hold, an upgrade
     adding an upward `implies`, a scope change; carry-over fixtures excluding protected and
     unclassified permissions.
4. **Access requests.**
   - *Tests (independent approvals):*
     - eligibility excludes the requester and holders through request, emergency, recovery,
       relationship, dormant, expired, and scoped-elsewhere sources;
     - no loops;
     - narrowing;
     - expiry and cancellation;
     - **races**: approve against cancel, approve against deny, and two approvers at once, each
       producing exactly one outcome;
     - revocation without content permissions;
     - the grant is not delegable.
5. **Emergency access and custodianship gaps (§5a).**
   - *Tests (single administrator):*
     - unavailable when any custodian exists, even an unreachable one;
     - unavailable for `safeguarding`, for dormant modules, and from contested recovery;
     - step-up required, and a pre-recovery session refused;
     - one permission and one scope;
     - the 4-hour maximum; expiry; immediate stop; revocation by another administrator;
     - fails closed without an audit record;
     - the review lifecycle;
     - cannot be used to grant or edit a role;
     - availability is judged on custodian existence, so a long requested duration cannot exclude a
       custodian whose access ends soon;
     - **manufactured gaps:** every gap-opening path records the gap and its responsible Accounts,
       and needs the acknowledgement:
       - revoke, expiry set or shortened, role narrowing, role archive, narrower re-assignment,
         Account deactivation and deletion, and self-relinquishing;
       - an expiry lapsing, recorded when it is evaluated or swept, dated at the expiry, and
         attributed to whoever last set it;
     - **responsibility has no time cutoff:**
       - an expiry scheduled a year ahead still makes its setter responsible when it lapses;
       - losses caused by different Accounts months apart all count;
       - a responsible Account is still refused emergency access long after the gap opened;
       - responsibility clears only when the gap is resolved, and a new gap starts a new record;
     - a responsible Account's emergency attempt is refused, and audited;
     - a non-responsible administrator's attempt is allowed;
     - a responsible Account may start but never approve an appointment;
     - the one-administrator responsible path completes only after its waiting period;
     - a gap resolves only when a custodian exists again.
6. **Custodian appointment.**
   - *Tests (no custodian remains):*
     - only when there is no custodian;
     - `sensitive` with two administrators needs independent approval, and is refused for
       self-approval;
     - `sensitive` with one administrator waits;
     - `safeguarding` with one administrator is refused in the app and accepted via host-verified
       procedure, then waits;
     - cancellation;
     - non-recoverable content refuses.
7. **Leak channels and protected delivery (§7, §7a).**
   - *Tests:*
     - authorization epochs are incremented in the same transaction as every reducing change;
     - **revoke during an open `safeguarding` stream:** the next delivery is refused and the stream
       closed, with no delivery after the revocation commits, including on a second API process with
       its notification suppressed;
     - an evaluation error closes the stream (fail closed);
     - a `sensitive` stream closes on an epoch change and at the earliest source expiry;
     - minting a URL for a `safeguarding` bucket is refused, and minting for a `sensitive` bucket from
       an `internal`-authorized request is refused;
     - controlled delivery re-authorizes every `Range` request and sends `no-store, private`;
     - **a signed URL is reusable until it expires:** it is read twice, and read again after the
       viewer's access is revoked, both succeeding within its lifetime. This proves the documented
       limit rather than a false guarantee;
     - **redemption tokens:** concurrent presentations produce exactly one success; a second
       presentation is refused; a token is refused after its 1-minute expiry; a token issued before a
       revocation is refused at redemption;
     - **role-wide invalidation across API processes:** editing or archiving a role increments every
       holder's epoch in one transaction. Several holders' streams, spread over two API processes,
       then react, both with `NOTIFY` delivered and with it suppressed:
       - `safeguarding` streams refuse their next delivery;
       - `sensitive` streams close within the 10-second read bound;
     - a revoked viewer's next `Range` request is refused;
     - Signage URLs and channels are unchanged;
     - device pairing refuses protected display permissions, and keeps a manifest 8 or 9 module's
       display permission working;
     - `sensitive` object URLs are minted per request at the 1-minute minimum;
     - protected realtime channels re-authorize within 60 seconds;
     - a configuration-key check in the module CI harness.
8. **Use auditing and notifications** (with A7).
   - *Tests:* safeguarding use is recorded; use without an audit record is denied; notifications
     carry no content and resolve scope labels per recipient.
9. **End-to-end and safeguarding guard tests**, structural, run from Stage 8 onward.
   - No Core path adds a conversation member, device, or key. Administrator, recovery, emergency, and
     appointment flows have no access to message keys. Attempts through each are refused, and the
     refusal is audited.
