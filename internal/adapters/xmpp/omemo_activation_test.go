package xmpp

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"github.com/araihu/oie/internal/adapters/xmpp/omemo"
	"github.com/araihu/oie/internal/application"
	"github.com/araihu/oie/internal/domain"
)

func TestChatOMEMOFirstUseAndRestart(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "private"), 0700); err != nil {
		t.Fatal(err)
	}
	dir := omemo.ProfileDir(root)
	a := domain.Account{ID: "019a5df0-0000-7000-8000-000000000003", Address: "ana@example.test"}
	const peer = "bia@example.test"
	m := New("", nil)
	m.EnableChatOMEMO(dir, false)
	check := func(manager *Manager, address string, want bool) {
		t.Helper()
		state, err := manager.InspectOMEMO(t.Context(), a, address)
		if err != nil || state.Encrypted != want {
			t.Fatalf("%s encryption = %v, err = %v", address, state.Encrypted, err)
		}
	}
	check(m, peer, false)
	if err := m.DecideOMEMO(t.Context(), a, a.Address, application.OmemoDecision{Action: "encrypt"}); err == nil {
		t.Fatal("accepted self encryption")
	}
	if _, err := os.Stat(dir); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("read or invalid decision initialized profile: %v", err)
	}
	var jobs sync.WaitGroup
	for range 3 {
		jobs.Go(func() {
			if err := m.DecideOMEMO(t.Context(), a, peer, application.OmemoDecision{Action: "encrypt"}); err != nil {
				t.Error(err)
			}
		})
	}
	jobs.Wait()
	if !m.OMEMOProfileActive() {
		t.Fatal("profile protection missing")
	}
	owned, err := m.InspectOMEMO(t.Context(), a, a.Address)
	if err != nil || len(owned.Devices) != 1 {
		t.Fatalf("own identity: %+v, %v", owned, err)
	}
	perChat, err := omemo.ChatProfile(dir)
	if err != nil || !perChat {
		t.Fatal("missing persistent chat opt-in", err)
	}
	next := New("", nil)
	next.EnableChatOMEMO(dir, true)
	check(next, peer, true)
	check(next, "another@example.test", false)
	reopened, err := next.InspectOMEMO(t.Context(), a, a.Address)
	if err != nil || len(reopened.Devices) != 1 || reopened.Devices[0] != owned.Devices[0] {
		t.Fatal("identity changed after restart", err)
	}
	decision := application.OmemoDecision{Action: "verify", Device: 42, Fingerprint: owned.Devices[0].Fingerprint}
	if err := next.DecideOMEMO(t.Context(), a, peer, decision); !errors.Is(err, application.ErrStateConflict) {
		t.Fatal("accepted unobserved device", err)
	}
}
