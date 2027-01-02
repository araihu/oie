package httpapi_test

import (
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/araihu/oie/internal/adapters/httpapi/engineapi"
	"github.com/araihu/oie/internal/application"
	"github.com/araihu/oie/internal/domain"
)

func TestImageContextScopedSeeks(t *testing.T) {
	ctx := t.Context()
	e, store, server := newMessagingEngine(t, t.TempDir(), &protocolStub{})
	chat := openTestConversation(t, e, "alice@localhost")
	other := openTestConversation(t, e, "carol@localhost")
	at := time.Date(2025, 1, 1, 0, 0, 0, 0, time.UTC)
	const author = "alice@localhost"
	const scope = "xmpp:correct:sender:" + author
	add := func(c domain.Conversation, n int, body string) domain.Message {
		t.Helper()
		wire := fmt.Sprintf("photo-%d", n)
		if err := e.Receive(ctx, application.Incoming{AccountID: c.AccountID, Kind: "direct", Address: c.Address, Historical: true, CreatedAt: at.Add(time.Duration(n) * time.Minute), ProviderID: wire, OriginalText: body, Correction: &domain.MessageCorrection{Scope: scope, Author: author, ID: wire}}); err != nil {
			t.Fatal(err)
		}
		messages, err := e.Messages(ctx, c.ID, "", 1)
		if err != nil || len(messages) == 0 {
			t.Fatal(err)
		}
		for _, m := range messages {
			if m.OriginalText == body {
				return m
			}
		}
		t.Fatalf("missing %s: %v", body, len(messages))
		return domain.Message{}
	}
	index := func(messages ...domain.Message) {
		t.Helper()
		var batch []domain.SharedContentMutation
		for _, m := range messages {
			refs := application.MessageSharedReferences(m)
			for i := range refs {
				refs[i].ID = id()
				refs[i].RevisionID = id()
			}
			batch = append(batch, domain.SharedContentMutation{Message: m, ParserVersion: application.SharedContentVersion, References: refs})
		}
		if err := store.IndexSharedContent(ctx, batch); err != nil {
			t.Fatal(err)
		}
	}
	first := add(chat, 0, "https://example.test/first.jpg")
	pair := add(chat, 1, "caption https://example.test/a.png https://example.test/b.gif")
	previews, err := e.ConversationPreviews(ctx, chat.ID, []domain.ID{pair.ID})
	if err != nil || len(previews) != 2 {
		t.Fatal("source previews", err, len(previews))
	}
	state, err := e.Snapshot(ctx)
	if err != nil {
		t.Fatal(err)
	}
	limit := 1
	params := engineapi.GetImageContextParams{EngineId: string(state.ID), AccountId: string(chat.AccountID), ConversationId: string(chat.ID), PreviewId: string(previews[0].ID), Limit: &limit}
	client, err := engineapi.NewClientWithResponses(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	read := func(p engineapi.GetImageContextParams, status int) *engineapi.ImageContext {
		t.Helper()
		r, err := client.GetImageContextWithResponse(ctx, &p)
		if err != nil {
			t.Fatal(err)
		}
		if r.StatusCode() != status {
			t.Fatalf("status %d, want %d: %.300s", r.StatusCode(), status, r.Body)
		}
		return r.JSON200
	}
	if page := read(params, 200); page.Indexing.State != "pending" || len(page.Items) != 0 {
		t.Fatal("unindexed anchor", page)
	}
	index(first, pair, add(other, 0, "https://example.test/a.png"))
	more := []domain.Message{add(chat, 2, "https://example.test/s.mp4 https://example.test/d.pdf https://example.test/x.mp3")}
	for n := 3; n < 58; n++ {
		more = append(more, add(chat, n, fmt.Sprintf("https://example.test/%d.jpg", n)))
	}
	index(more...)
	page := read(params, 200)
	if len(page.Items) != 3 || page.Indexing.State != "complete" || !page.HasNewer || page.Items[1].Preview.Id != params.PreviewId {
		t.Fatal("old anchor", page)
	}
	for _, item := range page.Items {
		if item.Kind != "image" || item.Message.ConversationId != string(chat.ID) || item.Star == nil || item.Preview.DownloadState != "not_downloaded" {
			t.Fatal(item)
		}
	}
	// Determine the pair's order from stable reference IDs, independent of UUID generation order.
	pairItems := slices.DeleteFunc(slices.Clone(page.Items), func(i engineapi.SharedContentItem) bool { return i.Message.Id != string(pair.ID) })
	if len(pairItems) != 2 || pairItems[0].Id >= pairItems[1].Id {
		t.Fatal("ties", pairItems)
	}
	older, newer := engineapi.GetImageContextParamsDirection("older"), engineapi.GetImageContextParamsDirection("newer")
	p := params
	p.PreviewId = pairItems[0].Preview.Id
	p.Direction = &older
	before := read(p, 200)
	if len(before.Items) != 1 || before.HasOlder || before.Items[0].Message.Id != string(first.ID) {
		t.Fatal("old edge", before)
	}
	p.Direction = &newer
	after := read(p, 200)
	if len(after.Items) != 1 || !after.HasNewer || after.Items[0].Id != pairItems[1].Id {
		t.Fatal("newer tie", after)
	}
	p.PreviewId = after.Items[0].Preview.Id
	if next := read(p, 200); len(next.Items) != 1 || next.Items[0].Message.Id != string(more[1].ID) {
		t.Fatal("mixed media", next)
	}
	p.Limit = new(20)
	count := 0
	for {
		next := read(p, 200)
		if len(next.Items) > 20 {
			t.Fatal("unbounded page")
		}
		count += len(next.Items)
		if !next.HasNewer {
			break
		}
		p.PreviewId = next.Items[len(next.Items)-1].Preview.Id
	}
	if count != 55 {
		t.Fatalf("newer count %d", count)
	}
	p = params
	p.AccountId = string(id())
	read(p, 404)
	p = params
	p.EngineId = string(id())
	read(p, 404)
	p = params
	p.ConversationId = string(other.ID)
	read(p, 404)
	p = params
	p.PreviewId = "wrong"
	read(p, 400)
	p = params
	p.Limit = new(21)
	read(p, 400)
	p = params
	p.Direction = new(engineapi.GetImageContextParamsDirection("sideways"))
	read(p, 400)
	if err := e.Receive(ctx, application.Incoming{AccountID: chat.AccountID, Kind: "direct", Address: chat.Address, Retraction: &application.IncomingRetraction{Scope: scope, RemoteID: "photo-1", At: time.Now()}}); err != nil {
		t.Fatal(err)
	}
	read(params, 404)
	p = params
	p.PreviewId = before.Items[0].Preview.Id
	if next := read(p, 200); len(next.Items) != 2 || next.Items[1].Message.Id != string(more[1].ID) {
		t.Fatal("withdrawn neighbor", next)
	}
}
