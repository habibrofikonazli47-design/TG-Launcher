# TG Launcher Public Website

Public marketing and Premium redeem portal. This is a separate Vercel project from the TG Launcher Admin panel.

## Deploy

Create a Vercel project connected to this repository with **Root Directory** set to `website`. Keep the existing Admin project and its domain untouched.

Required production environment variable:
- `FIREBASE_SERVICE_ACCOUNT_JSON`: same Firebase service-account JSON used by the Admin API. Store it only as a server-side secret; never prefix it with `NEXT_PUBLIC_`.

Optional:
- `NEXT_PUBLIC_ANDROID_DOWNLOAD_URL`: direct APK download URL.

The public API verifies the account email through Firebase Authentication and atomically claims the matching SHA-256 license fingerprint in Firestore. It activates Premium on the account immediately; the Android app subsequently registers each device through the existing authenticated activation endpoint, which enforces the license's `maxDevices` limit.

Admin code management remains in the existing Admin Panel > Kode Premium. Set duration and maximum devices when generating a code. Codes are single-account claims; the selected device allowance applies to that account.
