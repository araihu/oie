package web

import (
	"bytes"
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"image/png"
	"io"
	"mime"
	"net/http"
	"slices"
	"strings"

	"github.com/araihu/oie/internal/adapters/httpapi/engineapi"
)

const maxAvatarUpload = 512 << 10

var errAvatarUpload = errors.New("invalid avatar upload")

func readAvatarUpload(r *http.Request) ([]byte, error) {
	if r.MultipartForm == nil || len(r.MultipartForm.File) != 1 || len(r.MultipartForm.File["image"]) != 1 {
		return nil, errAvatarUpload
	}
	file, err := r.MultipartForm.File["image"][0].Open()
	if err != nil {
		return nil, err
	}
	defer func() { _ = file.Close() }()
	data, err := io.ReadAll(io.LimitReader(file, maxAvatarUpload+1))
	if err != nil || len(data) == 0 || len(data) > maxAvatarUpload {
		return nil, errAvatarUpload
	}
	return data, nil
}

func (s *Server) updateAccountAvatar(ctx context.Context, r *http.Request, text copy) (int, mutationResult) {
	account := r.PostForm.Get("accountId")
	if len(r.PostForm["accountId"]) != 1 || !validOperationKey(account) {
		return http.StatusBadRequest, mutationResult{Message: text.InvalidForm, Rejected: true}
	}
	image, err := readAvatarUpload(r)
	if err != nil {
		return http.StatusBadRequest, mutationResult{Message: text.RoomAvatarInvalid, Rejected: true}
	}
	response, err := s.client.SetAccountAvatarWithResponse(ctx, account, engineapi.SetAccountAvatar{Image: image})
	if err != nil {
		return http.StatusServiceUnavailable, mutationResult{Message: text.AccountAvatarFailed}
	}
	switch status := response.StatusCode(); status {
	case http.StatusNoContent:
		return http.StatusOK, mutationResult{OK: true, Message: text.AccountAvatarUpdated}
	case http.StatusBadRequest:
		return status, mutationResult{Message: text.RoomAvatarInvalid, Rejected: true}
	case http.StatusConflict:
		return status, mutationResult{Message: text.AccountAvatarConnect, Rejected: true}
	case http.StatusNotFound:
		return status, mutationResult{Message: text.AccountMissing, Rejected: true}
	default:
		return http.StatusServiceUnavailable, mutationResult{Message: text.AccountAvatarFailed}
	}
}

type avatarIdentity struct{ Account, Address string }

func validAvatarHash(hash string) bool {
	if len(hash) != 64 {
		return false
	}
	for _, c := range hash {
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

func (v view) avatarSource(account, address string) string {
	return avatarImageSource(v.Avatars[avatarIdentity{account, address}])
}

func avatarImageSource(hash string) string {
	if !validAvatarHash(hash) {
		return ""
	}
	return "/ui/avatars/" + hash
}

// A room nickname is not a verified peer address. Only a direct conversation
// establishes the remote sender identity used for an incoming message photo.
func (v view) messageAvatarAddress(m messageView) string {
	if v.Selected == nil {
		return ""
	}
	if m.IsOwn {
		return v.account(m.AccountId).Address
	}
	if v.Selected.Kind == "direct" {
		return v.Selected.Address
	}
	return ""
}

func (v view) messageAvatarBorder(m messageView) string {
	var scope string
	if v.Selected != nil {
		scope = v.Selected.Address
	}
	return senderAvatarBorder(v.messageAvatarAddress(m), cmp.Or(scope, m.ConversationId), m.Sender.DisplayName)
}

func searchSenderAvatarBorder(hit engineapi.MessageSearchHit) string {
	var identity, scope string
	if hit.SenderAddress != nil {
		identity = *hit.SenderAddress
	}
	if hit.ConversationAddress != nil {
		scope = *hit.ConversationAddress
	}
	return senderAvatarBorder(identity, cmp.Or(scope, hit.Message.ConversationId), hit.Message.Sender.DisplayName)
}

// Room nicknames are scoped to their room for color only, never photo lookup.
func senderAvatarBorder(identity, scope, name string) string {
	if identity == "" {
		identity = scope + "/" + name
	}
	return avatarBorderColors[avatarBorderIndex(identity)]
}

var avatarBorderColors = [...]string{
	"oie-avatar-user-blue", "oie-avatar-user-purple", "oie-avatar-user-pink", "oie-avatar-user-orange",
	"oie-avatar-user-olive", "oie-avatar-user-green", "oie-avatar-user-teal", "oie-avatar-user-indigo",
}

func avatarBorderIndex(identity string) int {
	hash := sha256.Sum256([]byte(identity))
	return int(hash[0]) % len(avatarBorderColors)
}

func (v *view) setAccounts(accounts []engineapi.Account) {
	v.Accounts = accounts
	v.AccountAvatarBorders = make(map[string]string, len(accounts))
	// Assign oldest accounts first. A new account can use a free color
	// without changing the colors already associated with existing accounts.
	ordered := slices.Clone(accounts)
	slices.SortFunc(ordered, func(a, b engineapi.Account) int {
		return strings.Compare(a.Id, b.Id)
	})
	var used [len(avatarBorderColors)]bool
	for i, account := range ordered {
		index := avatarBorderIndex(account.Address)
		if i < len(used) {
			for used[index] {
				index = (index + 1) % len(used)
			}
			used[index] = true
		}
		v.AccountAvatarBorders[account.Id] = avatarBorderColors[index]
	}
}

func (s *Server) loadAvatars(ctx context.Context, v *view, account string) {
	v.applyAccountAvatars(account, s.accountAvatars(ctx, account))
}

func (v *view) applyAccountAvatars(account string, found map[avatarIdentity]string) {
	if found == nil {
		return
	}
	for identity, hash := range found {
		v.Avatars[identity] = hash
	}
	v.AvatarAccounts = append(v.AvatarAccounts, account)
}

func (s *Server) accountAvatars(ctx context.Context, account string) map[avatarIdentity]string {
	limit := 100
	params := &engineapi.ListAccountAvatarsParams{Limit: &limit}
	found := map[avatarIdentity]string{}
	seen := map[string]bool{}
	for {
		page, err := s.client.ListAccountAvatarsWithResponse(ctx, account, params)
		if err != nil || page.JSON200 == nil {
			return nil
		}
		for _, a := range page.JSON200.Items {
			if a.AccountId == account && a.Address != "" && (a.ImageHash == "" || validAvatarHash(a.ImageHash)) {
				found[avatarIdentity{account, a.Address}] = a.ImageHash
			}
		}
		next := page.JSON200.NextCursor
		if next == nil {
			break
		}
		if *next == "" || seen[*next] {
			return nil
		}
		seen[*next] = true
		params.After = next
	}
	return found
}

// avatarImage serves only retained, hash-verified PNGs from the configured
// engine. Provider addresses and response headers never become browser URLs.
func (s *Server) avatarImage(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	hash := strings.TrimPrefix(r.URL.Path, "/ui/avatars/")
	if !validAvatarHash(hash) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	params := &engineapi.GetAvatarImageParams{}
	if value := r.Header.Get("If-None-Match"); value != "" {
		params.IfNoneMatch = &value
	}
	response, err := s.client.GetAvatarImage(r.Context(), hash, params)
	if err != nil {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	defer func() { _ = response.Body.Close() }()
	cache := func() {
		w.Header().Set("ETag", `"`+hash+`"`)
		w.Header().Set("X-Content-Type-Options", "nosniff")
	}
	if response.StatusCode == http.StatusNotModified && params.IfNoneMatch != nil {
		cache()
		w.WriteHeader(http.StatusNotModified)
		return
	}
	if response.StatusCode != http.StatusOK {
		if response.StatusCode == http.StatusNotFound {
			w.WriteHeader(http.StatusNotFound)
		} else {
			w.WriteHeader(http.StatusServiceUnavailable)
		}
		return
	}
	mediaType, _, err := mime.ParseMediaType(response.Header.Get("Content-Type"))
	if err != nil || mediaType != "image/png" {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	const maxImageBytes = 1 << 20
	body, err := io.ReadAll(io.LimitReader(response.Body, maxImageBytes+1))
	if err != nil || len(body) > maxImageBytes {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	config, err := png.DecodeConfig(bytes.NewReader(body))
	digest := sha256.Sum256(body)
	if err != nil || config.Width < 1 || config.Height < 1 || config.Width > 256 || config.Height > 256 || hex.EncodeToString(digest[:]) != hash {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	cache()
	w.Header().Set("Content-Type", "image/png")
	if r.Method != http.MethodHead {
		_, _ = w.Write(body)
	}
}
