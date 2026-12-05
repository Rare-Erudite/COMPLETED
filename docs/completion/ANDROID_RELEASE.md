# Android release — verified state

Last updated: 2026-12-05. Every claim below is **VERIFIED** (a command or API
result in this run), **UNVERIFIED** (not exercised), or **BLOCKED**.

## 1. Signing identity — RESOLVED

Three fingerprints appeared in the repository. Provenance was established by
downloading every published release APK and running
`apksigner verify --print-certs` on each:

| Release | Certificate SHA-256 | DN |
|---|---|---|
| v1.0.0 | `ed861879a61f63e95c5d6d0f48dae977ad70b7ed3d3497a4c9ef459f8187a2bd` | CN=RARE Intelligence |
| v1.1.0 | `c550fd6549d7bbdf2201f9578efb143128f925cf7f8830ddffd349f4995bc57b` | CN=RARE Intelligence |
| v1.1.1 | `c550fd65…5bc57b` | CN=RARE Intelligence |
| v1.1.2 – v1.3.0 | `37be10e99449fbc5f90331965905e8d2ccd31a446301eafa20620f11badee1df` | CN=RARE Final Release |
| **v1.4.0 – v1.4.2** | **`9a0ac0ed15d6210b2d91553b85c7c40886925ccb4e4478227bb71b22cce4883d`** | **CN=RARE Release Identity B** |

The GitHub Actions signing secrets were read back through the repository's own
fingerprint-only audit workflow (run 47578617738, tag
`rare-signing-audit-20261205`): the configured certificate is
`9A0AC0ED15D6210B2D91553B85C7C40886925CCB4E4478227BB71B22CCE4883D`.

**Canonical identity = `9A0AC0ED…4883D`.** It is the only key that both (a) is
present in CI and (b) signs the current install base (v1.4.0–v1.4.2). No new
identity was minted; the local `C550FD65…` keystore is the retired v1.1.x key
and is not used.

### Compatibility consequence
- Installs of v1.4.x (9A0A…) update in place to 1.5.1.
- Installs of v1.1.2–v1.3.0 (37BE…) and v1.1.0/1.1.1 (C550…) **cannot** update
  in place. Android v3 key rotation requires the old private key, which is not
  available for 37BE/C550, so those users need a clean install. No rotation
  lineage is claimed.

## 2. Release 1.5.1 — VERIFIED

- Source commit: `7095afd643ebf401ae22fb61eb2ff503d4c626dc` (main)
- Production `/api/health` attests that exact SHA, status `healthy`.
- CI on that SHA: success. Release workflow run 47581392587: **success**, all
  steps including both emulator clean installs.
- Release: https://github.com/Rare-Erudite/COMPLETED/releases/tag/rare-final-v1.5.1

Independently re-verified after download:

| Check | Result |
|---|---|
| APK certificate SHA-256 | `9a0ac0ed…4883d` (canonical) |
| APK signature schemes | v1 ✓, v2 ✓, v3 ✓ |
| APK package / version | `com.rare.ai.intelligence`, versionCode 261205012, versionName 1.5.1 |
| APK SDK | minSdk 21, targetSdk 36, compileSdk 36 |
| APK backend URL | `rareproject.vercel.app` present, zero `localhost` |
| APK manifest | includes `REQUEST_INSTALL_PACKAGES` + `RareAccessibilityService` (direct distribution) |
| AAB signature | `jar verified` |
| AAB manifest | **no** `REQUEST_INSTALL_PACKAGES`, **no** `RareAccessibilityService`; keeps notification listener + wake word |
| Emulator clean install | API 21 ✓ and API 36 ✓ (CI, KVM-enabled) |

## 3. Build engineering

`scripts/build_apk.sh`:
- targetSdk / compileSdk **36**, minSdk 21 preserved.
- `PLAY_BUILD=1` flavour removes `REQUEST_INSTALL_PACKAGES` and the
  `RareAccessibilityService`. The **AAB is always built with this flavour**;
  the direct-distribution APK keeps both.
- `zipalign -P 16` plus an ELF `p_align` check on every `.so`.
- Signed AAB via `aapt2 --proto-format` + `bundletool build-bundle`, signed
  with `jarsigner` using the same identity.
- Backend URL injection with localhost rejection.

## 4. What is NOT verified
- **Physical device** (Infinix Smart 8, Android 13): wake word, background mic,
  AccessibilityService taps/typing — **NOT PERFORMED**. No phone is attached.
- **Google Play submission** — owner-only; see below.
- **16 KB runtime** — the APK is 16 KB-aligned and the ELF check runs in CI,
  but no 16 KB-page device was available to boot the app.

## 5. Owner-only actions
1. **Google Play Console** — https://play.google.com/console → your app →
   *Release* → *Production* → *Create new release* → upload
   `rare-v1.5.1-release.aab`. Requires the Play developer account plus the
   Data safety and content-rating declarations. Uploading is free; the one-time
   $25 registration fee applies only if the account is not yet registered.
2. **Accessibility declaration** — do **not** declare RARE as an accessibility
   tool. The Play build omits the service entirely, so no declaration is needed.
