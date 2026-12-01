package xmpp

import (
	"encoding/xml"

	"github.com/araihu/oie/internal/domain"
	"mellium.im/xmpp/jid"
)

func defaultRoomNickname(account domain.Account) string {
	address, err := jid.Parse(account.Address)
	if err != nil {
		return ""
	}
	nickname := []rune(address.Localpart())
	if len(nickname) > 100 {
		nickname = nickname[:100]
	}
	return string(nickname)
}

type legacyBookmarkRoom struct {
	JID      string `xml:"jid,attr"`
	Autojoin string `xml:"autojoin,attr"`
	Name     string `xml:"name,attr"`
}

func parseLegacySavedRooms(body, query string) ([]savedRoom, error) {
	type storage struct {
		Rooms []legacyBookmarkRoom `xml:"storage:bookmarks conference"`
	}
	var saved *storage
	if query == legacyPrivateQuery {
		var reply struct {
			XMLName xml.Name `xml:"jabber:iq:private query"`
			Storage *storage `xml:"storage:bookmarks storage"`
		}
		if err := xml.Unmarshal([]byte(body), &reply); err != nil {
			return nil, err
		}
		saved = reply.Storage
	} else {
		var reply struct {
			XMLName xml.Name `xml:"http://jabber.org/protocol/pubsub pubsub"`
			Items   struct {
				Node    string `xml:"node,attr"`
				Entries []struct {
					ID      string   `xml:"id,attr"`
					Storage *storage `xml:"storage:bookmarks storage"`
				} `xml:"http://jabber.org/protocol/pubsub item"`
			} `xml:"http://jabber.org/protocol/pubsub items"`
		}
		if err := xml.Unmarshal([]byte(body), &reply); err != nil {
			return nil, err
		}
		if reply.Items.Node != "storage:bookmarks" || len(reply.Items.Entries) > 1 {
			return nil, errArchive
		}
		if len(reply.Items.Entries) == 0 {
			return nil, nil
		}
		item := reply.Items.Entries[0]
		if item.ID != "current" {
			return nil, errArchive
		}
		saved = item.Storage
	}
	if saved == nil {
		return nil, errArchive
	}
	rooms := make([]savedRoom, 0, len(saved.Rooms))
	for _, r := range saved.Rooms {
		rooms = append(rooms, savedRoom{Address: r.JID, Title: r.Name, AutoJoin: bookmarkAutoJoin(r.Autojoin)})
	}
	return rooms, nil
}
