# Play App Signing — Arrangement, Enrolment, and What Is Still Required

**Date:** 2026-11-29
**App:** RARE (`com.rare.ai.intelligence`)
**Status:** Preparation only. RARE is **not** on the Play Store and this document
does not put it there.

---

## 1. What Play App Signing actually means

When you enrol in **Play App Signing**, Google takes over the *app signing key*:

| Key | Who holds it | What it does |
|---|---|---|
| **App signing key** | **Google** (generated or imported at enrolment) | Signs the APK/AAB that Google actually delivers to users' devices. This is the key Android trusts for updates. |
| **Upload key** | **You** (the key in this repository / CI) | Signs the artifact you upload to Play Console. Google verifies it, strips it, and re-signs with the app signing key. |

So the key currently in the GitHub Actions secrets — fingerprint
`9A:0A:C0:ED:…:CC:E4:88:3D` — becomes the **upload key**, not the key that
ultimately signs what users install.

### What that means for future updates

- **You keep building and signing exactly as you do now.** The CI pipeline is
  unchanged: it signs the APK with the upload key and you upload that.
- **Google re-signs on the way out.** Users' devices see Google's app signing
  key, not your upload key. This is invisible to you and to users.
- **The upload key can be reset if lost.** If the upload key is lost or
  compromised, you request a reset in Play Console (App integrity → App signing).
  Google issues a new upload certificate and you re-point CI at it. Because the
  *app signing* key stays with Google, a lost upload key does **not** break
  existing installs — this is the main operational benefit of Play App Signing.
- **The app signing key is effectively permanent.** Once enrolled, you cannot
  casually change the app signing key; that is what keeps updates installable.

> **Important consequence for RARE's current situation.** The clean-install
> requirement (uninstall the old build, install the new one once) applies to
> **sideloaded** installs signed with the retired identity. Once RARE is on Play
> with Play App Signing, updates flow through Google's app signing key and the
> upload-key churn no longer forces reinstalls.

---

## 2. Exact steps the owner must take in Play Console

These steps can only be done by the account owner — they require the Google Play
developer account and legal acceptance.

1. **Create / sign in to a Google Play developer account** (one-time US$25 fee,
   identity verification). This is a prerequisite for everything below.
2. **Create the app** in Play Console: *All apps → Create app*. Set the app name
   (RARE), default language, app-or-game = App, free/paid = Free.
3. **Enrol in Play App Signing.** Play Console → your app → **Release →
   Setup → App signing**. Choose one of:
   - **Let Google generate the app signing key** (recommended for a first
     release), or
   - **Export and upload a key from Java keystore** if you want to import an
     existing key.
   The key in this repository is the **upload key**; do not upload it as the app
   signing key unless you deliberately want it to be the permanent signing key.
4. **Register the upload key.** Play Console → App signing → *Upload key
   certificate* → upload the **upload certificate** (the `.pem`/DER of the
   upload key, fingerprint `9A:0A:C0:ED:…:CC:E4:88:3D`). This is the public
   certificate only — never the keystore or its password.
5. **Upload the artifact.** Play Console → **Release → Production (or Internal
   testing) → Create new release** → upload the signed **AAB** (preferred) or
   APK. Google verifies the upload-key signature and re-signs.
6. **Complete the store listing and policy forms** (see §3) before the release
   can go live.

### What to upload

- **Preferred:** an **Android App Bundle (.AAB)**. Play requires AAB for new
  apps; Google generates per-device APKs from it.
- **Acceptable for testing:** the signed **APK** produced by this pipeline, for
  Internal testing tracks.
- **Never upload:** the keystore file, the store/key passwords, or any secret.

> The current CI pipeline produces a signed **APK**. Producing an **AAB** is a
> separate build step that is **not** part of this task and has **not** been
> done. If you intend to publish to Play, an AAB build needs to be added.

---

## 3. What is genuinely still required for Play Store availability

Enrolling in Play App Signing and building an APK does **not** make RARE
available on the Play Store. The following are all still required, and most can
only be done by the owner:

| # | Requirement | Who can do it | Status |
|---|---|---|---|
| 1 | Google Play developer account (fee + identity verification) | **Owner only** | NOT DONE |
| 2 | App created in Play Console | **Owner only** | NOT DONE |
| 3 | Play App Signing enrolment + upload-key registration | **Owner only** | NOT DONE |
| 4 | Store listing (title, short/full description, screenshots, feature graphic, icon) | **Owner only** | NOT DONE |
| 5 | **Privacy policy** at a public URL | **Owner only** (content + hosting) | NOT DONE |
| 6 | **Data safety** form (what data is collected/shared, encryption, deletion) | **Owner only** | NOT DONE |
| 7 | **Content rating** questionnaire (IARC) | **Owner only** | NOT DONE |
| 8 | **Target API level** compliance (Play requires a recent targetSdk) | Engineering + owner | PARTIAL — APK targets API 34; Play's current minimum must be re-checked at submission |
| 9 | **Restricted-permission declarations** (see §4) | **Owner only** (with engineering evidence) | NOT DONE |
| 10 | Signed **AAB** build | Engineering | NOT DONE (APK only) |
| 11 | Closed/internal testing track run before production | **Owner only** | NOT DONE |

---

## 4. Restricted-permission declarations — the highest-risk item for RARE

RARE declares permissions Google reviews strictly. Each needs a **declaration
form** in Play Console plus a short video/justification, and Google can and does
reject apps that do not justify them convincingly.

| Permission | Why RARE uses it | What Google requires | Risk |
|---|---|---|---|
| **Accessibility Service** (`BIND_ACCESSIBILITY_SERVICE`) | Device automation / UI assistance | A `permission declaration form`, a clear user-facing explanation, and a demo video showing the accessibility use. Google rejects accessibility services used for non-accessibility purposes. | **High** — most commonly rejected |
| **Microphone** (`RECORD_AUDIO`) | Voice input / wake word | Prominent disclosure + consent at runtime; Data safety form must declare audio collection. | Medium |
| **Overlay** (`SYSTEM_ALERT_WINDOW`) | Floating assistant overlay | Justification of why an overlay is necessary; Play restricts overlays that obscure other apps. | **High** |
| **Notification listener** (if declared) | Reading notifications for the assistant | Declaration + justification. | Medium |

**Honest assessment:** the Accessibility Service and overlay declarations are the
most likely reasons a RARE submission would be rejected. They require a
convincing, truthful justification and a demonstration video. This is a policy
and product decision only the owner can make and submit.

---

## 5. What this task did and did not do

- **Did:** formalised the new signing identity, built and verified a signed
  release APK, and documented the Play App Signing arrangement and requirements.
- **Did not:** create a Play developer account, create the app, enrol in Play App
  Signing, upload anything to Play, produce an AAB, or publish to the Play Store.
  RARE is **not** on the Play Store.
