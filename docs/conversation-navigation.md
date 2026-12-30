# Conversation navigation

Selecting a conversation in the same inbox replaces `#conversation-pane`.
The application shell, sidebar, conversation list, unfinished search input and
list scroll position remain mounted. The sidebar's section links and history
traversal between sections replace the workspace to the right. The desktop
sidebar stays mounted, and its links receive their current destinations and
active state in place. The mobile navigation control keeps its identity as it
moves to the incoming section's header. Routes that change the locale or engine
use the full application fragment.

The BFF serves this region for a root GET with `HX-Request: true` and
`X-Oie-Fragment: conversation`. It includes conversation-owned stars, avatar
data and the details drawer. The response carries a scope hash covering the
engine, inbox account/filter/query and presentation settings. API 0.40 can include presentation metadata in a bounded message page.
For an ordinary latest-page switch, the BFF reads the engine, accounts, selected
conversation and message page. The page carries action state, media previews,
stars, reactions and avatar hashes for the account and conversation. Older
engines use the individual reads. Source jumps and first-unread navigation keep
their dedicated windows.

The browser validates the requested conversation and scope before replacing
the region. Failed or obsolete responses preserve the active conversation.
Mobile Back records an explicit inbox URL, disposes the chat and focuses its
row in the mounted list. A native link serves the same inbox URL. Browser
history can reopen the chat and restore its draft.
Previous listeners, reads, media and live subscriptions are disposed before the
new conversation starts. Draft ownership remains tied to its engine, account
and conversation.

Live inbox refresh compares a version derived from conversation/account data
instead of HTML changed by HTMX, avatar bindings or localized timestamps.
Selection updates `aria-current` directly. A new conversation response does not
mark the retained inbox data as current, so an intervening incoming message can
still update its preview or unread count.

On a connected, unchanged chat view, the recovery poll sends the applied engine
cursor. The server can confirm it with HTTP 204. A contiguous sequence of
message or conversation events affecting other chats can refresh just the inbox
and account unread counts. The client verifies the versions of retained rows
before applying the result. At the live edge of a direct chat, one incoming
plain-text message can append a row and update the inbox and unread counts.
The BFF verifies the event cursor, conversation scope and preceding message.
A gap, a stale row, a historical window or a richer message requests full
live regions. Engine API 0.41 returns unread totals for all accounts in one
read. Older engines use the paged fallback.

The first invalidation schedules a refresh after 16 ms. Further invalidations
keep that deadline. Refresh starts are at least 250 ms apart, and events
during a read can schedule one follow-up read.

The inbox uses the engine cursor to browse pages of up to 100 conversations.
Changing the page replaces only the list. Its cursor is part of the URL and the
inbox cache scope, so history and reload restore the selected page.

## Returning from another sidebar section

The tab retains one detached conversation-list node, including its scroll
position. A matching Conversations route sends the inbox scope, its current
event cursor and the first row's ID. For implicit desktop selection, the BFF
uses that ID only when the cursor matches and the conversation remains eligible.
Otherwise it loads the current list once and selects from that result. The
browser reconciles those rows into the retained list during the swap and keeps
the visible scroll anchor. The scope covers engine, account, section, filter,
query, locale and theme. Native navigation loads the full view.

One EventSource remains connected across fragment swaps. Route-owned handlers
are disposed and reattached as the workspace changes. Conversation and message
events invalidate the list, including while another section is visible.
An explicit conversation or inbox-only route can restore the retained list and
refresh it if the destination cursor is newer, including when SSE is buffered.
If an event invalidates the list while a response that reused the first row is
in flight, navigation retries with a fresh list before swapping the workspace.
The BFF omits the list on live refreshes when the current inbox scope and engine
cursor match. A disconnected stream triggers recovery through reconnection or
the existing polling fallback. Engine changes and data reset discard the
retained list.

The fragment navigation fixture delays the sidebar response. It checks the
original node and scroll anchor, the selected conversation, ordering, preview
and unread badge. It counts visible inbox reads with delivered, buffered, and
in-flight SSE events, and exercises an explicit conversation route, an
archived first row, and an empty inbox receiving its first conversation.

The fragment root is a flex column occupying one workspace grid cell. The chat
fills that column and the details drawer stays inside it. Using `display:contents`
on this root exposed the drawer's empty wrapper as another grid item, creating a
second row and shortening both the inbox and the chat for short conversations.
On mobile the whole fragment is hidden until a conversation opens.

The conversation list uses the [Oiê palette](branding.md) for its row states.
Hover adds a neutral surface on devices with a hover pointer. The open
conversation retains a blue-tinted surface and a leading stripe even when the
pointer is elsewhere. Keyboard focus draws a full outline inside the row.
The stripe and outline use the high-contrast accent and leave row geometry
stable. See [WCAG non-text contrast](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html)
and [visible focus](https://www.w3.org/WAI/WCAG22/Understanding/focus-visible.html).

The focused browser fixture is `tests/browser/conversation-navigation.cjs`.
It uses isolated HTTP engines and checks unchanged DOM nodes and scroll,
drafts, details, Back/Forward, stale requests, failure preservation, real inbox
updates, one live stream, mobile navigation and native links without JavaScript.

## Validation

Validated with `make check`, the web package race tests, the focused conversation
navigation browser fixture and the existing live-chat browser fixture. Vacuum
used a 30-second rule timeout for the local check.

After the short-conversation layout fix, both `make check` and Dagger `ci-check`
completed successfully. The Dagger pipeline included race tests and builds.

The existing chat-info browser fixture times out waiting for the scoped media
snapshot version to change. It fails at the same assertion with both this build
and the source worktree's baseline binary. The full browser pipeline was not run.

The browser fixture also checks that the composer and visible inbox footer reach
the viewport bottom for short and overflowing conversations, across desktop,
tablet and mobile sizes. The timeline scrolls independently of the page.

See the [browser performance plan](performance-plan.md) for the rc.65 baseline
and proposed changes to conversation rendering and runtime ownership.

## Main-session integration

Integrated into `codex/message-previews`, retaining the newer sidebar startup
guard, conversation menu and emoji composer. Existing local gallery, preview,
star and theme edits remain uncommitted with their original staging state.
The overlapping template changes were merged and regenerated with templ.

The combined source passes `make check`, Dagger `ci-check` and both conversation
and full-fragment navigation browser fixtures. The first full-fragment run timed
out waiting for a modifier-click popup; the baseline and a repeat combined run
passed. No full browser-pipeline result is claimed.

Air rebuilt the original BFF on port 8080. Read-only browser verification against
that preview retained the same shell and inbox nodes across two conversation
selections, made only one document request and kept the composer at the viewport
bottom. The existing engine process and protocol sessions were retained. The
separate development preview on port 8082 is also still available.

## Navigation icons

The sidebar toggle and mobile menu use the bundled Heroicons Bars 3 symbol.
The Chats link uses the 16px solid Chat Bubble Left glyph from the same
Heroicons v2.2.0 source. Goshtoso's consumer iconpack supplies that glyph as a
local sprite because the bundled selection omits it. The source and integrity
lock live under `tools/icons`.

Regenerate the supplemental sprite from the repository root with the pinned
Goshtoso generator.

```sh
GOWORK=off go -C tools run github.com/araihu/goshtoso/cmd/iconpack@v0.6.2-0.20261110110007-83aed4efdc31 \
  -config icons/.iconpack.yaml -out ../internal/adapters/web/appicons \
  -package appicons -const-prefix Icon -sprite-url /ui/icons/heroicons-extra.svg
```
