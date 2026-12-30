# 0166: Ekklesia names no law as its measure, and each church checks its own

- Status: Accepted on the maintainer's approval of the pull request that adds it.
- Date: 2026-12-30. Records the maintainer's decision of that day (00:20 UTC).
- **Amends:**

  | Decision | What changes |
  | --- | --- |
  | [0154](0154-privacy-is-a-property-of-the-platform.md) §1 | Its second point, which made one country's data protection act the minimum, ends (§1) |
  | [0154](0154-privacy-is-a-property-of-the-platform.md) §16 | No. 3 loses its second half: no lawyer has to have looked first. Somebody still has to have tried to break it. No. 4 gains one thing the church confirms (§3) |
  | [0155](0155-every-opening-is-recorded-and-people-can-see-it.md) §9, §10 | The wording of an answer, and the periods, no longer wait for a lawyer (§3) |

- **Leaves unchanged:** every other rule in 0154, 0155 and [0156](0156-modules-say-what-they-know-about-people.md), and 0083's conditions
  for activation.

## Context

0154 measured the design against the data protection act of one country, and asked for an independent lawyer before any real person's
information goes in. Two things speak against that:

- **A church has the law of its own place.** One country's act is no measure for a church somewhere else. Naming it invites the one
  claim that 0154 §12 forbids: that Ekklesia meets a law.
- **The questions for the lawyer were almost all about that one act.** The answers would have told a church elsewhere little, and a
  review for each country isn't something a free project can promise.

The rules themselves don't depend on it. Each has its own reason in 0154 and 0155: what people are owed who tell their church something.

## Decision

### 1. No law is the measure

- The rules of 0154, 0155 and 0156 are Ekklesia's own. **None of them gets weaker by this decision,** and 0154 §15 still says what
  weakening one takes.
- Where 0154 and 0155 name an article as a reason or an example, it is that and no more. This decision changes none of the periods in
  0155 §10.
- The page that mapped articles to the design leaves the repository, with its list of questions for a lawyer. The sign ⚖ in 0155
  marked those questions, and asks for nothing any more.

### 2. What Ekklesia says about law

> Each church checks which law applies to it. Ekklesia makes no statement about any law.

- That holds for the product, the documents and every website. "Compliant", "meets" and "built to the standard of" a law are never
  said, for any country.
- **Whoever is asked gets a true answer:** what was checked, by whom, and what wasn't.

### 3. When somebody who knows the law has to look first

| Before | Who looks | Why |
| --- | --- | --- |
| A church keeps `personal` or `sensitive` information of real people | Nobody has to. **The church confirms that it looked at the law of its own place** | It is the church's information, and its duty (0154 §14) |
| A church uses a module for `safeguarding` information, or for anything about children | Somebody who knows the law of that place. A church's insurer or denomination can be that. The church confirms it | Custody, reporting and who may decide for a child differ from place to place, and a mistake can hurt a child |
| Ekklesia hosts for a church | A lawyer | Zayin Software would then handle people's information itself (0154 §10, §14) |

- The church's confirmation is shown as *confirmed by you*, one of 0103's four states. It is never shown as checked by Ekklesia.
- Everything else in 0154 §16 stays, and so do the other conditions of 0158 and of the safeguarding design.

## Consequences

- **What people lose:** nobody qualified has to have looked before the first real person's information goes in. A law that was
  misread or missed may go unnoticed. The protections don't depend on that look. Whether a church tells people enough, keeps something
  too long or answers a request correctly can.
- A church has to find out for itself which law applies to it. Ekklesia's reminders before activation say so.
- If a church's law forbids something Ekklesia does, 0154 §15 stays the way: it is a defect, or a decision for the maintainer.
- Earlier versions of the documents stay readable in the repository's history.

## Alternatives

- **Keep the page, as "sources we read".** The maintainer chose to remove it: a named law can read like a claim, however it is worded.
- **Ask for the lawyer only where that country's law applies.** Rejected: Ekklesia would have to ask where a church is, and 0154 §1
  allows no country selector.
- **Take another country's law as the measure.** Rejected for the same reasons as the first.
- **Drop the lawyer for hosting and the look for children's information too.** Rejected: there a mistake falls on others than those who
  chose the risk.
