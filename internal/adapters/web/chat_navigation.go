package web

import (
	"context"
	"net/http"
	"strconv"
	"strings"

	"github.com/araihu/oie/internal/adapters/httpapi/engineapi"
)

// WithRemoteNavigation enables the aggregate only for a separate engine.
// Each server owns one engine client. No view or authorization data is cached.
func WithRemoteNavigation() Option {
	return func(s *Server) { s.remoteNavigation = true }
}

func latestNavigationRequest(r *http.Request, v *view, fragment string) bool {
	if r.Method != "GET" || r.URL.Path != "/" || v.Section != "chats" || v.FocusMessage != "" || v.TimelineCursor != "" || v.InboxOnly || v.InfoView != "" || v.AccountPage != "" || v.ManagedAccount != "" || v.GlobalMessageSearch {
		return false
	}
	q := r.URL.Query()
	if q.Get("open") != "" || q.Get("notificationEngine") != "" || q.Get("editSchedule") != "" {
		return false
	}
	if fragment == "conversation" {
		return validOperationKey(v.ChatID)
	}
	return fragment == "" && r.Header.Get("HX-Request") != "true" && v.ChatID == "" && v.AccountFilter == "" && v.Filter == "all" && v.InboxPageCursor == "" && v.Query == ""
}

func validNavigation(v *view, page *engineapi.ChatNavigation) bool {
	engine, seq, ok := strings.Cut(page.Engine.EventCursor, ":")
	n, err := strconv.ParseInt(seq, 10, 64)
	if !ok || !validOperationKey(engine) || engine != page.Engine.Id || err != nil || n < 0 || strconv.FormatInt(n, 10) != seq ||
		!supportsEngineMinor(page.Engine.ApiVersion, 48) || len(page.Accounts.Items) > 100 {
		return false
	}
	selected := v.ChatID
	if selected == "" {
		if page.Inbox == nil || len(page.Inbox.Items) > 100 {
			return false
		}
		if len(page.Inbox.Items) == 0 {
			return page.Conversation == nil && page.Latest == nil
		}
		selected = page.Inbox.Items[0].Id
	} else if page.Inbox != nil {
		return false
	}
	c := page.Conversation
	if c == nil || !validOperationKey(selected) || c.Id != selected || !validOperationKey(c.AccountId) ||
		(v.AccountFilter != "" && c.AccountId != v.AccountFilter) || (page.Inbox != nil && c.AccountId != page.Inbox.Items[0].AccountId) {
		return false
	}
	if c.Request != nil || c.UnreadCount != 0 {
		return page.Latest == nil
	}
	return page.Latest != nil && page.Latest.Presentation != nil && validTimelinePage(*page.Latest, c.AccountId, c.Id, "older", nil, initialLatestSize)
}

// Older peers use the existing reads. Learn support from the first engine
// response. Subsequent eligible navigations obtain their cursor in one read.
func (s *Server) navigationSnapshot(ctx context.Context, r *http.Request, v *view, fragment string) (*engineapi.GetEngineResponse, *engineapi.ChatNavigation) {
	eligible := s.remoteNavigation && latestNavigationRequest(r, v, fragment)
	var identity *engineapi.GetEngineResponse
	readIdentity := func() bool {
		raw, err := s.client.GetEngine(ctx, v.requestLanguage)
		v.OfflineEngineStatus = offlineEngineStatus(raw, err)
		if err != nil {
			return false
		}
		identity, err = engineapi.ParseGetEngineResponse(raw)
		if err != nil {
			return false
		}
		if identity.JSON200 == nil {
			v.RemoteSignInURL = s.remoteSignIn(ctx, identity.ApplicationproblemJSON401)
			return false
		}
		if s.remoteNavigation {
			s.navigationSupported.Store(supportsEngineMinor(identity.JSON200.ApiVersion, 48) && identity.HTTPResponse.Header.Get("X-Oie-Mock") != "true")
		}
		return true
	}
	if !eligible || !s.navigationSupported.Load() {
		if !readIdentity() {
			return nil, nil
		}
		if !eligible || !s.navigationSupported.Load() {
			return identity, nil
		}
	}
	var params engineapi.GetChatNavigationParams
	if v.ChatID != "" {
		params.ConversationId = &v.ChatID
	}
	raw, err := s.client.GetChatNavigation(ctx, &params, v.requestLanguage)
	v.OfflineEngineStatus = offlineEngineStatus(raw, err)
	if err != nil {
		return nil, nil
	}
	if raw.StatusCode != http.StatusOK {
		_ = raw.Body.Close()
		switch raw.StatusCode {
		case http.StatusNotFound, http.StatusMethodNotAllowed, http.StatusUnauthorized, http.StatusForbidden:
			// A rolling downgrade can return an empty or non-JSON 404.
			if !readIdentity() {
				return nil, nil
			}
			return identity, nil
		default:
			return nil, nil
		}
	}
	response, err := engineapi.ParseGetChatNavigationResponse(raw)
	if err != nil || response.JSON200 == nil {
		return nil, nil
	}
	page := response.JSON200
	if !validNavigation(v, page) || (identity != nil && identity.JSON200.Id != page.Engine.Id) {
		return nil, nil
	}
	return &engineapi.GetEngineResponse{JSON200: &page.Engine, HTTPResponse: response.HTTPResponse}, page
}
