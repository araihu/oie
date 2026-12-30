package web

import (
	"bytes"
	"crypto/sha256"
	_ "embed"
	"fmt"
	"net/http"
)

//go:embed offline-worker.js
var offlineWorkerScript []byte

//go:embed offline-history.js
var offlineHistoryScript []byte

//go:embed offline-history.css
var offlineHistoryStylesheet []byte

//go:embed offline_history.templ
var offlineHistoryTemplate []byte

// Make the browser reinstall the worker when its precached assets change.
var offlineWorkerSource = func() []byte {
	hash := sha256.New()
	for _, asset := range [][]byte{offlineHistoryScript, offlineHistoryStylesheet, offlineHistoryTemplate, presentationTimeScript} {
		hash.Write(asset)
	}
	for _, lang := range []string{"en", "pt-BR"} {
		catalog, _ := localeFiles.ReadFile("locales/" + lang + ".json")
		hash.Write(catalog)
	}
	return fmt.Appendf(bytes.Clone(offlineWorkerScript), "\n// Offline asset revision: %x\n", hash.Sum(nil))
}()

func (s *Server) offlineHistoryEnabled() bool {
	return s.createHostedKey == nil && s.engineMode == nil
}

var offlineAssets = map[string]*browserAsset{
	"/offline-worker.js":          uiAsset("text/javascript; charset=utf-8", offlineWorkerSource),
	"/ui/offline-history.js":      uiAsset("text/javascript; charset=utf-8", offlineHistoryScript),
	"/ui/offline-history.css":     uiAsset("text/css; charset=utf-8", offlineHistoryStylesheet),
	"/ui/offline-history-time.js": uiAsset("text/javascript; charset=utf-8", presentationTimeScript),
}

func (s *Server) serveOfflineHistory(w http.ResponseWriter, r *http.Request) bool {
	asset := offlineAssets[r.URL.Path]
	if asset == nil && r.URL.Path != "/ui/offline-history" {
		return false
	}
	if !s.offlineHistoryEnabled() {
		http.NotFound(w, r)
		return true
	}
	if asset != nil {
		asset.ServeHTTP(w, r)
		return true
	}
	lang := locale(r)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_ = offlineHistoryPage(lang, s.catalogs[lang]).Render(r.Context(), w)
	return true
}
