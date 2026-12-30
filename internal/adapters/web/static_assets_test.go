package web

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/araihu/goshtoso/assets"
	"github.com/araihu/oie/internal/adapters/cachehttp"
)

func requestStatic(handler http.Handler, method, path, encoding, validator, byteRange string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, nil)
	if encoding != "" {
		r.Header.Set("Accept-Encoding", encoding)
	}
	if validator != "" {
		r.Header.Set("If-None-Match", validator)
	}
	if byteRange != "" {
		r.Header.Set("Range", byteRange)
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	return w
}

func TestStaticAssetRepresentations(t *testing.T) {
	ui := &Server{}
	gs := GoshtosoAssets()
	for _, tc := range []struct {
		name    string
		handler http.Handler
		policy  string
	}{
		{"/ui/app.css?v=test", ui, "no-cache"},
		{"/ui/runtime.js", ui, "no-cache"},
		{"/ui/workspace.css", ui, "no-cache"},
		{"/ui/chat-controls.js", ui, "no-cache"},
		{"/ui/attachments.js", ui, "no-cache"},
		{"/ui/workspace.js", ui, "no-cache"},
		{"/ui/composer.js", ui, "no-cache"},

		{"/ui/wavesurfer/player.mjs", ui, "no-cache"},
		{"/ui/chat-pattern.svg", ui, "no-cache"},
		{"/ui/emoji-picker.js", ui, "no-cache"},
		{"/ui/offline-history.css", ui, "no-cache"},
		{"/offline-worker.js", ui, "no-cache"},
		{"/ui/brand/logo-light.svg", ui, "public, max-age=3600"},
		{"/assets/styles.css", gs, assets.RevalidateCacheControl},
		{"/assets/js/goshtoso.min.js", gs, assets.RevalidateCacheControl},
		{"/assets/js/runtime/htmx.org/" + assets.HTMXVersion() + "/htmx.min.js", gs, assets.ImmutableCacheControl},
	} {
		t.Run(tc.name, func(t *testing.T) {
			get := func(encoding, tag string) *httptest.ResponseRecorder {
				return requestStatic(tc.handler, "GET", tc.name, encoding, tag, "")
			}
			plain := get("", "")
			packed := get("br, GZip;q=0.8", "")
			if plain.Header().Get("Content-Encoding") != "" || packed.Header().Get("Content-Encoding") != "gzip" ||
				packed.Body.Len() >= plain.Body.Len() ||
				packed.Header().Get("Content-Type") != plain.Header().Get("Content-Type") {
				t.Fatalf("identity %v, gzip %v", plain.Header(), packed.Header())
			}
			for _, res := range []*httptest.ResponseRecorder{plain, packed} {
				h := res.Header()
				if res.Code != 200 || h.Get("Vary") != "Accept-Encoding" || h.Get("Cache-Control") != tc.policy ||
					h.Get("ETag") != cachehttp.Digest(res.Body.Bytes()) || h.Get("Content-Length") != strconv.Itoa(res.Body.Len()) {
					t.Fatalf("bad representation %d %v", res.Code, h)
				}
				encoding := h.Get("Content-Encoding")
				tag := h.Get("ETag")
				cached := get(encoding, "W/"+tag)
				if cached.Code != 304 || cached.Body.Len() != 0 || cached.Header().Get("ETag") != tag ||
					cached.Header().Get("Vary") != "Accept-Encoding" || cached.Header().Get("Cache-Control") != tc.policy ||
					cached.Header().Get("Content-Length") != "" {
					t.Fatalf("conditional response %d %v", cached.Code, cached.Header())
				}
				head := requestStatic(tc.handler, "HEAD", tc.name, encoding, "", "")
				if head.Code != 200 || head.Body.Len() != 0 || head.Header().Get("ETag") != tag ||
					head.Header().Get("Content-Length") != h.Get("Content-Length") ||
					head.Header().Get("Content-Encoding") != encoding {
					t.Fatalf("HEAD %d %v", head.Code, head.Header())
				}
			}
			if get("gzip", plain.Header().Get("ETag")).Code != 200 || get("identity", packed.Header().Get("ETag")).Code != 200 {
				t.Fatal("reused a validator from the wrong representation")
			}
			reader, err := gzip.NewReader(bytes.NewReader(packed.Body.Bytes()))
			if err != nil {
				t.Fatal(err)
			}
			decoded, err := io.ReadAll(reader)
			if err != nil || reader.Close() != nil || !bytes.Equal(decoded, plain.Body.Bytes()) {
				t.Fatal("decoded bytes differ", err)
			}
			partial := requestStatic(tc.handler, "GET", tc.name, "gzip", "", "bytes=1-7")
			if partial.Code != 206 || partial.Header().Get("Content-Encoding") != "" ||
				partial.Header().Get("ETag") != plain.Header().Get("ETag") || !bytes.Equal(partial.Body.Bytes(), decoded[1:8]) {
				t.Fatalf("range %d %v", partial.Code, partial.Header())
			}
		})
	}
}

func TestStaticAssetNegotiation(t *testing.T) {
	if got := requestStatic(&Server{}, "GET", "/ui/app.css", "br, *;q=0.5", "", ""); got.Header().Get("Content-Encoding") != "gzip" {
		t.Fatal("wildcard did not select gzip")
	}
	for _, encoding := range []string{"identity", "br", "xgzip", "gzip;q=0, *", "*;q=0", "gzip;q=oops", "gzip;q=1.1"} {
		res := requestStatic(&Server{}, "GET", "/ui/app.css", encoding, "", "")
		if !bytes.Equal(res.Body.Bytes(), stylesheet) || res.Header().Get("Content-Encoding") != "" {
			t.Errorf("unexpected compression for %q", encoding)
		}
	}
	for _, name := range []string{"/ui/notification.wav", "/ui/brand/favicon-32.png", "/ui/emoji/en.json", "/ui/cache/LICENSE.md"} {
		res := requestStatic(&Server{}, "GET", name, "gzip", "", "")
		if res.Code != 200 || res.Header().Get("Content-Encoding") != "" {
			t.Errorf("%s %d %v", name, res.Code, res.Header())
		}
	}
	if got := requestStatic(GoshtosoAssets(), "GET", "/assets/missing.js", "gzip", "", ""); got.Code != 404 ||
		got.Header().Get("Content-Encoding") != "" {
		t.Fatal("missing asset", got.Code, got.Header())
	}
}

func TestStaticAssetModeIsolation(t *testing.T) {
	hosted := &Server{createHostedKey: func(*http.Request, string) (string, error) { panic("unexpected key request") }}
	for _, ui := range []*Server{{}, hosted, {}} {
		expected := runtimeScript
		if ui == hosted {
			expected = hostedRuntimeScript
		}
		plain := requestStatic(ui, "GET", "/ui/runtime.js", "identity", "", "")
		if !bytes.Equal(plain.Body.Bytes(), expected) {
			t.Fatal("wrong runtime")
		}
		packed := requestStatic(ui, "GET", "/ui/runtime.js", "gzip", "", "")
		reader, err := gzip.NewReader(packed.Body)
		if err != nil {
			t.Fatal(err)
		}
		decoded, err := io.ReadAll(reader)
		if err != nil || reader.Close() != nil || !bytes.Equal(decoded, expected) {
			t.Fatal("wrong compressed runtime", err)
		}
	}
	if w := requestStatic(hosted, "GET", "/offline-worker.js", "gzip", "", ""); w.Code != 404 || w.Header().Get("Content-Encoding") != "" {
		t.Fatal("exposed offline worker")
	}
}

func BenchmarkStaticAssetGzip(b *testing.B) {
	handler := uiAssets["/ui/live.js"]
	req := httptest.NewRequest("GET", "/ui/live.js", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, req)
	b.ReportAllocs()
	for b.Loop() {
		w.Body.Reset()
		clear(w.Header())
		handler.ServeHTTP(w, req)
	}
}

func TestBrowserAssetVersion(t *testing.T) {
	local := view{}
	hosted := view{HostedSignIn: true}
	dev := view{DevBuildID: "fixture"}
	for _, name := range []string{"/ui/runtime.js", "/ui/app.css", "/ui/chat-pattern.svg", "/ui/cache/lru-cache.min.mjs", "/ui/emoji-picker.js", "/ui/offline-history.js"} {
		url := local.assetURL(name)
		plain := requestStatic(&Server{}, "GET", name, "", "", "")
		if url != name+"?"+assetVersion(plain.Body.Bytes()) || dev.assetURL(name) != name {
			t.Fatalf("bad asset URL for %s", name)
		}
		for _, encoding := range []string{"identity", "gzip"} {
			for _, path := range []string{url, name, url + "0", url + "&v=other"} {
				want := "no-cache"
				if path == url {
					want = cachehttp.PrivateImmutable.Control
				}
				res := requestStatic(&Server{}, "GET", path, encoding, "", "")
				if res.Code != 200 || res.Header().Get("Cache-Control") != want {
					t.Fatalf("%s %s %d %v", path, encoding, res.Code, res.Header())
				}
			}
		}
	}
	if local.assetURL("/ui/runtime.js") == hosted.assetURL("/ui/runtime.js") ||
		IsHostedAssetVersion(httptest.NewRequest("GET", local.assetURL("/ui/runtime.js"), nil)) ||
		!IsHostedAssetVersion(httptest.NewRequest("GET", hosted.assetURL("/ui/runtime.js"), nil)) ||
		IsHostedAssetVersion(httptest.NewRequest("GET", local.assetURL("/ui/offline-history.js"), nil)) {
		t.Fatal("hosted asset scope")
	}
	for source, dep := range map[string]string{"/ui/app.css": "/ui/chat-pattern.svg", "/ui/cache.js": "/ui/cache/lru-cache.min.mjs", "/ui/scheduling.js": "/ui/wavesurfer/record.mjs"} {
		res := requestStatic(&Server{}, "GET", source, "", "", "")
		if !bytes.Contains(res.Body.Bytes(), []byte(local.assetURL(dep))) {
			t.Fatalf("%s has a stale reference to %s", source, dep)
		}
	}
}
