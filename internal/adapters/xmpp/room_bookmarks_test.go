package xmpp

import (
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"maps"
	"mellium.im/xmlstream"
	"mellium.im/xmpp/disco"
	discoinfo "mellium.im/xmpp/disco/info"
	"slices"
	"strings"
	"testing"

	"github.com/araihu/oie/internal/application"
	"github.com/araihu/oie/internal/domain"
)

func TestSavedRoomAutojoinParsesBothBookmarkFormats(t *testing.T) {
	for _, value := range []string{"true", "1", "false", "0", "", "TRUE", "invalid"} {
		for _, modern := range []bool{true, false} {
			var rooms []savedRoom
			var err error
			if modern {
				payload := fmt.Sprintf(`<pubsub xmlns="http://jabber.org/protocol/pubsub"><items node="urn:xmpp:bookmarks:1"><item id="room@conference.example.test"><conference xmlns="urn:xmpp:bookmarks:1" name="Saved &amp; room" autojoin="%s"><nick>Other client nickname</nick></conference></item></items></pubsub>`, value)
				rooms, err = parseModernSavedRooms(payload)
			} else {
				payload := fmt.Sprintf(`<query xmlns="jabber:iq:private"><storage xmlns="storage:bookmarks"><conference jid="room@conference.example.test" name="Saved &amp; room" autojoin="%s"><nick>Other client nickname</nick></conference></storage></query>`, value)
				rooms, err = parseLegacySavedRooms(payload, legacyPrivateQuery)
			}
			if err != nil || len(rooms) != 1 || rooms[0].Address != "room@conference.example.test" || rooms[0].Title != "Saved & room" || rooms[0].AutoJoin != (value == "true" || value == "1") {
				t.Fatalf("modern=%v value=%q: %+v %v", modern, value, rooms, err)
			}
		}
	}
}

func TestAutojoinDoesNotAcceptAnotherPubsubNode(t *testing.T) {
	payload := `<pubsub xmlns="http://jabber.org/protocol/pubsub"><items node="other-node"><item id="room@conference.example.test"><conference xmlns="urn:xmpp:bookmarks:1" autojoin="true"/></item></items></pubsub>`
	if rooms, err := parseModernSavedRooms(payload); err == nil || len(rooms) != 0 {
		t.Fatal("non-bookmark pubsub item authorized a room join")
	}
}

type bookmarkHistoryHost struct {
	application.HistoryHost
	bookmark application.RoomBookmark
}

func (h *bookmarkHistoryHost) RestoreRoomBookmark(_ context.Context, bookmark application.RoomBookmark) error {
	h.bookmark = bookmark
	return nil
}

func TestBookmarkJoinNicknameUsesOwnAccountUser(t *testing.T) {
	host := &bookmarkHistoryHost{}
	account := domain.Account{ID: "019a5df0-0000-7000-8000-000000000001", Address: "guicastro@example.test/desktop"}
	room := savedRoom{Address: "room@conference.example.test", Title: "Saved room", AutoJoin: true}
	if err := restoreSavedRoom(t.Context(), host, account, room); err != nil {
		t.Fatal(err)
	}
	if host.bookmark.Nickname != "guicastro" || host.bookmark.AccountID != account.ID || host.bookmark.Address != room.Address || !host.bookmark.AutoJoin {
		t.Fatalf("bookmark lost account scope/default nickname: %+v", host.bookmark)
	}
	long := domain.Account{Address: strings.Repeat("a", 120) + "@example.test"}
	if len([]rune(defaultRoomNickname(long))) != 100 {
		t.Fatal("default nickname exceeds existing room nickname limit")
	}
}

func TestPublishRoomBookmarkPreservesPrivateConference(t *testing.T) {
	const address = "room@rooms.test"
	wrap := func(c string) string {
		return `<pubsub xmlns="http://jabber.org/protocol/pubsub"><items node="urn:xmpp:bookmarks:1"><item id="` + address + `">` + c + `</item></items></pubsub>`
	}
	current := wrap(`<conference xmlns="urn:xmpp:bookmarks:1" name="A &amp; B" xmlns:vendor="urn:vendor"><nick>Existing</nick><password>secret</password><extensions><state xmlns="urn:fixture" mode="keep"/><vendor:retained/></extensions></conference>`)
	payload, err := bookmarkPayload(current, address, "Other", true)
	if err != nil {
		t.Fatal(err)
	}
	for _, v := range []string{`id="room@rooms.test"`, `autojoin="true"`, `name="A &amp; B"`, `<nick>Existing</nick>`, `<password>secret</password>`, `xmlns="urn:fixture"`, `mode="keep"`, `xmlns:vendor="urn:vendor"`, `<vendor:retained/>`, `pubsub#access_model`, `<value>whitelist</value>`, `pubsub#persist_items`, `pubsub#max_items`} {
		if !strings.Contains(payload, v) {
			t.Fatalf("missing %q in %s", v, payload)
		}
	}
	existing := strings.Replace(current, `name="A &amp; B"`, `autojoin="1"`, 1)
	if got, err := bookmarkPayload(existing, address, "Other", true); err != nil || got != "" {
		t.Fatalf("unchanged bookmark: %q %v", got, err)
	}
	if got, err := bookmarkPayload(existing, address, "", false); err != nil || !strings.Contains(got, `autojoin="false"`) {
		t.Fatalf("leave: %q %v", got, err)
	}
	if got, err := bookmarkPayload("", address, "", false); err != nil || got != "" {
		t.Fatalf("missing bookmark on leave: %q %v", got, err)
	}
	if _, err := bookmarkPayload(current, "other@rooms.test", "", true); err == nil {
		t.Fatal("accepted another room's item")
	}
	if got, err := bookmarkPayload("", address, "A&B", true); err != nil || !strings.Contains(got, "<nick>A&amp;B</nick>") {
		t.Fatalf("new bookmark: %q %v", got, err)
	}
}

func TestBookmarkReplyPreservesInheritedBindingsOnWire(t *testing.T) {
	const address = "room@rooms.test"
	input := `<iq xmlns="jabber:client" xmlns:v="urn:fixture:vendor" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" type="result"><pubsub xmlns="http://jabber.org/protocol/pubsub"><items node="urn:xmpp:bookmarks:1"><item xmlns:b="urn:xmpp:bookmarks:1" id="room@rooms.test"><b:conference name="saved" xmlns="urn:original-default"><b:extensions><v:metadata xsi:type="v:State" v:flag="keep"><unqualified/></v:metadata></b:extensions></b:conference></item></items></pubsub></iq>`
	body, err := encodeBookmarkReply(xml.NewDecoder(strings.NewReader(input)))
	if err != nil {
		t.Fatal(err)
	}
	var iq struct {
		Inner string `xml:",innerxml"`
	}
	if err = xml.Unmarshal([]byte(body), &iq); err != nil {
		t.Fatal(err)
	}
	payload, err := bookmarkPayload(iq.Inner, address, "other", true)
	if err != nil {
		t.Fatal(err)
	}
	var wire strings.Builder
	enc := xml.NewEncoder(&wire)
	if _, err = xmlstream.Copy(enc, bookmarkWire(payload)); err != nil {
		t.Fatal(err)
	}
	if err = enc.Close(); err != nil {
		t.Fatal(err)
	}
	dec := xml.NewDecoder(strings.NewReader(wire.String()))
	scopes := []bookmarkBindings{{}}
	seen := false
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		switch x := tok.(type) {
		case xml.StartElement:
			scope := maps.Clone(scopes[len(scopes)-1])
			for _, a := range x.Attr {
				if a.Name == (xml.Name{Local: "xmlns"}) {
					scope[""] = a.Value
				}
				if a.Name.Space == "xmlns" {
					scope[a.Name.Local] = a.Value
				}
			}
			scopes = append(scopes, scope)
			if x.Name.Local == "metadata" {
				seen = true
				if x.Name.Space != "urn:fixture:vendor" || scope["v"] != "urn:fixture:vendor" || scope[""] != "urn:original-default" {
					t.Fatalf("lost extension scope: %v, %s", scope, wire.String())
				}
				if !slices.Contains(x.Attr, xml.Attr{Name: xml.Name{Space: "http://www.w3.org/2001/XMLSchema-instance", Local: "type"}, Value: "v:State"}) || !slices.Contains(x.Attr, xml.Attr{Name: xml.Name{Space: "urn:fixture:vendor", Local: "flag"}, Value: "keep"}) {
					t.Fatal(x.Attr)
				}
			}
			if x.Name.Local == "unqualified" && x.Name.Space != "urn:original-default" {
				t.Fatal(x.Name)
			}
		case xml.EndElement:
			scopes = scopes[:len(scopes)-1]
		}
	}
	if !seen {
		t.Fatal("missing extension")
	}
}

func TestRoomBookmarkChecksUnadvertisedLegacyLists(t *testing.T) {
	info := disco.Info{Features: []discoinfo.Feature{{Var: pubsubNamespace + "#publish-options"}}}
	const address = "room@rooms.test"
	storage := `<storage xmlns="storage:bookmarks"><conference autojoin="true" jid="Room@Rooms.Test"/></storage>`
	for _, active := range []bool{true, false} {
		for _, store := range []string{legacyPrivateQuery, legacyPEPQuery} {
			read := func(query string) (string, error) {
				if query == store {
					if store == legacyPrivateQuery {
						return `<query xmlns="jabber:iq:private">` + storage + `</query>`, nil
					}
					return `<pubsub xmlns="http://jabber.org/protocol/pubsub"><items node="storage:bookmarks"><item id="current">` + storage + `</item></items></pubsub>`, nil
				}
				return "", archiveIQRejected{errArchiveCursor}
			}
			got, err := prepareRoomBookmark(info, read, address, "Nick", active)
			if active {
				if err != nil || got != "" {
					t.Fatalf("matching legacy autojoin: %q, %v", got, err)
				}
				if _, err := prepareRoomBookmark(info, read, "new@rooms.test", "Nick", active); !errors.Is(err, application.ErrProtocolUnavailable) {
					t.Fatalf("shadowed legacy list: %v", err)
				}
			} else if !errors.Is(err, application.ErrProtocolUnavailable) {
				t.Fatalf("legacy leave acknowledged for store %q: %v", store, err)
			}

		}
	}
}

func TestLegacyStoresMustAgreeBeforeAcknowledgingBookmark(t *testing.T) {
	const addr = "room@rooms.test"
	read := func(q string) (string, error) {
		switch q {
		case legacyPrivateQuery:
			return `<query xmlns="jabber:iq:private"><storage xmlns="storage:bookmarks"><conference jid="room@rooms.test" autojoin="true"/></storage></query>`, nil
		case legacyPEPQuery:
			return `<pubsub xmlns="http://jabber.org/protocol/pubsub"><items node="storage:bookmarks"><item id="current"><storage xmlns="storage:bookmarks"><conference jid="room@rooms.test" autojoin="false"/></storage></item></items></pubsub>`, nil
		default:
			return "", errIQUnsupported
		}
	}
	for _, active := range []bool{true, false} {
		if _, err := prepareRoomBookmark(disco.Info{}, read, addr, "Nick", active); !errors.Is(err, application.ErrProtocolUnavailable) {
			t.Fatalf("conflicting legacy preference acknowledged: %t %v", active, err)
		}
	}
}

func TestRoomBookmarkFailsClosedOnEmptyRead(t *testing.T) {
	read := func(string) (string, error) { return "", nil }
	if _, err := prepareRoomBookmark(disco.Info{}, read, "room@rooms.test", "Nick", true); !errors.Is(err, errArchive) {
		t.Fatal(err)
	}
}

func TestBookmarkAdsDistinguishUnavailableFromUnsupported(t *testing.T) {
	for _, tc := range []struct {
		features []discoinfo.Feature
		want     error
	}{{nil, errIQUnsupported}, {[]discoinfo.Feature{{Var: "jabber:iq:private"}}, errIQServiceUnavailable}} {
		err := bookmarkServiceError(legacyPrivateQuery, disco.Info{}, func() (disco.Info, error) { return disco.Info{Features: tc.features}, nil })
		if !errors.Is(err, tc.want) {
			t.Fatal(err)
		}
	}
	err := bookmarkServiceError(legacyPEPQuery, disco.Info{Features: []discoinfo.Feature{{Var: pubsubNamespace + "#publish-options"}}}, nil)
	if !errors.Is(err, errIQServiceUnavailable) {
		t.Fatal(err)
	}
}

func TestFreshProfileReadsPEPOnlyLegacyBookmark(t *testing.T) {
	const saved = "room@rooms.test"
	read := func(q string) (string, error) {
		switch q {
		case legacyPrivateQuery:
			return "", errIQUnsupported
		case legacyPEPQuery:
			return `<pubsub xmlns="http://jabber.org/protocol/pubsub"><items node="storage:bookmarks"><item id="current"><storage xmlns="storage:bookmarks"><conference jid="room@rooms.test" autojoin="true" name="Saved"/></storage></item></items></pubsub>`, nil
		default:
			return "", errArchiveCursor
		}
	}
	rooms, err := discoverSavedRooms(read)
	if err != nil || len(rooms) != 1 || rooms[0] != (savedRoom{Address: saved, Title: "Saved", AutoJoin: true}) {
		t.Fatalf("PEP-only bookmark: %+v, %v", rooms, err)
	}
	var queries int
	_, err = discoverSavedRooms(func(string) (string, error) { queries++; return "", errIQServiceUnavailable })
	if !errors.Is(err, errIQServiceUnavailable) || queries != 1 {
		t.Fatalf("uncertain modern read: calls=%d error=%v", queries, err)
	}
}
