package xmpp

import (
	"encoding/xml"
	"errors"
	"io"
	"maps"
	"slices"
	"strconv"
	"strings"

	"mellium.im/xmlstream"
)

const pubsubNamespace = "http://jabber.org/protocol/pubsub"
const xmlNamespace = "http://www.w3.org/XML/1998/namespace"

type bookmarkBindings map[string]string

func (ns bookmarkBindings) qualify(name xml.Name, element bool) (xml.Name, bool) {
	if name.Space == "" || (element && name.Space == ns[""]) {
		return xml.Name{Local: name.Local}, true
	}
	if name.Space == xmlNamespace {
		return xml.Name{Local: "xml:" + name.Local}, true
	}
	for prefix, uri := range ns {
		if prefix != "" && uri == name.Space {
			return xml.Name{Local: prefix + ":" + name.Local}, true
		}
	}
	return xml.Name{}, false
}

// lexicalStart supplies literal qualified names to encoding/xml. Its encoder
// otherwise invents prefixes and discards bindings used in extension values.
func (ns bookmarkBindings) lexicalStart(start xml.StartElement, detached bool) (xml.StartElement, bookmarkBindings) {
	local := ns
	var declarations, attrs []xml.Attr
	bind := func(prefix, uri string) {
		if len(declarations) == 0 {
			local = maps.Clone(ns)
			if local == nil {
				local = make(bookmarkBindings)
			}
		}
		local[prefix] = uri
		name := "xmlns"
		if prefix != "" {
			name += ":" + prefix
		}
		declarations = append(declarations, xml.Attr{Name: xml.Name{Local: name}, Value: uri})
	}
	for _, a := range start.Attr {
		switch {
		case a.Name.Space == "xmlns":
			bind(a.Name.Local, a.Value)
		case a.Name == (xml.Name{Local: "xmlns"}):
			bind("", a.Value)
		default:
			attrs = append(attrs, a)
		}
	}
	qualify := func(n xml.Name, element bool) xml.Name {
		if q, ok := local.qualify(n, element); ok {
			return q
		}
		// Mellium can supply expanded names whose binding was on the enclosing
		// stream. Add a fresh prefix without changing any extension's bindings.
		for i := 0; ; i++ {
			prefix := "ns" + strconv.Itoa(i)
			if _, used := local[prefix]; !used {
				bind(prefix, n.Space)
				return xml.Name{Local: prefix + ":" + n.Local}
			}
		}
	}
	start.Name = qualify(start.Name, true)
	for i := range attrs {
		attrs[i].Name = qualify(attrs[i].Name, false)
	}
	if detached {
		declarations = declarations[:0]
		if _, ok := local[""]; !ok {
			declarations = append(declarations, xml.Attr{Name: xml.Name{Local: "xmlns"}})
		}
		for _, p := range slices.Sorted(maps.Keys(local)) {
			key := "xmlns"
			if p != "" {
				key += ":" + p
			}
			declarations = append(declarations, xml.Attr{Name: xml.Name{Local: key}, Value: local[p]})
		}
	}
	start.Attr = append(declarations, attrs...)
	return start, local
}

// The public payload and conference are extracted from their enclosing
// elements. Carry their inherited namespaces, including QName-valued data.
func encodeBookmarkReply(r xml.TokenReader) (string, error) {
	type frame struct {
		ns  bookmarkBindings
		end xml.EndElement
	}
	frames := []frame{{}}
	var b strings.Builder
	enc := xml.NewEncoder(&b)
	for {
		token, err := r.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return "", err
		}
		switch v := token.(type) {
		case xml.StartElement:
			if len(frames) > 64 || len(v.Attr) > 512 {
				return "", errArchive
			}
			detach := len(frames) == 2 || (len(frames) == 5 && v.Name == (xml.Name{Space: bookmarkNode, Local: "conference"}))
			start, ns := frames[len(frames)-1].ns.lexicalStart(v, detach)
			if len(ns) > 256 {
				return "", errArchive
			}
			frames = append(frames, frame{ns: ns, end: start.End()})
			token = start
		case xml.EndElement:
			if len(frames) <= 1 {
				return "", errArchive
			}
			token = frames[len(frames)-1].end
			frames = frames[:len(frames)-1]
		}
		if err = enc.EncodeToken(token); err != nil {
			return "", err
		}
		if b.Len() > 4<<20 {
			return "", errArchive
		}
	}
	if err := enc.Close(); err != nil {
		return "", err
	}
	return b.String(), nil
}

// The XML was already parsed and validated. Preserve its original lexical
// names as Mellium writes the stanza through its own xml.Encoder.
func bookmarkWire(payload string) xml.TokenReader {
	dec := xml.NewDecoder(strings.NewReader(payload))
	lexical := func(n xml.Name) xml.Name {
		if n.Space != "" {
			return xml.Name{Local: n.Space + ":" + n.Local}
		}
		return n
	}
	return xmlstream.ReaderFunc(func() (xml.Token, error) {
		token, err := dec.RawToken()
		switch t := token.(type) {
		case xml.StartElement:
			t.Name = lexical(t.Name)
			for i := range t.Attr {
				t.Attr[i].Name = lexical(t.Attr[i].Name)
			}
			token = t
		case xml.EndElement:
			t.Name = lexical(t.Name)
			token = t
		}
		return token, err
	})
}
