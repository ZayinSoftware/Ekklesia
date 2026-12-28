# Swiss requirements

ADR 0154 measures Ekklesia's design against Swiss data protection law. This maps each provision to what Ekklesia
does, what is proposed, and what only a church can do.

**What this is not.** It isn't legal advice, a certification, or a statement that a church using Ekklesia obeys the
law. It was written by engineers from the official texts. Points marked **⚖** need a lawyer before anybody relies on
them. Meeting Swiss law doesn't mean meeting any other country's.

## Sources

Read on 28 December 2026, the acts in the official English versions, the logging recommendations in German, because no
English 1.1 was found. **Only the German, French and Italian texts have legal force.**

| Source | Version |
| --- | --- |
| [Federal Act on Data Protection](https://www.fedlex.admin.ch/eli/cc/2022/491/en), FADP, SR 235.1 | [As of 7 July 2025](https://www.fedlex.admin.ch/filestore/fedlex.data.admin.ch/eli/cc/2022/491/20250707/en/html/fedlex-data-admin-ch-eli-cc-2022-491-20250707-en-html.html). Articles 1 to 32 and 60 to 66 |
| [Data Protection Ordinance](https://www.fedlex.admin.ch/eli/cc/2022/568/en), DPO, SR 235.11 | [As of 1 December 2025](https://www.fedlex.admin.ch/filestore/fedlex.data.admin.ch/eli/cc/2022/568/20251201/en/html/fedlex-data-admin-ch-eli-cc-2022-568-20251201-en-html.html). Articles 1 to 24, 46 and Annex 1 |
| FDPIC, the data protection commissioner, on logging | [Technical recommendations on logging under Art. 4 DPO, version 1.1](https://www.edoeb.admin.ch/dam/de/sd-web/HKcvqpRgro2P/Technische%20Empfehlungen%20des%20ED%C3%96B%20f%C3%BCr%20die%20Protokollierung%20gem%C3%A4ss%20Art.%204%20DSV%20(V%201.1%20vom%2015.10.2026).pdf), 15 October 2026 |
| FDPIC, other guidance | [Technical and organisational measures](https://www.edoeb.admin.ch/dam/en/sd-web/eVhrh8wY3QcR/TOM_EN.pdf), 15 January 2024. [Reporting breaches](https://www.edoeb.admin.ch/dam/en/sd-web/T64CAUyvAMcF/1_2%20Leitfaden%20des%20ED%C3%96B%20betreffend%20die%20Meldung%20von%20Datensicherheitsverletzungen%20und%20Information%20der%20Betroffenen%20nach%20Art.%2024%20DSG_EN.pdf), 23 April 2025. Pages on [the right to information](https://www.edoeb.admin.ch/en/right-to-information), [clubs and associations](https://www.edoeb.admin.ch/en/data-protection-in-clubs-and-associations), and [monitoring at work](https://www.edoeb.admin.ch/en/monitoring-systems-in-the-workplace) |
| For comparison only, not law for churches | Federal Act on the Electronic Patient Record (EPRA, SR 816.1), [Art. 10](https://www.bag.admin.ch/dam/bag/de/dokumente/nat-gesundheitsstrategien/strategie-ehealth/epd-bundesblatt.pdf.download.pdf/.pdf), and [what patients see](https://www.patientendossier.ch/privatpersonen/epd-sicherheit/datenschutz). [CNIL on how long to keep logs](https://www.cnil.fr/fr/la-cnil-publie-une-recommandation-relative-aux-mesures-de-journalisation) (France). [EDPB on hashes that can't be deleted](https://www.edpb.europa.eu/system/files/2026-07/edpb_guidelines_202502_blockchain_v2_en.pdf) (EU, 2026) |

**The first version of this page was out of date.** It used the ordinance of September 2024 and the logging
recommendations of September 2023. What changed, and what it means here:

| New | Meaning for Ekklesia |
| --- | --- |
| Since 1 December 2025, DPO Art. 4(1) and (2) say **"access"** where they said "reading" | The FDPIC explains that reading is one kind of access, and that logging each reading had caused trouble in practice. Access without change is still processing. 0155 logs each release, so it does what either wording asks |
| Version 1.1: **information that is public** needs a log only for storing, changing, deleting and destroying | Fits 0155 §1: opening public information isn't recorded |
| Version 1.1: a **backup of the log**, apart from the system, can be the separate place Art. 4(5) asks for | Supports 0155 §11. An engineering reading until a lawyer agrees ⚖ |
| Version 1.1: at least one year, and no longest time of its own. Regular checks for completeness and changes. A written plan with aims, roles, alerts and training | The first two are built or proposed. The plan is the church's; Ekklesia has a template for it |
| Version 1.1: logs aren't there **to watch how people behave** | 0155 has no report by staff member |
| Version 1.1: scripts that can touch personal data are logged with start, end, version and who ran them | Update steps and operator's commands: 0155 §5, §7 |
| It says **nothing** about lists and search results, about people reading the log about themselves, about encryption, or about how entries end | 0155 decides these itself. They are choices, not requirements |
| Not in force: on 11 December 2026 the Federal Council opened a [consultation](https://www.bj.admin.ch/de/newnsb/8FPsG5rqN371) on stronger remedies in data protection law, until 2 April 2027 | Nothing yet. Look again before the first church |

Not read: the materials of the legislature, court decisions, cantonal law in full, and the criminal code. Whether a consolidated
FADP newer than 7 July 2025 exists couldn't be established.

## To whom it applies

- **The church is the controller** (FADP Art. 5(j)): it decides why and how people's information is used.
- **Zayin Software is neither controller nor processor for a church that runs Ekklesia itself.** It gets no
  information. If it hosts, it is a processor (Art. 5(k), 9). ⚖
- **The act covers what has an effect in Switzerland** (Art. 3). A church elsewhere has its own law. For it,
  this is the level Ekklesia chose.
- **Some Swiss churches fall under their canton's law instead.** Churches recognised in public law often do, for
  example [in Solothurn](https://www.ref-so.ch/wp-content/uploads/2019/11/Datenschutz_in_den_Kirchgemeinden.pdf). A
  church organised as an association falls under the FADP. ⚖

**Almost everything in Ekklesia about a person can be sensitive in law.** Art. 5(c) no. 1 covers data on
"religious, philosophical, political or trade union-related views or activities". That a person is a member,
serves, attends or asks for prayer says that. Ekklesia's class called `sensitive` is narrower and isn't this legal
term (ADR 0154 §2).

## How to read the tables

**Four kinds of statement, kept apart:**

| | Where |
| --- | --- |
| **What the law requires,** paraphrased from the texts above | The columns *Provision* and *Applies* |
| **How we understand it in software.** Our reading, not a finding | *Today* and *Planned or proposed* |
| **What Ekklesia does without being asked** | [Where Ekklesia goes further](#where-ekklesia-goes-further) |
| **What only a lawyer can answer** | Marked ⚖, and collected [at the end](#for-a-lawyer) |

- **Applies:** *always* for a controller under the FADP, or the condition.
- **Today:** on `main`. **Planned:** decided in an accepted ADR. **Proposed:** new here.
- **The church:** what software can't do for it.
- **More than the law asks** is listed [separately](#where-ekklesia-goes-further).

## Principles

| Provision | Applies | Today | Planned or proposed | The church |
| --- | --- | --- | --- | --- |
| Art. 6(1), (2): lawful, in good faith, proportionate | Always | No module holds people's information | Planned: roles for one team only (0076). Proposed: a purpose and a task for everything (0156) | Collects only what it needs. Gives few people access |
| Art. 6(3): for a purpose the person can recognise, and compatible with it later | Always | — | Proposed: purpose on each kind of record, shown to the person; a changed purpose is reviewed (0156) | Says what it does in its privacy notice, and does no more |
| Art. 6(4): destroyed or made anonymous when no longer needed | Always | Nothing ends by itself. Expired sign-in sessions stay | Planned: retention by kind of record, deletion, holds (0081 §8, tasks 43, 47, 48, 56a) | Chooses the times, within limits, and can say why |
| Art. 6(5): correct | Always | — | Proposed: corrections (0157). People: finding duplicates | Corrects when told |
| Art. 6(6), (7): consent is free, informed, specific, and explicit for sensitive data | **Where consent is needed at all.** Not for everything | — | Proposed: 0150. Separate, versioned, nothing ticked beforehand | Asks only for what one can refuse |
| Art. 7(1), (2): protection from the design on | Always | ADRs 0074 to 0084 | Proposed: 0154, PRINCIPLES §17B | — |
| Art. 7(3): by default, only the minimum | Always, where there are settings | New permissions start closed. The breach check is off | Proposed: optional sharing starts off (0154 §2) | Doesn't open more than it needs |
| Art. 30, 31: no breach of personality without consent, overriding interest, or law. Passing sensitive data to others is one | Always | — | Proposed: outside services listed, with what they get | Has a reason for each. Doesn't publish member lists without consent ([FDPIC](https://www.edoeb.admin.ch/en/data-protection-in-clubs-and-associations)) |

## Security and logging

| Provision | Applies | Today | Planned or proposed | The church |
| --- | --- | --- | --- | --- |
| Art. 8; DPO Art. 1 to 3: security that fits the risk; confidential, available, correct, traceable | Always | Permissions, audit, encrypted backups, checked restores, signed releases | Planned: encryption (0081), two-step sign-in (0131). Proposed: a database user for each module (0153) | Looks after the server, the kit, and who has a key to the room |
| DPO Art. 3(3): it can be checked who entered or changed what, and to whom it was given | Always, as the risk asks | For administration | Proposed: changes and openings (0155) | — |
| **DPO Art. 4(1): log at least storing, changing, access, passing on, deleting and destroying** | **If much sensitive data is processed automatically, or for high-risk profiling, and prevention can't secure it.** Whether a church does "much" is open ⚖ | Only Account reads and administration | Proposed: 0155 does it for everyone, without asking whether they must, lists and searches included | Keeps a written plan for its logs, which the FDPIC recommends |
| DPO Art. 4(4): who, what, when, and to whom | As above | — | Proposed: 0155 §3, §5. Whoever acted stays known after they leave, with the role of that time | — |
| **DPO Art. 4(5): kept at least a year, apart from the system that processes the data** | As above | Hashes are kept apart, contents aren't | Proposed: three years, ten for `sensitive` (0155 §10), and a copy of the contents where the server can't delete it, before any real information goes in (§11) ⚖ whether that is "apart" enough | Has a place for it |
| DPO Art. 4(5): only for those who check data protection or security, and only for that | As above | Only on the server | Planned: who may read (0080 §9). Proposed: the person sees their own (0155 §8) ⚖ whether showing it fits "only for that" | Doesn't use it to rate staff |
| DPO Art. 5: written rules for processing | If much sensitive data, or high-risk profiling | — | Proposed: facts for it, from the modules' declarations | Writes them |
| FADP Art. 5(a), 6(4): information is personal as long as a person can be found through it. Then it ends, or is made anonymous | Always | Hashes of audit records stay for good. They hold no names | Proposed: a random value in each entry, deleted with it, so that no hash can be guessed, and otherwise only a count for each month and class (0155 §10). Called pseudonymous, never anonymous ⚖ | — |

## Informing people

| Provision | Applies | Today | Planned or proposed | The church |
| --- | --- | --- | --- | --- |
| Art. 19; DPO Art. 13: who, what for, who receives it, which country. If it didn't come from the person: also what kind, within a month | Always. Exceptions in Art. 20 | — | Designed in #202: a notice put together from what is installed. Proposed: purposes and recipients come from 0156 | Checks and publishes it. Tells people who were imported from another system |
| Art. 21: decisions made only by a computer, with real effect | If there are any | None. PRINCIPLES §17A asks for rules people can read | — | Doesn't let a rule decide about a person alone |
| Informing staff that openings are recorded, with their names | Employment and data protection law ⚖ | — | Proposed: Ekklesia reminds the church before the history is switched on for its first use, and has a text for it | **Tells staff and volunteers beforehand** ([FDPIC](https://www.edoeb.admin.ch/en/monitoring-systems-in-the-workplace)) |

## A person's rights

| Provision | Applies | Today | Planned or proposed | The church |
| --- | --- | --- | --- | --- |
| Art. 25; DPO Art. 16 to 19: a copy, with purposes, how long, where it came from, who received it. Free, within 30 days, with the person's identity checked | Always. A cost share of at most CHF 300 only for unreasonable effort | — | Proposed: requests across all modules, due date, how identity was checked (0157) | Checks who asks. Answers in time |
| Art. 25(2)(g): recipients or categories of recipients | Always | — | Proposed: outside services by name. Openings by staff are shown too, which is more than this ⚖ whether staff of the church are "recipients" | — |
| Art. 26: may refuse, restrict or delay by law, for others' overriding interests, or if obviously abusive. **Must say why** | Case by case | — | Proposed: reasons on each part that is left out (0157). Restricting an entry takes two people, a ground and an end (0155 §9) ⚖ how to say it without warning someone | Decides, and is responsible |
| Art. 28, 29; DPO Art. 20 to 22: in a common electronic format, or sent on | If the person gave it, and it is processed automatically with consent or for a contract | — | Proposed: a file for other software in every copy, without checking the condition | — |
| Art. 32: correct; or note that it is disputed; stop, delete, tell those it was passed to | Case by case | — | Proposed: 0157 | Decides |
| Art. 6(6): take consent back | Where consent was given | — | Proposed: at once, as easy as giving it (0150) | Stops what isn't in Ekklesia |

## Others who handle the information

| Provision | Applies | Today | Planned or proposed | The church |
| --- | --- | --- | --- | --- |
| Art. 9; DPO Art. 7: a processor only does what the church may do, keeps it safe, and asks before using others | For mail, texting, tunnel, hosting and backup providers | — | Proposed: each is listed with what it gets | **Has a contract with each** |
| Art. 16 to 18; DPO Art. 8 to 12, Annex 1: abroad only to countries with adequate protection, or with safeguards. The **USA only for companies certified** under the Swiss-US framework | If information goes abroad, a mail provider in the USA included | — | Proposed: country and basis shown where the module states them, "not known" otherwise (0156) | Checks the provider's certification or signs the safeguards |
| Art. 14, 15: a representative in Switzerland | For a controller abroad that does large, regular, high-risk processing of people in Switzerland | — | Nothing | ⚖ |

## Records, impact, and when something goes wrong

| Provision | Applies | Today | Planned or proposed | The church |
| --- | --- | --- | --- | --- |
| Art. 12; DPO Art. 24: a list of what is processed | From 250 staff, **or with much sensitive data, or high-risk profiling** ⚖ | — | Proposed: the facts for it, from the declarations | Completes it: Ekklesia doesn't know the paper files |
| Art. 22, 23; DPO Art. 14: an impact assessment before high-risk processing, for example **much sensitive data**. Kept two years after the end. Ask the FDPIC if the risk stays high | Likely for a large church ⚖ | — | Proposed: facts about protections, with their labels. Never the judgement | Writes it |
| Art. 24; DPO Art. 15: tell the FDPIC as soon as possible about a breach with high risk, and the people if they need it to protect themselves. Keep notes for two years after the report | When it happens | The audit shows much of what happened | Proposed: whose information was opened by an account, from the entries. Later a place for notes | Decides and reports |
| Art. 10: a data protection officer | Voluntary for private controllers | — | — | May have one |
| Art. 60 to 66: fines up to CHF 250,000, on **persons**, for wilful breaches such as false information or ignoring security minimums | When it happens | — | Ekklesia doesn't claim what isn't so, so that a church doesn't repeat it | Its responsible people should know this |

## If Ekklesia hosts one day

Applies only then, and is why ADR 0158 comes first: a processing contract (Art. 9), sub-processors only with
consent (Art. 9(3), DPO Art. 7), telling the church of **every** breach as soon as possible (Art. 24(3)), a
processor's own list (Art. 12(3)), its own logs (DPO Art. 4(1), where its condition is met), and the rules for abroad.

## Where Ekklesia goes further

These are choices. No article reviewed here asks for them:

| Choice | The law asks |
| --- | --- |
| Every release of protected information is recorded, lists and searches too, in every church | Only with much sensitive data, and only if prevention isn't enough |
| **The person sees it, whenever they like** | A copy on request, with recipients or their kinds. The FDPIC's advice on logging doesn't say that people may see the log |
| **It names who in the church it was** | Not found in the texts read. For comparison, the EU's Court of Justice held in [case C-579/21](https://curia.europa.eu/jcms/upload/docs/application/pdf/2023-06/cp230107en.pdf) (2023) that a person may learn when and why their data was looked at, but not who among the staff did, unless they need it for their rights and the staff's rights are weighed. **Swiss law has a precedent the other way:** in the electronic patient record every access is logged (EPRA Art. 10), and patients see by name who looked, for ten years. It has a law of its own for that, and doesn't apply to churches ⚖ |
| No entry, no information | Suitable measures |
| Ordinary contact details are treated like sensitive ones | Different levels |
| Without telemetry, without a way in for the maker | Contracts would do |
| The same for every church, in every country, at no extra price | — |

**Where going further could collide with the law:** naming staff (their own rights), keeping entries for three and ten
years (Art. 6(4)), and keeping the names of people who have left. The maintainer has decided the first and the third as the
direction, subject to a lawyer's answer. All three are in the list below.

## For a lawyer

Before a church in Switzerland keeps real people's information in Ekklesia, and before any hosting:

1. Which churches fall under the FADP, and which under cantonal law.
2. Whether a church's processing counts as "much" sensitive data (DPO Art. 4, 5, 24; FADP Art. 22).
3. Whether a log in the same database, sealed, with an encrypted copy of its contents elsewhere, is "separate" (DPO
   Art. 4(5)). The FDPIC's version 1.1 points that way.
4. Whether people may see entries about themselves, given the limits on using logs (DPO Art. 4(5)).
5. Naming staff and volunteers in the history: basis, what to tell them, labour law (Ordinance 3 to the Labour Act
   Art. 26, Code of Obligations Art. 328b), and when a name has to be left out.
6. How long entries of each class may be kept: three years, ten years, and what is right for safeguarding.
7. Keeping the name of someone who acted after they left and asked to be erased, until the entry ends.
8. What to say when something is withheld for safety (Art. 26(4)), and whether the same sentence on everyone's page is
   enough until somebody asks.
9. What is left when a person is erased: entries under a reference, hashes, and a code that only they have. And when an
   entry has ended: hashes, and how many entries of each class a month had. Is that still personal data, and may it stay?
10. Children: who acts for them, and from what age they do so themselves.
11. Being ordered to restrict an entry, or to hand one out: which orders bind a church.
12. The roles of Zayin Software, for self-hosted and for hosted churches.

A review answers these questions for the texts and the churches it looked at. It doesn't make Ekklesia "compliant".
