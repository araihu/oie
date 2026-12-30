// Package httpapi translates generated HTTP contracts into application use cases.
package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/araihu/oie/internal/adapters/diagnostichttp"
	"github.com/araihu/oie/internal/adapters/httpapi/engineapi"
	"github.com/araihu/oie/internal/application"
	"github.com/araihu/oie/internal/domain"
	"github.com/getkin/kin-openapi/routers"
	"github.com/getkin/kin-openapi/routers/legacy"
	middleware "github.com/oapi-codegen/nethttp-middleware"
)

type Server struct {
	engine     *application.Engine
	reset      func(domain.ID) error
	apiVersion engineapi.EngineApiVersion
}

func New(engine *application.Engine) (http.Handler, error) {
	return NewResettable(engine, nil)
}

func NewResettable(engine *application.Engine, reset func(domain.ID) error) (http.Handler, error) {
	schema, err := engineapi.GetSpec()
	if err != nil {
		return nil, err
	}
	schema.Servers = nil
	// The listener authenticates hosted requests before they reach this adapter.
	// The same engine contract also serves private BFF and local engine calls.
	schema.Security = nil
	router, err := legacy.NewRouter(schema)
	if err != nil {
		return nil, err
	}
	version := engineapi.EngineApiVersion(schema.Info.Version)
	if !version.Valid() {
		return nil, fmt.Errorf("OpenAPI version %q is absent from Engine.apiVersion", version)
	}
	s := &Server{engine: engine, reset: reset, apiVersion: version}
	handler := engineapi.HandlerWithOptions(engineapi.NewStrictHandlerWithOptions(s, nil, engineapi.StrictHTTPServerOptions{
		RequestErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, _ error) {
			WriteProblem(w, r, application.ErrInvalid)
		},
		ResponseErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, err error) {
			WriteProblem(w, r, err)
		},
	}), engineapi.StdHTTPServerOptions{
		ErrorHandlerFunc: func(w http.ResponseWriter, r *http.Request, _ error) {
			WriteProblem(w, r, application.ErrInvalid)
		},
	})
	methodNotAllowed := func(w http.ResponseWriter, r *http.Request) {
		var allowed []string
		for _, method := range []string{"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "TRACE"} {
			// The legacy matcher can treat an absent segment as an empty
			// ID. Prefer the exact collection path when it is defined.
			if item := schema.Paths.Value(r.URL.Path); item != nil {
				if item.GetOperation(method) != nil {
					allowed = append(allowed, method)
				}
				continue
			}
			candidate := r.Clone(r.Context())
			candidate.Method = method
			if _, _, routeErr := router.FindRoute(candidate); routeErr == nil {
				allowed = append(allowed, method)
			}
		}
		sort.Strings(allowed)
		w.Header().Set("Allow", strings.Join(allowed, ", "))
		writeProblem(w, r, http.StatusMethodNotAllowed, "invalid_request")
	}
	validated := middleware.OapiRequestValidatorWithOptions(schema, &middleware.Options{
		ErrorHandlerWithOpts: func(_ context.Context, err error, w http.ResponseWriter, r *http.Request, opts middleware.ErrorHandlerOpts) {
			if errors.Is(err, routers.ErrMethodNotAllowed) {
				methodNotAllowed(w, r)
				return
			}
			if opts.StatusCode == http.StatusNotFound {
				WriteProblem(w, r, application.ErrNotFound)
				return
			}
			var tooLarge *http.MaxBytesError
			if errors.As(err, &tooLarge) {
				writeProblem(w, r, http.StatusRequestEntityTooLarge, "invalid_request")
				return
			}
			WriteProblem(w, r, application.ErrInvalid)
		},
	})(handler)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if r.Method == http.MethodHead && strings.HasPrefix(r.URL.Path, "/api/v1/shared-content/") && strings.HasSuffix(r.URL.Path, "/content") {
			w.Header().Set("Allow", http.MethodGet)
			writeProblem(w, r, http.StatusMethodNotAllowed, "invalid_request")
			return
		}
		if item := schema.Paths.Value(r.URL.Path); item != nil && item.GetOperation(r.Method) == nil {
			methodNotAllowed(w, r)
			return
		}
		route, _, routeErr := router.FindRoute(r)
		if routeErr == nil && route.Operation.RequestBody != nil && r.Header.Get("Content-Type") != "" {
			mediaType, _, parseErr := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if parseErr != nil {
				WriteProblem(w, r, application.ErrInvalid)
				return
			}
			if route.Operation.RequestBody.Value.Content.Get(mediaType) == nil {
				writeProblem(w, r, http.StatusUnsupportedMediaType, "invalid_request")
				return
			}
		}
		// The strict multipart handler streams the validated single file and
		// validates the destination and attachment IDs before opening storage.
		if routeErr == nil && strings.EqualFold(route.Operation.OperationID, "stageMessageAttachment") {
			handler.ServeHTTP(w, r)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
		validated.ServeHTTP(w, r)
	}), nil
}

// WriteProblem deliberately exposes stable codes, never raw database/input errors.
func WriteProblem(w http.ResponseWriter, r *http.Request, err error) {
	status, code := http.StatusServiceUnavailable, "unavailable"
	var tooLarge *http.MaxBytesError
	switch {
	case errors.Is(err, application.ErrAttachmentTooLarge), errors.As(err, &tooLarge):
		status, code = http.StatusRequestEntityTooLarge, "media_too_large"
	case errors.Is(err, application.ErrInvalidRoomService):
		status, code = http.StatusBadRequest, "invalid_request"
	case errors.Is(err, application.ErrRoomCreationUnavailable):
		status, code = http.StatusServiceUnavailable, "protocol_unavailable"
	case errors.Is(err, application.ErrRoomAlreadyExists):
		status, code = http.StatusConflict, "state_conflict"
	case errors.Is(err, application.ErrInvalid):
		status, code = http.StatusBadRequest, "invalid_request"
	case errors.Is(err, application.ErrNotFound):
		status, code = http.StatusNotFound, "not_found"
	case errors.Is(err, application.ErrIdempotencyConflict):
		status, code = http.StatusConflict, "idempotency_conflict"
	case errors.Is(err, application.ErrAccountExists):
		status, code = http.StatusConflict, "account_exists"
	case errors.Is(err, application.ErrRoomAddressConflict):
		status, code = http.StatusConflict, "state_conflict"
	case errors.Is(err, application.ErrStateConflict), errors.Is(err, application.ErrRoomNotJoined), errors.Is(err, application.ErrReplySourceChanged):
		status, code = http.StatusConflict, "state_conflict"
	case errors.Is(err, application.ErrProtocolUnavailable):
		status, code = http.StatusServiceUnavailable, "protocol_unavailable"
	case errors.Is(err, application.ErrHistoryChanged):
		status, code = http.StatusConflict, "history_changed"
	case errors.Is(err, application.ErrInvalidCursor):
		status, code = http.StatusConflict, "invalid_cursor"
	}
	var mediaFailure application.MediaFailure
	if errors.As(err, &mediaFailure) {
		status = http.StatusBadGateway
		switch mediaFailure.Code {
		case "media_integrity_mismatch":
			w.Header().Set("X-Oie-Integrity", "mismatch")
			mediaFailure.Code = "media_fetch_failed"
		case "media_blocked":
			status = http.StatusUnprocessableEntity
		case "media_too_large":
			status = http.StatusRequestEntityTooLarge
		case "media_unsupported":
			status = http.StatusUnsupportedMediaType
		case "range_not_satisfiable":
			status = http.StatusRequestedRangeNotSatisfiable
		case "media_busy":
			status = http.StatusServiceUnavailable
		case "media_timeout":
			status = http.StatusGatewayTimeout
		}
		if mediaFailure.Code == "range_not_satisfiable" && mediaFailure.Total >= 0 {
			w.Header().Set("Content-Range", fmt.Sprintf("bytes */%d", mediaFailure.Total))
		}
		writeProblem(w, r, status, mediaFailure.Code)
		return
	}
	problem := newProblem(status, code)
	var roomConflict application.RoomStateConflict
	var preferenceConflict application.ConversationPreferencesConflict
	var starConflict application.StarConflict
	var conflict application.StateConflict
	switch {
	case errors.Is(err, application.ErrInvalidRoomService):
		detail := engineapi.ProblemRoomCreationError("invalid_service")
		problem.RoomCreationError = &detail
	case errors.Is(err, application.ErrRoomCreationUnavailable):
		detail := engineapi.ProblemRoomCreationError("verification_unavailable")
		problem.RoomCreationError = &detail
	case errors.Is(err, application.ErrRoomAlreadyExists):
		detail := engineapi.ProblemRoomCreationError("already_exists")
		problem.RoomCreationError = &detail
	case errors.Is(err, application.ErrRoomAddressConflict):
		addressInUse := true
		problem.RoomAddressInUse = &addressInUse
	case errors.Is(err, application.ErrReplySourceChanged):
		changed := true
		problem.ReplySourceChanged = &changed
	case errors.As(err, &roomConflict):
		current := roomSession(roomConflict.Current)
		problem.CurrentRoomSession = &current
	case errors.As(err, &preferenceConflict):
		current := conversation(preferenceConflict.Current)
		problem.CurrentConversation = &current
	case errors.As(err, &starConflict):
		current := star(starConflict.Current)
		problem.CurrentStar = &current
	case errors.As(err, &conflict):
		current := message(conflict.Current)
		problem.CurrentMessage = &current
	}
	writeProblemDocument(w, r, problem)
}

var problemTitles = map[string]string{
	"authentication_required": "Authentication required",
	"invalid_request":         "Invalid request",
	"not_found":               "Not Found",
	"idempotency_conflict":    "Idempotency key conflict",
	"account_exists":          "Account already exists",
	"invalid_cursor":          "Invalid event cursor",
	"history_changed":         "History changed",
	"unavailable":             "Service Unavailable",
	"state_conflict":          "State conflict",
	"protocol_unavailable":    "Protocol unavailable",
	"media_blocked":           "Media access blocked",
	"media_fetch_failed":      "Media fetch failed",
	"media_too_large":         "Media too large",
	"media_unsupported":       "Unsupported media",
	"range_not_satisfiable":   "Range not satisfiable",
	"media_busy":              "Media service busy",
	"media_timeout":           "Media request timed out",
}

const problemDocumentationURL = "https://github.com/araihu/oie/blob/main/docs/engine-api-problems.md"

func newProblem(status int, code string) engineapi.Problem {
	return engineapi.Problem{
		Type: "urn:oie:problem:" + code, Title: problemTitles[code],
		Status: status, Code: engineapi.ProblemCode(code),
	}
}

// WriteAuthenticationRequired rejects a missing or invalid hosted API key.
func WriteAuthenticationRequired(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("WWW-Authenticate", "Bearer")
	writeProblem(w, r, http.StatusUnauthorized, "authentication_required")
}

// WriteUnavailable reports a failure at the hosted API boundary.
func WriteUnavailable(w http.ResponseWriter, r *http.Request) {
	writeProblem(w, r, http.StatusServiceUnavailable, "unavailable")
}

func writeProblem(w http.ResponseWriter, r *http.Request, status int, code string) {
	writeProblemDocument(w, r, newProblem(status, code))
}

const problemDocumentationPreference = "oie-problem-documentation"

func prefersProblemDocumentation(header http.Header) bool {
	for _, field := range header.Values("Prefer") {
		start := 0
		var quoted, escaped bool
		for i, char := range field + "," {
			switch {
			case escaped:
				escaped = false
			case quoted && char == '\\':
				escaped = true
			case char == '"':
				quoted = !quoted
			case !quoted && char == ',':
				item, _, _ := strings.Cut(field[start:i], ";")
				name, value, assigned := strings.Cut(item, "=")
				if strings.EqualFold(strings.TrimSpace(name), problemDocumentationPreference) {
					return !assigned || strings.TrimSpace(value) == `""`
				}
				start = i + 1
			}
		}
	}
	return false
}

func writeProblemDocument(w http.ResponseWriter, r *http.Request, problem engineapi.Problem) {
	diagnostichttp.HTTPProblem(r, problem.Status)
	if _, documented := problemTitles[string(problem.Code)]; documented {
		documentation := problemDocumentationURL + "#" + string(problem.Code)
		w.Header().Add("Link", "<"+documentation+`>; rel="help"`)
		w.Header().Add("Vary", "Prefer")
		if prefersProblemDocumentation(r.Header) {
			problem.Documentation = &documentation
			w.Header().Set("Preference-Applied", problemDocumentationPreference)
		}
	}
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(problem.Status)
	_ = json.NewEncoder(w).Encode(problem)
}

func (s *Server) GetHealth(ctx context.Context, _ engineapi.GetHealthRequestObject) (engineapi.GetHealthResponseObject, error) {
	if err := s.engine.Ping(ctx); err != nil {
		return nil, err
	}
	return engineapi.GetHealth200JSONResponse{Status: "ready"}, nil
}

func cursor(id domain.ID, sequence int64) string {
	return fmt.Sprintf("%s:%d", id, sequence)
}

func (s *Server) GetEngine(ctx context.Context, _ engineapi.GetEngineRequestObject) (engineapi.GetEngineResponseObject, error) {
	identity, err := s.engineIdentity(ctx)
	if err != nil {
		return nil, err
	}
	return engineapi.GetEngine200JSONResponse(identity), nil
}

func (s *Server) engineIdentity(ctx context.Context) (engineapi.Engine, error) {
	state, err := s.engine.Snapshot(ctx)
	if err != nil {
		return engineapi.Engine{}, err
	}
	supported := s.reset != nil
	return engineapi.Engine{
		Id: string(state.ID), Role: engineapi.EngineRole(state.Role),
		ApiVersion: s.apiVersion, EventCursor: cursor(state.ID, state.Sequence),
		CanResetData: &supported, OmemoEnabled: new(s.engine.OMEMOProfileActive()), OmemoAvailable: new(s.engine.OMEMOEnabled()),
	}, nil
}

func (s *Server) ResetEngineData(_ context.Context, request engineapi.ResetEngineDataRequestObject) (engineapi.ResetEngineDataResponseObject, error) {
	if request.Body == nil || !request.Body.Confirmation.Valid() {
		return nil, application.ErrInvalid
	}
	id, err := domain.ParseID(request.Body.EngineId)
	if err != nil {
		return nil, application.ErrInvalid
	}
	if s.reset == nil {
		return nil, application.ErrStateConflict
	}
	if err := s.reset(id); err != nil {
		return nil, err
	}
	return engineapi.ResetEngineData204Response{}, nil
}

func account(a domain.Account) engineapi.Account {
	return engineapi.Account{
		Id: string(a.ID), RevisionId: string(a.RevisionID), Protocol: engineapi.AccountProtocol(a.Protocol),
		Address: a.Address, Label: a.Label, CreatedAt: a.CreatedAt.UTC(), ConnectionState: "not_connected",
	}
}

func (s *Server) RegisterAccount(ctx context.Context, r engineapi.RegisterAccountRequestObject) (engineapi.RegisterAccountResponseObject, error) {
	if r.Body == nil {
		return nil, application.ErrInvalid
	}
	result, err := s.engine.Register(ctx, domain.ID(r.Params.IdempotencyKey), application.RegisterInput{
		Protocol: string(r.Body.Protocol), Address: r.Body.Address, Label: r.Body.Label,
	})
	if err != nil {
		return nil, err
	}
	if result.Replayed {
		return engineapi.RegisterAccount200JSONResponse{Body: account(result.Account),
			Headers: engineapi.RegisterAccount200ResponseHeaders{IdempotencyReplayed: &result.Replayed}}, nil
	}
	location := "/api/v1/accounts/" + string(result.Account.ID)
	return engineapi.RegisterAccount201JSONResponse{Body: account(result.Account),
		Headers: engineapi.RegisterAccount201ResponseHeaders{Location: &location, IdempotencyReplayed: &result.Replayed}}, nil
}

func (s *Server) RemoveAccount(ctx context.Context, r engineapi.RemoveAccountRequestObject) (engineapi.RemoveAccountResponseObject, error) {
	if err := s.engine.RemoveAccount(ctx, domain.ID(r.AccountId)); err != nil {
		return nil, err
	}
	return engineapi.RemoveAccount204Response{}, nil
}

func (s *Server) SetAccountLabel(ctx context.Context, r engineapi.SetAccountLabelRequestObject) (engineapi.SetAccountLabelResponseObject, error) {
	a, err := s.engine.SetAccountLabel(ctx, domain.ID(r.AccountId), domain.ID(r.Body.ExpectedRevisionId), r.Body.Label)
	if err != nil {
		return nil, err
	}
	return engineapi.SetAccountLabel200JSONResponse(s.currentAccount(ctx, a)), nil
}

func (s *Server) GetAccount(ctx context.Context, r engineapi.GetAccountRequestObject) (engineapi.GetAccountResponseObject, error) {
	a, err := s.engine.Account(ctx, domain.ID(r.AccountId))
	if err != nil {
		return nil, err
	}
	return engineapi.GetAccount200JSONResponse(s.currentAccount(ctx, a)), nil
}

func (s *Server) ListAccounts(ctx context.Context, r engineapi.ListAccountsRequestObject) (engineapi.ListAccountsResponseObject, error) {
	page, err := s.accountPage(ctx, r)
	if err != nil {
		return nil, err
	}
	return engineapi.ListAccounts200JSONResponse(*page), nil
}

func (s *Server) accountPage(ctx context.Context, r engineapi.ListAccountsRequestObject) (*engineapi.AccountPage, error) {
	limit := 50
	if r.Params.Limit != nil {
		limit = *r.Params.Limit
	}
	var after domain.ID
	if r.Params.After != nil {
		after = domain.ID(*r.Params.After)
	}
	list, err := s.engine.Accounts(ctx, after, limit)
	if err != nil {
		return nil, err
	}
	page := engineapi.AccountPage{Items: make([]engineapi.Account, 0)}
	if len(list) > limit {
		next := string(list[limit-1].ID)
		page.NextCursor = &next
		list = list[:limit]
	}
	for _, a := range list {
		page.Items = append(page.Items, s.currentAccount(ctx, a))
	}
	return &page, nil
}

func (s *Server) GetOperation(ctx context.Context, r engineapi.GetOperationRequestObject) (engineapi.GetOperationResponseObject, error) {
	op, err := s.engine.Operation(ctx, domain.ID(r.OperationId))
	if err != nil {
		return nil, err
	}
	if op.Kind == "update_pending_message" || op.Kind == "send_scheduled_message_now" || op.Kind == application.RoomManagementOperation || op.Kind == application.RemoveRoomOperation || op.Kind == application.RemoveDirectOperation {
		return nil, application.ErrNotFound
	}
	kind := engineapi.OperationKind(op.Kind)
	if op.Kind == "open_room" || op.Kind == "create_room" {
		kind = engineapi.OperationKindOpenConversation
	}
	receipt := engineapi.GetOperation200JSONResponse{
		Id: string(op.ID), ResourceId: string(op.ResourceID), CreatedAt: op.CreatedAt,
		Kind: kind, Status: "succeeded",
	}
	if op.Kind == "send_message" && r.Params.IncludeAcceptedMessage != nil && *r.Params.IncludeAcceptedMessage {
		accepted, err := s.engine.AcceptedSendMessage(ctx, op.ID)
		if err != nil && !errors.Is(err, application.ErrNotFound) {
			return nil, err
		}
		if err == nil {
			snapshot := message(accepted)
			receipt.AcceptedMessage = &snapshot
		} else {
			expired := true
			receipt.AcceptedMessageExpired = &expired
		}
	}
	return receipt, nil
}

func (s *Server) StreamEvents(ctx context.Context, r engineapi.StreamEventsRequestObject) (engineapi.StreamEventsResponseObject, error) {
	state, err := s.engine.Snapshot(ctx)
	if err != nil {
		return nil, err
	}
	after := int64(0)
	if r.Params.LastEventID != nil {
		id, sequence, ok := strings.Cut(*r.Params.LastEventID, ":")
		if !ok || id != string(state.ID) {
			return nil, application.ErrInvalidCursor
		}
		after, err = strconv.ParseInt(sequence, 10, 64)
		if err != nil || after < 0 || after > state.Sequence || strconv.FormatInt(after, 10) != sequence {
			return nil, application.ErrInvalidCursor
		}
	}
	return stream{ctx: ctx, engine: s.engine, engineID: state.ID, after: after}, nil
}

type stream struct {
	ctx      context.Context
	engine   *application.Engine
	engineID domain.ID
	after    int64
}

func (s stream) VisitStreamEventsResponse(w http.ResponseWriter) error {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("X-Accel-Buffering", "no")
	control := http.NewResponseController(w)
	write := func(text string) bool {
		_ = control.SetWriteDeadline(time.Now().Add(5 * time.Second))
		defer func() { _ = control.SetWriteDeadline(time.Time{}) }()
		if _, err := fmt.Fprint(w, text); err != nil {
			return false
		}
		return control.Flush() == nil
	}
	if !write(": connected\n\n") {
		return nil
	}
	poll := time.NewTicker(250 * time.Millisecond)
	heartbeat := time.NewTicker(15 * time.Second)
	defer poll.Stop()
	defer heartbeat.Stop()
	for {
		wake := s.engine.EventWake()
		events, err := s.engine.Events(s.ctx, s.after)
		if err != nil {
			// The status is already 200. Close for reconnect; do not append a
			// misleading problem+json response inside an established SSE stream.
			return nil
		}
		for _, e := range events {
			id := cursor(s.engineID, e.Sequence)
			data, err := json.Marshal(event(e, s.engineID))
			if err != nil || !write(fmt.Sprintf("id: %s\nevent: %s\ndata: %s\n\n", id, e.Type, data)) {
				return nil
			}
			s.after = e.Sequence
		}
		if len(events) == 100 {
			continue
		}
		select {
		case <-s.ctx.Done():
			return nil
		case <-wake:
		case <-heartbeat.C:
			if !write(": heartbeat\n\n") {
				return nil
			}
		case <-poll.C:
		}
	}
}
