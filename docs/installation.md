# Install Oiê

[Open and share diagnostic logs](diagnostics.md) for desktop, Docker, or Helm.

Open **Conversation details → OMEMO encryption** to turn on encryption for a direct chat or eligible private room. For fingerprints and encrypted attachments, see [OMEMO setup and device verification](local-omemo.md). The same guide
covers private HTTPS upload services and profile recovery.

## Run with Docker

The [GHCR package](https://github.com/araihu/oie/pkgs/container/oie) runs the
engine and browser interface on Linux amd64 and arm64. Start it with a named
volume to retain accounts, SQLite history, and media across container updates.

```sh
docker run -d --name oie \
  --publish 127.0.0.1:8080:8080 \
  --volume oie-data:/data \
  ghcr.io/araihu/oie:v0.0.1-rc.68
```

Open [Oiê in your browser](http://127.0.0.1:8080) and add an existing XMPP
account. This container command is for loopback access. See
[hosting with OIDC and API keys](hosted-auth.md) for internet-facing
configuration. Received videos play in the browser. Oiê loads additional decoders on the device when needed.

To update, pull the image and recreate the container with the same `oie-data`
volume. If the package is private, authenticate to `ghcr.io` with access to
the package before pulling. [GitHub Container Registry authentication](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry).

CI builds and tests both architectures on pull requests and pushes to
`main`. When both container tests pass on `main`, CI publishes
`sha-<commit>` and updates
`:main` if the commit is still the branch tip. Application tags such as
`v0.0.1-rc.68` publish a versioned image after the corresponding source is available on GitHub
Releases. The image carries its source URL and checksum in `/licenses/SOURCE.txt`. `:latest` follows the highest
canonical application version by SemVer, including prereleases. Use the
published digest from the workflow summary to pin an exact image.

## Run on Kubernetes with Helm

The [Oiê chart](../charts/oie) runs the engine and browser interface together.
Use a Kubernetes cluster with persistent storage, Helm and `kubectl`. Install
the [Helm chart release](https://github.com/araihu/oie/releases/tag/helm-v0.2.45)
from GHCR:

```sh
helm upgrade --install oie \
  oci://ghcr.io/araihu/charts/oie --version 0.2.45 \
  --namespace oie --create-namespace --wait --timeout 10m
kubectl --namespace oie port-forward service/oie 8080:80
```

Open [Oiê in your browser](http://127.0.0.1:8080) and connect an existing XMPP
account. The chart starts one pod and stores accounts, SQLite history and media
in a 10 GiB claim using the cluster's default StorageClass. If you already
have a writable claim in the namespace, set `persistence.existingClaim` to
its name. Use one Oiê instance per claim.

The chart version and the application image version follow separate release
cycles. Chart `0.2.45` uses image `v0.0.1-rc.68` by default. To update, select
a newer chart version with `--version` or set `image.tag` to a compatible image.
An update that changes the pod briefly
interrupts access while Kubernetes replaces it. Uninstalling the release
retains its claim. Keep the claim and namespace to reuse the data.

For remote access, enable `hosted.enabled` to require OIDC in the browser and
API keys for engine clients. Helm sets the OIDC configuration in the pod environment
and mounts the client secret from an existing Kubernetes Secret. See
[Ingress and Gateway API configuration](../charts/oie/README.md#remote-access).
Starting with chart `0.2.2`, you can set `httpRoute.timeouts.request` to
`"0s"` to keep live chat events streaming through a Gateway that applies a
request timeout by default. See the [chart configuration](../charts/oie/README.md)
for timeout, image and storage settings.

With hosted authentication enabled, the owner can access the
[Diagnostics viewer](diagnostics.md) after signing in. To use a separate
Diagnostics key with an external authentication proxy, set
`diagnostics.existingSecret` to a Secret containing the `key` entry.

The kubelet probes the pod directly on port 8081. See
[internal probes](hosted-auth.md#configure-internal-probes).

## Desktop installation on macOS and Linux

Oiê's desktop package includes the Go engine, SQLite store and web interface in
one application. In **Settings → General → Engine**, keep **Local** to run
the engine on this device or choose **Remote** to use a hosted engine.
Add an existing XMPP account after launching.

The current release candidate is **v0.0.1-rc.68**. See the
[release notes](releases/v0.0.1-rc.68.md) for changes since rc.67.

Download packages and the installer from
[v0.0.1-rc.68 on GitHub Releases](https://github.com/araihu/oie/releases/tag/v0.0.1-rc.68).
Source installation from the same immutable tag remains available.

## Install a release package

Prebuilt packages require no Go, compiler, headers, Node, Docker or separate
SQLite installation. On Ubuntu 24.04 x86_64, install the runtime libraries
yourself before running the installer:

```sh
sudo apt update
sudo apt install ca-certificates libgtk-4-1 libwebkitgtk-6.0-4 libsoup-3.0-0
```

macOS supplies Cocoa and WebKit.
The installer also needs `curl`, `tar`, `gzip` and either `sha256sum` or
`shasum`. On Ubuntu, install `curl` separately if it is missing.

Save the release installer, then run it as your current user:

```sh
curl --fail --location --proto '=https' --proto-redir '=https' \
  --output oie-install.sh \
  https://github.com/araihu/oie/releases/download/v0.0.1-rc.68/install.sh &&
sh ./oie-install.sh --version v0.0.1-rc.68
```

You can inspect `oie-install.sh` before running the second command. Do not use
`sudo` for the installer. It detects the OS and architecture, downloads the
matching archive over HTTPS and verifies its SHA-256 against `SHA256SUMS` before
extraction. It checks native libraries and prints dependency guidance rather
than installing system packages. It does not remove macOS quarantine attributes.

| Platform | Default installation | Launch |
| --- | --- | --- |
| Ubuntu Linux x86_64 | Executable under `~/.local/bin`, desktop entry/icon/docs under `~/.local/share` | Applications menu or `~/.local/bin/oie-desktop` |
| macOS Apple Silicon | `~/Applications/Oie.app` | Finder or `open "$HOME/Applications/Oie.app"` |

The release installer defaults to its own version. Use `--version VERSION` for another published
release and `--prefix DIR` to choose a different install root. On macOS the
prefix is the parent of `Oie.app`; on Linux it contains `bin` and `share`.
For example:

```sh
sh ./oie-install.sh --version v0.0.1-rc.68 --prefix "$HOME/Apps/Oie desktop"
sh ./oie-install.sh --help
```

The release assets are:

| Asset | Contents |
| --- | --- |
| `oie_v0.0.1-rc.68_darwin_arm64.tar.gz` | `Oie.app` bundle with executable, resources and licenses |
| `oie_v0.0.1-rc.68_linux_amd64.tar.gz` | Executable, desktop entry, icon and documentation in `bin`/`share` |
| `oie_v0.0.1-rc.68_<platform>_source.tar.gz` | Corresponding source and build instructions for each binary |
| `install.sh` | Per-user installer for both targets |
| `SHA256SUMS` | SHA-256 checksums for the archives, installer and receipt |
| `packaging-receipt.json` | Source/tooling revisions, archive hashes, platform build metadata and verification scope |

Both archives are built from the immutable `v0.0.1-rc.68` tag. The receipt
records the application and packaging revisions, and `build-info.json` inside
each package identifies its application source.

The current packaging recipe produces a platform-specific archive of the
[corresponding source](release-source.md) for publication with each binary.

### macOS first open

The bundle has an ad-hoc signature. It is not Developer ID signed or notarized.
If macOS blocks the first launch, try opening the app once, then follow
[Apple's first-open procedure](https://support.apple.com/en-us/102445) in System
Settings, Privacy & Security, using Open Anyway for this app. The installer
does not disable Gatekeeper. The current flat app icon remains in this version;
desktop icon variants are backlog B24.

## Install Oiê with APT

The Arai Hû archive targets Trisquel 12 and Ubuntu 24.04 on x86_64
(`amd64`). Install its [APT source file](https://araihu.github.io/oie/apt/oie.sources)
once. The file embeds the archive's public signing key and scopes it to this
repository.

```sh
curl -fL -o oie.sources https://araihu.github.io/oie/apt/oie.sources && \
  sudo install -m 0644 oie.sources /etc/apt/sources.list.d/oie.sources && \
  sudo apt update && sudo apt install oie
```

Open Oiê from the applications menu or run `oie-desktop`. The archive includes
prereleases as well as stable releases. To update after adding the repository,
quit Oiê and run:

```sh
sudo apt update && sudo apt upgrade oie
```

`sudo apt remove oie` removes the application and keeps its user profile.

The public archive was verified with APT on fresh x86_64 installations of
Trisquel 12 and Ubuntu 24.04 under emulation. Both installed `0.0.1~rc.3-1`,
resolved the executable's shared libraries and ran `oie-desktop --help`.
Both distributions also upgraded directly from `0.0.1~rc.5-1` to
`0.0.1~rc.7-1` using the existing APT source on emulated x86_64 systems.

After publishing a SemVer desktop tag, the release workflow automatically starts
the APT workflow on the default branch. That workflow signs the index, deploys
it to GitHub Pages and verifies a download through the public APT source.
GitHub Pages serves the three most recent indexed
releases, ranked by SemVer. The first publication can bootstrap from a public
release that provides the Linux binary and its corresponding source archive.
The `apt-signing` environment provides `OIE_APT_SIGNING_KEY` with only the
archive signing subkey. The same archive key signs the RPM, pacman and Flatpak
repositories published in the same GitHub Pages deployment. The primary key
fingerprint is pinned in
[`packaging/apt/fingerprint`](../packaging/apt/fingerprint).

## Package-manager builds

The packaging workflow prepares Homebrew recipes for macOS Apple Silicon and
Linux x86_64, a Flatpak bundle for Linux x86_64, and native DEB, RPM and pacman
packages. It reuses the executables from the selected release and verifies both
archive checksums before packaging. The packages retain the release's license
notices and source links. For releases with [corresponding source archives](release-source.md),
the build also verifies those archives against the published checksum list.

### Install with DNF on Fedora

On Fedora x86-64, add the Arai Hû repository once and install `oie`. DNF
verifies the signatures on the index and the package.

```sh
curl -fLO https://araihu.github.io/oie/rpm/oie.repo
sudo install -m 0644 oie.repo /etc/yum.repos.d/araihu-oie.repo
sudo dnf install oie
```

DNF can show the primary key fingerprint `CA0A 410F B344 E22A B7FB 8011 21CB CCC4 11B0 03A9`
or the signing subkey fingerprint `6F0E BFC3 6E8C 5123 0700 447A 8BA9 F980 6488 4A57`.
Check the fingerprint before accepting the key. To update, quit Oiê and run
`sudo dnf upgrade --refresh oie`.

### Install with pacman on Arch Linux

On Arch Linux x86-64, download the archive key and check that `gpg` shows the
fingerprint `CA0A 410F B344 E22A B7FB 8011 21CB CCC4 11B0 03A9`. Then add it to
pacman's keyring and sign it locally.

```sh
curl -fLO https://araihu.github.io/oie/oie-archive-keyring.asc
gpg --show-keys --fingerprint oie-archive-keyring.asc
sudo pacman-key --add oie-archive-keyring.asc
sudo pacman-key --lsign-key CA0A410FB344E22AB7FB801121CBCCC411B003A9
```

Add this section to `/etc/pacman.conf` after the Arch Linux repositories.

```ini
[araihu-oie]
SigLevel = Required
Server = https://araihu.github.io/oie/pacman/$arch
```

Run `sudo pacman -Syu araihu-oie/oie` to install. For later updates, quit Oiê
and run `sudo pacman -Syu`.

### Install with Flatpak

Add the Arai Hû remote for the app and Flathub for its GNOME runtime. The
`.flatpakrepo` file configures signature verification for the Oiê remote.

```sh
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak remote-add --user --if-not-exists araihu-oie https://araihu.github.io/oie/flatpak/oie.flatpakrepo
flatpak install --user araihu-oie com.araihu.oie
```

To switch an existing `com.araihu.oie` bundle installation to this remote, quit
Oiê and use `flatpak install --user --reinstall araihu-oie com.araihu.oie`.
Your profile stays in the same data directory. To update from the remote, quit
Oiê and run `flatpak update --user com.araihu.oie`.

### Install release files directly

Download the package for your platform from the assets of a release built by
the **Desktop release** workflow. The following commands use `v0.0.1-rc.28`
as a filename example.

| Platform | Install from the directory containing the package |
| --- | --- |
| Ubuntu 24.04 x86_64, APT | `sudo apt install ./oie_v0.0.1-rc.28_linux_amd64.deb` |
| Fedora x86_64, DNF | `sudo dnf install ./oie-0.0.1.rc.28-1.x86_64.rpm` |
| Arch Linux x86_64, pacman | `sudo pacman -U ./oie-0.0.1rc.28-1-x86_64.pkg.tar.zst` |
| Linux x86_64, Flatpak | `flatpak install --user ./oie-v0.0.1-rc.28-x86_64.flatpak` |

The new bundle uses the GNOME 51 runtime from Flathub. Bundles through rc.8
use GNOME 50. If you have not enabled Flathub
for your user, add it before installing:

```sh
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
```

After installing a bundle built with `com.araihu.oie`, run
`flatpak run com.araihu.oie` or open Oiê from the applications menu. Its profile
is in `~/.var/app/com.araihu.oie/data/oie`. Bundles through `v0.0.1-rc.8` use
`org.araihu.oie` and `~/.var/app/org.araihu.oie/data/oie`.

To move from the older Flatpak, quit both copies of Oiê. If the new profile
directory does not exist, copy the complete old profile before first launch:

```sh
old_profile="$HOME/.var/app/org.araihu.oie/data/oie"
new_data="$HOME/.var/app/com.araihu.oie/data"
if [ -d "$old_profile" ] && [ ! -e "$new_data/oie" ]; then
  mkdir -p "$new_data" && cp -a "$old_profile" "$new_data/oie"
fi
```

For a native Linux or Homebrew installation, the existing profile is under the
normal XDG data location. Copy the complete profile with Oiê closed if you
want to use it with Flatpak.

Homebrew needs the generated `Casks/` and `Formula/` directories at the root of
a Git tap. With that tap added, use its fully qualified package name:

```sh
# macOS Apple Silicon
brew install --cask araihu/oie/oie

# Linux x86_64 with compatible system GTK 4, WebKitGTK 6 and libsoup 3
brew install --formula araihu/oie/oie
```

The public tap is `araihu/homebrew-oie`. To use generated files locally, commit the generated directories in a local Git repository, then run
`brew tap oie-local/packaging /absolute/path/to/local-tap` and substitute
`oie-local/packaging/oie` in the installation commands. On Linux, install the
system runtime libraries first. On Ubuntu, use the runtime package list above.
The macOS cask follows the same [first-open procedure](#macos-first-open).

Quit Oiê before installing an update. For a local package or bundle, install
the newer file with the same manager. To remove the app, use
`sudo apt remove oie`, `sudo dnf remove oie`, `sudo pacman -R oie`,
`flatpak uninstall --user com.araihu.oie` or `brew uninstall oie` for the
channel you used. For older Flatpak bundles, use `org.araihu.oie`. These commands
retain the user profile.

### Build and distribute

Push a version tag such as `v0.0.1` or `v0.0.1-rc.3` from a commit that contains
the **Desktop release** workflow. Use `vMAJOR.MINOR.PATCH` with an optional
SemVer prerelease suffix. It builds the macOS and Linux binaries and
corresponding source. The macOS job uses the pinned Wails CLI to assemble
`Oie.app` and generate the icon, then signs the bundle ad hoc and archives it.
Each platform installs and launches its binary and
rebuilds from the source archive with Go module downloads disabled. The
workflow then builds the native packages, Flatpak bundle and Homebrew recipes.
It uploads all assets and `SHA256SUMS` to a draft and verifies GitHub's asset
digests before publishing. The release notes link directly to both source
downloads. Tags with a SemVer prerelease suffix are marked as prereleases.
Use a new tag for changed release assets. To rehearse the build and checks on a
branch, run `gh workflow run desktop-packages.yml --ref BRANCH -f verify_only=true`.
The rehearsal uploads the verified assets to the workflow run. If publishing
fails after the package build succeeds, resume from those verified artifacts
with `gh workflow run desktop-packages.yml --ref main -f resume_tag=TAG -f resume_run=RUN_ID`.

After publishing the verified desktop assets, the release workflow starts
[Homebrew publication](../.github/workflows/publish-homebrew.yml) on `main`.
It dispatches the [tap workflow](https://github.com/araihu/homebrew-oie/blob/main/.github/workflows/sync.yml),
which checks the recipe archive against `SHA256SUMS` and updates the cask and
formula together. The tap's scheduled sync also picks up published releases.
Maintainers can run `gh workflow run publish-homebrew.yml --ref main` to retry
the dispatch. The Arai Hû Assets Distribution GitHub App must be installed on
`araihu/homebrew-oie` with Actions write access. The dispatch uses the existing
app credentials and requests a token scoped to that repository and permission.

The same desktop release starts [Linux repository publication](../.github/workflows/publish-apt.yml)
on `main`. It downloads the RPM, pacman package and Flatpak bundle from the
newest published desktop release that contains all three, verifies each
against `SHA256SUMS`, and signs their indexes and payloads. GitHub Pages serves
the repositories together with APT. To retry a deployment, run
`gh workflow run publish-apt.yml --ref main`.

To build the package-manager files from existing release assets locally with
Python 3.10+ and Go 1.27.4+, run:

```sh
version=v0.0.1-rc.1
gh release download "$version" --repo araihu/oie --dir "dist/$version/assets" \
  --pattern SHA256SUMS --pattern 'oie_*_darwin_arm64*.tar.gz' --pattern 'oie_*_linux_amd64*.tar.gz'
mkdir -p bin
GOBIN="$PWD/bin" GOWORK=off go install github.com/goreleaser/nfpm/v2/cmd/nfpm@v2.49.2
python3 scripts/package-distribution.py --version "$version" \
  --assets "dist/$version/assets" --output "dist/packages/$version" --nfpm "$PWD/bin/nfpm"
```

The output directory must be new. Add `--recipes-only` to generate the
Homebrew and Flatpak recipes without nFPM. Build the Flatpak on Linux x86_64
with `flatpak-builder` and `appstreamcli` installed and Flathub enabled:

```sh
packages="dist/packages/$version"
flatpak-builder --user --install-deps-from=flathub --disable-rofiles-fuse \
  --state-dir=dist/flatpak-state --repo=dist/flatpak-repo \
  --force-clean dist/flatpak-build "$packages/flatpak/com.araihu.oie.json"
flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo \
  dist/flatpak-repo "$packages/oie-$version-x86_64.flatpak" com.araihu.oie
```

The Flatpak and pacman packages can be installed directly with the commands
above. For Flathub publication status and the offline build check, see
[Flathub distribution](#flathub-distribution). AUR submission is separate from
the GitHub Release. The native package filenames and metadata distinguish
prereleases so the eventual stable release sorts after the corresponding RC.
GitHub releases marked immutable require a new release to attach new assets.

## Flathub distribution

Oiê currently distributes its Flatpak bundle through GitHub Releases. The
desktop release CI also checks that the corresponding Linux source archive
builds offline in the GNOME SDK. It verifies shared libraries and runs
`oie-desktop --help` in the GNOME Platform runtime. To run the same check on
x86_64 Linux, install the GNOME 51 SDK and Platform and the Freedesktop
Go SDK extension. Verify the source archive against `SHA256SUMS` and run:

```sh
flatpak install --user flathub org.gnome.Sdk//51 org.gnome.Platform//51 \
  org.freedesktop.Sdk.Extension.golang//26.08
bash tests/packaging/smoke_flatpak_source.sh oie_v0.0.1-rc.7_linux_amd64_source.tar.gz
```

The Flatpak ID is `com.araihu.oie`. The first Flathub submission needs a stable
release and a maintainer-authored manifest that builds from source. Use the
stable tag and checksum when writing that manifest. The upstream AppStream
template includes the release version, date and release notes link from the
package build. The CI check compiles the Go application with vendored modules
and uses the embedded browser assets from the release source archive. Review
how those JavaScript and WebAssembly assets are built for the submission.
[Flathub submission requirements](https://docs.flathub.org/docs/for-app-authors/requirements)

Once the app is accepted, Flathub's External Data Checker can track the
published `*_linux_amd64_source.tar.gz` assets and open update PRs. Its source
query needs to select desktop releases by their SemVer tag and archive name,
since the same GitHub repository also publishes `cli/` releases. Stable tags
go to the stable channel. Prereleases can go to a separate beta branch after
acceptance. Flathub starts a build after merging an update and handles signing
and publication. Automatic merging requires Flathub approval.
[Flathub maintenance](https://docs.flathub.org/docs/for-app-authors/maintenance)

## Platforms and verified scope

| Target | Current evidence |
| --- | --- |
| macOS Apple Silicon, `darwin/arm64` | The actual ad-hoc signed archive installed into a path containing spaces on macOS 26.6.2. LaunchServices opened the bundle and initialized SQLite. Reinstallation preserved the profile and signature. The build toolchain is recorded in the packaging receipt. |
| Ubuntu 24.04 x86_64, `linux/amd64` | The actual amd64 archive installed and displayed the Oiê interface in a fresh Ubuntu 24.04 runtime container under emulation, without Go, a compiler or development headers. Ctrl+Q exited cleanly. Reinstallation preserved SQLite identity and retained files. |

These are test environments, not a promised minimum OS version. Other Linux
distributions need matching GTK 4, WebKitGTK 6 and libsoup 3 libraries, plus a
compatible C runtime. A compiled Linux executable is not a universal binary
for every distribution. Windows, Intel Macs, 32-bit Linux and other Linux
architectures are outside the initial Oiê validation matrix.

Check the machine and Go target before building from source:

```sh
uname -m
go version
go env GOOS GOARCH
```

Apple Silicon commonly reports `arm64`; Linux x86_64 reports `x86_64`, while
Go calls that architecture `amd64`. Build on the target OS with its native
toolchain. Setting `GOOS` or `GOARCH` alone is insufficient for this CGO build.

## Build dependencies versus runtime dependencies

| Dependency | Needed to compile/install from source | Needed to run an already built executable |
| --- | --- | --- |
| Go 1.27.4 or newer | Yes, as declared in `go.mod`. Install from the [official Go instructions](https://go.dev/doc/install). | No. |
| Git | Yes for checkout installation and the direct GitHub download used below. | No. |
| C compiler and native SDK/headers | Yes. CGO must be enabled. | No compiler or headers required; system runtime libraries remain necessary. |
| Xcode Command Line Tools | Yes on macOS. | No. Cocoa and WebKit come with macOS. |
| `pkg-config` | Yes on Linux. | No. |
| GTK 4, WebKitGTK 6 and libsoup 3 | Development packages on Linux. | Shared runtime libraries on Linux. APT installs their transitive dependencies. |
| System CA trust | Yes for HTTPS source/module downloads. | Yes for trusted TLS connections. Ubuntu provides `ca-certificates`; macOS supplies system trust. |

Source installation does not require the Wails CLI, Node/npm, Docker, Dagger,
code-generation tools or a separate SQLite installation. Generated files and
frontend assets are committed; the application includes its SQLite driver.
Make is needed only when choosing a `make` target. Docker and Node are used by
development/test workflows, documented in [local CI](local-ci.md).

## Build from source on Ubuntu 24.04 x86_64

Install Go 1.27.4 or newer first, then install the native build dependencies:

```sh
sudo apt update
sudo apt install git ca-certificates build-essential pkg-config \
  libgtk-4-dev libwebkitgtk-6.0-dev libsoup-3.0-dev
```

Confirm that the development packages are discoverable:

```sh
pkg-config --modversion gtk4 webkitgtk-6.0 libsoup-3.0 gio-unix-2.0
```

This must print versions for each library. A missing `.pc` file generally means
the development package is absent; installing only the runtime package does
not supply that file. The [Ubuntu WebKit development package](https://packages.ubuntu.com/noble/libwebkitgtk-6.0-dev)
also depends on libsoup development files; the command above lists both
explicitly to match the errors observed during installation.

Check out the release you want to install. Run `go install` from that checkout
so Go uses the XMPP fork pinned by the project:

```sh
git clone --branch v0.0.1-rc.25 https://github.com/araihu/oie.git
cd oie
mkdir -p "$HOME/.local/bin"
GOBIN="$HOME/.local/bin" GOFLAGS= GOWORK=off CGO_ENABLED=1 \
  go install -tags production ./cmd/oie-desktop
```

Do not run `go install` with `sudo`. The application and its data belong to
the current user. The commands above leave dependency installation under the
user's control; Oiê does not invoke APT or install system packages itself.

### Linux runtime libraries

On a separate Ubuntu 24.04 machine receiving a compatible prebuilt executable,
the main runtime packages are:

```sh
sudo apt update
sudo apt install ca-certificates libgtk-4-1 libwebkitgtk-6.0-4 libsoup-3.0-0
```

If you installed the development packages, their runtime dependencies are
already present. WebKit's [runtime package dependencies](https://packages.ubuntu.com/noble/libwebkitgtk-6.0-4)
include JavaScriptCore and libsoup; GTK/GLib and related dependencies are
resolved by APT.

Run inside a working graphical desktop session with its display and session
D-Bus. A bare SSH shell or headless container is not a desktop session. Xvfb,
xdotool, scrot and `dbus-x11` are CI harness tools, not additional dependencies
that every desktop user must install. Runtime video format support depends on
the platform WebView and available codecs.

## Build from source on macOS Apple Silicon

Run these commands in Terminal on the Mac, rather than inside a Linux VM.
Install Go 1.27.4 or newer and the Xcode Command Line Tools. If the command-line
tools are not installed:

```sh
xcode-select --install
```

Check the active tools:

```sh
xcode-select --print-path
xcrun --find clang
go version
```

Install for the current user with matching compilation and linker targets:

```sh
git clone --branch v0.0.1-rc.25 https://github.com/araihu/oie.git
cd oie
mkdir -p "$HOME/.local/bin"
GOBIN="$HOME/.local/bin" GOFLAGS= GOWORK=off CGO_ENABLED=1 \
  MACOSX_DEPLOYMENT_TARGET=13.0 \
  CGO_CFLAGS="-O2 -g -mmacosx-version-min=13.0" \
  CGO_LDFLAGS="-O2 -g -mmacosx-version-min=13.0" \
  go install -tags production -ldflags='-extldflags=-mmacosx-version-min=13.0' \
  ./cmd/oie-desktop
```

These flags avoid the observed mismatch between macOS compilation targets and
the final link target. They are not evidence that Oiê runs on macOS 13; the
native runtime was tested on macOS 26.6.2. Keep any required custom compiler
flags when adapting this command to a separately configured toolchain.

The executable uses macOS Cocoa/WebKit frameworks. Running it does not require
Go, Xcode, GTK or a separately installed WebKit runtime. This source command
produces an executable, rather than the release's Finder/Applications bundle.

Building the release bundle with `scripts/package-desktop.sh` also requires
Python 3.11+ on `PATH` as `python3`. The source archive checksum uses
`hashlib.file_digest`. Packaging on Apple Silicon failed with Python 3.9
and passed with 3.12.

## Launch a source installation

Both installation commands above select the same explicit output directory:

```sh
"$HOME/.local/bin/oie-desktop"
```

To launch by name in the current shell:

```sh
export PATH="$HOME/.local/bin:$PATH"
oie-desktop
```

To retain that PATH change, add it to the appropriate shell startup file, such
as `~/.zshrc` or `~/.profile`. If you omitted `GOBIN` when installing, inspect
`go env GOBIN GOPATH`: a nonempty `GOBIN` selects the install directory;
otherwise it is normally `$(go env GOPATH)/bin`.

Closing the window hides it and keeps the engine running. Use Quit or
`Cmd/Ctrl+Q` to stop the app. Reopening the same profile shows the existing
instance. The desktop profile is separate from the browser live preview.

## Install from a checkout instead

For development, or when editing the source:

```sh
git clone --single-branch --branch v0.0.1-rc.3 https://github.com/araihu/oie.git
cd oie
```

Use the installation command for your platform above, replacing its final
`github.com/araihu/oie/cmd/oie-desktop@v0.0.1-rc.3` argument with
`./cmd/oie-desktop`. Keep the macOS compilation/linker flags. A checkout install
does not need the `GONOPROXY` exception for Oiê itself.

The remote commit installation and fresh-checkout installation were both
verified on the Mac. Build and integration details remain in
[the desktop host documentation](desktop.md).

## Video previews and playback

Current source builds generate video previews in the browser or desktop WebView
and try native playback first. The app bundles a browser-side player and video decoders for received files that need them. The browser downloads these components on demand from the Oiê instance. The engine still uses a cached
or supplied preview image when available. No FFmpeg executable is required.
The `--ffmpeg` option was removed. Installers built from earlier releases may
still offer FFmpeg for their server-generated thumbnails.

## Data, updates and removal

| Platform | Default profile directory |
| --- | --- |
| macOS | `~/Library/Application Support/Oiê` |
| Linux | `$XDG_DATA_HOME/oie` when `XDG_DATA_HOME` is absolute; otherwise `~/.local/share/oie` |

The profile contains the engine's database, credentials and retained media.
It stays separate from the executable. `--data-dir /absolute/path/to/profile`
selects another profile. Do not copy a running database to move a profile;
quit first. For an existing hosted engine, see **Settings → General → Engine** in
[desktop runtime options](desktop.md#runtime-options); this is not device sync.

Updates are manual. Quit the app, choose a published version and run the saved
installer again with the same prefix. It stages replacements and restores the
previous installation on a detected update failure. For a source installation,
check out the desired release tag and rerun `go install` from that checkout.
Both methods preserve the separate profile.

When startup needs to upgrade an existing SQLite database, Oiê saves a copy
under `private/migration-backups/` in the profile first. The filename starts with
`oie-before-v` and includes the previous schema version and a UTC timestamp.
Allow disk space for a second copy of the database. If Oiê cannot save the
backup, startup stops before applying the migration. The copies contain the
database, and the media files stay in the profile. Backups are retained across
updates and are deleted when you use **Delete all data** under **Settings →
General → Destructive actions**.

### Create and verify a manual backup

From a checkout that includes the backup commands, build the engine binary with
`make build`. Quit Oiê or stop the hosted engine before exporting that profile.
The export acquires the same profile lock as the engine and reads the database
without migrating it.

```sh
bin/oie backup create --data-dir "/path/to/profile" --output "$HOME/oie-backup.zip"
bin/oie backup verify "$HOME/oie-backup.zip"
```

Add `--include-media` to copy available managed media and staged attachments.
The ZIP contains account details, messages, and pending compositions. Keep it
in a private location. Connection credentials, hosted credentials and room
passwords are omitted. The command creates a private file and refuses to
overwrite an existing backup. Verification checks the SQLite schema, database
integrity and each entry's SHA-256 checksum. It reports the account,
conversation, message, pending send and media counts.

### Restore into an existing profile

Quit Oiê or stop the hosted engine before restoring. The restore command
verifies the archive, keeps the destination's identity and applies the changes
in one transaction. Existing removals, retractions and retention rules remain
in force. The restore also keeps removals made through a device's download
cleanup. Two profiles of the same XMPP account can recognize a shared message by a verified room stanza ID or a matching ID from the same server archive. Oiê retains both references when available. A possible duplicate without a shared verified reference, or a conflict between references, stops the restore. The error identifies the affected records when available. You can inspect the ZIP in a separate empty profile with the same restore command.

```sh
bin/oie backup restore --data-dir "/path/to/profile" "$HOME/oie-backup.zip"
bin/oie backup pending --data-dir "/path/to/profile"
```

Restored sends stay paused across restarts. If a later backup brings evidence
of an attempt, cancellation or submission, Oiê preserves that evidence and
does not dispatch the older intent. Review the destination, message,
schedule and original send state in the pending list. To discard a recovered
send, use the message and revision IDs from that list.

```sh
bin/oie backup discard --data-dir "/path/to/profile" --message-id ID --revision-id REVISION
```

When you have confirmed that a recovered send was never transmitted, resume it
from its original engine. A different engine, an earlier attempt, local
delivery or cancellation evidence, or an unavailable attachment prevents
resuming. Opening a room on the destination restores access to its composer.

```sh
bin/oie backup resume --data-dir "/path/to/profile" --message-id ID --revision-id REVISION --confirm-not-sent
```

An overdue schedule becomes eligible when the original engine next runs and
can send. See [merge semantics](oie-spec.md#12-backup-and-merge-restore).

If the desktop window does not open after an update, start Oiê from a
terminal to see the error. For the default macOS app, run
`~/Applications/Oie.app/Contents/MacOS/oie-desktop`. On Linux, run
`oie-desktop` from the installation directory or use
`flatpak run com.araihu.oie` for Flatpak. If the log reports a backup failure,
free space or check write access to the profile, then try again.

To uninstall a default Linux release installation, quit the app and remove only
these application files:

```sh
rm -f "$HOME/.local/bin/oie-desktop" \
  "$HOME/.local/share/applications/org.araihu.oie.desktop" \
  "$HOME/.local/share/icons/hicolor/512x512/apps/org.araihu.oie.png"
rm -rf "$HOME/.local/share/doc/oie"
```

For the default macOS bundle, quit and remove `~/Applications/Oie.app` in Finder.
A source installation instead has only the executable at
`~/.local/bin/oie-desktop`. If you selected a custom prefix, remove those same
application paths under that prefix. Keep the profile containing history,
credentials, media and preferences unless you explicitly choose to delete it.

See [package-manager builds](#package-manager-builds) for other installation
channels. Automatic in-app updates remain backlog B23.

## Installation issues observed on 2026-11-10

| Symptom | Cause and resolution | Verification |
| --- | --- | --- |
| `invalid version: disallowed version string` with `@codex/wails-integration` | The branch name contains a slash that Go rejects as a version query. Use the published commit hash, or clone the branch with Git and install the local package. | Reproduced; hash resolution and installation verified. |
| `loading deprecation ... no matching versions for query "latest"` | Go queries latest-module metadata even for a requested hash. Remote `main` initially contained only the specification, without `go.mod`. The already integrated main was published at `115e8eb`; the proxy continued returning the earlier missing-version result. The inline `GONOPROXY=github.com/araihu/oie` setting fetches only Oiê directly from GitHub, keeps checksum verification and leaves persisted Go settings unchanged. | Full remote installation passed on macOS. On the user's Linux machine, module downloads then succeeded and compilation reached the missing-library errors below. |
| `gtk4`, `webkitgtk-6.0` or `libsoup-3.0` not found by `pkg-config` | Install the Ubuntu development packages listed above and rerun the version check. Runtime libraries alone are insufficient to compile. Existing downloaded Go modules are reused on retry. | Reproduced locally and reported by the Linux tester. The Ubuntu CI lane builds with development packages; the tester's retry is not yet confirmed. |
| macOS `ld: warning: object file ... was built for newer macOS version ... than being linked` | Native objects and the linker used different deployment targets. Warnings alone did not prevent installation. Use all macOS compilation/linker settings above. | Native build and source installation passed without these warnings; Mach-O metadata reports a 13.0 deployment target. |

If diagnosing another Linux machine, retain `cat /etc/os-release`, `uname -m`,
`go version`, `go env GOOS GOARCH CGO_ENABLED` and the exact error. A distro name
or installation attempt alone does not establish runtime support. Do not
suggest `PKG_CONFIG_PATH` changes before checking whether the required
development package is actually installed.

Plain `go install` requires CGO to be enabled; the examples set it explicitly.
The Makefile uses the `server` tag for headless checks, so native install
commands explicitly clear `GOFLAGS` and use `-tags production`. The pinned
prerelease tag is intentional so the example selects a repeatable version.

For a release, verify `go install` from the release checkout on both targets, native
runtime behavior and installation from a clean machine. A successful
`go list -m` only proves module resolution. See
[desktop verification](desktop.md#verification) for existing native coverage and
its limits. Keep this guide current as installation testing continues.

Platform dependency references are [Wails installation](https://v3.wails.io/getting-started/installation/),
the Ubuntu package pages linked above and the
[Go module environment reference](https://go.dev/ref/mod#environment-variables).

## Install oiectl

Choose an `oiectl` release with a `cli/vX.Y.Z` tag on
[GitHub Releases](https://github.com/araihu/oie/releases). Download the archive
for Linux x86-64 or macOS Apple Silicon, verify it against `SHA256SUMS`, and
place the extracted `oiectl` executable on your `PATH`. Each release also
includes its exact `go install` command and the engine spec tag it was built
from. Run `oiectl --version` to see both the CLI version and its spec tag.

## Operating the engine without a web interface

For automation against a loopback data API, build the server and generated CLI:

```sh
make build build-cli
bin/oie -role local -data-only -listen 127.0.0.1:18090 -data-dir ./data-cli
bin/oiectl --server http://127.0.0.1:18090 --output json system engine
bin/oiectl --server http://127.0.0.1:18090 --output json system health
```

Run the two CLI commands in another terminal while the engine is running.
`-data-only` is supported by `local` and `hosted`; the default still serves the
web interface. The CLI's API base URL can also come from `OIECTL_SERVER`.
Credentials belong in `--body-stdin` or a private `--body-file`, not shell
arguments. Use `--output raw` for binary downloads.
`events stream` writes SSE frames as they arrive. The request timeout defaults
to one minute. Set `--timeout` and `--max-output-bytes` for longer or larger streams.
Transport failure, timeout or cancellation returns exit 3, including after
partial output. Keep only fully consumed/applied SSE IDs and explicitly resume
with `--last-event-id`. Reconnect by running the command again.

```sh
bin/oiectl events stream
bin/oiectl events stream --timeout 10m --last-event-id ENGINE_UUID:SEQUENCE
```

HTTP failures exit with code 4 and print to stderr. When the API returns a
Problem Details code declared in the contract, the CLI includes it in the
diagnostic. The CLI prints its matching catalog link on the next stderr line.

```text
HTTP 409 Conflict (idempotency_conflict)
Documentation: https://github.com/araihu/oie/blob/main/docs/engine-api-problems.md#idempotency_conflict
```

With `--output json`, an HTTP failure writes one Problem Details object to
stderr and leaves stdout empty. The exit code is still 4. The diagnostic
includes the HTTP status and validated problem metadata. If the API response
has no recognized Problem Details, the object uses `about:blank` and the HTTP
status title.

Usage and transport failures emit a Problem Details object on stderr and
leave stdout empty. The object has `type`, `title`, `detail`, `code`,
`exitCode`, and `documentation`. HTTP `status` is omitted for these local
failures.

| Type URN | Title | Code | Exit code |
| --- | --- | --- | --- |
| [`urn:cli:oiectl:problem:usage_error`](engine-api-problems.md#usage_error) | Invalid command usage | `usage_error` | 2 |
| [`urn:cli:oiectl:problem:transport_error`](engine-api-problems.md#transport_error) | Transport error | `transport_error` | 3 |

Transport failures include timeouts, cancellations, truncated problem
response bodies, and a requested `--response-header` missing from a
successful response.

See [the engine API policy](engine-api-policy.md) and
[CLI verification](engine-api-cli-verification.md) for scope and fixture commands.

### oiectl commands

Append `--help` to a group to see its commands. Run
`oiectl messages send --help` or `oiectl accounts avatars download --help`
for flags and examples.
Some reads end with the resource name, as in `system engine`. Subgroups
with related actions include `accounts avatars` and `conversations rooms`.
Commands that change state identify the action, as in `conversations
preferences set` or `messages outbox cancel`.
Update scripts that use earlier command names to the names below.

| Group | Commands |
| --- | --- |
| `accounts` | `capabilities`, `connect`, `connection`, `contacts`, `disconnect`, `get`, `history`, `list`, `register` |
| `accounts avatars` | `download`, `list` |
| `conversations` | `details`, `get`, `list`, `mentions`, `open` |
| `conversations preferences` | `set` |
| `conversations reads` | `get`, `mark` |
| `conversations rooms` | `join`, `leave`, `status` |
| `conversations rooms archive` | `request`, `set`, `status` |
| `events` | `stream` |
| `messages` | `author`, `context`, `get`, `list`, `revisions`, `search`, `send` |
| `messages edits` | `get`, `submit` |
| `messages edits targets` | `get`, `latest` |
| `messages outbox` | `cancel` |
| `messages reactions` | `command`, `get`, `list`, `set` |
| `messages stars` | `get`, `list`, `set`, `states` |
| `operations` | `get` |
| `previews` | `get`, `list`, `refresh` |
| `previews images` | `download`, `request` |
| `previews thumbnails` | `get`, `request` |
| `shared content` | `download`, `list` |
| `system` | `engine`, `health`, `reset` |

List avatar metadata by account and use the returned `imageHash` to download
the PNG.

```sh
bin/oiectl accounts avatars list --account-id ACCOUNT_UUID --output json
bin/oiectl accounts avatars download --hash IMAGE_HASH --output raw > avatar.png
```

`messages stars states` checks the star state of selected message IDs.
`messages stars list` returns the starred messages themselves.

`conversations rooms archive status` reads recovery settings and progress.
Use `set` to change the recovery mode and `request` for a bounded archive read.
`system reset` permanently deletes the selected engine's data. It requires a
JSON body containing the current `engineId` and `"confirmation": "delete"`.

Use `--output raw` for `accounts avatars download`, `previews images download`
and `shared content download`. Use
`previews images request` to request retention of an original image on
the engine. The response contains the download state. The CLI also
provides `help` and `completion`.

### Outgoing audio and video

The web UI serves the bundled single-threaded FFmpeg.wasm encoder on demand.
Desktop, hosted and source builds use the same browser assets. The browser
caches the versioned codec files for reuse. Preparation takes place on the
sending device. XMPP upload limits still apply to the prepared attachment.
