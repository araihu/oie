package httpapi

import (
	"context"
	"github.com/araihu/oie/internal/adapters/httpapi/engineapi"
	"github.com/araihu/oie/internal/domain"
)

func (s *Server) ListSharedContent(ctx context.Context, r engineapi.ListSharedContentRequestObject) (engineapi.ListSharedContentResponseObject, error) {
	q := domain.SharedContentQuery{Type: "media", Limit: 50, AccountIDs: searchAccountIDs(r.Params.AccountIds)}
	if r.Params.Type != nil {
		q.Type = string(*r.Params.Type)
	}
	if r.Params.AccountId != nil {
		q.AccountID = domain.ID(*r.Params.AccountId)
	}
	if r.Params.ConversationId != nil {
		q.ConversationID = domain.ID(*r.Params.ConversationId)
	}
	if r.Params.MessageId != nil {
		for _, id := range *r.Params.MessageId {
			q.MessageIDs = append(q.MessageIDs, domain.ID(id))
		}
	}
	if r.Params.Q != nil {
		q.Search = *r.Params.Q
	}
	if r.Params.Cursor != nil {
		q.Cursor = *r.Params.Cursor
	}
	if r.Params.Limit != nil {
		q.Limit = *r.Params.Limit
	}
	q.IncludeFirstPageCounts = r.Params.IncludeFirstPageCounts != nil && *r.Params.IncludeFirstPageCounts
	q.IncludeRetracted = r.Params.IncludeRetracted != nil && *r.Params.IncludeRetracted
	q.IncludeMessageStars = r.Params.IncludeMessageStars != nil && *r.Params.IncludeMessageStars
	page, err := s.engine.SharedContent(ctx, q)
	if err != nil {
		return nil, err
	}
	out := engineapi.SharedContentPage{Items: []engineapi.SharedContentItem{}, Indexing: engineapi.SharedContentIndexing{State: engineapi.SharedContentIndexingState(page.Indexing.State), IndexedMessages: page.Indexing.IndexedMessages, TotalMessages: page.Indexing.TotalMessages}}
	for _, item := range page.Items {
		out.Items = append(out.Items, sharedContentItem(item))
	}
	if page.NextCursor != "" {
		out.NextCursor = &page.NextCursor
	}
	if counts := page.FirstPageCounts; counts != nil {
		out.FirstPageCounts = &engineapi.SharedContentFirstPageCounts{
			Media: counts.Media, Links: counts.Links, Documents: counts.Documents,
		}
	}
	return engineapi.ListSharedContent200JSONResponse(out), nil
}

func sharedContentItem(item domain.SharedContentItem) engineapi.SharedContentItem {
	value := engineapi.SharedContentItem{Id: string(item.ID), RevisionId: string(item.RevisionID), Kind: engineapi.SharedContentItemKind(item.Kind), Url: item.URL, FileName: item.FileName, AccountLabel: item.AccountLabel, ConversationTitle: item.ConversationTitle, Message: message(item.Message)}
	if item.Star != nil {
		state := star(*item.Star)
		value.Star = &state
	}
	if item.Preview != nil {
		if item.Preview.Kind == "video" {
			p := videoThumbnail(*item.Preview)
			value.Thumbnail = &p
		} else {
			p := preview(*item.Preview)
			value.Preview = &p
		}
	}
	return value
}

func (s *Server) GetImageContext(ctx context.Context, r engineapi.GetImageContextRequestObject) (engineapi.GetImageContextResponseObject, error) {
	p := r.Params
	q := domain.ImageContextQuery{EngineID: domain.ID(p.EngineId), AccountID: domain.ID(p.AccountId), ConversationID: domain.ID(p.ConversationId), PreviewID: domain.ID(p.PreviewId), Direction: "around", Limit: 8}
	if p.Direction != nil {
		q.Direction = string(*p.Direction)
	}
	if p.Limit != nil {
		q.Limit = *p.Limit
	}
	page, err := s.engine.ImageContext(ctx, q)
	if err != nil {
		return nil, err
	}
	out := engineapi.ImageContext{Items: []engineapi.SharedContentItem{}, HasOlder: page.HasOlder, HasNewer: page.HasNewer, Indexing: engineapi.SharedContentIndexing{State: engineapi.SharedContentIndexingState(page.Indexing.State), IndexedMessages: page.Indexing.IndexedMessages, TotalMessages: page.Indexing.TotalMessages}}
	for _, item := range page.Items {
		out.Items = append(out.Items, sharedContentItem(item))
	}
	return engineapi.GetImageContext200JSONResponse(out), nil
}
