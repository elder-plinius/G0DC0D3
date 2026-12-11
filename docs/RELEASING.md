# Releasing G0DM0D3 (macOS Notarized `.dmg`, Linux `.deb`/`.tar.gz`, Windows `.zip`)

`.github/workflows/release.yml` builds signed, verifiable artifacts for all three platforms and publishes GitHub Sigstore SLSA Build Provenance attestations + `SHA256SUMS.txt`.

## 1. Apple Developer ID Signing & Notarization Secrets (Required for Public Release Tags)

`release.yml` is fail-closed for macOS release builds and aborts if signing/notarization secrets are missing (local dev builds via `npm run desktop:build` still use ad-hoc signing). Configure the signing and notarization inputs in GitHub (**Settings → Secrets and variables → Actions**):

| Secret | Description |
| :--- | :--- |
| `MACOS_CERT_P12_BASE64` | Base64-encoded Developer ID Application `.p12` certificate (`base64 -i cert.p12 \| pbcopy`) |
| `MACOS_CERT_PASSWORD` | Password used when exporting the `.p12` certificate |
| `MACOS_SIGN_IDENTITY` | Exact signing identity string, e.g. `Developer ID Application: Your Name (TEAMID)` |
| `MACOS_KEYCHAIN_PASSWORD` | Optional password override for the ephemeral CI signing keychain |
| `APPLE_ID` | Apple Developer account email used by `xcrun notarytool` |
| `APPLE_TEAM_ID` | 10-character Apple Developer Team ID |
| `APPLE_APP_PASSWORD` | App-specific password generated at `appleid.apple.com` |

## 2. Cutting a Release

1. Verify `package.json`, `src/version.mjs`, `native/Info.plist`, and `native/windows/G0DM0D3.csproj` share the exact same version (e.g. `0.3.6`).
2. Run the 4 local gates sequentially:
   ```bash
   npm test && npm run typecheck && npm run smoke:deep && npm run desktop:build
   ```
3. Tag and push:
   ```bash
   git tag v0.3.6 && git push origin v0.3.6
   ```
   GitHub Actions will verify `package.json` parity, run the full test + deep-smoke matrix, build macOS (`arm64` + `x64`), Linux (`x64` + `arm64`), and Windows (`x64` WebView2 + JobObject), generate `SHA256SUMS.txt` + Sigstore provenance attestations, and publish the GitHub Release.

## 3. Final Artifact Gate

After packaging, CI runs `scripts/verify-macos-release.mjs` against each final DMG. It checks the signed container, stapled ticket, Gatekeeper acceptance, and the contained app's Developer ID/Team ID with the same signature parser used by the updater. It mounts read-only and never launches the app. A green local ad-hoc build is not a passing release gate.

To check a release candidate locally:

```bash
APPLE_TEAM_ID=YOURTEAMID node scripts/verify-macos-release.mjs dist/release/G0DM0D3-VERSION-macos-arm64.dmg
```

Before the first Keychain migration release, use a disposable macOS account to test the signed old-to-new upgrade: restore a legacy provider connection, verify it survives a restart, verify the migrated ciphertext is removed, and confirm a second signed update retains Keychain access. Automated migration tests use fake storage and cannot substitute for this signed-app integration check.

## 4. Development Prereleases

Use manual dispatch with `prerelease=true` and a matching `-dev` or `-dev.N` version and tag (for example `0.4.1-dev.1` and `v0.4.1-dev.1`) to enable `allow_unsigned_macos`. All prereleases are excluded from the latest channel. The Mac packages use ad-hoc signing only if Apple inputs are unavailable and this development option was selected.

The preflight job resolves the version once and checks input availability before the test matrix. It passes only the version and signing mode to later jobs. When Apple inputs are present, both architectures must pass final DMG verification even if the development option was selected. A failed signing or notarization attempt stops publication.

Published assets are immutable. Publish a new version for corrections. A manual dispatch using an existing tag must run against the same commit as that tag.
