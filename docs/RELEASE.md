# Publishing a GitHub release

2026-12-26: CI now runs macOS x64, macOS arm64, and the iOS IPA sequentially on a single `macos-15-intel` runner (`macos-and-ios`), and `release-mac` builds both DMGs on one `macos-15-intel` runner, avoiding GitHub's `macos-latest` ARM64 outage and parallel macOS runner contention. GitHub Actions fetches npm and Electron from official endpoints instead of China mirrors. You can also retry only macOS DMGs onto an existing tag with `targets=macos`.

2026-12-26: Starting with `4.4.0`, every release must include written release notes at `docs/release-notes/vx.y.z.md`. `.github/workflows/tag-release.yml` checks that the file exists alongside the `CHANGELOG.md` section before tagging, and `.github/workflows/release.yml` publishes it directly as the GitHub Release body.

2026-11-05: The Android job also uploads `Phevere-x.y.z-android.apk.sha256` beside the APK, in the same sha256sum format. The phone's updater uses it the same way when the API is rate-limited, and a `targets=android` retry replaces it with the APK.

2026-11-04: The Windows jobs and the Linux job also upload a `.sha256` file beside each installer and package, in sha256sum format (`<hash>  <file name>`). The in-app updater reads GitHub's own asset digest from the API, but GitHub allows 60 unauthenticated API requests an hour per IP address, and shared or VPN addresses often use them up. The updater then reads the latest version from the `releases/latest` redirect and checks the download against this file, so a release without it can only update through the API. A retry that replaces an installer replaces its `.sha256` as well.

2026-11-03: The Windows x64 job also uploads and attests `Phevere-OCR-PP-OCRv4.tar.gz`, the OCR pack that installers no longer include (`scripts/make-ocr-pack.js`). The app downloads it from the release, so every tag must carry it; a `windows-x64` retry replaces it too. The upgrade check now also requires that OCR models installed by an older version survive the upgrade and that a fresh install has none.

2026-10-25: Tags also build Linux deb, rpm and AppImage for x64 (`ubuntu-22.04`) and arm64 (`ubuntu-22.04-arm`). Rebuild only those onto an existing tag with `targets=linux`.

2026-10-29: A Windows x64 release can be retried alone with `targets=windows-x64`.

2026-10-14: A Windows ARM64 release can be retried alone with `targets=windows-arm64`.

2026-10-14: Windows builds wrap the NSIS upgrade backend with the illustrated native setup frontend. Selected audio models download before setup finishes. Local builds require the Windows .NET Framework compiler and WPF assemblies, which are also present on the GitHub Windows runners.

2026-10-14: Windows uploads require the installer upgrade check to pass. The check upgrades the previously published build at its actual recorded path and verifies the notebook and settings. If the older installer uses a different folder, the check then uninstalls that fixture and installs the current build in a custom folder with spaces without deleting user data. Same-version replacement, component choices, and running-app shutdown are checked there.

```mermaid
flowchart LR
  A[Build Setup.exe] --> B[Install published Setup.exe]
  B --> C[Upgrade in the existing folder]
  C --> D[Check notebook and preferences]
  D --> E[Upload replacement]
```

Keep `package.json` `version`, the git tag, `CHANGELOG.md`, and `docs/release-notes/vx.y.z.md` in sync.

## Unattended (GitHub Actions)

After `.github/workflows/release.yml` is on `main`:

1. Bump `"version"` in `package.json` (and mobile/User-Agent version files), add a `## [x.y.z]` section to `CHANGELOG.md`, write `docs/release-notes/vx.y.z.md`, commit, and push `main`.

   2026-10-29: that push is enough. `.github/workflows/tag-release.yml` sees the new version, tags `vx.y.z` and starts the release workflow for it (step 2, done for you). Tagging by hand still works.
2. Tag and push (this **builds** Windows Setup + macOS DMGs, **creates** the GitHub Release, and **attests** each file):

```powershell
git tag -a v1.2.3 -m "Release v1.2.3"
git push origin v1.2.3
```

Watch **Actions → release**. That workflow makes **four** desktop artifacts onto one tag: Windows **x64** (`windows-2022`) and **ARM64** (`windows-11-arm`) Setup.exe, plus macOS **Intel** and **Apple Silicon** DMGs (both built on `macos-15-intel`), and the OCR pack from the x64 job. Each file is uploaded and attested. No Environment approval gate. Windows Setup is unsigned unless repo secrets `CSC_LINK` + `CSC_KEY_PASSWORD` are set (OV/EV PFX). Mac DMGs are unsigned (Gatekeeper). Blank Windows secrets are stripped in `scripts/make-win.js` so electron-builder does not treat `""` as a cert path. Verify:

```powershell
gh attestation verify out/make/nsis/x64/Phevere-Setup-1.2.3-x64.exe -R thd2020/phevere
```

CI (no installer): `.github/workflows/ci.yml` on every PR and push to `main` (Windows and macOS unpackaged apps, each with `verify-ocr-pack`; Android APK and iOS IPA). Phone binaries stay on the run’s **Artifacts** tab — they are not attached to a GitHub Release.

## Local fallback (optional)

Windows + Node.js + VS C++ (native addon):

```powershell
npm ci
npm run make:win
```

Artifact: `out\make\nsis\x64\Phevere-Setup-<version>-x64.exe`. The OCR pack for a hand-made release: `npm run make:ocr-pack` → `out\make\Phevere-OCR-PP-OCRv4.tar.gz`.  
ARM64 (native ARM Windows, or `npm run make:win:arm64`): `out\make\nsis\arm64\Phevere-Setup-<version>-arm64.exe`

If `github.com` times out while packaging, `make:win` already uses npmmirror. Ghost Program Files installs: `scripts/remove-ghost-phevere.ps1` (see README / PACKAGING.md).

```powershell
Get-FileHash -Algorithm SHA256 "out\make\nsis\x64\Phevere-Setup-*-x64.exe"
```

The workflow owns the Windows Setup and macOS DMG assets. The same tag also gets the Android APK and unsigned iOS IPA; the phone version comes from `apps/mobile/package.json`. To replace files on an existing tag from current `main`, run Actions → release with `attach_tag` and `targets` set to all, desktop, or phone. Use `windows-x64`, `windows-arm64`, `macos`, or `linux` to retry only that platform. The workflow replaces same-named files after their checks pass and keeps the git tag in place. Windows and macOS jobs share `scripts/gh-delete-release-asset.ps1`. If the tag exists without a GitHub Release, dispatch creates the Release.

## Notes template (if you write notes by hand)

```markdown
## Downloads

- **Windows x64 Setup:** `Phevere-Setup-x.y.z-x64.exe` (NSIS, directory chooser)
- **Windows ARM64 Setup:** `Phevere-Setup-x.y.z-arm64.exe` (Snapdragon / Windows 11 ARM)
- **macOS Intel DMG:** `Phevere-x.y.z-darwin-x64.dmg`
- **macOS Apple Silicon DMG:** `Phevere-x.y.z-darwin-arm64.dmg`
- **OCR pack:** `Phevere-OCR-PP-OCRv4.tar.gz` (downloaded by the app; you do not need to fetch it yourself)
- **Android APK:** `Phevere-x.y.z-android.apk` and its `.sha256` (release-signed with the key in `docs/ANDROID_SIGNING.md`, so it installs over an earlier release and the app's updater can install it)
- **iOS IPA:** `Phevere-x.y.z-ios-unsigned.ipa` (unsigned; sideload with your own signing tool)

## Requirements

- Windows 10/11 x64 or ARM64 (matching Setup)
- macOS matching the DMG arch (Intel vs Apple Silicon)
- Administrator elevation recommended for system-wide UIAutomation selection; Accessibility for macOS selection

## Highlights

See CHANGELOG `[x.y.z]` for the full list.
```

## Code signing (optional)

Repo secrets `CSC_LINK` + `CSC_KEY_PASSWORD`, or local env before `npm run make:win`. Self-signed certs do not clear SmartScreen for the public. Research and options: [`CODE_SIGNING.md`](CODE_SIGNING.md). Details also in `PACKAGING.md`.
