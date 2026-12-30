package web

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"

	"github.com/a-h/templ"

	"github.com/araihu/oie/internal/adapters/httpapi/engineapi"
)

// A conversation fragment may reuse the inbox only within the same engine,
// account filter, query and locale. Theme changes apply to the mounted DOM.
func (v view) conversationScope() string {
	data, _ := json.Marshal([]string{v.EngineID, v.AccountFilter, v.Section, v.Query, v.Locale})
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}

// Reuse requires the same row links and presentation, including filter and theme.
func (v view) inboxCacheScope() string {
	data, _ := json.Marshal([]string{v.conversationScope(), v.Filter, v.Theme, v.InboxPageCursor})
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}

// Compare server data rather than DOM enhanced by HTMX, avatars and local time.
func (v view) conversationListVersion() string {
	data, _ := json.Marshal([]any{v.Chats, v.Accounts, v.Locale, v.Section, v.Filter, v.Query, v.InboxPageCursor, v.InboxNext})
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}

// Enhancement changes local times and avatars, so compare server row data.
func (v view) conversationRowVersion(c engineapi.Conversation) string {
	c.LatestMessagePageCount = nil
	data, _ := json.Marshal([]any{c, v.Accounts, v.Locale})
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:])
}

// Only reuse the UI below the form fields. Every submission still gets its
// own destination, CSRF token, operation key and capability attributes.
// Hash the actual rendered controls so new conditional markup fails closed.
func composerContent(v view) templ.Component {
	return templ.ComponentFunc(func(ctx context.Context, w io.Writer) error {
		var controls bytes.Buffer
		if err := composerControls(v).Render(ctx, &controls); err != nil {
			return err
		}
		key := ""
		if v.Selected != nil && !v.Preview && v.ScheduleEdit == nil && v.FormTarget == "" && v.field("originalText") == "" {
			digest := sha256.New()
			_, _ = io.WriteString(digest, v.EngineID+":"+v.Selected.AccountId+":")
			_, _ = digest.Write(controls.Bytes())
			key = hex.EncodeToString(digest.Sum(nil))
		}
		reuse := key != "" && v.ComposerBase == key
		if err := composerBoundary(key, reuse).Render(ctx, w); err != nil {
			return err
		}
		if reuse {
			return nil
		}
		_, err := controls.WriteTo(w)
		return err
	})
}
