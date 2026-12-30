# HTMX, Alpine and client state in Oiê

**Research and recommendation · 30 December 2026.** Companion to the
[performance plan](performance-plan.md), based on rc.65. These are proposed
implementation rules. The browser observations below describe the current app.

**Keep immediate interaction local. Fetch fresh action data on deliberate
activation.** A user moving a pointer across 50 messages should make zero
requests. Opening a menu should work immediately, even when the engine is
slow. An action that depends on current permissions or message state must
still be checked by the server when executed.

## Who owns what?

| Owner | Data and behavior | Lifetime and invalidation |
| --- | --- | --- |
| Engine | Message identity, revision, send state, eligibility, permissions and command outcomes | Authoritative across devices. Recheck on writes. |
| Go BFF and templ | Render the current view, minimal row metadata, local templates and authorized fragments | Render for the requested engine, account, conversation, locale and revision. Validate ownership before returning data. |
| HTMX | Issue fragment reads, target a specific region, apply accepted responses and coordinate history | One request and swap at a time per logical target where appropriate. A new route invalidates old targets. |
| Oiê runtime | Route generation, event cursor, scoped subscriptions, draft recovery, retries, timeline anchors and reconciliation | Keep existing engine, account and conversation boundaries. Dispose only the work whose owner is leaving. |
| Oiê components using Alpine | Open state, active trigger, focus return, selected tab, tooltip and popover interaction | Component or pane lifetime. Reset when its subject changes. Keep application preferences in their existing owner. |

**Agreed scope.** Build the interactive components in Oiê's
[web adapter](../internal/adapters/web/). Shared controls are shared within
Oiê. Keep their templates, controllers and tests here, including the
reaction shortcut, tooltip, action menu and deferred panels. Goshtoso
supplies existing public primitives. Any future extraction would be a
separate decision.

Use [Alpine.data](https://alpinejs.dev/globals/alpine-data) for reusable local
controllers. Register providers once before component initialization and
release external observers, listeners and timers in the owning cleanup.
Reserve [Alpine.store](https://alpinejs.dev/globals/alpine-store) for genuinely
shared, small UI state. A second reactive copy of the timeline, pending
operations or permissions would require reconciliation with every live event,
fragment and history restoration. Keep those with their existing owners.

## Choose the cheapest interaction that preserves behavior

| Interaction | Initial delivery | On use |
| --- | --- | --- |
| Message, timestamp, visible badge and composer | Server-rendered, with stable geometry and accessible controls | Update the affected row or control after a confirmed change. |
| Hover, focus and reaction shortcut | A lightweight accessible anchor for eligible messages and one reusable presentation per pane | Show locally. Never fetch on pointer movement or ordinary focus. Support touch and the existing menu path. |
| Message actions | A trigger per message and one inert menu template | Open locally with Copy available. Fetch only the server-dependent items and replace only that slot. |
| Reaction summary and details | Render existing summary state and pending feedback | Build details locally when the existing snapshot suffices. Fetch only missing or stale information on explicit open. |
| Edit history or an expensive drawer | Small opener and a stable target | Load its first page on activation. Cancel abandoned reads. Retry affects only that region. |
| Cancel a queued send | Keep a visible or keyboard-accessible action and a working no-script fallback | Create the submission state for this action. Preserve CSRF, operation identity and revision checks per intent. |

[Alpine's conditional rendering](https://alpinejs.dev/directives/if) can defer
mounting. [Visibility toggling](https://alpinejs.dev/directives/show) leaves
the subtree mounted. A template repeated inside every row still ships repeated
HTML and creates parsed template content. Use a single inert template for
repeated, inexpensive, local controls. Use a server fragment when the content
is expensive, rarely opened or must be current. Reserve visibility toggles
for small, frequently reused components where preserving state is useful.

## First experiment for repeated controls

Start with the [reaction shortcut](../internal/adapters/web/reactions.templ).
The existing [reaction controller](../internal/adapters/web/reactions.js)
already creates missing summary controls on demand and uses a shared quick
picker. It still renders the shortcut and tooltip in each ordinary message row,
even when eligibility hides the entire control.

1. Compare the current markup with two candidates. First keep a small native
   button for each eligible row and share its tooltip. Then test creating the
   richer shortcut from one pane template on interaction. Start with the first
   candidate because it preserves tab order and a stable focus target.
2. Delegate bubbling pointer and focus events to the timeline. Ignore movement
   between descendants of the same row. Resolve eligibility from the current
   scoped state, including pending operations and live updates. Do not create
   a network request or an Alpine controller per hover.
3. Anchor one overlay to the active row. Keep it while focus is inside it or
   the pointer moves into it. Invalidate it on close, row removal, changed
   eligibility, conversation replacement or engine change. Support Escape,
   keyboard opening, long press and return focus to the active trigger or a
   surviving logical neighbor. Preserve the keyboard path even on devices
   without hover. Check the [WAI menu button pattern](https://www.w3.org/WAI/ARIA/apg/patterns/menu-button/)
   and [tooltip guidance](https://www.w3.org/WAI/ARIA/apg/patterns/tooltip/).
4. Compare eligible, ineligible, pending, received and delivered rows. Count
   scopes, elements, bytes and hover-to-paint time. Check that opening the
   picker still targets the correct row after scrolling, paging and live edits.
   Keep the simpler option if sharing the button adds little benefit.

For cancellation, [live.js](../internal/adapters/web/live.js) currently looks
up a form by message ID and submits it. The [no-script styles](../internal/adapters/web/views.templ)
expose those forms. Benchmark this separately. A single mutable form must
never switch IDs under an in-flight command. Prefer a fresh form per active
operation with independent pending state and server-rendered fallback.
Measure fallback bytes even if the normal browser never mounts those nodes.

## Use the existing action menu as the integration pattern

[views.templ](../internal/adapters/web/views.templ) supplies one menu
template. [actions.js](../internal/adapters/web/actions.js) creates the
active dropdown, preserves its opener and asks HTMX to load additional items.
The menu already queues only the last waiting refresh for its extra slot.

For a new deferred panel, follow this sequence.

1. **Open locally.** Capture the active scope, subject ID, relevant revision,
   route generation and a unique opening instance. Keep the opener connected.
   Mount the local shell, mark only the remote slot busy and issue one GET.
2. **Guard the response.** Check status, connected target, scope, subject,
   opening instance and applicable revision before swapping. If the user closes A,
   opens B and reopens A, reject the first response for A. Abort abandoned reads and
   retain the identity check because responses can race cancellation.
3. **Settle locally.** Replace only the content slot. Preserve focus on local
   actions and avoid changing history for transient menus. Keep navigable
   drawers compatible with deep links and Back. An empty, refused or failed
   response must leave the draft and conversation untouched. Offer a scoped
   retry for a recoverable read.
4. **Execute deliberately.** Revalidate mutations on the server. Apply
   confirmed state to the affected row, badges and any other dependent
   regions. Keep the operation key across uncertain retries. Closing the
   panel must never imply cancellation of an accepted write.
5. **Dispose.** Release subscriptions, observers, timers and temporary nodes,
   clear the busy state and restore focus. Late work cannot reopen the panel.

Choose [HTMX request synchronization](https://four.htmx.org/reference/attributes/hx-sync/)
by intent. Replace superseded read-only searches, coalesce identical reads
and retain the last useful refresh for an open menu. Keep mutation recovery
in Oiê. Handle [HTTP statuses](https://four.htmx.org/reference/attributes/hx-status/)
explicitly so an error or an unrelated login page cannot replace a good pane.

## Swap boundaries and lifecycle

Oiê rc.65 pins Goshtoso v0.6.5. Its [runtime manifest](https://github.com/araihu/goshtoso/blob/v0.6.5/assets/runtime.overlay.yaml)
orders HTMX 4.0.0, its compatibility extension and Alpine 3.17.2. The
[HTMX 4 integration guide](https://four.htmx.org/extensions/hx-alpine-compat/)
describes mutation deferral and morph state transfer. Use the
[4.0.0 extension source](https://github.com/bigskysoftware/htmx/blob/v4.0.0/dist/ext/hx-alpine-compat.js)
for the shipped hooks. No additional morph plugin is needed for this design.

- **Changed conversation identity.** Continue replacing the pane with
  `outerHTML` after the existing scope and epoch checks. Retain the shell,
  sidebar, list and search input. Preserve drafts and positions by their
  scoped keys. The same pane ID can represent different conversations.
- **Same subject.** Prefer a small `innerHTML` target inside a stable
  Alpine owner. Consider [morphing](https://four.htmx.org/docs/morphing-swaps-guide/)
  only for a measured case where preserving the same control is necessary.
  Use stable, unique IDs and verify unsaved input, focus, teleports and
  server-updated attributes. Keep keyed timeline reconciliation in Oiê.
- **Manual insertion.** When cloning a local template containing HTMX
  attributes, [process the new root](https://four.htmx.org/reference/methods/htmx-process/).
  Use a single initialization path. Avoid whole-document scans after swaps.
  Pair explicit Alpine mounting with explicit teardown where observer
  processing is intentionally suppressed.
- **Application lifetime.** [event-stream.js](../internal/adapters/web/event-stream.js)
  already owns a shared transport. [runtime.js](../internal/adapters/web/runtime.js)
  restarts all registered modules on a full pane switch. Separate persistent
  services from pane consumers incrementally. Keep engine changes, logout,
  page suspension and reconnection explicit. Count subscriptions as well as
  connections. A persistent callback must resolve the current pane or receive
  an explicit new scope.

### What the browser probes established

Both probes used the disposable rc.65 Chromium fixture from the performance
baseline. They exercised the shipped scripts without repository changes.

**Readiness.** In three ordinary switches, the compatibility layer deferred
mutations before the swap. During `htmx:after:settle`,
[navigation.js](../internal/adapters/web/navigation.js) initialized the
incoming pane before runtime startup and `oie:route-ready`. The extension
then flushed deferred mutations in its after-swap hook. All 100 timeline
Alpine scopes were initialized at route readiness.

In three diagnostic switches that skipped only the explicit pane initialization,
zero of those scopes were initialized at route readiness. All 100 were
initialized by the first sampled animation frame. Both runs showed one runtime
generation increment per switch, bottom alignment and no page errors. This
text fixture establishes event order. It cannot establish safety for previews
or prove a duplicate initialization cost. Keep the scoped hook while reducing
the number of scopes. [Alpine nextTick](https://alpinejs.dev/magics/nextTick)
waits for reactive DOM updates. It cannot by itself guarantee that a deferred
HTMX swap has initialized all incoming components.

**Delayed menu.** Hover caused no action request. Opening the first menu by
keyboard showed Copy while the response was held. Escape restored focus.
Opening a second menu and releasing the first request left one extra slot
mounted with only the second message's state. Use this as the reference
behavior for further deferred controls.

## Verification before wider adoption

Extend the existing [conversation](../tests/browser/conversation-navigation.cjs),
[fragment](../tests/browser/fragment-navigation.cjs), [reaction](../tests/browser/reactions.cjs),
[history](../tests/browser/message-history.cjs), [timeline](../tests/browser/timeline-scroll.cjs)
and [send geometry](../tests/browser/send-geometry.cjs) fixtures. Check rapid
A → B → A, removed anchors, delayed Alpine startup, failed reads, live updates
during an open menu, repeated open/close, and a write in flight during
navigation. Count actual requests and remaining handlers after repeated
switches. Assert correct first paint with delayed thumbnails, restored
scroll, keyboard selection, drafts, touch and no-script flows. Apply the
[visual stability policy](ui-stability.md) and benchmark the first interaction
as well as initial rendering.
