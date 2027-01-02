package application

import (
	"context"

	"github.com/araihu/oie/internal/domain"
)

type imageContextRepository interface {
	ImageContext(context.Context, domain.ImageContextQuery) (domain.ImageContext, error)
}

func (e *Engine) ImageContext(ctx context.Context, q domain.ImageContextQuery) (domain.ImageContext, error) {
	var empty domain.ImageContext
	if !validID(q.EngineID) || !validID(q.AccountID) || !validID(q.ConversationID) || !validID(q.PreviewID) || q.Limit < 1 || q.Limit > 20 ||
		(q.Direction != "around" && q.Direction != "older" && q.Direction != "newer") {
		return empty, ErrInvalid
	}
	state, err := e.Snapshot(ctx)
	if err != nil {
		return empty, err
	}
	if state.ID != q.EngineID {
		return empty, ErrNotFound
	}
	repo, ok := e.repo.(imageContextRepository)
	if !ok {
		return empty, ErrProtocolUnavailable
	}
	page, err := repo.ImageContext(ctx, q)
	if err != nil {
		return empty, err
	}
	previews, err := e.previewRepo()
	if err != nil {
		return empty, err
	}
	for i := range page.Items {
		item := &page.Items[i]
		if item.Preview == nil {
			p, err := e.ensureMessagePreview(ctx, previews, previewSource(item.Message), item.URL, item.SharedReference)
			if err != nil {
				return empty, err
			}
			item.Preview = &p
		}
	}
	return page, nil
}
