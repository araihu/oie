// Package web is the Goshtoso BFF. Its only engine dependency is the generated HTTP client.
package web

import (
	"bytes"
	"context"
	"crypto/sha256"
	"embed"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/a-h/templ"
	"github.com/araihu/goshtoso/expressions"
	"github.com/araihu/oie/internal/adapters/browserpush"
	"github.com/araihu/oie/internal/adapters/cachehttp"
	"github.com/araihu/oie/internal/adapters/diagnostichttp"
	"github.com/araihu/oie/internal/adapters/hostauth"
	"github.com/araihu/oie/internal/adapters/httpapi/engineapi"
	"github.com/araihu/oie/internal/adapters/web/appicons"

	"golang.org/x/text/language"
)

//go:embed app.css
var stylesheet []byte

func versionedStylesheetURL(path string, content []byte) string {
	digest := sha256.Sum256(content)
	return fmt.Sprintf("%s?v=%x", path, digest[:8])
}

//go:embed appicons/sprite.svg
var appIconSprite []byte

//go:embed chat-pattern.svg
var chatPattern []byte

//go:embed actions.js
var actionsScript []byte

//go:embed typing.js
var typingScript []byte

//go:embed contacts.js
var contactsScript []byte

//go:embed conversation-preferences.js
var conversationPreferencesScript []byte

//go:embed stars.js
var starsScript []byte

//go:embed room-management.js
var roomManagementScript []byte

//go:embed room-entry.js
var roomEntryScript []byte

//go:embed formatting.js
var formattingScript []byte

//go:embed theme.js
var themeScript []byte

//go:embed presentation-time.js
var presentationTimeScript []byte

//go:embed locales/*.json
var localeFiles embed.FS

type Server struct {
	remoteNavigation    bool
	navigationSupported atomic.Bool
	pushAuth            *hostauth.Auth
	pushService         *browserpush.Service
	createHostedKey     func(*http.Request, string) (string, error)
	devBuildID          string
	engineEditors       []engineapi.RequestEditorFn
	client              *engineapi.ClientWithResponses
	archiveClient       *engineapi.ClientWithResponses
	streamClient        *engineapi.Client
	catalogs            map[string]copy
	engineMode          *engineMode
	diagnostics         *diagnosticsView
	engineUnavailable   bool
	fixedDownloadDevice string
}

func New(engineURL string, options ...Option) (*Server, error) {
	if !validEngineURL(engineURL) {
		return nil, &url.Error{Op: "configure engine", URL: "", Err: errInvalidURL{}}
	}
	catalogs, err := loadCatalogs()
	if err != nil {
		return nil, err
	}
	server := &Server{catalogs: catalogs}
	for _, option := range options {
		if option != nil {
			option(server)
		}
	}
	optionsFor := func(client *http.Client) []engineapi.ClientOption {
		if server.engineUnavailable {
			client.Transport = unavailableEngineTransport{}
		} else if server.diagnostics != nil {
			transport := client.Transport
			if transport == nil {
				transport = http.DefaultTransport
			}
			client.Transport = diagnostichttp.Transport(server.diagnostics.log, transport)
		}
		client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
		options := []engineapi.ClientOption{engineapi.WithHTTPClient(client)}
		for _, editor := range server.engineEditors {
			options = append(options, engineapi.WithRequestEditorFn(editor))
		}
		return options
	}
	client, err := engineapi.NewClientWithResponses(engineURL, optionsFor(&http.Client{Timeout: 5 * time.Second})...)
	if err != nil {
		return nil, err
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.DialContext = (&net.Dialer{Timeout: 5 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	transport.ResponseHeaderTimeout = 5 * time.Second
	transport.TLSHandshakeTimeout = 5 * time.Second
	streamClient, err := engineapi.NewClient(engineURL, optionsFor(&http.Client{Transport: transport})...)
	if err != nil {
		return nil, err
	}
	archiveTransport := transport.Clone()
	// Archive actions can wait for a provider page. The request context
	// bounds the wait without extending deadlines for ordinary local reads.
	archiveTransport.ResponseHeaderTimeout = 0
	archiveClient, err := engineapi.NewClientWithResponses(engineURL, optionsFor(&http.Client{Transport: archiveTransport})...)
	if err != nil {
		return nil, err
	}
	server.client, server.streamClient, server.archiveClient = client, streamClient, archiveClient
	return server, nil
}

// WithEngineRequestEditor configures the BFF's private engine transport. The
// editor applies to ordinary queries, live events and streaming media, and is
// never derived from a browser request or exposed in rendered content.
func WithEngineRequestEditor(editor engineapi.RequestEditorFn) Option {
	return func(s *Server) {
		if editor != nil {
			s.engineEditors = append(s.engineEditors, editor)
		}
	}
}

type errInvalidURL struct{}

func (errInvalidURL) Error() string {
	return "expected an HTTP(S) engine base URL without credentials, query, or fragment"
}

type messageView struct {
	engineapi.Message
	Presentation      string
	PresentationKnown bool
	VideosKnown       bool
	Formatted         templ.Component
	RoomInvitations   []string
	Attachment        *mediaView
}
type mediaView struct{ Kind, Title, Description, PreviewUrl string }
type connectionView struct {
	Known bool
	Value engineapi.Connection
}
type view struct {
	OmemoEnabled                bool
	OmemoError, OmemoReturnChat string
	OmemoFirstUse               bool
	BrowserPush                 bool
	OfflineHistory              bool
	OfflineEngineStatus         string
	HostedSignIn                bool
	RemoteSignInURL             string
	AccountAvatarBorders        map[string]string
	EngineMode                  *engineMode
	StarredContent              starredContent
	PreviewScope                string

	FavoritesPage                   *engineapi.StarredMessagePage
	FavoritesCursor, FavoritesQuery string
	FavoritesInvalid                bool

	SchedulePage          *engineapi.ScheduledMessagePage
	ScheduleEdit          *engineapi.Message
	ScheduleDestinations  []engineapi.ScheduledDestination
	ScheduleConversations []string
	ScheduleCursor        string
	ScheduleUnavailable   bool

	InboxPageCursor, InboxNext     string
	InboxOnly                      bool
	ReuseInbox                     bool
	ConversationFiltersSupported   bool
	navigationPage                 *engineapi.MessagePage
	PagePresentationSupported      bool
	UnreadTotalsSupported          bool
	ScheduledDestinationsSupported bool
	RefreshUnchanged               bool
	RefreshInbox                   bool
	RefreshRow                     string
	AppendAfter                    string
	AppendGrouped                  bool
	CachedInboxFirst               string
	Role                           engineapi.EngineRole
	CanResetData                   bool
	CompactSource                  bool
	LatestEditTarget               *engineapi.MessageEditTarget

	SenderInfo                                           *senderInfoView
	GlobalMessageSearch                                  bool
	RoomArchive                                          *engineapi.RoomArchive
	ConversationSearchOpen                               bool
	ConversationSearchQuery                              string
	ConversationFilters                                  conversationSearchFilters
	ConversationSearchRetracted                          bool
	ConversationSearchHistory                            bool
	ConversationSearchRevision                           string
	MessageSearch                                        messageSearchView
	NativeMessageSearch                                  bool
	PreferenceRecovery                                   bool
	DevBuildID                                           string
	RoomSession                                          *engineapi.RoomSession
	MessagingCapabilities                                *engineapi.Capabilities
	InfoView, InfoType, InfoCursor, InfoQuery, InfoFocus string
	Diagnostics, RemoteDiagnostics                       bool
	SettingsTab                                          string
	InfoParticipants                                     *engineapi.RoomParticipants
	InfoShared                                           *engineapi.SharedContentPage
	InfoStars                                            *engineapi.StarredMessagePage
	SharedIncludeRetracted, InfoIncludeRetracted         bool
	InfoInvalid, SharedInDetails                         bool
	SharedType, SharedCursor, SharedConversation         string
	SharedAccountIDs                                     []string
	SharedContent                                        *engineapi.SharedContentPage
	SharedInvalid                                        bool
	SharedCard                                           bool
	Locale, Theme                                        string
	Text                                                 copy
	Avatars                                              map[avatarIdentity]string
	AvatarAccounts                                       []string
	Accounts                                             []engineapi.Account

	Contacts             *engineapi.ContactPage
	ContactRequests      *engineapi.ContactRequests
	ContactCursor        string
	AccountCommunication *engineapi.AccountCommunicationPreferences

	AccountUnread                                                                                 map[string]int
	AccountPage, ManagedAccount                                                                   string
	CapabilityEvidence                                                                            *engineapi.Capabilities
	ConversationInfo                                                                              *engineapi.ConversationDetails
	Connections                                                                                   map[string]connectionView
	Histories                                                                                     map[string]engineapi.HistoryStatus
	Next                                                                                          string
	Unavailable, NotFound, Preview, ChatOpen                                                      bool
	FirstUnread                                                                                   string
	FocusMessage                                                                                  string
	ContextHasNewer, ContextHasOlder, ContextMissing                                              bool
	TimelineOlder, TimelineNewer, TimelineComplete                                                bool
	TimelineHiddenOldest, TimelineHiddenNewest                                                    bool
	TimelineMode, TimelineDirection, TimelineCursor, TimelineRequestOldest, TimelineRequestNewest string
	TimelineCanonicalCursor                                                                       string
	TimelineAliases                                                                               map[string]messageView
	Section, Filter, Query, ChatID, AccountFilter                                                 string
	Chats                                                                                         []engineapi.Conversation
	Selected                                                                                      *engineapi.Conversation
	Messages                                                                                      []messageView
	Reactions                                                                                     map[string]engineapi.MessageReactions
	StarsKnown                                                                                    bool
	Stars                                                                                         map[string]engineapi.MessageStar
	PreviewsKnown                                                                                 bool
	MessagePreviews                                                                               map[string][]engineapi.MessagePreview
	MessageAudio                                                                                  map[string][]engineapi.SharedContentItem
	MessageVideos                                                                                 map[string][]engineapi.SharedContentItem
	ReadReceiptsSupported                                                                         bool
	EngineID, EventCursor, CSRF, ErrorMessage, FormTarget                                         string
	Values                                                                                        map[string]string
}

type copy struct {
	MediaTransparent, MediaDamaged, MediaCoverLabels string

	MediaQuality, AttachMedia, MediaSD, MediaHD, MediaOG, MediaPreferOG, MediaAsFile, MediaKeepTracks, MediaTooLarge, MediaPrepareUnavailable, MediaLimitText, MediaChecking, MediaAttach, MediaOriginalTooLarge string
	OfflineStorageTitle, OfflineStorageLimit, OfflineStorageHelp, OfflineStorageUsage, OfflineStorageExcess, OfflineStorageFailed                                                                                string
	OfflineSearchAll, OfflineSearchChat, OfflineSearchEmpty, OfflineSearchCount, OfflineSearchTooLong                                                                                                            string
	OfflineHistoryFull, OfflineHistoryPending                                                                                                                                                                    string
	OfflineHistoryStatus, OfflineHistoryTitle, OfflineHistoryEmpty, OfflineHistoryMissing, OfflineHistoryMessageMissing                                                                                          string
	KeepChatOffline, KeepChatOfflineFull, KeepChatOfflineUnavailable                                                                                                                                             string

	ConversationRemoved string

	SignInLabel, SignInRejected, SignInUnavailable, SignOutLabel, SignOutTitle, SignOutDescription                                 string
	AccessKeys, AccessKeyName, AccessKeyCreate, AccessKeySecret, AccessKeyCopy, AccessKeyCopied, AccessKeyFailed, AccessKeyInvalid string
	EngineModeSignIn, EngineModeSignInHelp, EngineModeOpenBrowser, EngineModeEnterKey                                              string
	EngineModeKey, EngineModeKeySaved, EngineModeAuthentication, EngineModeKeyHTTPS                                                string
	EngineMode, EngineModeLocal, EngineModeRemote, EngineModeAddress, EngineModeSave, EngineModeConnecting                         string
	EngineModeInvalid, EngineModeUnavailable, EngineModeSaveFailed, EngineModeChanged                                              string

	Forward, ForwardTitle, ForwardChooseRooms, ForwardSearchRooms, ForwardNoRooms, ForwardNoRoomsFound, ForwardLoading, ForwardSending string
	ForwardAccepted, ForwardComplete, ForwardFailed, ForwardUnconfirmed, ForwardChanged                                                string

	CheckingConversation, MessageRequest, AcceptMessageRequest, ArchiveRequest string
	ScheduleSelectedConversations                                              string
	ScheduleLoading, ScheduleViewAgenda, ScheduleCancelSend                    string
	ScheduleReviewChanged, AttachmentTooLarge                                  string
	AttachmentPreparing, AttachmentUnavailable                                 string
	AttachImage, AttachFile                                                    string
	RecordAudio, AudioPreparing, AudioRecording, AudioRecordingFailed          string
	AudioRecordingFile, AudioRecordingStop, AudioRecordingCancel               string
	AudioRecordingPlay, AudioRecordingPause, AudioRecordingPosition            string
	AudioPlay, AudioPause, AudioLoading                                        string
	AudioPosition, AudioDuration, AudioDownload                                string
	DismissLinkPreview                                                         string

	Scheduled, Schedule, Reschedule, ScheduleWhen, ScheduleEmpty, ScheduleUnavailable, ScheduleReview, ScheduleBack, ScheduleCancel, ScheduleEditMode, ScheduleSave, ScheduleSaved, SendNow, ScheduleTimeInvalid, ScheduleTimeAmbiguous, AttachmentFailed, AttachmentLimit, RemoveAttachment string

	DestructiveActions                                                                                                                                           string
	DeleteAllData, DeleteDataWarning, DeleteHostedDataWarning, DeleteDataConfirmation, DeleteDataCancel, DeleteDataFailed, DeleteDataPending, DeleteDataComplete string
	Reactions, ReactMessage, ReactionUnavailable, ReactionPending, ReactionUnknown, ReactionFailed, ReactionCheck, ReactionRemove                                string
	ReactionMore, ReactionThumbsUp, ReactionHeart, ReactionLaugh, ReactionSurprise, ReactionCry, ReactionPray, ReactionClap                                      string

	CapabilitySendCorrectionsNote string

	EditMessage, EditPreparing, EditMode, EditPending, SaveEdit, CancelEdit, EditUnavailable, EditChanged, EditQueued, EditDispatching, EditSubmitted, EditUnknown, EditAcceptanceUnknown, EditFailed, EditCheckStatus, EditRetry, EditStorageUnavailable string

	ViewEditHistory, EditHistory, EditHistoryLoading, EditHistoryUnavailable, EditHistoryEmpty, EditHistoryOriginal, EditHistoryCurrent, EditHistoryPrevious, EditHistoryMore, EditHistoryNewer, EditHistoryChanged string
	SenderInfo, OpenSenderInfo, SenderInfoLoading, SenderInfoUnavailable, SenderConversation, SenderAccount                                                                                                         string
	SearchContactsCoverage, SearchContacts, SearchContactsPartial, SearchContactsLimited                                                                                                                            string

	SearchEverything, SearchCancel, SearchConversations, SearchMessagesGroup, SearchConversationsLimited, SearchAllResults, SearchResultCategories, SearchConversationsEmpty, SearchResultsLoading, SearchResultsFailed string
	SearchFilters, SearchSender, SearchAllSenders, SearchFromDate, SearchToDate, SearchDateOrder, SearchFiltersUnavailable, SearchClearSenderDates                                                                      string
	ConversationSearchOlder, ConversationSearchNewer, ConversationSearchMoreHistory, ConversationSearchClose, ConversationSearchResult, ConversationSearchMissing                                                       string

	SearchMessages, SearchSavedMessages, SearchQuery, IncludeEditHistory, SearchHistoryHelp, SearchPriorVersion, SearchBlankTitle, SearchBlankBody, SearchEmptyTitle, SearchEmptyBody, SearchLoading, SearchFailed, SearchInvalid, SearchMissing, SearchRestart, SearchScope, SearchAllConversations, SearchMetadataPending, SearchMore string

	ArchiveConversation, UnarchiveConversation, FavoriteConversation, UnfavoriteConversation, MarkRead, MarkUnread                                                                                           string
	RetryConversationPreference, ConversationPreferenceUpdated, ConversationPreferenceConflict, ConversationPreferenceUncertain, ConversationPreferenceUnavailable, ConversationPreferenceStorageUnavailable string
	CapabilityMentions                                                                                                                                                                                       string
	MentionUsers, MentionLoading, MentionEmpty, MentionFailed, MentionPartial                                                                                                                                string
	MentionedYou, UnreadMention, MentionChanged                                                                                                                                                              string
	MessageStarred                                                                                                                                                                                           string
	AutoVideoThumbnails, AutoVideoThumbnailsHelp, VideoThumbnailLoad, VideoThumbnailLoading, VideoThumbnailFailed                                                                                            string
	ReadFailed                                                                                                                                                                                               string
	RoomArchiveMode, RoomArchiveAutomatic, RoomArchiveModeHelp, RoomArchiveModeFailed, RoomArchiveLocalResults                                                                                               string
	TimelineOlder, TimelineNewer, TimelineLoading, TimelineFailed, TimelinePaused                                                                                                                            string
	SharedItemActions                                                                                                                                                                                        string
	SharedCopyLink                                                                                                                                                                                           string
	SharedDownload                                                                                                                                                                                           string
	SharedActionFailed                                                                                                                                                                                       string
	SharedLinkCopied                                                                                                                                                                                         string
	ShareFile, FilePreviewUnavailable                                                                                                                                                                        string
	SharedDownloading                                                                                                                                                                                        string
	RoomDiscover                                                                                                                                                                                             string
	RoomService                                                                                                                                                                                              string
	RoomDirectoryUnavailable                                                                                                                                                                                 string
	RoomDirectoryPartial                                                                                                                                                                                     string
	RoomDirectoryEmpty                                                                                                                                                                                       string
	RoomManage                                                                                                                                                                                               string
	RoomManagementLoading                                                                                                                                                                                    string
	RoomManagementConflict                                                                                                                                                                                   string
	RoomManagementUnavailable                                                                                                                                                                                string
	RoomManagementDenied                                                                                                                                                                                     string
	RoomManagementConfirmed                                                                                                                                                                                  string
	RoomManagementSubmitted                                                                                                                                                                                  string
	RoomManagedName                                                                                                                                                                                          string
	RoomRoleLabel                                                                                                                                                                                            string
	BackToDevice, BackToConversationPreferences                                                                                                                                                              string
	DrawerMediaDisplay, DrawerStorage, DrawerConversationPreferences, RoomEditText, RoomEditName, RoomEditTopic, RoomReviewChanges, RoomPublishChanges, RoomKeepEditing, RoomNoTopic                         string
	RoomSaveDetails                                                                                                                                                                                          string
	RoomDetailsPartial                                                                                                                                                                                       string
	RoomOwners                                                                                                                                                                                               string
	RoomAdministrators                                                                                                                                                                                       string
	RoomModerators                                                                                                                                                                                           string
	RoomVisitors                                                                                                                                                                                             string
	RoomBackToParticipants, RoomBackToDetails                                                                                                                                                                string
	RoomBackToBans                                                                                                                                                                                           string
	RoomGrantVoice                                                                                                                                                                                           string
	RoomRevokeVoice                                                                                                                                                                                          string
	RoomPromoteModerator                                                                                                                                                                                     string
	RoomDemoteModerator                                                                                                                                                                                      string
	RoomMakeMember                                                                                                                                                                                           string
	RoomMakeAdmin                                                                                                                                                                                            string
	RoomMakeOwner                                                                                                                                                                                            string
	RoomRevokeAccess                                                                                                                                                                                         string
	RoomBans                                                                                                                                                                                                 string
	RoomBan                                                                                                                                                                                                  string
	RoomBanByAddress                                                                                                                                                                                         string
	RoomBanByAddressHelp                                                                                                                                                                                     string
	RoomUnban                                                                                                                                                                                                string
	RoomUnbanConfirm                                                                                                                                                                                         string
	RoomConfirmAction                                                                                                                                                                                        string
	RoomCancelAction                                                                                                                                                                                         string
	RoomChangeAvatar                                                                                                                                                                                         string
	RoomRemoveAvatar                                                                                                                                                                                         string
	RemoveAccount, RemoveAccountWarning, RemoveAccountFailed, RemovingAccount, AccountRemoved                                                                                                                string
	AccountProfile, AccountProfileName, AccountAvatarEdit, AccountAvatarPreview                                                                                                                              string
	AccountRename, AccountRenameSave, AccountRenameSaved, AccountRenameFailed, AccountRenameInvalid, AccountRenameConflict                                                                                   string
	AccountAvatarLabel, AccountAvatarSave, AccountAvatarUpdated, AccountAvatarFailed, AccountAvatarConnect                                                                                                   string
	RoomAvatarFile                                                                                                                                                                                           string
	RoomAvatarHint                                                                                                                                                                                           string
	RoomAvatarInvalid                                                                                                                                                                                        string
	RoomAvatarBrowse                                                                                                                                                                                         string
	RoomAvatarEmpty                                                                                                                                                                                          string
	RoomNoBans                                                                                                                                                                                               string
	RoomSearchBans                                                                                                                                                                                           string
	RoomNoMatchingBans                                                                                                                                                                                       string
	RoomBannedAddresses                                                                                                                                                                                      string
	RoomDetailsTab                                                                                                                                                                                           string
	RoomNoVisibleParticipants                                                                                                                                                                                string
	RoomSearchParticipants                                                                                                                                                                                   string
	RoomParticipantsLoading, RoomParticipantsUnavailable, RoomParticipantsJoinRequired                                                                                                                       string
	RoomNoMatchingParticipants                                                                                                                                                                               string
	RoomTopic                                                                                                                                                                                                string
	RoomDetailsUnchanged                                                                                                                                                                                     string
	RoomInvitePeople                                                                                                                                                                                         string
	RoomInvite                                                                                                                                                                                               string
	RoomReason                                                                                                                                                                                               string
	RoomSetRole                                                                                                                                                                                              string
	RoomKick                                                                                                                                                                                                 string
	RoomAccess                                                                                                                                                                                               string
	RoomRoleModerator                                                                                                                                                                                        string
	RoomRoleParticipant                                                                                                                                                                                      string
	RoomRoleVisitor                                                                                                                                                                                          string
	RoomAffiliationOwner                                                                                                                                                                                     string
	RoomAffiliationAdmin                                                                                                                                                                                     string
	RoomAffiliationMember                                                                                                                                                                                    string
	RoomAffiliationOutcast                                                                                                                                                                                   string
	RoomAffiliationNone                                                                                                                                                                                      string
	RetractMessage, MessageRetracted, RevealOriginal, RetractionConfirm, RetractionPending, RetractionFailed, RetractionUnconfirmed, RetractionRequested, IncludeRetracted                                   string
	RoomModerateMessage                                                                                                                                                                                      string
	RoomMessageModerated                                                                                                                                                                                     string
	RoomUserAddress                                                                                                                                                                                          string
	RoomPassword                                                                                                                                                                                             string
	RoomOriginalPassword                                                                                                                                                                                     string
	RoomPasswordRetry                                                                                                                                                                                        string
	RoomSessionTitle                                                                                                                                                                                         string
	DocumentOpen                                                                                                                                                                                             string
	DocumentViewer                                                                                                                                                                                           string
	DocumentDownload                                                                                                                                                                                         string
	DocumentOriginal                                                                                                                                                                                         string
	DocumentLoading                                                                                                                                                                                          string
	DocumentLoadFailed                                                                                                                                                                                       string
	DocumentRetry                                                                                                                                                                                            string
	DocumentUnsupported                                                                                                                                                                                      string
	DocumentEmpty                                                                                                                                                                                            string
	DocumentPrevious                                                                                                                                                                                         string
	DocumentNext                                                                                                                                                                                             string
	DocumentPage                                                                                                                                                                                             string
	DocumentFit                                                                                                                                                                                              string
	DocumentZoomIn                                                                                                                                                                                           string
	DocumentZoomOut                                                                                                                                                                                          string
	EmojiNoRecent                                                                                                                                                                                            string
	EmojiVariants                                                                                                                                                                                            string
	EmojiVariantsFor                                                                                                                                                                                         string
	EmojiPicker                                                                                                                                                                                              string
	Composition, EmojiShortcutLanguages, EmojiSuggestions                                                                                                                                                    string
	SettingsDeviceAndEngine, SettingsSecurityAndSupport                                                                                                                                                      string
	SettingsGeneral, SearchLanguages, NoLanguagesFound, EmojiShortcutsOff, EmojiShortcutLanguageCount                                                                                                        string
	RetentionTitle, RetentionRooms, RetentionDirect, RetentionDays, RetentionFinite, RetentionUnlimited                                                                                                      string
	RetentionInherit, RetentionInheritDays, RetentionSave, RetentionSaved, RetentionUnavailable, RetentionConflict                                                                                           string
	RetentionLoading                                                                                                                                                                                         string
	RetentionUnlimitedHelp, RetentionShorterHelp                                                                                                                                                             string
	PresentationTimeZone, SystemTimeZone                                                                                                                                                                     string
	SearchTimeZones, NoTimeZonesFound                                                                                                                                                                        string
	EmojiSearch                                                                                                                                                                                              string
	EmojiCategories                                                                                                                                                                                          string
	EmojiAll                                                                                                                                                                                                 string
	EmojiRecent                                                                                                                                                                                              string
	EmojiMore                                                                                                                                                                                                string
	EmojiLoading                                                                                                                                                                                             string
	EmojiEmpty                                                                                                                                                                                               string
	EmojiFailed                                                                                                                                                                                              string
	EmojiSmileys                                                                                                                                                                                             string
	EmojiPeople                                                                                                                                                                                              string
	EmojiAnimals                                                                                                                                                                                             string
	EmojiFood                                                                                                                                                                                                string
	EmojiTravel                                                                                                                                                                                              string
	EmojiActivities                                                                                                                                                                                          string
	EmojiObjects                                                                                                                                                                                             string
	EmojiSymbols                                                                                                                                                                                             string
	EmojiFlags                                                                                                                                                                                               string
	RefreshPreview                                                                                                                                                                                           string
	RefreshPreviewFailed                                                                                                                                                                                     string
	SharedLoading                                                                                                                                                                                            string
	SharedLoadingOlder                                                                                                                                                                                       string
	SharedLoadFailed                                                                                                                                                                                         string
	VideoPlay                                                                                                                                                                                                string
	VideoPause, VideoSeek, VideoVolume, VideoEnableSound, VideoDownloadOriginal                                                                                                                              string
	VideoLoading                                                                                                                                                                                             string
	VideoPlaying                                                                                                                                                                                             string
	VideoPaused                                                                                                                                                                                              string
	VideoReady                                                                                                                                                                                               string
	VideoUnavailable                                                                                                                                                                                         string
	VideoUnsupported                                                                                                                                                                                         string
	AppName                                                                                                                                                                                                  string
	AppDescription                                                                                                                                                                                           string
	CapabilityEditMessagesNote                                                                                                                                                                               string
	Edited                                                                                                                                                                                                   string
	ReplyMessage                                                                                                                                                                                             string
	CancelReply                                                                                                                                                                                              string
	ReplyUnavailable                                                                                                                                                                                         string
	ReplyPreparing                                                                                                                                                                                           string
	ReplyLocked                                                                                                                                                                                              string
	RoomJoined                                                                                                                                                                                               string
	RoomJoining                                                                                                                                                                                              string
	RoomJoinFailed                                                                                                                                                                                           string
	RoomJoinRequired                                                                                                                                                                                         string
	JoinRoom                                                                                                                                                                                                 string
	LeaveRoom                                                                                                                                                                                                string
	RoomNickname                                                                                                                                                                                             string
	RoomNicknameConflict                                                                                                                                                                                     string
	RoomForbidden                                                                                                                                                                                            string
	RoomNotAuthorized                                                                                                                                                                                        string
	RoomJoinTimeout                                                                                                                                                                                          string
	RoomUnavailable                                                                                                                                                                                          string
	RoomCommandUnknown                                                                                                                                                                                       string
	RoomCommandFailed                                                                                                                                                                                        string
	RoomConflict                                                                                                                                                                                             string
	RoomJoinRequested                                                                                                                                                                                        string
	RoomLeaveRequested                                                                                                                                                                                       string
	RoomQueueHint                                                                                                                                                                                            string
	NavFailed                                                                                                                                                                                                string

	OmemoTitle, OmemoHosted, OmemoRequired, OmemoPlain, OmemoEnable, OmemoDisable      string
	OmemoCompare, OmemoConfirm, OmemoDevice, OmemoThis, OmemoVerified, OmemoUnverified string
	OmemoBack, OmemoProfileChanges                                                     string
	OmemoManageDevices, OmemoMyDevices                                                 string
	OmemoInactive, OmemoShare, OmemoDistrust, OmemoNoDevices, OmemoInput, OmemoImage   string
	OmemoRoomTitle, OmemoRoomUnavailable, OmemoRoomMembers                             string
	OmemoRoomActive, OmemoRoomEnable, OmemoRoomDisable                                 string
	OmemoReview, OmemoMismatch, OmemoUnavailable                                       string

	InfoConversationContent                                                                                                                                                                                string
	InfoStarred                                                                                                                                                                                            string
	InfoConnection                                                                                                                                                                                         string
	InfoBack                                                                                                                                                                                               string
	InfoGroup                                                                                                                                                                                              string
	InfoReportedOccupants                                                                                                                                                                                  string
	InfoStarsUnavailable                                                                                                                                                                                   string
	FavoritesEmpty, FavoritesEmptyHelp, FavoritesSearch, FavoritesNoResults                                                                                                                                string
	InfoStarsEmpty                                                                                                                                                                                         string
	InfoNavigationFailed                                                                                                                                                                                   string
	SearchAccounts, SearchAccountSelected, SearchAccountsSelected, SearchClearAccounts                                                                                                                     string
	NoAccountsFound                                                                                                                                                                                        string
	SharedTools                                                                                                                                                                                            string
	SharedContentTypes                                                                                                                                                                                     string
	SharedMediaTab                                                                                                                                                                                         string
	SharedLinksTab                                                                                                                                                                                         string
	SharedDocsTab                                                                                                                                                                                          string
	SharedAllChats                                                                                                                                                                                         string
	SharedSearch                                                                                                                                                                                           string
	SharedSearchAction                                                                                                                                                                                     string
	SharedPageUnavailable                                                                                                                                                                                  string
	SharedNewest                                                                                                                                                                                           string
	SharedUnavailable                                                                                                                                                                                      string
	SharedFinding                                                                                                                                                                                          string
	SharedEmpty                                                                                                                                                                                            string
	SharedEmptyHelp                                                                                                                                                                                        string
	SharedGoToMessage                                                                                                                                                                                      string
	SharedOpenLink                                                                                                                                                                                         string
	SharedNext                                                                                                                                                                                             string
	SharedImage                                                                                                                                                                                            string
	SharedAudio                                                                                                                                                                                            string
	SharedVideo                                                                                                                                                                                            string
	DownloadRetentionTitle, DownloadRetentionPeriod, KeepDownloads, DownloadRetentionDays, RemoveDownloads, RemoveDownloadsConfirm, DownloadsRemoved, DownloadRetentionSaved, DownloadRetentionUnavailable string
	AudioUnavailable, FileIntegrityMismatch                                                                                                                                                                string
	SharedDocument                                                                                                                                                                                         string
	SharedLink                                                                                                                                                                                             string
	CapabilityPresenceNote                                                                                                                                                                                 string
	DetailsRefresh                                                                                                                                                                                         string
	DetailsOwningAccount                                                                                                                                                                                   string
	DetailsObservation                                                                                                                                                                                     string
	DetailsSnapshotHelp                                                                                                                                                                                    string
	DetailsPending                                                                                                                                                                                         string
	DetailsKnown                                                                                                                                                                                           string
	DetailsPartial                                                                                                                                                                                         string
	DetailsForbidden                                                                                                                                                                                       string
	DetailsUnavailable                                                                                                                                                                                     string
	DetailsNotConnected                                                                                                                                                                                    string
	DetailsUnsupported                                                                                                                                                                                     string
	DetailsUnknown                                                                                                                                                                                         string
	DetailsReadUnavailable                                                                                                                                                                                 string
	DetailsRoomName                                                                                                                                                                                        string
	DetailsDescription                                                                                                                                                                                     string
	DetailsTopic                                                                                                                                                                                           string
	DetailsRoomSession                                                                                                                                                                                     string
	RoomNotJoined                                                                                                                                                                                          string

	DetailsOccupantCount         string
	DetailsRoomProperties        string
	DetailsPeerPresence          string
	DetailsPeerPresenceHelp      string
	DetailsParticipantsTruncated string
	DetailsObservedAt            string
	UnknownParticipant           string

	AccountPresence, AccountPresenceSave, AccountPresenceSaved, AccountPresenceConflict, AccountPresenceFailed, AccountCommunicationReload string

	PresenceAvailable                                                                                                                                                                         string
	PresenceAway                                                                                                                                                                              string
	PresenceBusy                                                                                                                                                                              string
	PresenceExtendedAway                                                                                                                                                                      string
	PresenceChat                                                                                                                                                                              string
	PresenceUnavailable                                                                                                                                                                       string
	PresenceUnknown                                                                                                                                                                           string
	RoomPublic                                                                                                                                                                                string
	RoomHidden                                                                                                                                                                                string
	RoomMembersOnly                                                                                                                                                                           string
	RoomOpen                                                                                                                                                                                  string
	RoomPersistent                                                                                                                                                                            string
	RoomTemporary                                                                                                                                                                             string
	RoomModerated                                                                                                                                                                             string
	RoomUnmoderated                                                                                                                                                                           string
	RoomPasswordProtected                                                                                                                                                                     string
	RoomUnsecured                                                                                                                                                                             string
	RoomAnonymous                                                                                                                                                                             string
	RoomNonAnonymous                                                                                                                                                                          string
	CapabilityPartialDetails                                                                                                                                                                  string
	Capabilities                                                                                                                                                                              string
	CapabilitiesIntro                                                                                                                                                                         string
	BackToAccount                                                                                                                                                                             string
	CapabilityFeature                                                                                                                                                                         string
	CapabilityApp                                                                                                                                                                             string
	CapabilityProtocol                                                                                                                                                                        string
	CapabilityServer                                                                                                                                                                          string
	CapabilityScope                                                                                                                                                                           string
	CapabilitySupported                                                                                                                                                                       string
	CapabilityPartial                                                                                                                                                                         string
	CapabilityUnsupported                                                                                                                                                                     string
	CapabilityNotImplemented                                                                                                                                                                  string
	CapabilityNotRequired                                                                                                                                                                     string
	CapabilityScopeDependent                                                                                                                                                                  string
	CapabilityNotAdvertised                                                                                                                                                                   string
	CapabilityUnknown                                                                                                                                                                         string
	CapabilityScopeLocal                                                                                                                                                                      string
	CapabilityScopeAccount                                                                                                                                                                    string
	CapabilityScopeServer                                                                                                                                                                     string
	CapabilityScopeService                                                                                                                                                                    string
	CapabilityScopePeer                                                                                                                                                                       string
	CapabilityScopeRoom                                                                                                                                                                       string
	CapabilityNotConnected                                                                                                                                                                    string
	CapabilityDiscoveryPending                                                                                                                                                                string
	CapabilityDiscoveryComplete                                                                                                                                                               string
	CapabilityDiscoveryPartial                                                                                                                                                                string
	CapabilityDiscoveryFailed                                                                                                                                                                 string
	CapabilityDiscoveryKnown                                                                                                                                                                  string
	CapabilityChecked                                                                                                                                                                         string
	CapabilityEvidenceHelp                                                                                                                                                                    string
	CapabilityReadUnavailable                                                                                                                                                                 string
	CapabilityRefresh                                                                                                                                                                         string
	CapabilityServices                                                                                                                                                                        string
	CapabilityServicesHelp                                                                                                                                                                    string
	CapabilityNoServices                                                                                                                                                                      string
	CapabilityIdentities                                                                                                                                                                      string
	CapabilityNamespaces                                                                                                                                                                      string
	CapabilityNoNamespaces                                                                                                                                                                    string
	CapabilityDirectText                                                                                                                                                                      string
	CapabilityAccountHistory                                                                                                                                                                  string
	CapabilitySavedRooms                                                                                                                                                                      string
	CapabilityRoomHistory                                                                                                                                                                     string
	CapabilityRoomDiscovery                                                                                                                                                                   string
	CapabilityRoomMessaging                                                                                                                                                                   string
	CapabilityFileUpload                                                                                                                                                                      string
	CapabilityImagePreviews                                                                                                                                                                   string
	CapabilityLinkPreviews                                                                                                                                                                    string
	CapabilityReceivedReplies                                                                                                                                                                 string
	CapabilitySendReplies                                                                                                                                                                     string
	CapabilityEditMessages                                                                                                                                                                    string
	CapabilityRetractMessages                                                                                                                                                                 string
	CapabilityReactions                                                                                                                                                                       string
	ReadReceiptsGlobal, ReadReceiptsConversation, ReadReceiptsLoading, ReadReceiptsOn, ReadReceiptsOff, ReadReceiptsInherit, ReadReceiptsSaved, ReadReceiptsConflict, ReadReceiptsUnavailable string
	CapabilityReadReceipts                                                                                                                                                                    string
	CapabilityTyping                                                                                                                                                                          string
	CapabilityPresence                                                                                                                                                                        string
	CapabilityProfileImages                                                                                                                                                                   string
	CapabilityFormatting                                                                                                                                                                      string
	CapabilityE2EE                                                                                                                                                                            string
	CapabilityStars                                                                                                                                                                           string
	CapabilitySchedules                                                                                                                                                                       string
	CapabilitySync                                                                                                                                                                            string
	CapabilitySavedRoomsNote                                                                                                                                                                  string
	CapabilityProfileImagesNote                                                                                                                                                               string
	CapabilityFormattingNote                                                                                                                                                                  string
	CapabilityReceivedRepliesNote                                                                                                                                                             string
	CapabilityLocalNote                                                                                                                                                                       string
	Accounts, EmptyTitle, EmptyBody, NotConnected, Conversations                                                                                                                              string
	Unavailable, UnavailableBody, Retry                                                                                                                                                       string
	Skip, Languages, Appearance, System, Light                                                                                                                                                string
	Dark, Next, English, Portuguese, NotFound                                                                                                                                                 string
	NotFoundBody, Chats, Favorites, Archived, ArchivedBackToChats, SharedMedia                                                                                                                string
	HistorySyncing, HistoryPartial, HistoryUnsupported, HistoryComplete, HistoryCount, RoomReadOnly                                                                                           string

	ContactsTitle, ContactAdd, ContactRemove, ContactRequestsTitle, ContactAccept, ContactDecline, ContactEmpty, ContactConnect, ContactChangeFailed, ContactChangeSaved, ContactRefreshFailed, ContactNext, SendTyping, TypingNotice string

	SwitchAccount, ManageAccounts                                                                                                                                        string
	BackToAccounts, AdvancedConnection, AccountMissing, AddAccountHelp                                                                                                   string
	Settings, You, All, Unread, Groups                                                                                                                                   string
	RoomInvitation, ViewRoom, RoomAddressConflict, ConversationChanged                                                                                                   string
	CreateRoom, PreviewRoom, RoomAddress, RoomAddressPlaceholder, RoomOccupants, RoomName                                                                                string
	RoomInvalidService, RoomCreationUnavailable, RemoveFromChats, RoomRemoveWarning, DirectRemoveWarning, RemoveFromChatsUnavailable, RemoveFromChatsConflict            string
	RoomStatusJoining, RoomStatusDisconnected, RoomStatusDestroyed, RoomStatusAccessDenied, RoomStatusUnavailable                                                        string
	RoomCheckingAddress, RoomCreating, RoomDestroy, RoomDestroyWarning, RoomDestroyed                                                                                    string
	RoomPreviewLoading, RoomPreviewUnavailable, RoomAddressInvalid, RoomNotFound, RoomExists, RoomCreationFailed                                                         string
	PickerRecent, PickerSearch, PickerEmpty, PickerNoMatch                                                                                                               string
	SearchChats, NoResults, NoResultsBody, NewChat, DirectConversation, More                                                                                             string
	Preview, PreviewNote, Message, Send                                                                                                                                  string
	SendingUnavailable, Back, Today, Navigation, Active                                                                                                                  string
	OpenNavigation, Close, Details, Participants, MediaEmpty                                                                                                             string
	ExpandNavigation, CollapseNavigation                                                                                                                                 string
	MediaBody, SelectChat, SelectChatBody, AccountHelp                                                                                                                   string
	OlderConversations, NewestConversations, NoArchivedChats                                                                                                             string
	PreviewOnly, NoChats, NoChatsBody                                                                                                                                    string
	AddAccount, AccountAddress, AccountLabel, AddressPlaceholder, LabelPlaceholder                                                                                       string
	RegisterAccount, Password, PasswordHelp, Endpoint, EndpointHelp                                                                                                      string
	Connect, Disconnect, Connected, Connecting, ConnectionError                                                                                                          string
	ConnectionUnknown, AuthFailed, TLSFailed, ConnectionFailed, ChooseAccount                                                                                            string
	AllAccounts, PeerAddress, StartConversation, AccountSaved, ConnectionRequested                                                                                       string
	Disconnected, Queued, Dispatching, Submitted, UnknownSend                                                                                                            string
	FailedSend, Cancelled, SubmittedHint, UnknownHint, CancelSend                                                                                                        string
	CancelConflict, CancelSuccess, MessageAccepted, PendingAcceptance, RetrySubmission                                                                                   string
	SendPending, SendUnconfirmed, SendAccepted                                                                                                                           string
	SendWaitingForConnection, OfflineSendStorageFailed, OfflineSendReturned                                                                                              string
	OfflineSendExplanation, OfflineSendCancelFailed                                                                                                                      string
	ViewOfflineSend, SwitchDraft                                                                                                                                         string
	Saving, InvalidForm, InvalidMessage, CSRFError, OperationConflict                                                                                                    string
	AccountExists, EngineChanged, LiveConnecting, LiveReady, LiveRetry                                                                                                   string
	QueueHelp, DraftStorageUnavailable, DraftLocked, MessageUnavailable                                                                                                  string
	MediaUnavailable, NativeError, NewerHistory, ShowPassword, ChooseOption                                                                                              string
	PreviewLoading, PreviewUnavailable, LoadImage, LoadingImage, OpenImage, ImageView, ImageDownloadFailed, ImageTooLarge, ImageBlocked, ImageUnsupported, ImageNotFound string
	UnknownOriginal, OriginalUnavailable, JumpToLatest                                                                                                                   string
	MessageActions, ImageActions, SaveOriginalImage                                                                                                                      string
	StarMessage, UnstarMessage, RetryStar, StarConflict, StarUncertain, StarUnavailable, StarRefreshed, StarStorageUnavailable                                           string
	ImageInfo, ImageSource, ImageFilename, ImageType, ImageSize, ImageNotDownloaded                                                                                      string
	RenderMarkdown, RenderMarkdownHelp, CopyOriginal, MessageCopied, CopyFailed                                                                                          string
	DevicePreferences, AutoImageDownloads, AutoImageDownloadsHelp, DevicePreferenceUnavailable                                                                           string
	About, AboutVersion, AboutBuild, AboutDevelopmentBuild, BackToSettings, License, Attributions, LogoAttribution, EmojiData                                            string
	ValidationFailed, Edit, Done                                                                                                                                         string

	Diagnostics, DiagnosticsRange, DiagnosticsHour, DiagnosticsDay, DiagnosticsWeek        string
	DiagnosticsRefresh, DiagnosticsCopy, DiagnosticsDownload, DiagnosticsCopied            string
	DiagnosticsLoading, DiagnosticsEmpty, DiagnosticsUnavailable, DiagnosticsEnterKey      string
	DiagnosticsKey, DiagnosticsTruncated, DiagnosticsCopyFailed, DiagnosticsDownloadFailed string
	DiagnosticsSource, DiagnosticsDevice, DiagnosticsServer, DiagnosticsUnlock             string
	DiagnosticsDebug, DiagnosticsInfo, DiagnosticsWarning, DiagnosticsError                string

	NotificationBackground, NotificationBackgroundFailed, NotificationBackgroundPaused               string
	NotificationSettings, NotificationBanners, NotificationSound, NotificationPreview                string
	NotificationTone, NotificationToneChoose, NotificationToneReset                                  string
	NotificationToneUnsaved, NotificationToneInvalid, NotificationToneLarge, NotificationToneTrimmed string
	NotificationDenied, NotificationUnavailable, NotificationSoundUnavailable                        string
	NotificationNewMessage, NotificationMute                                                         string
	NotificationDirectSound, NotificationRoomSound, NotificationRoomAttention                        string
	NotificationRoomAll, NotificationRoomOff, NotificationArchivedSound                              string
	NotificationFocusedSound                                                                         string
}

func loadCatalogs() (map[string]copy, error) {
	out := make(map[string]copy)
	for _, locale := range []string{"en", "pt-BR"} {
		data, err := localeFiles.ReadFile("locales/" + locale + ".json")
		if err != nil {
			return nil, err
		}
		var text copy
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&text); err != nil {
			return nil, err
		}
		out[locale] = text
	}
	return out, nil
}

//go:embed previews.js
var previewsScript []byte

//go:embed runtime.js
var runtimeScript []byte

//go:embed hosted-session.js
var hostedSessionScript []byte

var hostedRuntimeScript = append(append([]byte(nil), runtimeScript...), hostedSessionScript...)

//go:embed viewport.js
var viewportScript []byte

//go:embed masonry.js
var masonryScript []byte

//go:embed timeline.js
var timelineScript []byte

//go:embed timeline.css
var timelineStylesheet []byte

//go:embed shared-actions.js
var sharedActionsScript []byte

//go:embed message-star.css
var messageStarStylesheet []byte

//go:embed shared-actions.css
var sharedActionsStylesheet []byte

//go:embed read-state.js
var readStateScript []byte

//go:embed sidebar.js
var sidebarScript []byte

//go:embed navigation.js
var navigationScript []byte

//go:embed shared-content.js
var sharedScript []byte

//go:embed documents.js
var documentsScript []byte

//go:embed document.css
var documentStylesheet []byte

//go:embed video-indexed.js
var videoIndexedScript []byte

//go:embed video-fallback.js
var videoFallbackScript []byte

//go:embed videos.js
var videosScript []byte

//go:embed video.css
var videosStylesheet []byte

//go:embed live.js
var liveScript []byte

//go:embed notifications.js
var notificationScript []byte

//go:embed notification.wav
var notificationSound []byte

// NotificationSoundWAV returns the bundled sound for native playback.
func NotificationSoundWAV() []byte { return bytes.Clone(notificationSound) }

//go:embed notification-worker.js
var notificationWorkerScript []byte

//go:embed event-stream.js
var eventStreamScript []byte

//go:embed inbox-cache.js
var inboxCacheScript []byte

//go:embed room-archive.js
var roomArchiveScript []byte

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if strings.HasPrefix(r.URL.Path, "/ui/media-encoder/") {
		serveOutgoingMedia(w, r)
		return
	}
	if r.URL.Path == DiagnosticsPath {
		s.diagnostics.ServeHTTP(w, r)
		return
	}
	if r.URL.Path == "/ui/omemo" {
		s.omemoPage(w, r)
		return
	}
	if r.URL.Path == "/ui/access-keys" {
		s.hostedAccessKey(w, r)
		return
	}
	if r.URL.Path == "/ui/engine-mode" {
		s.setEngineMode(w, r)
		return
	}
	if r.URL.Path == browserPushPath || r.URL.Path == browserPushForegroundPath {
		s.notificationPush(w, r)
		return
	}
	if r.URL.Path == "/ui/notification-context" {
		s.notificationContext(w, r)
		return
	}
	if r.URL.Path == downloadRetentionPath {
		s.downloadRetention(w, r)
		return
	}
	if r.URL.Path == readReceiptsPath {
		s.readReceipts(w, r)
		return
	}
	if r.URL.Path == retentionPath {
		s.retention(w, r)
		return
	}
	if r.URL.Path == "/settings/retention" && r.Method == http.MethodGet {
		http.Redirect(w, r, s.baseView(r).retentionDrawerHref(), http.StatusSeeOther)
		return
	}
	if r.URL.Path == "/ui/messages/forward" && r.Method == http.MethodGet {
		s.prepareForward(w, r)
		return
	}
	if r.URL.Path == "/ui/new-conversation/direct" {
		s.findDirectConversation(w, r)
		return
	}
	if r.URL.Path == "/ui/new-conversation/results" {
		s.conversationPickerResults(w, r)
		return
	}
	if r.URL.Path == "/ui/rooms/directory" {
		s.roomDirectory(w, r)
		return
	}
	if r.URL.Path == "/ui/rooms/manage-fragment" {
		s.roomManagementFragment(w, r)
		return
	}
	if r.URL.Path == "/ui/rooms/preview" {
		s.roomPreview(w, r)
		return
	}
	if r.URL.Path == "/ui/scheduling/conversation" {
		s.conversationSchedules(w, r)
		return
	}
	if r.URL.Path == "/ui/link-preview" {
		s.resolveDraftLinkPreview(w, r)
		return
	}
	if r.URL.Path == "/ui/scheduling/stage" || r.URL.Path == "/ui/scheduling/file" {
		s.serveStagedAttachment(w, r)
		return
	}
	if r.URL.Path == "/ui/engine/reset" {
		s.resetData(w, r)
		return
	}
	if strings.HasPrefix(r.URL.Path, browserRoomArchivePath) {
		s.browserRoomArchive(w, r)
		return
	}
	if r.URL.Path == "/ui/message-reactions" {
		s.prepareReactions(w, r)
		return
	}
	if r.URL.Path == "/ui/messages/reactions" || r.URL.Path == "/ui/messages/reaction-receipt" {
		s.setReactions(w, r)
		return
	}
	if r.URL.Path == "/ui/message-menu" {
		s.serveMessageMenu(w, r)
		return
	}
	if r.URL.Path == "/ui/message-edit-target" {
		s.prepareMessageEdit(w, r)
		return
	}
	if r.URL.Path == "/ui/messages/edit" || r.URL.Path == "/ui/messages/edit-receipt" {
		s.correctMessage(w, r)
		return
	}

	if strings.HasPrefix(r.URL.Path, "/ui/api/v1/conversations/") && strings.HasSuffix(r.URL.Path, "/typing") {
		s.typing(w, r)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/ui/api/v1/conversations/") && strings.HasSuffix(r.URL.Path, "/read-state") {
		s.readState(w, r)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/ui/api/v1/previews/") {
		s.previewStatus(w, r)
		return
	}
	if s.serveDevReload(w, r) || s.servePDFJS(w, r) || serveVideoDecoderAsset(w, r) {
		return
	}
	if r.URL.Path == "/ui/message-search" {
		s.messageSearch(w, r)
		return
	}
	if r.URL.Path == "/ui/document-markdown" {
		s.documentMarkdown(w, r)
		return
	}
	if isMutationPath(r.URL.Path) && r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		w.WriteHeader(405)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/ui/") && r.Method == http.MethodPost {
		s.mutate(w, r)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	if s.serveOfflineHistory(w, r) || serveEmojiAsset(w, r) {
		return
	}
	if s.serveBrand(w, r) {
		return
	}
	assets := map[string]struct {
		mime string
		body []byte
	}{
		"/ui/draft-link-preview.js": {"text/javascript", draftLinkPreviewScript}, "/ui/draft-link-preview.css": {"text/css", draftLinkPreviewStylesheet},
		"/ui/message-retractions.js": {"text/javascript", messageRetractionsScript},
		"/ui/forwarding.js":          {"text/javascript", forwardingScript},
		"/ui/scheduling.js":          {"text/javascript", schedulingScript},
		"/ui/scheduling.css":         {"text/css", schedulingStylesheet},
		"/ui/wavesurfer/LICENSE":     {"text/plain; charset=utf-8", waveSurferLicense},
		"/ui/wavesurfer/player.mjs":  {"text/javascript", waveSurferPlayer},
		"/ui/wavesurfer/record.mjs":  {"text/javascript", waveSurferRecorder},
		"/ui/message-audio.js":       {"text/javascript", messageAudioScript},
		"/ui/audio-duration.js":      {"text/javascript", audioDurationScript},
		"/ui/sidebar.js":             {"text/javascript", sidebarScript},
		"/ui/masonry.js":             {"text/javascript", masonryScript},
		"/ui/presentation-time.js":   {"text/javascript", presentationTimeScript},
		"/ui/reset-data.js":          {"text/javascript", resetDataScript},
		"/ui/event-stream.js":        {"text/javascript", eventStreamScript},
		"/ui/inbox-cache.js":         {"text/javascript", inboxCacheScript},
		"/ui/mentions.js":            {"text/javascript", mentionsScript}, "/ui/mentions.css": {"text/css", mentionsStylesheet},

		"/ui/notifications.js":       {"text/javascript", notificationScript},
		"/ui/notification-worker.js": {"text/javascript", notificationWorkerScript},
		"/ui/notification.wav":       {"audio/wav", notificationSound},

		"/ui/room-management.js":  {"text/javascript", roomManagementScript},
		"/ui/new-conversation.js": {"text/javascript", conversationPickerScript},
		"/ui/room-entry.js":       {"text/javascript", roomEntryScript},
		appicons.SpriteURL:        {"image/svg+xml", appIconSprite},
		"/ui/room-archive.js":     {"text/javascript", roomArchiveScript},
		"/ui/timeline.js":         {"text/javascript", timelineScript}, "/ui/timeline.css": {"text/css", timelineStylesheet},
		"/ui/cache.js": {"text/javascript", cacheScript}, "/ui/cache/LICENSE.md": {"text/plain; charset=utf-8", cacheLibraryLicense}, "/ui/cache/lru-cache.min.mjs": {"text/javascript", cacheLibrary}, "/ui/documents.js": {"text/javascript", documentsScript}, "/ui/document.css": {"text/css", documentStylesheet},
		"/ui/video-thumbnails.js": {"text/javascript", videoThumbnailsScript}, "/ui/video-frames.js": {"text/javascript", videoFramesScript}, "/ui/video-fallback.js": {"text/javascript", videoFallbackScript}, "/ui/video-indexed.js": {"text/javascript", videoIndexedScript}, "/ui/videos.js": {"text/javascript", videosScript}, "/ui/video.css": {"text/css", videosStylesheet},
		"/ui/typing.js":    {"text/javascript", typingScript},
		"/ui/contacts.js":  {"text/javascript", contactsScript},
		"/ui/viewport.js":  {"text/javascript", viewportScript},
		"/ui/reactions.js": {"text/javascript", reactionsScript}, "/ui/reactions.css": {"text/css", reactionsStylesheet}, "/ui/message-correction.css": {"text/css", messageCorrectionStylesheet}, "/ui/message-star.css": {"text/css", messageStarStylesheet}, "/ui/shared-actions.js": {"text/javascript", sharedActionsScript}, "/ui/shared-actions.css": {"text/css", sharedActionsStylesheet}, "/ui/read-state.js": {"text/javascript", readStateScript}, "/ui/runtime.js": {"text/javascript", runtimeScript}, "/ui/navigation.js": {"text/javascript", navigationScript}, "/ui/shared-content.js": {"text/javascript", sharedScript}, "/ui/actions.js": {"text/javascript", actionsScript}, "/ui/diagnostics.js": {"text/javascript", diagnosticsScript}, "/ui/stars.js": {"text/javascript", starsScript}, "/ui/message-history.js": {"text/javascript", messageHistoryScript}, "/ui/message-history.css": {"text/css", messageHistoryStylesheet}, "/ui/sender.js": {"text/javascript", senderScript}, "/ui/message-search.js": {"text/javascript", messageSearchScript}, "/ui/message-search.css": {"text/css", messageSearchStylesheet}, "/ui/conversation-search.js": {"text/javascript", conversationSearchScript}, "/ui/conversation-search.css": {"text/css", conversationSearchStylesheet}, "/ui/conversation-preferences.js": {"text/javascript", conversationPreferencesScript}, "/ui/formatting.js": {"text/javascript", formattingScript}, "/ui/previews.js": {"text/javascript", previewsScript}, "/ui/app.css": {"text/css", stylesheet}, "/ui/chat-pattern.svg": {"image/svg+xml", chatPattern}, "/ui/preview-landscape.svg": {"image/svg+xml", previewLandscape}, "/ui/theme.js": {"text/javascript", themeScript}, "/ui/live.js": {"text/javascript", liveScript},
	}
	if asset, ok := assets[r.URL.Path]; ok {
		if s.createHostedKey != nil && r.URL.Path == "/ui/runtime.js" {
			asset.body = hostedRuntimeScript
		}
		if r.URL.Path == "/ui/notification-worker.js" && s.pushService != nil {
			w.Header().Set("Service-Worker-Allowed", "/")
		}
		w.Header().Set("Content-Type", asset.mime)
		w.Header().Set("ETag", cachehttp.Digest(asset.body))
		cachehttp.Revalidate.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write(asset.body) })).ServeHTTP(w, r)
		return
	}
	if r.URL.Path == "/ui/timeline" {
		s.timelinePage(w, r)
		return
	}
	if r.URL.Path == "/ui/message-history" {
		s.messageEditHistory(w, r)
		return
	}
	if r.URL.Path == "/ui/sender" {
		s.senderInformation(w, r)
		return
	}
	if r.URL.Path == "/ui/mentions" {
		s.mentionCandidates(w, r)
		return
	}
	if r.URL.Path == "/ui/reply-source" {
		s.prepareReply(w, r)
		return
	}
	if r.URL.Path == "/ui/message-star" {
		s.readStar(w, r)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/ui/media/") {
		handler := http.Handler(http.HandlerFunc(s.mediaImage))
		if r.URL.Query().Get("original") == "1" || r.URL.Query().Has("download") {
			handler = cachehttp.PrivateRevalidate.Wrap(handler)
		} else {
			handler = cachehttp.PrivateImmutable.Wrap(handler)
		}
		handler.ServeHTTP(w, r)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/ui/api/v1/shared-content/") && strings.HasSuffix(r.URL.Path, "/thumbnail") {
		s.videoThumbnailStatus(w, r)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/ui/omemo-attachments/") {
		s.omemoAttachment(w, r)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/ui/shared-content/") {
		handler := http.Handler(http.HandlerFunc(s.sharedMediaContent))
		if validOperationKey(r.URL.Query().Get("engineId")) && !r.URL.Query().Has("download") {
			handler = cachehttp.PrivateRevalidate.Wrap(handler)
		}
		handler.ServeHTTP(w, r)
		return
	}
	if strings.HasPrefix(r.URL.Path, "/ui/avatars/") {
		cachehttp.PrivateImmutable.Wrap(http.HandlerFunc(s.avatarImage)).ServeHTTP(w, r)
		return
	}
	if r.URL.Path == "/ui/events" {
		s.events(w, r)
		return
	}
	token := csrfToken(w, r)
	v := s.baseView(r)
	v.CSRF = token
	if r.URL.Path != "/" && r.URL.Path != "/search" && r.URL.Path != "/ui/refresh" && r.URL.Path != "/ui/info" {
		v.NotFound = true
		v.ChatOpen = true
		s.render(w, r, v)
		return
	}
	// Background reads inherit the URL's presentation preferences. They can
	// finish after a settings change and must not overwrite the new cookies.
	if r.URL.Path == "/" || r.URL.Path == "/search" {
		s.downloadDevice(w, r)
		savePreference(w, r, "lang", v.Locale)
		savePreference(w, r, "theme", v.Theme)
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	s.load(ctx, r, &v)
	if r.URL.Path == "/" && r.URL.Query().Get("open") == "sender" && v.Selected != nil {
		v.SenderInfo, _ = s.loadSenderInformation(ctx, &v, v.EngineID, v.Selected.AccountId, v.Selected.Id, r.URL.Query().Get("senderMessage"))
	}
	if r.URL.Path == "/" && v.GlobalMessageSearch && (r.Header.Get("X-Oie-Fragment") == "" || r.Header.Get("X-Oie-Fragment") == "app") && !v.Unavailable {
		s.loadMessageSearch(ctx, &v)
	}
	if r.URL.Path == "/ui/info" {
		var buf bytes.Buffer
		if v.Selected == nil || v.Unavailable {
			w.WriteHeader(503)
			return
		}
		fragment := infoFragment(v)
		if r.Header.Get("X-Oie-Fragment") == "search-senders" && v.ConversationFiltersSupported && v.InfoView == "participants" && v.Selected.Kind == "room" {
			names := r.URL.Query()["knownSender"]
			// The picker combines the opening page with the bounded live timeline.
			if len(names) > 256 {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			fragment = conversationSenderFragment(v, names)
		}
		if err := fragment.Render(presentationContext(r.Context(), v), &buf); err != nil {
			w.WriteHeader(503)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = buf.WriteTo(w)
		return
	}
	if r.URL.Path == "/ui/refresh" {
		w.Header().Set("Cache-Control", "no-store")
		if v.RefreshUnchanged {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		component := liveRegions(v)
		if v.RefreshInbox && !v.Unavailable {
			if v.AppendAfter != "" {
				component = liveMessage(v)
			} else {
				component = liveInbox(v)
			}
		}
		var buf bytes.Buffer
		if err := component.Render(presentationContext(r.Context(), v), &buf); err != nil {
			w.WriteHeader(503)
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		buf = encodeFragment(w, r, buf)
		_, _ = buf.WriteTo(w)
		return
	}
	s.render(w, r, v)
}
func offlineEngineStatus(response *http.Response, err error) string {
	if err != nil {
		return "unavailable"
	}
	if response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden {
		return "denied"
	}
	if transientEngineStatus(response.StatusCode) {
		return "unavailable"
	}
	return ""
}

func (s *Server) baseView(r *http.Request) view {
	v := view{DevBuildID: s.devBuildID, Locale: locale(r), Theme: appearanceMode(r), Avatars: map[avatarIdentity]string{}, Connections: map[string]connectionView{}, Histories: map[string]engineapi.HistoryStatus{}, Values: map[string]string{}, MessagePreviews: map[string][]engineapi.MessagePreview{}}
	v.Text = s.catalogs[v.Locale]
	v.EngineMode = s.engineMode
	v.HostedSignIn = s.createHostedKey != nil
	v.BrowserPush = s.pushService != nil
	v.OfflineHistory = s.offlineHistoryEnabled()
	v.Diagnostics = s.diagnostics != nil
	v.RemoteDiagnostics = v.Diagnostics && s.diagnostics.remote != nil
	v.configureWorkspace(r)
	v.Values["address"] = r.URL.Query().Get("newChatAddress")
	v.Values["inviteRoom"] = roomFormAddress(r.URL.Query().Get("room"))
	v.NativeMessageSearch = r.URL.Path == "/search"
	if v.NativeMessageSearch {
		v.Section = "search"
	}
	v.configureMessageSearch(r)
	v.GlobalMessageSearch = r.URL.Query().Get("searchMode") == "messages" && v.MessageSearch.Query != ""
	v.ConversationSearchOpen = r.URL.Query().Get("chatSearch") == "1"
	v.ConversationFilters = conversationSearchFilters{Sender: r.URL.Query().Get("chatSender"), FromDate: r.URL.Query().Get("chatFromDate"), ToDate: r.URL.Query().Get("chatToDate")}
	v.ConversationSearchQuery = strings.TrimSpace(r.URL.Query().Get("chatQuery"))
	v.ConversationSearchRetracted = r.URL.Query().Get("chatIncludeRetracted") == "true"
	v.ConversationSearchHistory = r.URL.Query().Get("chatIncludeHistory") == "true"
	if id := r.URL.Query().Get("chatSearchRevision"); v.ConversationSearchOpen && v.ConversationSearchHistory && validOperationKey(id) {
		v.ConversationSearchRevision = id
	}
	return v
}
func (v *view) requestLanguage(_ context.Context, req *http.Request) error {
	req.Header.Set("Accept-Language", v.Locale)
	return nil
}

func (s *Server) load(ctx context.Context, r *http.Request, v *view) {
	fragment := ""
	if r.URL.Path == "/" && r.Header.Get("HX-Request") == "true" {
		fragment = r.Header.Get("X-Oie-Fragment")
	}
	listOnly := fragment == "inbox"
	editorOnly := fragment == "schedule-editor" && v.ChatID != ""
	infoOnly := (fragment == "info" || r.URL.Path == "/ui/info") && v.ChatID != ""
	paneOnly := (fragment == "conversation" || fragment == "timeline" || fragment == "source-pane") && v.ChatID != "" || editorOnly || infoOnly
	notificationEngine := r.URL.Query().Get("notificationEngine")
	if notificationEngine == "" && sourceFragmentRequest(r, v) && s.loadSourceNavigation(ctx, r, v, paneOnly) {
		return
	}
	accountsOnly := fragment == "accounts"
	scheduledOnly := fragment == "scheduled" && v.Section == "scheduled"
	favoritesOnly := fragment == "favorites" && v.Section == "favorites"
	if fragment == "appearance" {
		return
	}
	editor := v.requestLanguage
	engine, navigation := s.navigationSnapshot(ctx, r, v, fragment)
	if engine == nil {
		v.Unavailable = true
		return
	}
	v.EngineID = engine.JSON200.Id
	v.ReadReceiptsSupported = supportsReadReceipts(engine.JSON200.ApiVersion)
	v.PagePresentationSupported = supportsEngineMinor(engine.JSON200.ApiVersion, 40)
	v.UnreadTotalsSupported = supportsEngineMinor(engine.JSON200.ApiVersion, 41)
	v.ScheduledDestinationsSupported = supportsEngineMinor(engine.JSON200.ApiVersion, 42)
	v.EventCursor = engine.JSON200.EventCursor
	if notificationEngine != "" && notificationEngine != v.EngineID {
		v.NotFound = true
		v.ChatOpen = true
		return
	}
	v.CanResetData = engine.JSON200.CanResetData != nil && *engine.JSON200.CanResetData
	v.Preview = engine.HTTPResponse.Header.Get("X-Oie-Mock") == "true"
	v.configureConversationFilterSupport(engine.JSON200.ApiVersion, v.Preview)
	v.OmemoEnabled = offersOMEMO(engine.JSON200)
	v.Role = engine.JSON200.Role
	if r.URL.Path == "/ui/refresh" && v.EventCursor != "" && (v.Section == "chats" || v.Section == "archived") {
		if r.Header.Get("X-Oie-Refresh-Cursor") == v.EventCursor {
			v.RefreshUnchanged = true
			return
		}
		v.RefreshInbox = r.Header.Get("X-Oie-Inbox-Event") == v.EventCursor
		v.RefreshRow = r.Header.Get("X-Oie-Inbox-Row")
	}
	if infoOnly && v.InfoView == "participants" {
		s.loadConversation(ctx, r, v, true, false, true, editor, nil)
		return
	}
	chatSection := v.Section == "chats" || v.Section == "archived"
	initialInbox := chatSection && r.URL.Path == "/" && fragment == ""
	explicitChat := chatSection && fragment == "conversation" && v.ChatID != ""
	var conversation *engineapi.GetConversationResponse
	if navigation != nil {
		v.setAccounts(navigation.Accounts.Items)
		if inbox := navigation.Inbox; inbox != nil {
			v.Chats = inbox.Items
			if inbox.NextCursor != nil {
				v.InboxNext = *inbox.NextCursor
			}
		}
		if navigation.Conversation != nil {
			conversation = &engineapi.GetConversationResponse{JSON200: navigation.Conversation}
			v.navigationPage = navigation.Latest
		}
	} else {
		var ok bool
		conversation, ok = s.loadNavigationReads(ctx, v, initialInbox, explicitChat, editor)
		if !ok {
			return
		}
	}
	if v.RefreshInbox {
		var reads sync.WaitGroup
		var unread map[string]int
		reads.Go(func() { unread = s.accountUnread(ctx, v.UnreadTotalsSupported) })
		s.loadInbox(ctx, v, editor)
		reads.Wait()
		v.AccountUnread = unread
		if r.Header.Get("X-Oie-Timeline-Message") == "" || (!v.Unavailable && unread != nil && s.loadLiveMessage(ctx, r, v, editor)) {
			return
		}
		// A missed edge, changed conversation or unsupported message needs the whole view.
		v.RefreshInbox = false
		v.Unavailable = false
		v.Chats = nil
		v.InboxNext = ""
	}
	if v.NativeMessageSearch {
		s.loadMessageSearch(ctx, v)
		return
	}
	showAccounts := !listOnly && !paneOnly && !scheduledOnly && !favoritesOnly
	s.loadAccountSummaries(ctx, v, !paneOnly && !scheduledOnly, showAccounts, showAccounts && !accountsOnly, editor)
	if showAccounts {
		if !v.Preview && v.accountScreen() == "detail" {
			accountID := v.managedAccountID()
			for _, a := range v.Accounts {
				if a.Id != accountID {
					continue
				}
				h, err := s.client.GetAccountHistoryWithResponse(ctx, a.Id, editor)
				if err == nil && h.JSON200 != nil {
					v.Histories[a.Id] = *h.JSON200
				}
				if prefs, err := s.client.GetAccountCommunicationPreferencesWithResponse(ctx, a.Id, editor); err == nil {
					v.AccountCommunication = prefs.JSON200
				}
				break
			}
		}
		s.loadCapabilities(ctx, v)
		if v.accountScreen() == "contacts" {
			s.loadContacts(ctx, r, v)
		}
	}
	if accountsOnly {
		return
	}
	if v.Section == "scheduled" {
		s.loadScheduled(ctx, v, !scheduledOnly)
		return
	}
	if v.Section == "favorites" {
		v.FavoritesPage, v.FavoritesInvalid = s.loadStarredMessages(ctx, v.AccountFilter, "", v.FavoritesCursor, v.FavoritesQuery)
		s.loadStarredContent(ctx, v, v.FavoritesPage)
		return
	}
	if v.Section == "media" {
		s.loadSharedContent(ctx, v, v.SharedCursor == "" || r.URL.Path == "/ui/refresh")
		return
	}
	cacheScope := r.Header.Get("X-Oie-Inbox-Scope")
	cacheMatches := cacheScope != "" && cacheScope == v.inboxCacheScope()
	cursorMatches := v.EventCursor != "" && r.Header.Get("X-Oie-Inbox-Cursor") == v.EventCursor
	explicitSelection := v.ChatID != "" || v.InboxOnly
	first := r.Header.Get("X-Oie-Inbox-First")
	// A query can match retained content outside the first row's fields.
	canReuseImplicit := cursorMatches && v.Query == "" && (first == "" || validOperationKey(first))
	reuseOnNavigation := (fragment == "app" || fragment == "source") && v.Section == "chats" && !v.GlobalMessageSearch && cacheMatches &&
		(explicitSelection || canReuseImplicit)
	reuseOnRefresh := r.URL.Path == "/ui/refresh" && cacheMatches && cursorMatches && explicitSelection
	v.ReuseInbox = reuseOnNavigation || reuseOnRefresh
	if reuseOnNavigation && !explicitSelection {
		v.CachedInboxFirst = first
	}
	if !initialInbox && !paneOnly && !v.ReuseInbox && !s.loadInbox(ctx, v, editor) {
		return
	}
	if listOnly {
		return
	}
	s.loadConversation(ctx, r, v, paneOnly, editorOnly, infoOnly, editor, conversation)
	s.loadScheduleEdit(ctx, v, r.URL.Query().Get("editSchedule"))
}

// Start these reads after the engine cursor so replay covers changes during
// navigation. The conversation determines ownership and the message window.
func (s *Server) loadNavigationReads(ctx context.Context, v *view, initialInbox, explicitChat bool, editor engineapi.RequestEditorFn) (*engineapi.GetConversationResponse, bool) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var reads sync.WaitGroup
	var conversation *engineapi.GetConversationResponse
	var conversationErr error
	inboxOK := true
	if initialInbox {
		reads.Go(func() { inboxOK = s.loadInbox(ctx, v, editor) })
	} else if explicitChat {
		reads.Go(func() {
			conversation, conversationErr = s.client.GetConversationWithResponse(ctx, v.ChatID, editor)
		})
	}
	limit := 100
	accounts, err := s.client.ListAccountsWithResponse(ctx, &engineapi.ListAccountsParams{Limit: &limit}, editor)
	if err != nil || accounts.JSON200 == nil {
		cancel()
	}
	reads.Wait()
	if err != nil || accounts.JSON200 == nil || conversationErr != nil {
		v.Unavailable = true
		return nil, false
	}
	v.setAccounts(accounts.JSON200.Items)
	return conversation, inboxOK
}

// Fetch independent account summaries with bounded concurrency. Publish in
// account order so a slow or unavailable page cannot reorder avatar accounts.
func (s *Server) loadAccountSummaries(ctx context.Context, v *view, avatars, connections, unread bool, editor engineapi.RequestEditorFn) {
	if !avatars && !connections && !unread {
		return
	}
	type summary struct {
		avatars    map[avatarIdentity]string
		connection *engineapi.Connection
	}
	results := make([]summary, len(v.Accounts))
	jobs := make(chan func(), len(results)*2+1)
	var totals map[string]int
	if unread {
		jobs <- func() { totals = s.accountUnread(ctx, v.UnreadTotalsSupported) }
	}
	for i, a := range v.Accounts {
		if avatars {
			jobs <- func() { results[i].avatars = s.accountAvatars(ctx, a.Id) }
		}
		if connections {
			jobs <- func() { results[i].connection = s.accountConnection(ctx, a.Id, editor) }
		}
	}
	close(jobs)
	var workers sync.WaitGroup
	for range min(4, len(jobs)) {
		workers.Go(func() {
			for read := range jobs {
				read()
			}
		})
	}
	workers.Wait()
	if unread {
		v.AccountUnread = totals
	}
	for i, a := range v.Accounts {
		v.applyAccountAvatars(a.Id, results[i].avatars)
		if c := results[i].connection; c != nil {
			v.Connections[a.Id] = connectionView{Known: true, Value: *c}
		}
	}
}

func (s *Server) loadAccountConnection(ctx context.Context, v *view, accountID string, editor engineapi.RequestEditorFn) {
	if c := s.accountConnection(ctx, accountID, editor); c != nil {
		v.Connections[accountID] = connectionView{Known: true, Value: *c}
	}
}

func (s *Server) accountConnection(ctx context.Context, accountID string, editor engineapi.RequestEditorFn) *engineapi.Connection {
	connection, err := s.client.GetAccountConnectionWithResponse(ctx, accountID, editor)
	if err != nil {
		return nil
	}
	return connection.JSON200
}

func (s *Server) loadInbox(ctx context.Context, v *view, editors ...engineapi.RequestEditorFn) bool {
	limit := 100
	includeCount := true
	params := &engineapi.ListConversationsParams{Limit: &limit, IncludeLatestMessagePageCount: &includeCount}
	if v.InboxPageCursor != "" {
		params.Cursor = &v.InboxPageCursor
	}
	archived := v.Section == "archived"
	params.Archived = &archived
	if v.AccountFilter != "" {
		params.AccountId = &v.AccountFilter
	}
	if v.Query != "" {
		params.Q = &v.Query
	}
	if v.Filter == "unread" {
		yes := true
		params.UnreadOnly = &yes
	}
	if v.Filter == "favorites" {
		yes := true
		params.FavoritesOnly = &yes
	}
	if v.Filter == "groups" {
		kind := engineapi.ListConversationsParamsKindRoom
		params.Kind = &kind
	}
	chats, err := s.client.ListConversationsWithResponse(ctx, params, editors...)
	if err != nil {
		v.Unavailable = true
		return false
	}
	if chats.JSON200 == nil {
		if chats.StatusCode() != 404 {
			v.Unavailable = true
		}
		return false
	}
	v.Chats = chats.JSON200.Items
	if chats.JSON200.NextCursor != nil {
		v.InboxNext = *chats.JSON200.NextCursor
	}
	return true
}

func (s *Server) loadConversation(ctx context.Context, r *http.Request, v *view, paneOnly, editorOnly, infoOnly bool, editor engineapi.RequestEditorFn, conversation *engineapi.GetConversationResponse) {
	selected := v.ChatID
	fromCache := false
	if selected == "" && !v.InboxOnly {
		if len(v.Chats) > 0 {
			selected = v.Chats[0].Id
		} else if v.ReuseInbox {
			selected = v.CachedInboxFirst
			fromCache = true
		}
	}
	if selected == "" {
		return
	}
	if conversation == nil {
		var err error
		conversation, err = s.client.GetConversationWithResponse(ctx, selected, editor)
		if err != nil {
			v.Unavailable = true
			return
		}
	}
	c := conversation.JSON200
	if fromCache && (removedConversation(c) || (c == nil && (conversation.StatusCode() == 400 || conversation.StatusCode() == 404)) ||
		(c != nil && (c.Archived || v.AccountFilter != "" && c.AccountId != v.AccountFilter ||
			v.Filter == "unread" && !hasUnread(*c) || v.Filter == "favorites" && !c.Favorite ||
			v.Filter == "groups" && c.Kind != "room"))) {
		v.ReuseInbox = false
		if s.loadInbox(ctx, v, editor) {
			s.loadConversation(ctx, r, v, paneOnly, editorOnly, infoOnly, editor, nil)
		}
		return
	}
	if c == nil {
		if conversation.StatusCode() == 400 || conversation.StatusCode() == 404 {
			v.NotFound = true
		} else {
			v.Unavailable = true
		}
		return
	}
	if v.AccountFilter != "" && c.AccountId != v.AccountFilter {
		v.NotFound = true
		return
	}
	v.Selected = c
	if c.Kind != "room" {
		v.ConversationFilters.Sender = ""
	}
	v.ChatID = selected
	latestPane := r.URL.Path == "/" && (!paneOnly || r.Header.Get("X-Oie-Fragment") == "conversation") &&
		v.PagePresentationSupported && !v.Preview && v.requestKind() == "" && c.UnreadCount == 0 &&
		v.FocusMessage == "" && v.InfoView == "" && v.TimelineCursor == "" && v.CapabilityEvidence == nil
	if latestPane && s.loadLatestPane(ctx, v, editor) {
		return
	}
	if paneOnly && !editorOnly {
		s.loadAvatars(ctx, v, c.AccountId)
	}
	if v.requestKind() != "" {
		s.loadAccountConnection(ctx, v, v.Selected.AccountId, editor)
		if v.requestKind() == "room_invitation" {
			s.loadMessaging(ctx, v)
		}
		return
	}
	if infoOnly && v.InfoView == "participants" {
		s.loadChatInfo(ctx, v, false)
		return
	}
	if editorOnly {
		s.loadMessaging(ctx, v)
		return
	}

	s.loadRoomArchive(ctx, v)
	s.loadConversationDetails(ctx, v)
	if paneOnly {
		if v.ConversationInfo != nil {
			v.Connections[v.Selected.AccountId] = connectionView{Known: true, Value: v.ConversationInfo.AccountConnection}
		} else {
			s.loadAccountConnection(ctx, v, v.Selected.AccountId, editor)
		}
	}
	s.loadMessaging(ctx, v)
	if v.InfoView != "participants" || r.URL.Path != "/ui/refresh" && (r.URL.Path == "/ui/info" || r.URL.Query().Get("open") == "details") {
		s.loadChatInfo(ctx, v, r.URL.Path == "/ui/refresh")
	}
	if infoOnly || r.URL.Path == "/ui/info" {
		return
	}
	s.latestEditTarget(ctx, v)
	contextLimit := timelinePageSize
	if r.Header.Get("HX-Request") == "true" && (r.Header.Get("X-Oie-Fragment") == "source" || r.Header.Get("X-Oie-Fragment") == "source-pane") {
		contextLimit = sourceContextPageSize
	}
	items, usedContext := s.contextMessages(ctx, v, v.Selected.AccountId, contextLimit)
	if !usedContext && v.FocusMessage == "" && v.TimelineCursor == "" && !v.Preview && c.UnreadCount > 0 &&
		r.URL.Path != "/ui/refresh" && r.Header.Get("X-Oie-Fragment") != "timeline" {
		items, usedContext = s.unreadContext(ctx, v, c.AccountId)
	}
	if v.Unavailable {
		return
	}
	var messageBody []byte
	if !usedContext {
		messages, err := s.client.ListMessagesWithResponse(ctx, selected, timelineInitialParams(*v), editor)
		if err != nil || messages.JSON200 == nil {
			v.Unavailable = true
			return
		}
		items = messages.JSON200.Items
		v.TimelineOlder = messages.JSON200.NextCursor != nil
		v.TimelineNewer = v.TimelineCursor != "" && v.TimelineDirection != "newer"
		if v.TimelineDirection == "newer" {
			v.TimelineNewer = messages.JSON200.NextCursor != nil
			v.TimelineOlder = true
		}
		messageBody = messages.Body
	}
	if usedContext {
		v.TimelineOlder = v.ContextHasOlder
		v.TimelineNewer = v.ContextHasNewer
	}
	limit := timelinePageSize
	if usedContext {
		limit = contextLimit
	}
	if !validTimelineMessages(items, v.Selected.AccountId, v.ChatID, limit) {
		v.Unavailable = true
		return
	}
	extras := map[string]*mediaView{}
	if v.Preview {
		var mock struct {
			Items []struct {
				Id         string
				Attachment *mediaView
			}
		}
		if json.Unmarshal(messageBody, &mock) == nil {
			for _, m := range mock.Items {
				extras[m.Id] = m.Attachment
			}
		}
	}
	s.formatTimeline(ctx, v, items, extras)
}
func (v view) account(id string) engineapi.Account {
	for _, a := range v.Accounts {
		if a.Id == id {
			return a
		}
	}
	return engineapi.Account{Id: id}
}
func (v view) accountLabel(id string) string {
	a := v.account(id)
	if a.Label != "" {
		return a.Label + " · " + a.Address
	}
	return a.Address
}
func (v view) connectionLabel(id string) string {
	c := v.Connections[id]
	if !c.Known {
		return v.Text.ConnectionUnknown
	}
	switch c.Value.State {
	case "connected":
		return v.Text.Connected
	case "connecting":
		return v.Text.Connecting
	case "error":
		return v.Text.ConnectionError
	default:
		return v.Text.NotConnected
	}
}
func (v view) connectionError(id string) string {
	c := v.Connections[id]
	if c.Value.LastErrorCode == nil {
		return ""
	}
	switch *c.Value.LastErrorCode {
	case "authentication_failed":
		return v.Text.AuthFailed
	case "tls_failed":
		return v.Text.TLSFailed
	default:
		return v.Text.ConnectionFailed
	}
}
func (v view) stateLabel(state engineapi.MessageSendState) string {
	switch state {
	case "queued":
		return v.Text.Queued
	case "dispatching":
		return v.Text.Dispatching
	case "submitted":
		return v.Text.Submitted
	case "unknown":
		return v.Text.UnknownSend
	case "failed":
		return v.Text.FailedSend
	case "cancelled":
		return v.Text.Cancelled
	default:
		return ""
	}
}
func (v view) timelineVersion() string {
	var out strings.Builder
	out.WriteString(v.ChatID)
	for _, m := range v.Messages {
		out.WriteString(m.Id + ":" + m.RevisionId + ":" + string(m.SendState) + ";")
		media, _ := json.Marshal([]any{v.messageVideos(m.Id), v.MessageAudio[m.Id]})
		_, _ = fmt.Fprintf(&out, "media:%x;", sha256.Sum256(media))
		reply, _ := json.Marshal([]any{m.Reply, m.Edited, m.EditedAt, m.MentionsYou, m.Moderation, m.Retraction, m.CanRetract, v.Reactions[m.Id]})
		_, _ = fmt.Fprintf(&out, "%x;", sha256.Sum256(reply))
	}
	return out.String()
}
func (v view) headerVersion() string {
	if v.Selected == nil {
		return ""
	}
	status, _ := v.roomStatusPresentation(v.selectedRoomStatus())
	return v.Selected.Id + v.Selected.RevisionId + strconv.FormatBool(v.conversationRemoved()) + status + strconv.FormatBool(v.Selected.Archived) + strconv.FormatBool(v.Selected.Favorite) + v.Selected.Title + v.AccountAvatarBorders[v.Selected.AccountId] + v.accountLabel(v.Selected.AccountId) + v.connectionLabel(v.Selected.AccountId) + strconv.FormatBool(v.canJoinRoom()) + strconv.FormatBool(v.canLeaveRoom()) + strconv.FormatBool(v.canInviteToRoom())
}
func (v view) accountVersion() string {
	var out strings.Builder
	for _, a := range v.Accounts {
		out.WriteString(a.Id + ":" + a.RevisionId + ";")
	}
	return out.String()
}
func (v view) sendAllowed() bool {
	return v.composeAllowed() && (v.Selected.Kind == "direct" || (v.RoomSession != nil && v.RoomSession.Active && v.messagingImplemented("room_messaging")))
}
func (v view) selectedAccount() string {
	if v.AccountFilter != "" {
		return v.AccountFilter
	}
	if v.Selected != nil {
		return v.Selected.AccountId
	}
	if len(v.Accounts) > 0 {
		return v.Accounts[0].Id
	}
	return ""
}
func (v view) field(key string) string { return v.Values[key] }

func (s *Server) render(w http.ResponseWriter, r *http.Request, v view) {
	var buf bytes.Buffer
	ctx := presentationContext(r.Context(), v)
	component := page(v)
	if r.Header.Get("HX-Request") == "true" {
		component = appFragment(v)
		switch r.Header.Get("X-Oie-Fragment") {
		case "favorites":
			if v.Section == "favorites" {
				component = favoritesResults(v)
			}
		case "inbox":
			if r.URL.Path == "/" && v.Section != "media" && v.Section != "scheduled" && v.Section != "favorites" {
				component = inboxList(v)
			}
		case "conversation", "source-pane":
			if v.Section != "media" && v.Section != "scheduled" && v.Section != "favorites" {
				component = conversationPane(v)
			}
		case "source":
			if v.CompactSource {
				component = sourceRouteFragment(v)
			}
		case "timeline":
			if v.Selected != nil {
				component = timelineNavigationFragment(v)
			}
		case "info":
			if v.Selected != nil {
				component = chatInfoShell(v)
			}
		case "schedule-editor":
			if v.Selected != nil && v.scheduleAllowed() {
				component = scheduleEditor(v)
			}
		case "scheduled":
			if v.Section == "scheduled" {
				component = scheduledResults(v)
			}
		case "accounts":
			component = accountWorkspace(v)
		case "shared":
			if v.Section == "media" {
				component = sharedFragment(v)
			}
		case "appearance":
			component = appearanceSettings(v)
		}
	}
	if err := component.Render(ctx, &buf); err != nil {
		http.Error(w, v.Text.Unavailable, http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Vary", "HX-Request, X-Oie-Fragment, X-Oie-Inbox-Scope, X-Oie-Inbox-First, X-Oie-Inbox-Cursor")
	if v.CompactSource || r.Header.Get("HX-Request") == "true" && r.Header.Get("X-Oie-Fragment") == "conversation" {
		buf = encodeFragment(w, r, buf)
	}
	if v.OfflineHistory && (r.URL.Path == "/" || r.URL.Path == "/search") {
		if v.OfflineEngineStatus != "" {
			w.Header().Set("X-Oie-Offline-History", v.OfflineEngineStatus)
		} else if validOperationKey(v.EngineID) {
			w.Header().Set("X-Oie-Offline-History", v.EngineID)
			w.Header().Set("X-Oie-Offline-Cursor", v.EventCursor)
		}
	}
	if v.NotFound {
		w.WriteHeader(http.StatusNotFound)
	} else if v.Unavailable {
		w.WriteHeader(http.StatusServiceUnavailable)
	} else if v.NativeMessageSearch && v.MessageSearch.Status >= 400 {
		w.WriteHeader(v.MessageSearch.Status)
	}
	_, _ = buf.WriteTo(w)
}

func preference(r *http.Request, key string, choices []string, fallback string) string {
	value := r.URL.Query().Get(key)
	if value == "" {
		if c, err := r.Cookie("oie_" + key); err == nil {
			value = c.Value
		}
	}
	for _, choice := range choices {
		if choice == value {
			return value
		}
	}
	return fallback
}

func appearanceMode(r *http.Request) string {
	return preference(r, "theme", []string{"system", "light", "dark"}, "system")
}

func locale(r *http.Request) string {
	choice := preference(r, "lang", []string{"en", "pt-BR"}, "")
	if choice != "" {
		return choice
	}
	tags, _, err := language.ParseAcceptLanguage(r.Header.Get("Accept-Language"))
	if err != nil {
		return "en"
	}
	_, index, _ := language.NewMatcher([]language.Tag{language.English, language.BrazilianPortuguese}).Match(tags...)
	return []string{"en", "pt-BR"}[index]
}

func savePreference(w http.ResponseWriter, r *http.Request, key, value string) {
	if r.URL.Query().Has(key) {
		http.SetCookie(w, &http.Cookie{
			Name: "oie_" + key, Value: value, Path: "/", MaxAge: 365 * 24 * 60 * 60,
			HttpOnly: true, Secure: secureCookie(r), SameSite: http.SameSiteLaxMode,
		})
	}
}

func presentationContext(ctx context.Context, v view) context.Context {
	return expressions.With(ctx, expressions.Set{AppShell: expressions.AppShell{SkipLinkLabel: v.Text.Skip},
		Sidebar:   expressions.Sidebar{AriaLabel: v.Text.Navigation, ActiveLabel: v.Text.Active, TriggerLabel: v.Text.OpenNavigation, SkipLabel: v.Text.Skip},
		Drawer:    expressions.Drawer{CloseAriaLabel: v.Text.Close},
		TextInput: expressions.TextInput{SearchAriaLabel: v.Text.SearchChats, ShowPasswordAriaLabel: v.Text.ShowPassword},
		Select:    expressions.Select{Placeholder: v.Text.ChooseOption, ListAriaLabel: func(label string) string { return label }},
		Combobox:  expressions.Combobox{Placeholder: v.Text.ChooseOption, SearchPlaceholder: v.Text.SearchAccounts, EmptyText: v.Text.NoAccountsFound, ErrorText: v.Text.UnavailableBody, RetryLabel: v.Text.Retry},
		Form:      expressions.Form{ErrorTitle: v.Text.ValidationFailed, EditLabel: v.Text.Edit, DoneLabel: v.Text.Done},
	})
}

// accountUnread reads all account badges independently of the current inbox filters.
// Older engines expose unread conversations through paginated lists.
func (s *Server) accountUnread(ctx context.Context, supportsTotals bool) map[string]int {
	if supportsTotals {
		response, err := s.client.GetAccountUnreadTotalsWithResponse(ctx)
		if err != nil || response.JSON200 == nil {
			return nil
		}
		return response.JSON200.Totals
	}

	// Each filter has its own cursor chain. Merge active first if a conversation
	// moves between the two lists while the reads are in flight.
	var active map[string]unreadCount
	var reads sync.WaitGroup
	reads.Go(func() { active = s.unreadConversations(ctx, false) })
	archived := s.unreadConversations(ctx, true)
	reads.Wait()
	if active == nil || archived == nil {
		return nil
	}
	totals := map[string]int{}
	for _, c := range active {
		totals[c.account] += c.count
	}
	for id, c := range archived {
		if _, counted := active[id]; !counted {
			totals[c.account] += c.count
		}
	}
	return totals
}

type unreadCount struct {
	account string
	count   int
}

func (s *Server) unreadConversations(ctx context.Context, archived bool) map[string]unreadCount {
	limit, unread := 100, true
	params := &engineapi.ListConversationsParams{Limit: &limit, UnreadOnly: &unread, Archived: &archived}
	found := map[string]unreadCount{}
	cursors := map[string]bool{}
	for {
		response, err := s.client.ListConversationsWithResponse(ctx, params)
		if err != nil || response.JSON200 == nil {
			return nil
		}
		for _, c := range response.JSON200.Items {
			if _, seen := found[c.Id]; !seen {
				found[c.Id] = unreadCount{account: c.AccountId, count: c.UnreadCount}
			}
		}
		next := response.JSON200.NextCursor
		if next == nil || *next == "" {
			return found
		}
		if cursors[*next] {
			return nil
		}
		cursors[*next] = true
		params.Cursor = next
	}
}

func (v view) activeAccountName() string {
	if v.AccountFilter != "" {
		if a := v.account(v.AccountFilter); a.Id != "" {
			return a.Label
		}
	}
	return v.Text.AllAccounts
}
func (v view) activeAccountAddress() string {
	if v.AccountFilter != "" {
		return v.account(v.AccountFilter).Address
	}
	return v.Text.SwitchAccount
}

func (v view) historyCaption(id string) string {
	h, ok := v.Histories[id]
	if !ok {
		return ""
	}
	label := ""
	switch h.State {
	case "syncing":
		label = v.Text.HistorySyncing
	case "partial", "error":
		label = v.Text.HistoryPartial
	case "unsupported":
		label = v.Text.HistoryUnsupported
	case "complete":
		label = v.Text.HistoryComplete
	default:
		return ""
	}
	return label + " · " + fmt.Sprintf(v.Text.HistoryCount, h.RetainedMessages)
}

//go:embed video-frames.js
var videoFramesScript []byte

//go:embed video-thumbnails.js
var videoThumbnailsScript []byte

//go:embed cache.js
var cacheScript []byte

//go:embed cache_vendor/dist/esm/index.min.js
var cacheLibrarySource string

const cacheLibraryLicenseNotice = "\n/*! lru-cache 11.2.6. Blue Oak Model License 1.0.0: https://blueoakcouncil.org/license/1.0.0 */\n"

var cacheLibrary = []byte(cacheLibrarySource + cacheLibraryLicenseNotice)

//go:embed cache_vendor/LICENSE.md
var cacheLibraryLicense []byte
