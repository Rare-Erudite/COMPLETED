# Android Production Signing Identity

RARE's Android release is signed with a single, permanent production signing
identity. This document records which identity is current, how it is used,
verified and backed up, and — kept deliberately — the history of the identity it
replaced.

> **Owner decision (2026-11-29).** The owner approved adopting the key currently
> held in the GitHub Actions secrets as RARE's **permanent production signing
> identity**, and retiring the previous identity. The owner accepts that existing
> installs must be uninstalled and reinstalled once (see "Clean-install
> requirement" below). No additional key was generated for this decision.

## Current production identity

| Field | Value |
|---|---|
| Alias | `rare-final-2026` |
| Key algorithm | RSA 4096 |
| Certificate validity | to 2054-04-15 |
| SHA-256 fingerprint | `9A:0A:C0:ED:15:D6:21:0B:2D:91:55:3B:85:C7:C4:08:86:92:5C:CB:4E:44:78:22:7B:B7:1B:22:CC:E4:88:3D` |
| Fingerprint (compact) | `9A0AC0ED15D6210B2D91553B85C7C40886925CCB4E4478227BB71B22CCE4883D` |
| Keystore (CI) | GitHub Actions secret `ANDROID_KEYSTORE_BASE64` |
| Keystore (local) | `.rare/android/rare-release-b.keystore` (gitignored) |

The fingerprint is pinned in `.github/workflows/release-apk.yml`: the release
build fails if the configured key does not match it, so a wrong or rotated key
can never silently ship. The pin was updated from the retired identity's
`37BE10E9…` value to this identity's `9A0AC0ED…` value.

## Clean-install requirement

Android refuses to install an update signed by a different key than the
installed app. Because this identity differs from the retired one, an existing
RARE install **cannot update in place** — it must be uninstalled and reinstalled
once. After that single reinstall, all future updates signed with this identity
install normally. This is a one-time cost, accepted by the owner.

## Retired identity (historical record — retained, not deleted)

The previous production identity is retired. Its records and its quarantined key
material are kept as historical evidence and are **not** deleted.

| Field | Value |
|---|---|
| Alias | `rare-final-2026` (original) |
| SHA-256 fingerprint | `37:BE:10:E9:…:BA:DE:E1:DF` |
| Status | **Retired** — no longer used to sign releases |
| Quarantined key | `.rare/quarantine/rare-release-b-ACCIDENTAL-9A0AC0ED.keystore` |
| Signed releases | v1.1.2, v1.1.3, v1.2.0, v1.3.0 |

The quarantined keystore is retained only as evidence of the identity
discrepancy that led to this decision. It must never be used to sign a release
again.

## Verifying the identity

```bash
export RARE_ANDROID_STORE_PASS="…"
./scripts/signing_identity_b.sh verify
```

Prints the alias, owner, validity and SHA-256 fingerprint. The fingerprint must
equal the value pinned in the release workflow. The release workflow performs the
same check on the CI copy of the key and fails the job on any mismatch — this is
how the secrets are confirmed to hold exactly this key, without any secret value
ever being printed.

## CI secrets

The release workflow reads four GitHub Actions secrets:

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | base64 of the keystore file |
| `ANDROID_KEYSTORE_PASSWORD` | store password |
| `ANDROID_KEY_ALIAS` | `rare-final-2026` |
| `ANDROID_KEY_PASSWORD` | key password |

## Backup procedure (do all of these)

The identity is unrecoverable if the keystore and its password are both lost.

1. **Encrypted backup bundle.** Run `./scripts/signing_identity_b.sh backup`.
   Store the resulting AES-256 encrypted `.tar.gz.enc` in **at least two offline
   locations**.
2. **Password separately.** Store the store password in a password manager, in a
   different place from the bundle.
3. **CI copy.** The four GitHub Actions secrets are the CI copy, encrypted at
   rest by GitHub and never printed in logs.
4. **Record the fingerprint.** The SHA-256 fingerprint above is in this file and
   in the release notes, so a restored key can be checked against it.

## What the build does

`scripts/build_apk.sh` reads the keystore from `RARE_ANDROID_KEYSTORE` and the
passwords from `RARE_ANDROID_STORE_PASS` / `RARE_ANDROID_KEY_PASS`. It **fails**
rather than silently generating a new identity when the keystore is missing. The
release workflow restores the keystore from the base64 secret into a temp path,
verifies the fingerprint, signs, and then verifies the produced APK's certificate
again with `apksigner verify --print-certs`.
