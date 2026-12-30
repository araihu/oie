package httpapi

import (
	"context"
	"errors"
	"slices"

	"github.com/araihu/oie/internal/adapters/httpapi/engineapi"
	"github.com/araihu/oie/internal/application"
	"github.com/araihu/oie/internal/domain"
)

func connection(c domain.Connection) engineapi.Connection {
	out := engineapi.Connection{AccountId: string(c.AccountID), State: engineapi.ConnectionState(c.State), UpdatedAt: c.UpdatedAt}
	if c.LastErrorCode != "" {
		code := engineapi.ConnectionLastErrorCode(c.LastErrorCode)
		out.LastErrorCode = &code
	}
	return out
}
func conversation(c domain.Conversation) engineapi.Conversation {
	out := engineapi.Conversation{Id: string(c.ID), RevisionId: string(c.RevisionID), AccountId: string(c.AccountID), Kind: engineapi.ConversationKind(c.Kind), Address: c.Address, Title: c.Title, LastMessage: c.LastMessage, UpdatedAt: c.UpdatedAt, UnreadCount: c.UnreadCount, Archived: c.Archived, Favorite: c.Favorite}
	if c.Request != "" {
		request := engineapi.ConversationRequest(c.Request)
		if c.DirectHistoryCheck != nil {
			request = "checking"
		}
		out.Request = &request
		out.LastMessage = ""
	}
	out.UnreadReminder = &c.UnreadReminder
	if c.RemovedFromChats {
		out.RemovedFromChats = &c.RemovedFromChats
	}
	if c.UnreadMention {
		out.UnreadMention = &c.UnreadMention
	}
	if c.RoomSession != nil {
		status := engineapi.RoomStatus(c.RoomSession.DisplayStatus())
		out.RoomStatus = &status
	}
	return out
}
func message(m domain.Message) engineapi.Message {
	out := engineapi.Message{Id: string(m.ID), RevisionId: string(m.RevisionID), AccountId: string(m.AccountID), ConversationId: string(m.ConversationID), Sender: engineapi.Sender{Id: string(m.Sender.ID), DisplayName: m.Sender.DisplayName}, OriginalText: m.OriginalText, CreatedAt: m.CreatedAt, TimelineAt: m.TimelineAt, IsOwn: m.IsOwn, SendState: engineapi.MessageSendState(m.SendState)}
	if m.DirectEncryption == "omemo" && m.Retraction == nil && m.Moderation == nil && len(m.EncryptedAttachments) != 0 {
		names := make([]string, 0, len(m.EncryptedAttachments))
		for _, file := range m.EncryptedAttachments {
			names = append(names, file.FileName)
		}
		out.OmemoAttachments = &names
	}

	if m.DirectEncryption == "omemo" {
		out.Omemo = new(true)
	}
	if m.Retraction != nil {
		out.Retraction = &engineapi.MessageRetraction{At: m.Retraction.At, OriginalAvailable: m.Retraction.OriginalAvailable}
	}
	if len(m.AudioURLs) > 0 {
		out.AudioAttachmentUrls = &m.AudioURLs
	}
	if sticker, ok := domain.StickerFile(m.FileReferences); ok && !m.IsWithdrawn() {
		out.StickerUrl = new(sticker.URL)
	}
	var videoURLs []string
	for _, file := range m.FileReferences {
		if file.Kind == "video" {
			videoURLs = append(videoURLs, file.URL)
		}
	}
	if len(videoURLs) > 0 {
		out.VideoAttachmentUrls = &videoURLs
	}
	if m.Moderation != nil {
		out.Moderation = &engineapi.MessageModeration{At: m.Moderation.At, Reason: optionalRoomText(m.Moderation.Reason)}
	}
	if m.MentionsYou && !m.IsOwn {
		out.MentionsYou = &m.MentionsYou
	}
	if len(m.Mentions) > 0 {
		mentions := make([]engineapi.MessageMention, 0, len(m.Mentions))
		for _, mention := range m.Mentions {
			mentions = append(mentions, engineapi.MessageMention{ParticipantId: mention.ParticipantID, Begin: mention.Begin, End: mention.End, ReferenceMode: engineapi.MessageMentionReferenceMode(mention.ReferenceMode)})
		}
		out.Mentions = &mentions
	}
	if m.OutboundReply != nil {
		target := string(m.OutboundReply.TargetID)
		out.ReplyToMessageId = &target
		if m.OutboundReply.Reviewed {
			revision := string(m.OutboundReply.TargetRevisionID)
			out.ExpectedReplyRevisionId = &revision
		}
		if m.OutboundReply.ExpectedExcerptSHA256 != "" {
			out.ExpectedReplyExcerptSha256 = &m.OutboundReply.ExpectedExcerptSHA256
		}
		if m.Reply == nil {
			out.Reply = &engineapi.MessageReply{Available: false, Excerpt: m.OutboundReply.Excerpt, BodyText: m.OutboundReply.BodyText}
		}
	}
	if m.Historical {
		v := true
		out.Historical = &v
	}
	if m.Edited {
		v := true
		out.Edited = &v
		if !m.EditedAt.IsZero() {
			at := m.EditedAt.UTC()
			out.EditedAt = &at
		}
	}
	if m.Reply != nil {
		r := m.Reply
		if r.OriginalExpired {
			out.OriginalText = r.BodyText
		}
		out.Reply = &engineapi.MessageReply{Available: r.Available, Excerpt: r.Excerpt, BodyText: r.BodyText}
		if r.Available {
			id, name := string(r.MessageID), r.SenderName
			out.Reply.MessageId = &id
			out.Reply.SenderName = &name
		}
	}
	addSchedulingFields(&out, m)
	return out
}
func (s *Server) currentAccount(ctx context.Context, a domain.Account) engineapi.Account {
	out := account(a)
	state, err := s.engine.Connection(ctx, a.ID)
	if err == nil {
		out.ConnectionState = engineapi.AccountConnectionState(state.State)
	}
	return out
}
func (s *Server) GetAccountConnection(ctx context.Context, r engineapi.GetAccountConnectionRequestObject) (engineapi.GetAccountConnectionResponseObject, error) {
	c, err := s.engine.Connection(ctx, domain.ID(r.AccountId))
	if err != nil {
		return nil, err
	}
	return engineapi.GetAccountConnection200JSONResponse(connection(c)), nil
}
func (s *Server) ConfigureAccountConnection(ctx context.Context, r engineapi.ConfigureAccountConnectionRequestObject) (engineapi.ConfigureAccountConnectionResponseObject, error) {
	if r.Body == nil || r.Body.Password == nil {
		return nil, application.ErrInvalid
	}
	in := application.ConnectionInput{Password: *r.Body.Password}
	if r.Body.Endpoint != nil {
		in.Endpoint = *r.Body.Endpoint
	}
	c, err := s.engine.ConfigureConnection(ctx, domain.ID(r.AccountId), in)
	if err != nil {
		return nil, err
	}
	location := "/api/v1/accounts/" + string(c.AccountID) + "/connection"
	return engineapi.ConfigureAccountConnection202JSONResponse{Body: connection(c), Headers: engineapi.ConfigureAccountConnection202ResponseHeaders{Location: &location}}, nil
}
func (s *Server) DisconnectAccount(ctx context.Context, r engineapi.DisconnectAccountRequestObject) (engineapi.DisconnectAccountResponseObject, error) {
	c, err := s.engine.Disconnect(ctx, domain.ID(r.AccountId))
	if err != nil {
		return nil, err
	}
	return engineapi.DisconnectAccount200JSONResponse(connection(c)), nil
}
func (s *Server) OpenConversation(ctx context.Context, r engineapi.OpenConversationRequestObject) (engineapi.OpenConversationResponseObject, error) {
	if r.Body == nil {
		return nil, application.ErrInvalid
	}
	result, err := s.engine.OpenConversation(ctx, domain.ID(r.Params.IdempotencyKey), domain.ID(r.Body.AccountId), r.Body.Address)
	if err != nil {
		return nil, err
	}
	if result.Replayed || result.Existing {
		return engineapi.OpenConversation200JSONResponse(conversation(result.Conversation)), nil
	}
	location := "/api/v1/conversations/" + string(result.Conversation.ID)
	return engineapi.OpenConversation201JSONResponse{Body: conversation(result.Conversation), Headers: engineapi.OpenConversation201ResponseHeaders{Location: &location}}, nil
}
func (s *Server) GetConversation(ctx context.Context, r engineapi.GetConversationRequestObject) (engineapi.GetConversationResponseObject, error) {
	c, err := s.engine.Conversation(ctx, domain.ID(r.ConversationId))
	if err != nil {
		return nil, err
	}
	return engineapi.GetConversation200JSONResponse(conversation(c)), nil
}
func (s *Server) ListConversations(ctx context.Context, r engineapi.ListConversationsRequestObject) (engineapi.ListConversationsResponseObject, error) {
	page, err := s.conversationPage(ctx, r)
	if err != nil {
		return nil, err
	}
	return engineapi.ListConversations200JSONResponse(*page), nil
}

func (s *Server) conversationPage(ctx context.Context, r engineapi.ListConversationsRequestObject) (*engineapi.ConversationPage, error) {
	in := application.ConversationQuery{Limit: 50, AccountIDs: searchAccountIDs(r.Params.AccountIds)}
	p := r.Params
	in.IncludeLatestMessagePageCount = p.IncludeLatestMessagePageCount != nil && *p.IncludeLatestMessagePageCount
	cursorValue := ""
	if p.Limit != nil {
		in.Limit = *p.Limit
	}
	if p.Cursor != nil {
		cursorValue = *p.Cursor
	}
	if p.AccountId != nil {
		in.AccountID = domain.ID(*p.AccountId)
	}
	if p.Q != nil {
		in.Query = *p.Q
	}
	if p.Kind != nil {
		in.Kind = string(*p.Kind)
	}
	if p.Archived != nil {
		in.Archived = *p.Archived
	}
	if p.FavoritesOnly != nil {
		in.FavoritesOnly = *p.FavoritesOnly
	}
	if p.UnreadOnly != nil {
		in.UnreadOnly = *p.UnreadOnly
	}
	list, err := s.engine.Conversations(ctx, cursorValue, in)
	if err != nil {
		return nil, err
	}
	page := engineapi.ConversationPage{Items: make([]engineapi.Conversation, 0, len(list))}
	if len(list) > in.Limit {
		state, err := s.engine.Snapshot(ctx)
		if err != nil {
			return nil, err
		}
		next := cursor(state.ID, list[in.Limit-1].ActivitySequence)
		page.NextCursor = &next
		list = list[:in.Limit]
	}
	for _, c := range list {
		item := conversation(c)
		item.LatestMessagePageCount = c.LatestMessagePageCount
		page.Items = append(page.Items, item)
	}
	return &page, nil
}
func (s *Server) SendMessage(ctx context.Context, r engineapi.SendMessageRequestObject) (engineapi.SendMessageResponseObject, error) {
	if r.Body == nil {
		return nil, application.ErrInvalid
	}
	input := compositionInput(r.Body.OriginalText, r.Body.ReplyToMessageId, r.Body.Mentions, r.Body.AttachmentIds)
	review := replyReviewInput(r.Body.ExpectedReplyRevisionId, r.Body.ExpectedReplyExcerptSha256)
	if r.Params.XOieVerifyExpiredSend != nil && *r.Params.XOieVerifyExpiredSend {
		if err := s.engine.VerifyExpiredSend(ctx, domain.ID(r.Params.IdempotencyKey), domain.ID(r.ConversationId), input, r.Body.ScheduledAt, review); err != nil {
			return nil, err
		}
		return engineapi.SendMessage204Response{}, nil
	}
	var expectedKind string
	if r.Params.XOieExpectedConversationKind != nil {
		expectedKind = string(*r.Params.XOieExpectedConversationKind)
	}
	result, err := s.engine.SendCompositionForKind(ctx, domain.ID(r.Params.IdempotencyKey), domain.ID(r.ConversationId), input, r.Body.ScheduledAt, review, expectedKind)
	if errors.Is(err, application.ErrRoomNotJoined) {
		if current, readErr := s.engine.RoomSession(ctx, domain.ID(r.ConversationId)); readErr == nil {
			return nil, application.RoomStateConflict{Current: current}
		}
	}
	if err != nil {
		return nil, err
	}
	if result.Replayed {
		return engineapi.SendMessage200JSONResponse(message(result.Message)), nil
	}
	location := "/api/v1/messages/" + string(result.Message.ID)
	return engineapi.SendMessage202JSONResponse{Body: message(result.Message), Headers: engineapi.SendMessage202ResponseHeaders{Location: &location}}, nil
}

func replyReviewInput(revision, excerptSHA256 *string) application.ReplyReview {
	var review application.ReplyReview
	if revision != nil {
		review.RevisionID = domain.ID(*revision)
	}
	if excerptSHA256 != nil {
		review.ExcerptSHA256 = *excerptSHA256
	}
	return review
}
func (s *Server) GetMessage(ctx context.Context, r engineapi.GetMessageRequestObject) (engineapi.GetMessageResponseObject, error) {
	m, err := s.engine.Message(ctx, domain.ID(r.MessageId))
	if err != nil {
		return nil, err
	}
	return engineapi.GetMessage200JSONResponse(message(m)), nil
}
func (s *Server) ListMessages(ctx context.Context, r engineapi.ListMessagesRequestObject) (engineapi.ListMessagesResponseObject, error) {
	page, err := s.messagePage(ctx, r)
	if err != nil {
		return nil, err
	}
	return engineapi.ListMessages200JSONResponse(*page), nil
}

func (s *Server) messagePage(ctx context.Context, r engineapi.ListMessagesRequestObject) (*engineapi.MessagePage, error) {
	limit := domain.LatestMessagePageSize
	var cursor domain.ID
	if r.Params.Limit != nil {
		limit = *r.Params.Limit
	}
	withPresentation := r.Params.IncludePresentation != nil && *r.Params.IncludePresentation
	if withPresentation && limit > domain.LatestMessagePageSize {
		return nil, application.ErrInvalid
	}
	if r.Params.Cursor != nil {
		cursor = domain.ID(*r.Params.Cursor)
	}
	if r.Params.Direction != nil && !r.Params.Direction.Valid() {
		return nil, application.ErrInvalid
	}
	newer := r.Params.Direction != nil && *r.Params.Direction == engineapi.ListMessagesParamsDirectionNewer
	var list []domain.Message
	var err error
	if newer {
		list, err = s.engine.NewerMessages(ctx, domain.ID(r.ConversationId), cursor, limit)
	} else {
		list, err = s.engine.Messages(ctx, domain.ID(r.ConversationId), cursor, limit)
	}
	if err != nil {
		return nil, err
	}
	page := engineapi.MessagePage{Items: make([]engineapi.Message, 0, len(list))}
	if len(list) > limit {
		next := string(list[limit-1].ID)
		page.NextCursor = &next
		list = list[:limit]
	}
	if newer {
		slices.Reverse(list)
	}
	c, _ := s.engine.Conversation(ctx, domain.ID(r.ConversationId))
	a, _ := s.engine.Account(ctx, c.AccountID)
	for _, m := range list {
		page.Items = append(page.Items, s.messagePageItem(ctx, a, c, m))
	}
	if withPresentation && c.ID != "" {
		page.Presentation = s.messagePresentation(ctx, conversation(c), page.Items)
		if hashes, err := s.engine.AvatarHashes(ctx, c.AccountID, []string{c.Address, a.Address}); err == nil && hashes != nil {
			page.Presentation.AvatarHashes = &hashes
		}
	}
	return &page, nil
}
func (s *Server) CancelMessage(ctx context.Context, r engineapi.CancelMessageRequestObject) (engineapi.CancelMessageResponseObject, error) {
	if r.Body == nil {
		return nil, application.ErrInvalid
	}
	result, err := s.engine.CancelMessage(ctx, domain.ID(r.Params.IdempotencyKey), domain.ID(r.MessageId), domain.ID(r.Body.ExpectedRevisionId))
	if err != nil {
		return nil, err
	}
	return engineapi.CancelMessage200JSONResponse(message(result.Message)), nil
}
func event(e application.Event, engineID domain.ID) engineapi.Event {
	out := engineapi.Event{Id: cursor(engineID, e.Sequence), Type: engineapi.EventType(e.Type), OccurredAt: e.OccurredAt}
	if e.RemovedAccountID != "" {
		id := string(e.RemovedAccountID)
		out.RemovedAccountId = &id
	}
	if e.Account != nil {
		v := account(*e.Account)
		out.Account = &v
	}
	if e.Conversation != nil {
		v := conversation(*e.Conversation)
		out.Conversation = &v
	}
	if e.Message != nil {
		v := message(*e.Message)
		out.Message = &v
	}
	if e.Connection != nil {
		v := connection(*e.Connection)
		out.Connection = &v
	}
	if e.RoomSession != nil {
		value := roomSession(*e.RoomSession)
		out.RoomSession = &value
	}
	if e.Preview != nil {
		v := preview(*e.Preview)
		out.Preview = &v
	}
	if e.Star != nil {
		v := star(*e.Star)
		out.Star = &v
	}
	if e.Avatar != nil {
		v := avatar(*e.Avatar)
		out.Avatar = &v
	}
	if e.HistoryPruned != nil {
		pruned := engineapi.HistoryPruned{ConversationId: string(e.HistoryPruned.ConversationID), MessageIds: make([]string, 0, len(e.HistoryPruned.MessageIDs))}
		for _, id := range e.HistoryPruned.MessageIDs {
			pruned.MessageIds = append(pruned.MessageIds, string(id))
		}
		out.HistoryPruned = &pruned
	}
	if e.History != nil {
		v := history(*e.History)
		out.History = &v
	}
	return out
}

func history(h domain.HistoryStatus) engineapi.HistoryStatus {
	out := engineapi.HistoryStatus{AccountId: string(h.AccountID), State: engineapi.HistoryStatusState(h.State), RetainedMessages: h.RetainedMessages, Conversations: h.Conversations, UpdatedAt: h.UpdatedAt}
	if h.LastErrorCode != "" {
		code := engineapi.HistoryStatusLastErrorCode(h.LastErrorCode)
		out.LastErrorCode = &code
	}
	return out
}
func (s *Server) GetAccountHistory(ctx context.Context, r engineapi.GetAccountHistoryRequestObject) (engineapi.GetAccountHistoryResponseObject, error) {
	h, err := s.engine.History(ctx, domain.ID(r.AccountId))
	if err != nil {
		return nil, err
	}
	return engineapi.GetAccountHistory200JSONResponse(history(h)), nil
}
