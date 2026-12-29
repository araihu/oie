package xmpp

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"time"

	"github.com/araihu/oie/internal/adapters/xmpp/omemo"
	"github.com/araihu/oie/internal/application"
	"github.com/araihu/oie/internal/domain"
)

// EnableChatOMEMO makes encryption available on demand for ordinary profiles.
func (m *Manager) EnableChatOMEMO(dir string, active bool) {
	m.omemoDir = dir
	m.omemoPerChat = true
	m.omemoActive.Store(active)
}
func (m *Manager) OMEMOProfileActive() bool { return m.omemoActive.Load() }
func (m *Manager) activateChat(a domain.Account, address string, room bool) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if err := omemo.InitializeChatProfile(m.omemoDir); err != nil {
		return err
	}
	m.omemoActive.Store(true)
	device, err := omemo.OpenForChat(filepath.Join(m.omemoDir, string(a.ID), "device.json"))
	if err != nil {
		return err
	}
	if room {
		err = m.saveRoomEncryption(device, roomOperationScope{a.ID, address}, true)
	} else {
		err = device.SetEncryption(address, true)
	}
	if err != nil {
		return err
	}
	if e := m.entries[a.ID]; e != nil && e.config.Enabled && e.omemoDevice == nil {
		m.replace(a, e.config)
	}
	return nil
}

func (m *Manager) OMEMOEnabled() bool { return m.omemoDir != "" }
func (m *Manager) accountDevice(id domain.ID) (*omemo.Device, error) {
	if !m.OMEMOEnabled() {
		return nil, application.ErrProtocolUnavailable
	}
	if m.omemoPerChat && !m.omemoActive.Load() {
		return nil, os.ErrNotExist
	}
	return omemo.Existing(filepath.Join(m.omemoDir, string(id), "device.json"))
}
func (m *Manager) DirectEncryption(a domain.Account, peer string) (string, error) {
	if !m.OMEMOEnabled() {
		return "", nil
	}
	d, err := m.accountDevice(a.ID)
	if errors.Is(err, os.ErrNotExist) {
		if m.omemoPerChat {
			return "plain", nil
		}
		return "omemo", nil
	}
	if err != nil {
		return "", err
	}
	encrypted, err := d.RequiresEncryption(peer)
	if err != nil {
		return "", err
	}
	if encrypted {
		return "omemo", nil
	}
	return "plain", nil
}
func (m *Manager) InspectOMEMO(ctx context.Context, a domain.Account, peer string) (application.OmemoDevices, error) {
	d, err := m.accountDevice(a.ID)
	if errors.Is(err, os.ErrNotExist) && m.omemoPerChat {
		return application.OmemoDevices{Address: peer}, nil
	}
	if err != nil {
		return application.OmemoDevices{}, application.ErrProtocolUnavailable
	}
	self, fp, err := d.LocalIdentity()
	if err != nil {
		return application.OmemoDevices{}, err
	}
	m.mu.RLock()
	e := m.entries[a.ID]
	m.mu.RUnlock()
	if e != nil {
		e.mu.RLock()
		session := e.session
		e.mu.RUnlock()
		if session != nil && e.omemoDevice != nil {
			var skip uint32
			if peer == a.Address {
				skip = self
			}
			refresh, cancel := context.WithTimeout(ctx, 2*time.Second)
			_, _ = observeDevices(refresh, e, session, peer, skip)
			cancel()
		}
	}
	values, encrypted, err := d.DevicesFor(peer)
	if err != nil {
		return application.OmemoDevices{}, err
	}
	out := application.OmemoDevices{Address: peer, Encrypted: encrypted}
	for _, v := range values {
		out.Devices = append(out.Devices, application.OmemoDevice{ID: v.ID, Fingerprint: v.Fingerprint, Active: v.Active, Verified: v.Verified})
	}
	if peer == a.Address {
		out.Devices = append(out.Devices, application.OmemoDevice{ID: self, Fingerprint: fp, Verified: true, Active: true, Own: true})
		slices.SortFunc(out.Devices, func(a, b application.OmemoDevice) int { return int(a.ID) - int(b.ID) })
	}
	return out, nil
}
func (m *Manager) DecideOMEMO(_ context.Context, a domain.Account, peer string, choice application.OmemoDecision) error {
	d, err := m.accountDevice(a.ID)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) && m.omemoPerChat && choice.Action == "encrypt" && peer != a.Address && choice.Device == 0 && choice.Fingerprint == "" {
			return m.activateChat(a, peer, false)
		}
		return application.ErrProtocolUnavailable
	}
	switch choice.Action {
	case "encrypt", "plaintext":
		if peer == a.Address || choice.Device != 0 || choice.Fingerprint != "" {
			return application.ErrInvalid
		}
		if err := d.SetEncryption(peer, choice.Action == "encrypt"); err != nil {
			return err
		}
		m.WakeRoomArchive(a.ID)
		return nil
	case "verify", "distrust":
		if choice.Device == 0 || len(choice.Fingerprint) != 64 {
			return application.ErrInvalid
		}
		err = d.ConfirmObserved(peer, choice.Device, choice.Fingerprint, choice.Action == "verify")
		if errors.Is(err, omemo.ErrChanged) {
			return application.ErrStateConflict
		}
		if err == nil && choice.Action == "verify" {
			m.mu.RLock()
			entry := m.entries[a.ID]
			m.mu.RUnlock()
			if entry != nil {
				entry.mu.RLock()
				wakeRoomArchiveLocked(entry)
				entry.mu.RUnlock()
			}
		}
		return err
	default:
		return application.ErrInvalid
	}
}
