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
		conf = &bookmarkConference{}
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
	conf.Attrs = slices.DeleteFunc(conf.Attrs, func(a xml.Attr) bool {
		return a.Name == (xml.Name{Local: "autojoin"}) || a.Name == (xml.Name{Local: "xmlns"})
	})
	// encoding/xml expands namespace declaration attributes when decoding.
	// Keep original prefix bindings for extension content embedded as raw XML.
	for i, attr := range conf.Attrs {
		if attr.Name.Space == "xmlns" {
			conf.Attrs[i].Name = xml.Name{Local: "xmlns:" + attr.Name.Local}
		}
	}
	conf.Attrs = append(conf.Attrs, xml.Attr{Name: xml.Name{Local: "autojoin"}, Value: strconv.FormatBool(active)})
	data, err := xml.Marshal(conf)
	if err != nil {
		return "", err
	}
	return `<pubsub xmlns="http://jabber.org/protocol/pubsub"><publish node="` + bookmarkNode + `"><item id="` + escaped(address) + `">` + string(data) + `</item></publish>` + bookmarkPublishOptions + `</pubsub>`, nil
}

func (m *Manager) SetRoomBookmarkAutojoin(ctx context.Context, a domain.Account, c domain.Conversation, intent domain.RoomSession) error {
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
	supported, legacyPrivate, unified := false, false, false
	for _, f := range info.Features {
		switch f.Var {
		case "http://jabber.org/protocol/pubsub#publish-options":
			supported = true
		case "jabber:iq:private":
			legacyPrivate = true
		case bookmarkNode + "#compat":
			unified = true
		}
	}
	if !supported {
		return application.ErrProtocolUnavailable
	}
	address := room.String()
	query := `<pubsub xmlns="http://jabber.org/protocol/pubsub"><items node="` + bookmarkNode + `"><item id="` + escaped(address) + `"/></items></pubsub>`
	response, err := m.readHistoryIQ(ctx, e, session, a.Address, stanza.GetIQ, query)
	if err != nil && !errors.Is(err, errArchiveCursor) {
		return err
	}
	// On a legacy-only account, creating the first modern node would hide
	// the old list from clients that prefer modern bookmarks.
	if intent.Active && errors.Is(err, errArchiveCursor) && legacyPrivate && !unified {
		_, listErr := m.readHistoryIQ(ctx, e, session, a.Address, stanza.GetIQ, `<pubsub xmlns="http://jabber.org/protocol/pubsub"><items node="`+bookmarkNode+`"/></pubsub>`)
		if errors.Is(listErr, errArchiveCursor) {
			legacy, readErr := m.readHistoryIQ(ctx, e, session, a.Address, stanza.GetIQ, `<query xmlns="jabber:iq:private"><storage xmlns="storage:bookmarks"/></query>`)
			if readErr != nil {
				return readErr
			}
			old, parseErr := parseLegacySavedRooms(legacy)
			if parseErr != nil {
				return parseErr
			}
			if len(old) > 0 {
				return application.ErrProtocolUnavailable
			}
		} else if listErr != nil {
			return listErr
		}
	}
	payload, err := bookmarkPayload(strings.TrimSpace(response), address, intent.Nickname, intent.Active)
	if err != nil || payload == "" {
		return err
	}
	_, err = m.readHistoryIQ(ctx, e, session, a.Address, stanza.SetIQ, payload)
	return err
}
