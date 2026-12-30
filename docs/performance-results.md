# Browser performance after rc.65

Measured on 30 December 2026. The candidate combines the Oiê performance
changes listed below. It is a development build. The comparison uses the
same disconnected account and queued messages on both builds. A switch
opens the latest messages in a 50- or 300-message conversation. The one-row
control measures how much work remains for a very short conversation.

## Usable time in milliseconds

Values are medians with nearest-rank p90 in parentheses. Sample counts are
per build. The current window holds **20** messages on ordinary latest
navigation, down from **50**. The same-size experiment appears below.

| Path | Action | Samples | rc.65 | Candidate |
| --- | --- | ---: | ---: | ---: |
| Local | Cold | 8 | 264 (614) | 239 (379) |
| Local | Reload | 8 | 226 (293) | 149 (180) |
| Local | Switch | 32 | 126 (150) | 76 (86) |
| Local | One row | 8 | 58 (77) | 55 (73) |
| Simulated WAN | Cold | 8 | 2,718 (2,737) | 1,602 (1,644) |
| Simulated WAN | Reload | 8 | 1,497 (1,511) | 861 (881) |
| Simulated WAN | Switch | 32 | 237 (252) | 172 (185) |
| Simulated WAN | One row | 8 | 157 (170) | 151 (156) |
| Internet relay | Cold | 8 | 849 (1,054) | 705 (923) |
| Internet relay | Reload | 8 | 396 (524) | 338 (622) |
| Internet relay | Switch | 32 | 184 (197) | 125 (133) |
| Internet relay | One row | 8 | 106 (109) | 110 (125) |

The most consistent improvement was switching between long chats. On the
Internet relay, the median fell by 59 ms and p90 by 64 ms. One-row switches
were flat locally and slightly slower over the relay. The slowest relay reload
rose from 524 to 622 ms. With eight samples, this is a reason to keep
watching the tail. A faster median does not establish a faster worst case.

| Median measurement | rc.65 | Candidate |
| --- | ---: | ---: |
| Cold transfer and requests | 3.22 MB, 80 | 1.57 MB, 80 |
| Reload transfer and requests | 1.54 MB, 71 | 0.82 MB, 7 |
| First contentful paint on simulated reload | 788 ms | 220 ms |
| Local switch, encoded / decoded fragment | 56 / 544 KB | 32 / 229 KB |
| Local switch, response end / remaining time | 27 / 98 ms | 19 / 58 ms |
| Local switch, style / script time | 26 / 40 ms | 16 / 25 ms |
| Local switch, style recalculations | 12 | 13 |
| Internet switch, response end / remaining time | 76 / 104 ms | 65 / 58 ms |

The number of style passes barely changed. Less work in each pass and
less script execution account for much of the improvement. The browser
still spent 58 ms after receiving the local fragment. The 50-row
[stretch targets](performance-plan.md#how-to-decide-whether-a-change-helped)
remain open. Even the smaller pane exceeded 1,000 descendants and 200 KB
decoded. The personalized document still accounts for most reload bytes.

## Which changes helped?

- [Static compression](https://github.com/araihu/oie/pull/124) alone reduced
  cold transfer from 3.22 to 1.85 MB. The handler negotiates gzip for static
  JS, CSS and SVG and retains the smaller representation after first use.
  Personalized HTML can contain secrets and reflected input. It stays
  outside this rule.
- [Versioned assets and queued actions](https://github.com/araihu/oie/pull/128)
  let the browser reuse exact startup asset versions. In three paired
  simulated WAN reloads at 50 rows, median first contentful paint moved
  from 700 to 216 ms. The full page still had to arrive. In the final run,
  four shared stylesheet, script and sprite URLs still revalidated.
  Mutable aliases and the offline shell keep their existing update paths.
- [Reaction shortcuts](https://github.com/araihu/oie/pull/127) share one
  tooltip. The queued cancellation form is created on first activation
  with its own operation identity and revision. A native document keeps
  its no-script form. With **50 rows on both builds**, the paired local
  control experiment (12 switches per build) went from 117 to 100 ms,
  2,991 to 2,092 pane descendants and 544 to 397 KB decoded. Both builds
  already included static asset reuse.
- [The desktop sidebar](https://github.com/araihu/oie/pull/125) survives a
  pane switch. Full route replacement still disposes its listeners.
  A mount-count regression test checks the lifecycle. This experiment
  does not isolate a timing improvement for the sidebar.
- [The smaller latest page](https://github.com/araihu/oie/pull/126) reduced
  simulated WAN switch time from 227 to 184 ms in 12 switches per build,
  after the preceding UI changes. At 1440 × 900 and 390 × 844, both windows
  showed the same 11 and 6 rows respectively. At 1600 × 2200, the new
  window fetched an extra 50 rows to show the same 30 rows. First older-page
  insertion shifted the measured anchor by half a pixel in all six cases.
  The [paging rules](timeline-pagination.md) retain the 200-row bound.

## Other row types

One paired local round per profile, four nontrivial switches per build.
These are median pane counts. Alpine counts are elements declaring a scope.
The [benchmark](cache.md#paired-browser-benchmark) uses disposable real
queued messages. The other profiles transform read responses to exercise
different presentation paths. They do not measure XMPP delivery or receipts.

| Profile | Elements, rc.65 | Elements, candidate | Alpine, rc.65 | Alpine, candidate |
| --- | ---: | ---: | ---: | ---: |
| Queued | 2,991 | 1,187 | 117 | 17 |
| Submitted | 2,491 | 1,267 | 117 | 17 |
| Received | 2,543 | 1,309 | 217 | 57 |
| Mixed | 2,709 | 1,263 | 149 | 29 |

## When the engine is remote

A separate HTTP experiment added 80 ms per BFF-to-engine call. Both builds
used 20 rows and the same engine. The new [navigation read](https://github.com/araihu/oie/pull/126)
captures the event cursor before reading account, inbox, selection and
message presentation. This preserves replay ordering across reads. It
does not make them an atomic database transaction. The first document
also performs capability discovery, for five calls. Nine subsequent
paired rounds measured elapsed time until the BFF response body arrived.

| Request | Calls before → after | Median ms before → after | p90 ms before → after |
| --- | ---: | ---: | ---: |
| Document | 8 → 4 | 444 → 194 | 458 → 201 |
| Conversation fragment | 4 → 1 | 272 → 104 | 281 → 110 |

The prior engine API also served a document and switch through the fallback.
Local engines keep their existing read path. Do not add the savings above
to the browser measurements.

## Reproduction and limits

The [paired protocol](performance-plan.md#how-to-decide-whether-a-change-helped)
used Chromium 151.0.7922.34 at 1440 × 900, eight alternating rounds per
path, fresh contexts with HTTP caching on and service workers blocked.
Each context opened the inbox, reloaded, alternated between two chats
twice and opened a one-message chat. Readiness required two consecutive
animation frames with the expected rows, enabled visible composer and
latest edge within one pixel. Switches in each round share the same context.
With eight startup samples, p90 is the slowest sample.

Loopback used HTTP/1.1. Chromium simulated 80 ms latency, 10 Mbps down and
5 Mbps up. The Internet run used HTTPS and HTTP/2 through an encrypted
TCP relay with both endpoints on this host. Median cold connection time
was 119 ms on rc.65 and 121 ms on the candidate. It includes connection setup and
real network variation. It excludes production authentication, ingress
configuration and message delivery. The [local harness](cache.md#paired-browser-benchmark)
recreates loopback and simulated conditions without an external relay.

The [anonymized samples](performance-samples.csv) identify each path,
build, round and step. Navigation bytes sum Resource Timing transfer sizes
for the document and resources started before readiness. Switch bytes
describe the encoded fragment only. Decoded counts include cached resources
where reported. Element counts cover the document on navigation and the
pane descendants on switches. Request counts cover transferred resources
on navigation and observed resource entries on switches. Timings use
milliseconds. Browser counters overlap and must not be added together.
