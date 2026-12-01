package xmpp

import (
	"context"
	"encoding/xml"
	"errors"
	"slices"
	"strconv"
	"strings"

	"github.com/araihu/oie/internal/application"
	"github.com/araihu/oie/internal/domain"
	mx "mellium.im/xmpp"
	"mellium.im/xmpp/disco"
	"mellium.im/xmpp/jid"
	"mellium.im/xmpp/stanza"
)

const bookmarkNode = "urn:xmpp:bookmarks:1"
const bookmarkPublishOptions = `<publish-options><x xmlns="jabber:x:data" type="submit">
<field var="FORM_TYPE" type="hidden"><value>http://jabber.org/protocol/pubsub#publish-options</value></field>
<field var="pubsub#persist_items"><value>true</value></field>
<field var="pubsub#max_items"><value>max</value></field>
<field var="pubsub#send_last_published_item"><value>never</value></field>
<field var="pubsub#access_model"><value>whitelist</value></field>
</x></publish-options>`

type bookmarkConference struct {
	XMLName xml.Name   `xml:"urn:xmpp:bookmarks:1 conference"`
	Attrs   []xml.Attr `xml:",any,attr"`
	Inner   string     `xml:",innerxml"`
}

// Only the autojoin flag belongs to this change. Keep any existing password,
// nickname, user-defined title and extension content supplied by other clients.
func bookmarkPayload(response, address, nickname string, active bool) (string, error) {
	var envelope struct {
		XMLName xml.Name `xml:"http://jabber.org/protocol/pubsub pubsub"`
		Items   struct {
			Node    string `xml:"node,attr"`
			Entries []struct {
				ID         string              `xml:"id,attr"`
				Conference *bookmarkConference `xml:"urn:xmpp:bookmarks:1 conference"`
			} `xml:"http://jabber.org/protocol/pubsub item"`
		} `xml:"http://jabber.org/protocol/pubsub items"`
	}
	var conf *bookmarkConference
	if response != "" {
		if err := xml.Unmarshal([]byte(response), &envelope); err != nil {
			return "", err
		}
		if envelope.Items.Node != bookmarkNode || len(envelope.Items.Entries) > 1 {
			return "", errArchive
		}
		if len(envelope.Items.Entries) == 1 {
			item := envelope.Items.Entries[0]
			if item.ID != address || item.Conference == nil {
				return "", errArchive
			}
			conf = item.Conference
		}
	}
	if conf == nil {
		if !active {
			return "", nil
		}
		conf = &bookmarkConference{XMLName: xml.Name{Space: bookmarkNode, Local: "conference"}, Attrs: []xml.Attr{{Name: xml.Name{Local: "xmlns"}, Value: bookmarkNode}}}
		if nickname != "" {
			conf.Inner = "<nick>" + escaped(nickname) + "</nick>"
		}
	} else {
		current := false
		for _, a := range conf.Attrs {
			if a.Name == (xml.Name{Local: "autojoin"}) {
				current = bookmarkAutoJoin(a.Value)
			}
		}
		if current == active {
			return "", nil
		}
	}

	conf.Attrs = slices.DeleteFunc(conf.Attrs, func(a xml.Attr) bool { return a.Name == (xml.Name{Local: "autojoin"}) })
	conf.Attrs = append(conf.Attrs, xml.Attr{Name: xml.Name{Local: "autojoin"}, Value: strconv.FormatBool(active)})
	start, _ := bookmarkBindings(nil).lexicalStart(xml.StartElement{Name: conf.XMLName, Attr: conf.Attrs}, false)
	var data strings.Builder
	enc := xml.NewEncoder(&data)
	if err := enc.EncodeToken(start); err != nil {
		return "", err
	}
	if err := enc.Flush(); err != nil {
		return "", err
	}
	data.WriteString(conf.Inner)
	if err := enc.EncodeToken(start.End()); err != nil {
		return "", err
	}
	if err := enc.Close(); err != nil {
		return "", err
	}
	return `<pubsub xmlns="http://jabber.org/protocol/pubsub"><publish node="` + bookmarkNode + `"><item id="` + escaped(address) + `">` + data.String() + `</item></publish>` + bookmarkPublishOptions + `</pubsub>`, nil
}

func (m *Manager) SetRoomBookmarkAutojoin(ctx context.Context, a domain.Account, c domain.Conversation, intent domain.RoomSession, admit func(context.Context) (bool, error)) error {
	e, room, err := m.roomEntry(a, c)
	if err != nil {
		return err
	}
	if e == nil {
		return application.ErrProtocolUnavailable
	}
	e.mu.RLock()
	session := e.session
	connected := e.state.State == "connected"
	e.mu.RUnlock()
	if session == nil || !connected {
		return application.ErrProtocolUnavailable
	}
	info, err := m.queryInfo(ctx, e, session, a.Address)
	if err != nil {
		return err
	}
	read := m.bookmarkReader(ctx, e, session, &info)
	payload, err := prepareRoomBookmark(info, read, room.String(), intent.Nickname, intent.Active)
	if err != nil || payload == "" {
		return err
	}
	_, err = m.bookmarkIQ(ctx, e, session, stanza.SetIQ, payload, admit)
	return err
}

// Older servers can advertise private XML storage only on the domain.
func (m *Manager) bookmarkReader(ctx context.Context, e *entry, session *mx.Session, accountInfo *disco.Info) func(string) (string, error) {
	return func(query string) (string, error) {
		response, err := m.bookmarkIQ(ctx, e, session, stanza.GetIQ, query, nil)
		if !errors.Is(err, errIQServiceUnavailable) {
			return response, err
		}
		if accountInfo == nil {
			info, err := m.queryInfo(ctx, e, session, e.account.Address)
			if err != nil {
				return "", err
			}
			accountInfo = &info
		}
		return "", bookmarkServiceError(query, *accountInfo, func() (disco.Info, error) {
			account, err := jid.Parse(e.account.Address)
			if err != nil {
				return disco.Info{}, err
			}
			return m.queryInfo(ctx, e, session, account.Domain().String())
		})
	}
}

func (m *Manager) bookmarkIQ(ctx context.Context, e *entry, session *mx.Session, kind stanza.IQType, payload string, admit func(context.Context) (bool, error)) (string, error) {
	release, err := m.acquireArchive(ctx, e.account.Address, archiveMaintenance)
	if err != nil {
		return "", err
	}
	defer release()
	if kind == stanza.SetIQ {
		current, err := admit(ctx)
		if err != nil || !current {
			return "", err
		}
	}
	return exchangeArchiveIQ(ctx, e, session, e.account.Address, kind, bookmarkWire(payload), encodeBookmarkReply)
}

// A service-unavailable response can also indicate a temporary outage. Only
// treat a non-wait response as absent when discovery agrees. Private XML
// storage can be advertised on the server while PEP belongs to the account.
func bookmarkServiceError(query string, account disco.Info, server func() (disco.Info, error)) error {
	if query == legacyPrivateQuery {
		for _, f := range account.Features {
			if f.Var == "jabber:iq:private" {
				return errIQServiceUnavailable
			}
		}
		info, err := server()
		if err != nil {
			return err
		}
		for _, f := range info.Features {
			if f.Var == "jabber:iq:private" {
				return errIQServiceUnavailable
			}
		}
	} else {
		for _, identity := range account.Identity {
			if identity.Category == "pubsub" && identity.Type == "pep" {
				return errIQServiceUnavailable
			}
		}
		for _, f := range account.Features {
			if strings.HasPrefix(f.Var, pubsubNamespace) {
				return errIQServiceUnavailable
			}
		}
	}
	return errIQUnsupported
}

const modernItems = `<pubsub xmlns="http://jabber.org/protocol/pubsub"><items node="urn:xmpp:bookmarks:1"`
const legacyPrivateQuery = `<query xmlns="jabber:iq:private"><storage xmlns="storage:bookmarks"/></query>`
const legacyPEPQuery = `<pubsub xmlns="http://jabber.org/protocol/pubsub"><items node="storage:bookmarks"><item id="current"/></items></pubsub>`

func prepareRoomBookmark(info disco.Info, read func(string) (string, error), address, nickname string, active bool) (string, error) {
	features := map[string]bool{}
	for _, f := range info.Features {
		features[f.Var] = true
	}
	response, err := read(modernItems + `><item id="` + escaped(address) + `"/></items></pubsub>`)
	missing, unsupported := errors.Is(err, errArchiveCursor), errors.Is(err, errIQUnsupported)
	if err != nil && !missing && !unsupported {
		return "", err
	}
	response = strings.TrimSpace(response)
	if err == nil && response == "" {
		return "", errArchive
	}
	if missing && (!features[bookmarkNode+"#compat"] || !features[bookmarkNode+"#compat-pep"]) {
		// Distinguish a missing item from a missing node without downloading every private bookmark.
		list, listErr := read(modernItems + ` max_items="1"/></pubsub>`)
		missing = errors.Is(listErr, errArchiveCursor)
		if listErr == nil {
			if _, err := parseModernSavedRooms(list); err != nil {
				return "", err
			}
		} else if !missing {
			return "", listErr
		}
	}
	// The first native item would hide non-unified lists from modern-first clients.
	if missing || unsupported {
		legacy, err := checkLegacyBookmarks(read, features, address, active)
		if legacy || err != nil {
			return "", err
		}
	}
	payload, err := bookmarkPayload(response, address, nickname, active)
	if err != nil || payload == "" {
		return "", err
	}
	if unsupported || !features[pubsubNamespace+"#publish-options"] {
		return "", application.ErrProtocolUnavailable
	}
	return payload, nil
}

func checkLegacyBookmarks(read func(string) (string, error), features map[string]bool, address string, active bool) (bool, error) {
	anyRooms := false
	for _, store := range []struct{ compat, query string }{{"#compat", legacyPrivateQuery}, {"#compat-pep", legacyPEPQuery}} {
		if features[bookmarkNode+store.compat] {
			continue
		}
		body, err := read(store.query)
		if errors.Is(err, errArchiveCursor) || errors.Is(err, errIQUnsupported) {
			continue
		}
		if err != nil {
			return false, err
		}
		rooms, err := parseLegacySavedRooms(body, store.query)
		if err != nil {
			return false, err
		}
		if len(rooms) == 0 {
			continue
		}
		anyRooms = true
		found := false
		for _, r := range rooms {
			j, err := jid.Parse(r.Address)
			if err != nil || j.Bare().String() != address {
				continue
			}
			found = true
			if r.AutoJoin != active {
				return true, application.ErrProtocolUnavailable
			}
		}
		if active && !found {
			return true, application.ErrProtocolUnavailable
		}
	}
	return anyRooms, nil
}
