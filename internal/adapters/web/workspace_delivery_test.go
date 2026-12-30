package web

import (
	"bytes"
	"compress/gzip"
	"encoding/base64"
	"io"
	"net/http"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
)

func TestWorkspacePresentationToken(t *testing.T) {
	// A missing engine still renders the shell, including the request token.
	backend := httptest.NewServer(http.NotFoundHandler())
	defer backend.Close()
	server, err := New(backend.URL)
	if err != nil {
		t.Fatal(err)
	}
	secret := base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{37}, 32))
	cookie := &http.Cookie{Name: csrfCookie, Value: secret}
	render := func(encoding, site string) string {
		req := httptest.NewRequest("GET", "/?lang=en", nil)
		req.AddCookie(cookie)
		req.Header.Set("Accept-Encoding", encoding)
		req.Header.Set("Sec-Fetch-Site", site)
		w := httptest.NewRecorder()
		server.ServeHTTP(w, req)
		if w.Header().Get("Cache-Control") != "no-store" || !strings.Contains(strings.Join(w.Header().Values("Vary"), ","), "Accept-Encoding") {
			t.Fatal("personalized document lost cache constraints")
		}
		if encoding != "gzip" || site == "cross-site" {
			if w.Header().Get("Content-Encoding") != "" {
				t.Fatal("expected identity representation")
			}
			return w.Body.String()
		}
		if w.Header().Get("Content-Encoding") != "gzip" {
			t.Fatal("expected compressed workspace")
		}
		r, err := gzip.NewReader(w.Body)
		if err != nil {
			t.Fatal(err)
		}
		raw, err := io.ReadAll(r)
		if err != nil {
			t.Fatal(err)
		}
		if err := r.Close(); err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(raw, []byte(secret)) {
			t.Fatal("compressed document echoed cookie secret")
		}
		token := regexp.MustCompile(`name="oie-csrf" content="([^"]+)"`).FindSubmatch(raw)
		if len(token) != 2 {
			t.Fatal("missing csrf token")
		}
		return string(token[1])
	}
	a, b := render("gzip", "same-origin"), render("gzip", "none")
	if a == b {
		t.Fatal("token reused across compressed responses")
	}
	for _, site := range []string{"same-origin", "cross-site"} {
		encoding := "gzip;q=0"
		if site == "cross-site" {
			encoding = "gzip"
		}
		if !strings.Contains(render(encoding, site), secret) {
			t.Fatal("missing identity form token")
		}
	}
	for _, tc := range []struct {
		token string
		valid bool
	}{{a, true}, {b, true}, {secret, true}, {a[:24] + b[24:], false}, {a[1:], false}, {"", false}} {
		req := httptest.NewRequest("POST", "/ui/messages/send", nil)
		req.AddCookie(cookie)
		req.Header.Set("X-CSRF-Token", tc.token)
		if validCSRF(req) != tc.valid {
			t.Fatal("unexpected token decision")
		}
		req.Header.Set("Sec-Fetch-Site", "cross-site")
		if validCSRF(req) {
			t.Fatal("accepted cross-site write")
		}
	}
}
