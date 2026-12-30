package web

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/araihu/oie/internal/adapters/httpapi/engineapi"
	"github.com/google/uuid"
)

const csrfCookie = "oie_csrf"

func newOperationKey() string {
	id, err := uuid.NewV7()
	if err != nil {
		return ""
	}
	return id.String()
}
func validOperationKey(key string) bool {
	id, err := uuid.Parse(key)
	return err == nil && id.Version() == 7 && id.String() == key
}
func csrfToken(w http.ResponseWriter, r *http.Request) string {
	if c, err := r.Cookie(csrfCookie); err == nil {
		if data, err := base64.RawURLEncoding.DecodeString(c.Value); err == nil && len(data) == 32 {
			return c.Value
		}
	}
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return ""
	}
	token := base64.RawURLEncoding.EncodeToString(raw[:])
	http.SetCookie(w, &http.Cookie{Name: csrfCookie, Value: token, Path: "/", HttpOnly: true, Secure: secureCookie(r), SameSite: http.SameSiteLaxMode})
	return token
}

// The cookie remains HttpOnly. Give each compressed response an independent
// presentation token so its markup never repeats the session's cookie secret.
// Existing forms and native clients can still submit the original cookie value.
func presentationToken(secret string) string {
	var nonce [16]byte
	_, _ = rand.Read(nonce[:])
	return base64.RawURLEncoding.EncodeToString(signedNonce(secret, nonce[:]))
}

func signedNonce(secret string, nonce []byte) []byte {
	mac := hmac.New(sha256.New, []byte(secret))
	_, _ = mac.Write(nonce)
	return mac.Sum(nonce[:len(nonce):len(nonce)])
}

func validCSRF(r *http.Request) bool {
	if r.Header.Get("Sec-Fetch-Site") == "cross-site" {
		return false
	}
	c, err := r.Cookie(csrfCookie)
	if err != nil {
		return false
	}
	token := r.Header.Get("X-CSRF-Token")
	if token == "" {
		token = r.Form.Get("csrf")
	}
	data, err := base64.RawURLEncoding.DecodeString(c.Value)
	if err != nil || len(data) != 32 {
		return false
	}
	if len(token) == len(c.Value) {
		return subtle.ConstantTimeCompare([]byte(c.Value), []byte(token)) == 1
	}
	if len(token) != base64.RawURLEncoding.EncodedLen(16+sha256.Size) {
		return false
	}
	signed, err := base64.RawURLEncoding.DecodeString(token)
	return err == nil && len(signed) == 16+sha256.Size && hmac.Equal(signed, signedNonce(c.Value, signed[:16]))
}

type mutationResult struct {
	Communication *engineapi.AccountCommunicationPreferences `json:"accountCommunication,omitempty"`

	Account            *engineapi.Account        `json:"account,omitempty"`
	Conversation       *engineapi.Conversation   `json:"conversation,omitempty"`
	PreferencesPending bool                      `json:"preferencesPending,omitempty"`
	Thumbnail          *engineapi.VideoThumbnail `json:"thumbnail,omitempty"`
	RoomSession        *engineapi.RoomSession    `json:"roomSession,omitempty"`
	Star               *engineapi.MessageStar    `json:"star,omitempty"`
	StarPending        bool                      `json:"starPending,omitempty"`
	Preview            *engineapi.MessagePreview `json:"preview,omitempty"`
	OK                 bool                      `json:"ok"`
	Message            string                    `json:"message"`
	Code               string                    `json:"code,omitempty"`
	Redirect           string                    `json:"redirect,omitempty"`
	MessageID          string                    `json:"messageId,omitempty"`
	State              string                    `json:"state,omitempty"`
	Accepted           bool                      `json:"accepted,omitempty"`
	Rejected           bool                      `json:"rejected,omitempty"`
	NextKey            string                    `json:"nextKey,omitempty"`
}

// Only a fresh immediate send can treat an upstream read failure as evidence
// that it can still be cancelled locally. Explicit retries reconcile first.
func canQueueOfflineSend(r *http.Request) bool {
	return r.URL.Path == "/ui/messages/send" && r.Form.Get("offlineCapable") == "1" && r.Form.Get("scheduledAt") == ""
}

func transientEngineStatus(status int) bool {
	switch status {
	case http.StatusInternalServerError, http.StatusBadGateway, http.StatusServiceUnavailable, http.StatusGatewayTimeout:
		return true
	}
	return false
}

func engineUnavailableBeforeSend(text copy) (int, mutationResult) {
	return http.StatusServiceUnavailable, mutationResult{Message: text.SendWaitingForConnection, Code: "engine_unavailable"}
}

func (s *Server) mutate(w http.ResponseWriter, r *http.Request) {

	if !isMutationPath(r.URL.Path) {
		w.WriteHeader(405)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	text := s.catalogs[locale(r)]
	parse := r.ParseForm
	if (r.URL.Path == "/ui/rooms/manage" || r.URL.Path == "/ui/accounts/avatar") && strings.HasPrefix(r.Header.Get("Content-Type"), "multipart/form-data;") {
		parse = func() error { return r.ParseMultipartForm(1 << 20) }
	}
	if err := parse(); err != nil {
		s.mutationResponse(w, r, 400, mutationResult{Message: text.InvalidForm, Code: "invalid_request", Rejected: true})
		return
	}
	if r.URL.Path == "/ui/conversations/preferences" || r.URL.Path == "/ui/rooms/open" || r.URL.Path == "/ui/rooms/remove" || r.URL.Path == "/ui/conversations/remove" || r.URL.Path == "/ui/rooms/join" || r.URL.Path == "/ui/rooms/manage" || r.URL.Path == "/ui/accounts/avatar" || r.URL.Path == "/ui/accounts/label" || r.URL.Path == "/ui/accounts/remove" || r.URL.Path == "/ui/accounts/contacts" || r.URL.Path == "/ui/accounts/communication" {
		if localized, ok := s.catalogs[r.Form.Get("lang")]; ok {
			text = localized
		}
	}
	if !validCSRF(r) {
		s.mutationResponse(w, r, 403, mutationResult{Message: text.CSRFError, Code: "csrf", Rejected: r.URL.Path == "/ui/conversations/preferences"})
		return
	}
	timeout := 10 * time.Second
	if r.URL.Path == "/ui/messages/forward" {
		timeout = 5 * time.Minute
	}
	ctx, cancel := context.WithTimeout(r.Context(), timeout)
	defer cancel()
	engine, err := s.client.GetEngineWithResponse(ctx)
	if err != nil || engine.JSON200 == nil {
		message := text.PendingAcceptance
		if canQueueOfflineSend(r) && (err != nil || transientEngineStatus(engine.StatusCode())) {
			status, result := engineUnavailableBeforeSend(text)
			s.mutationResponse(w, r, status, result)
			return
		}
		if r.URL.Path == "/ui/conversations/preferences" {
			s.mutationResponse(w, r, 503, mutationResult{Message: text.ConversationPreferenceUncertain, Code: "unavailable", PreferencesPending: true})
			return
		}
		if r.URL.Path == "/ui/messages/star" {
			message = text.StarUncertain
		}
		if r.URL.Path == "/ui/accounts/remove" {
			message = text.RemoveAccountFailed
		}
		if r.URL.Path == "/ui/accounts/avatar" {
			message = text.AccountAvatarFailed
		}
		if r.URL.Path == "/ui/accounts/label" {
			message = text.AccountRenameFailed
		}
		if r.URL.Path == "/ui/previews/download" {
			message = text.ImageDownloadFailed
		}
		s.mutationResponse(w, r, 503, mutationResult{Message: message, Code: "unavailable"})
		return
	}
	if engine.HTTPResponse.Header.Get("X-Oie-Mock") == "true" {
		s.mutationResponse(w, r, 409, mutationResult{Message: text.SendingUnavailable, Code: "preview", Rejected: true})
		return
	}
	if r.Form.Get("engineId") != engine.JSON200.Id {
		s.mutationResponse(w, r, 409, mutationResult{Message: text.EngineChanged, Code: "engine_changed", Rejected: r.URL.Path == "/ui/conversations/preferences"})
		return
	}
	result := mutationResult{OK: true, NextKey: newOperationKey()}
	status := 200
	switch r.URL.Path {
	case "/ui/accounts/communication":
		status, result = s.changeAccountCommunication(ctx, r, text)
	case "/ui/accounts/contacts":
		status, result = s.changeContact(ctx, r, text)
	case "/ui/accounts/remove":
		status, result = s.removeAccount(ctx, r, text)
	case "/ui/accounts/label":
		status, result = s.updateAccountLabel(ctx, r, text)
	case "/ui/accounts/avatar":
		status, result = s.updateAccountAvatar(ctx, r, text)
	case "/ui/rooms/manage":
		status, result = s.manageRoom(ctx, r, text)
	case "/ui/rooms/remove", "/ui/conversations/remove":
		status, result = s.removeConversationFromChats(ctx, r, text)
	case "/ui/rooms/open":
		status, result = s.openRoom(ctx, r, text)
	case "/ui/rooms/join":
		status, result = s.changeRoom(ctx, r, text, false)
	case "/ui/rooms/leave":
		status, result = s.changeRoom(ctx, r, text, true)
	case "/ui/conversations/preferences":
		status, result = s.changeConversationPreferences(ctx, r, text)
	case "/ui/messages/retract":
		status, result = s.submitRetraction(ctx, r, text)
	case "/ui/messages/forward":
		status, result = s.submitForward(ctx, r, text)
	case "/ui/messages/star":
		status, result = s.setStar(ctx, r, text)
	case "/ui/videos/thumbnail":
		status, result = s.requestVideoThumbnail(ctx, r, text)
	case "/ui/previews/download":
		status, result = s.downloadPreview(ctx, w, r, text)
	case "/ui/previews/refresh":
		status, result = s.refreshPreview(ctx, r, text)
	case "/ui/accounts/register":
		key := r.Form.Get("operationKey")
		if !validOperationKey(key) {
			status = 400
			result = mutationResult{Message: text.InvalidForm, Rejected: true}
			break
		}
		response, err := s.client.RegisterAccountWithResponse(ctx, &engineapi.RegisterAccountParams{IdempotencyKey: key}, engineapi.RegisterAccount{Protocol: "xmpp", Address: r.Form.Get("address"), Label: r.Form.Get("label")})
		if err != nil {
			status = 503
			result = mutationResult{Message: text.NativeError}
			break
		}
		if response.JSON200 == nil && response.JSON201 == nil {
			status = response.StatusCode()
			result = problemResult(text, status, response.Body)
			break
		}
		result.Message = text.AccountSaved
		saved := response.JSON201
		if saved == nil {
			saved = response.JSON200
		}
		result.Redirect = accountDestination(r, saved.Id)
	case "/ui/accounts/connect":
		password := r.Form.Get("password")
		if password == "" {
			status = 422
			result = mutationResult{Message: text.InvalidForm, Rejected: true}
			break
		}
		body := engineapi.ConfigureConnection{Password: &password}
		if endpoint := strings.TrimSpace(r.Form.Get("endpoint")); endpoint != "" {
			body.Endpoint = &endpoint
		}
		response, err := s.client.ConfigureAccountConnectionWithResponse(ctx, r.Form.Get("accountId"), body)
		if err != nil {
			status = 503
			result = mutationResult{Message: text.NativeError}
			break
		}
		if response.JSON202 == nil {
			status = response.StatusCode()
			result = problemResult(text, status, response.Body)
			break
		}
		result.Message = text.ConnectionRequested
		result.Redirect = accountDestination(r, r.Form.Get("accountId"))
	case "/ui/accounts/disconnect":
		response, err := s.client.DisconnectAccountWithResponse(ctx, r.Form.Get("accountId"))
		if err != nil {
			status = 503
			result = mutationResult{Message: text.NativeError}
			break
		}
		if response.StatusCode() != 200 && response.StatusCode() != 202 {
			status = response.StatusCode()
			result = problemResult(text, status, response.Body)
			break
		}
		result.Message = text.Disconnected
		result.Redirect = accountDestination(r, r.Form.Get("accountId"))
	case "/ui/conversations/open":
		key := r.Form.Get("operationKey")
		if !validOperationKey(key) {
			status = 400
			result = mutationResult{Message: text.InvalidForm, Rejected: true}
			break
		}
		response, err := s.client.OpenConversationWithResponse(ctx, &engineapi.OpenConversationParams{IdempotencyKey: key}, engineapi.OpenConversation{AccountId: r.Form.Get("accountId"), Address: r.Form.Get("address")})
		if err != nil {
			status = 503
			result = mutationResult{Message: text.NativeError}
			break
		}
		c := response.JSON200
		if c == nil {
			c = response.JSON201
		}
		if c == nil {
			status = response.StatusCode()
			result = problemResult(text, status, response.Body)
			break
		}
		result.Redirect = "/?chat=" + url.QueryEscape(c.Id) + "&account=" + url.QueryEscape(c.AccountId)
	case "/ui/scheduling/update", "/ui/scheduling/send-now":
		status, result = s.changeSchedule(ctx, r, text)
	case "/ui/messages/send", "/ui/messages/reconcile":
		status, result = s.send(ctx, r, text)
	case "/ui/messages/cancel":
		status, result = s.cancelSend(ctx, r, text)
	}
	if status < 100 {
		status = 503
	}
	s.mutationResponse(w, r, status, result)
}
func problemResult(text copy, status int, body []byte) mutationResult {
	var p engineapi.Problem
	_ = json.Unmarshal(body, &p)
	if status == http.StatusConflict && p.Code == "state_conflict" && p.ReplySourceChanged != nil && *p.ReplySourceChanged {
		return mutationResult{Code: "reply_source_changed", Message: text.ScheduleReviewChanged, Rejected: true}
	}
	result := mutationResult{Code: string(p.Code), Rejected: status == 400 || status == 404 || status == 422, Message: text.InvalidForm}
	switch p.Code {
	case "idempotency_conflict":
		result.Message = text.OperationConflict
		result.Rejected = false
	case "account_exists":
		result.Message = text.AccountExists
	case "not_found":
		result.Message = text.MessageUnavailable
	case "media_too_large":
		if status == http.StatusRequestEntityTooLarge {
			result.Message = text.AttachmentTooLarge
			result.Rejected = true
		}
	case "unavailable", "protocol_unavailable":
		result.Message = text.UnavailableBody
	case "engine_unavailable":
		// This BFF code is reserved for an outage before any send attempt.
		result.Code, result.Message = "unavailable", text.UnavailableBody
	case "state_conflict":
		result.Message = text.CancelConflict
	}
	if status >= 500 {
		result.Message = text.UnavailableBody
		result.Rejected = false
	}
	if p.CurrentMessage != nil {
		result.State = string(p.CurrentMessage.SendState)
		v := view{Text: text}
		result.Message = text.CancelConflict + v.stateLabel(p.CurrentMessage.SendState)
	}
	return result
}
func (s *Server) reconcileMessage(ctx context.Context, key, kind string) (*engineapi.Message, bool) {
	receipt, err := s.client.GetOperationWithResponse(ctx, key, nil)
	if err != nil || receipt.JSON200 == nil {
		return nil, false
	}
	if string(receipt.JSON200.Kind) != kind {
		return nil, true
	}
	current, err := s.client.GetMessageWithResponse(ctx, receipt.JSON200.ResourceId)
	if err != nil || current.JSON200 == nil {
		return nil, true
	}
	return current.JSON200, true
}
func (s *Server) send(ctx context.Context, r *http.Request, text copy) (int, mutationResult) {
	key, body, conversation, account, target := r.Form.Get("operationKey"), r.Form.Get("originalText"), r.Form.Get("conversationId"), r.Form.Get("accountId"), r.Form.Get("replyToMessageId")
	replyRevision, replyExcerptSHA256 := r.Form.Get("expectedReplyRevisionId"), r.Form.Get("expectedReplyExcerptSha256")
	attachments, at, valid := scheduleInput(r)
	if !valid || !validOperationKey(key) || !validOperationKey(conversation) || !validOperationKey(account) || !utf8.ValidString(body) || strings.ContainsRune(body, 0) || (strings.TrimSpace(body) == "" && len(attachments) == 0) || utf8.RuneCountInString(body) > 16384 || (target != "" && !validOperationKey(target)) ||
		(replyRevision != "" && (!validOperationKey(replyRevision) || target == "" || at == nil)) ||
		(replyExcerptSHA256 != "" && (replyRevision == "" || !validReplyExcerptSHA256(replyExcerptSHA256))) {
		return 422, mutationResult{Message: text.InvalidMessage, Code: "invalid_request", Rejected: true}
	}
	mentions, mentionErr := parseMentionSelections(r.Form.Get("mentions"), body)
	if mentionErr != nil {
		return 422, mutationResult{Message: text.InvalidMessage, Code: "invalid_request", Rejected: true}
	}
	payload := sendInput(body, target, replyRevision, replyExcerptSHA256, mentions, attachments, at)
	expectedKind := engineapi.SendMessageParamsXOieExpectedConversationKind(r.Form.Get("expectedConversationKind"))
	params := &engineapi.SendMessageParams{IdempotencyKey: key}
	if expectedKind != "" {
		if !expectedKind.Valid() {
			return 422, mutationResult{Message: text.InvalidMessage, Code: "invalid_request", Rejected: true}
		}
		params.XOieExpectedConversationKind = &expectedKind
	}
	receipt, evidence := s.sendReceipt(ctx, key)
	queueOffline := canQueueOfflineSend(r)
	switch evidence {
	case "found":
		if matchingComposition(*receipt, conversation, account, payload) {
			return acceptedResult(text, *receipt)
		}
		if receipt.IsOwn && receipt.ConversationId == conversation && receipt.AccountId == account &&
			(receipt.Retraction != nil || receipt.Moderation != nil) {
			verify := true
			params.XOieVerifyExpiredSend = &verify
			response, err := s.client.SendMessageWithResponse(ctx, conversation, params, payload)
			if err == nil {
				switch response.StatusCode() {
				case http.StatusNoContent:
					return acceptedResult(text, *receipt)
				case http.StatusConflict:
					return response.StatusCode(), problemResult(text, response.StatusCode(), response.Body)
				}
			}
			return 503, mutationResult{Message: text.PendingAcceptance, Code: "unavailable"}
		}
		return 409, mutationResult{Message: text.OperationConflict, Code: "idempotency_conflict"}
	case "expired":
		owner, err := s.client.GetConversationWithResponse(ctx, conversation)
		if err != nil || owner.JSON200 == nil {
			return 503, mutationResult{Message: text.PendingAcceptance, Code: "unavailable"}
		}
		if owner.JSON200.Id != conversation || owner.JSON200.AccountId != account {
			return 409, mutationResult{Message: text.OperationConflict, Code: "idempotency_conflict"}
		}
		verify := true
		params.XOieVerifyExpiredSend = &verify
		response, err := s.client.SendMessageWithResponse(ctx, conversation, params, payload)
		if err == nil {
			if response.StatusCode() == http.StatusNoContent {
				return 200, mutationResult{OK: true, Accepted: true, Message: text.MessageAccepted, MessageID: receipt.Id, State: "expired", NextKey: newOperationKey()}
			}
			if response.StatusCode() == http.StatusConflict {
				return response.StatusCode(), problemResult(text, response.StatusCode(), response.Body)
			}
		}
		return 503, mutationResult{Message: text.PendingAcceptance, Code: "unavailable"}
	case "legacy":
		if r.URL.Path == "/ui/messages/reconcile" {
			return 503, mutationResult{Message: text.PendingAcceptance, Code: "unavailable"}
		}
		// Older engines expose only metadata here. An explicit retry can ask
		// them to verify the request against the already committed operation.
		response, err := s.client.SendMessageWithResponse(ctx, conversation, params, payload)
		if err != nil {
			return 503, mutationResult{Message: text.PendingAcceptance, Code: "unavailable"}
		}
		if response.JSON200 != nil && matchingComposition(*response.JSON200, conversation, account, payload) {
			return acceptedResult(text, *response.JSON200)
		}
		if response.StatusCode() == http.StatusConflict {
			return response.StatusCode(), problemResult(text, response.StatusCode(), response.Body)
		}
		return 503, mutationResult{Message: text.PendingAcceptance, Code: "unavailable"}
	case "conflict":
		return 409, mutationResult{Message: text.OperationConflict, Code: "idempotency_conflict"}
	case "unavailable":
		if queueOffline {
			return engineUnavailableBeforeSend(text)
		}
		fallthrough
	case "unknown":
		return 503, mutationResult{Message: text.PendingAcceptance, Code: "unavailable"}
	}
	if r.URL.Path == "/ui/messages/reconcile" {
		return 404, mutationResult{Message: text.PendingAcceptance, Code: "not_found"}
	}
	owner, err := s.client.GetConversationWithResponse(ctx, conversation)
	if queueOffline && (err != nil || transientEngineStatus(owner.StatusCode())) {
		return engineUnavailableBeforeSend(text)
	}
	if err != nil {
		return 503, mutationResult{Message: text.PendingAcceptance}
	}
	if owner.JSON200 == nil {
		return owner.StatusCode(), problemResult(text, owner.StatusCode(), owner.Body)
	}
	if owner.JSON200.AccountId != account {
		return 409, mutationResult{Message: text.OperationConflict, Code: "idempotency_conflict"}
	}
	if removedConversation(owner.JSON200) {
		return 409, mutationResult{Message: text.ConversationRemoved, Code: "state_conflict", Rejected: true}
	}
	if expectedKind != "" && string(owner.JSON200.Kind) != string(expectedKind) {
		return 409, mutationResult{Message: text.ConversationChanged, Code: "state_conflict", Rejected: true}
	}
	if owner.JSON200.Kind == "room" {
		session, callErr := s.client.GetRoomSessionWithResponse(ctx, conversation)
		if queueOffline && (callErr != nil || transientEngineStatus(session.StatusCode())) {
			return engineUnavailableBeforeSend(text)
		}
		if callErr != nil {
			return 503, mutationResult{Message: text.PendingAcceptance}
		}
		if session.JSON200 == nil {
			return 409, mutationResult{Message: text.RoomReadOnly, Code: "read_only", Rejected: true}
		}
		if !validRoomSession(*session.JSON200, conversation, account) {
			return 503, mutationResult{Message: text.PendingAcceptance}
		}
		if !session.JSON200.Active {
			return 409, mutationResult{Message: text.RoomJoinRequired, Code: "read_only", Rejected: true}
		}
	}
	if target != "" || owner.JSON200.Kind == "room" {
		capabilities, callErr := s.client.GetAccountCapabilitiesWithResponse(ctx, account)
		if queueOffline && (callErr != nil || transientEngineStatus(capabilities.StatusCode())) {
			return engineUnavailableBeforeSend(text)
		}
		if callErr != nil || capabilities.JSON200 == nil || capabilities.JSON200.AccountId != account {
			return 503, mutationResult{Message: text.PendingAcceptance}
		}
		projection := view{MessagingCapabilities: capabilities.JSON200}
		if (target != "" && !projection.messagingImplemented("send_replies")) || (owner.JSON200.Kind == "room" && !projection.messagingImplemented("room_messaging")) {
			return 409, mutationResult{Message: text.ReplyUnavailable, Code: "unsupported", Rejected: true}
		}
	}
	if target != "" && replyRevision == "" {
		source, status, unavailable := s.readReplySource(ctx, conversation, account, target)
		if source == nil {
			if queueOffline && unavailable {
				return engineUnavailableBeforeSend(text)
			}
			return status, mutationResult{Message: text.ReplyUnavailable, Code: "reply_unavailable", Rejected: status == 400 || status == 404}
		}
	}
	response, err := s.client.SendMessageWithResponse(ctx, conversation, params, payload)
	if err != nil {
		message, _ := s.sendReceipt(ctx, key)
		if message != nil && matchingComposition(*message, conversation, account, payload) {
			return acceptedResult(text, *message)
		}
		return 503, mutationResult{Message: text.PendingAcceptance, Code: "unavailable"}
	}
	message := response.JSON202
	if message == nil {
		message = response.JSON200
	}
	if message == nil {
		result := problemResult(text, response.StatusCode(), response.Body)
		if expectedKind != "" && result.Code == "state_conflict" {
			var problem engineapi.Problem
			if json.Unmarshal(response.Body, &problem) == nil && problem.CurrentRoomSession == nil {
				result.Message, result.Rejected = text.ConversationChanged, true
			}
		}
		if len(mentions) > 0 && response.StatusCode() == 400 && result.Code == "invalid_request" {
			result.Code, result.Message = "mention_unavailable", text.MentionChanged
		}
		return response.StatusCode(), result
	}
	if !matchingComposition(*message, conversation, account, payload) {
		return 503, mutationResult{Message: text.PendingAcceptance, Code: "unavailable"}
	}
	return acceptedResult(text, *message)
}

func acceptedResult(text copy, m engineapi.Message) (int, mutationResult) {
	message := text.MessageAccepted
	if m.ScheduledAt != nil {
		message = text.ScheduleSaved
	}
	return 200, mutationResult{OK: true, Accepted: true, Message: message, MessageID: m.Id, State: string(m.SendState), NextKey: newOperationKey()}
}
func (s *Server) cancelSend(ctx context.Context, r *http.Request, text copy) (int, mutationResult) {
	key := r.Form.Get("operationKey")
	if !validOperationKey(key) {
		return 422, mutationResult{Message: text.InvalidForm, Rejected: true}
	}
	id := r.Form.Get("messageId")
	response, err := s.client.CancelMessageWithResponse(ctx, id, &engineapi.CancelMessageParams{IdempotencyKey: key}, engineapi.CancelMessage{ExpectedRevisionId: r.Form.Get("expectedRevisionId")})
	if err != nil {
		if m, _ := s.reconcileMessage(ctx, key, "cancel_message"); m != nil && m.Id == id && m.SendState == "cancelled" {
			return 200, mutationResult{OK: true, Message: text.CancelSuccess, State: "cancelled", NextKey: newOperationKey()}
		}
		return 503, mutationResult{Message: text.NativeError}
	}
	if response.JSON200 == nil {
		return response.StatusCode(), problemResult(text, response.StatusCode(), response.Body)
	}
	if response.JSON200.SendState != "cancelled" {
		v := view{Text: text}
		return 409, mutationResult{Message: text.CancelConflict + v.stateLabel(response.JSON200.SendState), State: string(response.JSON200.SendState), Code: "state_conflict"}
	}
	return 200, mutationResult{OK: true, Message: text.CancelSuccess, State: string(response.JSON200.SendState), NextKey: newOperationKey()}
}
func safeReturn(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.IsAbs() || u.Host != "" || u.Path != "/" {
		return "/"
	}
	return u.String()
}
func (s *Server) mutationResponse(w http.ResponseWriter, r *http.Request, status int, result mutationResult) {
	w.Header().Set("Cache-Control", "no-store")
	if strings.Contains(r.Header.Get("Accept"), "application/json") {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(result)
		return
	}
	if result.OK {
		target := result.Redirect
		if target == "" {
			target = safeReturn(r.Form.Get("returnTo"))
		}
		if r.URL.Path == "/ui/conversations/preferences" {
			target = preferenceDestination(r)
		}
		http.Redirect(w, r, target, http.StatusSeeOther)
		return
	}
	target := safeReturn(r.Form.Get("returnTo"))
	if r.URL.Path == "/ui/conversations/preferences" {
		target = preferenceDestination(r)
	}
	u, _ := url.Parse(target)
	clone := r.Clone(r.Context())
	clone.URL = u
	v := s.baseView(clone)
	v.CSRF = csrfToken(w, r)
	v.ErrorMessage = result.Message
	v.PreferenceRecovery = r.URL.Path == "/ui/conversations/preferences" && result.PreferencesPending
	v.FormTarget = r.Form.Get("formTarget")
	for _, key := range []string{"address", "nickname", "name", "label", "endpoint", "accountId", "conversationId", "originalText", "operationKey", "expectedRevisionId", "archived", "favorite", "acceptRequest", "read", "presence", "sendTyping", "contactAction", "lang"} {
		v.Values[key] = r.Form.Get(key)
	}
	if r.URL.Path == "/ui/accounts/communication" && result.Code == "revision_conflict" {
		delete(v.Values, "presence")
		delete(v.Values, "sendTyping")
	}
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	s.load(ctx, clone, &v)
	v.EngineID = r.Form.Get("engineId")
	var buf strings.Builder
	if err := page(v).Render(presentationContext(r.Context(), v), &buf); err != nil {
		w.WriteHeader(503)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.WriteHeader(status)
	_, _ = w.Write([]byte(buf.String()))
}

func isMutationPath(path string) bool {
	switch path {
	case "/ui/scheduling/update", "/ui/scheduling/send-now", "/ui/conversations/preferences", "/ui/videos/thumbnail", "/ui/previews/refresh", "/ui/rooms/open", "/ui/rooms/remove", "/ui/conversations/remove", "/ui/rooms/manage", "/ui/rooms/join", "/ui/rooms/leave", "/ui/messages/star", "/ui/messages/retract", "/ui/messages/forward", "/ui/previews/download", "/ui/accounts/register", "/ui/accounts/communication", "/ui/accounts/contacts", "/ui/accounts/label", "/ui/accounts/avatar", "/ui/accounts/remove", "/ui/accounts/connect", "/ui/accounts/disconnect", "/ui/conversations/open", "/ui/messages/send", "/ui/messages/reconcile", "/ui/messages/cancel":
		return true
	}
	return false
}

// Account screens use the same canonical mutations; only their PRG destination differs.
func accountDestination(r *http.Request, id string) string {
	u, _ := url.Parse(safeReturn(r.Form.Get("returnTo")))
	q := u.Query()
	q.Set("open", "accounts")
	q.Del("accountPage")
	if id != "" {
		q.Set("managedAccount", id)
	} else {
		q.Del("managedAccount")
	}
	u.RawQuery = q.Encode()
	return u.String()
}

// Download is a resource-scoped ensure operation, so a lost response is safe to
// retry without inventing a message send or another remote download intent.
func (s *Server) downloadPreview(ctx context.Context, w http.ResponseWriter, r *http.Request, text copy) (int, mutationResult) {
	id := r.Form.Get("previewId")
	if !validOperationKey(id) {
		return 422, mutationResult{Message: text.InvalidForm, Rejected: true}
	}
	params := &engineapi.DownloadPreviewImageParams{}
	if device := s.downloadDevice(w, r); device != "" {
		params.XOieDownloadDevice = &device
	}
	response, err := s.client.DownloadPreviewImageWithResponse(ctx, id, params)
	if err != nil {
		return 503, mutationResult{Message: text.ImageDownloadFailed}
	}
	p := response.JSON200
	if p == nil {
		p = response.JSON202
	}
	if p == nil {
		var problem struct {
			Code string `json:"code"`
		}
		_ = json.Unmarshal(response.Body, &problem)
		return response.StatusCode(), mutationResult{Message: (view{Text: text}).previewFailure(problem.Code), Code: problem.Code}
	}
	return response.StatusCode(), mutationResult{OK: true, Preview: p, Message: (view{Text: text}).previewStatus(*p)}
}

func (s *Server) refreshPreview(ctx context.Context, r *http.Request, text copy) (int, mutationResult) {
	id := r.Form.Get("previewId")
	if !validOperationKey(id) {
		return 422, mutationResult{Message: text.InvalidForm, Rejected: true}
	}
	response, err := s.client.RefreshMessagePreviewWithResponse(ctx, id)
	if err != nil {
		return 503, mutationResult{Message: text.RefreshPreviewFailed}
	}
	if response.JSON202 == nil {
		return response.StatusCode(), mutationResult{Message: text.RefreshPreviewFailed}
	}
	return 202, mutationResult{OK: true, Preview: response.JSON202, Message: text.PreviewLoading}
}
