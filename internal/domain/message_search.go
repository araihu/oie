package domain

import (
	"strings"
	"time"
	"unicode/utf8"
)

const MaxSearchSenderNameLength = 1023

type MessageSearchQuery struct {
	Search, Cursor, ScopeHash string
	Sender, SenderName        string
	SentFrom, SentBefore      *time.Time
	AccountID, ConversationID ID
	AccountIDs                []ID
	IncludeEditHistory        bool
	IncludeRetracted          bool
	Limit                     int
}

// ValidTerms checks the message text and conversation filters after the caller
// trims free-text inputs. Selected sender names retain their exact spelling.
func (q MessageSearchQuery) ValidTerms() bool {
	filtered := q.Sender != "" || q.SenderName != "" || q.SentFrom != nil || q.SentBefore != nil
	if (filtered && q.ConversationID == "") || (!filtered && q.Search == "") {
		return false
	}
	valid := func(value string, max int) bool {
		return utf8.ValidString(value) && !strings.ContainsRune(value, 0) && utf8.RuneCountInString(value) <= max
	}
	return valid(q.Search, 200) && valid(q.Sender, 200) && valid(q.SenderName, MaxSearchSenderNameLength) &&
		(q.SentFrom == nil || q.SentBefore == nil || q.SentFrom.Before(*q.SentBefore))
}

type MessageSearchHit struct {
	Message                                              Message
	AccountLabel, ConversationTitle, ConversationAddress string
	SenderAddress, SenderAvatarHash                      string
	MatchedRevisionID                                    ID
	MatchedAt                                            time.Time
	Historical                                           bool
	MatchKind, Excerpt                                   string
	Preview                                              *MessageSearchPreview
}

type MessageSearchPreview struct {
	Kind, URL, ImageHash, FaviconHash string
}

type MessageSearchPage struct {
	Query                     string
	AccountID, ConversationID ID
	AccountIDs                []ID
	IncludeEditHistory        bool
	IncludeRetracted          bool
	Items                     []MessageSearchHit
	NextCursor                string
	MetadataIndexing          SharedContentIndex
}
