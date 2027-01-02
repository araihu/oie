package web

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestImageContextRemovalRequiresEngineConfirmation(t *testing.T) {
	for _, tc := range []struct {
		name, contentType, body string
		want                    int
	}{
		{"proxy", "text/plain", "not found", http.StatusServiceUnavailable},
		{"unrelated problem", "application/problem+json", `{"status":404,"code":"route_missing"}`, http.StatusServiceUnavailable},
		{"removed", "application/problem+json", `{"status":404,"code":"not_found"}`, http.StatusGone},
	} {
		t.Run(tc.name, func(t *testing.T) {
			backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				q := r.URL.Query()
				if r.Method != http.MethodGet || r.URL.Path != "/api/v1/shared-content/image-context" ||
					q.Get("accountId") != testAccount || q.Get("engineId") != testEngine || q.Get("conversationId") != testChat ||
					q.Get("previewId") != testRevision || q.Get("direction") != "around" || q.Get("limit") != "8" {
					t.Errorf("unexpected gallery read %s %s", r.Method, r.URL)
				}
				w.Header().Set("Content-Type", tc.contentType)
				w.WriteHeader(http.StatusNotFound)
				_, _ = w.Write([]byte(tc.body))
			}))
			defer backend.Close()
			ui, err := New(backend.URL)
			if err != nil {
				t.Fatal(err)
			}
			path := "/ui/image-context?engineId=" + testEngine + "&accountId=" + testAccount + "&conversationId=" + testChat + "&previewId=" + testRevision
			for direction, want := range map[string]int{"around": tc.want, "all": http.StatusBadRequest} {
				w := httptest.NewRecorder()
				ui.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path+"&direction="+direction, nil))
				if w.Code != want || w.Header().Get("Cache-Control") != "no-store" {
					t.Fatalf("direction %q: status %d, headers %v", direction, w.Code, w.Header())
				}
			}
		})
	}
}
