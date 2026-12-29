package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/araihu/oie/internal/adapters/sqlite/dbgen"
	"github.com/araihu/oie/internal/application"
	"github.com/araihu/oie/internal/domain"
)

func decodeConversation(row dbgen.Conversation) (domain.Conversation, error) {
	var c domain.Conversation
	err := json.Unmarshal([]byte(row.Payload), &c)
	c.ActivitySequence = row.ActivitySequence
	return c, err
}
func decodeMessage(row dbgen.Message) (domain.Message, error) {
	var m domain.Message
	err := json.Unmarshal([]byte(row.Payload), &m)
	setTimelineTime(&m, row.TimelineAtMs)
	domain.ProjectOutboundReply(&m)
	return m, err
}

func setTimelineTime(m *domain.Message, millis *int64) {
	m.TimelineAt = nil
	if millis != nil {
		at := time.UnixMilli(*millis).UTC()
		m.TimelineAt = &at
	}
}
func number(v bool) int64 {
	if v {
		return 1
	}
	return 0
}
func insertConversation(ctx context.Context, q *dbgen.Queries, c domain.Conversation) (domain.Conversation, error) {
	seq, err := change(ctx, q, "conversation.created", c, c.UpdatedAt)
	if err != nil {
		return c, err
	}
	c.ActivitySequence = seq
	err = q.InsertConversation(ctx, dbgen.InsertConversationParams{ID: string(c.ID), RevisionID: string(c.RevisionID), AccountID: string(c.AccountID), Address: c.Address, PeerID: string(c.PeerID), Payload: jsonText(c), ActivitySequence: seq})
	if err != nil {
		return c, err
	}
	err = q.InsertConversationRevision(ctx, dbgen.InsertConversationRevisionParams{ID: string(c.RevisionID), EntityID: string(c.ID), Parents: "[]", Payload: jsonText(c), CreatedAt: stamp(c.UpdatedAt)})
	return c, err
}
func (s *Store) OpenConversation(ctx context.Context, in application.ConversationMutation) (application.ConversationResult, error) {
	tx, q, err := begin(ctx, s)
	if err != nil {
		return application.ConversationResult{}, err
	}
	defer func() { _ = tx.Rollback() }()
	receipt, err := operation(ctx, q, in.Operation, in.Fingerprint, in.Conversation)
	if err != nil {
		return application.ConversationResult{}, err
	}
	if receipt != nil {
		var c domain.Conversation
		err = json.Unmarshal([]byte(receipt.Result), &c)
		return application.ConversationResult{Conversation: c, Replayed: true}, err
	}
	row, err := q.FindConversation(ctx, dbgen.FindConversationParams{AccountID: string(in.Conversation.AccountID), Address: in.Conversation.Address})
	existing := err == nil
	var c domain.Conversation
	if existing {
		c, err = decodeConversation(row)
	} else if errors.Is(err, sql.ErrNoRows) {
		c, err = insertConversation(ctx, q, in.Conversation)
	}
	if err != nil {
		return application.ConversationResult{}, err
	}
	if in.RoomEntry != nil && c.Kind != "room" {
		c, err = promoteRoomPlaceholder(ctx, q, c, in.Conversation)
		if err != nil {
			return application.ConversationResult{}, err
		}
	}
	if c.RemovedFromChats && (in.RoomEntry != nil || c.Kind == "direct") {
		next := c
		next.RemovedFromChats, next.Archived = false, false
		if err := writeConversationDecision(ctx, q, c, next, in.Conversation.RevisionID, in.Operation.CreatedAt); err != nil {
			return application.ConversationResult{}, err
		}
		next.RevisionID = in.Conversation.RevisionID
		c = next
	}
	if in.RoomEntry != nil {
		if err := openRoomIntent(ctx, q, c.ID, *in.RoomEntry, in.RoomPassword != ""); err != nil {
			return application.ConversationResult{}, err
		}
		if in.RoomPassword != "" {
			if err := q.UpsertRoomInvitationCredential(ctx, dbgen.UpsertRoomInvitationCredentialParams{ConversationID: string(c.ID), Password: in.RoomPassword}); err != nil {
				return application.ConversationResult{}, err
			}
		}
	}

	if err = q.SetOperationResult(ctx, dbgen.SetOperationResultParams{ResourceID: string(c.ID), Result: jsonText(c), ID: string(in.Operation.ID)}); err != nil {
		return application.ConversationResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return application.ConversationResult{}, err
	}
	return application.ConversationResult{Conversation: c, Existing: existing}, nil
}
func promoteRoomPlaceholder(ctx context.Context, q *dbgen.Queries, current, room domain.Conversation) (domain.Conversation, error) {
	empty, err := q.CanPromoteRoomPlaceholder(ctx, string(current.ID))
	if err != nil {
		return current, err
	}
	if current.Kind != "direct" || empty == nil || !*empty {
		return current, application.ErrRoomAddressConflict
	}
	next := current
	next.Kind, next.Title, next.RevisionID = "room", room.Title, room.RevisionID
	if next.RemovedFromChats {
		next.RemovedFromChats, next.Archived = false, false
	}
	if err := writeConversationDecision(ctx, q, current, next, room.RevisionID, room.UpdatedAt); err != nil {
		return current, err
	}
	return next, nil
}

func (s *Store) Conversation(ctx context.Context, id domain.ID) (domain.Conversation, error) {
	return readConversation(ctx, s.read, id)
}
func readConversation(ctx context.Context, q *dbgen.Queries, id domain.ID) (domain.Conversation, error) {
	row, err := q.GetConversation(ctx, string(id))
	if err != nil {
		return domain.Conversation{}, notFound(err)
	}
	return decodeConversation(row)
}
func (s *Store) Conversations(ctx context.Context, in application.ConversationQuery) ([]domain.Conversation, error) {
	rows, err := s.read.ListConversations(ctx, dbgen.ListConversationsParams{
		Cursor: in.Cursor, AccountID: string(in.AccountID), AccountIds: jsonText(nonNilIDs(in.AccountIDs)),
		Archived: number(in.Archived), FavoritesOnly: number(in.FavoritesOnly), UnreadOnly: number(in.UnreadOnly),
		Kind: in.Kind, Query: in.Query, PageLimit: int64(in.Limit),
		IncludeLatestMessagePageCount: number(in.IncludeLatestMessagePageCount), MessagePageLimit: domain.LatestMessagePageSize,
	})
	if err != nil {
		return nil, err
	}
	out := make([]domain.Conversation, 0, len(rows))
	for _, row := range rows {
		c, err := decodeConversation(row.Conversation)
		if err != nil {
			return nil, err
		}
		if row.LatestMessagePageCount >= 0 {
			count := int(row.LatestMessagePageCount)
			c.LatestMessagePageCount = &count
		}
		if c.Kind == "room" {
			c.RoomSession = &domain.RoomSession{
				IntentRevisionID: domain.ID(row.RoomIntentRevision),
				Active:           row.RoomIntentActive == 1,
				LastErrorCode:    row.RoomIntentError,
				CreationName:     row.RoomIntentCreationName,
			}
			if row.RoomIntentError != "" {
				c.RoomSession.State = "failed"
			}
		}
		out = append(out, c)
	}
	return out, nil
}
func insertMessage(ctx context.Context, q *dbgen.Queries, m domain.Message) error {
	if err := q.InsertMessage(ctx, dbgen.InsertMessageParams{ID: string(m.ID), RevisionID: string(m.RevisionID), AccountID: string(m.AccountID), ConversationID: string(m.ConversationID), ProviderID: m.ProviderID, IsOwn: number(m.IsOwn), State: m.SendState, Payload: jsonText(m), CreatedAtMs: m.CreatedAt.UnixMilli()}); err != nil {
		return err
	}
	if err := q.InsertMessageRevision(ctx, dbgen.InsertMessageRevisionParams{ID: string(m.RevisionID), EntityID: string(m.ID), Parents: "[]", Payload: jsonText(m), CreatedAt: stamp(m.CreatedAt)}); err != nil {
		return err
	}
	if err := recordReplyMetadata(ctx, q, string(m.ID), m, false); err != nil {
		return err
	}
	if err := recordCorrectionMetadata(ctx, q, string(m.ID), m); err != nil {
		return err
	}
	kind := "message.created"
	if correctionValid(m.Correction) && m.Correction.TargetID != "" {
		kind = "message.updated"
	}
	eventAt := m.CreatedAt
	if kind == "message.created" && m.SendState == "received" && !m.Historical && !m.ReceivedAt.IsZero() {
		eventAt = m.ReceivedAt
	}
	_, err := emitCanonicalMessageEvent(ctx, q, kind, m, eventAt)
	return err
}
func updateConversation(ctx context.Context, q *dbgen.Queries, c domain.Conversation, m domain.Message, revision domain.ID, at time.Time) error {
	parents := jsonText([]domain.ID{c.RevisionID})
	c.RevisionID = revision
	visibleAt := m.TimelineTime()
	isLatest := !visibleAt.Before(c.UpdatedAt)
	if c.LastMessage == "" || visibleAt.UnixMilli() == c.UpdatedAt.UnixMilli() {
		latest, err := q.LatestLogicalMessage(ctx, string(c.ID))
		if err != nil {
			return err
		}
		isLatest = latest.ID == string(m.ID)
	}
	if m.Historical && !isLatest {
		return nil
	}
	if isLatest {
		if err := hydrateReply(ctx, q, &m); err != nil {
			return err
		}
		c.LastMessage = domain.DisplayBody(m)
		c.UpdatedAt = visibleAt
	}
	if !m.IsOwn && !m.Historical {
		if c.Kind == "direct" {
			c.RemovedFromChats = false
		}
		c.UnreadCount++
		c.UnreadMention = c.UnreadMention || m.MentionsYou
	}
	seq, err := change(ctx, q, "conversation.updated", c, at)
	if err != nil {
		return err
	}
	c.ActivitySequence = seq
	if err = q.UpdateConversation(ctx, dbgen.UpdateConversationParams{RevisionID: string(revision), Payload: jsonText(c), ActivitySequence: seq, UnreadCount: int64(c.UnreadCount), ID: string(c.ID)}); err != nil {
		return err
	}
	return q.InsertConversationRevision(ctx, dbgen.InsertConversationRevisionParams{ID: string(revision), EntityID: string(c.ID), Parents: parents, Payload: jsonText(c), CreatedAt: stamp(at)})
}
func checkPendingReplyTarget(ctx context.Context, q *dbgen.Queries, m *domain.Message) error {
	if plan := m.OutboundReply; plan != nil {
		var target dbgen.Message
		var err error
		if plan.Reviewed {
			target, err = q.GetTimelineMessage(ctx, string(plan.TargetID))
			if errors.Is(err, sql.ErrNoRows) {
				return application.ErrReplySourceChanged
			}
		} else {
			target, err = q.GetMessage(ctx, string(plan.TargetID))
		}
		if err != nil {
			return notFound(err)
		}
		source, err := decodeMessage(target)
		if err != nil {
			return err
		}
		if err = hydrateMessageProjection(ctx, q, &source); err != nil {
			return err
		}
		if source.AccountID != m.AccountID || source.ConversationID != m.ConversationID || source.SourceBodyHash() != plan.TargetBodyHash {
			if plan.Reviewed {
				return application.ErrReplySourceChanged
			}
			return application.ErrStateConflict
		}
		if plan.Reviewed && (source.ID != plan.TargetID || source.RevisionID != plan.TargetRevisionID) {
			return application.ErrReplySourceChanged
		}
		if plan.ExpectedExcerptSHA256 != "" {
			if err = hydrateReply(ctx, q, &source); err != nil {
				return err
			}
			excerpt := domain.ReplyExcerpt(domain.DisplayBody(source))
			if domain.ReplyExcerptSHA256(excerpt) != plan.ExpectedExcerptSHA256 {
				return application.ErrReplySourceChanged
			}
		}
		if plan.Reference != nil {
			if err = hydrateReferences(ctx, q, &source); err != nil {
				return err
			}
			found := false
			for _, ref := range source.References {
				if ref == *plan.Reference {
					found = true
					break
				}
			}
			if !found {
				plan.Reference = nil
				m.ReplyReference = nil
			}
		}

	}
	return nil
}

func readMessageReceipt(ctx context.Context, q *dbgen.Queries, payload string) (domain.Message, error) {
	var message domain.Message
	if payload == "null" {
		return message, application.ErrNotFound
	}
	if err := json.Unmarshal([]byte(payload), &message); err != nil {
		return message, err
	}
	if err := maskWithdrawnProjection(ctx, q, &message); err != nil {
		return message, err
	}
	if err := hydrateReply(ctx, q, &message); err != nil {
		return message, err
	}
	return message, nil
}

func pendingMessageConflict(ctx context.Context, q *dbgen.Queries, message domain.Message) error {
	if err := maskWithdrawnProjection(ctx, q, &message); err != nil {
		return err
	}
	return application.StateConflict{Current: message}
}

func (s *Store) AcceptMessage(ctx context.Context, in application.MessageMutation) (application.MessageResult, error) {
	tx, q, err := begin(ctx, s)
	if err != nil {
		return application.MessageResult{}, err
	}
	defer func() { _ = tx.Rollback() }()
	receipt, err := operation(ctx, q, in.Operation, in.Fingerprint, in.Message)
	if err != nil {
		return application.MessageResult{}, err
	}
	if receipt != nil {
		message, err := readMessageReceipt(ctx, q, receipt.Result)
		if err != nil {
			return application.MessageResult{}, err
		}
		return application.MessageResult{Message: message, Replayed: true}, nil
	}
	if source := in.ForwardSource; source != nil {
		m, err := visibleMessageProjection(ctx, q, source.MessageID)
		if err != nil {
			return application.MessageResult{}, err
		}
		if m.ID != source.MessageID || m.RevisionID != source.RevisionID || m.SendState == "cancelled" || m.IsWithdrawn() {
			return application.MessageResult{}, application.StateConflict{Current: m}
		}
	}
	row, err := q.GetConversation(ctx, string(in.Message.ConversationID))
	if err != nil {
		return application.MessageResult{}, notFound(err)
	}
	c, err := decodeConversation(row)
	if err != nil {
		return application.MessageResult{}, err
	}
	if c.RemovedFromChats || c.Request != "" || (in.ExpectedConversationKind != "" && c.Kind != in.ExpectedConversationKind) {
		return application.MessageResult{}, application.ErrStateConflict
	}
	if c.Kind == "room" {
		intent, err := q.GetRoomIntent(ctx, string(c.ID))
		if errors.Is(err, sql.ErrNoRows) {
			return application.MessageResult{}, application.ErrRoomNotJoined
		}
		if err != nil {
			return application.MessageResult{}, err
		}
		if intent.Active != 1 {
			return application.MessageResult{}, application.ErrRoomNotJoined
		}
	}
	if err = checkPendingReplyTarget(ctx, q, &in.Message); err != nil {
		return application.MessageResult{}, err
	}
	if err = insertMessage(ctx, q, in.Message); err != nil {
		return application.MessageResult{}, err
	}
	if err = q.InsertOutbox(ctx, dbgen.InsertOutboxParams{MessageID: string(in.Message.ID), NextAttemptAt: eligibleAt(in.Message, in.Message.CreatedAt), ScheduledAt: scheduleStamp(in.Message.ScheduledAt)}); err != nil {
		return application.MessageResult{}, err
	}
	if in.Message.ScheduledAt == nil {
		if err = updateConversation(ctx, q, c, in.Message, in.ConversationRevisionID, in.Message.CreatedAt); err != nil {
			return application.MessageResult{}, err
		}
	}
	if err = hydrateReply(ctx, q, &in.Message); err != nil {
		return application.MessageResult{}, err
	}
	if err = q.SetOperationResult(ctx, dbgen.SetOperationResultParams{ResourceID: string(in.Message.ID), Result: jsonText(in.Message), ID: string(in.Operation.ID)}); err != nil {
		return application.MessageResult{}, err
	}

	if err = tx.Commit(); err != nil {
		return application.MessageResult{}, err
	}
	in.Message.References = nil
	in.Message.ReplyReference = nil
	return application.MessageResult{Message: in.Message}, nil
}
func visibleMessageProjection(ctx context.Context, q *dbgen.Queries, id domain.ID) (domain.Message, error) {
	canonical, err := resolveMessageAlias(ctx, q, id)
	if err != nil {
		return domain.Message{}, err
	}
	row, err := q.GetVisibleMessage(ctx, string(canonical))
	if err != nil {
		return domain.Message{}, notFound(err)
	}
	m, err := decodeMessage(row)
	if err == nil {
		err = hydrateMessageProjection(ctx, q, &m)
	}
	return m, err
}

func (s *Store) Message(ctx context.Context, id domain.ID) (domain.Message, error) {
	m, err := visibleMessageProjection(ctx, s.read, id)
	if err == nil {
		err = hydrateReply(ctx, s.read, &m)
		if err == nil {
			err = hydrateReferences(ctx, s.read, &m)
		}
		if err == nil {
			err = hydrateSenderIdentity(ctx, s.read, &m)
		}
	}
	return m, err
}
func (s *Store) Messages(ctx context.Context, id, cursor domain.ID, limit int) ([]domain.Message, error) {
	tx, q, err := beginRead(ctx, s)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	canonical, err := resolveMessageAlias(ctx, q, cursor)
	if err != nil {
		return nil, err
	}
	cursor = canonical
	rows, err := q.ListMessages(ctx, dbgen.ListMessagesParams{PageConversationID: string(id), PageCursor: string(cursor), PageLimit: int64(limit)})
	if err != nil {
		return nil, err
	}
	items, err := decodeMessages(rows)
	if err != nil {
		return nil, err
	}
	return hydrateMessageRows(ctx, q, items)
}
func decodeMessages(rows []dbgen.Message) ([]domain.Message, error) {
	out := make([]domain.Message, 0, len(rows))
	for _, row := range rows {
		m, err := decodeMessage(row)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	return out, nil
}
func (s *Store) ReceiveMessage(ctx context.Context, c domain.Conversation, m domain.Message, revision domain.ID) error {
	at := c.UpdatedAt
	tx, q, err := begin(ctx, s)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err = q.AcquireWriteLock(ctx); err != nil {
		return err
	}
	if expected, guarded := application.ArchiveRetentionRevisionFrom(ctx); guarded && m.Historical {
		actual, err := q.GetArchiveRetentionRevision(ctx, string(c.AccountID))
		if err != nil {
			return err
		}
		if actual != expected {
			return application.ErrStateConflict
		}
	}
	// Existing chats can retain own transmission evidence independently of
	// the message, including when the retention cutoff discards its body.
	if err := rememberOwnOrigin(ctx, q, c, m); err != nil {
		return err
	}
	if err := reconcileOwnEchoBeforeWire(ctx, q, c, &m, revision); err != nil {
		return err
	}
	stanzaID, excluded, err := checkXMPPOccurrence(ctx, q, c, m)
	if err != nil {
		return err
	}
	if excluded {
		if stanzaID != "" {
			if err := discardOutdatedMessage(ctx, q, c, m); err != nil {
				return err
			}
		}
		return tx.Commit()
	}
	var stanzaOwner string
	if stanzaID != "" && (!m.IsOwn || m.OwnOriginID == "" && !ownRoomEdit(m)) {
		stanzaOwner, err = verifiedRoomOccurrence(ctx, q, c, stanzaID)
		if err != nil {
			return err
		}
	}
	var conflictingOwner string
	if stanzaOwner != "" {
		ok, err := roomSourceAcceptsIdentity(ctx, q, c, m, stanzaOwner, stanzaID)
		if err != nil {
			return err
		}
		if !ok {
			conflictingOwner, stanzaOwner = stanzaOwner, ""
		}
	}

	if !m.ReceivedAt.IsZero() {
		days, err := retentionDays(ctx, q, c.AccountID, c.Address, c.Kind)
		if err != nil {
			return err
		}
		if days != 0 {
			cutoff := domain.RetentionCutoff(m.ReceivedAt, days)
			if m.CreatedAt.Before(cutoff) {
				if err := discardOutdatedMessage(ctx, q, c, m); err != nil {
					return err
				}
				return tx.Commit()
			}
			if correctionValid(m.Correction) && m.Correction.TargetID != "" {
				ignored, err := q.IsExpiredCorrectionTarget(ctx, dbgen.IsExpiredCorrectionTargetParams{
					AccountID: string(c.AccountID), Address: c.Address, Kind: c.Kind, Scope: m.Correction.Scope,
					RemoteID: m.Correction.TargetID, Author: m.Correction.Author, CutoffMs: cutoff.UnixMilli(),
				})
				if err != nil || ignored {
					return err
				}
			}
		}
	}
	incomingKind := c.Kind
	archiveAlreadyBound := false
	if m.ArchiveID != "" {
		var existingID string
		existingID, err = q.GetArchiveAlias(ctx, dbgen.GetArchiveAliasParams{AccountID: string(m.AccountID), Scope: m.ArchiveScope, ArchiveID: m.ArchiveID})
		if err == nil {
			disputed, err := disputedRoomArchiveReplay(ctx, q, c, m, existingID, stanzaID)
			if err != nil {
				return err
			}
			if disputed {
				return tx.Commit()
			}
			if stanzaOwner != "" && stanzaOwner != existingID {
				linked, err := q.IsRoomArchiveEchoOf(ctx, dbgen.IsRoomArchiveEchoOfParams{EchoID: existingID, OriginalID: stanzaOwner, RoomUid: stanzaID})
				if err != nil {
					return err
				}
				if !linked {
					return application.ErrInvalid
				}
				existingID = stanzaOwner
			}
			if stanzaID != "" && m.OwnOriginID == "" {
				compatible, err := roomSourceAcceptsIdentity(ctx, q, c, m, existingID, stanzaID)
				if err != nil {
					return err
				}
				if !compatible {
					return tx.Commit()
				}
			}
			retained, err := q.GetMessage(ctx, existingID)
			if err != nil {
				return err
			}
			chat, err := q.GetConversation(ctx, retained.ConversationID)
			if err != nil {
				return err
			}
			if chat.AccountID != string(c.AccountID) || chat.Address != c.Address {
				return application.ErrInvalid
			}
			allowed, err := allowsEditReplay(ctx, q, retained, m)
			if err != nil {
				return err
			}
			if !allowed {
				return tx.Commit()
			}
			var distinct bool
			nativeRoomSend := c.Kind == "room" && retained.IsOwn == 1 && retained.ID == retained.ProviderID && retained.ID == string(m.OwnOriginID)
			if ownStructuredMentionEcho(m) && (c.Kind == "direct" || nativeRoomSend) {
				previous, err := decodeMessage(retained)
				if err != nil {
					return err
				}
				distinct = distinctMentionEcho(previous, m)
				if distinct && nativeRoomSend && len(m.References) > 0 {
					// Old profiles could already have given the native row a reply
					// target from this archive key. Preserve that retained owner.
					references, err := q.GetMessageReferences(ctx, dbgen.GetMessageReferencesParams{
						MessageID: retained.ID, SourceHash: previous.SourceBodyHash(),
					})
					if err != nil {
						return err
					}
					m.References = slices.DeleteFunc(slices.Clone(m.References), func(ref domain.MessageReference) bool {
						return ref.Scope == "room:"+c.Address && slices.ContainsFunc(references, func(known dbgen.GetMessageReferencesRow) bool {
							return ref.Scope == known.Scope && ref.ID == known.RemoteID
						})
					})
				}
			}
			if !distinct {
				if err = recordCorrectionMetadata(ctx, q, existingID, m); err != nil {
					return err
				}
				if err = s.reconcileArchivedAuthor(ctx, q, existingID, c, m, revision); err != nil {
					return err
				}
				if err = recoverArchivedSticker(ctx, q, existingID, m); err != nil {
					return err
				}
				if err = recordReplyMetadata(ctx, q, existingID, m, true); err != nil {
					return err
				}
				return tx.Commit()
			}
			archiveAlreadyBound = true
		} else if !errors.Is(err, sql.ErrNoRows) {
			return err
		}
	}
	check, requestRevision := c.DirectHistoryCheck, c.RevisionID
	row, err := q.FindConversation(ctx, dbgen.FindConversationParams{AccountID: string(c.AccountID), Address: c.Address})
	if err == nil {
		c, err = decodeConversation(row)
		if err == nil && check != nil && c.Kind == "direct" && c.Request == "" {
			_, prior := q.LatestLogicalMessage(ctx, row.ID)
			switch {
			case errors.Is(prior, sql.ErrNoRows):
				accepted, lookupErr := q.HasAcceptedDirectHistory(ctx, row.ID)
				if lookupErr != nil {
					return lookupErr
				}
				if !accepted {
					next := c
					next.Request, next.DirectHistoryCheck = domain.MessageRequest, check
					err = writeConversationDecision(ctx, q, c, next, requestRevision, at)
					c = next
				}
			case prior != nil:
				err = prior
			}
		}
	} else if errors.Is(err, sql.ErrNoRows) {
		if check != nil {
			c.Request = domain.MessageRequest
		}
		c, err = insertConversation(ctx, q, c)
		if err == nil {
			err = rememberOwnOrigin(ctx, q, c, m)
		}
	}
	if err != nil {
		return err
	}
	if c.Kind != incomingKind {
		// The same bare address cannot import direct traffic into a room.
		return nil
	}
	m.ConversationID = c.ID
	if !m.IsOwn {
		m.Sender.ID = c.PeerID
	}
	if err = normalizeDirectMentionEchoProvider(ctx, q, c, &m); err != nil {
		return err
	}
	if err = matchArchivedAttachmentWireBody(ctx, q, c, &m); err != nil {
		return err
	}
	allowed, err := routeScopedRoomCorrection(ctx, q, c, &m)
	if err != nil {
		return err
	}
	if !allowed {
		return tx.Commit()
	}
	existingID, err := findDirectEchoWithoutStanzaID(ctx, q, c, m)
	if err != nil {
		return err
	}
	if existingID == "" && m.ProviderID != "" {
		existing, err := q.FindProviderMessage(ctx, dbgen.FindProviderMessageParams{AccountID: string(m.AccountID), ConversationID: string(c.ID), ProviderID: m.ProviderID, IsOwn: number(m.IsOwn)})
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return err
		}
		if err == nil {
			allowed, err := allowsEditReplay(ctx, q, existing, m)
			if err != nil {
				return err
			}
			if !allowed {
				return tx.Commit()
			}
		}
		existingID = existing.ID
	}
	if conflictingOwner != "" && existingID == conflictingOwner {
		return tx.Commit()
	}
	// A live reflection can race the room archive. If the archive arrived
	// first, attach the live identity to its retained source. A native send
	// keeps its own UUID and links the earlier archive observation below.
	if existingID == "" && stanzaOwner == "" && stanzaID != "" && m.ArchiveID == "" && !ownRoomEdit(m) {
		stanzaOwner, err = priorRoomArchiveSource(ctx, q, c, m, stanzaID)
		if err != nil {
			return err
		}
	}
	if stanzaOwner != "" {
		if existingID != "" && existingID != stanzaOwner {
			linked, err := q.IsRoomArchiveEchoOf(ctx, dbgen.IsRoomArchiveEchoOfParams{EchoID: existingID, OriginalID: stanzaOwner, RoomUid: stanzaID})
			if err != nil {
				return err
			}
			if !linked {
				return application.ErrInvalid
			}
			existingID = stanzaOwner
		}
		if existingID == "" {
			row, err := q.GetMessage(ctx, stanzaOwner)
			if err != nil {
				return err
			}
			allowed, err := allowsEditReplay(ctx, q, row, m)
			if err != nil {
				return err
			}
			if !allowed {
				return tx.Commit()
			}
			existingID = stanzaOwner
		}
	}
	if existingID != "" {
		if !archiveAlreadyBound {
			if err = archiveAlias(ctx, q, m, existingID); err != nil {
				return err
			}
		}
		if err = recordCorrectionMetadata(ctx, q, existingID, m); err != nil {
			return err
		}
		if err = recoverArchivedSticker(ctx, q, existingID, m); err != nil {
			return err
		}
		if err = recordReplyMetadata(ctx, q, existingID, m, true); err != nil {
			return err
		}
		if stanzaID != "" && m.IsOwn {
			if err = s.reconcileArchivedAuthor(ctx, q, existingID, c, m, revision); err != nil {
				return err
			}
			if err = linkRoomArchiveEcho(ctx, q, c, stanzaID); err != nil {
				return err
			}
		}
		return tx.Commit()
	}
	if m.ReplyReference != nil && referenceValid(m.ReplyReference.Target) {
		expired, err := unavailableExpiredQuote(ctx, q, m.AccountID, m.ConversationID, m.ReplyReference.Target)
		if err != nil {
			return err
		}
		if expired && stripInboundQuote(&m, *m.ReplyReference) {
			ref := *m.ReplyReference
			scrubInboundFallback(&ref)
			m.ReplyReference = &ref
		}
	}
	if err = insertMessage(ctx, q, m); err != nil {
		return err
	}
	if !archiveAlreadyBound {
		if err = archiveAlias(ctx, q, m, string(m.ID)); err != nil {
			return err
		}
	}
	if stanzaID != "" && m.IsOwn {
		if err = linkRoomArchiveEcho(ctx, q, c, stanzaID); err != nil {
			return err
		}
	}
	if !correctionValid(m.Correction) || m.Correction.TargetID == "" {
		fresh, err := q.GetConversation(ctx, string(c.ID))
		if err != nil {
			return err
		}
		c, err = decodeConversation(fresh)
		if err != nil {
			return err
		}
		projected := m
		if err = hydrateMessageProjection(ctx, q, &projected); err != nil {
			return err
		}
		if projected.ID == m.ID {
			if err = updateConversation(ctx, q, c, projected, revision, at); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}

func matchArchivedAttachmentWireBody(ctx context.Context, q *dbgen.Queries, chat domain.Conversation, echo *domain.Message) error {
	origin := string(echo.OwnOriginID)
	if chat.Kind != "room" || !echo.Historical || echo.ArchiveID == "" || !echo.IsOwn || origin == "" || echo.ProviderID == origin {
		return nil
	}
	// A retained local upload attempt can have a different URL from the same
	// send on another copy of the data. Match its prior wire body under the
	// ingress write lock while keeping the current message and revision intact.
	matched, err := q.HasArchivedAttachmentWireBody(ctx, dbgen.HasArchivedAttachmentWireBodyParams{
		MessageID: origin, AccountID: string(chat.AccountID), ConversationID: string(chat.ID), WireBody: echo.OriginalText,
		ObservedMentions: string(echo.WireMentions), ObservedMentionDigest: echo.WireMentionDigest,
	})
	if matched {
		echo.ProviderID = origin
	}
	return err
}

func ownStructuredMentionEcho(m domain.Message) bool {
	return m.IsOwn && m.OwnOriginID != "" && m.WireMentions == domain.WireMentionsPresent
}

func directMentionEchoProviderID(m domain.Message) string {
	identity := string(m.OwnOriginID) + "\x00" + m.SourceBodyHash() + "\x00" + m.WireMentionDigest
	if m.WireMentionDigest == "" {
		identity += "\x00" + m.ArchiveScope + "\x00" + m.ArchiveID
	}
	return "direct-echo:" + bodyHash(identity)
}

func distinctMentionEcho(retained, echo domain.Message) bool {
	return !retained.IsOwn || !retained.MatchesWireBody(echo.OriginalText) ||
		!retained.MatchesWireMentions(domain.WireMentionProof{Evidence: echo.WireMentions, Digest: echo.WireMentionDigest})
}

func normalizeDirectMentionEchoProvider(ctx context.Context, q *dbgen.Queries, chat domain.Conversation, echo *domain.Message) error {
	if chat.Kind != "direct" || !ownStructuredMentionEcho(*echo) || echo.ProviderID != string(echo.OwnOriginID) {
		return nil
	}
	retained, err := q.FindProviderMessage(ctx, dbgen.FindProviderMessageParams{
		AccountID: string(chat.AccountID), ConversationID: string(chat.ID), ProviderID: echo.ProviderID, IsOwn: 1,
	})
	if err == nil {
		previous, err := decodeMessage(retained)
		if err != nil || !distinctMentionEcho(previous, *echo) {
			return err
		}
	} else if !errors.Is(err, sql.ErrNoRows) {
		return err
	}
	// Direct stanzas reuse the origin as the provider key. Hold the distinct
	// packet separately without ceding the original send's key or retry proof.
	echo.ProviderID = directMentionEchoProviderID(*echo)
	return nil
}

func reconcileOwnEchoBeforeWire(ctx context.Context, q *dbgen.Queries, incoming domain.Conversation, echo *domain.Message, revision domain.ID) error {
	if !echo.IsOwn || echo.OwnOriginID == "" {
		return nil
	}
	queued, err := ownMessageBeforeWire(ctx, q, incoming, echo.OwnOriginID)
	if err != nil || queued.ID == "" {
		return err
	}
	state := "unknown"
	if echoesPlainSend(queued, *echo, incoming.Kind == "room") {
		state = "submitted"
	}
	observed := echo.ReceivedAt
	if echo.Historical && !echo.CreatedAt.IsZero() {
		observed = echo.CreatedAt
	}
	if observed.IsZero() {
		observed = incoming.UpdatedAt
	}
	if _, err := updateMessage(ctx, q, queued, state, revision, observed, observed, false); err != nil {
		return err
	}
	// An observed origin stops replay, but only the uploaded body identifies
	// a room attachment's message and structured reply target.
	if incoming.Kind == "room" && (len(queued.Attachments) != 0 || queued.AttachmentWireText != "") &&
		!queued.MatchesAttachmentWireBody(echo.OriginalText) {
		return nil
	}
	if !queued.MatchesWireMentions(domain.WireMentionProof{Evidence: echo.WireMentions, Digest: echo.WireMentionDigest}) {
		return nil
	}
	echo.ProviderID = queued.ProviderID
	return nil
}

func echoesPlainSend(sent, echo domain.Message, room bool) bool {
	if sent.OriginalText != echo.OriginalText || sent.OutboundReply != nil || echo.ReplyReference != nil ||
		len(sent.Attachments) != 0 || len(sent.Mentions) != 0 || len(echo.FileReferences) != 0 || len(echo.AudioURLs) != 0 ||
		!echo.ConfirmsNoWireMentions(room) {
		return false
	}
	composition := sent.Composition
	return composition == nil || (composition.ReplyTo == "" && len(composition.Mentions) == 0 && len(composition.AttachmentIDs) == 0)
}

// An authenticated observation can arrive after explicit resume. Resolve the
// original pending row under the same write lock as the claim and wire marker.
func ownMessageBeforeWire(ctx context.Context, q *dbgen.Queries, incoming domain.Conversation, id domain.ID) (domain.Message, error) {
	row, err := q.GetMessage(ctx, string(id))
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Message{}, nil
	}
	if err != nil {
		return domain.Message{}, err
	}
	if (row.State != "queued" && row.State != "dispatching") || row.ProviderID != row.ID || row.IsOwn != 1 || row.AccountID != string(incoming.AccountID) {
		return domain.Message{}, nil
	}
	chatRow, err := q.GetConversation(ctx, row.ConversationID)
	if err != nil {
		return domain.Message{}, err
	}
	chat, err := decodeConversation(chatRow)
	if err != nil || chat.Kind != incoming.Kind || chat.Address != incoming.Address {
		return domain.Message{}, err
	}
	if row.State == "dispatching" {
		outbox, err := q.GetOutbox(ctx, row.ID)
		if err != nil || outbox.WireStage != "awaiting" {
			return domain.Message{}, err
		}
	}
	return decodeMessage(row)
}

func updateMessage(ctx context.Context, q *dbgen.Queries, m domain.Message, state string, revision domain.ID, at, next time.Time, guardWire bool) (domain.Message, error) {
	return updateMessageWithClaimRelease(ctx, q, m, state, revision, at, next, guardWire, false)
}

func updateMessageWithClaimRelease(ctx context.Context, q *dbgen.Queries, m domain.Message, state string, revision domain.ID, at, next time.Time, guardWire, releaseClaim bool) (domain.Message, error) {
	increment := int64(0)
	if m.SendState == "dispatching" && state == "queued" {
		observed, err := hasOwnTransmissionEvidence(ctx, q, m)
		if err != nil {
			return m, err
		}
		// A NotSent result applies only to this attempt. A separate device
		// may already have transmitted a copy of the original send.
		if observed {
			state = "unknown"
		} else if releaseClaim {
			outbox, err := q.GetOutbox(ctx, string(m.ID))
			if err != nil {
				return m, err
			}
			// The current claim has a durable pre-wire marker. An earlier
			// claim with different evidence must keep its mutation cutoff.
			if outbox.State == "dispatching" && outbox.WireStage == "awaiting" && outbox.AttemptCount == 1 {
				m.DispatchStarted = false
				increment = -1
			}
		}
	}
	if state == "dispatching" {
		outbox, err := q.GetOutbox(ctx, string(m.ID))
		if err != nil {
			return m, err
		}
		if outbox.State != "queued" || outbox.ScheduledAt > stamp(at) {
			return m, application.StateConflict{Current: m}
		}
	}
	if m.ScheduledAt != nil && m.TimelineAt == nil && (state == "submitted" || state == "failed" || state == "unknown") {
		if err := publishScheduledSend(ctx, q, &m, revision, at); err != nil {
			return m, err
		}
	}
	if state == "submitted" && m.TimelineAt != nil {
		sent := at.UnixMilli()
		if err := q.SetMessageSubmittedAt(ctx, dbgen.SetMessageSubmittedAtParams{ID: string(m.ID), SubmittedAtMs: &sent}); err != nil {
			return m, err
		}
	}
	parents := jsonText([]domain.ID{m.RevisionID})
	m.RevisionID = revision
	m.SendState = state
	m.DispatchStarted = m.DispatchStarted || state == "dispatching"
	if err := q.UpdateMessage(ctx, dbgen.UpdateMessageParams{RevisionID: string(revision), State: state, Payload: jsonText(m), ID: string(m.ID)}); err != nil {
		return m, err
	}
	if err := q.InsertMessageRevision(ctx, dbgen.InsertMessageRevisionParams{ID: string(revision), EntityID: string(m.ID), Parents: parents, Payload: jsonText(m), CreatedAt: stamp(at)}); err != nil {
		return m, err
	}
	wireStage := "untracked"
	if state == "dispatching" {
		increment = 1
		if guardWire {
			wireStage = "awaiting"
		} else if err := q.RecordOriginalTransmission(ctx, string(m.ID)); err != nil {
			return m, err
		}
	}
	if err := q.UpdateOutbox(ctx, dbgen.UpdateOutboxParams{
		State: state, NextAttemptAt: eligibleAt(m, next), ScheduledAt: scheduleStamp(m.ScheduledAt),
		AttemptIncrement: increment, WireStage: wireStage, MessageID: string(m.ID),
	}); err != nil {
		return m, err
	}
	if err := hydrateReply(ctx, q, &m); err != nil {
		return m, err
	}
	_, err := emitCanonicalMessageEvent(ctx, q, "message.updated", m, at)
	return m, err
}
func publishScheduledSend(ctx context.Context, q *dbgen.Queries, m *domain.Message, revision domain.ID, at time.Time) error {
	row, err := q.GetConversation(ctx, string(m.ConversationID))
	if err != nil {
		return err
	}
	conversation, err := decodeConversation(row)
	if err != nil {
		return err
	}
	ms := at.UnixMilli()
	if err = q.SetMessageTimelineAt(ctx, dbgen.SetMessageTimelineAtParams{ID: string(m.ID), TimelineAtMs: &ms}); err != nil {
		return err
	}
	setTimelineTime(m, &ms)
	return updateConversation(ctx, q, conversation, *m, revision, at)
}

func (s *Store) CancelMessage(ctx context.Context, in application.CancelMutation) (application.MessageResult, error) {
	tx, q, err := begin(ctx, s)
	if err != nil {
		return application.MessageResult{}, err
	}
	defer func() { _ = tx.Rollback() }()
	receipt, err := operation(ctx, q, in.Operation, in.Fingerprint, struct{}{})
	if err != nil {
		return application.MessageResult{}, err
	}
	if receipt != nil {
		message, err := readMessageReceipt(ctx, q, receipt.Result)
		if err != nil {
			return application.MessageResult{}, err
		}
		return application.MessageResult{Message: message, Replayed: true}, nil
	}
	row, err := q.GetMessage(ctx, string(in.MessageID))
	if err != nil {
		return application.MessageResult{}, notFound(err)
	}
	m, err := decodeMessage(row)
	if err != nil {
		return application.MessageResult{}, err
	}
	if !m.IsOwn || m.SendState != "queued" || m.RevisionID != in.ExpectedRevisionID {
		return application.MessageResult{}, pendingMessageConflict(ctx, q, m)
	}
	outbox, err := q.GetOutbox(ctx, string(m.ID))
	if err != nil {
		return application.MessageResult{}, err
	}
	if outbox.AttemptCount != 0 {
		return application.MessageResult{}, pendingMessageConflict(ctx, q, m)
	}
	m, err = updateMessage(ctx, q, m, "cancelled", in.RevisionID, in.Operation.CreatedAt, in.Operation.CreatedAt, false)
	if err != nil {
		return application.MessageResult{}, err
	}
	if m.TimelineAt != nil {
		if err = refreshConversationSummary(ctx, q, m.ConversationID, in.Operation.CreatedAt); err != nil {
			return application.MessageResult{}, err
		}
	}
	if err = q.SetOperationResult(ctx, dbgen.SetOperationResultParams{ResourceID: string(m.ID), Result: jsonText(m), ID: string(in.Operation.ID)}); err != nil {
		return application.MessageResult{}, err
	}
	if err = tx.Commit(); err != nil {
		return application.MessageResult{}, err
	}
	return application.MessageResult{Message: m}, nil
}
func (s *Store) PendingMessages(ctx context.Context, at time.Time) ([]domain.Message, error) {
	rows, err := s.queries.PendingMessages(ctx, stamp(at))
	if err != nil {
		return nil, err
	}
	return decodeMessages(rows)
}
func (s *Store) InterruptedMessages(ctx context.Context) ([]domain.Message, error) {
	rows, err := s.queries.InterruptedMessages(ctx)
	if err != nil {
		return nil, err
	}
	return decodeMessages(rows)
}
func (s *Store) TransitionMessage(ctx context.Context, id domain.ID, expected, state string, revision domain.ID, at, next time.Time) (domain.Message, error) {
	return s.transitionMessage(ctx, id, expected, state, "", revision, at, next, false)
}

func (s *Store) RequeueUnstartedProtectedMessage(ctx context.Context, id, expected, revision domain.ID, at, next time.Time) (domain.Message, error) {
	return s.transitionMessage(ctx, id, "dispatching", "queued", expected, revision, at, next, true)
}

func (s *Store) transitionMessage(ctx context.Context, id domain.ID, expected, state string, expectedRevision, revision domain.ID, at, next time.Time, releaseClaim bool) (domain.Message, error) {
	tx, q, err := begin(ctx, s)
	if err != nil {
		return domain.Message{}, err
	}
	defer func() { _ = tx.Rollback() }()
	if err = q.AcquireWriteLock(ctx); err != nil {
		return domain.Message{}, err
	}
	row, err := q.GetMessage(ctx, string(id))
	if err != nil {
		return domain.Message{}, notFound(err)
	}
	m, err := decodeMessage(row)
	if err != nil {
		return m, err
	}
	if !m.IsOwn || m.SendState != expected || expectedRevision != "" && m.RevisionID != expectedRevision {
		return m, application.StateConflict{Current: m}
	}
	m, err = updateMessageWithClaimRelease(ctx, q, m, state, revision, at, next, false, releaseClaim)
	if err != nil {
		return m, err
	}
	return m, tx.Commit()
}
func (s *Store) RecordConnection(ctx context.Context, c domain.Connection) error {
	if c.State == "connected" {
		_, err := change(ctx, s.queries, "account.connection_changed", c, c.UpdatedAt)
		return err
	}
	tx, q, err := begin(ctx, s)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := q.ResetRoomReactionPrivacy(ctx, string(c.AccountID)); err != nil {
		return err
	}
	if _, err := change(ctx, q, "account.connection_changed", c, c.UpdatedAt); err != nil {
		return err
	}
	return tx.Commit()
}

// Older releases retained the shared image but discarded its sticker marker.
func recoverArchivedSticker(ctx context.Context, q *dbgen.Queries, id string, incoming domain.Message) error {
	if _, marked := domain.StickerFile(incoming.FileReferences); incoming.ArchiveID == "" || !marked {
		return nil
	}
	row, err := q.GetMessage(ctx, id)
	if err != nil {
		return err
	}
	old, err := decodeMessage(row)
	if err != nil {
		return err
	}
	if old.AccountID != incoming.AccountID || old.Sender.DisplayName != incoming.Sender.DisplayName ||
		old.SourceBodyHash() != incoming.SourceBodyHash() || !sameReferencedFiles(old.FileReferences, incoming.FileReferences) {
		return nil
	}
	if _, marked := domain.StickerFile(old.FileReferences); marked {
		return nil
	}
	old.FileReferences = incoming.FileReferences
	parents := jsonText([]domain.ID{old.RevisionID})
	old.RevisionID = incoming.RevisionID
	payload := jsonText(old)
	if err = q.UpdateMessage(ctx, dbgen.UpdateMessageParams{ID: id, RevisionID: string(old.RevisionID), State: old.SendState, Payload: payload}); err != nil {
		return err
	}
	at := incoming.ReceivedAt
	if err = q.InsertMessageRevision(ctx, dbgen.InsertMessageRevisionParams{ID: string(old.RevisionID), EntityID: id, Parents: parents, Payload: payload, CreatedAt: stamp(at)}); err != nil {
		return err
	}
	if err = q.InvalidateSharedContent(ctx, id); err != nil {
		return err
	}
	_, err = emitCanonicalMessageEvent(ctx, q, "message.updated", old, at)
	return err
}

// Replaying verified room identity metadata updates the retained projection and
// revision only. It never creates outbox work or replaces historical content.
func (s *Store) reconcileArchivedAuthor(ctx context.Context, q *dbgen.Queries, id string, c domain.Conversation, in domain.Message, revision domain.ID) error {
	if !in.IsOwn || c.Kind != "room" {
		return nil
	}
	row, err := q.GetMessage(ctx, id)
	if err != nil {
		return err
	}
	old, err := decodeMessage(row)
	if err != nil {
		return err
	}
	if old.IsOwn || !old.Historical || old.AccountID != in.AccountID {
		return nil
	}
	parents := jsonText([]domain.ID{old.RevisionID})
	old.IsOwn = true
	old.Sender.ID = in.AccountID
	old.SendState = "submitted"
	if old.SourceBodyHash() == in.SourceBodyHash() {
		old.OwnOriginID, old.WireMentions, old.WireMentionDigest = in.OwnOriginID, in.WireMentions, in.WireMentionDigest
	}
	old.RevisionID = revision
	at := time.Now().UTC()
	if err = q.ReconcileMessageAuthor(ctx, dbgen.ReconcileMessageAuthorParams{RevisionID: string(revision), Payload: jsonText(old), ID: id}); err != nil {
		return err
	}
	if err = q.InsertMessageRevision(ctx, dbgen.InsertMessageRevisionParams{ID: string(revision), EntityID: id, Parents: parents, Payload: jsonText(old), CreatedAt: stamp(at)}); err != nil {
		return err
	}
	_, err = emitCanonicalMessageEvent(ctx, q, "message.updated", old, at)
	return err
}
