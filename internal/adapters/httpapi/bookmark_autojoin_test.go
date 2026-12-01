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

func (p *recordingBookmarkProtocol) SetRoomBookmarkAutojoin(ctx context.Context, account domain.Account, room domain.Conversation, intent domain.RoomSession, admit func(context.Context) (bool, error)) error {
	if account.ID != intent.AccountID || room.ID != intent.ConversationID {
		return application.ErrInvalid
	}
	current, err := admit(ctx)
	if err != nil || !current {
		return err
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

func TestRoomBookmarkAdmissionAndRevocation(t *testing.T) {
	p := &roomHTTPProtocol{protocolStub: &protocolStub{connected: true}, rooms: map[domain.ID]domain.RoomSession{}}
	e, store, _ := newMessagingEngine(t, t.TempDir(), p)
	account := openTestConversation(t, e, "alice@localhost").AccountID
	ctx := t.Context()
	for _, address := range []string{"first@rooms.localhost", "second@rooms.localhost"} {
		room, err := e.OpenRoom(ctx, id(), account, address, "Alice", "", false)
		if err != nil {
			t.Fatal(err)
		}
		s, err := store.RoomIntent(ctx, room.Conversation.ID)
		if err != nil {
			t.Fatal(err)
		}
		s.State = "joined"
		if err := e.RoomSessionChanged(ctx, s); err != nil {
			t.Fatal(err)
		}
	}
	// Hold a snapshot of the entire publisher batch. While its first write
	// is in flight, access to both rooms is revoked.
	batch, err := store.PendingRoomBookmarks(ctx)
	if err != nil || len(batch) != 2 {
		t.Fatalf("expected two confirmed bookmarks: %+v %v", batch, err)
	}
	first, second := batch[0], batch[1]
	if admitted, err := store.AdmitRoomBookmark(ctx, first.ConversationID, first.IntentRevisionID); err != nil || !admitted {
		t.Fatalf("first admission: %v %v", admitted, err)
	}
	// A newer nickname can wait for confirmation while the first write is
	// in flight. A stale no-op or acknowledgement must retain its evidence.
	renamed, err := e.JoinRoom(ctx, id(), first.ConversationID, "New nickname", first.IntentRevisionID)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.CompleteRoomBookmark(ctx, first.ConversationID, first.IntentRevisionID); err != nil {
		t.Fatal(err)
	}
	batch[0] = renamed.Session
	for _, s := range batch {
		s.State, s.LastErrorCode, s.Revoked = "failed", "removed", true
		if err := e.RoomSessionChanged(ctx, s); err != nil {
			t.Fatal(err)
		}
	}
	if admitted, err := store.AdmitRoomBookmark(ctx, second.ConversationID, second.IntentRevisionID); err != nil || admitted {
		t.Fatalf("stale batch entry admitted: %v %v", admitted, err)
	}
	// A late IQ acknowledgement must leave the correcting write pending.
	if err := store.CompleteRoomBookmark(ctx, first.ConversationID, first.IntentRevisionID); err != nil {
		t.Fatal(err)
	}
	updates, err := store.PendingRoomBookmarks(ctx)
	if err != nil || len(updates) != 1 || updates[0].Active || updates[0].ConversationID != first.ConversationID || updates[0].IntentRevisionID == first.IntentRevisionID {
		t.Fatalf("expected only the in-flight write to need correction: %+v %v", updates, err)
	}
}

func TestOfflineLeaveBookmarkSurvivesUnconfirmedRejoin(t *testing.T) {
	p := &roomHTTPProtocol{protocolStub: &protocolStub{connected: true}, rooms: map[domain.ID]domain.RoomSession{}}
	e, store, _ := newMessagingEngine(t, t.TempDir(), p)
	account := openTestConversation(t, e, "alice@localhost").AccountID
	ctx := t.Context()
	room, err := e.OpenRoom(ctx, id(), account, "room@rooms.localhost", "Alice", "", false)
	if err != nil {
		t.Fatal(err)
	}
	first, err := store.RoomIntent(ctx, room.Conversation.ID)
	if err != nil {
		t.Fatal(err)
	}
	first.State = "joined"
	if err := e.RoomSessionChanged(ctx, first); err != nil {
		t.Fatal(err)
	}
	if ok, err := store.AdmitRoomBookmark(ctx, room.Conversation.ID, first.IntentRevisionID); err != nil || !ok {
		t.Fatalf("initial publication: %v %v", ok, err)
	}
	left, err := e.LeaveRoom(ctx, id(), room.Conversation.ID, first.IntentRevisionID)
	if err != nil {
		t.Fatal(err)
	}
	joined, err := e.JoinRoom(ctx, id(), room.Conversation.ID, "Alice", left.Session.IntentRevisionID)
	if err != nil {
		t.Fatal(err)
	}
	updates, err := store.PendingRoomBookmarks(ctx)
	if err != nil || len(updates) != 1 || updates[0].Active || updates[0].IntentRevisionID != left.Session.IntentRevisionID {
		t.Fatalf("unconfirmed rejoin dropped the leave: %+v %v", updates, err)
	}
	confirmed := joined.Session
	confirmed.State = "joined"
	if err := e.RoomSessionChanged(ctx, confirmed); err != nil {
		t.Fatal(err)
	}
	if err := store.CompleteRoomBookmark(ctx, room.Conversation.ID, left.Session.IntentRevisionID); err != nil {
		t.Fatal(err)
	}
	updates, err = store.PendingRoomBookmarks(ctx)
	if err != nil || len(updates) != 1 || !updates[0].Active || updates[0].IntentRevisionID != joined.Session.IntentRevisionID {
		t.Fatalf("confirmed rejoin did not supersede leave: %+v %v", updates, err)
	}
	// The first enable can still reach the server after both the leave
	// and the rejoin. Keep that evidence through the new confirmation.
	confirmed.State, confirmed.LastErrorCode, confirmed.Revoked = "failed", "removed", true
	if err := e.RoomSessionChanged(ctx, confirmed); err != nil {
		t.Fatal(err)
	}
	if err := store.CompleteRoomBookmark(ctx, room.Conversation.ID, first.IntentRevisionID); err != nil {
		t.Fatal(err)
	}
	updates, err = store.PendingRoomBookmarks(ctx)
	if err != nil || len(updates) != 1 || updates[0].Active || updates[0].IntentRevisionID == confirmed.IntentRevisionID {
		t.Fatalf("revocation lost outstanding correction: %+v %v", updates, err)
	}

}
