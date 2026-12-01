package httpapi_test

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/araihu/oie/internal/application"
	"github.com/araihu/oie/internal/domain"
)

func TestBookmarkAutojoinPreservesLocalChoicesAndRestarts(t *testing.T) {
	p := &roomHTTPProtocol{protocolStub: &protocolStub{connected: true}, rooms: map[domain.ID]domain.RoomSession{}}
	e, store, _ := newMessagingEngine(t, t.TempDir(), p)
	p.host = e
	c := openTestConversation(t, e, "alice@localhost")
	bookmark := application.RoomBookmark{AccountID: c.AccountID, Address: "saved@rooms.localhost", Title: "Saved room", Nickname: "alice"}
	if err := e.RestoreRoomBookmark(t.Context(), bookmark); err != nil {
		t.Fatal(err)
	}
	room, err := store.RestoredRoom(t.Context(), c.AccountID, bookmark.Address)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = store.RoomIntent(t.Context(), room.ID); !errors.Is(err, application.ErrNotFound) {
		t.Fatal("bookmark without autojoin created an intent", err)
	}
	bookmark.AutoJoin = true
	errorsFound := make(chan error, 8)
	var group sync.WaitGroup
	for i := 0; i < cap(errorsFound); i++ {
		group.Add(1)
		go func() { defer group.Done(); errorsFound <- e.RestoreRoomBookmark(t.Context(), bookmark) }()
	}
	group.Wait()
	close(errorsFound)
	for err := range errorsFound {
		if err != nil {
			t.Fatal(err)
		}
	}
	intent, err := store.RoomIntent(t.Context(), room.ID)
	if err != nil || !intent.Active || intent.Nickname != "alice" || intent.IntentRevisionID == "" {
		t.Fatalf("missing durable account-user join intent: %+v %v", intent, err)
	}
	before, _ := e.Snapshot(t.Context())
	if err = e.RestoreRoomBookmark(t.Context(), bookmark); err != nil {
		t.Fatal(err)
	}
	after, _ := e.Snapshot(t.Context())
	if before.Sequence != after.Sequence {
		t.Fatal("bookmark replay generated a new intent/event")
	}
	stop := runWorker(t, e)
	deadline := time.Now().Add(3 * time.Second)
	joined := false
	for time.Now().Before(deadline) {
		session, readErr := e.RoomSession(t.Context(), room.ID)
		if readErr == nil && session.State == "joined" && session.Nickname == "alice" {
			joined = true
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	stop()
	if updates, err := store.PendingRoomBookmarks(t.Context()); err != nil || len(updates) != 0 {
		t.Fatalf("import echoed a server bookmark: %+v %v", updates, err)
	}
	if !joined {
		t.Fatal("autojoin intent did not drive a protocol join with account username")
	}
	left, err := e.LeaveRoom(t.Context(), id(), room.ID, intent.IntentRevisionID)
	if err != nil {
		t.Fatal(err)
	}
	restarted, err := application.New(store, "local", func() (domain.ID, error) { return id(), nil }, time.Now)
	if err != nil {
		t.Fatal(err)
	}
	restarted.SetProtocols(p)
	if err = restarted.RestoreRoomBookmark(t.Context(), bookmark); err != nil {
		t.Fatal(err)
	}
	retained, err := store.RoomIntent(t.Context(), room.ID)
	if err != nil || retained.Active || retained.IntentRevisionID != left.Session.IntentRevisionID {
		t.Fatalf("bookmark autojoin revived explicit leave after restart: %+v %v", retained, err)
	}
}

func TestBookmarkAutojoinDoesNotReplaceNicknameOrRevokedIntent(t *testing.T) {
	for _, revoked := range []bool{false, true} {
		p := &roomHTTPProtocol{protocolStub: &protocolStub{connected: true}, rooms: map[domain.ID]domain.RoomSession{}}
		e, store, _ := newMessagingEngine(t, t.TempDir(), p)
		p.host = e
		c := openTestConversation(t, e, "alice@localhost")
		bookmark := application.RoomBookmark{AccountID: c.AccountID, Address: "saved@rooms.localhost", Title: "Saved room", Nickname: "alice"}
		if err := e.RestoreRoomBookmark(t.Context(), bookmark); err != nil {
			t.Fatal(err)
		}
		room, err := store.RestoredRoom(t.Context(), c.AccountID, bookmark.Address)
		if err != nil {
			t.Fatal(err)
		}
		manual, err := e.JoinRoom(t.Context(), id(), room.ID, "Explicit nickname", "")
		if err != nil {
			t.Fatal(err)
		}
		if revoked {
			if err = e.RoomSessionChanged(t.Context(), domain.RoomSession{AccountID: c.AccountID, ConversationID: room.ID, IntentRevisionID: manual.Session.IntentRevisionID, State: "failed", Revoked: true, LastErrorCode: "removed"}); err != nil {
				t.Fatal(err)
			}
		}
		before, _ := store.RoomIntent(t.Context(), room.ID)
		bookmark.AutoJoin = true
		if err = e.RestoreRoomBookmark(t.Context(), bookmark); err != nil {
			t.Fatal(err)
		}
		after, err := store.RoomIntent(t.Context(), room.ID)
		if err != nil || before.IntentRevisionID != after.IntentRevisionID || before.Active != after.Active || before.Nickname != after.Nickname {
			t.Fatalf("bookmark replaced explicit choice/revocation: %+v %+v %v", before, after, err)
		}
	}
}

func TestRoomBookmarkUpdatesFollowExplicitConfirmedEntry(t *testing.T) {
	p := &roomHTTPProtocol{protocolStub: &protocolStub{connected: true}, rooms: map[domain.ID]domain.RoomSession{}}
	e, store, _ := newMessagingEngine(t, t.TempDir(), p)
	c := openTestConversation(t, e, "alice@localhost")
	result, err := e.OpenRoom(t.Context(), id(), c.AccountID, "room@rooms.localhost", "Alice", "", false)
	if err != nil {
		t.Fatal(err)
	}
	room := result.Conversation
	intent, err := store.RoomIntent(t.Context(), room.ID)
	if err != nil {
		t.Fatal(err)
	}
	pending := func(want ...domain.ID) {
		t.Helper()
		rows, err := store.PendingRoomBookmarks(t.Context())
		if err != nil || len(rows) != len(want) {
			t.Fatalf("pending updates: %+v, %v", rows, err)
		}
		for i, rev := range want {
			if rows[i].IntentRevisionID != rev {
				t.Fatalf("wrong pending revision: %+v", rows[i])
			}
		}
	}
	pending()
	intent.State = "joined"
	if err := e.RoomSessionChanged(t.Context(), intent); err != nil {
		t.Fatal(err)
	}
	pending(intent.IntentRevisionID)
	left, err := e.LeaveRoom(t.Context(), id(), room.ID, intent.IntentRevisionID)
	if err != nil {
		t.Fatal(err)
	}
	if err := e.RoomSessionChanged(t.Context(), intent); err != nil {
		t.Fatal(err)
	}
	if err := store.CompleteRoomBookmark(t.Context(), room.ID, intent.IntentRevisionID); err != nil {
		t.Fatal(err)
	}
	pending(left.Session.IntentRevisionID)
	if err := store.CompleteRoomBookmark(t.Context(), room.ID, left.Session.IntentRevisionID); err != nil {
		t.Fatal(err)
	}
	pending()
}

type recordingBookmarkProtocol struct {
	*roomHTTPProtocol
	published chan domain.RoomSession
}

func (p *recordingBookmarkProtocol) SetRoomBookmarkAutojoin(ctx context.Context, account domain.Account, room domain.Conversation, intent domain.RoomSession) error {
	if account.ID != intent.AccountID || room.ID != intent.ConversationID {
		return application.ErrInvalid
	}
	select {
	case p.published <- intent:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func TestRoomBookmarkWorkerPublishesJoinAndLeave(t *testing.T) {
	p := &recordingBookmarkProtocol{roomHTTPProtocol: &roomHTTPProtocol{protocolStub: &protocolStub{connected: true}, rooms: map[domain.ID]domain.RoomSession{}}, published: make(chan domain.RoomSession, 2)}
	e, _, _ := newMessagingEngine(t, t.TempDir(), p)
	p.host = e
	c := openTestConversation(t, e, "alice@localhost")
	room, err := e.OpenRoom(t.Context(), id(), c.AccountID, "room@rooms.localhost", "Alice", "", false)
	if err != nil {
		t.Fatal(err)
	}
	stop := runWorker(t, e)
	defer stop()
	await := func(active bool) domain.RoomSession {
		t.Helper()
		select {
		case s := <-p.published:
			if s.ConversationID != room.Conversation.ID || s.Active != active {
				t.Fatalf("wrong bookmark update: %+v", s)
			}
			return s
		case <-time.After(15 * time.Second):
			t.Fatal("bookmark worker did not publish")
			return domain.RoomSession{}
		}
	}
	joined := await(true)
	if _, err := e.LeaveRoom(t.Context(), id(), room.Conversation.ID, joined.IntentRevisionID); err != nil {
		t.Fatal(err)
	}
	await(false)
}
