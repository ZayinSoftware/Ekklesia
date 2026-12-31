# Privacy foundation

This is the design work behind [ADR 0154](../decisions/0154-privacy-is-a-property-of-the-platform.md) (what
every part of Ekklesia owes a person) and
[ADR 0155](../decisions/0155-every-opening-is-recorded-and-people-can-see-it.md) (every opening of protected
information is recorded, and people can see theirs). [ADR 0156](../decisions/0156-modules-say-what-they-know-about-people.md) says
what modules declare for it.
[ADR 0157](../decisions/0157-a-person-asks-once-and-every-module-answers.md) says how somebody gets, corrects or erases what the
church has about them, and [ADR 0177](../decisions/0177-a-withdrawal-outlives-the-server.md) how what they took back survives the loss of
the server. All five are accepted, and nothing here is built yet.

**Ekklesia makes no statement about any law.** Each church checks which law applies to it
([ADR 0166](../decisions/0166-ekklesia-names-no-law-as-its-measure.md)).

| Document | Answers |
| --- | --- |
| [What exists today](current-state.md) | What is built, what is only decided, what is missing, and what can't be promised |
| [Design and threat model](design-and-threat-model.md) | Who could do what, what stops them, and how the parts fit. With an outline of ADR 0158, and how it will be tested |
| [How names end and events stay](history-form.md) | What of an entry stays for good, what ends, and how both can be verified |
| [Plan](implementation-plan.md) | The order, what each step waits for, and [when real information may go in](implementation-plan.md#when-real-information-may-go-in) |
| [Decisions](maintainer-decisions.md) | What the maintainer decided, what is left, and what changed after each review. **Start here** |

**Which text wins.** The ADRs hold the rules, [`PRINCIPLES.md` §17B](../../product/PRINCIPLES.md) the
product's promise. These documents explain, and are corrected as things are built. Where one disagrees with an
accepted ADR, the ADR is right and the document has a mistake.

**What belongs elsewhere.** What the code does is in [`security.md`](../../development/security.md) and
[`security-audit.md`](../../development/security-audit.md). The order of Stage 2's tasks is in its
[plan](../../development/stage-2-implementation-plan.md). Safeguarding and communications have designs of
their own. Open security findings are tracked privately and aren't described here.
