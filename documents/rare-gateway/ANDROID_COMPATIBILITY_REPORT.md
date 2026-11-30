# ANDROID_COMPATIBILITY_REPORT

Branch: `feat/central-model-gateway` · Commit: `5536245`

## What changed for Android
- Nothing in the APK. Provider switching and model selection are server-side, so
  changing the model requires **no APK rebuild**.
- The Android app talks to the same backend endpoints; the gateway sits behind
  them, so the phone never downloads a primary remote model.

## Verified here
- Backend endpoints respond correctly to a real HTTP client with a session cookie
  and CSRF token (guest session → `/api/v1/gateway/status` returned 8 providers).
- CORS allows the packaged APK origin `https://rare.local` (pre-existing).

## NOT verified here (requires the owner's physical device)
- Installing and running the APK on the Infinix Smart 8 (Android 13).
- Voice capture, wake word, overlay, background behaviour, notifications.
- On-device local model inference and out-of-memory handling.
- Streaming rendering in the Android chat UI.

## Honest note
No emulator or physical-device test was performed in this run. Emulator results
would not substitute for physical acceptance in any case.
