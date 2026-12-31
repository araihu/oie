# Image viewer and conversation gallery

**Agreed scope · 31 December 2026.** This extends [section 8.1 of the Oiê
specification](oie-spec.md#81-image-viewer-and-conversation-gallery). The
supplied WhatsApp screenshots inform the interaction. The first complete
milestone covers individual images, device actions and conversation navigation.
See the [implementation plan](media-viewer-plan.md) for the delivery order.

**Current baseline.** Oiê opens a retained original in a dialog with sender,
local time, image details and a source-message star. The message menu can save
a cached original. The requirements below describe the target experience.
See [message previews](message-previews.md) and [message stars](message-stars.md).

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
| Plus, minus, Ctrl+wheel or trackpad pinch where delivered | Zoom the image | Adjust zoom around the pointer or viewport center |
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
- Provide buttons for zoom, fit, previous, next and close. Provide a
  single-pointer alternative to custom dragging, such as directional
  controls while enlarged. Use touch targets of at least 44 × 44 CSS pixels.
  Keep focus inside the active modal, preserve alternative text and announce
  the selected image and its position when known. Keep focus on the
  navigation button during repeated activation.
- Allow a short transition from the thumbnail and inertial panning after
  release. A new touch stops motion immediately. Respect reduced motion
  for transitions, inertia and animated previews.
  Preserve the [existing sticker and GIF policy](oie-spec.md#8-media-and-downloaded-files).
  A missing or detached thumbnail must never prevent opening or closing.

### Progressive loading

1. Paint the best available preview immediately, using the complete frame
   even if the chat thumbnail was cropped. Show a localized loading state
   when only metadata is available. Opening image details alone is a
   metadata action.
2. Reuse the retained original or request it once when the user opens the
   image. Keep the preview usable during download and decoding. On failure,
   keep any usable preview and offer explicit retry.
3. Replace the preview only when the original is ready and still belongs
   to the selected item and revision. A late response after navigation,
   removal, account change or close must never replace the current image,
   reopen the dialog or change the target of an action.
4. Prioritize the selected image. Bound adjacent preview work, transfers
   and decoded image memory separately. Honor the per-device automatic
   download setting. With it disabled, neighboring originals require a
   deliberate user action. Use Oiê's scoped media routes exclusively for
   automatic loads. Release transient resources on replacement and close
   while respecting retained-file policy.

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
- **Share** sends the selected original file through the device share
  sheet when available. Keep the file ready for the initiating gesture.
  If preparation takes longer, provide an explicit action once ready.
  Cancellation returns to the same image and zoom.
- **Save original** preserves file bytes and name. Reuse the desktop
  native chooser and supported browser download paths. Saving or sharing
  from the viewer must stay in the same viewing session on iOS.
- **Copy image** copies a supported image representation. When file
  sharing is unavailable, offer Copy image where supported and Save
  original. If copying fails, keep saving available. Distinguish a
  cancelled action from a completed one.

## Recommended implementation

- Keep the focal point as coordinates relative to the oriented image.
  Measure the current viewport and restore that point after layout changes.
  Prepare a replacement with [image decoding](https://html.spec.whatwg.org/multipage/embedded-content.html#dom-img-decode).
- Limit custom touch handling to the expanded surface. Set its gesture
  policy before contact and use pointer capture with cancellation handling.
  Keep the modal's owner responsible for focus, scroll locking and close
  requests. [Pointer Events](https://www.w3.org/TR/pointerevents3/#the-touch-action-css-property)
  · [Modal dialog pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/)
- Use a thumbnail transition when the source geometry is known. Fall back
  to a short fade or immediate display. Tune inertia independently of
  navigation. [PhotoSwipe zoom](https://photoswipe.com/adjusting-zoom-level/)
  · [Transitions](https://photoswipe.com/opening-or-closing-transition/)
- Check support with the actual file before sharing. Prefer PNG for
  clipboard interoperability. Keep creation of temporary copies bounded.
  [Web Share](https://www.w3.org/TR/web-share/) · [WebKit user activation](https://webkit.org/blog/13862/the-user-activation-api/)
  · [Clipboard formats](https://www.w3.org/TR/clipboard-apis/)

## Open decisions

- **Goshtoso prototype** — public constructor and event names, exact zoom
  levels and aspect-ratio thresholds, gesture thresholds, inertia and the
  accessible alternative to panning.
- **Oiê integration** — device memory and prefetch budgets, final toolbar
  and overflow layout, and platform-specific handling of Back.
- **Engine contract** — anchor identity mapping, cursor shape, ordering of
  images within one message and representation of incomplete indexing.
  Resolve these before implementing the gallery operation.

## Later work

Forward, Reply and React from the viewer follow the respective messaging
capabilities. Extending the common presentation to video, audio and documents
is a separate phase. Keep their dedicated playback and reading controls.
