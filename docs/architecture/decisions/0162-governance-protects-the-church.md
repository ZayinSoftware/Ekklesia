# 0162: Governance protects the church, and never its everyday work

- Status: Accepted on the maintainer's approval of the pull request that accepts it. Not built.
- Date: 2026-12-30
- Records the maintainer's directions of 2026-12-30 and 31 (UTC):
  - **04:52:** the keyholders and the look of their pages are approved. Governance and everyday permissions are two systems, and everyday
    work never asks a keyholder;
  - **06:36:** a new class never shortens how long the history stays; a limit for deletions that fits a small church too; opening, giving
    and governing are three rights; is a stand-in needed at all?
  - **06:45:** the answers to these four are approved (§3, §3a, §3b, §4 to §6). A new installation after the keyholders are lost gets around
    no permission, shows nobody what they couldn't see before, and loses no history without saying so (§6a).
  - **20:50:** where a place for the history is gone for good, more than half of the keyholders may go on without it, with the limit that §10
    names;
  - **20:54,** in the review of 0157: what is taken away takes effect on the server at once, Ekklesia never says that a restore would keep it
    when that isn't sure (§10), and nobody, a keyholder neither, removes or rewrites the history (§2);
  - **22:42,** in the second review of 0157: wherever a backup of people's information is kept, a place for the history is kept too, and where
    all of them are lost, people's information stays closed (§10);
  - **00:06 on 2026-12-31:** two keyholders authorize a change of server, and Ekklesia enforces a single active one wherever technically
    possible. The new one gets a new generation of authority, the old one loses its own for good, and where Ekklesia can't verify that it is
    over, the new one waits until its authorization has run out. The 72 hours for an outage stay (§10).
- Stricter since 06:45, on the independent review of the same day, so that 0154 §5 and 0160 §4 hold as they were accepted: a sign-in that
  somebody else changed (§3c), who counts after a restore, and what a server does that was replaced (§10)
- Design companion: [0162-governance-protects-the-church-design.md](0162-governance-protects-the-church-design.md) (the authorization
  matrix, threats, how a yes is checked, restores, tests, order of the work)
- Tracking: issue [#40](https://github.com/ZayinSoftware/Ekklesia/issues/40); the Stage 2 plan's task 21a and
  [D7](../../development/stage-2-implementation-plan.md#d7-governance-and-recovery)
- **Amends,** each once the part it belongs to is built, in the parts §13 names: [0038](0038-email-verification-and-password-recovery.md) (a
  new password by mail), [0046](0046-installation-owned-branding.md), [0074](0074-account-and-person-boundary.md),
  [0076](0076-roles-grants-and-effective-authorization.md) §6, [0077](0077-administrative-authority-without-a-permanent-owner.md) §1, §4, §6,
  §7 and §9, [0078](0078-protected-content-and-emergency-access.md) §1, §3, §5, §10 and §11, [0080](0080-security-audit.md) §3 and §9,
  [0081](0081-encryption-keys-deletion-and-retention.md) §5 and §8, [0084](0084-database-roles-migration-authority-and-module-trust.md) §1 and
  §6, [0088](0088-account-status-and-account-information.md) §1, §3 and §7, [0097](0097-settings-accounts-and-access.md) §5 and §12,
  [0107](0107-dashboard-mail-settings.md), [0128](0128-roles-as-a-read-write-permission-matrix.md) §1 and §5,
  [0129](0129-settings-general-joins-branding.md) §2,
  [0131](0131-two-step-sign-in-and-the-8-character-minimum.md) §8, [0135](0135-guided-setup-in-the-browser-and-one-recovery-kit.md) §7 and §8,
  [0154](0154-privacy-is-a-property-of-the-platform.md) §5 (who may agree, and a sign-in that somebody else changed),
  [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §10 (one period) and §11 (the 72 hours also while nothing waits),
  [0156](0156-modules-say-what-they-know-about-people.md) §1 (one point), and [0161](0161-when-the-dashboard-may-have-a-public-address.md) §1,
  §6 and §7
- Keeps whole: [0160](0160-people-and-roster-come-first-on-the-way-to-0-3-0.md) §4 and §5, and everything else in
  [0154](0154-privacy-is-a-property-of-the-platform.md) and [0155](0155-every-opening-is-recorded-and-people-can-see-it.md). **No period for
  the history gets shorter.**

## Context

A church belongs to nobody who works for it: not to its pastor, its administrator, or whoever set up the server. Today one administrator can
rename it, make and unmake administrators, lower a protection, or destroy what it has collected. And if the administrator is gone, somebody
with a shell on the server brings administration back alone, after a wait (0077 §6).

The maintainer decided that two independent people agree to such things (2026-11-26), that no wait stands in for either of them
(2026-12-28), and where that ends (2026-12-30): **"Governance protects the church. Authorization enables people to serve it. Neither should
unnecessarily interfere with the other."** Changing somebody's phone number, making a roster or giving a volunteer a permission never needs
a keyholder.

This is Stage 2's task 21a and the plan's D7.

## Decision

### 1. Two systems, kept apart

| | Authorization | Governance |
| --- | --- | --- |
| Its question | May this person do this, as part of their work? | Do two independent people want this for the church? |
| Who decides | Roles and permissions (0076) | Two keyholders (§4) |
| When | Every time, by itself | Only for the changes of §2 |
| What else protects | Encryption, recording, asking for the sign-in again (0081, 0155, 0165) | A process of its own (§8) |

- **Authorization never asks a keyholder.** There is no approval for a view, an edit, a list or a message, whatever its data class.
- **Governance gives nobody a permission to do everyday work,** and opens nobody's information.
- **Sensitive isn't the same as consequential.** How private something is decides who may open it, whether it is encrypted, and what is
  recorded. It never makes it a matter for keyholders.

### 2. What governance protects: the consequence decides

**The test:** would this change who the church is, who controls it, or what protects it, or destroy for good what belongs to the
institution? Then two keyholders agree. If not, the permission is enough.

Seven things are protected. The matrix in the companion names each way to them.

1. **The church's name.** Also a different sender's name in its mail. The logo, the colours and an addition like "Office" are ordinary.
2. **Who has authority over the church:** making somebody an administrator, ending it, handing it over, bringing it back, and helping
   another administrator back into their Account.
3. **Who the keyholders are,** with their keys and their pages.
4. **Protected accounts:** the mark itself, and making one inactive, deleting it or changing its sign-in.
5. **The rules of governance.** A church can make the limits in 7 stricter. Setting them back takes two keyholders, and nobody can loosen
   them further.
6. **What protects people and the system, when it is lowered:** two-step sign-in no longer required, a permission's level, information that
   would be stored readable (0081 §5), a shorter period for the church's records that exist already, the end of a legal hold without a second
   person who knows the matter, a new recovery kit made without the old one, the end of backups, or of a place that the history is copied to.
7. **Destroying for good beyond the ordinary:** a module's data, a whole kind of record, more people's information than §3b allows, and
   going back to an earlier moment on an installation that still runs.

- **It counts what a change does, not where it is made.** A role's edit, an import, a restore, a command at the terminal or a module's
  update that has one of these effects is the same as making it directly.
- **The history is beyond everybody, keyholders too.** No number of them can remove an entry, change it, or end it before its time, and none of
  the seven is a way to it. About a place they decide only for what comes after: what is there stays, under the lock it has. Without any place
  nothing about people opens after 72 hours (0155 §11).
- **Making something safer is always ordinary.** So is stopping something that isn't finished yet.
- **The list is closed.** A new entry needs a decision like this one. A module can't add its own work to it.

### 3. What stays ordinary

With the permission for it, and nothing else:

- seeing and changing people's phone numbers, email and home addresses, households, and contacting them;
- rosters, announcements, the calendar, displays, and everything else a ministry does, with minors on the roster too (0169);
- giving and taking ordinary permissions, for whoever has the right to give them (§3a);
- making accounts, and making them inactive and active again. Above 10 in a day the keyholders and administrators are told. Nobody is asked;
- deleting a person or a record, putting duplicates together, and the end of a period that was set before (§3b);
- **a person's own request to be erased.** It never waits for a keyholder;
- helping somebody back into their Account. What it opens about people comes back by §3c;
- giving up one's own administration, unless it is the last one that can sign in.

**The privacy decisions stay as they are:**

- **Administrators don't get people's information by being administrators.** To get a permission to it themselves, somebody independent
  gives it to them, once (0154 §5). From then on it is a standing permission like any other, without an end and without a question for each
  view. **This belongs to authorization.** §3a says who can be that somebody. A keyholder may be, and is offered where a church has nobody
  else.
- Permissions are granular. Who opens information about somebody is recorded, with the person it is about, what and when (0155). People get
  that history with their export. Nobody can change or delete it inside the product.
- **Contact details of adults (email, phone, home address) are `personal`, not `sensitive`.** 0078 §1 gave them as an example of
  `sensitive`; 0081 §1 and 0154 §5 have them as `personal`. That contradiction ends here. They stay encrypted and recorded. What says more
  about somebody than how to reach them, such as a number left for a recovery group, stays `sensitive` (0156).
- **The other class shortens no history.** Entries about contact details are kept **like those about `sensitive` information** (0155 §10), as
  they would have been. The class says how something is protected and who may see it. How long its history stays is a decision of its own, and
  only the maintainer makes it. The same holds whenever a class is lowered, or values move to another kind. An entry has one period. What one
  step opens under several becomes an entry for each of them (0157), so that a short one doesn't show through a longer one.
- **Nor does it open the history wider.** Administrators who read the audit see entries about contact details redacted, as 0080 §9 has it
  for `sensitive` ones.

### 3a. To open, to give, to govern

Three rights, and **none includes another:**

| Right | It lets somebody | It doesn't let them |
| --- | --- | --- |
| **To open** something, for example contact details | See and work with it | Give it to anybody, or agree that somebody gets it |
| **To give** it | Give it to others and take it away again, for exactly what the right names and where: one ministry, or the whole church | Open it. Give it to themselves (for administrators: below). Give more, or for longer, than the right says. Pass on the right to give |
| **To govern** the church (§2) | With a second keyholder, agree to a protected change | Open anything, or give any permission |

- **A right to give is given by itself,** by an administrator, and names the permissions or roles. Somebody who only opens contact details
  can't hand them on, also when they may give something else. A permission that brings others with it is covered only if the right names
  those too, and what is added to a role later only once an administrator confirms it.
- **Administrators** may give what isn't protected without opening it, as 0077 §4 has it. For `sensitive` and `safeguarding` information
  giving takes both, the right to give and the right to open (0078 §2).
- **Everyday giving takes one step and one person.** A ministry leader with the right to give adds a volunteer, and it works at once. Nobody
  else is asked, and never a keyholder. Somebody without access is shown who can give it.
- **Nobody gives themselves people's information, or a right to give.** Core compares what the one who makes a change could open about
  people, **and what they could give,** before and after it (0154 §5). If either would grow, it is a grant to oneself, and somebody else has
  to make it. That covers a role one has, a wider place, a later end, an invitation, a second Account, an import, and a role that one may
  give.
- **What concerns nobody's information stays as 0077 §4 has it:** an administrator, and only an administrator, may give it to themselves,
  deliberately and on the record. Screens are an example. Otherwise a church with one administrator would need a keyholder to use its own
  screens.
- **Who gives it to somebody can't owe their right to that person.** An administrator who makes a helper able to give can't get anything
  from that helper. Another administrator who didn't get the right from them can, or somebody else with it, or a keyholder.
- **Fewer who may agree never means that nobody is there.** Whoever no longer counts as somebody who may agree still counts as somebody who
  is there. The 72 hours of 0154 §5 don't apply where such a person exists. They are told, and can stop it.
- **Taking away is always possible at once,** for whoever may give it and for every administrator. Taking away authority over the church is
  §2.

### 3b. How much can be deleted without keyholders

**Deleting somebody is one click and one person's decision, and stays that.** The person is gone from every page at once, and nobody waits.
It becomes final after 30 days as a rule (0081 §8), and only there Core counts:

| | Final without keyholders (rounded down) | For 70 people | For 200 | For 1,000 |
| --- | --- | --- | --- | --- |
| **Within 30 days** | 5 in 100 of the church's people, at least 3, never more than 25 | 3 | 10 | 25 |
| **Within 12 months** | 10 in 100, at least 5, never more than 100 | 7 | 20 | 100 |

- **What is over it isn't lost, and doesn't become final.** It can still be brought back. It becomes final when two keyholders agree to this
  list of deletions, or when there is room under both limits again. Nobody has to do anything for that.
- **It counts for the church, not for whoever does it:** all administrators and staff, every module, imports, merges, the API, commands at
  the terminal, and jobs, together. Another Account, another day or another way doesn't start a new count. A restore or a move doesn't
  either.
- **It counts people.** Somebody counts once, however many records went, and in whichever modules. They count when their record is gone, or
  everything of one kind about them, such as all their notes. It makes no difference if it was deleted, emptied, or overwritten by an
  import.
- **Two people put together** count as one deletion, unless they agree in name and in one more detail.
- **The church's size** is counted with people who have been in it for 90 days. So nobody raises the limit by adding people first. An import
  that is taken back within 30 days, as long as nobody has worked with what it brought, doesn't count: the church loses nothing it had.
- **A person's own request to be erased never counts and never waits.** Each one says how the person was recognised, and by whom. If there
  are more than the limit would allow, keyholders and administrators are told at once. Nobody is asked. Nobody can relabel a deletion as a
  person's own request. A person whose record is waiting can still ask for themselves: that is a new request with its own recognition, it
  goes ahead at once, and the history shows both.
- **Not counted either:** the end of a period that was set before, and what isn't about people, such as announcements, slides and drafts.
- **What keyholders see:** how many, out of how many, from which modules, who deleted them and when. No names.

### 3c. Getting back into an Account doesn't bring its access back

Whoever changes another person's sign-in could use that Account. If it can open people's information, that is access for oneself (0154 §5).
Telling the person doesn't prevent it, and neither does a wait. So the two are parted:

- **Getting in stays ordinary.** An administrator helps with a lost sign-in alone, as 0131 §8 has it. The person is back at once, and
  everything without people's information works.
- **What the Account can open about people, what it can give, and its say in agreeing (§3a) rest from that moment.** There is no setting,
  permission or command that leaves this out, and it never ends by waiting. They come back in one of two ways:
  1. **The person shows something that only they hold.** It was there before the change, and the change left it alone: a passkey, their
     authenticator app, or a recovery code.
  2. **Somebody else confirms, once, that it is them,** and says how they recognised them. Whoever confirms may give what comes back (§3a),
     didn't make the change, and doesn't owe their right to the one who did: another administrator, or a ministry leader for their own
     ministry. After a new password by mail (below) it can't be whoever last changed the mail server either. A keyholder may be asked where
     a church has nobody else, as in 0154 §5.
- **Every earlier sign-in ends in the same step:** sessions, remembered devices, open links, answers to 0165's question, and exports that are
  still running.
- **Such a change is** a new address, password or passkey, or a removed second step, by anybody but the person themselves while signed in: an
  administrator, an import, or a command at the terminal.
- **A new password by mail counts as one too, where the Account has no second step.** Administrators choose the mail server, so the mail
  shows only that somebody can read it. With a second step nothing changes: it is asked for as always (0131 §8), and it is the proof. So
  everybody whose Account opens anything about people is led to set one up, and a forgotten password then needs nobody else. Whether they must
  have one isn't decided here.
- **For administrators and protected accounts** two keyholders agree to the change itself (§2), after recognising the person. That is the
  confirmation.
- **Somebody's own page about themselves** rests in the same way, with their history and their copy, because that is people's information too.
  Signing in and the Account's own settings stay open. Whoever answers people's requests for their own information (0157) can confirm for it.
- The person is told at the old address and the new one. The history has the change, who made it, and what brought the access back.

### 4. Keyholders, and who agrees

- **A keyholder is a record of its own, not an Account.** No password, no role, no permission. So there is nothing that an administrator, or
  whoever takes over an administrator's Account, could reset or assign. It holds a name, an encrypted email address, one or more keys, and
  the public half of one printed page. Names are visible to everybody who has an Account.
- **A key is a passkey on a phone or a FIDO2 security key,** as each one likes, and both are possible. Nothing has to be bought and no cloud
  service is needed. Several keys of one person are one person.
- **The printed page** agrees to nothing, opens no backup and signs nobody in. It only helps that same person to a new key, together with
  somebody else.
- **Two different keyholders agree to each protected change.** One needs more than half of them: to go on without a place that is gone (§10). A
  keyholder who asks for it on the keyholders' page gives the first yes with it. An administrator who asks in the Dashboard gives none.
- **Who would gain by it doesn't count:** nobody agrees to their own administration, or for somebody they are linked to. Who gives up
  something of their own may count.
- **No answer isn't a yes,** however long it takes. Until both have agreed everything stays as it was. A request ends after 7 days.
- **One keyholder alone can only stop:** put their own key on hold, stop a wait (§6, §10), end a recovery at the server (§9).
- Who agrees to bringing in code is 0163's.

### 5. Naming them

- An administrator starts it in **Settings → Keyholders**. The keyholders are together, each with their own phone or security key. Each
  makes a key and a page, then **each confirms all the others**. They become keyholders together, in one step. Before that nobody is one.
- **Three by default.** The page asks for three. More are possible, and still two agree. Two are possible too. The page then says first what
  that means (§6).
- **From then on this decision holds for good.** Removing keyholders, restoring a backup or going back a release doesn't bring back the
  rules from before (0160 §4). Without named keyholders 0076 and 0077 go on as they are.
- **Bringing back an administrator:** one keyholder asks (who, why, and whether others are paused), a second one agrees to exactly this. It
  holds at once and for good. The new administrator needs a link from one and a six-digit code from the other, so neither can take the
  Account. It gives no access to people's information.

### 6. When somebody is lost, or leaves

**Nobody ever takes over another person's key or page.** What the old one had ends in the same step in which the new one, with a key and
page of their own, comes in.

| What happened | Three or more keyholders | Two keyholders |
| --- | --- | --- |
| A phone is lost | The other two agree. The new key counts at once | Their own page and the other keyholder. The old key ends at once, the new one counts after 72 hours |
| Two phones are lost | Each with their own page, and the third agrees. 72 hours | Both pages together. The new keys count after 72 hours |
| Somebody wants to stop | The other two agree to who comes next | Both agree to who comes next, the leaving one too |
| Somebody died, or can't be reached any more | The other two replace them at once | **Nobody can, for good.** Nothing protected changes any more |
| One refuses | The other two can go on, and can replace them | Nothing protected changes |

- **With two, each of them is indispensable.** That can't be repaired later without breaking the rule that nobody acts alone. So the page
  says it before two are accepted, and the state (§7) stays on "Needs attention" until there is a third. The church itself goes on:
  administrators, staff and screens. If it needs a protected change after all, only a new installation with new keyholders is left, under
  §6a's rules.
- **The waits come on top of the second person** (0160 §4), and never instead of one.
- **Never fewer than two.** The last two can only be replaced, not removed.

### 6a. A new installation is no way around

Where two keyholders can never agree again, or nobody can show any more who they are (§10), a church can set up a new
installation and name new keyholders there. **It is another installation, not the old one with other keyholders.** (Restoring the old one's
backup isn't this, and changes nothing about who may agree: §10.) Three things hold, whatever the way in which information comes over:

**1. It gets around no permission.**

- What comes over leaves the old installation by the ways that exist, in the name of somebody who may open and export exactly that (0081
  §10), with an entry in the old one's history for everyone in it (0155 §3). There is no command, page or kit that takes everything along.
- That the keyholders are lost gives nobody more: no administrator, nobody at the server, and not the one keyholder who is left.
- What needs a second person in the old one needs them for this too. A legal hold goes along with what it covers, or that stays in the old
  one.

**2. It shows nobody what they couldn't see before.**

- Accounts, roles, permissions, rights to give, protected accounts and keyholders don't come over. Nothing that is brought in can say that
  somebody has one.
- Before anything about people comes in, the new one meets the same conditions as any other installation, with at least two keyholders (§11,
  0164). Whoever brings information in doesn't get to open it by that, nor by what they gave themselves at setup (0154 §5). Somebody
  independent agrees, as always, and the 72 hours are over.
- Everything keeps its class, its level and its periods, or gets stricter ones.
- **What nobody in the old one may open and export stays there, closed.** That can mean that the church loses the use of it. The page says
  so before two keyholders are accepted, and it is never a reason to open it.

**3. It loses no history without saying so.**

- **The old installation hands its history over itself,** running, or restored under §10: the sealed copy whole, and the keys of the
  history's groups and directories, and no other key (0155 §11). The recovery kit and a backup are never the way for it, because the two
  together open everything.
- It is checked against the last anchor and stays a chain of its own beside the new one, because a chain can't be joined into another (0080
  §6). Nobody leaves out, merges, shortens or rewrites a part of it.
- **Everything in it is kept for as long as it would have been,** counted from the entries' own dates. Holds go on, and entries that may not be
  shown (0155 §9) stay restricted before anybody is shown anything. Who may read the rest follows the same rules as before.
- **A person still sees who opened their information in the old installation.** Their old reference is joined to their new record only where
  the information that was brought over names it, sealed, or where somebody checked who they are. A name or an address joins nothing (0155
  §4). Who has no record in the new one can still ask.
- **What was erased in the old one stays erased,** whatever file it comes in with. As long as the old one or a backup of it exists, it
  counts as a place that still holds the information: an erasure, or the end of a period, is complete only when it is done in both.
- **The old one closes its history with a last entry, and opens nothing about people after it.** If it goes on working, the handover is done
  again, up to the new end.
- **What is missing is named,** from when to when, in the new history and to the people who ask for theirs. It is never left out silently.
  That is so too if the old installation can't be brought back at all: then nobody can read its history, and the new one says so.
- The new history begins with which installation it follows, up to which anchor, who did it and what came over. The old one records the
  same.
- **Until the new one has the whole old history, checked, the old installation is kept.** The product doesn't remove it: `discard` refuses
  once there is an Account (0102 §5).
- **An ordinary export brought into a new installation isn't silent either.** An export with people's information names the installation it
  came from, and the import records that, and that the history isn't with it. What somebody types in by hand can't be recognised.

**This decision builds no tool for it.** Until there is one that keeps these rules, Ekklesia doesn't offer to take the information over, and
the page doesn't promise it. A church in that place keeps its old installation, where everyday work goes on. Whoever controls the server can
always copy what the server can read (0084). That is the limit it has everywhere, and no supported way does it for them.

### 7. Ready, or not

Settings → Keyholders, the Overview and Doctor show one of three states. It says what would happen if one person were lost today:

| State | When |
| --- | --- |
| **Ready** | Any one keyholder can be lost, and the others can put it right |
| **Needs attention** | Two can agree today, but one loss would end that. Or a check-in is overdue, the list isn't in every place off the server, or a key doesn't fit the present address |
| **Not ready** | Fewer than two can agree |

- **It rests on proof, not on what was set up once.** Somebody counts when they have used a key within 12 months, for a yes or a check-in.
  Every 6 months each one is asked to check in, with one tap, and each key is tried by itself. A security key in a drawer too.
- What can't be checked is said so: whether the page is still in its envelope is **"confirmed by them"**, never "verified".
- **Not checking in takes nothing away.** It only changes the state, and the others are told.
- The questions before real people's information (0164) use the same state.

### 8. How a yes is checked, and carried out

- **Outside the API.** A small process of its own, with its own database login and its own web address, shows the page on which people
  agree, checks each yes and carries the change out. It loads no module code (0160 §5). **It is the only one that can write what §2
  protects.** The API and the modules can ask it, and read.
- **Indirect ways end at the same place.** Authority over the church isn't something a role adds up to. It is a row of its own for each
  person, which only that process writes. So no edit of a role, import or module update can produce it. For the rest Core compares the seven
  things before and after a change: if one would be different, the change waits.
- **A yes is bound to one change.** The key signs exactly what is shown: the installation, the change, whom it is about, the number of the
  list, and when it ends. It is worthless for anything else and a second time. It is checked again in the transaction that carries the
  change out, and each yes is recorded there by itself.
- **An update never waits for keyholders.** It is installed, and where it would lower a protection the stricter rule holds until they agree
  (0078 §10).
- **Destroying waits before it is final, not at the click** (§3b). What needs a yes stays "scheduled for deletion" (0081 §8), and nothing is
  removed before. The step at which a key's destruction is decided (0168 §3) asks once more.
- **Where they agree.** At the church, on its own network, always. From anywhere else only while the church's public address is open (0161):
  the page gets a second public name, beside the Dashboard's, behind the same gate and checks. 0161's list opens and closes each name by
  itself. This one follows the Dashboard's entry: it is open only while the Dashboard's name is, and closes with it. No keyholder and no yes
  can open it or waive a condition of 0161.
- **A key belongs to one address** (WebAuthn). So each keyholder makes one for the inside address, and one more when a public address is
  added. Both are one person. While the public address is closed, after a restore for example, they agree at the church.
- **Keyholders see what they need and no more.** For a legal hold: what kind of records, since when, who asks and on what kind of basis.
  Never a name or the reason. A keyholder whom the matter is about isn't asked, and learns nothing.

### 9. Recovery at the server

- 0077 §6's command stays for a disaster. Once keyholders are named it needs the recovery kit's code besides the shell, and gives 24 hours
  of running the system. It can't change anything of §2, give itself people's information, or become permanent by waiting.
- Every keyholder is told, and any one can end it.
- Where it can't be shown that no keyholder was ever named, one counts as named (0160 §4).

### 10. After a restore

- **Restoring after a disaster needs no keyholder.** It needs the kit, as today.
- **A restored backup never brings back an authority whose end was safe for a restore** (below). An end that wasn't yet can be missing, and the
  page never says otherwise. What two keyholders decided is numbered, signed, and in the copy off the server before it counts as done (0155
  §11). Before anybody can sign in, Ekklesia applies again what the backup doesn't know: administrators and keyholders who ended, sign-ins,
  keys and pages that were replaced, marks, the name, lowered or raised protections, and what was destroyed. No new yes is needed for that.
- **The history only grows.** What came after the backup is added from the copy. It isn't replaced by the older one.
- **Who counts as a keyholder has to be shown, both ways** (0160 §4): that they were one, and that nothing has ended it since. Only a place
  off the server (0155 §11) shows that, and only when all of this holds:
  - its history is whole, and fits every other place, every anchor and every signed list that is known;
  - its last sign of life is **less than 30 days old when the restore takes it over,** by a time that something outside the server confirms
    (0155 §11).
- **What gives authority, lowers a protection or destroys takes every place that is set up.** It is *announced* there, then *decided* by a
  signed mark, and **in effect only once every place was read back with that mark** and none shows another server. The page names which of
  these it is, and only the last one gives anybody anything. While a place can't be reached, nothing of that kind comes into effect, in a
  restore neither: a mark that it finds in one place alone shows that the change is decided, not that it was ever in effect.
- **What takes authority away is *in effect here* at once:** an administrator's end or pause, a key on hold, the key of a keyholder whom two
  others replace, and giving up one's own administration. From that second nobody can do anything with it on this server, whether a place can
  be reached or not. **It is done only when it is *safe for a restore*,** which is when every place has it. Until then the page says that it
  isn't yet, and why, and nothing else of §2 is carried out, except to take more away. That exception holds wherever this section says that
  nothing protected changes. A change that wasn't decided at that moment is void. One that was comes before the end, and comes into effect only
  once the end is safe.
- **Why that proves it.** Whatever was reported as done is in the place. When the old server stopped doesn't matter, and nobody's word for it
  counts.
- **What can be missing** is an end that was in effect here and not safe for a restore when the server was lost. Whoever asked for it was told
  so. After the restore everybody on the list is told from when on something can be missing, and is asked. One key alone agrees to nothing. An
  administrator's authority over the church rests until two keyholders who count confirm the administrators, once and all together. That gives
  nobody more than a complete place shows, so it needs no more than one. Only a proof of the end makes that unnecessary: a planned stop, or the
  very disk that the server ran on last (0177 §6). 0177 also has the rule for every other kind of withdrawal, an administrator's own new
  password among them, and for what was to be destroyed and isn't yet: without that proof it waits until somebody has looked whether a legal
  hold is missing, also when two keyholders had agreed to it.
- **A place is taken out** by an entry in the place itself. If it is gone, more than half of the keyholders agree to go on without it (with
  three that is two, and never fewer than two), and that counts after 30 days. If the list itself was being changed just then, it takes more
  than half of the list before and of the one after.
- **Only one installation can go on from there.** A restore takes over by writing the next number into each place, and begins a new
  **generation** of authority with it. A place gives each number once. A change is included if its mark was there before that. Otherwise it is
  void on both sides, wherever it stands. If two restores begin at once, the one that comes second stops. **Until a restore has every place
  that is set up, nothing protected changes in it.** A trial of a restore only reads. It takes nothing over, and nobody counts in it.
- **Only one server is active, wherever that is technically possible** *(decided by the maintainer, 2026-12-31, 00:06 UTC; companion §6, "Only
  one active server")*.
  - **Its authority comes from the places, and ends by itself.** Every minute each server asks them whether it is still the one. The last
    answer is good for the **72 hours** that 0155 §11 allows for an outage, and not longer, also if no entry waits. After that it opens nothing
    about people until a place answers again.
  - **The old server loses its authority for good** as soon as one place shows it the newer generation, normally within a minute. Nobody signs
    in there any more, nothing about people is opened, nothing is sent, and nothing protected changes. A step that was held up halfway does
    nothing there, however late it goes on.
  - **The new one opens nothing about people before that authority is over.** Where Ekklesia can verify that, nobody is asked: the old one was
    stopped as planned, the very disk or computer that its newest sign of life names is at hand (0177 §6), or it left a note in a place when it
    closed. **Where it can't, two keyholders authorize the change of server, and the new one waits until the old one's 72 hours have run out,**
    counted from its last sign of life. It takes both. No administrator, no single keyholder and no longer wait stands in for the two.
  - Signs, screens and whatever has nothing about people don't wait, and may run on both for a while.
- **What stays, said plainly.** During the wait an old server that reaches no place still goes by the permissions it had, and the page says
  until when. And where the restore can't read one of the places, the old server may still have its answers from there, out of sight. After a
  fire, that is the storage in the building that burned too. Then the two keyholders also confirm that this storage is gone or off. If both are
  wrong, two servers are open, each with the permissions that it knows, until the old one reaches another place.
- **A place that is gone for good is the one exception to a single history** *(decided by the maintainer, 2026-12-30, 20:50 UTC)*, for a
  restore and for a server that runs on after its storage broke. More than half of the keyholders agree to go on without it, as above. Everyone
  on the list is told, and any one of them can stop it during the 30 days. **Its limit, said plainly:** if the place isn't gone but only out of
  sight, somebody could run a second copy of the installation on it. If a keyholder then says yes on both sides, both can go on. Nobody gets
  any authority by that without two real keyholders. But what was changed on one side meanwhile isn't undone by itself on the other. When the
  places meet it shows, nothing protected changes on either side any more, and two of those on the last list they share say which one is right.
- **What nobody can show doesn't count, and nothing stands in for it.** If there is no such place, or the time can't be confirmed, nobody is a
  keyholder: not by the backup's list, however genuine it is, not when everybody on it confirms with the right key or page, and not after any
  wait. All of them may have been replaced since. A newer signed list out of somebody's mail shows that the backup's is old. It doesn't show
  that it is the newest itself.
- **Then there is everyday work, and temporary administration (§9), and no more.** Nobody becomes a permanent administrator, and access to
  people's information that the copy can't show waits (0155 §11). An administrator, or a right to give, that only the backup shows can't
  confirm it. It stays so until such a place can be read after all.
- **Naming keyholders again** is the ceremony that 0160 §4 asks for. Where two are shown to count, it is §6. Where they aren't, it is §5 in a
  new installation, under §6a's rules. Its authority doesn't come from the recovery, because nothing of the old installation comes with it.
  **In the restored one nobody can start it.** Otherwise making the copies unreadable would be a way around the keyholders.
- **So wherever a backup of people's information is kept, a place for the history is kept too,** outside the building as well if a backup is
  there *(the maintainer, 2026-12-30, 22:42 UTC, in the review of 0157)*. Then whatever brings the backup back brings the keyholders back. The
  Overview and Doctor name a church where one is missing.
- Requests that were open lapse.

### 11. Before real people's information

- At least two keyholders are named, and the state isn't "Not ready" (0164). A church that only runs screens needs none.
- A place for the history is kept wherever a backup is (§10).
- §3c holds for every way in which somebody's sign-in can be changed. A way without it isn't offered.
- Production has no switch that lowers any of this. A development composition uses made-up keys, says so on every page, and can't become a
  production one.

### 12. The names

**Keyholder** and **protected account** are the words in the interface. 0078's levels keep their names (`sensitive`, `safeguarding`), and
nothing in the interface calls information "protected", so the word means one thing.

### 13. What this changes in earlier decisions

What asks for keyholders holds once they are named. Until then the earlier rule goes on. **How long entries are kept, the right to give (§3a),
and §3c hold as soon as they are built,** with keyholders or without.

| Decision | Until now | From here |
| --- | --- | --- |
| 0077 §1, §7 | One administrator makes another one, and may remove the last | Two keyholders |
| 0077 §6, §9 | The server brings back permanent administration, after 72 hours where it is contested | §5 and §9. The contested recovery is over |
| 0076 §6 | Whoever holds it may hand on administration, also through a role | Two keyholders |
| 0076 §6, 0077 §4 | To give, one needs a general right to assign, and holds what one gives. Administrators needn't hold it | Administrators as before. They can give somebody else the right to give, which names what and where and doesn't need holding it, except for protected levels (§3a) |
| 0078 §3, 0154 §5 | Whoever holds a permission may agree that somebody gets it | Only who may give it, and doesn't owe that right to the one who asks. A keyholder as before |
| 0128 §1, §5 | Each tick in a role or on an Account's page saves at once, with Undo | The same, but for a tick that would give or end authority over the church: it becomes a request, and the box shows that it waits. Undoing it later is a request too |
| 0046, 0129 §2, 0107 | The name saves when one leaves the field, and Undo brings it back | It becomes a request. The first name, and any before keyholders are named, saves as today |
| 0131 §8 | An administrator removes another one's second step | Two keyholders, for administrators and protected accounts. For everybody else as before, to get in. What the Account opens about people, and what it can give, rests (§3c) |
| 0038 | A new password by mail brings the whole Account back | The same, where the Account has no second step (§3c) |
| 0154 §5 | An administrator alone can't change the sign-in of anyone who may agree | They can, so that nobody stays locked out, and then the Account can neither open, give nor agree until it is shown to be the same person (§3c). For administrators and protected accounts two keyholders |
| 0078 §10 | A custodian agrees to lower a permission's level | Two keyholders, besides the custodian where there is one |
| 0078 §1, §11 | Contact details are an example of `sensitive` | `personal`, for adults (§3). It changes nothing about how long entries are kept |
| 0155 §10 | One period for each class | Entries that name contact details are kept like those about `sensitive` information. The rest of `personal` stays as it is |
| 0155 §11 | The 72 hours run from the oldest entry without a checked copy. While none waits, there is nothing to count | They also run from the last answer of a place, so that a server's authority has an end that a replacement can know. An outage is allowed as long as before |
| 0156 §1 | An entry's period follows from the kind's class | A kind may say that its entries are kept like those about `sensitive` information. Core refuses less than its class has, and an update can't lower it |
| 0080 §9 | Entries about `personal` information are shown in full to whoever reads the audit | Those about contact details stay redacted |
| 0081 §5 | One administrator allows information to be stored readable | Two keyholders |
| 0081 §8 | Where there is one administrator, a legal hold ends after 72 hours. Periods are one administrator's | Two keyholders instead of the 72 hours, and for shortening what exists. A module's data, and more people than §3b allows: two keyholders |
| 0135 §7, §8 | A new recovery kit with an owner's password | With the old kit's code as before. Without it, two keyholders |
| 0161 §1, §6, §7 | One public name, in a list that has room for more, and one list of routes that answer without a sign-in | A second name for the keyholders' page. It follows the Dashboard's entry, and has entrances, a list of routes and limits of its own |
| 0078 §5 | Asking again | A key with user verification is a way of it |
| 0074, 0080 §3, 0084 §1 and §6, 0088 §1, §3 and §7, 0097 §5 and §12 | | A person who isn't an Account; new actions in the audit; one more process and login; making accounts active and inactive in Settings |

`ROADMAP.md`'s *Governance & Recovery* and the plan's D7 are brought to the same words in the same pull request. They name one thing this
narrows: administrative recovery "never as an ordinary bypass" stays; "deactivate" is governed for administrators and protected accounts
only.

## Privacy (PRINCIPLES §17B)

- **Which information:** a keyholder's name, email address and public keys. For each request who asked and who agreed. For deletions the
  person's reference and the day, for a year.
- **Why it is needed:** to tell keyholders about a request, to check their yes, and to notice when many people's information goes.
- **Who can open it:** everybody with an Account sees the keyholders' names, so that a made-up one is noticed. Only the governance process
  reads their addresses, which are encrypted. Keyholders get to open nobody's information.
- **Where the entry is made:** in the audit, for each request, yes, no and carried-out change. Openings are recorded as 0155 has it.
- **When it ends:** a former keyholder's address with their role. What they agreed to stays with its signatures, because a restore needs it.
  Entries about contact details are kept like those about `sensitive` information, as before this decision. The periods are 0155's.

## Consequences

- A church can lose its administrator, its server, or both, and get back in with two people and their phones.
- No single person, administrator or operator, takes the church over inside the product.
- Nobody who serves in the church notices any of it, except after losing every way to sign in: then one more person confirms who they are
  before they see people's information again (§3c). Keyholders hear from Ekklesia a few times a year.
- One more process, login and page to run, and a WebAuthn library in Core.
- No released module needs a new version for this (0175). What it uses of Core stays as it is. What a kind says about how long its entries are
  kept comes with a manifest version that knows kinds (0156).
- **Limits, said plainly:**
  - Whoever controls the server can change the program, the database, or what a page shows (0084). The API holds the keys that open
    information (0168). So this stops mistakes, a single person and a stolen Account. It doesn't stop code that has taken over the server.
    What was signed and copied before stays, and shows afterwards that no yes was given.
  - Ekklesia can't know that two phones belong to two people. Visible names, mails and the check-ins make it noticeable.
  - If the server and every place with its history are lost together, or the restore takes over none within 30 days of the last sign of life in
    them, nobody can show who the keyholders are, however well they all are. Everyday work without people's information goes on from the
    backup. **People's information stays closed for good, though a whole backup and the kit are there,** and protected changes need a new
    installation (§6a). 0155 §11 only says that access waits until it is confirmed anew. That nobody can be named for it in the restored
    installation is this decision's own choice, which the maintainer approved with the review of 0157 (2026-12-30, 22:42 UTC). A place for the
    history beside each backup prevents it (§10), and the page says all this before keyholders are named.
  - After a loss in which nothing shows that the old server is over, a fire for example, people's information stays closed for up to 72 hours,
    though everything else is ready (§10).
  - If a storage that the restore can't read still answers the old server, and two keyholders are wrong about it, both servers are open (§10).
  - After a place was given up as gone, two installations could go on side by side, if somebody hid the place and a keyholder agreed twice (§10).
    The strict way would be never to go on without it. Then one broken storage would end every protected change for good.
  - Whoever confirms somebody can be deceived about who they are. The person is told, and it is in the history who confirmed them and how.
  - If too many keys and pages are gone, no protected change is possible any more. That is the price of nobody having a way around it, and a
    new installation isn't one either (§6a).
  - A module's own code can remove rows from its own tables without asking (0153). Published modules delete through Core only, and a backup
    brings back what a faulty one took.
  - When an address changes, each keyholder adds a key for the new one first, or uses the page.
  - Without an open public address, keyholders have to be at the church to agree.
  - An installation that is only reached by its IP address can't have keyholders. It is a trial (0125).

## Alternatives considered

- **One keyholder for smaller matters,** such as an administrator's own access or a reset. This was the first draft. It made keyholders part
  of everyday work, and mixed the two systems.
- **Protecting by data class.** Everything about people would be a matter for keyholders, and they would soon agree without reading.
- **Protecting pages or routes.** A role's edit or an import would go around it.
- **Handing the envelope to the next keyholder.** Then nobody knows how many have seen it, and one person could count as two.
- **Requiring three.** A small church may not have them on the first day. Two work, and the page says what is missing.
- **A stand-in for churches with two:** a third person, named in advance, who could only take a missing keyholder's place after 14 days. Not
  chosen, on the maintainer's question of 2026-12-30. They would need everything a keyholder needs: trust, a key, a page and check-ins. What
  they would save the church is a third person who may agree. What they would cost is a second kind of person to explain, a procedure of its
  own to build and test, and one more way in. Naming them as the third keyholder is simpler and gives more.
- **One limit for deletions, whatever the size of the church,** such as 25 people. Too much for a church of 70, and for one of 5,000 it is
  one afternoon's work.
- **Asking at the click.** It would stop ordinary work, and fifty single deletions would each look harmless.
- **Whoever may open something may also give it.** Access would spread without anybody deciding it.
- **A new installation that takes everything along, for whoever has the recovery kit.** One person with the kit and the server would then
  get, in an afternoon, what two keyholders are asked for: other administrators, another name, and a history that begins today.
- **A keyholder and a long wait where the other one is gone.** Refused by the maintainer on 2026-12-28: a wait doesn't stand in for a
  person.
- **Keyholders as Accounts without permissions.** Whoever can change an Account could then change a keyholder.
- **An old server that closes by itself whenever no place answers for five minutes** (§10). Then a new one could open almost at once. The
  maintainer refused it on 2026-12-31: it would make "ordinary storage outages unnecessarily disruptive".
- **Two keyholders confirm that the old server is off, and the new one opens at once** (§10). The first proposal. The maintainer added the
  wait: people's word doesn't stand in for what Ekklesia can enforce.
- **An authority that ends once any one place has been silent for 72 hours** (§10). Then the wait would show the end also where the restore
  can't read a place. But a church with two storages would close whenever one of them is broken for three days, though 0155 §11 says that the
  other one is enough. A second storage would make it more fragile, not less.
- **Splitting a secret between them (Shamir).** Whoever puts it together holds all of it, and it can't say what was agreed to.
- **An approval page run by Ekklesia's maker.** An outside service that every church would depend on.
