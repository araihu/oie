package sqlite

import (
	"context"
	"time"

	"github.com/araihu/oie/internal/adapters/sqlite/dbgen"
	"github.com/araihu/oie/internal/domain"
)

// RestoredRoom reuses the generated, account-scoped address lookup.
func (s *Store) RestoredRoom(ctx context.Context, account domain.ID, address string) (domain.Conversation, error) {
	row, err := s.read.FindConversation(ctx, dbgen.FindConversationParams{AccountID: string(account), Address: address})
	if err != nil {
		return domain.Conversation{}, notFound(err)
	}
	return decodeConversation(row)
}

func (s *Store) UpdateRoomTitle(ctx context.Context, id domain.ID, title string, fallback bool, revision domain.ID, at time.Time) error {
	tx, q, err := begin(ctx, s)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err = q.AcquireWriteLock(ctx); err != nil {
		return err
	}
	current, err := readConversation(ctx, q, id)
	if err != nil || !current.AcceptsRoomTitle(title, fallback) {
		return err
	}
	if err = writeRoomTitle(ctx, q, current, title, fallback, revision, at); err != nil {
		return err
	}
	return tx.Commit()
}

func writeRoomTitle(ctx context.Context, q *dbgen.Queries, current domain.Conversation, title string, fromProfile bool, revision domain.ID, at time.Time) error {
	next := current
	next.Title = title
	next.TitleFromRoomProfile = fromProfile
	return writeConversationDecision(ctx, q, current, next, revision, at)
}

func queueRoomBookmark(ctx context.Context, q *dbgen.Queries, intent domain.RoomSession) error {
	if intent.Active {
		return q.AwaitRoomBookmarkJoin(ctx, dbgen.AwaitRoomBookmarkJoinParams{
			ConversationID: string(intent.ConversationID), RevisionID: string(intent.IntentRevisionID),
		})
	}
	return q.QueueRoomBookmarkLeave(ctx, dbgen.QueueRoomBookmarkLeaveParams{
		ConversationID: string(intent.ConversationID), RevisionID: string(intent.IntentRevisionID),
	})
}

func (s *Store) PendingRoomBookmarks(ctx context.Context) ([]domain.RoomSession, error) {
	rows, err := s.read.PendingRoomBookmarks(ctx)
	if err != nil {
		return nil, err
	}
	updates := make([]domain.RoomSession, 0, len(rows))
	for _, row := range rows {
		updates = append(updates, domain.RoomSession{AccountID: domain.ID(row.AccountID), ConversationID: domain.ID(row.ConversationID),
			IntentRevisionID: domain.ID(row.RevisionID), Active: row.Autojoin != 0, Nickname: row.Nickname})
	}
	return updates, nil
}

func (s *Store) AdmitRoomBookmark(ctx context.Context, id, revision domain.ID) (bool, error) {
	n, err := s.queries.AdmitRoomBookmark(ctx, dbgen.AdmitRoomBookmarkParams{ConversationID: string(id), RevisionID: string(revision)})
	return n != 0, err
}

func (s *Store) CompleteRoomBookmark(ctx context.Context, id, revision domain.ID) error {
	return s.queries.CompleteRoomBookmark(ctx, dbgen.CompleteRoomBookmarkParams{ConversationID: string(id), RevisionID: string(revision)})
}
