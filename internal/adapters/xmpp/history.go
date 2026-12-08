package xmpp

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/xml"
	"errors"
	"io"
	"strings"
	"time"

	"github.com/araihu/oie/internal/adapters/xmpp/omemo"
	"github.com/araihu/oie/internal/application"
	"github.com/araihu/oie/internal/diagnostics"
	"github.com/araihu/oie/internal/domain"
	mx "mellium.im/xmpp"
	"mellium.im/xmpp/jid"
	"mellium.im/xmpp/stanza"
)

const mamNS = "urn:xmpp:mam:2"

var errArchive = errors.New("archive unavailable")
var errArchiveCursor = errors.New("archive cursor expired")
var errUnstable = errors.New("archive not stable")

type archiveMessage struct {
	stanza.Message
	fileSharingMetadata
	replyMetadata
	correctionMetadata
	reactionMetadata
	roomModerationMetadata
	Encrypted         *omemo.Envelope        `xml:"eu.siacs.conversations.axolotl encrypted"`
	OMEMO2            *struct{}              `xml:"urn:xmpp:omemo:2 encrypted"`
	Body              string                 `xml:"jabber:client body"`
	DirectInvitations []directRoomInvitation `xml:"jabber:x:conference x"`
	Users             []struct {
		Invites []struct{} `xml:"invite"`
		Items   []struct {
			JID         string `xml:"jid,attr"`
			Affiliation string `xml:"affiliation,attr"`
		} `xml:"item"`
	} `xml:"http://jabber.org/protocol/muc#user x"`
}
type archiveResult struct {
	ID        string `xml:"id,attr"`
	QueryID   string `xml:"queryid,attr"`
	Forwarded struct {
		Delay struct {
			Stamp string `xml:"stamp,attr"`
		} `xml:"urn:xmpp:delay delay"`
		Message *archiveMessage `xml:"jabber:client message"`
	} `xml:"urn:xmpp:forward:0 forwarded"`
}
type archiveTrust struct {
	SIDVerified, OccupantVerified bool
	OwnReactionActor              string
	Semianonymous                 bool
}

type archiveQuery struct {
	archiveTrust
	ID, Scope           string
	FirstID, LastID     string
	Messages            []application.Incoming
	OMEMO               []archivedOMEMO
	RecoverOMEMO        bool
	RecoverPlainDirect  bool
	ConfirmRetractionID string
	RoomOMEMO           bool
	With                string
	FirstAt, LastAt     time.Time
	Start, End          time.Time
	Deferred            domain.DeferredRoomReactions
	OMEMOGaps           domain.ArchiveTimeRange
	Bytes, Seen         int
	Err                 error
}

func archiveSender(from jid.JID, scope, account string) bool {
	own, _ := jid.Parse(account)
	if scope == account {
		return from.String() == "" || from.Equal(own.Bare()) || from.Equal(own.Domain())
	}
	target, err := jid.Parse(scope)
	return err == nil && from.Equal(target.Bare())
}
func (m *Manager) captureArchive(e *entry, outer stanza.Message, r *archiveResult) error {
	e.historyMu.Lock()
	defer e.historyMu.Unlock()
	q := e.archives[r.QueryID]
	if q == nil || r.QueryID != q.ID || !archiveSender(outer.From, q.Scope, e.account.Address) {
		return nil
	}
	q.Seen++
	if q.Seen > 100 {
		q.Err = errArchive
		return nil
	}
	if q.Err != nil {
		return nil
	}
	at, err := time.Parse(time.RFC3339Nano, r.Forwarded.Delay.Stamp)
	if err != nil || r.ID == "" || len(r.ID) > 4096 || !q.Start.IsZero() && at.Before(q.Start) || !q.End.IsZero() && at.After(q.End) {
		q.Err = errArchive
		return nil
	}
	if q.FirstAt.IsZero() {
		q.FirstAt, q.FirstID = at.UTC(), r.ID
	}
	q.LastAt, q.LastID = at.UTC(), r.ID
	if e.omemoDevice != nil && q.Scope == e.account.Address && q.RecoverOMEMO {
		record, ok := archiveOMEMO(e.account, r, at)
		if ok && (q.With == "" || record.in.Address == q.With) {
			q.Bytes += record.size
			if q.Bytes > 8<<20 {
				q.Err = errArchive
			} else {
				q.OMEMO = append(q.OMEMO, record)
			}
			return nil
		}
	}
	// Legacy encrypted profiles admit plaintext only on an explicitly scoped query.
	// Chat-activated accounts also recover ordinary conversations during discovery.
	if e.omemoDevice != nil && (!m.omemoPerChat || q.ConfirmRetractionID != "") && q.Scope == e.account.Address {
		msg := r.Forwarded.Message
		if msg == nil || q.With == "" ||
			msg.Type != "" && msg.Type != stanza.ChatMessage && msg.Type != stanza.NormalMessage {
			return nil
		}
		from, to := msg.From.Bare().String(), msg.To.Bare().String()
		own := from == e.account.Address && to == q.With
		confirm := own && q.ConfirmRetractionID != "" && msg.ID == q.ConfirmRetractionID && len(msg.Retractions) == 1
		plain := q.RecoverPlainDirect && (own || from == q.With && to == e.account.Address)
		if !confirm && !plain {
			return nil
		}
		if !plain {
			in, ok, err := archivedIncoming(e.account, q.Scope, r, q.archiveTrust)
			if err != nil {
				q.Err = err
			} else if ok && in.Kind == "direct" && in.IsOwn && in.Retraction != nil {
				q.Messages = append(q.Messages, in)
			}
			return nil
		}
	}
	if q.RoomOMEMO {
		record, ok := archiveRoomOMEMO(e.account, q, r, at)
		if ok {
			q.Bytes += record.size
			if q.Bytes > 8<<20 {
				q.Err = errArchive
			} else {
				q.OMEMO = append(q.OMEMO, record)
			}
			return nil
		}
		msg := r.Forwarded.Message
		if msg == nil || len(msg.Retractions)+len(msg.Tombstones)+len(msg.LegacyTombstones) == 0 {
			return nil
		}
	}
	in, ok, err := archivedIncoming(e.account, q.Scope, r, q.archiveTrust)
	if err != nil {
		q.Err = err
		return nil
	}
	if !ok {
		return nil
	}
	if m.omemoPerChat && e.omemoDevice != nil && q.Scope == e.account.Address {
		peer := in.Address
		kind := in.Kind
		if in.Reaction != nil {
			peer, kind = in.Reaction.Address, in.Reaction.Kind
		}
		if kind != "direct" || q.With != "" && q.With != peer {
			return nil
		}
		required, err := e.omemoDevice.RequiresEncryption(peer)
		if err != nil {
			q.Err = err
			return nil
		}
		if required {
			return nil
		}
	}
	if in.Reaction != nil && in.Reaction.Kind == "room" && q.OwnReactionActor == "" {
		includeDeferredReaction(&q.Deferred, at)
		return nil
	}
	q.Bytes += len(in.OriginalText)
	if q.Bytes > 8<<20 {
		q.Err = errArchive
		return nil
	}
	q.Messages = append(q.Messages, in)
	return nil
}
func archivedIncoming(account domain.Account, scope string, r *archiveResult, trust archiveTrust) (application.Incoming, bool, error) {
	msg := r.Forwarded.Message
	if msg != nil && (msg.Encrypted != nil || msg.OMEMO2 != nil) {
		return application.Incoming{}, false, nil
	}
	withdrawal := msg != nil && (len(msg.Retractions) != 0 || len(msg.Tombstones) != 0 || len(msg.LegacyTombstones) != 0)
	if withdrawal {
		in, ok := archivedRoomModeration(account, scope, r)
		if ok || len(msg.LegacyTombstones) != 0 || (msg.Type == stanza.GroupChatMessage && msg.From.Resourcepart() == "") {
			return in, ok, nil
		}
	}
	if !withdrawal && msg != nil && len(msg.Reactions) != 0 {
		reaction, ok, err := archivedReaction(account, scope, r, trust)
		return application.Incoming{AccountID: account.ID, Reaction: reaction}, ok, err
	}
	if msg == nil {
		return application.Incoming{}, false, nil
	}
	body := attachmentBodyFallback(msg.Body, msg.fileSharingMetadata)
	if !withdrawal && strings.TrimSpace(body) == "" {
		return application.Incoming{}, false, nil
	}
	if len(msg.DirectInvitations) != 0 {
		return application.Incoming{}, false, nil
	}
	for _, user := range msg.Users {
		if len(user.Invites) != 0 {
			return application.Incoming{}, false, nil
		}
	}
	if len(r.ID) == 0 || len(r.ID) > 4096 {
		return application.Incoming{}, false, errArchive
	}
	at, err := time.Parse(time.RFC3339Nano, r.Forwarded.Delay.Stamp)
	if err != nil {
		return application.Incoming{}, false, errArchive
	}
	own, _ := jid.Parse(account.Address)
	in := application.Incoming{MediaThumbnails: decodeFileThumbnails(msg.fileSharingMetadata), FileDigests: decodeFileDigests(msg.fileSharingMetadata), AudioURLs: decodeAudioURLs(msg.fileSharingMetadata), FileReferences: decodeFileReferences(msg.fileSharingMetadata), AccountID: account.ID, ProviderID: msg.ID, OriginalText: body, CreatedAt: at.UTC(), Historical: true, ArchiveScope: scope, ArchiveID: r.ID, Kind: "direct"}
	if msg.Type == stanza.GroupChatMessage {
		if msg.From.Localpart() == "" || msg.From.Resourcepart() == "" {
			return in, false, errArchive
		}
		if scope != account.Address && msg.From.Bare().String() != scope {
			return in, false, errArchive
		}
		in.Kind = "room"
		in.Address = msg.From.Bare().String()
		in.SenderName = msg.From.Resourcepart()
		// MUC nicknames are not account identities. Only an unambiguous real JID
		// supplied inside an authenticated archive result establishes own authorship.
		if len(msg.Users) == 1 && len(msg.Users[0].Items) == 1 {
			author, err := jid.Parse(msg.Users[0].Items[0].JID)
			if err == nil && author.Localpart() != "" && author.Domainpart() != "" && !author.Bare().Equal(msg.From.Bare()) {
				in.IsOwn = author.Bare().Equal(own.Bare())
				in.SenderAddress = author.Bare().String()
			}
		}

		if msg.ID != "" {
			h := sha256.Sum256([]byte(msg.From.String() + "\x00" + msg.ID))
			in.ProviderID = "room:" + hex.EncodeToString(h[:])
		}
	} else {
		if scope != account.Address || (msg.Type != "" && msg.Type != stanza.ChatMessage && msg.Type != stanza.NormalMessage) {
			return in, false, nil
		}
		in.IsOwn = msg.From.Bare().Equal(own.Bare())
		if in.IsOwn {
			in.Address = msg.To.Bare().String()
		} else {
			if !msg.To.Bare().Equal(own.Bare()) {
				return in, false, errArchive
			}
			in.Address = msg.From.Bare().String()
		}
		peer, err := jid.Parse(in.Address)
		if err != nil || peer.Localpart() == "" {
			return in, false, errArchive
		}
	}
	verified := trust.SIDVerified && scope != account.Address && scope == msg.From.Bare().String()
	occupantVerified := trust.OccupantVerified && scope == msg.From.Bare().String()
	in.Correction = decodeCorrectionMetadata(msg.correctionMetadata, msg.Message, in.Kind == "room", occupantVerified)
	in.References, in.Reply = decodeReplyMetadata(msg.replyMetadata, msg.Body, msg.From, account.Address, in.Address, in.Kind == "room", verified)
	// MAM 2 returns the room-issued stanza ID on the result. The forwarded
	// message can omit it. Do not replace an ambiguous or malformed room ID.
	if in.Kind == "room" && verified && len(in.References) == 0 && usableID(r.ID) && missingRoomStanzaID(msg.From, msg.Stable) {
		in.References = []domain.MessageReference{{Scope: "room:" + scope, ID: r.ID, Author: msg.From.String()}}
	}

	if in.IsOwn {
		in.CanonicalID, _ = domain.ParseID(msg.originID())
		mentions := msg.wireMentionProof(in.Address, body)
		in.WireMentions, in.WireMentionDigest = mentions.Evidence, mentions.Digest
	}
	if in.Kind == "room" {
		if provider := roomProviderID(msg.From, msg.ID, in.References); provider != "" {
			in.ProviderID = provider
		}
	}
	if in.Kind == "direct" && len(msg.Origins) == 0 && usableID(msg.ID) {
		in.References = append(in.References, domain.MessageReference{Scope: "sender:" + msg.From.Bare().String(), ID: msg.ID, Author: msg.From.Bare().String()})
	}
	if in.ProviderID == "" {
		h := sha256.Sum256([]byte(scope + "\x00" + r.ID))
		in.ProviderID = "archive:" + hex.EncodeToString(h[:])
	}
	if withdrawal {
		in.OriginalText = ""
		return archivedSenderRetraction(in, r, verified && occupantVerified)
	}
	return in, true, nil
}
func randomQueryID() string {
	var b [16]byte
	if _, err := rand.Read(b[:]); err != nil {
		return ""
	}
	return hex.EncodeToString(b[:])
}
func escaped(s string) string {
	var b strings.Builder
	_ = xml.EscapeText(&b, []byte(s))
	return b.String()
}
func (m *Manager) readHistoryIQ(ctx context.Context, e *entry, s *mx.Session, scope string, kind stanza.IQType, payload string) (string, error) {
	release, err := m.acquireArchive(ctx, scope, archiveMaintenance)
	if err != nil {
		return "", err
	}
	defer release()
	return readArchiveIQ(ctx, e, s, scope, kind, payload)
}

var errIQUnsupported = errors.New("IQ service unsupported")
var errIQServiceUnavailable = errors.New("IQ service unavailable")

type archiveIQRejected struct{ cause error }

func (e archiveIQRejected) Error() string { return e.cause.Error() }
func (e archiveIQRejected) Unwrap() error { return e.cause }

func readArchiveIQ(ctx context.Context, e *entry, s *mx.Session, scope string, kind stanza.IQType, payload string) (string, error) {
	return exchangeArchiveIQ(ctx, e, s, scope, kind, xml.NewDecoder(strings.NewReader(payload)), encodeArchiveReply)
}

func exchangeArchiveIQ(ctx context.Context, e *entry, s *mx.Session, scope string, kind stanza.IQType, payload xml.TokenReader, encode func(xml.TokenReader) (string, error)) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	to, err := jid.Parse(scope)
	if err != nil {
		return "", err
	}
	response, err := s.SendIQ(ctx, stanza.IQ{To: to, Type: kind}.Wrap(payload))
	if err != nil {
		return "", err
	}
	defer func() { _ = response.Close() }()
	var result struct {
		stanza.IQ
		Inner string `xml:",innerxml"`
		Error struct {
			Type                  string    `xml:"type,attr"`
			ServiceUnavailable    *struct{} `xml:"urn:ietf:params:xml:ns:xmpp-stanzas service-unavailable"`
			FeatureNotImplemented *struct{} `xml:"urn:ietf:params:xml:ns:xmpp-stanzas feature-not-implemented"`
			NotFound              *struct{} `xml:"urn:ietf:params:xml:ns:xmpp-stanzas item-not-found"`
			Forbidden             *struct{} `xml:"urn:ietf:params:xml:ns:xmpp-stanzas forbidden"`
			Unauthorized          *struct{} `xml:"urn:ietf:params:xml:ns:xmpp-stanzas not-authorized"`
		} `xml:"error"`
	}
	data, err := encode(&boundedTokens{reader: response, remaining: 2 << 20})
	if err != nil {
		return "", err
	}
	if err = xml.Unmarshal([]byte(data), &result); err != nil {
		return "", err
	}
	if !archiveSender(result.From, scope, e.account.Address) {
		return "", errArchive
	}
	if result.Type == stanza.ErrorIQ {
		if result.Error.Forbidden != nil || result.Error.Unauthorized != nil {
			return "", archiveIQRejected{errDetailPermission}
		}
		if result.Error.NotFound != nil {
			return "", archiveIQRejected{errArchiveCursor}
		}
		if result.Error.Type != "wait" && result.Error.FeatureNotImplemented != nil {
			return "", archiveIQRejected{errors.Join(errArchive, errIQUnsupported)}
		}
		if result.Error.Type != "wait" && result.Error.ServiceUnavailable != nil {
			return "", archiveIQRejected{errors.Join(errArchive, errIQServiceUnavailable)}
		}
		return "", archiveIQRejected{errArchive}
	}
	if result.Type != stanza.ResultIQ {
		return "", errArchive
	}
	return result.Inner, nil
}
func encodeArchiveReply(reader xml.TokenReader) (string, error) {
	// NewTokenDecoder cannot preserve innerxml from an external TokenReader.
	// Re-encode the bounded response before extracting its namespace-aware payload.
	var raw strings.Builder
	encoder := xml.NewEncoder(&raw)
	for {
		token, readErr := reader.Token()
		if readErr == io.EOF {
			break
		}
		if readErr != nil {
			return "", readErr
		}
		if err := encoder.EncodeToken(token); err != nil {
			return "", err
		}
	}
	if err := encoder.Flush(); err != nil {
		return "", err
	}
	return raw.String(), nil
}

func (m *Manager) supportsArchive(ctx context.Context, e *entry, s *mx.Session, scope string) (bool, error) {
	info, err := m.queryInfo(ctx, e, s, scope)
	kind := "room"
	if scope == e.account.Address {
		kind = "account"
	}
	recordDiscovery(e, s, discovered(kind, scope, info, err))
	if err != nil {
		return false, err
	}
	mam, sid := false, false
	for _, feature := range info.Features {
		mam = mam || feature.Var == mamNS
		sid = sid || feature.Var == sidNS
	}
	e.historyMu.Lock()
	if e.sidScopes == nil {
		e.sidScopes = map[string]bool{}
	}
	e.sidScopes[scope] = sid
	e.historyMu.Unlock()
	return mam, nil
}

type savedRoom struct {
	Address, Title string
	AutoJoin       bool
}

func (m *Manager) savedRooms(ctx context.Context, e *entry, s *mx.Session) ([]savedRoom, error) {
	return discoverSavedRooms(m.bookmarkReader(ctx, e, s, nil))
}

func discoverSavedRooms(read func(string) (string, error)) ([]savedRoom, error) {
	payload, err := read(modernItems + `/></pubsub>`)
	if err == nil {
		rooms, err := parseModernSavedRooms(payload)
		if err != nil {
			return nil, err
		}
		return rooms, nil
	}
	if !errors.Is(err, errArchiveCursor) && !errors.Is(err, errIQUnsupported) {
		return nil, err
	}
	// Preserve private XML priority on duplicate addresses. recoverHistory
	// accepts the first canonical address and restores other PEP-only rooms.
	var rooms []savedRoom
	var partial error
	for _, query := range []string{legacyPrivateQuery, legacyPEPQuery} {
		payload, err = read(query)
		if errors.Is(err, errArchiveCursor) || errors.Is(err, errIQUnsupported) {
			continue
		}
		if err == nil {
			var found []savedRoom
			found, err = parseLegacySavedRooms(payload, query)
			rooms = append(rooms, found...)
		}
		partial = errors.Join(partial, err)
	}
	return rooms, partial
}

func parseModernSavedRooms(payload string) ([]savedRoom, error) {
	var modern struct {
		Pubsub struct {
			Items struct {
				Node string `xml:"node,attr"`
				Item []struct {
					ID         string `xml:"id,attr"`
					Conference struct {
						Name     string `xml:"name,attr"`
						AutoJoin string `xml:"autojoin,attr"`
					} `xml:"urn:xmpp:bookmarks:1 conference"`
				} `xml:"item"`
			} `xml:"items"`
		} `xml:"http://jabber.org/protocol/pubsub pubsub"`
	}
	if err := xml.Unmarshal([]byte("<root>"+payload+"</root>"), &modern); err != nil {
		return nil, err
	}
	if modern.Pubsub.Items.Node != "urn:xmpp:bookmarks:1" {
		return nil, errArchive
	}
	rooms := []savedRoom{}
	for _, item := range modern.Pubsub.Items.Item {
		rooms = append(rooms, savedRoom{Address: item.ID, Title: item.Conference.Name, AutoJoin: bookmarkAutoJoin(item.Conference.AutoJoin)})
	}
	return rooms, nil
}

func bookmarkAutoJoin(value string) bool {
	value = strings.TrimSpace(value)
	return value == "true" || value == "1"
}

func restoreSavedRoom(ctx context.Context, host application.HistoryHost, account domain.Account, room savedRoom) error {
	if bookmarks, ok := host.(application.RoomBookmarkHost); ok {
		return bookmarks.RestoreRoomBookmark(ctx, application.RoomBookmark{
			AccountID: account.ID, Address: room.Address, Title: room.Title,
			AutoJoin: room.AutoJoin, Nickname: defaultRoomNickname(account),
		})
	}
	return host.RestoreConversation(ctx, account.ID, room.Address, "room", room.Title)
}

func (m *Manager) recoverHistory(ctx context.Context, e *entry, s *mx.Session) {
	host, ok := m.host.(application.HistoryHost)
	if !ok {
		return
	}
	status := domain.HistoryStatus{AccountID: e.account.ID, State: "syncing"}
	if host.HistoryChanged(ctx, status) != nil {
		return
	}
	partial := false
	discoveryFailed := false
	rooms, err := m.savedRooms(ctx, e, s)
	if err != nil {
		partial = true
		discoveryFailed = true
	}
	seen := map[string]bool{e.account.Address: true}
	for _, room := range rooms {
		j, err := jid.Parse(room.Address)
		if err != nil || j.Localpart() == "" {
			partial = true
			continue
		}
		address := j.Bare().String()
		if seen[address] {
			continue
		}
		seen[address] = true
		room.Address = address
		if restoreSavedRoom(ctx, host, e.account, room) != nil {
			partial = true
			continue
		}
		m.wakeAvatars(e)
	}
	started := time.Now()
	outcomes := m.recoverAccountArchives(ctx, host, e, s)
	for _, outcome := range outcomes {
		if outcome.partial && ctx.Err() == nil {
			m.diagnostics.Record(diagnostics.HistoryIncomplete, time.Since(started), 0)
			break
		}
	}
	anySupported := false
	for _, outcome := range outcomes {
		anySupported = anySupported || outcome.supported
		partial = partial || outcome.partial
		discoveryFailed = discoveryFailed || outcome.discoveryFailed
		if outcome.err != nil {
			status.LastErrorCode = "archive_failed"
			if errors.Is(outcome.err, errUnstable) {
				status.LastErrorCode = "unstable_archive"
			}
		}
	}
	if ctx.Err() != nil {
		return
	}
	status.State = "complete"
	if partial {
		status.State = "partial"
	}
	if !anySupported {
		status.State = "unsupported"
		if discoveryFailed {
			status.State = "error"
			status.LastErrorCode = "discovery_failed"
		}
	}
	_ = host.HistoryChanged(ctx, status)
}
func (m *Manager) recoverArchiveRange(ctx context.Context, host application.HistoryHost, e *entry, s *mx.Session, scope, checkpoint, peer string, known map[string]bool, recoverPlainDirect bool) error {
	after, err := host.HistoryCheckpoint(ctx, e.account.ID, checkpoint)
	if err != nil {
		return err
	}
	seen := map[string]bool{}
	reset := false
	var omemoGap bool
	now := time.Now().UTC()
	recoverOMEMO := scope == e.account.Address && e.omemoDevice != nil
	recoverPlainDirect = recoverPlainDirect && recoverOMEMO && peer != ""
	var reactionAnchor domain.ArchiveReactionAnchor
	for ctx.Err() == nil {
		release, err := m.acquireArchive(ctx, scope, archiveAutomatic)
		if err != nil {
			return err
		}
		page, err := m.readArchivePage(ctx, e, s, scope, archivePageRequest{After: after, With: peer, ReactionAnchor: reactionAnchor,
			RecoverOMEMO: recoverOMEMO, RecoverPlainDirect: recoverPlainDirect})
		release()
		if errors.Is(err, errArchiveCursor) && after != "" && !reset {
			after = ""
			reactionAnchor = domain.ArchiveReactionAnchor{}
			reset = true
			if err = host.CommitHistoryCheckpoint(ctx, e.account.ID, checkpoint, ""); err != nil {
				return err
			}
			continue
		}
		if err != nil {
			return err
		}
		if len(known) != 0 {
			filterKnownDirectPeers(&page, known)
		}
		if recoverPlainDirect {
			var admitted bool
			admitted, err = e.omemoDevice.WithPlaintextPeer(ctx, peer, func() error {
				if err := m.checkArchiveRetention(ctx, e.account.ID); err != nil {
					return err
				}
				return m.ingestArchivePage(ctx, page)
			})
			if err == nil && !admitted {
				return application.ErrStateConflict
			}
		} else {
			err = m.ingestArchivePage(ctx, page)
		}
		if err != nil {
			return err
		}
		gaps, err := m.ingestOMEMOArchive(ctx, e, page, now)
		if err != nil {
			return err
		}
		omemoGap = omemoGap || !gaps.Start.IsZero()
		last := page.Last
		if last != "" {
			if len(last) > 4096 || last == after || seen[last] {
				return errArchive
			}
			seen[last] = true
			if !omemoGap {
				if err = host.CommitHistoryCheckpoint(ctx, e.account.ID, checkpoint, last); err != nil {
					return err
				}
			}
			after, reactionAnchor = last, page.nextReactionAnchor(false)
		} else if !page.Complete {
			return errArchive
		}
		if err = host.HistoryChanged(ctx, domain.HistoryStatus{AccountID: e.account.ID, State: "syncing"}); err != nil {
			return err
		}
		if page.Complete {
			if omemoGap {
				return errOMEMOHistoryIncomplete
			}
			return nil
		}

	}
	return ctx.Err()
}

// Retry partial/transient recovery with bounded backoff while keeping live I/O
// independent. Completed passes catch up from checkpoints on reconnect.
func (m *Manager) historyLoop(ctx context.Context, e *entry, s *mx.Session) {
	host, ok := m.host.(application.HistoryHost)
	if !ok {
		return
	}
	e.mu.RLock()
	wake := e.historyWake
	e.mu.RUnlock()
	delay := time.Minute
	for ctx.Err() == nil {
		m.recoverHistory(ctx, e, s)
		if ctx.Err() != nil {
			return
		}
		status, err := host.History(ctx, e.account.ID)
		if err != nil {
			return
		}
		if status.State != "partial" && status.State != "error" {
			select {
			case <-ctx.Done():
				return
			case <-wake:
				delay = time.Minute
				continue
			}
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		case <-wake:
			timer.Stop()
			delay = time.Minute
			continue
		}
		delay *= 2
		if delay > 5*time.Minute {
			delay = 5 * time.Minute
		}
	}
}
