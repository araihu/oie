package httpapi

import (
	"context"

	"github.com/araihu/oie/internal/adapters/httpapi/engineapi"
	"github.com/araihu/oie/internal/domain"
)

// Capture the replay boundary before any page read. The pages can advance
// while this runs, just as they can on the individual REST routes.
func (s *Server) GetChatNavigation(ctx context.Context, r engineapi.GetChatNavigationRequestObject) (engineapi.GetChatNavigationResponseObject, error) {
	identity, err := s.engineIdentity(ctx)
	if err != nil {
		return nil, err
	}
	limit := 100
	accounts, err := s.accountPage(ctx, engineapi.ListAccountsRequestObject{Params: engineapi.ListAccountsParams{Limit: &limit}})
	if err != nil {
		return nil, err
	}
	out := engineapi.ChatNavigation{Engine: identity, Accounts: *accounts}
	selected := r.Params.ConversationId
	include := true
	if selected == nil {
		out.Inbox, err = s.conversationPage(ctx, engineapi.ListConversationsRequestObject{Params: engineapi.ListConversationsParams{
			Limit: &limit, Archived: new(bool), IncludeLatestMessagePageCount: &include,
		}})
		if err != nil {
			return nil, err
		}
		if len(out.Inbox.Items) == 0 {
			return engineapi.GetChatNavigation200JSONResponse(out), nil
		}
		selected = &out.Inbox.Items[0].Id
	}
	chat, err := s.engine.Conversation(ctx, domain.ID(*selected))
	if err != nil {
		return nil, err
	}
	owner := conversation(chat)
	out.Conversation = &owner
	if owner.Request == nil && owner.UnreadCount == 0 {
		size := 20
		out.Latest, err = s.messagePage(ctx, engineapi.ListMessagesRequestObject{
			ConversationId: owner.Id, Params: engineapi.ListMessagesParams{Limit: &size, IncludePresentation: &include},
		})
		if err != nil {
			return nil, err
		}
	}
	return engineapi.GetChatNavigation200JSONResponse(out), nil
}
