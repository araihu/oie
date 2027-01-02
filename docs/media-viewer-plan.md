# Media viewer implementation plan

**Proposed delivery sequence · 31 December 2026.** The [product specification](oie-spec.md#81-image-viewer-and-conversation-gallery)
and [viewer requirements](image-viewer-discussion.md) define the agreed
experience. Each step below is a reviewable increment. Record the PR,
revision, dependency version, verification and remaining limitations as
each step lands.

| Order | Repository | Deliverable | Ready to advance when |
| --- | --- | --- | --- |
| 1 | Goshtoso | Viewport and controls | Standalone and embedded examples pass the Margo interaction cases |
| 2 | Goshtoso | Expanded viewer and gallery primitives | Touch, keyboard and dynamic data work in the public demo |
| 3 | Margo | Adopt the shared component | Images and Mermaid pass in standalone HTML and the site |
| 4 | Oiê | Individual image viewer | Progressive opening, zoom and return work across entry points |
| 5 | Oiê | Device and message actions | Each action targets the selected file or message in one session |
| 6 | Oiê | Conversation image context and gallery | Old and recent images are reachable in both directions |
| 7 | Oiê | Interaction polish and release verification | Motion, platform behavior and resource limits pass the acceptance scenarios |

Steps 1–5 establish the single-image experience. Steps 6–7 complete the
first gallery milestone. Video, audio and document integration follow
separately after the image experience is verified.

## Publication order

Use commit pseudo-versions for integration testing. Release the viewer in
dependency order, after any shared gesture fixes from step 7.

1. Integrate [Goshtoso #406](https://github.com/araihu/goshtoso/pull/406)
   and verify [#407](https://github.com/araihu/goshtoso/pull/407) against
   `main`. Publish Goshtoso first and verify the tag in an isolated Go
   consumer with `GOWORK=off`.
2. Update [Margo #123](https://github.com/araihu/margo/pull/123) to that
   Goshtoso release. Recheck the browser and standalone image and Mermaid
   cases against the published module before releasing Margo.
3. Update Oiê to the released Goshtoso and Margo versions. Verify the
   resolved graph with `GOWORK=off go list -m all`, regenerate affected
   assets and rerun the viewer scenarios, `make check` and Required CI
   on those pins before releasing Oiê. Align the
   [manual and shortcuts](https://github.com/araihu/oie-site/pull/93)
   with the version users can install.

The Oiê integration covers [the viewer](https://github.com/araihu/oie/pull/139),
[actions](https://github.com/araihu/oie/pull/140),
[image context](https://github.com/araihu/oie/pull/142) and
[gallery navigation](https://github.com/araihu/oie/pull/143).

## 1. Goshtoso · Extract the viewport and controls

Start from [Margo's shared runtime](https://github.com/araihu/margo/blob/cad2306/assets/media-viewer.js)
and its [image](https://github.com/araihu/margo/blob/cad2306/test/browser/specs/image-viewer.spec.mjs)
and [Mermaid](https://github.com/araihu/margo/blob/cad2306/test/browser/specs/mermaid-viewer.spec.mjs)
scenarios. Preserve applicable attribution. The following names describe
proposed public responsibilities.

- **MediaViewport** accepts an existing image or host-rendered SVG and its
  intrinsic dimensions. Extract fitting, zoom limits, focal coordinates,
  keyboard, wheel, pointer tracking and pan. Expose fit, width, height,
  actual size, zoom, resize, source replacement and disposal. Distinguish a
  higher-quality source for the same item from a new selection.
- **MediaControls** binds to one viewport. Provide localized labels,
  optional control groups, current scale, accessible alternatives and
  slots for host actions. Allow the consumer to supply its own controls.
- Package the core for standalone HTML without requiring Alpine or a
  Markdown document. Provide the public templ integration, scoped styles
  and an on-demand asset path. Mount once per instance and release event
  handlers, observers and pointer capture on disposal.

**Exit check.** Render two independent instances, one inline and one in a
host-owned dialog. Test an SVG replacement, a hidden then visible container,
a delayed image, pinch-to-pan handoff, cancellation and repeated removal.
Verify page scrolling outside the expanded surface. Include the public
example and API documentation with the component.

## 2. Goshtoso · Add expansion and navigation

- **MediaViewer** composes the viewport and controls with optional
  expansion. Support a host that already owns a dialog. Exercise immersive
  controls, focus restoration, safe areas, fullscreen rejection and
  reduced motion. Resolve the zoom and gesture thresholds against a tall
  screenshot, panorama, small image and diagram.
- **MediaGallery** presents supplied items, a selection, thumbnails and
  previous/next controls. Accept stable item keys and request more items
  from the host at either boundary. Expose selection, dismissal and
  viewport changes. The host supplies ordering, data access and actions.
- Demonstrate drag direction, zoom precedence and interrupted gestures
  with a paged fixture. Check hybrid input, keyboard-only use, touch,
  light/dark appearance and the Minimal theme.

**Exit check.** The demo works with and without the optional gallery.
Prepending items keeps the selected key stable. Test a missing thumbnail,
a failed page and a source replaced during zoom. Run the Goshtoso site
and isolated consumer checks using the [site module contracts](https://github.com/araihu/goshtoso/blob/019207d1/docs/SITE_MODULE_CONTRACTS.md).
Record a consumable revision before migrating Margo.

## 3. Margo · Migrate both consumers

1. Adopt the public Goshtoso runtime for opted-in Markdown images. Keep
   figure eligibility, captions, alt text, inline reading position,
   presentation exclusions, image fallbacks and print layout in Margo.
2. Reuse the same viewport for Mermaid. Keep rendering and accessible
   source in Margo. Preserve position when theme changes replace the SVG.
3. Verify inline and locally served assets, independent standalone HTML and
   site fragment navigation. Remove duplicated gesture and dialog code
   after both paths pass. Preserve existing entry points used by site
   initialization during the migration.

**Exit check.** Run both viewer suites, including print, focus, help,
fullscreen fallback and teardown. Add rotation and late-replacement
regressions. Confirm each document loads the runtime once and a document
without a viewer avoids the optional payload. Record the compatible
Goshtoso and Margo revisions together.

## 4. Oiê · Integrate one image

- Follow the [upstream dependency workflow](oie-spec.md#113-upstream-dependency-workflow)
  for both modules. Resolve open PR commits to concrete Go pseudo-versions,
  record them and move to releases when available. Verify the resolved
  module graph in an isolated consumer.
- Compose the viewport inside the existing [image dialog](../internal/adapters/web/previews.templ).
  Preserve the desktop header and actions. Let Oiê own modal lifecycle,
  visible viewport, focus return and navigation. Load the viewer on demand
  and preserve a first tap while its assets arrive.
- Connect [preview updates](../internal/adapters/web/previews.js) to the
  selected item and revision. Show the preview during the original fetch,
  decode before swapping and ignore stale completions. Test the timeline,
  global catalog, conversation drawer and starred messages. Include the
  existing forwarding preview as a regression case.

**Exit check.** Exercise delayed success, offline failure, explicit retry,
close during loading, live fragment replacement and removal. Compare cold
chat payload and viewer opening with the baseline. Measure every painted
frame per [UI stability](ui-stability.md). Allow at most one CSS pixel of
unintended movement in the timeline or composer at fixed viewport size.

## 5. Oiê · Integrate actions

Reuse [source-message stars](message-stars.md), image details and canonical
message navigation. Share one file preparation path with the [iOS attachment
viewer](../internal/adapters/web/documents.js). Account for the
[download interceptor and desktop bridge](../internal/adapters/web/runtime.js).
Preserve exact originals, bound temporary copies and clean up object URLs.

**Exit check.** Verify share support with the actual file, cancellation,
denial, delayed preparation, clipboard failure and Save original fallback.
Check saved bytes and filename, desktop Save/Cancel and a single open
viewer on iOS. Close and reopen on a different image during preparation
and confirm no action silently targets the new selection. Test two images
sharing a message star.

## 6. Oiê · Add conversation image context and navigation

**Engine PR first.** The [shared-content contract](../api/openapi.yaml)
currently pages newest first across mixed media. Define an image-only
context read around a stable source item with bounded older and newer
pages. Specify engine/account/conversation scope, deterministic ties,
anchor mapping from message previews, partial indexing, missing anchors
and cursor validation in OpenAPI before implementing the operation.
Reuse the existing catalog index and generated query layer where possible.
Regenerate bindings and run contract, pagination and isolation checks.

**Browser PR next.** Bind the context to the Goshtoso gallery. Load bounded
windows on demand, preserve the selected identity across inserts and expose
retry for each failed direction. Separate nearby preview work from original
download policy. Handle live retraction, expiry and changed access.

**Exit check.** Start from an old image outside the loaded timeline. Verify
bounded reads independent of its depth in history, both directions, same-time
items, multiple images per message, mixed media, new arrivals and scoped
removals. With automatic downloads off, assert zero original requests for
unselected neighbors. Closing restores the invoking view even after paging.

## 7. Oiê · Validate and release

Tune transitions, inertia and pull-to-dismiss using the scenarios below.
Feed generic fixes back into Goshtoso and rerun Margo's affected cases.
Measure transfer bytes, concurrent loads and peak decoded image memory
separately. Document the selected limits and test repeated navigation,
close and reopen on a constrained device.

Use disposable fixtures. Cover desktop mouse, trackpad and keyboard,
Safari on the iPhone Simulator, the installed iOS PWA, Android Chrome
and its Back gesture, and the packaged desktop WebView. Test each relevant
path in English and Brazilian Portuguese. Record native, simulator and
emulated results separately, including unavailable checks.

Run the affected Go packages and browser scenarios, including
`previews.cjs`, `stars.cjs`, `documents.cjs`, `shared-content.cjs`,
`shared-content-scroll.cjs` and `fragment-navigation.cjs`. Run `make check`
for contract and generated changes. Follow [local CI](local-ci.md) and
verify Required CI on each Oiê PR before merge. Update the public Oiê
manual and shortcuts through an oie-site PR when the feature ships.

## Acceptance scenarios

| Scenario | Pass condition |
| --- | --- |
| Read a 1080 × 3600 screenshot | Double-tap a line, rotate, reveal controls and receive the original. The same line stays in view. A second double-tap restores fit. |
| Explore a panorama | Fit height, pinch and lift one finger. Movement continues smoothly. Reaching an edge never changes items during that pan. |
| Interrupt a gesture | Cancel a pinch and start a new drag. No stale motion, accidental dismissal or navigation occurs. |
| Return to the chat | Open over a draft, browse and dismiss. Recover the same message, selection and draft. A nested menu consumes its own dismissal. |
| Browse without gestures | Reach zoom, pan, navigation, actions and close with accessible controls. Verify focus and announcements with a screen reader. |
| Replace a slow original | Select B while A loads. A finishing or failing cannot change B, its controls or its metadata. |
| Navigate from global results | Neighbors belong to the selected conversation. Go to message reaches the visible image's source. Closing instead restores the original filters and position. |
| Fall back gracefully | Denied fullscreen, unsupported sharing, missing preview and reduced motion leave the core interaction usable. |
