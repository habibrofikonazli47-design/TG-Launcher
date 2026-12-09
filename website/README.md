# TG Launcher Public Website

Public marketing and Premium redeem portal. This is a separate Vercel project from the TG Launcher Admin panel.

## Deploy

Create a Vercel project linked to this repository with **Root Directory** set to `website`. Keep the existing Admin project and its domain untouched.

Optional server-side environment variable:
- `TG_ADMIN_API_BASE_URL`: defaults to `https://tg-launcher-admin-sigma.vercel.app`. The website proxies redeem requests to the existing Admin API; Firebase service-account credentials remain only in the Admin project.

Optional:
- `NEXT_PUBLIC_ANDROID_DOWNLOAD_URL`: direct APK URL or GitHub latest-release page.

## Redeem flow

1. Visitor enters an email registered with TG Launcher and a one-time Premium code.
2. The public site forwards the request to the Admin API.
3. The Admin API verifies the account through Firebase Authentication, validates the SHA-256 code fingerprint, rate-limits attempts, and atomically activates the existing Firestore license and user profile.
4. On the next Android login or entitlement refresh, the app registers its device with the authenticated Admin API. The entitlement endpoint enforces the configured `maxDevices` limit and blocks additional devices until an admin releases one.

Admin code management remains in **Admin Panel > Kode Premium**. Set duration and maximum devices when generating a code. Codes are single-account claims; the selected device allowance applies to that account.
