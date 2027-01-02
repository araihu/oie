# Image viewer delivery and verification

Oiê shipped the conversation image gallery in
[v0.0.1-rc.68](https://github.com/araihu/oie/releases/tag/v0.0.1-rc.68)
on 2 January 2027. [Section 8.1](oie-spec.md#81-image-viewer-and-conversation-gallery)
defines the product behavior. The [viewer specification](image-viewer-discussion.md)
covers the interaction, engine contract and file handling.

## Delivery by stage

| Stage | Implementation | Verification |
| --- | --- | --- |
| 1. Goshtoso viewport and controls | [Goshtoso #406](https://github.com/araihu/goshtoso/pull/406) extracted MediaViewport and MediaControls for images and SVG. | [Viewport tests](https://github.com/araihu/goshtoso/blob/v0.6.6/site/tests/e2e/mediaviewport_test.go) exercise the shared component independently of a chat or Markdown document. |
| 2. Goshtoso viewer and gallery | [Goshtoso #407](https://github.com/araihu/goshtoso/pull/407) added MediaViewer and MediaGallery. The host supplies item keys, pages and actions. | [Viewer tests](https://github.com/araihu/goshtoso/blob/v0.6.6/site/tests/e2e/mediaviewer_test.go) cover expansion, touch, keyboard and gallery changes. |
| 3. Margo | [Margo #123](https://github.com/araihu/margo/pull/123) migrated Markdown images and Mermaid diagrams. Margo still owns figure eligibility, SVG rendering, help and print layout. | [Image](https://github.com/araihu/margo/blob/v0.0.37/test/browser/specs/image-viewer.spec.mjs) and [Mermaid](https://github.com/araihu/margo/blob/v0.0.37/test/browser/specs/mermaid-viewer.spec.mjs) regressions and a standalone document with both viewers. |
| 4. Oiê image viewer | [#139](https://github.com/araihu/oie/pull/139) hosted the viewer in the existing dialog and loaded its assets on demand. | [Opening measurements](message-previews.md#local-opening-comparison) and [preview tests](../tests/browser/previews.cjs) cover delayed loading, retry, focus and draft preservation. |
| 5. Oiê actions | [#140](https://github.com/araihu/oie/pull/140) added file and message actions. [#141](https://github.com/araihu/oie/pull/141) moved message copy feedback to a toast. | [Image actions](../tests/browser/fixtures/image-actions.cjs) and [stars](../tests/browser/stars.cjs) cover selection, cancellation and source identity. |
| 6. Oiê conversation gallery | [#142](https://github.com/araihu/oie/pull/142) added the image context read. [#143](https://github.com/araihu/oie/pull/143) connected the gallery. [#144](https://github.com/araihu/oie/pull/144) scoped live refreshes. | [Engine](../internal/adapters/httpapi/image_context_test.go), [web adapter](../internal/adapters/web/image_context_test.go) and [browser](../tests/browser/fixtures/image-gallery.cjs) checks cover paging, scope, partial results and confirmed removal. |
| 7. Oiê verification and release | [#145](https://github.com/araihu/oie/pull/145) included stages 4–6 and fixed the accessible image name. [#146](https://github.com/araihu/oie/pull/146) pinned the released modules and prepared rc.68. | [Gesture tests](../tests/browser/fixtures/image-gestures.cjs), [platform checks](message-previews.md#platform-checks) and [memory measurements](message-previews.md#memory-under-pressure). |

Oiê merged the cumulative branch in #145 at `a04f9192`. The earlier PRs
#139 through #144 were closed after their changes shipped. The release
commit is `9c0cc2a0`.

## Published dependencies

[Goshtoso v0.6.6](https://github.com/araihu/goshtoso/releases/tag/v0.6.6)
supplies the shared viewer to both applications.
[Margo v0.0.37](https://github.com/araihu/margo/releases/tag/v0.0.37)
uses that version. Oiê pins both in [go.mod](../go.mod). The
[isolated consumer check](message-previews.md#dependency-verification)
resolved the tags without local replacements and loaded the viewer script
and stylesheet once each in a document with both an image and a diagram.

The rc.68 desktop packages and server image shipped together.
[Helm 0.2.45](https://github.com/araihu/oie/releases/tag/helm-v0.2.45)
selects that image by default. The [manual and shortcuts](https://github.com/araihu/oie-site/pull/93)
cover the released behavior. A hosted installation needs engine API
0.49.0 for the gallery. An older engine can still open individual images.

## Acceptance scenarios

| Scenario | Expected result |
| --- | --- |
| Read a 1080 × 3600 screenshot | Double-tap a line, rotate, reveal controls and receive the original. The same line stays in view. A second double-tap restores fit. |
| Explore a panorama | Fit height, pinch and lift one finger. Keep panning without switching images at the edge. |
| Interrupt a gesture | Cancel a pinch and start a new drag. No stale motion, accidental dismissal or navigation occurs. |
| Return to a draft | Dismiss an open menu, then the viewer. Restore the invoking view, focus, scroll position and draft. |
| Browse without gestures | Use buttons and keyboard to zoom, pan, navigate and close. The viewport announces the selected image by name. |
| Replace a slow original | Select B while A loads. A finishing or failing cannot change B, its controls or its metadata. |
| Browse global results | Neighbors belong to the selected conversation. Go to message reaches the selected source. Closing instead restores the original filters and position. |
| Read an old item | Page in both directions beyond the loaded timeline. An interrupted read offers retry. A pending index can gain neighbors without changing the selection. |
| Disable automatic downloads | Open the gallery and inspect the strip. No unselected original is requested. Opening image information alone starts no download. |
| Use device actions | Cancel Share or Save and retain the image and zoom. Saving preserves the original bytes. Unsupported sharing or a failed copy leaves Save available. |
| Lose an image | A confirmed removal of the selection closes the viewer. A removed neighbor, a replaced fragment or a failed context request does not. |

## Verification limits

The [platform record](message-previews.md#platform-checks) distinguishes
native macOS, Safari and the installed web app in the iPhone Simulator,
Chrome and TalkBack in the Android emulator, and Linux Chromium automation.
The checks did not cover physical phones, a hardware trackpad, VoiceOver
or the other desktop WebViews. TalkBack verification used displayed speech
and the accessibility tree.

The [gallery measurements](message-previews.md#gallery-refresh-measurements)
recorded one active original read at a time and no live object URLs after
close. The 58.9 MiB peak estimates mounted image pixels in one fixture.
Decoder buffers, browser caches and GPU copies fall outside that estimate.
Under a 512 MiB Linux cgroup limit, one instrumented run exhausted memory.
The [run without DevTools](message-previews.md#memory-under-pressure)
completed 100 selections in 20 openings. These observations establish
neither a device memory budget nor a guarantee for other images.

For regression work, follow [local CI](local-ci.md). Run the image context
tests in the HTTP and web adapters. The browser entry points are
`previews.cjs` for gestures and actions, `shared-content.cjs` for the
gallery, and `stars.cjs` for message identity. Include `documents.cjs`
when changing the shared file reader.
