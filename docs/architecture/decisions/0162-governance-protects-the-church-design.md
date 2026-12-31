# Governance protects the church, and never its everyday work: the design

- Status: accepted with [ADR 0162](0162-governance-protects-the-church.md), which holds the decisions. This page shows how they are carried
  out. Not built.
- A number like 0154 is an ADR in [this folder](README.md). 0157, 0163, 0164, 0168, 0169 and 0177 are being written, so what is said
  about them here follows their text once it is accepted.
- For: tasks 25, 26, 26a, 26b, 26c, 27a and 27b

## 1. The authorization matrix

**P** = the permission alone. **G** = the right to give it (0162 §3a). **P+** = the permission, and the sign-in asked for again (0165).
**2K** = two keyholders. **Other** = somebody independent, once (0154 §5). Before keyholders are named, 2K is what the earlier decision
says.

### People and ministry: always P

| Operation | | What protects it |
| --- | --- | --- |
| See or change a phone number, email, home address, household | P | Encrypted, recorded, with the person's own history (0155). Entries about contact details: kept like those about `sensitive` information, redacted for whoever reads the audit |
| Open `sensitive` information with a standing permission | P | The same, and a permission of its own for it (0078) |
| Contact people for the church | P | Recorded where it discloses something |
| Rosters, announcements, calendar, displays, Signage | P | |
| Minors who serve, on the roster | P | 0169's own limits. Never keyholders |
| Give an ordinary permission to somebody else, or take it away | G | One person, one step. Holding the permission alone isn't enough, and isn't needed |
| Give a `sensitive` permission to somebody else | G and P | 0078 §2: both |
| Give somebody the right to give | Administrator | It names what and where, and can't be passed on |
| Get a permission to people's information **oneself** | Other | Once. Then standing, without an end. `safeguarding` keeps 0078 §6 |
| Make an account, make it inactive or active | P | Above 10 in 24 hours keyholders and administrators are told |
| Help somebody back into an ordinary account: second step, address, password | P | To get in. What it opens about people, and what it can give, rests until the person proves themselves or somebody else confirms them (§1c) |
| Delete a person or a record, merge duplicates | P | 30 days to bring it back (0081 §8). Final within 0162 §3b's limits |
| A person's own request to be erased | P | Never counted, never waits. Each says how the person was recognised. More than the limit: keyholders are told |
| The end of a period, routine replacement of keys, drafts | P | |

### Running the system

| Operation | | |
| --- | --- | --- |
| Logo, colours, navigation, an addition to the mail's sender name | P | |
| Mail server | P+ | 0165 |
| A public address, added for the first time or opened again | P+ | 0161: nobody can waive its conditions, keyholders neither. It lowers no safeguard, because it opens only where all of them are met |
| Installing, updating and removing modules and the platform | 0163 | Removing keeps the data, so it is never 2K by itself |
| Adding a backup place, or a second copy of the history | P+ | Makes it safer |
| Restoring after a disaster | The kit | §6 |
| Raising a protection, closing an address, placing a hold, a longer period | P | Making it safer never waits |

### Governance

| Protected | Direct ways | Indirect ways, the same rule |
| --- | --- | --- |
| **1. The church's name** | Settings → Branding | A different sender's name in mail. An import or restore that carries another name. The terminal |
| **2. Authority over the church** | Assigning or ending Administrator. Pausing one. Handing over. Bringing back | A role edited, unarchived or imported so that it yields it. A direct grant. An expiry made longer. A wider scope. An invitation with such a role. A template or module update that adds it. A new password, address or second step for another administrator |
| **3. Keyholders** | Naming, replacing, a new key, a new page | None: only the process writes them, and none of its operations takes a list from outside |
| **4. Protected accounts** | The mark. Making inactive, deleting, a changed sign-in | Making inactive with many others. Deleting the person in People never deletes the Account (0074). Ending its administration: 2 |
| **5. Governance's own rules** | Setting back a limit that the church had made stricter. "Security keys only" switched off | A setting's import, or a restore. **Not changeable at all:** two people, 72 hours, 0162 §3b's limits upwards, what is protected |
| **6. Lowering a protection** | Two-step sign-in no longer required. A permission's level (0078 §10). Readable storage, optional or required (0081 §5). A shorter period for the church's records that exist. A hold's end without somebody who knows the matter. Safeguarding's rules (#202). A new recovery kit without the old one's code. The last backup place, or the last place for the history, removed, or a lock made shorter, each for what comes after. **Not possible at all:** an entry removed, changed or ended before its time | A module's update that lets a kind be read with a lower permission: both permissions are asked for until 2K. A module that needs readable storage: that version waits, the one before goes on |
| **7. Destroying for good** | What a removed module left. A whole kind of record. A domain key. Going back to an earlier moment on an installation that still runs (0167 §11) | Many single deletions: counted when each becomes final. A period made shorter: 6 |

- **Authority over the church** is the permissions that Core marks as such: whoever has one could give themselves, or somebody else, more than
  an ordinary permission lets them. Today these are the ones among 0076's `core.authorization.*` that change something, for the whole church,
  0077's module access, and 0081's three `core.data.*`. **Those that only show something aren't:** 0128's Read boxes for Accounts and Roles
  give nobody anything. For them 0076 §6 goes on as it is. Handing on permissions inside one ministry isn't. An **Operations administrator**
  (0077) has none of them, and stays ordinary.
- **Many people at once:** 0162 §3b. How it is counted: §1a.
- **No other operation may be added** without a decision that amends 0162. That keeps governance from growing into everyday work.
- **Every route that changes something is on Core's list** (0165 §1): ordinary, ordinary with the sign-in, or protected, and why. A new one
  without an entry fails a test. A second test calls every ordinary one with keyholders named and expects that nothing waits.

## 1a. Counting deletions

**Two windows, both rolling, both for the whole church.** `size` = people in the records for 90 days or longer, who aren't scheduled for
deletion.

```text
month = min(25,  max(3, floor(size * 0.05)))     final deletions in the last 30 days
year  = min(100, max(5, floor(size * 0.10)))     final deletions in the last 365 days
```

| People | 30 days | 12 months | The first proposal (25, or 5 in 100 if that is more) |
| --- | --- | --- | --- |
| 40 | 3 | 5 | 25: more than half the church |
| 70 | 3 | 7 | 25: more than a third |
| 200 | 10 | 20 | 25 |
| 500 | 25 | 50 | 25, every month again: 300 a year |
| 1,000 | 25 | 100 | 50, every month again |
| 5,000 | 25 | 100 | 250, every month again |

- **Why two windows.** With one of 30 days, 3 a month are 36 a year, half of a church of 70. With the second it is 7.
- **Why a lowest number.** 5 in 100 of 40 people are 2. Then a couple who moved away would already need keyholders.
- **Why a highest number.** In a large church one keyholders' yes for a whole clean-up costs little. Without it 250 people could go in an
  afternoon.
- **Where it is counted.** Core has one table of final deletions, with a person's reference, the day, and why. The step that ends "scheduled
  for deletion" locks it, counts both windows, and goes on, or leaves the deletion where it is. Each module's deletion, a merge's loser, an
  import and an emptied kind go through this one step. It writes the row in the deletion's own transaction (0083 §1). A person who is in it
  already for this window isn't counted again.
- **The order** is the one in which they were deleted. What doesn't fit waits, and is looked at again each night.
- **A yes** covers a fixed list with its digest. A deletion that comes later isn't on it. After a no the list stays as it is, and can be
  brought back or asked for again.
- **What the copy off the server holds** (§5) includes the count, so a restore or a move doesn't empty it. The rows end after 365 days.
- **A person's own request** has a kind of its own, with how the person was recognised (0157). It isn't in the count. Nobody can relabel a
  deletion as one. Whose record is waiting can still ask: a new request, which goes ahead at once, and the history shows both.
- **An import that is taken back:** only people whom that import made, whom nobody has changed or used since. Whoever was there before isn't
  touched by taking it back.
- **Accounts** are counted by themselves in the same way, against the number of Accounts.
- **What it can't do:** stop a module's own code from removing rows in its own tables (0153). The module kit's test refuses a module that
  does, and the nightly comparison of Core's references with the module's rows shows it.

**Tests:** each of these reaches the limit and then waits, alone and mixed with the others: one administrator, two, a member of staff; two
modules; an import that leaves people out; one that empties fields; merges of people who differ; the API and the terminal; 3 a month for a
year; people added first, 89 and 91 days before; a restore and a move in between. And each of these never waits: one person's deletion at
the click; a person's own request, also with the limit used up, and also for a record that is already waiting; the end of a period; an
import taken back.

## 1b. The right to give

- **Stored** as a row of its own: who, which permissions or roles in the version they had, which place, until when, from whom. It is never
  read off what somebody holds.
- **Given and taken** through 0076's administration service, by an administrator. A right to give doesn't include giving that right.
- **What `core.authorization.roles.assign` and `grants.manage` mean from here** (0076 §6, 0091, 0095): held without limits they are
  authority over the church (above), and only administrators have that. Everybody else has rows of this kind, for one ministry or for the
  whole church, and nothing beyond what the rows name.
- **What stays from 0076 §6:** the place has to cover the target, nothing is given for longer than the right lasts, and revoking never needs
  holding.
- **The comparison** (0154 §5) looks at two sets for the one who makes a change: what they can open, and what they can give. It runs in the
  change's transaction, for roles, assignments, grants, invitations, imports, restores and updates.
- **"Owes the right":** the chain from the row back to who gave it. If the one who asks is anywhere in it, that yes doesn't count.

**Tests:** somebody who only opens can't give, agree or make a rule that gives; somebody who only gives can't open; giving to oneself by
each way of 0154 §5's table; a right to give that grows because a role grew, or because a permission brings another; a helper made for it;
the 72 hours of 0154 §5 where somebody is there who may no longer agree; two who give each other the right; the same through the API, the
terminal and an import. And: a ministry leader adds and removes a volunteer in one step, with keyholders named and none of them asked.

## 1c. A sign-in that somebody else changed

- **One function in Core** changes a sign-in for somebody else: address, password, second step, passkey. In its transaction it ends every
  session, remembered device, open link and answer to 0165's question, stops running exports, and marks the Account as resting, with who did
  it. A test lists every way to change a sign-in and fails for one that doesn't go through it, as 0131 §7's does for signing in.
- **A new password by mail** sets the same mark when the Account has no second step.
- **While it rests,** the evaluator answers no for every permission that opens a protected kind (0156 §1), the person's own page and copy,
  every right to give, and every yes that the Account could be asked for. It reads the mark in the same transaction as the permission, so
  pages, lists, searches, exports, jobs in somebody's name and other modules' calls all meet it. The permissions themselves stay as they are,
  and nobody has to give them again.
- **A proof** is checked against when it was set up: a passkey, an app or recovery codes from before the change, which the change didn't
  remove. One made afterwards proves nothing.
- **A confirmation** covers what the one who confirms may give, and that part comes back. `sensitive` and `safeguarding` ones need both
  rights, as always (0162 §3a). Who owes their right to whoever made the change can't confirm (§1b), and after a new password by mail neither
  can whoever last changed the mail server.
- **The mark** is an entry, so it is in the copy off the server, and a restore sets it again (§6).

**Tests,** for each way: address, password, second step and passkey changed by an administrator, by an import and at the terminal, and a new
password by mail with and without a second step. Before the change the Account reads, exports and gives. After it: reading a page, a list, a
search, an export, one that was running, giving, and agreeing to somebody else's access are refused, and Signage and the rest work. An old
session, an old link and an old answer to 0165's question are refused. After 72 hours and after 90 days it is still so. An old passkey or a
recovery code from before brings everything back, a new one nothing. Whoever made the change can't confirm it, nor through a second Account,
nor through a helper who owes them their right. Somebody who may give in one ministry brings back that ministry only. The person's own page,
their history and a copy of it are refused and come back in the same tests as what staff read, export and give. Signing in and the Account's
settings work all along. Where somebody else can confirm, no keyholder is asked. A backup from before the change is restored: it rests again.

## 2. Threats, and what stops each

| Threat | What stops it | What is left |
| --- | --- | --- |
| An administrator's Account is taken over | It can ask, never agree. It has no way to anything of §1's last table alone | Everyday work: screens, ordinary accounts. Two keyholders pause it |
| An administrator turns hostile | The same | What they already know, and what they may open |
| Somebody takes over an Account by changing its sign-in, or by reading its mail | It gets in, and opens nothing about people (§1c) | Everyday work without people's information. A confirmation by somebody who was deceived |
| The API is taken over | Its login can't write what is protected. A request it makes up is shown to a person as it is, and needs their key | It holds the keys that open information (0168), so it can read, and it can refuse to work. It can't show a yes for what it did |
| A module's code, in the API's process or the Dashboard's page | As the API. A yes from the Dashboard's origin is refused | The same |
| Somebody calls the process directly | It believes nothing it is told. Each change starts from its own read of the database, and needs a yes for exactly that | |
| A yes forged, used again, or used for something else | A key on the current list, a digest of the change, an id used once | |
| Two changes at once | The head of the list is locked for each. The second finds another number and is refused | It is asked again |
| Destroying in small steps, by several people or in several ways | One count for the church, in two windows (§1a) | The limits themselves |
| Taking keyholders away until nobody can agree | Never fewer than two. Never by one person | |
| Somebody spreads access on | Opening never includes giving (§1b) | What the ones with the right to give decide |
| A thief with a page | A second person's yes, 72 hours, everybody told | |
| Whoever restores an old backup, with a list of keyholders that is genuine and old | §6: nobody on it counts without a place that shows what came after | |
| Tired keyholders who agree without reading | Few requests: §1. Each says in words what changes | |
| Losing the keyholders on purpose, to begin again in a new installation | 0162 §6a: no permission, no information and no history come over by themselves, and the new one needs two keyholders before anything about people | What somebody may export anyway |
| Whoever controls the server | Nothing in the product. What was signed and copied stays | Everything. Said in the guide |

## 3. The process

- **Name and place:** `governance`, a container of its own from Ekklesia's image, with its own entry point, no module storage, no Docker
  socket, no encryption keys except the one for its own columns, and a read-only root.
- **Database login** `ekklesia_governance`, made like 0084's others.

| Table or column | API's login | Governance's login |
| --- | --- | --- |
| Keyholders, keys, the list, yeses, carried-out changes | Read, without email addresses | Read and write |
| Requests | Add, withdraw its own | Read and write |
| The church's name | Read | Read and write |
| **Authority over the church:** one row for each person | Read | Read and write |
| Whether an account is active, paused or protected | Read | Read and write |
| The settings of §1's number 6, and the yes for destroying | Read. May only make them stricter, through a function | Read and write |
| Audit | Adds entries | Adds entries |

- **Authority is a row, not a sum.** The evaluator gives a permission that is marked as authority only to somebody with that row. A role
  that contains one yields nothing without it. So the indirect ways of number 2 don't have to be found one by one.
- **Ordinary status changes** go through the same process without a yes. It refuses those for administrators and protected accounts.
- **What the API must do by itself,** destroying for example, asks for the carried-out change's row with its yeses, **twice**:
  1. **before the deletion's transaction** (0083 §1), when "scheduled for deletion" ends. Without the row the records stay as they are and
     can be brought back. This is the check that matters for people: once that transaction has committed the records are gone, and a key
     that still exists only helps a backup;
  2. **when the destruction is decided** (0168 §3), beside the holds. So a way that missed the first check still doesn't destroy a key.

  A taken-over API can skip both. Then no such row exists, and the verifier says so.
- **Its page** is a small one without the shell: own HTML and script, a strict content policy, no third party, can't be framed. It looks
  like the rest. The name and logo come from the branding as data.
- **How it is reached from inside:** at a name of its own under the inside address where there is a certificate for it, otherwise at a port
  of its own.
- **From outside:** by a second public name, behind 0161's gate, checks and permit. 0161 has one public name today, and leaves a second one to
  a decision of its own. This is it, with a part of its own in §9. **Until that is built the page is reached from inside only.**
  - **It stands beside the Dashboard's name, never below it:** `keyholders.example.org` next to `ekklesia.example.org`. Cloudflare's
    included certificate covers a domain and the names [one level below
    it](https://developers.cloudflare.com/ssl/edge-certificates/universal-ssl/limitations/), so `keyholders.ekklesia.example.org` would need
    a paid one. No church has to buy that.
  - **In 0161's list of names it follows the Dashboard's entry:** it closes with that one, whatever the reason, and nobody opens it by itself.
  - **It has 0161 §6's three entrances for itself:** the page, the waiting page, and the trial. The gate goes by the name that a connection
    asks for, and never sees a path. So the entrance for the page leads to the governance process and to nothing else, neither the API nor the
    files, and refuses a request for any other name. The process answers for its own list only, and only while the permit names what runs, as
    the API does. The Dashboard's entrances don't lead to it.
  - **What proves it:** at this name every path of the API, of the files and of the Dashboard is refused, and at the Dashboard's name every
    path of the page. When the Dashboard's name closes, a connection to the page ends within the same two seconds. The page's name, asked for
    at the Dashboard's entrance, gets nothing, and the other way round.
  - The owner sees and confirms the exact name before it opens (0104 §6). **It is chosen for good:** once a key was made for it, another
    name means new keys for everybody.
  - **The keys belong to this full name, not to the church's domain** (the WebAuthn RP ID). Otherwise the church's website, or the
    Dashboard, could ask for the same key.
- **What it answers without a sign-in** is a reviewed list like 0161 §7's, of its own, because the page isn't the API: its own files, the
  church's name and logo, and a request that somebody with a link opens. Each has a limit for one network and one for all together. It never
  says who the keyholders are, or whether a request is open, before a key was used.
- **While the public address is closed** (after a restore, when a condition isn't met): keyholders agree at the church, with their key for
  the inside address or the page. The mails say which of the two works now.

## 4. How a yes is made

1. The process writes the change down in one canonical form:

   ```text
   { v: 1, installation, generation, operation, id, about, from, to, listNumber, targetVersion, asks, ends }
   ```

2. Its SHA-256 is the WebAuthn challenge. The page shows the same fields in words, which the process makes.
3. The answer is accepted when all of it holds:
   - the key belongs to a keyholder on the list `listNumber`, not on hold, who doesn't gain by it and isn't linked to who does;
   - `type` is `webauthn.get`, the origin is exactly the page's own, the hash of its full name (the RP ID) matches;
   - the person was verified (`UV`), not only present;
   - the signature is right, and the challenge is this change's digest, made again from the database;
   - `ends` isn't over.
4. The yes is stored with its whole answer, so anybody can check it later, a restore too.
5. With the second yes the change is on its way: announced, completed, carried out (§5). Before it is completed all of 3 is done again for
   **both** yeses, under a lock on the head and the target. Carrying it out uses no yes any more: one transaction writes what was completed and
   the audit entries, and marks the id as used. What takes authority away goes the other way round: here first (§5).

- **An administrator's request** carries no yes. **A keyholder's own** is made on the keyholders' page and is the first one.
- A synced passkey has no counter that means anything. One that goes backwards is recorded and stops nothing.
- Attestation isn't asked for: it names the maker of a device and proves nothing about a person.
- **The page's code:** 32 characters without 0, 1, I and O, 160 bits. HKDF-SHA-256, with the installation's id and the page's number, makes
  an Ed25519 key in the browser. The server knows the public half only. It signs for one operation, "a new key for this keyholder", and
  nothing else. After a restore it shows nobody to be a keyholder.

**Tried on 2026-12-30,** in Chromium with a virtual authenticator:

| Tried | Result |
| --- | --- |
| A yes on the page's own origin | Signature, origin, verification and digest are right |
| The same yes for another person's name | Refused: another digest |
| A yes that a page on the Dashboard's origin asked for, same host name | The signature is right, the origin isn't. Refused |
| A page's code signs | Right for its operation, refused for another |
| The address changed | The browser refuses the passkey. The page's code works |

Not tried: Safari, Firefox, a real iPhone or Android phone, a real security key. That comes first in 26b. Without a cloud: Apple keeps
passkeys on the device and syncs them [if the Passwords app
does](https://support.apple.com/guide/platform-support/use-passkeys-in-iphone-and-ipad-sup742154734/web); that one can be made with iCloud
turned off is to be tried on a real iPhone. On Android 14 and later [other password
managers](https://developers.google.com/identity/passkeys/supported-environments) can keep them too.

## 5. The list, and the state of the keyholders

- Numbered from 1. Each entry: number, the digest of the one before, who is on it with which public keys, and the yeses that made it. Number
  1 has a yes from everybody on it. **Checking it** needs nothing but the list itself.
- **What two keyholders decided** is an entry of the same kind: the change, its digest, its yeses.
- **One row of numbers in each place.** Everything written there has the next number: a change, its decision mark, an end, a place that is
  taken out, and a restore that takes over (§6). **A place gives each number once:** writing one that is there already is refused by the place
  itself, in one step, also when two write at the same moment. Setting up a place tries that with two writers, as it tries to delete (0155
  §11). One that can't do it may keep the history, and isn't one of the places meant here.
- **Order of a change.** It has four states. The page names them, and never says one for another:
  1. **Announced:** checked, written into every place that is set up, one after the other in the order of the list, and read back from each.
  2. **Decided:** a transaction under the lock on the head checks everything again and signs a **decision mark.** The mark goes into every
     place in the same order. **It is the one point that decides:** from here on nothing makes the change void, on this server or in a restore,
     but for a place that is given up (§6).
  3. **Kept everywhere:** the mark was read back from every place. Only then a second transaction under the same lock carries the change out in
     the database.
  4. **In effect:** a look into every place that began after that transaction shows that no other server has taken over (§6, "Only one active
     server"). Only now a check goes by the change, and only now it is called done. Until then every check goes by what held before.

  **Nobody gets anything by a change before the fourth.** A mark in one place proves the second and no more: not that the other places have it,
  and not that the change was carried out.

  If a place refuses a number, the process reads what stands there first. If the server stops in between, it goes on from what the places have.
  **Without its mark a change counts nowhere,** however many places have it and however recent they are. It is the same for all seven things,
  the list of the keyholders included.
- **The history is what is settled,** and nothing else: decision marks, ends, and what each generation begins with (§6). Each of these is
  signed with its generation's key, the first of which stands in the first list, and names the digest of **the settled entry before it,** not
  of whatever stands before it in that place. A mark also names the digest of its change. An end also names the change that it makes void, if
  one was only announced. So two places can differ in what was only announced and still show the same history, digest by digest. Nothing in a
  place is ever rewritten.
- **One function reads it,** for the running server, a restore and the verifier. It takes what is settled from every place that can be read,
  puts it in the order of the digests, and shows what is left over as "never counted". Two entries that follow the same one are a contradiction
  (§6).
- **The head** is one row in the database. Three transactions lock it for a moment: the one that signs a mark, the one that carries a change
  out, and the one by which an end takes effect. Nobody holds it while something is written to a place. So there is one order among the three,
  and it decides, not when something arrives in a place.
- **While one place can't be reached** nothing protected changes, except to take authority away (below). A place is taken out by a change like
  any other, in all of them, itself included, and from then on it shows nothing. If it is gone, more than half of the keyholders, and at least
  two, agree to go on without it. That counts after 30 days, and only if it hasn't answered until then. Any keyholder can stop it until then.
  The request says what it means if the place is only out of sight (0162 §10). More than half, because two such groups always share somebody: a
  second installation can go on only if that person says yes twice. **If the list itself is being changed just then,** announced or decided, it
  takes more than half of the list before that change and more than half of the one after it, so that this holds also where one side knows of
  the change and the other doesn't. Who is on both counts in both, with whichever of their keys. With three keyholders the two who stay are
  enough. With two it takes everybody on both lists. If the place answers later, it gets the entry first.
- **What takes authority away has another order:** an administrator's end or pause, a key on hold, the key of a keyholder whom two others
  replace, and giving up one's own administration, which needs nobody's yes (0162 §3). Whoever leaves and agrees to who comes next keeps their
  key until that one counts. Where a request does both, the end is an entry of its own and comes first.
  1. **In effect here:** one transaction under the lock on the head, with the yeses where any are needed. From its commit on, the person or the
     key is refused in every check, open sessions and open requests included. **A change that is on its way and has no mark yet is made void by
     the same transaction,** whatever it is.
  2. It goes into every place, before anything else but the mark that it follows. It is tried again until it is there.
  3. **Safe for a restore,** and done, once it was read back from every place. Until then the page says "in effect here, not safe for a restore
     yet: the storage hasn't answered since 14:03", and nothing that gives, lowers or destroys is carried out for anybody. More can be taken
     away, here and wherever §6 says that nothing protected changes.
- **A change that an end met on its way:**
  - **Without a mark** it is void. No mark is ever signed for it, because the signing takes the same lock and sees the end. A write of it that
    was held up may arrive in a place late, even after the end. It is an announcement without a mark, and counts for nothing. Whoever still
    wants it asks again once the end is safe for a restore, with new yeses.
  - **With a mark** it was decided before the end: every place had it, and both yeses held. So it comes first, in every place and in each
    restore, and the end follows on it. It is carried out only once the end is safe for a restore, in one transaction with what the end took,
    so it brings nothing back. If it was carried out already and isn't in effect yet, it waits for the same. If a key was put on hold that had
    agreed to it, everybody on the list is told which change that was.
- **An end is never void.** One place that has it is enough for it to hold in a restore, and the others get it from there.
- **If a newer generation has taken the places meanwhile,** the old installation can't bring its ends there any more, and it closes (§6).
  Doctor on that server names them as in effect there only. They are asked for again in the new one, which asks everybody on the list anyway.
- After each change of the list every keyholder gets it by mail, with its signatures.

**The state** (0162 §7) is worked out each time, from what is proved:

| Counts as somebody who can agree | Doesn't |
| --- | --- |
| On the list, not on hold, a key for the inside address, used within 12 months. A missing key for an open public address is *Needs attention* | Never used since it was made, older than 12 months, only a page |

*Ready:* three or more who count. *Needs attention:* two who count, or something from 0162 §7's second row. *Not ready:* fewer than two. A
check-in is a signature over "check-in", never over a change, so it can't be mistaken for a yes.

## 6. After a restore

| What is known | Who counts |
| --- | --- |
| A place off the server is **complete** (below) | Everybody on the newest list that is settled there (§5), whatever the backup says. A change that stands there without its mark counts for nothing. What they can agree to before the restore has every place is below |
| Two places contradict each other, and one is complete | Who is on the last list on which they agree, and whom no later entry of any place ends. Two of them say which is right |
| Every place that can be read has been silent for 30 days or more, or the present time can't be confirmed | Nobody. An entry that ended somebody may be missing |
| No place can be read | Nobody, also when all on the restored list confirm with the right keys and pages, and however long they wait |
| The same, and somebody shows a newer list from their mail | Nobody. It proves that the restored list is old, not that it is the newest itself |

**Complete** means two things:

- **Whole:** the place's history fits the chain, every other place, every anchor and every signed list that is known, and nobody had taken it
  out.
- **Recent enough:** its last sign of life (0155 §11, one each minute) is less than 30 days old when the restore takes it over. The present
  time counts only when something outside the server confirms it, as in 0155 §11.

**The proof needs no moment at which the old server stopped.** That can't be known: the newest record that survived only shows that it still
ran then, and what whoever restores says shows nothing. The old installation can't have done anything later than now. If it was done, a removal
or a hold had to be in this place too, or the place had to be taken out, and that takes 30 days in which it doesn't answer. Those days stand in
for nobody's yes. They only make sure that an older place can't be taken for a complete one.

**What can be missing** is an end that was in effect on the lost server and not safe for a restore yet. The page said so to whoever asked for
it. The restored one can't know of it, so it says from when on something can be missing: the place's last sign of life.

- **Everybody on the list is told at once and asked.** An end is asked for again in the usual way. One key alone agrees to nothing.
- **An administrator's authority over the church rests** until two keyholders who count confirm the administrators, once and all together.
  Everyday work goes on.
- **Only a proof of the end makes that unnecessary:** a planned stop, whose last line is in every place, or the very disk that the newest sign
  of life names, by 0177 §6's rules. That disk shows what was still waiting. Every place can be whole, and an end that none of them has is
  missing all the same. Places that fell silent in the same minute are no proof, and nobody's word is. 0177's first level says the same (§5),
  though it lets other things come back by themselves. It takes two people a few minutes. Meanwhile everybody works with the permissions there
  are, and only what needs authority over the church waits.
- **What that disk shows** is taken over, because it only takes away. It is no place (0155 §11), and never shows who is a keyholder.

### Taking over

A restore that goes live begins a new **generation.** Its entry holds the generation's number, a key made for it, the confirmed time, and up to
which number it has read in that place. Every later entry is signed with the key of its generation, and each yes names it (§4).

1. **One place after the other, in the order in which the list names them,** the restore reads to the end and writes its entry as the next
   number. If the old installation was faster, it reads what came and takes the number after that. If another restore was, it stops there. This
   entry only takes the number. It isn't settled yet.
2. **What is settled before the restore's entry is included,** from every place: decided changes whose two yeses are right, and ends, also
   one that only a single place has. **A change without its mark isn't,** also if every place has it. The old installation can't complete it
   any more, because the first place that was taken refuses the mark its number. Whoever asked for it is told and asks again. An entry of an
   older generation after a newer one has begun is ignored and shown as a finding.
3. **It is complete when its entry is in every place that is set up.** Then it writes one more into each, the same everywhere, which says what
   it begins with: the list, everything that was included, what never counted, and the digest of the history up to here. The next entry follows
   on this one, so all places go on from the same digest, whatever was left over in one of them. With it a change whose mark only one place had
   is kept everywhere too. The restore carries such changes out in its own database, looks once more (§5), and they are in effect. From there
   on it can carry out protected changes, and only it.
4. **Until then** everyday work goes on, and nothing of §2 is carried out or comes into effect.

- **Two restores at once.** They meet at the first place both can reach, and the second one stops. Whoever still wants it begins a new
  generation, which ends the other one's in the same way, for everybody to see. A running installation can do that too, with the kit, if a
  restore was begun by mistake. If they can't reach a common place, neither is complete. **This is the limit of 0162 §10:** people aren't a
  place that gives a number once. If more than half agree on each side, somebody said yes twice, nobody stopped either within 30 days, and both
  go on. It shows as soon as the places meet, with that person's two signatures. Then neither side carries out anything protected, and the row
  above about places that contradict each other holds.
- **A trial** (0102 §15's proof, 0155 §11's drill) reads and writes no entry. Nobody counts in it.
- 26c-3 makes taking over possible by itself, from any computer with the kit. A church that waits for a new server does it first and keeps
  within the 30 days.

### With only some of the places

A restore that reads only some places can't know what the others have. So it says what it knows, and gives nobody anything by it:

| In the place that can be read | What that proves | What it doesn't prove |
| --- | --- | --- |
| Nothing is on its way | This is the list. Nothing later was in effect anywhere, because that takes this place too | Whether another place has an announcement, or an end that this one doesn't |
| A change, announced | It was in effect nowhere, because that takes its mark here too | Whether it is decided: another place may have the mark |
| A change with its mark | It is decided. Nothing can take it back | Whether the other places have the mark, and whether it was carried out or in effect on the old server |

- **In all three nothing of §2 is carried out or comes into effect,** whoever says yes and whichever list they are on: nobody becomes an
  administrator, no keyholder is replaced, nothing is renamed, lowered or destroyed. A yes to such a thing is refused, not kept for later.
  Whomever an announced or decided change names is shown as just that, and has nothing by it yet. What takes authority away goes on as always
  (§5).
- **Three things the keyholders can do meanwhile, because none of them gives anybody more than the complete place shows:**
  - *confirm the administrators* who are in it, once and all together, so that a church can work after a fire that took a storage with it. Two
    who count are enough, because no later list was in effect anywhere. If the list itself is on its way, both have to be on both lists;
  - *authorize the change of server* ("Only one active server"), the same two in the same way;
  - *go on without the place that can't be read,* which the maintainer agreed to (0162 §10): more than half, of both lists if the list itself
    is on its way (§5), and 30 days without an answer. So whomever only an announced or decided change names can never decide it without more
    than half of the list from before.
- **As soon as the other place is read, or given up,** the restore takes over to the end. Then there is one list in effect, and it can decide
  everything of §2.
- **If a place is given up as gone,** a change whose mark is in one of the others stays decided. One without is void, also if the lost place
  has the mark and turns up later. It was in effect nowhere. The request names it.

### Only one active server

*The maintainer, 2026-12-31, 00:06 UTC: Ekklesia enforces "a single active server wherever technically possible".* The lock on the head can't
reach from one server to another. What separates them is the number in a place, an authority that ends by itself, and a wait.

- **The number decides which changes belong to both.** The restore's entry was there first: the old one's mark is refused, so it never has it
  in every place, and carries out nothing. The mark was there first: the change is part of what the new generation begins with.
- **A generation has its authority from the places, and only for a time.** Every minute a server writes its sign of life into every place (0155
  §11), under the next number of a row of its own there, with a random value. It is the same sign as 0177's (§2), which also names the places
  in use, the computer and the disk. **Its authority ends 72 hours after the last sign that a place in use took and showed again,** counted
  from before it was written, by the longest of its clocks (0155 §11), the clock of a virtual machine's host among them. That holds also while
  no entry waits to be copied. It is the outage that 0155 allows, and not an hour less.
- **What ends with it:** what 0155 §11 stops at its limit, and everything of §2. It comes back with the next answer that shows no newer
  generation.
- **Between two signs** the server looks where 0155 §11 looks at its limit: when something is asked for, directly before it is handed on or
  written, and for each piece of an answer. If the last answer is older than 5 minutes, it asks the places first. If none answers, it goes on
  until the 72 hours are over.
- **As soon as one place shows a newer generation, the server has lost its authority for good.** Nobody signs in, nothing about people is
  opened or written, nothing is sent, and nothing of §2 is carried out or comes into effect. It says "Another server has replaced this one
  since 3 March, 14:20", and leaves a note in that place, under a name of its own, because the numbers belong to the new one. It can't give the
  place up, because the place answers. Signs, screens and what else has nothing about people go on. This generation never gets its authority
  back, whatever a place says later. The machine can be used again only as a replacement itself: with the kit, a new generation, and every rule
  of this section.
- **The same server twice,** as a clone or from a snapshot, has the same generation on both. The next sign of one of them is refused, because
  its number is taken, and there is another random value there. That one closes in the same way. An older snapshot always loses, because its
  next number is long gone. 0177 §6 has what else shows it, also while no place answers: the host's clock, and the number that the host gives
  each machine.
- **The new server lets nobody in and sends nothing for 10 minutes** after its entry in the last place that it can reach. By then every server
  that still reaches one of these places has asked it and closed. 5 and 10 minutes are first numbers. The second is always at least twice the
  first.
- **It opens nothing about people, one's own page included, before the old one's authority is over:**

  | How that is known | Who is asked |
  | --- | --- |
  | The old one was stopped as planned. Its last line, in every place, gives its authority up. If it is started again, it needs an answer from a place first | Nobody |
  | The very disk that the newest sign of life names is at hand, connected itself, with every place read that was in use. Or the restore runs on the very computer that it names. For a virtual server that is the machine with the same number, and no copy (0177 §6). Neither runs the old server any more | Nobody |
  | Its note: it has closed | Nobody |
  | **None of these.** Its authority has run out: 72 hours and 10 minutes since the last sign of life in the places, by the time at which the place took it, and a confirmed present time (0155 §11) | **Two keyholders authorize the change of server** |

  - **It takes both, the two and the time.** The two do it each by name, with their key, on the page on which they confirm the administrators.
    The page shows the last sign, when the authority ends, and that a paused virtual machine isn't off. They can do it at once. The time runs
    from the last sign and not from their yes, so part of it has mostly passed. If one of the first three turns up meanwhile, the wait is over.
  - An administrator can't do it, one keyholder alone can't, whoever restores can't by themselves, and no longer wait stands in for the two.
  - Signs, screens, the calendar and whatever has nothing about people don't wait, and may run on both for a while. 0177's questions go out
    once the two have authorized it. What is answered meanwhile is kept, and opens nothing before the wait is over.
- **So the two are never open at the same time,** as far as the old one reaches a place that the restore has taken, or reaches none. Once the
  new one opens something about people, what it takes away can't be used on the old one. **During the wait** it still can, on an old one that
  reaches no place, because nothing can tell it. So the page of the new one says with each withdrawal from when on it holds there too: when the
  72 hours are over.
- **A step that was held up on the old server does nothing:**
  - *a change, before its transaction:* the old one can still write it into its own database, hours later. It isn't in effect there. The look
    after it finds the newer generation or no place at all, and no check ever goes by it;
  - *a change, after that look:* then it was in the old database before the restore began. It is like everything else that held there, and ends
    with the authority;
  - *somebody's request,* allowed before the restore and held up until the new one has ended that very permission: the last answer is looked at
    again before each piece is handed on or written. It is too old, the place shows the newer generation or the 72 hours are over, and nothing
    is handed on, written or sent.
- **What Ekklesia can't verify:**
  - **A place that the restore can't read.** The old server may still have its answers from there, out of sight: both in a building without
    internet, for example, while the new one was set up somewhere else. Then the wait alone shows nothing, and the page says so. The two
    keyholders also confirm that this storage is gone or off, by its name. If both are wrong, two servers are open, each with the permissions
    that it knows, until the old one reaches another place. Nothing of §2 happens in either meanwhile, but for the limit of 0162 §10 once the
    place was given up.
  - **A virtual machine whose host tells it nothing.** The host's clock shows a pause, and the machine's number shows a copy and a snapshot.
    Both did so in a small QEMU machine that was put back with its memory, while the machine itself noticed nothing. On Proxmox it is to be
    tried before it is built. Where a host gives neither, setup says so, and nothing about people opens there while no place answers (0177 §6).
  - **One piece of an answer** that had passed its last look can arrive late, like a letter in the post. And whoever controls a server can
    change what runs on it (0084).

### Where nobody counts, and what is applied again

**Where nobody counts,** there is temporary administration (0162 §9) and everyday work. Nobody becomes a permanent administrator, no protected
change is possible, and access to people's information that the copy can't show waits (0155 §11). A keyholder, an administrator or a right to
give that only the backup shows can't confirm it. It ends when a complete place can be read after all. New keyholders are named only in a new
installation (0162 §6a, §10): this one offers no way to it, whoever asks.

**Applied again before anybody can sign in,** from the copy, in its order, and what gives only once it is kept everywhere: ended and new
administrators, keyholders, keys and pages; the rights to give; the count of deletions; marks and pauses; the name; the seven things' settings;
destroyed keys; ended accounts and sign-ins of administrators and protected accounts; accounts whose access rests (§1c). Each table that holds
one of these is on 0167 §11's list, and a test fails for one that isn't. **Without a complete place** an administrator from the backup starts
without authority over the church, and does everyday work.

**What was to be destroyed and isn't yet** waits, though its mark is there and two keyholders agreed: a legal hold can be what was only waiting on
the lost server. It is destroyed once whoever may place holds has looked at it, by 0177 §5. The yes of the two stands and isn't asked for again.
Only a proof of the end makes that unnecessary, as for the administrators.

**The recovery tests of task 21a,** each run after a restore, each with one person who counts and one who doesn't, expecting "not two":

1. somebody removed after the last anchor, in every copy;
2. the same, in only one of two copies that contradict each other;
3. somebody replaced, and somebody put on hold, in the same two ways;
4. **a genuine list that is old:** two on it were replaced after the backup, and nothing that can be read says so. Its signatures are right,
   all of its people confirm with the right keys and pages, and 72 hours and 90 days pass. Nobody counts, no administrator becomes permanent,
   nothing about people opens, and no naming can be started. The same with a place that was taken out, and with a newer list from somebody's
   mail that isn't the newest either. Then the complete place is connected: the people on its newest list count, and nobody else;
   - **a place that is old and valid,** silent for 31 days, with nothing that shows what came later, while whoever restores says that the server
     stopped a day after its last sign of life: nobody counts. Silent for 29 days: its list counts;
   - the present time can't be confirmed, or the server's clock was set back: nobody counts;
   - a place goes silent, the keyholders agree to go on without it, and somebody is replaced: refused until 30 days are over, also when the
     clock is moved;
   - **a hold that was safe for a restore one second before the server stops:** that person doesn't count, with the key and the page in their
     hand;
   - **each kind of end while a place can't be reached:** refused here from its commit on, in open sessions too, and shown as not safe for a
     restore. Nothing that gives, lowers or destroys goes through for anybody, and a second end does. The place answers again: the ends are the
     first thing in it, in their order. The server is lost before that: the restored one names the time, asks everybody on the list, and the
     administrators' authority rests until two keyholders confirm them. With the very disk at hand the end is in effect again without a
     question, and the administrators go on. With a new disk in the same computer and every place whole, they still rest until the two confirm
     them, and what two had agreed to destroy is still there until the question about holds is answered;
   - **a change that was only announced,** in one place, in some, in all: it counts in no restore, also not with a single place that is whole
     and a minute old. With its mark in one place it is shown as decided, and nobody has anything by it. Once every place is read the others
     get the mark, and it comes into effect;
   - **the list itself, changed halfway:** a keyholder is replaced, with three and with two on the list. The server stops at each point below,
     with and without a hold right after it that no place has yet, and is restored from each place alone, with the others out of reach, and
     from all. **From one place alone** the page names the state as the table above has it, and these are refused, with yeses from the list
     before, from the one after, and from both together: making an administrator, replacing a keyholder, the name, lowering, destroying.
     Confirming the administrators and authorizing the change of server takes two who are on both lists. The yes of the new keyholder, or of
     the one who leaves, counts for neither. Going on without the others is refused with more than half of only one of the two lists, and
     before the 30 days are over. **After that, or with all places read,** exactly one list is in effect, the new one if and only if a place
     that was read has the mark. No restore finds a list that differs from what was called done, and none has fewer than two who count because
     of it;
   - **an end in the middle of a change:** somebody is to become an administrator. At each point (announced in the first of one, two and three
     places, announced in all, mark signed and nowhere yet, mark in the first, mark in all, carried out, in effect) a key that agreed to it is
     put on hold, or whoever asked for it is ended, or somebody quite different is. Without a mark the person never becomes one. With it they
     do. If the end came before the change was in effect, that is only once the end is safe. The end holds in any case. The same with the
     church's name and with a lowered protection. Then the server stops, and is restored from each place alone and from all: what has no mark
     takes effect nowhere, and nothing comes back whose end was safe;
   - **a write that arrives late:** the announcement is held up and arrives after the end took effect, after the end is in that place, and
     after the next change is done. Nothing counts by it. A mark that is held up is in that place before the end is, or the end isn't written
     there;
   - **the same moment:** an end against the signing of a mark, and against carrying out, many times over: always one order, and never a change
     carried out after an end that isn't safe yet;
   - **the next entry after such a leftover:** one place has the announcement and another one doesn't. The end, the next change and a restore's
     beginning name the same digest in both, and the verifier shows one history and the leftovers beside it;
   - **taking over in the middle of a change:** the old installation is stopped, and continued, at each of the same points, while a restore
     takes over between any two of them. Each time the change has its mark and is in the new generation, or it is void on both sides. The same
     with a key put on hold in place of the change, which stays in effect on the old one;
   - **the old server goes on after it was replaced:** somebody is to become an administrator, and may open people's information besides. The
     old one is held up before the transaction, inside it, between it and the look, during the look, and after it. The restore takes over,
     completes, lets people in, and **ends both** for this person. Then the old one goes on. The change is in effect there at no time, or was
     before the restore began. This person's requests, held up on the old one after they were asked, after they were allowed, and between two
     pieces of an answer, open nothing, write nothing and send nothing. The first look closes the server for good, also when that place is
     taken away again afterwards;
   - **the old one reaches no place,** and works on. On the new one nothing about people opens, for no role and on nobody's own page: not after
     the yes of two keyholders before the 72 hours are over, not after the 72 hours without the two, nor with one keyholder, an administrator,
     whoever restored, or somebody who doesn't count, and not after 90 days. At every moment, with the clocks as far apart as 0155 allows, at
     most one of the two opens something about people. A permission that is ended on the new one during the wait can be used on the old one
     until its 72 hours are over and not a minute longer, and the page said so. The same with an old one on which no entry waits, one that is
     restarted, and one whose clock is set back;
   - **the storage in the building goes on with the old one, and the restore reads only the outer one:** the page names that storage, and it
     stays closed without the two keyholders' word about it. With a wrong word, what is open on both is what §6 names, and nothing of §2;
   - **a virtual machine** is paused for an hour and for a week, with and without a place, cloned while it runs, and started from a snapshot
     with and without its memory: never two that open something about people beyond the rules above, on Proxmox and on one other host;
   - a server that was stopped as planned is started again without a place: it opens nothing about people. An old image, the other half of a
     mirror and a virtual copy are offered as the disk: they end no wait, and it takes the two and the 72 hours;
   - **an outage of 71 hours** of every storage on a church's only server: nothing closes but by 0177 §4. One of two storages is out for a
     month: nothing closes;
   - **two restores at once,** from the same backup, with every order in which they reach two and three places: exactly one is complete. With
     each reaching only a place the other can't: neither is, and after 30 days only the one to which more than half agreed;
   - **two overlapping groups of more than half, one on each side, with one person in both:** the request on each side names the limit, one
     keyholder who stops it on a side ends it there, and a yes is refused where the same person's yes to the other side is known. With nobody
     stopping it both go on, as 0162 §10 says. Once the places meet, neither changes anything protected, both histories stay, and nothing is
     merged by itself;
   - when one breaks off after its first place: nothing protected changes in it, and a new one can take over;
   - a place that gives a number twice: refused at setup;
   - a trial of a restore: no place has a new entry, and nobody counts in it;
5. somebody whom only a disputed part names;
6. a page or key that was replaced after the backup was made;
7. **an administrator who was ended after the backup:** no authority, with and without a copy;
8. **a name, a mark and a raised protection from after the backup:** as they were last, not as in the backup;
9. **the history after the backup:** still there, and longer than before, never shorter;
10. temporary administration that tries to start the naming, to choose who takes part, and to add a keyholder who then agrees to its
    permanence;
11. a release that doesn't know keyholders, started on this database: refused.

**A new installation** (0162 §6a). No tool for it is part of tasks 25 to 27. These tests belong to what exists, exports, imports and setup,
and to any such tool later:

1. fewer than two keyholders left: nobody can export, open or give more than the day before, neither an administrator nor the server's
   operator with the kit, in the product;
2. an export by somebody who may not open a kind of information, or part of a list: that part isn't in it, and what is in it is in the
   history, person by person;
3. brought into a new installation: nobody can open it by having brought it in, or by a permission given to oneself at setup;
4. a file that names roles, permissions, rights to give, protected accounts or keyholders: refused, or those parts are ignored and named;
5. a new installation without two keyholders: nothing about people comes in;
6. a class, a level or a period lower than in the old one: refused;
7. an old history with a gap, with a changed entry, or shorter than its last anchor: taken over with that finding named, never as whole;
8. the handover of the history opens nothing else: with what it gives, no record of a person in the old installation can be read;
9. a person asks who opened their information: entries of the old and the new installation, or the gap, named. Somebody with the same name or
   address gets none of them. A restricted entry stays restricted;
10. a file from before an erasure: the person doesn't come back;
11. an erasure in the new one while the old one is kept: not called complete until it is done in both;
12. an opening in the old one after its last entry: refused, or the handover counts as not done;
13. what a legal hold covers: goes along with its hold, or stays;
14. an ordinary export brought in: the history says from which installation, and that its history isn't here;
15. `discard` on an old installation that had an Account: refused.

## 7. Mail, and without it

- Told by mail and on the page: a request, a yes, a no, an end, each wait's start and its last day, a recovery at the server, a changed
  list, an overdue check-in.
- Mails say what it is about, never why, and never hold a link that agrees to something. They say where to go.
- **Without working mail** nothing is loosened. The one who agrees sees who couldn't be told, and is asked to call them.
- A new administrator's link goes by mail, or as a code to scan. It is good for one hour, for one use.

## 8. The plan's fourteen questions

| Question (D7) | Answer |
| --- | --- |
| 1. Threats and operations | §1 and §2 |
| 2. What a keyholder is | A record of its own. A phone or a security key. Mail for telling them |
| 3. Independent people, and the life of a key | 0162 §5 to §7 |
| 4. The boundary | §3 and §4 |
| 5. 0077 §6 | 0162 §5 and §9 |
| 6. The last administrator, and enough keyholders | Two agree to the first. Never fewer than two of the second |
| 7. Readiness | Two named, and not "Not ready", before real people's information. None for screens only |
| 8. The name | Protected account. Information is never called "protected" in the interface |
| 9. 0078's approvers and custodians | A keyholder is one of those who may agree to somebody's own access. Custodians stay what they are |
| 10. Asking again | A key with user verification counts as it, for what it signs |
| 11. Before activation | Reasons from a list |
| 12. Without mail | §7 |
| 13. Limits | 0162, Consequences |
| 14. Development | Made-up keys, marked on every page, refused in production |

## 9. Order of the work

| Part | What | Release |
| --- | --- | --- |
| 25 | The host command with the kit's code, and its 24 hours. It asks "was a keyholder ever named?" and knows the answer "can't be shown" | 0.2.18 |
| 26 | The last administrator | 0.2.18 |
| 26b-1 | Tables, login, process, its page with nothing on it, the way to it. Real phones and a security key tried first | 0.2.19 |
| 26b-1b | The second public name behind 0161's gate, its list and limits. It can come later than the rest: until then, from inside only | 0.2.19 or 0.2.20 |
| 26b-2 | Naming, keys, pages, the list | 0.2.19 |
| 26b-3 | Requests, yeses, carrying out. Authority as a row. The name | 0.2.19 |
| 26b-4 | Protected accounts, and lowering a protection, on every way of §1 | 0.2.19 |
| 26c-1 | Bringing back an administrator, and the pause | 0.2.20 |
| 26c-2 | A lost phone, replacing, check-ins, the state, mails | 0.2.20 |
| 26c-3 | Restores, with the copy off the server (0155 §11 is built in the same release), only one active server (§6), and their first step by itself | 0.2.20 |
| 26c-4 | Making accounts active and inactive in Settings | 0.2.20 |
| 27a, 27b | The state as part of the readiness | 0.2.20, 0.2.21 |
| 23, 24 | The right to give, as a row of its own, in place of "holds what one gives". So 0162 has to be accepted before these two are built | 0.2.17 |
| 26d, and each other way to change somebody's sign-in | §1c. A way is offered only with it. Before People is used for real it is a condition, not an improvement for later | from 0.2.18, with the first such way |
| 48a | Destroying what a module left, and the count of §1a (0157) | with 0157, before People is used for real |

Until 26c-3 nothing two keyholders decided survives a restore, so until then only invented people may be in an installation. That is so
anyway (0160 §2).

**0.2.19 is the fullest release.** If it has to be split, 26b stays together (except 26b-1b) and something else moves.

## 10. Left open, and decided with the part that builds it

1. **The limits of §1a** are reasoned, not measured. Another number is a decision that amends 0162. So are the 30 days of §5 and §6: fewer, and
   a church has less time to begin a restore. More, and a storage that broke stops protected changes for longer.
2. **"Who gives it can't owe their right to the one who asks"** (§1b). In a church with one administrator that leaves only keyholders for
   the administrator's own access. Intended: 0154 §5 wants somebody independent.
3. **A port or a host name** for the page inside. A port needs no second certificate, and some guest networks block it.
4. **Phones on an installation inside the church only** have to trust its certificate first (#428).
5. **Going back to an earlier moment** (number 7) is here because it throws away what everybody did since. 0163 decides about the code that
   comes back with it.
