# Oiê browser performance plan

**Status** — Measured implementation, 30 December 2026. The baseline is
[v0.0.1-rc.65](releases/v0.0.1-rc.65.md). See the [results and remaining
bottlenecks](performance-results.md) for the implementation PRs, retained
experiments and raw samples. The original plan and earlier baseline follow.
The [specification](oie-spec.md) and [visual stability policy](ui-stability.md)
define the behavior to preserve. The targets below are hypotheses for review.

**Start with static delivery and repeated message controls.** Opening Oiê on a
slow connection costs too many bytes and network round trips. Switching chats
locally spends most of its time in the browser after the fragment arrives.
Measure these paths separately. Keep the current UI, Go BFF, templ, HTMX,
Alpine and Goshtoso while testing the first changes.

**Agreed scope.** Keep all new interactive components in Oiê for this
performance work. Their templates, behavior, state and tests live in this
repository. Reuse existing public Goshtoso primitives where useful. No
Goshtoso changes or releases are planned.

See [HTMX, Alpine and client state](htmx-alpine-state.md) for ownership,
interaction patterns and the rc.65 lifecycle probes behind steps 2–4.

## Evidence

Elapsed milliseconds until a usable conversation. Each cell shows the median
with p90 in parentheses. Counts are per release. Switches within a round share
a browser context. Treat small differences in startup results cautiously.

| Browser path | Action | Samples | rc.63 | rc.65 |
| --- | --- | ---: | ---: | ---: |
| Local | Cold start | 10 | 394 (424) | 298 (314) |
| Local | Reload | 10 | 354 (372) | 243 (269) |
| Local | Switch to 50 messages | 40 | 226 (250) | 124 (139) |
| Internet relay | Cold start | 16 | 987 (1,217) | 958 (1,209) |
| Internet relay | Reload | 16 | 568 (691) | 501 (718) |
| Internet relay | Switch to 50 messages | 32 | 269 (297) | 186 (203) |
| Simulated WAN | Cold start | 6 | 2,809 (2,850) | 2,734 (2,756) |
| Simulated WAN | Reload | 6 | 1,619 (1,939) | 1,501 (1,550) |
| Simulated WAN | Switch to 50 messages | 24 | 326 (372) | 229 (257) |

- **Delivery.** A cold rc.65 load transferred 3.22 MB in about 80 requests,
  including 1.10 MB of HTML. A reload still transferred 1.54 MB with about
  71 network requests. Conversation fragments already use gzip. The typical
  50-message fragment was 56 KB encoded and 544 KB decoded.
- **Browser.** On local switches the fragment arrived after 26 ms and another
  97 ms elapsed before use. Style recalculation fell from 109 to 26 ms.
  JavaScript still took about 42 ms. A separate trace observed 52 module
  initializers per switch. Their count alone does not establish their cost.
  Browser counters can overlap. Do not add them to wall times.
- **Repeated controls.** The initial pane contained 2,985 elements. The 50
  rows accounted for 2,300, with 11 rows in view at 1440 × 900. Hidden reaction
  shortcuts included 350 elements and 100 Alpine scopes. Hidden cancellation
  forms included 500 elements because all 50 messages were queued. Recheck
  with delivered, received and mixed messages before extrapolating.
- **Engine.** Local median message API time fell from 11.56 to 1.42 ms and
  pane HTTP time from 27.58 to 17.22 ms. In a separate test adding 80 ms
  per BFF-to-engine request, startup fell from 866 to 437 ms and pane delivery
  from 364 to 273 ms. rc.65 still used eight calls across five dependent stages
  on startup and four across three on a switch. This delay only applies when
  the BFF and engine are separated by a slow link.

### Delivery experiment on rc.65

A temporary proxy compressed previously uncompressed HTML, JS, CSS and SVG
with level 1 gzip. A second configuration also allowed one hour of private
static asset reuse. These are exploratory medians from eight relay and five
simulated runs per variant. Cold connections include relay setup.

| Configuration | Cold / reload transfer | Relay cold / reload | Simulated cold / reload |
| --- | --- | --- | --- |
| Shipped behavior | 3.22 / 1.54 MB | 958 / 501 ms | 2,734 / 1,501 ms |
| Gzip | 923 / 227 KB | 719 / 411 ms | 1,493 / 1,284 ms |
| Gzip and static reuse | 923 / 110 KB | 697 / 249 ms | 1,483 / 293 ms |

The remaining delay after gzip on reload makes request count a priority.
Check which responses the actual ingress already compresses before changing
the application. The proxy experiment does not establish the safety of
compressing personalized HTML or caching unversioned resources.

## Original sequence

Each row is a separately reversible change or experiment. Compare it with
rc.65 and the immediately preceding build. Record the result before expanding
the change. Steps 1 and 2 can proceed independently after the baseline check.

| Step | Work | Evidence to proceed |
| --- | --- | --- |
| 0 · Benchmark fixture | Preserve the paired browser protocol below in a repeatable harness. Add delivered, mixed and long-history fixtures. | Confirm equivalent content and geometry, then reproduce the order of magnitude of the baseline. |
| 1a · Compression | Precompress public JS, CSS and SVG. Negotiate encoding at one layer, include Vary and representation validators, preserve identity responses and avoid double compression. Review personalized responses separately for reflected input and secrets. Exclude streams, ranges and already encoded content. | Compare bytes, first paint, usable time, CPU and streaming. Report static-only gains separately from the proxy experiment. |
| 1b · Static reuse | Give assets content-derived URLs, including nested imports, fonts and sprites. Apply long freshness only to immutable versions through the [cache policy](cache.md). Retain mutable URL revalidation, development reloads and private response exclusions. | A warm load reuses unchanged assets without network requests. Test upgrades, rollback, open older tabs and the service worker. |
| 2a · Reaction shortcut | Share one tooltip and keep a lightweight accessible button on each eligible row. Compare with sharing the shortcut as well. | No hover requests, no repeated inactive tooltip scopes, stable position and successful keyboard and touch flows. |
| 2b · Pending actions | Prototype one active cancellation form or create it on activation. Preserve the no-JS path, CSRF, operation identity, expected revision, busy state, concurrent attempts and focus. Omit empty ornaments where the row can still receive live updates. | Compare queued and delivered fixtures. Cancel the intended send exactly once, including after a failed response or live revision change. |
| 3 · Deferred panels | Inventory markup included in each pane. Move one expensive unopened drawer or picker at a time behind its existing user action. Keep essential controls and pending feedback local. | No heavy hidden subtree or data read before use. Measure first and repeat open, cancellation and refusal. Reject changes that simply move a long stall to the click. |
| 4 · Runtime ownership | Keep application services alive across pane replacements. Dispose conversation and overlay work at their own boundaries. Migrate a single measured module first. | No duplicate listeners, streams or effects over repeated switches. Verify one active subscription for its intended scope and no stale writes. |
| 5 · Initial history | Trial 20 versus 50 initial rows for the ordinary latest page. Fill a short viewport as needed. Retain existing cursor paging, protected rows and the 200-row bound in [timeline pagination](timeline-pagination.md). | Compare the same visible conversation, count any follow-up reads and measure first scroll. Preserve unread jumps, saved anchors, source links, offline history and live edges. |
| 6 · Remote engine | Only for deployments where the BFF-to-engine link dominates, test a scoped navigation read that combines dependent reads. Define any new operation in OpenAPI first and retain older-engine fallback. | Show fewer serial stages and lower p90 with the link delayed. Check consistency of cursor, account, permissions and message presentation. |

**Open decisions.** Which static assets are already optimized by deployments?
Can the initial document safely be compressed in each authentication mode?
Which controllers can move outside a pane without holding stale references?
Does a smaller first page save time after filling tall viewports?

**Backlog.** Consider viewport virtualization beyond current bounded eviction,
conversation prefetch, or a transport change only if the preceding measurements
still show a material bottleneck. Keep live authorization, command keys and
private fragments out of a speculative cache.

## How to decide whether a change helped

1. Build the two tags or candidate revisions with the same Go toolchain and
   server flags. Start separate local-role processes with disposable copies of
   the same rc.63 SQLite fixture. Allow the newer binary to migrate its copy.
   Seed 60 conversations. Give 57 of them two synthetic text messages each
   and the remaining three 1, 50 and 300 messages respectively. The baseline account was disconnected.
2. Alternate release order by round. Use fresh Chromium contexts at 1440 × 900,
   service workers blocked and the HTTP cache enabled. Repeat with the
   normal service worker for release checks. In each context open the inbox, reload with the HTTP cache intact,
   alternate between the 50- and 300-message chats twice, then open the short
   chat. Keep first visits and revisits identifiable.
3. Measure navigation from document start and switches from click. Wait for
   route readiness on startup, then require two consecutive animation frames
   with the intended conversation, expected content, visible message geometry,
   enabled composer and correct anchor. At the latest edge allow one pixel of
   bottom offset. Measure first paint and first interaction separately.
4. Run loopback HTTP/1.1, a controlled 80 ms, 10 Mbps down and 5 Mbps up
   scenario, and a real HTTPS/HTTP/2 path. The original relay carried encrypted
   test traffic with both endpoints on one host. A small warm request took
   about 46 ms. Record connection setup, ingress, bandwidth and protocol.
   Keep any synthetic BFF-to-engine delay separate. This baseline excludes
   production login, browser installation and XMPP delivery time.
5. Report per-scenario sample counts, medians, nearest-rank p90, transfer and
   decoded bytes, revalidations, node and scope counts, style and script time,
   and click-to-response versus response-to-usable time. Count work deferred
   until interaction. Repeat noisy comparisons rather than treating a small
   median win as conclusive. Retain anonymized samples with the change.

**Proposed stretch targets** for the same 50-message switch are under 1,000
pane elements, 200 KB decoded fragment, 40 ms after response, 65 ms total
locally and 120 ms on a comparable relay at the median. A smaller page must
be reported separately. These are neither current results nor CI thresholds.

Use [conversation navigation](conversation-navigation.md), [fragment navigation](fragment-navigation.md)
and [UI stability](ui-stability.md) as regression contracts. Test desktop
and narrow widths in English and Brazilian Portuguese, keyboard and touch,
delayed responses, refusal, retry, cancellation, rapid switching, Back/Forward
and incoming updates. Check every painted frame for unintended shifts over
one CSS pixel. Preserve draft, selection, focus, scroll and the first visible
message. Start with the relevant fixtures under [tests/browser](../tests/browser/)
and the [local CI guide](local-ci.md). Roll back the individual change if it
breaks those invariants or consistently worsens another critical interaction.
