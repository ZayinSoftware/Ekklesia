# Product documents

Ekklesia's product documents. Each is authoritative within its own domain:

- [`PRINCIPLES.md`](PRINCIPLES.md): the product principles.
- [`DESIGN.md`](DESIGN.md): the product-wide design and interface standards. Part 1 is the short, practical
  guide to building a page.
- [`ROADMAP.md`](ROADMAP.md): the product's direction, stages, and intended functionality.

Accepted [ADRs](../architecture/decisions/README.md) govern architectural decisions, and the
[Stage 2 implementation plan](../development/stage-2-implementation-plan.md) governs implementation
sequencing. A change to a product document never silently supersedes an accepted ADR: a conflict
between them needs an explicit, reviewed decision. A citation such as `DESIGN.md §4`, `DESIGN P4`, or
`ROADMAP §23`, in an ADR or in code, means these files. DESIGN's section and decision numbers never
change, even when a section moves.

The roadmap calls the church whose production cutover defines Ekklesia 1.0 "the pilot church".

These documents were kept outside every repository, without version history, until
[#102](https://github.com/ZayinSoftware/Ekklesia/pull/102) moved them here. Issue and pull request
numbers they cite from before 2026-12-04, such as #297 and #303, are from the earlier Gitea tracker;
[GitHub issue #3](https://github.com/ZayinSoftware/Ekklesia/issues/3) maps the issues that moved.
