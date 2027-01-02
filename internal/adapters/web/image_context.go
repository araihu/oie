package web

import (
	"bytes"
	"net/http"

	"github.com/araihu/oie/internal/adapters/httpapi/engineapi"
)

const imagePageSize = 8

// The remote panel is rendered before its opener is known. This inert pixel never contacts a provider.
const emptyGalleryImage = "data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs="

func (s *Server) imageContext(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	q := r.URL.Query()
	direction := engineapi.GetImageContextParamsDirection(q.Get("direction"))
	p := engineapi.GetImageContextParams{EngineId: q.Get("engineId"), AccountId: q.Get("accountId"), ConversationId: q.Get("conversationId"), PreviewId: q.Get("previewId"), Direction: &direction, Limit: new(imagePageSize)}
	if !validOperationKey(p.EngineId) || !validOperationKey(p.AccountId) || !validOperationKey(p.ConversationId) || !validOperationKey(p.PreviewId) ||
		(direction != "older" && direction != "newer" && direction != "around") {
		w.WriteHeader(http.StatusBadRequest)
		return
	}
	result, err := s.client.GetImageContextWithResponse(r.Context(), &p)
	if err != nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	// A proxy 404 or transport failure cannot establish that an image was removed.
	if problem := result.ApplicationproblemJSON404; problem != nil && problem.Status == http.StatusNotFound && problem.Code == "not_found" {
		w.WriteHeader(http.StatusGone)
		return
	}
	if !validImageContext(result.JSON200, p) {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	v := s.baseView(r)
	v.EngineID = p.EngineId
	var html bytes.Buffer
	if err := imageContextPage(v, *result.JSON200).Render(r.Context(), &html); err != nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write(html.Bytes())
}

func validImageContext(page *engineapi.ImageContext, q engineapi.GetImageContextParams) bool {
	if page == nil || page.Indexing.State != "complete" && page.Indexing.State != "pending" {
		return false
	}
	around := *q.Direction == "around"
	if len(page.Items) > 2*imagePageSize+1 || !around && len(page.Items) > imagePageSize {
		return false
	}
	seen := map[string]bool{}
	for _, item := range page.Items {
		m, p := item.Message, item.Preview
		if item.Kind != "image" || !validOperationKey(item.Id) || !validOperationKey(m.Id) || m.AccountId != q.AccountId || m.ConversationId != q.ConversationId ||
			m.Retraction != nil || m.Moderation != nil || p == nil || p.Kind != "image" || !validOperationKey(p.Id) || !validPreviewStatus(*p, p.Id) ||
			p.AccountId != m.AccountId || p.ConversationId != m.ConversationId || p.MessageId != m.Id || p.Url != item.Url || seen[p.Id] {
			return false
		}
		seen[p.Id] = true
	}
	if len(page.Items) == 0 && page.Indexing.State == "pending" {
		return true
	}
	return seen[q.PreviewId] == around
}
