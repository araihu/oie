# Image viewer and conversation gallery

[Section 8.1](oie-spec.md#81-image-viewer-and-conversation-gallery) defines the
product behavior. This document describes the image viewer shipped in
[Oiê v0.0.1-rc.68](releases/v0.0.1-rc.68.md). The [delivery record](media-viewer-plan.md)
links each stage to its implementation, tests and remaining verification gaps.

## Agreed behavior

### Open and return

- Open in place from a message, a media catalog or drawer, or a starred
  message. Remember both the invoking view and the selected image. Browsing
  changes the selection. Closing returns to the invoking view. **Go to
  message** deliberately navigates to the selected image's source.
- Show the whole image at its natural proportions. Keep small images at most
  their natural size on entry. Fit within the visible viewport even when the
  browser page is already zoomed. In the chat, thumbnails retain ordinary
  scrolling and browser gestures.
- On mobile, use a dark backdrop and overlay the sender, time, caption,
  close button and actions within the safe area. Keep actions reachable with
  one hand. Showing controls must preserve the image rectangle. Respect
  browser bars, landscape orientation and the on-screen keyboard.
- Start with controls visible. A single tap on the picture toggles them.
  Reveal controls on keyboard focus and keep focused actions accessible.
  Keep a visible close button whenever controls are shown. Localize names,
  status and errors in Brazilian Portuguese and English.
- Use one modal owner. Dismiss the topmost menu, fullscreen mode or viewer
  in that order as applicable. Handle Escape and platform close requests,
  including Back where supported. A single dismissal must not also exit the
  conversation. Prevent background scrolling. Restore focus to the opener
  or its surviving equivalent after a fragment swap, preserving the draft,
  selection, filters and scroll anchor.
- Fit the viewer using CSS. Offer native fullscreen on supported content
  containers and retain a usable expanded view if the request fails.

### Zoom and movement

| Input | At whole-image fit | While enlarged |
| --- | --- | --- |
| Double-tap or double-click on the image | Enlarge around the chosen detail | Return to whole-image fit |
| Pinch | Zoom around the midpoint | Zoom continuously, then continue panning with one finger |
| Horizontal drag on touch | Select the adjacent image, if present | Pan the current image, including at its edges |
| Downward drag on touch | Dismiss after a deliberate pull, otherwise settle back | Pan the current image |
| Left/right arrows with viewport focus | Previous/next when available | Pan horizontally |
| Up/down arrows with viewport focus | Keep the image fitted | Pan vertically |
| Plus, minus, Ctrl+wheel or a trackpad pinch delivered as Ctrl+wheel | Zoom the image | Adjust zoom around the pointer or viewport center |
| Home or 0 | Keep the image fitted | Return to whole-image fit |

- Offer whole-image fit, fit to width, fit to height and actual size (1:1).
  Double-tap on a tall screenshot fits its width at the tapped line. For a
  wide panorama, fit its height at the tapped point. For ordinary photos and
  diagrams, enlarge around the point. If the chosen fit would leave the
  scale unchanged, use a useful larger scale. Allow even a very long image
  to reach 1:1. Keep fit and actual size distinguishable in the controls.
- A double-tap performs one zoom action. Taps on controls never become image
  gestures. Once a second pointer joins, suppress navigation and dismissal
  until all contacts end. A drag begun enlarged stays a pan for that gesture.
  Cancelled pointers, lost capture and interrupted gestures leave the next
  interaction independent. Respect system edge navigation.
- Preserve the point under the fingers during zoom. Preserve the reading
  position on resize, rotation, fullscreen changes, toolbar changes and a
  higher-quality version of the same image. Recompute the chosen fit mode
  when dimensions change. Clamp at the nearest reachable edge. A different
  image starts at whole-image fit.
- Support mouse drag, wheel or trackpad scrolling to explore an enlarged
  picture and keyboard controls alongside touch on hybrid devices. Keep
  application shortcuts scoped to the focused viewer. Allow the browser's
  normal zoom shortcuts.
- Provide buttons for zoom, fit, previous, next and close. Provide directional
  pan buttons while enlarged. Use touch targets of at least 44 × 44 CSS pixels.
  Keep focus inside the active modal, preserve alternative text and announce
  the selected image and its position when known. Keep focus on the
  navigation button during repeated activation.
- A quick touch pan can coast after release. A new touch stops it.
  With reduced motion, panning stops at release, controls appear without
  fading and a short pull resets immediately.
  Preserve the [existing sticker and GIF policy](oie-spec.md#8-media-and-downloaded-files).
  A missing or detached thumbnail must never prevent opening or closing.

### Progressive loading

1. Paint the best available preview immediately, using the complete frame
   even if the chat thumbnail was cropped. Show a localized loading state
   when only metadata is available. Opening image details alone is a
   metadata action.
2. Reuse a retained file or an in-progress download. Otherwise request
   the original for the selected image. Keep the preview usable during
   download and decoding. On failure, retain the preview and offer retry.
3. Replace the preview only when the original is ready and still belongs
   to the selected item and revision. A late response after navigation,
   removal, account change or close must never replace the current image,
   reopen the dialog or change the target of an action.
4. Load images through validated same-origin media routes. Release the
   previous selection's object URL and abort outstanding browser reads on
   replacement or close. The engine retains files under the [download
   policy](message-previews.md#download-transitions-and-invariants).
5. The strip uses available thumbnails. Selecting an image can request its
   original even when automatic image downloads are off. Opening the strip
   alone never requests neighboring originals. The chat and catalog can
   independently download visible images under the device preference.

### Conversation gallery and actions

- Anchor previous, next and the thumbnail strip to the selected image in
  its engine, account and conversation, even when entering via global
  results. Browse images in chronological order with stable ties and
  distinct items for multiple images from one message. Stop at each end.
- Fetch bounded pages on either side of an old item. Keep the current
  selection stable across new messages, indexing and page retries. Keep
  partially indexed results usable. Show totals only when authoritative.
- Update sender, local time, caption, details, action targets and star
  together. Several images from one message share its star. Remove
  withdrawn or expired items promptly. Close if the active image is
  authoritatively removed. A temporary fetch failure or a virtualized
  message leaving the DOM does not establish removal.
- **Share** appears when the device accepts the prepared original file.
  Only a user action opens the system share sheet. Cancelling leaves the
  selection and zoom intact.
- **Save original** preserves file bytes and name. Reuse the desktop
  native chooser and supported browser download paths. Saving or sharing
  from the viewer must stay in the same viewing session on iOS.
- **Copy image** copies a supported image representation. When file
  sharing is unavailable, offer Copy image where supported and Save
  original. If copying fails, keep saving available. Distinguish a
  cancelled action from a completed one.

## Implementation in rc.68

### Interaction defaults

Oiê owns the dialog, focus return, localized header, image information and
actions menu. It loads the Goshtoso viewer script and styles on first use.
Goshtoso supplies the viewport, controls, fullscreen stage and keyed gallery.
The [viewport](https://github.com/araihu/goshtoso/blob/v0.6.6/assets/js/src/media-viewport.js)
and [viewer](https://github.com/araihu/goshtoso/blob/v0.6.6/assets/js/src/media-viewer.js)
use these defaults. The values describe this release and can be tuned.

- Fit is the reference scale. Plus and minus change it by a factor of 1.25.
  The minimum is 0.25 times fit. The maximum allows at least eight times
  fit and expands to accommodate actual size and either axis fit.
- A second tap within 300 ms and 28 CSS pixels toggles zoom. At fit, an
  image at least twice as tall as wide fills the width if that enlarges
  it. The reciprocal rule fits a panorama to height. Otherwise zoom to
  2.5 times fit. Above fit, return to fit. At scales below fit, swipes
  and pulls follow the same rules as at fit.
- A drag must travel more than 10 CSS pixels to choose an axis. The
  dominant movement must exceed 1.3 times the other. Navigation requires
  18% of the viewport width, bounded to 56–112 CSS pixels. Pull to close
  requires 18% of its height, bounded to 84–160 CSS pixels. Neither starts
  within 20 CSS pixels of the left or right window edge.
- The focusable viewport carries the image title, filename or localized
  fallback through thumbnail replacement. This avoids exposing a media
  hash as the image name. The controls and image settle back after a
  cancelled gesture. Opening does not depend on a thumbnail animation.

### Context and removal

The [engine operation](../api/openapi.yaml) is
`GET /api/v1/shared-content/image-context` (`getImageContext`, API 0.49.0).
Older engines keep the single-image viewer. The [web adapter](../internal/adapters/web/image_context.go)
validates the result before returning a fragment to the [gallery](../internal/adapters/web/image-gallery.js).

| Input or result | Contract |
| --- | --- |
| Scope | `engineId`, `accountId`, `conversationId` and `previewId` identify a retained preview. Its canonical message and exact URL resolve the shared reference. |
| Order | Ascending timeline milliseconds, then shared reference ID. This also breaks ties between images in the same message. |
| `around` | Include the anchor and up to `limit` neighbors on each side. The engine accepts 1 through 20 and defaults to 8. Oiê requests 8, so the initial window has at most 17 images. |
| `older` or `newer` | Pass the first or last preview ID as an exclusive cursor. Return the closest items in chronological order. After a page turn keep up to 25 entries. Discarded items remain reachable. |
| Indexing | A visible anchor awaiting indexing can return an empty pending window. Keep the picture visible and refresh with backoff. Show a position and total only when indexing is complete and neither side has more pages. |
| Removal | An engine `404` with problem status `404` and code `not_found` becomes a web `410`. Close on confirmed loss of the selected preview or an engine change. A generic HTTP error, invalid window or failed connection leaves the image available for retry. |

A context request times out after 15 seconds. While indexing is pending,
retry after 800 ms and double the delay up to 10 seconds.
The [indexed read](media-gallery-scroll.md#conversation-image-context) does
not fetch older chat history, download originals or mark messages read.
Refresh around the selected key after relevant changes, reconnects and
history gaps. Ignore updates explicitly scoped to another account or
conversation. Coalesce changes during a refresh and retain thumbnail
nodes, focus and scroll when the strip is unchanged.

### File preparation

The [image actions](message-previews.md#image-actions) share a 32 MiB file
reader with the iOS attachment flow. The viewer prepares JPEG, PNG and GIF
originals. Browser Save uses the current object URL. Desktop Save passes the
scoped media URL to the native chooser. Copy passes PNG through or converts
one JPEG or GIF frame to PNG, bounded to 4,194,304 pixels and 4,096 pixels
per side. These bounds apply to conversion. They do not cap the memory
needed to decode the original.

## Later work

Forward, Reply and React from the viewer remain separate work. Video, audio
and documents retain their dedicated playback and reading controls.
A transition from the opening thumbnail remains optional. See the
[platform and resource checks](media-viewer-plan.md#verification-limits)
before extending the tested device or memory claims.

## Design references

- [Pointer Events](https://www.w3.org/TR/pointerevents3/#the-touch-action-css-property), [modal dialog pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/) and [image decoding](https://html.spec.whatwg.org/multipage/embedded-content.html#dom-img-decode)
- [PhotoSwipe zoom](https://photoswipe.com/adjusting-zoom-level/) and [transitions](https://photoswipe.com/opening-or-closing-transition/)
- [Web Share](https://www.w3.org/TR/web-share/), [WebKit user activation](https://webkit.org/blog/13862/the-user-activation-api/) and [clipboard formats](https://www.w3.org/TR/clipboard-apis/)
