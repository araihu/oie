package web

import (
	"encoding/json"
	"github.com/araihu/oie/internal/adapters/httpapi/engineapi"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
)

func TestRemoteNavigationSnapshot(t *testing.T) {
	var fixture liveFixture
	identity := engineapi.Engine{Id: testEngine, ApiVersion: "0.48.0", EventCursor: testEngine + ":4"}
	data := engineapi.ChatNavigation{Engine: identity, Conversation: &engineapi.Conversation{Id: testChat, AccountId: testAccount},
		Accounts: engineapi.AccountPage{Items: []engineapi.Account{{Id: testAccount}}},
		Latest:   &engineapi.MessagePage{Items: []engineapi.Message{fixture.message()}, Presentation: &engineapi.MessagePresentation{}}}
	var calls, mode atomic.Int32
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/v1/engine":
			_ = json.NewEncoder(w).Encode(identity)
		case "/api/v1/chat-navigation":
			if r.URL.Query().Get("conversationId") != testChat {
				t.Error("missing conversation scope")
			}
			switch mode.Load() {
			case 1:
				w.WriteHeader(404)
			case 2:
				bad := data
				bad.Engine.EventCursor = testAccount + ":4"
				_ = json.NewEncoder(w).Encode(bad)
			default:
				_ = json.NewEncoder(w).Encode(data)
			}
		default:
			t.Error("unexpected read", r.URL.Path)
			w.WriteHeader(500)
		}
	}))
	defer backend.Close()
	s, err := New(backend.URL, WithRemoteNavigation())
	if err != nil {
		t.Fatal(err)
	}
	read := func() (*engineapi.GetEngineResponse, *engineapi.ChatNavigation) {
		r := httptest.NewRequest("GET", "/?chat="+testChat, nil)
		v := s.baseView(r)
		return s.navigationSnapshot(t.Context(), r, &v, "conversation")
	}
	for _, expected := range []int32{2, 1} {
		identity, page := read()
		if identity == nil || page == nil || calls.Swap(0) != expected {
			t.Fatal("unexpected read sequence")
		}
	}
	mode.Store(1)
	if id, page := read(); id == nil || page != nil {
		t.Fatal("missing-operation fallback failed")
	}
	mode.Store(2)
	if id, page := read(); id != nil || page != nil {
		t.Fatal("trusted a foreign cursor")
	}
	v := view{ChatID: testChat}
	data.Latest.Items[0].ConversationId = testAccount
	if validNavigation(&v, &data) {
		t.Fatal("trusted a foreign message")
	}
}
