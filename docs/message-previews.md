# Message link cards and image viewing

Agreed behavior carries forward from specification sections 7 and 8. Render
structured link cards and image previews. Images automatically download as they
enter view by default. A per-device setting disables automatic originals and
restores the Load image action when no supplied thumbnail exists. The retained
original opens in the image viewer. Other files remain on demand.

This increment starts with HTTP/HTTPS URLs in retained message text, up to three
per message. Link enrichment uses bounded HTML metadata and small page images.
Shared references retain account, conversation and message identity. This is not
attachment sending, arbitrary document transfer, global catalog search, or complete
XMPP attachment metadata support.

## Download transitions and invariants

| Current original state | Explicit load | Background behavior |
| --- | --- | --- |
| not_downloaded | Queue one download | Visible images queue when device auto-download is enabled |
| queued | Reuse queued work | One engine worker claims it |
| downloading | Return current state | Concurrent requests share the transfer |
| ready | Reuse retained file | Never refetch a successful download |
| failed | Queue a retry | Show stable localized failure code |

An interrupted download can resume as fresh queued work after restart. Partial
files never become visible. Store original bytes and normalized thumbnails outside
SQLite, with computed SHA-256 fingerprints. Bare message URLs provide no expected
sender digest, so integrity is labeled computed_only. Original image support is
bounded PNG, JPEG and GIF, up to 32 MiB and bounded decoded dimensions.

All remote requests validate HTTP/HTTPS destinations, DNS and every redirect hop.
They reject private/local destinations, credentials, environment proxies, oversized
responses and unsupported image types. The browser receives plain structured
metadata and local verified images, never provider markup or embedded scripts.
Failure must preserve the original message and usable URL.

API-first contract 0.5.0 defines conversation batch preview reads, individual
preview state, an idempotent original-image ensure operation used by manual actions and device auto-download policy, local image reads,
and message.preview_changed events. The engine and BFF implement this contract.
Unit/race tests, browser workflows and the real-account preview verify the
implemented scope. The highlighted
provider image was explicitly loaded and expanded through the cached-image API.

## Room authorship and avatar fallback

Archive parsing now preserves unambiguous MUC author JIDs supplied by the
validated archive. Matching the authenticated account marks a room message as
own; nicknames alone never do. Migration 005 replays available room archives once
with paced requests to repair previously retained author projections. Archive
aliases preserve message UUIDs, and identity reconciliation creates an immutable
revision without changing text, timestamps, unread state or outbox intent.

The interface renders own messages on the right using the primary bubble color.
Initials-only avatars no longer mount an empty image element, removing the broken
image outline before Alpine initialization and after an avatar is cleared.

## Preview quality

Message previews retain up to 1024 pixels on either axis and use Catmull-Rom
resampling. JPEG sources produce static quality-90 JPEG previews; other supported
sources produce PNG previews. Originals retain their exact bytes. Existing image
previews regenerate from the retained original; link cards refresh their bounded
page preview once. An internal renderer version prevents repeated upgrade work.
The separate profile-avatar cache keeps its 256-pixel PNG contract.

## Image presentation and source details

Standalone image URLs represented by an image preview are omitted from the
displayed message text. Captions, mixed text, code and ordinary article links
remain visible. Stored message text and Copy original remain unchanged.

Image info in the expanded viewer exposes the original URL, filename and
available MIME type and size. Opening info does not start a download.

### Image viewer

The existing Oiê dialog hosts Goshtoso MediaViewer in host-dialog mode.
The image panel, viewer script and styles load on demand. The first open
can display a local thumbnail before the controls arrive. Only validated
BFF media paths can supply either resolution. The original loads in parallel
with the controls. MediaViewport decodes it before replacing the preview
and keeps the reader's zoom and position.

The viewer remembers the opener for focus restoration, including when a
fragment replaces it. A later selection or revision invalidates pending
decodes. Failed requests leave the preview available for explicit retry.
Opening image information alone does not request the original.

Touch gestures inside the viewer belong to Goshtoso. In the conversation,
a single tap still waits for the reaction double-tap interval. Oiê schedules
image activation on pointer release because touch browsers can omit the
click immediately after a pull to dismiss.

### Conversation gallery

With engine API 0.49.0 or later, expanding an image loads a Goshtoso
MediaGallery for the original account and conversation. This also applies
when opening a filtered global result. Older engines keep the single-image
viewer. The gallery module loads on demand. The initial preview and its
actions remain usable if the context request fails.

The BFF requests up to eight images on each side of the selected preview.
Older and newer pages use the boundary preview ID as an exclusive cursor.
The gallery keeps at most 25 entries after a page turn. It uses local
thumbnails for neighbors and requests an original only for the selection.
A failed page can be retried without moving the selection.

While indexing is pending the viewer omits the count and checks again
with backoff. Live changes and reconnects refresh the window around the
selected preview ID. A confirmed removal of that preview closes the dialog.
Removing a neighbor or replacing the opening list leaves the selection in
place. Closing cancels pending reads and restores focus to the original
trigger when available.

The gallery ignores events scoped to other accounts or conversations.
Unscoped events still trigger a read. Events during an active refresh
schedule one follow-up read. An unchanged strip keeps its DOM nodes,
focus and horizontal scroll, even if indexing status changes.

### Image actions

The star belongs to the source message. Images in the same message share
it. Go to message uses the same account, conversation and message route
as the source card, including when opened from global media results.

The viewer and the iOS attachment flow share a 32 MiB file reader and
filename handling. The viewer uses one local object URL for display and
browser downloads. This skips the iOS attachment interceptor. Desktop
Save passes the scoped media URL to the native chooser. Closing or replacing
the selection aborts the request, revokes the URL and discards late feedback.

Share appears only when the device accepts the selected file. The tap
starts sharing. Finishing a download never starts it. Copy writes PNG
when supported. JPEG and GIF copies use a single frame with a limit of
4,194,304 pixels and 4,096 pixels per side. Save and Share keep the
original bytes, including animation. Cancelling leaves the zoom unchanged.

### Dependency verification

| Upstream change | Commit | Go version pin |
| --- | --- | --- |
| [Goshtoso v0.6.6](https://github.com/araihu/goshtoso/releases/tag/v0.6.6) | `e72c2981bfbd302994abf80ee35311fe3eb76686` | `v0.6.6` |
| [Margo #123](https://github.com/araihu/margo/pull/123) | `2e3ecd4c3721587edbb48081f2c875012e47563c` | `v0.0.37-0.20270102073646-2e3ecd4c3721` |

An isolated Go consumer with `GOWORK=off` resolved the released Goshtoso
module and the Margo commit without replacements. A standalone document
with an image and a Mermaid diagram included the viewer script and stylesheet
once each. Margo still uses App Shells v0.1.9 and Charts v0.0.5. Replace the
Margo pseudo-version with a release containing Margo #123 before releasing Oiê.

### Local opening comparison

These measurements cover the host viewer before the image actions were added.

Five alternating cold Chromium contexts per build, 1280 × 850, same local
fixture and retained 4800 × 3000 PNG, automatic downloads off. The table
shows medians. Cold bytes sum encoded response bodies for navigation and
completed same-origin resources 500 ms after page load. Opening starts at
programmatic activation, excluding the touch double-tap interval.

| Measurement | Baseline 09b30c9b | Host viewer |
| --- | ---: | ---: |
| Cold requests | 39 | 39 |
| Cold bytes | 761,795 | 763,889 |
| Viewer asset requests before opening | 0 | 0 |
| First animation frame with image dimensions | 22.6 ms | 25.0 ms |
| Original present and decode resolved | 198.7 ms | 122.7 ms |

The first image can now be the thumbnail. Timings depend on host load.
The browser regression samples timeline and composer geometry and scroll
offset on every frame during delayed loading, failure, retry and dismissal.

### Gallery refresh measurements

Compared with `13100f3e` in two fresh Chromium contexts per build.
The mobile run used 390 × 844, pt-BR, reduced motion and 4× CPU throttling.
The desktop run used 1280 × 844 and English. A disposable chat had 15 JPEGs,
including a 2560 × 3840 portrait and a 4200 × 1400 panorama. Automatic
downloads were off. Each run opened the newest photo twice, moved back
three images and forward once per opening, then closed the viewer. It
included one history gap per opening and three separate preview updates
for another conversation during the first opening.

| Measurement | Before | Scoped refresh |
| --- | ---: | ---: |
| Context requests per run | 7 | 4 |
| Context transfer, mobile | 252,434 B | 144,248 B |
| Context transfer, desktop | 252,245 B | 144,140 B |
| Changes of the first thumbnail node between sampled frames, excluding initial mount | 7 | 2 |

Resource Timing reported 5,145,629 B transferred for ten original reads
in each run, with at most one active at a time. The thumbnail reads
overlapped up to eight at a time and came from browser cache. At most one
original object URL was live. Both closes left zero live URLs and zero
images in the viewport and strip.

The peak estimated decoded footprint for mounted images was 58.9 MiB.
Each animation frame counted unique viewport and strip sources at natural
width × height × four bytes. This estimate excludes decoder buffers, browser
caches, GPU copies and images still decoding offscreen. It is specific to
this nine-thumbnail window.

### Platform checks

These checks used disposable profiles and the JPEG conversation above on
`abcdbc99`. The Android accessibility retest, browser regressions and final
memory run include the viewport label fix.

| Environment | Observed behavior |
| --- | --- |
| Native macOS 27.2.1, Apple Silicon | The locally packaged app passed checksum and code signature verification. In its WebView, zoomed arrows kept the selection in pt-BR. In English, cancelling Save kept 125% zoom. Saving produced a byte-for-byte copy of the JPEG. Escape closed the menu before the viewer. |
| iPhone Simulator, iOS 27.2 | Safari supported zoom, pan, fit height and dismissal. Launched from the Home Screen, the installed web app browsed to a panorama in pt-BR. Cancelling the system share sheet kept that selection. Pulling down returned to the opener. The English image info panel showed the selected filename, MIME type and size. |
| Android 17 emulator, Chrome 145 | In pt-BR and English, the system Back gesture dismissed the menu before the viewer and preserved the chat, draft and focus. Back also exited fullscreen first. On a 4200 × 1400 panorama, lifting one finger continued the pan and dragging past the edge kept the photo. Six more openings and 24 selections left no mounted viewer images or Chrome crash entries. |
| Linux Chromium automation | Mouse drag, fractional wheel events, Ctrl+wheel zoom, arrow keys and focus return passed in both languages. A late original could not overwrite a newer selection at 390 or 1280 px. The touch regression in `previews.cjs` checks rotation during delayed decode of a 1080 × 3600 image, control visibility, interrupted pinches and one-finger continuation. |

TalkBack 17 displayed the thumbnail hash in its speech output even with
a valid image alt. Chrome exposed the last URL segment alongside the
accessible name. The focusable viewport now carries the image name across
thumbnail and original replacements. TalkBack announced the title on open
and the new title on navigation. The check used displayed speech and the
Android accessibility tree. It did not evaluate audio quality.

The mobile checks used simulators or emulators. Physical phones, a hardware
trackpad, VoiceOver and other desktop WebViews were outside this run.

### Memory under pressure

Chromium ran in a Linux cgroup with a 512 MiB memory limit and no swap.
With Playwright attached, each viewport above completed six openings and
30 selections with a 950 ms original delay. Each transferred 5,151,629 B
of originals, with one active read at most. The mounted-image estimate
peaked at 58.9 MiB in both runs. The cgroup reached its limit including
file cache, with zero out-of-memory kills.

A longer instrumented run lost the browser to an out-of-memory kill during
opening 18. To isolate network capture, an in-page driver repeated the same
five selections per opening with a 25 ms original delay and one history
gap per opening. With only DevTools network capture attached, anonymous
memory after close was 345 MiB at opening 10. Disabling capture reduced it
to 170 MiB after opening 11. The driver completed all 20 openings.

The final run without DevTools completed 100 selections in 20 openings
under the same limit. Anonymous memory after close ranged from 145 to
189 MiB. At most one original object URL was live. Every close left zero
URLs and no viewport or strip images. There were no out-of-memory kills.
These are process-group measurements, not a physical phone's memory limit
or a direct measurement of decoder or GPU allocations.
