package sqlite

import (
	"context"

	"github.com/araihu/oie/internal/adapters/sqlite/dbgen"
	"github.com/araihu/oie/internal/application"
	"github.com/araihu/oie/internal/domain"
)

func (s *Store) ImageContext(ctx context.Context, q domain.ImageContextQuery) (domain.ImageContext, error) {
	var page domain.ImageContext
	tx, queries, err := beginRead(ctx, s)
	if err != nil {
		return page, err
	}
	defer func() { _ = tx.Rollback() }()
	conversation := string(q.ConversationID)
	anchor, err := queries.ImageContextAnchor(ctx, dbgen.ImageContextAnchorParams{PreviewID: string(q.PreviewID), AccountID: string(q.AccountID), ConversationID: conversation})
	if err != nil {
		return page, notFound(err)
	}
	const version = application.SharedContentVersion
	progress, err := queries.ImageContextProgress(ctx, dbgen.ImageContextProgressParams{ConversationID: conversation, ParserVersion: version})
	if err != nil {
		return page, err
	}
	page.Indexing = domain.SharedContentIndex{State: "complete", TotalMessages: progress.TotalMessages, IndexedMessages: progress.IndexedMessages}
	if progress.IndexedMessages < progress.TotalMessages {
		page.Indexing.State = "pending"
	}
	if anchor.ParserVersion < version {
		return page, tx.Commit()
	}
	if anchor.ReferenceID == nil {
		return page, application.ErrNotFound
	}
	params := dbgen.ImageContextWindowParams{Scope: "conversation:" + conversation, AnchorMs: anchor.PositionMs, AnchorID: *anchor.ReferenceID, ParserVersion: version}
	if q.Direction != "newer" {
		params.OlderLimit = int64(q.Limit + 1)
	}
	if q.Direction != "older" {
		params.NewerLimit = int64(q.Limit + 1)
	}
	if q.Direction == "around" {
		params.IncludeAnchor = 1
	}
	window, err := queries.ImageContextWindow(ctx, params)
	if err != nil {
		return page, err
	}
	// The extra item at either end establishes whether that direction continues.
	older := 0
	if q.Direction == "older" {
		older = len(window)
	}
	if q.Direction == "around" {
		for older < len(window) && window[older].ID != params.AnchorID {
			older++
		}
		if older == len(window) {
			return page, application.ErrNotFound
		}
	}
	page.HasOlder = older > q.Limit
	page.HasNewer = len(window)-older-int(params.IncludeAnchor) > q.Limit
	if page.HasOlder {
		window = window[1:]
	}
	if page.HasNewer {
		window = window[:len(window)-1]
	}
	rows := make([]dbgen.ListSharedContentRow, len(window))
	for i, row := range window {
		rows[i] = dbgen.ListSharedContentRow(row)
	}
	page.Items, err = hydrateSharedItems(ctx, queries, rows, q.ConversationID, true)
	if err != nil {
		return page, err
	}
	return page, tx.Commit()
}
