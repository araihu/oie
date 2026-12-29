package application

import (
	"context"
	"errors"
	"net/url"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/araihu/oie/internal/domain"
)

// PreviewSource carries the retained message identity and visible text used to find URLs.
type PreviewSource struct {
	ID, AccountID, ConversationID domain.ID
	Text                          string
	AudioURLs                     []string
	FileReferences                []domain.SharedReference
}

func previewSource(m domain.Message) PreviewSource {
	return PreviewSource{ID: m.ID, AccountID: m.AccountID, ConversationID: m.ConversationID, Text: domain.DisplayBody(m), AudioURLs: m.AudioURLs, FileReferences: m.FileReferences}
}

// PreviewRepository owns derived cache records and reads their message sources.
type PreviewRepository interface {
	PreviewSources(context.Context, domain.ID, []domain.ID) ([]PreviewSource, error)
	Preview(context.Context, domain.ID) (domain.MessagePreview, error)
	EnsurePreview(context.Context, domain.MessagePreview) (domain.MessagePreview, error)
	SavePreview(context.Context, domain.MessagePreview, domain.ID) error
	PreviewJobs(context.Context, time.Time, int) ([]domain.MessagePreview, error)
	InterruptedPreviewJobs(context.Context, int) ([]domain.MessagePreview, error)
	SaveMediaFile(context.Context, domain.MediaFile, time.Time) error
	MediaFile(context.Context, string) (domain.MediaFile, error)
}
type PreviewMetadata struct {
	Title, Description, SiteName string
	Image, Favicon               []byte
	IsImage                      bool
}
type PreviewFetcher interface {
	Link(context.Context, string) (PreviewMetadata, error)
	Image(context.Context, string) ([]byte, error)
}
type PreviewCacheInvalidator interface {
	InvalidateLink(string)
}

type MediaFiles interface {
	Put(context.Context, []byte, bool) (domain.MediaFile, error)
	Thumbnail(context.Context, []byte) (domain.MediaFile, error)
	Read(context.Context, domain.MediaFile) ([]byte, error)
}
type PreviewFailure struct{ Code string }

func (f PreviewFailure) Error() string { return f.Code }
func (e *Engine) SetPreviewServices(fetcher PreviewFetcher, files MediaFiles) {
	e.previewFetcher = fetcher
	e.mediaFiles = files
}

// DraftLinkPreview shares the transient URL cache with retained previews.
// Drafts do not create message, preview or media-file records.
func (e *Engine) DraftLinkPreview(ctx context.Context, address string) (PreviewMetadata, error) {
	if address == "" || len(address) > 4096 || strings.ContainsFunc(address, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsControl(r)
	}) {
		return PreviewMetadata{}, ErrInvalid
	}
	u, err := url.Parse(address)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Hostname() == "" || u.User != nil {
		return PreviewMetadata{}, ErrInvalid
	}
	if e.OMEMOProfileActive() || e.previewFetcher == nil {
		return PreviewMetadata{}, ErrProtocolUnavailable
	}
	if knownNonPreviewFile(address) {
		return PreviewMetadata{}, nil
	}
	select {
	case e.draftPreviewSlots <- struct{}{}:
		defer func() { <-e.draftPreviewSlots }()
	default:
		return PreviewMetadata{}, MediaFailure{Code: "media_busy"}
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	// Fragments never affect the remote representation or its cache identity.
	u.Fragment, u.RawFragment = "", ""
	metadata, err := e.previewFetcher.Link(ctx, u.String())
	if err != nil || metadata.IsImage {
		return PreviewMetadata{}, nil
	}
	return metadata, nil
}
func (e *Engine) previewRepo() (PreviewRepository, error) {
	r, ok := e.repo.(PreviewRepository)
	if !ok {
		return nil, ErrProtocolUnavailable
	}
	return r, nil
}

const previewRendererVersion = 3

var messageURLs = regexp.MustCompile(`https?://[^\s<>"\x00-\x1f]+`)

func previewURLs(text string) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, candidate := range messageURLs.FindAllString(text, 12) {
		candidate = strings.TrimRight(candidate, ".,;!)]}")
		if len(candidate) > 4096 || seen[candidate] {
			continue
		}
		u, err := url.Parse(candidate)
		if err != nil || u.Hostname() == "" || u.User != nil {
			continue
		}
		seen[candidate] = true
		out = append(out, candidate)
		if len(out) == 3 {
			break
		}
	}
	return out
}
func (e *Engine) ConversationPreviews(ctx context.Context, conversation domain.ID, ids []domain.ID) ([]domain.MessagePreview, error) {
	c, err := e.Conversation(ctx, conversation)
	if err != nil {
		return nil, err
	}
	if c.Request != "" {
		return []domain.MessagePreview{}, nil
	}
	r, err := e.previewRepo()
	if err != nil {
		return nil, err
	}
	if len(ids) > 100 {
		return nil, ErrInvalid
	}
	var sources []PreviewSource
	if len(ids) == 0 {
		messages, err := e.Messages(ctx, c.ID, "", 50)
		if err != nil {
			return nil, err
		}
		sources = make([]PreviewSource, 0, len(messages))
		for _, m := range messages {
			sources = append(sources, previewSource(m))
		}
	} else {
		seen := make(map[domain.ID]bool, len(ids))
		unique := make([]domain.ID, 0, len(ids))
		for _, id := range ids {
			if !validID(id) {
				return nil, ErrInvalid
			}
			if !seen[id] {
				seen[id] = true
				unique = append(unique, id)
			}
		}
		sources, err = r.PreviewSources(ctx, c.ID, unique)
		if err != nil {
			return nil, err
		}
	}
	out := []domain.MessagePreview{}
	for _, source := range sources {
		addresses := previewURLs(source.Text)
		files := make(map[string]domain.SharedReference, len(source.FileReferences))
		for _, file := range source.FileReferences {
			files[file.URL] = file
			if file.Kind == "image" && !slices.Contains(addresses, file.URL) {
				addresses = append(addresses, file.URL)
			}
		}
		if sticker, ok := domain.StickerFile(source.FileReferences); ok {
			addresses = []string{sticker.URL}
		}
		for _, address := range addresses {
			file := files[address]
			if (file.Kind != "" && file.Kind != "image") || slices.Contains(source.AudioURLs, address) ||
				(file.Kind == "" && knownNonPreviewFile(address)) {
				continue
			}
			p, err := e.ensureMessagePreview(ctx, r, source, address, file)
			if err != nil {
				return nil, err
			}
			out = append(out, p)
		}
	}
	e.wakePreviews()
	return out, nil
}
func knownNonPreviewFile(address string) bool {
	for _, ref := range SharedReferences(address) {
		if ref.Kind == "video" || ref.Kind == "audio" || ref.Kind == "document" {
			return true
		}
	}
	return false
}
func (e *Engine) ensureMessagePreview(ctx context.Context, r PreviewRepository, source PreviewSource, address string, file domain.SharedReference) (domain.MessagePreview, error) {
	id, err := e.newID()
	if err != nil {
		return domain.MessagePreview{}, err
	}
	rev, err := e.newID()
	if err != nil {
		return domain.MessagePreview{}, err
	}
	p := domain.MessagePreview{ID: id, RevisionID: rev, AccountID: source.AccountID, ConversationID: source.ConversationID, MessageID: source.ID, URL: address, PreviewVersion: previewRendererVersion, Kind: "link", State: "queued", DownloadState: "not_downloaded", UpdatedAt: e.now().UTC()}
	u, _ := url.Parse(address)
	ext := strings.ToLower(path.Ext(u.Path))
	if file.Kind == "image" || ext == ".png" || ext == ".jpg" || ext == ".jpeg" || ext == ".gif" {
		p.Kind = "image"
		p.State = "ready"
		p.Title = path.Base(u.Path)
		if file.FileName != "" {
			p.Title = file.FileName
		}
		if title := []rune(p.Title); len(title) > 300 {
			p.Title = string(title[:300])
		}
		p.SiteName = u.Hostname()
	}
	p, err = r.EnsurePreview(ctx, p)
	if err != nil {
		return domain.MessagePreview{}, err
	}
	if p.PreviewVersion < previewRendererVersion && (p.ImageHash != "" || p.Kind == "link") {
		old := p.RevisionID
		p.RevisionID, err = e.newID()
		if err != nil {
			return domain.MessagePreview{}, err
		}
		p.PreviewVersion = previewRendererVersion
		p.State = "queued"
		p.UpdatedAt = e.now().UTC()
		err = r.SavePreview(ctx, p, old)
		if errors.Is(err, ErrStateConflict) {
			p, err = r.Preview(ctx, p.ID)
		}
		if err != nil {
			return domain.MessagePreview{}, err
		}
	}

	return p, nil
}
func (e *Engine) Preview(ctx context.Context, id domain.ID) (domain.MessagePreview, error) {
	if !validID(id) {
		return domain.MessagePreview{}, ErrInvalid
	}
	r, err := e.previewRepo()
	if err != nil {
		return domain.MessagePreview{}, err
	}
	return r.Preview(ctx, id)
}

// RefreshPreview queues fresh metadata without mutating source text or fetching
// an original. A persisted flag coalesces retries and survives engine restart.
func (e *Engine) RefreshPreview(ctx context.Context, id domain.ID) (domain.MessagePreview, error) {
	if _, ok := e.previewFetcher.(PreviewCacheInvalidator); !ok || e.OMEMOProfileActive() || e.mediaFiles == nil {
		return domain.MessagePreview{}, ErrProtocolUnavailable
	}
	r, err := e.previewRepo()
	if err != nil {
		return domain.MessagePreview{}, err
	}
	for attempt := 0; attempt < 3; attempt++ {
		p, err := e.Preview(ctx, id)
		if err != nil {
			return p, err
		}
		if p.Kind != "link" {
			return p, ErrInvalid
		}
		m, err := e.Message(ctx, p.MessageID)
		if err != nil {
			return p, err
		}
		current := false
		for _, ref := range SharedReferences(domain.DisplayBody(m)) {
			if ref.URL == p.URL && ref.Kind == "link" {
				current = true
				break
			}
		}
		if !current || m.AccountID != p.AccountID || m.ConversationID != p.ConversationID {
			return p, ErrNotFound
		}
		if p.RefreshRequested && p.State == "queued" {
			return p, nil
		}
		old := p.RevisionID
		p.RevisionID, err = e.newID()
		if err != nil {
			return p, err
		}
		p.State = "queued"
		p.RefreshRequested = true
		p.LastErrorCode = ""
		p.UpdatedAt = e.now().UTC()
		if err = r.SavePreview(ctx, p, old); errors.Is(err, ErrStateConflict) {
			continue
		} else if err != nil {
			return p, err
		}
		e.previewFetcher.(PreviewCacheInvalidator).InvalidateLink(p.URL)
		e.wakePreviews()
		return p, nil
	}
	return domain.MessagePreview{}, ErrStateConflict
}

func (e *Engine) DownloadPreview(ctx context.Context, id domain.ID) (domain.MessagePreview, error) {
	return e.DownloadPreviewForDevice(ctx, id, "")
}

func (e *Engine) DownloadPreviewForDevice(ctx context.Context, id, device domain.ID) (domain.MessagePreview, error) {
	if device != "" && !validID(device) {
		return domain.MessagePreview{}, ErrInvalid
	}
	e.downloadMu.Lock()
	defer e.downloadMu.Unlock()
	r, err := e.previewRepo()
	if err != nil {
		return domain.MessagePreview{}, err
	}
	if e.OMEMOProfileActive() || e.previewFetcher == nil || e.mediaFiles == nil {
		return domain.MessagePreview{}, ErrProtocolUnavailable
	}
	for i := 0; i < 5; i++ {
		p, err := e.Preview(ctx, id)
		if err != nil {
			return p, err
		}
		if p.Kind != "image" {
			return p, ErrInvalid
		}
		if repo, ok := e.repo.(DownloadRepository); ok {
			download := domain.Download{DeviceID: device, SourceID: p.ID, Kind: "image", DownloadedAt: e.now().UTC()}
			if p.DownloadState == "ready" {
				download.Hash, download.MimeType, download.Size = p.FileHash, p.FileMimeType, p.FileSize
				download.VerifiedAlgorithm = p.VerifiedAlgorithm
			}
			if err := repo.SaveDownload(ctx, download); err != nil {
				return p, err
			}
		} else if device != "" {
			return p, ErrProtocolUnavailable
		}
		if p.DownloadState == "ready" || p.DownloadState == "queued" || p.DownloadState == "downloading" {
			return p, nil
		}
		old := p.RevisionID
		p.RevisionID, err = e.newID()
		if err != nil {
			return p, err
		}
		p.DownloadState = "queued"
		p.LastErrorCode = ""
		p.UpdatedAt = e.now().UTC()
		err = r.SavePreview(ctx, p, old)
		if errors.Is(err, ErrStateConflict) {
			continue
		}
		if err != nil {
			return p, err
		}
		e.wakePreviews()
		return p, nil
	}
	return domain.MessagePreview{}, ErrStateConflict
}
func (e *Engine) MediaImage(ctx context.Context, hash string) ([]byte, domain.MediaFile, error) {
	if !ValidImageHash(hash) {
		return nil, domain.MediaFile{}, ErrInvalid
	}
	r, err := e.previewRepo()
	if err != nil {
		return nil, domain.MediaFile{}, err
	}
	file, err := r.MediaFile(ctx, hash)
	if err != nil {
		return nil, file, err
	}
	if e.mediaFiles == nil {
		return nil, file, ErrNotFound
	}
	data, err := e.mediaFiles.Read(ctx, file)
	return data, file, err
}
func (e *Engine) wakePreviews() {
	select {
	case e.previewWork <- struct{}{}:
	default:
	}
}
func previewFailureCode(err error) string {
	var f PreviewFailure
	if errors.As(err, &f) {
		switch f.Code {
		case "blocked", "not_found", "too_large", "unsupported", "fetch_failed", "integrity_mismatch":
			return f.Code
		}
	}
	return "fetch_failed"
}
func (e *Engine) runPreviews(ctx context.Context) error {
	r, err := e.previewRepo()
	if err != nil {
		return err
	}
	// A partial original is never served. Restart retries the same source reference.
	for {
		rows, err := r.InterruptedPreviewJobs(ctx, 100)
		if err != nil {
			return err
		}
		if len(rows) == 0 {
			break
		}
		for _, p := range rows {
			old := p.RevisionID
			p.RevisionID, err = e.newID()
			if err != nil {
				return err
			}
			p.DownloadState = "queued"
			p.UpdatedAt = e.now().UTC()
			if err = r.SavePreview(ctx, p, old); err != nil && !errors.Is(err, ErrStateConflict) {
				return err
			}
		}
	}
	ticker := time.NewTicker(time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		jobs, err := r.PreviewJobs(ctx, e.now().UTC().Add(-30*time.Minute), 1)
		if err != nil {
			return err
		}
		if e.OMEMOProfileActive() {
			<-ctx.Done()
			return nil
		}
		if len(jobs) > 0 {
			if err = e.processPreview(ctx, r, jobs[0]); err != nil && !errors.Is(err, ErrStateConflict) {
				if ctx.Err() != nil {
					return nil
				}
				return err
			}
			timer := time.NewTimer(300 * time.Millisecond)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil
			case <-timer.C:
			}
			continue
		}
		select {
		case <-ctx.Done():
			return nil
		case <-e.previewWork:
		case <-ticker.C:
		}
	}
	return nil
}
func (e *Engine) processPreview(ctx context.Context, r PreviewRepository, p domain.MessagePreview) error {
	if p.Kind == "video" {
		return e.processVideoThumbnail(ctx, r, p)
	}
	if p.Kind != "image" && knownNonPreviewFile(p.URL) {
		old := p.RevisionID
		var err error
		p.RevisionID, err = e.newID()
		if err != nil {
			return err
		}
		p.State = "unavailable"
		p.LastErrorCode = "unsupported"
		p.PreviewVersion = previewRendererVersion
		if p.DownloadState == "queued" || p.DownloadState == "downloading" {
			p.DownloadState = "failed"
		}
		p.UpdatedAt = e.now().UTC()
		return r.SavePreview(ctx, p, old)
	}
	original := p.DownloadState == "queued"
	old := p.RevisionID
	if original {
		var err error
		p.RevisionID, err = e.newID()
		if err != nil {
			return err
		}
		p.DownloadState = "downloading"
		p.UpdatedAt = e.now().UTC()
		if err = r.SavePreview(ctx, p, old); err != nil {
			return err
		}
		old = p.RevisionID
	}
	var fetchErr error
	var image, favicon []byte
	if original {
		image, fetchErr = e.previewFetcher.Image(ctx, p.URL)
		e.downloadMu.Lock()
		defer e.downloadMu.Unlock()
		current, err := r.Preview(ctx, p.ID)
		if errors.Is(err, ErrNotFound) || err == nil && current.RevisionID != old {
			return ErrStateConflict
		}
		if err != nil {
			return err
		}
		source, err := e.Message(ctx, p.MessageID)
		if errors.Is(err, ErrNotFound) {
			return ErrStateConflict
		}
		if err != nil {
			return err
		}
		digests := fileDigests(source, p.URL)
		p.VerifiedAlgorithm = ""
		if fetchErr == nil && len(digests) > 0 {
			hashes := newDownloadHashes()
			_, _ = hashes.Write(image)
			p.VerifiedAlgorithm, fetchErr = hashes.verify(digests)
			if fetchErr != nil {
				fetchErr = PreviewFailure{Code: "integrity_mismatch"}
			}
		}
		if fetchErr == nil {
			var file domain.MediaFile
			file, fetchErr = e.mediaFiles.Put(ctx, image, true)
			if fetchErr == nil {
				fetchErr = r.SaveMediaFile(ctx, file, e.now().UTC())
				if fetchErr == nil {
					p.FileHash = file.Hash
					p.FileMimeType = file.MimeType
					p.FileSize = file.Size
					p.DownloadState = "ready"
				}
			}
		}
	} else if p.Kind == "image" && p.DownloadState == "ready" && p.FileHash != "" {
		var file domain.MediaFile
		file, fetchErr = r.MediaFile(ctx, p.FileHash)
		if fetchErr == nil {
			image, fetchErr = e.mediaFiles.Read(ctx, file)
		}
		p.State = "ready"
	} else {
		var metadata PreviewMetadata
		if p.RefreshRequested {
			if invalidator, ok := e.previewFetcher.(PreviewCacheInvalidator); ok {
				invalidator.InvalidateLink(p.URL)
			} else {
				fetchErr = ErrProtocolUnavailable
			}
		}
		if fetchErr == nil {
			metadata, fetchErr = e.previewFetcher.Link(ctx, p.URL)
		}
		if fetchErr == nil {
			p.Title = metadata.Title
			p.Description = metadata.Description
			p.SiteName = metadata.SiteName
			p.State = "ready"
			image = metadata.Image
			favicon = metadata.Favicon
			p.ImageHash = ""
			p.FaviconHash = ""
			if metadata.IsImage {
				p.Kind = "image"
			}
		}
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if !original {
		e.downloadMu.Lock()
		defer e.downloadMu.Unlock()
	}
	if fetchErr == nil && len(image) > 0 {
		thumb, err := e.mediaFiles.Thumbnail(ctx, image)
		if err == nil {
			err = r.SaveMediaFile(ctx, thumb, e.now().UTC())
			if err != nil {
				return err
			}
			p.ImageHash = thumb.Hash
		} else if original {
			fetchErr = err
		}
	}
	if fetchErr == nil && len(favicon) > 0 {
		icon, iconErr := e.mediaFiles.Thumbnail(ctx, favicon)
		if iconErr == nil {
			if err := r.SaveMediaFile(ctx, icon, e.now().UTC()); err != nil {
				return err
			}
			p.FaviconHash = icon.Hash
		}
	}
	p.RefreshRequested = false
	if fetchErr != nil {
		p.LastErrorCode = previewFailureCode(fetchErr)
		if e.diagnostics != nil {
			e.diagnostics.ReportMediaFailure()
		}
		if original {
			p.DownloadState = "failed"
			p.FileHash, p.FileMimeType, p.VerifiedAlgorithm, p.FileSize = "", "", "", 0
		} else {
			p.State = "unavailable"
		}
	} else {
		p.LastErrorCode = ""
	}
	var err error
	p.PreviewVersion = previewRendererVersion
	p.RevisionID, err = e.newID()
	if err != nil {
		return err
	}
	p.UpdatedAt = e.now().UTC()
	if repo, ok := e.repo.(DownloadRepository); ok && original {
		return repo.SaveDownloadedPreview(ctx, p, old, p.UpdatedAt)
	}
	return r.SavePreview(ctx, p, old)
}

// Run joins independent outbox and cache workers under one lifecycle.
func (e *Engine) Run(ctx context.Context) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	done := make(chan error, 8)
	workers := 2
	if protocol, ok := e.protocols.(DisplayedMarkerProtocol); ok {
		if _, ok := e.repo.(displayedMarkerRepository); ok {
			workers++
			go func() { done <- e.runDisplayedMarkers(ctx, protocol) }()
		}
	}
	if repo, ok := e.repo.(retentionRepository); ok {
		workers++
		go func() { done <- e.runRetention(ctx, repo) }()
	}
	if _, ok := e.repo.(RoomIntentRepository); ok {
		if _, ok := e.protocols.(RoomProtocol); ok {
			workers++
			go func() { done <- e.runRooms(ctx) }()
		}
	}
	if repo, ok := e.repo.(roomBookmarkUpdates); ok {
		if publisher, ok := e.protocols.(roomBookmarkPublisher); ok {
			workers++
			go func() { done <- e.runRoomBookmarks(ctx, repo, publisher) }()
		}
	}
	go func() { done <- e.runOutbox(ctx) }()
	go func() { done <- e.runSharedContent(ctx) }()
	if e.previewFetcher != nil && e.mediaFiles != nil {
		workers++
		go func() { done <- e.runPreviews(ctx) }()
	}
	if repo, ok := e.repo.(DownloadRepository); ok && e.downloadFiles != nil {
		workers++
		go func() { done <- e.runDownloadRetention(ctx, repo) }()
	}
	var result error
	for i := 0; i < workers; i++ {
		err := <-done
		if err != nil && !errors.Is(err, context.Canceled) {
			result = errors.Join(result, err)
		}
		if i == 0 {
			cancel()
		}
	}
	return result
}
