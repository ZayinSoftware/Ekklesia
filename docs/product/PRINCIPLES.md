# Ekklesia Product Principles

**Status:** Companion principles for product design, implementation, and review  
**Scope:** Platform shell, Settings, first-party modules, responsive Dashboard, member app, website/builder, displays, kiosks, and Classroom  
**Prepared:** 24 October 2026

> Show people the things they are working with. Let them act on those things directly. Make the result understandable, predictable, and recoverable.

## 1. Purpose and authority

Ekklesia should help church staff, volunteers, and members accomplish real work with confidence. A feature is successful when an ordinary user can recognize what they need, act on it naturally, and understand what happened without learning the implementation.

These documents have complementary responsibilities:

| Document | Responsibility |
| --- | --- |
| [`ROADMAP.md`](ROADMAP.md) | Scope, sequence, dependencies, deferred work, and release/stage gates: what and when. |
| [`DESIGN.md`](DESIGN.md) | Product/interface contract, locked decisions, shared patterns, and open design work: how the product behaves and feels. |
| `PRINCIPLES.md` | Reasons behind those choices, rules for resolving everyday UX tradeoffs, and reviewable expectations for visual-first interaction. |
| Applicable [ADRs](../architecture/decisions/README.md) and public contracts | Implementation architecture, integration boundaries, and established technical decisions. |

This file complements the existing contracts; it does not replace their locked decisions, change stage order, declare features implemented, or introduce a new release schedule.

**Must** identifies an expectation within the applicable scope. **Should** identifies a strong default with a documented, task-specific reason required for an exception. **May** identifies an option. New interaction detail here expresses the requested product direction, not a claim that it already exists in the software.

When sources appear to conflict, identify the actual scope and timing before changing anything. Preserve explicit locked product decisions and applicable architecture contracts. Record an unresolved conflict for an intentional decision rather than silently choosing the easiest implementation. A newer explicit approved decision may supersede an older one; implementation history alone does not.

For example, DESIGN permits church-controlled automatic module updates, while ROADMAP defers implementing them until update/rollback behavior is proven. Preserve the future option without making it current scope. New access still requires administrator approval.

## 2. Design around ministry work

Start with the person, task, and consequence. A volunteer rearranging Sunday slides needs to recognize content and sequence. An office worker replacing a roster assignment needs the relevant person, position, and conflict information. Neither should need to understand manifests, database IDs, container topology, or internal permission names.

Use familiar language: images, folders, timelines, displays, people, assignments, events, and settings. Explain technical causes when they help someone recover, with deeper diagnostics available to authorized administrators.

A common task should have an obvious starting point, a short path, a visible result, and an understandable recovery path. Repeated one-at-a-time operations are a signal to examine selection and batch actions. Features must remain usable during the pressure of real weekly operation, including last-minute changes from a phone.

## 3. Put recognizable content before controls

For visual work, the content is the primary interface. Signage should present recognizable image and provider-content previews. Media should emphasize artwork and recent sermons. The Website Builder should let people work on a visual representation of the page.

A useful card shows the preview, name, and essential state. Settings and secondary metadata must not overwhelm the object. A thumbnail grid whose cards are mostly buttons does not satisfy this principle.

Use the representation that fits the work:

- Visual collections and composition: previews, cards, grids, and canvases.
- Ordered content: a sequence whose visual order clearly matches its execution order.
- Scheduling: the locked people/positions matrix, with accessible alternatives to dragging.
- Comparison-heavy or genuinely tabular tasks: an appropriate table or matrix.
- Small screens: focused cards, lists, or adapted workspaces that preserve the task.

Visual-first does not mean every domain becomes a grid. Names, semantic structure, and text alternatives must keep visual interfaces understandable without sight or images.

## 4. Make direct manipulation a primary interaction

People should be able to act where they see the object: select media, drag it into a folder, place content in a timeline, reorder slides, or move a website block on the canvas.

For ordered visual content, drag-and-drop should be the normal pointer interaction. Repeated Up/Down clicks must not be the sole or primary composition experience. A clear non-drag method must provide equivalent outcomes for keyboard, touch, and users who cannot drag accurately.

Direct manipulation must communicate:

- What can be moved and whether the operation affects one item or a selection.
- Valid destinations and a precise insertion position before committing.
- Whether the operation moves an object, adds a reference, copies it, or changes an assignment.
- The pending and completed result, including persistence failures.

A drag must not unexpectedly activate playback, navigate away, delete content, or publish a draft. Dropping outside a valid target cancels without changing data. Reordering a selected group should preserve its internal order unless the user explicitly changes it.

Use previews, insertion markers, and subtle movement to explain placement. Respect reduced motion. Do not depend on animation or color alone to explain the result.

## 5. Selection is a real working mode

Collections that invite repeated operations should support selecting multiple objects and acting on them together.

Desktop behavior should use familiar conventions where applicable: clear single selection, Ctrl/Cmd selection toggling, and Shift range selection. Provide explicit selection controls and a touch-friendly way to enter and leave selection mode. Do not require modifier keys for essential tasks.

Selection, focus, opening an item, and enabling it are different states. Their controls and visual treatments must distinguish them. A checkbox must not ambiguously mean either “selected for a batch action” or “enabled for playback.”

Show the selection count and relevant batch actions. Make clearing selection easy. State the scope of Select all, particularly when results are filtered or paginated; never imply that off-screen results are selected when only the loaded page is included.

Batch actions should include the actions the task actually needs, such as moving selected images to a folder or adding selected content to a timeline. Do not offer only bulk deletion while leaving routine organization as repeated individual edits.

Where a batch action has mixed eligibility, explain affected and skipped items. Do not silently alter a different set from the one the user selected. Report partial success accurately and preserve a practical retry path.

## 6. Folders must behave like places

A folder is a recognizable destination for content, not merely a sorting option.

In Signage's media library, folders should appear as folder items alongside media in the collection workspace. Users should be able to create, open, name, and identify them naturally, and move a selection into one by dragging or an equivalent **Move to folder** action. A toolbar or filter may supplement this model; it must not be the only representation of folders.

The current place must be obvious through a heading and selected state. Provide a clear route back to the enclosing collection. Do not require global breadcrumbs to achieve this: breadcrumbs remain off by default under DESIGN. If nested folders are introduced, their navigation and supported depth need an explicit design.

Keep these concepts separate:

| Concept | Meaning |
| --- | --- |
| Folder membership | Where content is organized. |
| Filter | Which content is currently visible. |
| Sort | How the current results are presented. |
| Timeline membership | Which content or collection participates in playback. |
| Playback order | The sequence used when content is shown. |

Alphabetically sorting a library must not silently reorder a timeline. Moving media between folders must not silently delete the asset or remove unrelated timeline references. Folder deletion must explain its effect on contained media and dependent uses before confirmation.

Library folders, sidebar navigation groups, and platform storage providers are separate concepts even when each uses a folder metaphor. Organization is not automatically a security boundary.

## 7. Let collections participate in composition

The Signage direction includes using a folder as a meaningful source for a timeline. A user should be able to choose a folder such as **Youth Night** and include its eligible contents without repeatedly assigning each image.

This principle establishes the desired workflow, not an unreviewed data model. Before implementation, explicitly choose and expose whether adding a folder:

- Adds a snapshot of its current contents as individual timeline items; or
- Adds a continuing folder reference whose eligible contents are resolved under a defined rule.

Do not silently treat those models as interchangeable. The workflow must explain what happens when content is added, removed, moved, disabled, or deleted later. Define ordering, duplicate handling, empty-folder behavior, permissions, duration inheritance, and the treatment of unavailable content. Nested-folder expansion, if supported, must be explicit.

Show enough of the resolved sequence for the user to understand what will play. A continuing reference should remain recognizable as a folder source rather than masquerading as a fixed set of independent slides.

If a model is not implemented yet, label the supported behavior honestly. Do not present a filter-only feature as folder assignment. Changes that affect live playback must follow the module's approved activation/publication contract; this document does not invent new playback timing semantics.

## 8. Put secondary actions beside the object

Right-click context menus are a first-class desktop affordance for object-specific work. Signage content should expose relevant actions such as rename, duration, enabled state, folder movement, removal from a timeline, and provider-specific settings according to context and permission.

Every essential context-menu action must also be reachable through an accessible visible action, such as a labelled **More actions** control. Support keyboard menu access and touch. Right-click and hover must never be the only way to discover a capability.

Menus should describe the actual target: an image asset, a timeline occurrence, a folder, or a multi-selection. Right-clicking an unselected item must not unexpectedly operate on an unrelated prior selection. Group actions coherently, identify destructive actions clearly, and explain unavailable actions when that helps the user.

Use progressive disclosure without hiding essential state. A card can show **Off** or **12 seconds · Custom** while its secondary settings remain in a menu or inspector. Frequent primary actions should remain readily available.

Opening, dismissing, and completing a menu must preserve useful focus. Menus and popovers must stay within the viewport and avoid creating stacks of nested scrollbars.

## 9. Providers contribute content within one experience

Provider-generated content and uploaded images belong in the same coherent composition workspace. Each needs a recognizable preview or an honest placeholder, a readable name, provider/type information where useful, and relevant availability state.

Providers may contribute domain-specific settings to the item's contextual menu or inspector through an approved public contract. They must use shared controls, labels, validation, focus behavior, and responsive patterns. They must not introduce a competing global shell or duplicate platform configuration.

Distinguish settings on a shared source from overrides on one timeline occurrence. Editing a shared source must make its wider impact clear. Permission checks apply to both contributed controls and the operation behind them.

Preview failure is not proof that an item is empty. Show unavailable, loading, stale, or permission-limited states honestly, with recovery where possible. Missing or disabled providers must not leave unexplained blank cards. Provider availability must follow the module lifecycle and content contracts rather than bypassing them.

## 10. A control must communicate one meaning

Enabled state, inherited defaults, explicit overrides, and selection are separate concepts and must have separate labels and affordances.

For a slide's duration, a clear presentation could be:

| State | Example presentation |
| --- | --- |
| Following the timeline default | **Duration: Default · 7 seconds** |
| Explicit override | **Duration: 12 seconds · Custom** with **Use default** |
| Explicit override equal to the current default | **Duration: 7 seconds · Custom** with **Use default** |
| Disabled timeline occurrence | **Playback: Off**, separately from duration |

These examples specify meaning, not a locked widget or dimension. An empty field may encode inheritance internally, but the user must not need to infer that convention from a blank box alone.

Show the effective inherited value and its source. **Use default** must be discoverable without hover and must remove the override rather than copy today's default into an explicit value. An explicit value equal to the default must remain distinguishable because later default changes affect the two states differently.

Use readable units, progressive validation, and actionable error text. Preserve approved duration bounds and playback semantics; do not create new numeric limits in this principles document. Explain what changing a default will affect before applying it where that consequence matters.

## 11. Preserve spatial stability and context

Users should not lose their place because they renamed an item, opened a field, or encountered an error.

Inline rename should retain the preview, card position, and name-row geometry. Reserve a stable place for hints and validation rather than pushing neighboring objects away. Enter saves and Escape cancels where that pattern applies; any additional commit behavior must be consistent and understandable.

Changing a value from inherited to custom must not scatter adjacent controls or make labels jump. At narrow widths, deliberate wrapping is acceptable when the hierarchy stays clear and controls remain usable. Test the changed state, not only the initial layout.

Keep loaded context visible during local requests. Preserve useful scroll position, selection, filters, sorting, and focus when returning to a collection or a module. Navigation is not cancellation: going somewhere else never discards work or asks about it. Meaningful pages have real routes; refresh and Back/Forward must preserve the user's place as specified by DESIGN. Validate return destinations in cross-surface workflows.

A background refresh must not silently overwrite active work. When concurrent changes cannot be reconciled safely, explain the conflict and provide a recovery choice.

## 12. Keep feedback local, truthful, and proportionate

An item appearing in its new place is often sufficient confirmation of a move. Saving a field should show its result near the field. Use accessible status announcements for changes that assistive technology cannot otherwise perceive.

Toasts are permitted under DESIGN when they add useful information beyond the changed UI. Their default is top center with approximately three seconds minimum display time, longer for longer messages. They must not obscure navigation, the current control, or important content. This document does not replace that policy with a blanket toast ban or treat a reported implementation as a new locked decision.

Critical or blocking errors remain persistent until acknowledged or resolved. Errors should explain what failed, what was preserved, and what the user can do. Distinguish **Saving**, **Saved**, **Not saved yet** (waiting to be sent, and tried again), and **Not saved** (the person has to do something); do not report success before persistence is known.

Show progress for work that takes time when reliable progress is available. Empty states should distinguish no content, no search results, missing permission, and an unavailable provider. Avoid turning every routine interaction into an interruption.

## 13. Protect work and separate draft from live

Work saves as people make it, as in a shared online document. Nobody should have to remember to save, and leaving a task midway must never cost work or bring a warning about unsaved changes. Real work is interrupted: someone creating an event may realize something else has to happen first. They should be able to go and do it, and find the event waiting as a draft when they return. A new item becomes a draft as soon as the person enters anything.

Publishing is always deliberate. Content becomes public, or reaches the people it is for, only when a person publishes it or deliberately schedules its publication. Editing something already published creates a draft of the change, and the published version stays as it is until the person publishes again. Preview, saved draft, scheduled publication, and live output must be distinguishable. Publishing errors must not destroy the draft.

Coming back must be easy. A person should be able to return to unfinished work in one step and land where they left off, without searching for it. DESIGN §2.8 and §7.7 give the expected behavior.

Saving as you go never applies a half-made change. Do not mechanically add a Publish button to every operational setting. A device assignment, live control, or existing Signage operation must follow its approved domain contract, and a change that only works complete takes effect when the person applies it. Make immediate live effects obvious; do not silently change established playback behavior while improving editing UX.

Dragging, selecting, opening a folder, or inspecting a provider must not accidentally publish. A folder source that changes over time requires a deliberate decision about how those changes enter the live sequence. That decision belongs in the relevant design/contract before implementation.

## 14. Make mistakes recoverable without weakening safeguards

Routine reversible edits should support Undo where practical. Failed optimistic changes must roll back coherently or remain visibly pending with a retry path. Do not leave a moved item apparently saved when the server refused the change.

Meaningful deletion follows DESIGN: a product-owned confirmation dialog identifies the resource, explains consequences and recoverability, and uses deliberate typed confirmation for meaningful destructive operations. Browser-native alert, confirm, and prompt dialogs are prohibited. Especially serious operations should require the exact resource name.

Use precise action labels. **Remove from timeline**, **Move out of folder**, **Delete folder**, and **Delete image everywhere** describe different consequences. A batch confirmation must state the scope and significant dependent uses. Undo complements required confirmation; it does not replace it.

Do not promise recovery unless the underlying model supports it. Retention, purge, legal hold, encryption, and recovery windows follow the approved platform and domain contracts. Exact windows remain unresolved where DESIGN leaves them open.

## 15. Accessibility is part of the interaction

WCAG AA is the product baseline. Shared controls must provide semantic labels, visible focus, sufficient contrast, keyboard operation, field-linked errors, and screen-reader-friendly state changes. Color and icons never carry meaning alone.

For direct-manipulation work specifically:

- Provide non-drag ways to move, insert, assign, and reorder with equivalent results.
- Announce selection count, target, placement, success, and failure where needed.
- Keep visual and reading order aligned after reordering.
- Restore focus to the affected item or a sensible neighbor after changes.
- Offer keyboard and touch access to contextual actions.
- Keep controls available without hover and avoid shortcut conflicts with text editing.

Phone, tablet, and desktop must support normal administration intentionally. Large kiosk targets belong in kiosk experiences; desktop controls need not all become kiosk-sized. At zoom and narrow widths, dialogs, menus, and inspectors must remain usable without clipped actions or horizontal-scroll-only workflows.

## 16. One product, with clear ownership

Use shared semantic tokens and components. First-party UI uses Lucide icons as specified by DESIGN and ADR 0058, with readable or accessible labels. Core typography stays controlled by the design system; theme configuration must not become arbitrary Dashboard CSS.

Support light, dark, and system appearance. System is the default, personal appearance preferences sync across devices, and reduced motion and reduced transparency follow the system unless the user overrides them. Instance branding supplies normal visible identity; do not hard-code Ekklesia branding into ordinary user workflows.

The shell owns global navigation. Modules contribute primary sub-navigation to the shared sidebar and preserve the same conceptual hierarchy on a phone. Local resource tabs are appropriate within one detail view. Dashboard navigation groups and Overview layout remain church-global; this document does not introduce personal layout customization. The side the navigation is on and the amount of glass are a person's comfort settings, like light or dark, not a layout of their own.

Ownership must remain explicit:

| Owner | Responsibility |
| --- | --- |
| Platform | Accounts/security, authorization framework, shell, Settings, global devices/displays, rooms/locations, branding, mail/push/text message delivery, storage-provider configuration, and module lifecycle. |
| People | Canonical Person/profile/contact records, households, relationships, imports, matching/merges, and Account–Person linking. |
| Domain modules | Their content, workflows, assignments, and relationships to shared resources. |

A Person may exist without an Account. Scheduling uses People and can contact volunteers without requiring logins. Household membership does not imply guardianship. One physical display has one platform identity and globally unique name across modules.

Module configuration lives at `/settings/<module-id>`. Lifecycle management lives at `/settings/discover` and `/settings/discover/installed`, where each module is also updated (ADR 0127); there is no normal `/settings/modules` destination. Personal preferences belong under the user/profile area. Contextual item settings are distinct from module-wide configuration.

Cross-module and provider interaction must use supported public contracts. Shared UX gaps should become shared component work rather than permanent module-specific workarounds. Until resolved, document the limitation and use the safest conforming path.

## 17. Trust and continuity are user experience

Show only information and actions the user is permitted to access. Enforce authorization at the operation boundary as well as in the interface. Explain effective grants in ordinary language. System ownership must not imply unrestricted access to protected ministry content.

Nonpublic personal information must be encrypted. Contact details, dates of birth, household membership, and other nonpublic information about an identifiable person are encrypted by Ekklesia before they are stored, even where an ordinary internal permission lets people see them; sensitive and safeguarding information is encrypted too, and safeguarding information has no exception. Encryption at rest is not access control: who may see information is decided by permissions, never by whether it is encrypted. The few identity fields that sign-in must read in clear, such as an account's name and sign-in address, are named, risk-assessed exceptions, and any further exception needs a stated reason, an administrator's explicit acknowledgement of the risk, and an audit record. Do not claim that a leaked database reveals no personal information, that platform encryption protects against installed modules or the server's administrator, or that deletion is complete before Ekklesia has evidence that no copy remains. Nonpublic operational data relies on the host's storage encryption. Public information is never encrypted. (ADR 0081.)

Safeguarding is safe by default, configurable by the church, and never changed silently. The product enforces its safeguarding rules itself, rather than relying on warning text, policy documents, or trust that everyone behaves well, and it never takes away a child's ability to ask for help. Every rule starts at its protective value, and the church decides how it works for them: a church is never told it cannot work its own way because Ekklesia chose another. Lowering a protection takes two people, is announced, and stays on a visible record; raising one takes one person. Some things are not settings, because they are architecture rather than policy: Chat's end-to-end encryption without hidden readers, the encryption of safeguarding records, Accounts that belong to the real people they claim to be, with no way for a guardian to act as a child, and recorded contact restrictions. Do not infer authority from a shared address or a family relationship, or simplify away permission distinctions. Parent Call escalates through appropriate channels and must never appear on livestream outputs. DESIGN §20A gives the detailed design.

Installation must inspect and stage before executing/activating module code, explain **Uses platform services** separately from **Direct external connections**, and obtain administrator approval. Declining removes the staged installation. New access on update requires explicit approval. Normal module installation/update must not require manually stopping the whole API.

Only the platform's owner may start an update of the platform itself, and one approval is for one update. It starts only after a verified backup off the server. Each update is decided at one moment, after the new version was checked and before anyone can use it. A failure before that moment undoes itself, without keys and without a terminal. From that moment on the update only goes forward, even if nobody has used the new version yet, so it never replaces what people saved with an older copy. While the product is away, it says so in its own words. It never shows a state or a result it doesn't know, and says that the old version is back only once that was checked. (ADR 0152.)

Availability expectations depend on the surface. Central services and the public website must remain available when the church site loses power. Local displays, Check-In, and building workflows need their specified offline and recovery behavior; not every screen is thereby required to support arbitrary offline edits.

Show online, offline, cached, stale, pending, and acknowledged states honestly. Do not present a queued Parent Call as received or a stale display heartbeat as proof of current playback. Recovery after restart or lost connectivity must be documented and tested where the workflow depends on it.

## 17A. Deterministic by design

Ekklesia's platform and first-party workflows must not require artificial intelligence to operate. Automated behavior must follow explicit, predictable, and auditable rules established by the church. AI-assisted software development does not constitute an AI runtime dependency. Independently developed modules may introduce optional AI integrations, subject to explicit church approval and existing security requirements.

Automation does what the church told it to do. It does not try to predict what the church wants, because software cannot know that. A church must be able to tell why the product did something and what it will do next. Automated behavior, such as a scheduled publication, a playback rule, a reminder, an escalation, a duplicate warning, or an update the church chose to apply automatically, follows rules a person can read: the church's own settings, or the defaults and safeguards the platform documents and the church can see. The same settings and the same information produce the same result, and someone with the right access can find out afterward which rule produced it. Where a rule weighs evidence, such as how closely two People records match, it states what it compares and how much each match counts, so its outcome can be explained.

Here, artificial intelligence means machine-learned or generative models, such as large language models, whose results do not follow from rules a person can state. Fixed rules, schedules, calculations, and comparisons are not artificial intelligence, however automatic they are.

Using AI tools to write, review, or test Ekklesia does not change this. What ships is ordinary software that runs without any AI service, and it is reviewed and tested like any other change.

Ekklesia's own first-party modules, such as Signage, offer no AI integrations; the allowance above is for modules developed by others. Such an integration is optional: nothing in the platform or in a first-party workflow depends on it, and it does nothing until a church administrator explicitly turns it on, after being told in plain language what it does, which information it uses, and where that information goes. It is installed, approved, and updated like any other module access (§17; DESIGN §12.3 to §12.5; ROADMAP §3.5): a connection to an outside AI service is a **Direct external connection**, and new access on update needs new approval. It works within the platform's permissions, encryption, and safeguarding rules, never around them. Turning it on does not exempt it from the rest of this principle: when and where it acts follows the church's explicit settings, and publishing or sending what it produces stays a person's deliberate action (§13).

## 17B. Privacy and data sovereignty

People tell their church things they tell nobody else. Ekklesia exists to serve them and their church. It never exists to collect, sell, study, or control what they share.

**What Ekklesia promises, in every church, in every country, at no extra price:**

- **Private from the start.** Information is protected when it arrives, and the safe setting is the one that is already on. Nothing asks for information it doesn't need.
- **Nobody opens it unseen.** Permission to open something is never permission to hide that it was opened. That holds for owners, pastors, administrators, modules, and helpers alike, and there is no switch for it.
- **People can look.** Everyone can see who opened their protected information, by name, when, and for what, whether or not they have an account. A search or a list that showed them counts too. Nobody is flooded with notices about it. Where showing an entry now would put somebody in danger, it can wait, for a reason, for a time, and never by the choice of the one who acted.
- **What happened stays happened.** No one can edit or remove an entry, not by leaving, not by deleting an account, not by restoring an old backup. Entries end by age, by the same rule for everyone. No change to that rule reaches back.
- **The church holds it, and nobody else.** Ekklesia's makers have no way in, get no statistics, and hold no key. Whoever runs the server can read what is on it, and Ekklesia says so.
- **Nothing is for sale.** Ekklesia has no paid features. Paying for hosting pays for machines and work, never for unlocking something, least of all privacy.
- **Only what is true.** Ekklesia says what is checked, what someone confirmed, what is missing, and what it doesn't know. It gives no score and no seal, and never says that it obeys a law on the church's behalf. What was given out is not called read, and what lost its name is not called anonymous.

**Being able to see who looked is no excuse for letting everyone look.** Running the system, giving out permissions, and opening people's information are separate. Whoever looks after the technology has no right to people's information because of it. Somebody independent agrees, who can be a pastor or an elder and needs no technical role.

In a church, belonging to a group or being on a schedule already says something about a person's faith. So ordinary contact details are treated with care too, not only what looks delicate.

Keeping a child safe comes before an adult's wish to see an entry or remove a record. It is never a reason to leave something unrecorded.

**Every change that touches people's information is reviewed for privacy.** That is a change that:

- asks for new personal information, or uses it for something new;
- lets more people, or another module, open it;
- adds an export, a printout, a search, a log, a notification, or a job that runs by itself;
- connects to something outside, or changes hosting;
- changes how long something is kept, how it is encrypted, or how it is recovered;
- adds something modules can do, or changes how safeguarding works.

Its description answers five questions: which information, why it is needed, who can then open it, where the entry is made, and when it ends. "None" is a good answer to the first. **Convenience, speed, cost, or a deadline is not enough reason to weaken a promise here.** Weakening one takes a new decision by the maintainer that says what people lose.

ADR 0154 holds the rules behind this and who is responsible for each. ADR 0155 holds the record of openings. Until both are built, this section says where Ekklesia is going, not what it already does.

## 18. Apply the principles without expanding the roadmap

> **Build for genuine needs. Architect for possibilities. Do not confuse the two.**

Build what the pilot church needs, but architect it so the pilot church is not the only church that can use it.

- Build functionality that solves a real problem of the pilot church, or one that another church has asked for.
- Design contracts that can be extended, without implementing every possible integration in advance.
- Do not widen the scope only to match another product's features.
- Do not add complexity to everyday work for a hypothetical need.
- Choose the first integrations by real operational need.
- Leave room for more providers and capabilities later, without rewriting the architecture.

These principles travel across domains while preserving their specific contracts:

| Surface | Application and guardrail |
| --- | --- |
| Signage | Visual media/provider grid, multi-selection, recognizable folders, direct sequence editing, contextual settings, explicit default/override state, and platform-owned displays. |
| Scheduling | People/positions matrix, direct assignment plus accessible alternatives, contextual conflicts, and readable contactability failures naming affected People. |
| Calendar | Month default with remembered view; registration and recurrence within one event model; explicit scope for recurring edits; guest registration without a required Account or permanent Person. |
| Media | Recent visual content, first-class series, People-linked speakers where possible, drag/drop or record-first creation, understandable processing, and deliberately supplied artwork taking precedence. |
| Website Builder | Visual canvas, themed module blocks, responsive preview, drafts, explicit/scheduled publication, approval/history, and protected expert options. Multiple sites remain supported by the design direction. |
| Member app | Relevant announcements, serving information, quick links, and live status; church-configured navigation and selected native staff actions. Livestream video does not autoplay. |
| Check-In / Parent Call | Focused touch-first surfaces, explicit guardian/security rules, honest acknowledgement, safe offline recovery, and appropriate escalation. |
| Classroom | Preserve the established appliance-style baseline, integrated media/DVD behavior, and maintenance escape route. Use centrally managed devices and simple user recovery actions. |

The roadmap continues to control delivery. In particular, Classroom's exact stage/scope remains to be resolved explicitly; mobile beta does not authorize congregation-wide replacement before Stage 12; Giving may remain external after 1.0; automatic updates and the full Marketplace remain deferred. Visual refinement does not authorize reopening these decisions incidentally.

## 19. Signage acceptance scenarios

Use these as behavioral review scenarios, with meaningful automated coverage where appropriate and visual/manual review for interaction quality. They are not claims about current implementation.

| Scenario | Evidence of an acceptable experience |
| --- | --- |
| Find a folder | A new user recognizes folder items in the library, can create one, and can tell which folder is open without exploring a sorting dropdown. |
| Organize several images | Select multiple images, see the count, move the group into Youth Night by drag or **Move to folder**, and verify membership without repeating the action for every image. |
| Reorder a timeline | Drag an item or selected group to a precise position, see the resulting playback order, and achieve the same result without dragging. |
| Use a folder as a source | Add Youth Night through the approved snapshot/reference model; understand included content, ordering, and the effect of later membership changes. |
| Configure provider content | Recognize a provider item in the same workspace and open its contextual settings without leaving for an unrelated control panel. |
| Change a duration | Distinguish On/Off from duration, distinguish inherited 7 seconds from explicit 7 seconds, and find **Use default** without hover. |
| Rename in place | Edit a name while the card and neighboring items remain stable; save, cancel, and recover from validation without losing focus. |
| Encounter a failed move | See that persistence failed, retain or recover the original organization, and retry without duplicate or missing items. |
| Remove or delete | Understand whether the action removes an occurrence, changes folder membership, or deletes the underlying resource; receive the required confirmation and truthful recovery information. |
| Work on a phone or with a keyboard | Complete the core tasks through discoverable controls, including contextual actions and placement, without right-click or drag being required. |
| Pair a display | Enter platform Settings from Signage, pair a globally named display, see it without refreshing, and return to the originating assignment workflow. |
| Edit content used live | Understand whether the operation saves a draft or changes live output under the approved domain contract before committing it. |

## 20. Review and decision discipline

Before calling a first-party workflow UI-complete, review the actual task rather than only component screenshots:

- [ ] The content, current place, primary action, and resulting state are recognizable.
- [ ] Common repeated tasks have selection and appropriate batch actions.
- [ ] Direct manipulation is useful, precise, and accompanied by equivalent accessible controls.
- [ ] Folder organization, filtering, sorting, assignment, and execution order remain distinct.
- [ ] Contextual actions are available through pointer, keyboard, and touch.
- [ ] Defaults, overrides, enabled state, and selection cannot be mistaken for one another.
- [ ] Rename, validation, menus, and changing values preserve stable layout and useful focus.
- [ ] Save, publish, pending, live, failure, and recovery states are truthful.
- [ ] Leaving a task midway loses no work, asks nothing, and the person can resume where they left off.
- [ ] The workflow works without artificial intelligence, and its automated behavior follows rules the church can read and predict.
- [ ] Deletion follows the confirmation contract and names the actual consequence.
- [ ] A change that touches people's information answers §17B's five questions, and weakens none of its promises.
- [ ] Real routes, refresh, Back/Forward, and cross-surface returns preserve context.
- [ ] Shared branding, tokens, components, Settings, resources, and public contracts are respected.
- [ ] Phone/tablet/desktop, light/dark, zoom, reduced motion, and keyboard behavior have been reviewed as applicable.
- [ ] Empty, loading, error, permission, provider-unavailable, and offline states have been exercised where relevant.
- [ ] Representative real content includes long names, missing previews, many items, mixed eligibility, and failed persistence.
- [ ] The change solves a problem a church really has, and its contracts leave room for more without building it yet (§18).
- [ ] The change preserves locked decisions and does not silently expand stage scope.

Evidence should include important before/after states, observed interaction results, accessibility checks, and unresolved limitations. Passing backend tests alone does not establish a good interaction; screenshots alone do not establish persistence or safe recovery.

Before implementation, record unresolved behavioral choices in the appropriate design issue or contract. For Signage this includes folder snapshot versus continuing reference, ordering/duplicates, source versus occurrence overrides, live activation, nested folders, and provider contribution boundaries. Exact component dimensions, breakpoints, tokens, retention windows, and broader open questions remain governed by DESIGN's open-work process.

When a product decision changes, update the authoritative document deliberately and identify affected modules and shared components. Do not treat an expedient implementation, an old prototype, or a conversation fragment as a silent amendment to the contract.

## 21. Source and interpretation notes

This file was prepared against `ROADMAP.md` and `DESIGN.md` as they stood in October 2026, especially ROADMAP's product-wide rules, Stage 1, data/security boundaries, release requirements, and deferrals; and DESIGN's core principles, interaction/state rules, module UX contract, locked decisions, open design work, and review checklist.

The maintainer's direction of 9 December 2026 supplies the save-as-you-go, deliberate publishing, and resume expectations in §13.

The maintainer's safeguarding and privacy planning of 11 December 2026 supplies the safe-by-default, church-configured, two-person expectations in §17, and DESIGN §20A.

The maintainer's direction for Signage supplies the specific expectations for file-explorer-like selection, visible folders alongside media, group movement, folder-based timeline composition, visual ordering, contextual provider settings, stable rename, and unambiguous duration controls. Reports of prior fixes provide problem context, not proof of compliance or authority to supersede the contracts.

The maintainer's direction of 28 December 2026 supplies the privacy and data sovereignty principle in §17B.

The maintainer's direction of 13 December 2026 supplies the deterministic-by-design principle in §17A.

The maintainer's direction of 27 December 2026 supplies the rule at the start of §18: build for genuine needs, and architect for possibilities.

The legacy Announcements branch/archive is historical inspiration, not an architectural dependency or a reason to restore obsolete implementation choices. This document does not claim a source-code or screenshot audit of that legacy implementation. The actionable intent is captured from the maintainer's stated workflow expectations.
