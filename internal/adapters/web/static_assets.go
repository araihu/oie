package web

import (
	"bytes"
	"compress/gzip"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/araihu/goshtoso/assets"
	"github.com/araihu/oie/internal/adapters/cachehttp"
	"github.com/araihu/oie/internal/adapters/web/appicons"
)

// Only embedded files can enter this path. Never select compression for a
// dynamic response just by inspecting its MIME type.
func staticAsset(policy cachehttp.Policy, contentType string, data []byte) http.Handler {
	tag := cachehttp.Digest(data)
	kind, _, _ := mime.ParseMediaType(contentType)
	compressible := kind == "text/javascript" || kind == "application/javascript" || kind == "text/css" || kind == "image/svg+xml"
	// Prepare each representation at most once, and only if requested.
	compressed := sync.OnceValues(func() ([]byte, string) {
		return compressStatic(kind, data)
	})
	serve := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Type", contentType)
		body, etag := data, tag
		if compressible {
			h.Add("Vary", "Accept-Encoding")
			if r.Header.Get("Range") == "" && h.Get("Content-Encoding") == "" && acceptsGzip(r.Header.Values("Accept-Encoding")) {
				if encoded, encodedTag := compressed(); encoded != nil {
					body, etag = encoded, encodedTag
					h.Set("Content-Encoding", "gzip")
				}
			}
		}
		h.Set("ETag", etag)
		// ServeContent implements byte ranges and If-Match. For full responses,
		// write the shared bytes directly instead of allocating a copy buffer.
		if r.Header.Get("Range") != "" || r.Header.Get("If-Match") != "" {
			http.ServeContent(w, r, r.URL.Path, time.Time{}, bytes.NewReader(body))
			return
		}
		h.Set("Content-Length", strconv.Itoa(len(body)))
		_, _ = w.Write(body)
	})
	regular := policy.Wrap(serve)
	if policy != cachehttp.Revalidate {
		return regular
	}
	immutable := cachehttp.PrivateImmutable.Wrap(serve)
	version := assetVersion(data)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.RawQuery == version {
			immutable.ServeHTTP(w, r)
			return
		}
		regular.ServeHTTP(w, r)
	})
}

func compressStatic(kind string, data []byte) ([]byte, string) {
	var buf bytes.Buffer
	// The wallpaper SVG embeds a large base64 WebP. The default compressor
	// stores most of it uncompressed.
	level := gzip.DefaultCompression
	if kind == "image/svg+xml" {
		level = gzip.BestCompression
	}
	z, err := gzip.NewWriterLevel(&buf, level)
	if err != nil {
		return nil, ""
	}
	if _, err = z.Write(data); err != nil || z.Close() != nil || buf.Len() >= len(data) {
		return nil, ""
	}
	return buf.Bytes(), cachehttp.Digest(buf.Bytes())
}

// The cache is bounded by the embedded filesystem. Only successful reads of
// canonical names are retained, never arbitrary request URLs or query strings.
type staticFiles struct {
	files    fs.FS
	handlers sync.Map
}

func (s *staticFiles) lookup(name, contentType string, policy cachehttp.Policy) http.Handler {
	if handler, ok := s.handlers.Load(name); ok {
		return handler.(http.Handler)
	}
	if !fs.ValidPath(name) {
		return nil
	}
	data, err := fs.ReadFile(s.files, name)
	if err != nil {
		return nil
	}
	handler, _ := s.handlers.LoadOrStore(strings.Clone(name), staticAsset(policy, contentType, data))
	return handler.(http.Handler)
}

// GoshtosoAssets serves the library's public static text files with the
// library's cache policy. Other requests still use its normal handler.
func GoshtosoAssets() http.Handler {
	files := &staticFiles{files: assets.FS()}
	fallback := assets.Handler()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(r.URL.Path, "/assets/")
		switch ext := path.Ext(name); ext {
		case ".js", ".mjs", ".css", ".svg":
			if serve := files.lookup(name, mime.TypeByExtension(ext), cachehttp.Policy{Control: assets.CacheControl(name)}); serve != nil {
				serve.ServeHTTP(w, r)
				return
			}
		}
		fallback.ServeHTTP(w, r)
	})
}

// Version the exact bytes delivered to the browser. When a nested import
// changes, the containing file must acquire a new URL as well.
func assetVersion(data []byte) string {
	return "v=" + strings.Trim(cachehttp.Digest(data), `"`)
}

func linkAsset(source []byte, name string, dependency []byte) []byte {
	return bytes.ReplaceAll(source, []byte("'"+name+"'"), []byte("'"+name+"?"+assetVersion(dependency)+"'"))
}

type browserAsset struct {
	version string
	data    []byte
	http.Handler
}

func uiAsset(contentType string, data []byte) *browserAsset {
	return &browserAsset{assetVersion(data), data, staticAsset(cachehttp.Revalidate, contentType, data)}
}

func browserFile(name string, hosted bool) *browserAsset {
	if hosted && name == "/ui/runtime.js" {
		return hostedRuntimeAsset
	}
	if a := uiAssets[name]; a != nil {
		return a
	}
	if a := emojiAssets[name]; a != nil {
		return a
	}
	if !hosted {
		return offlineAssets[name]
	}
	return nil
}

func (v view) assetURL(name string) string {
	if asset := browserFile(name, v.HostedSignIn); asset != nil && v.DevBuildID == "" {
		return name + "?" + asset.version
	}
	return name
}

// IsHostedAssetVersion only recognizes compiled, account-independent files.
// Authorization still runs before serving a hosted browser request.
func IsHostedAssetVersion(r *http.Request) bool {
	a := browserFile(r.URL.Path, true)
	return a != nil && r.URL.RawQuery == a.version && (r.Method == "GET" || r.Method == "HEAD")
}

var hostedRuntimeAsset = uiAsset("text/javascript", hostedRuntimeScript)

var uiAssets = map[string]*browserAsset{
	"/ui/draft-link-preview.js":       uiAsset("text/javascript", draftLinkPreviewScript),
	"/ui/draft-link-preview.css":      uiAsset("text/css", draftLinkPreviewStylesheet),
	"/ui/message-retractions.js":      uiAsset("text/javascript", messageRetractionsScript),
	"/ui/forwarding.js":               uiAsset("text/javascript", forwardingScript),
	"/ui/scheduling.js":               uiAsset("text/javascript", linkAsset(linkAsset(schedulingScript, "/ui/wavesurfer/player.mjs", waveSurferPlayer), "/ui/wavesurfer/record.mjs", waveSurferRecorder)),
	"/ui/scheduling.css":              uiAsset("text/css", schedulingStylesheet),
	"/ui/wavesurfer/LICENSE":          uiAsset("text/plain; charset=utf-8", waveSurferLicense),
	"/ui/wavesurfer/player.mjs":       uiAsset("text/javascript", waveSurferPlayer),
	"/ui/wavesurfer/record.mjs":       uiAsset("text/javascript", waveSurferRecorder),
	"/ui/message-audio.js":            uiAsset("text/javascript", linkAsset(messageAudioScript, "/ui/wavesurfer/player.mjs", waveSurferPlayer)),
	"/ui/audio-duration.js":           uiAsset("text/javascript", audioDurationScript),
	"/ui/sidebar.js":                  uiAsset("text/javascript", sidebarScript),
	"/ui/masonry.js":                  uiAsset("text/javascript", masonryScript),
	"/ui/presentation-time.js":        uiAsset("text/javascript", presentationTimeScript),
	"/ui/reset-data.js":               uiAsset("text/javascript", resetDataScript),
	"/ui/event-stream.js":             uiAsset("text/javascript", eventStreamScript),
	"/ui/inbox-cache.js":              uiAsset("text/javascript", inboxCacheScript),
	"/ui/mentions.js":                 uiAsset("text/javascript", mentionsScript),
	"/ui/mentions.css":                uiAsset("text/css", mentionsStylesheet),
	"/ui/notifications.js":            uiAsset("text/javascript", notificationScript),
	"/ui/notification-worker.js":      uiAsset("text/javascript", notificationWorkerScript),
	"/ui/notification.wav":            uiAsset("audio/wav", notificationSound),
	"/ui/room-management.js":          uiAsset("text/javascript", roomManagementScript),
	"/ui/new-conversation.js":         uiAsset("text/javascript", conversationPickerScript),
	"/ui/room-entry.js":               uiAsset("text/javascript", roomEntryScript),
	appicons.SpriteURL:                uiAsset("image/svg+xml", appIconSprite),
	"/ui/room-archive.js":             uiAsset("text/javascript", roomArchiveScript),
	"/ui/timeline.js":                 uiAsset("text/javascript", timelineScript),
	"/ui/timeline.css":                uiAsset("text/css", timelineStylesheet),
	"/ui/cache.js":                    uiAsset("text/javascript", linkAsset(cacheScript, "/ui/cache/lru-cache.min.mjs", cacheLibrary)),
	"/ui/cache/LICENSE.md":            uiAsset("text/plain; charset=utf-8", cacheLibraryLicense),
	"/ui/cache/lru-cache.min.mjs":     uiAsset("text/javascript", cacheLibrary),
	"/ui/documents.js":                uiAsset("text/javascript", documentsScript),
	"/ui/document.css":                uiAsset("text/css", documentStylesheet),
	"/ui/video-thumbnails.js":         uiAsset("text/javascript", videoThumbnailsScript),
	"/ui/video-frames.js":             uiAsset("text/javascript", videoFramesScript),
	"/ui/video-fallback.js":           uiAsset("text/javascript", videoFallbackScript),
	"/ui/video-indexed.js":            uiAsset("text/javascript", videoIndexedScript),
	"/ui/videos.js":                   uiAsset("text/javascript", videosScript),
	"/ui/video.css":                   uiAsset("text/css", videosStylesheet),
	"/ui/typing.js":                   uiAsset("text/javascript", typingScript),
	"/ui/contacts.js":                 uiAsset("text/javascript", contactsScript),
	"/ui/viewport.js":                 uiAsset("text/javascript", viewportScript),
	"/ui/reactions.js":                uiAsset("text/javascript", reactionsScript),
	"/ui/reactions.css":               uiAsset("text/css", reactionsStylesheet),
	"/ui/message-correction.css":      uiAsset("text/css", messageCorrectionStylesheet),
	"/ui/message-star.css":            uiAsset("text/css", messageStarStylesheet),
	"/ui/shared-actions.js":           uiAsset("text/javascript", sharedActionsScript),
	"/ui/shared-actions.css":          uiAsset("text/css", sharedActionsStylesheet),
	"/ui/read-state.js":               uiAsset("text/javascript", readStateScript),
	"/ui/runtime.js":                  uiAsset("text/javascript", runtimeScript),
	"/ui/navigation.js":               uiAsset("text/javascript", navigationScript),
	"/ui/shared-content.js":           uiAsset("text/javascript", sharedScript),
	"/ui/actions.js":                  uiAsset("text/javascript", actionsScript),
	"/ui/diagnostics.js":              uiAsset("text/javascript", diagnosticsScript),
	"/ui/stars.js":                    uiAsset("text/javascript", starsScript),
	"/ui/message-history.js":          uiAsset("text/javascript", messageHistoryScript),
	"/ui/message-history.css":         uiAsset("text/css", messageHistoryStylesheet),
	"/ui/sender.js":                   uiAsset("text/javascript", senderScript),
	"/ui/message-search.js":           uiAsset("text/javascript", messageSearchScript),
	"/ui/message-search.css":          uiAsset("text/css", messageSearchStylesheet),
	"/ui/conversation-search.js":      uiAsset("text/javascript", conversationSearchScript),
	"/ui/conversation-search.css":     uiAsset("text/css", conversationSearchStylesheet),
	"/ui/conversation-preferences.js": uiAsset("text/javascript", conversationPreferencesScript),
	"/ui/formatting.js":               uiAsset("text/javascript", formattingScript),
	"/ui/image-gallery.js":            uiAsset("text/javascript", imageGalleryScript),
	"/ui/previews.js":                 uiAsset("text/javascript", linkAsset(previewsScript, "/ui/image-gallery.js", imageGalleryScript)),
	"/ui/app.css":                     uiAsset("text/css", stylesheet),
	"/ui/chat-pattern.svg":            uiAsset("image/svg+xml", chatPattern),
	"/ui/preview-landscape.svg":       uiAsset("image/svg+xml", previewLandscape),
	"/ui/theme.js":                    uiAsset("text/javascript", themeScript),
	"/ui/live.js":                     uiAsset("text/javascript", liveScript),
}

// Keep the same classic-script evaluation and stylesheet cascade order. Build
// from the delivered bytes so a versioned nested dependency also invalidates
// its bundle. Keep individual URLs available to older pages and workers.
func init() {
	bundles := map[string][]string{
		"/ui/workspace.css": {
			"/ui/message-search.css", "/ui/conversation-search.css", "/ui/shared-actions.css",
			"/ui/message-star.css", "/ui/timeline.css", "/ui/video.css",
			"/ui/document.css", "/ui/emoji-picker.css", "/ui/mentions.css",
			"/ui/reactions.css", "/ui/message-history.css", "/ui/message-correction.css",
			"/ui/draft-link-preview.css", "/ui/scheduling.css",
		},
		"/ui/chat-controls.js": {
			"/ui/actions.js", "/ui/notifications.js", "/ui/masonry.js",
			"/ui/stars.js", "/ui/reactions.js", "/ui/sender.js",
			"/ui/message-history.js", "/ui/conversation-preferences.js", "/ui/contacts.js",
			"/ui/typing.js", "/ui/message-search.js", "/ui/conversation-search.js",
		},
		"/ui/attachments.js": {
			"/ui/previews.js", "/ui/videos.js", "/ui/message-audio.js",
			"/ui/video-thumbnails.js",
		},
		"/ui/workspace.js": {
			"/ui/shared-content.js", "/ui/shared-actions.js", "/ui/room-archive.js",
			"/ui/timeline.js", "/ui/reset-data.js",
		},
		"/ui/composer.js": {
			"/ui/draft-link-preview.js", "/ui/scheduling.js", "/ui/read-state.js",
			"/ui/emoji-picker.js", "/ui/emoji-completion.js", "/ui/mentions.js",
		},
	}
	for name, files := range bundles {
		kind, separator := "text/javascript", []byte("\n;\n")
		if path.Ext(name) == ".css" {
			kind, separator = "text/css", []byte("\n")
		}
		parts := make([][]byte, 0, len(files))
		for _, file := range files {
			parts = append(parts, browserFile(file, true).data)
		}
		uiAssets[name] = uiAsset(kind, bytes.Join(parts, separator))
	}
}

func acceptsGzip(headers []string) bool {
	wildcard := false
	for _, header := range headers {
		for entry := range strings.SplitSeq(header, ",") {
			coding, parameter, hasParameter := strings.Cut(entry, ";")
			coding = strings.ToLower(strings.TrimSpace(coding))
			if coding != "gzip" && coding != "*" {
				continue
			}
			allowed := true
			if hasParameter {
				key, value, ok := strings.Cut(strings.TrimSpace(parameter), "=")
				q, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
				allowed = ok && strings.EqualFold(strings.TrimSpace(key), "q") && err == nil && q > 0 && q <= 1
			}
			if coding == "gzip" {
				return allowed
			}
			wildcard = allowed
		}
	}
	return wildcard
}
