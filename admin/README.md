# TG Launcher Admin

Next.js Admin Panel for TG Launcher. The current migration target is Firebase Authentication + Firebase Firestore, with LiveKit retained for real-time voice and private-world transport.

## Required Vercel environment variables

- FIREBASE_SERVICE_ACCOUNT_JSON — Firebase Admin service-account JSON for project tg-launcher-d0912. Keep this secret and server-only.
- ADMIN_EMAIL — authorized Admin Panel email.
- ADMIN_PASSWORD_HASH — PBKDF2 password hash for the Admin Panel.
- ADMIN_SESSION_SECRET — HMAC/session and encrypted LiveKit credential key.
- RESEND_API_KEY and OTP_FROM_EMAIL — required only if email OTP is enabled.

Do not expose the Firebase service account, LiveKit API secret, or Admin session secret to the browser or Android APK.

## Database architecture

- Firebase Authentication remains the identity provider for launcher accounts.
- Firebase Firestore is the target primary database for user profiles, plans, entitlements, license fingerprints, device registrations, app settings, AI quota, audit logs, Social profiles, friendships, chat, voice-room metadata, and private-world invitations.
- LiveKit remains the real-time audio / transport service. Its server URL and credentials are managed in Admin settings; credentials are encrypted at rest.
- Firestore access from the application currently uses trusted Next.js server routes and Firebase Admin SDK. firestore.rules intentionally denies direct client reads/writes until per-collection rules are reviewed.
- firestore.indexes.json contains the composite indexes required for private-world invitation queries. Deploy indexes to Firebase before enabling that feature.

## Cutover safety

The legacy Neon and Supabase services have been paused/disabled. Do not re-enable them as a fallback. Do not claim migration completion until the Firestore preview build succeeds and the end-to-end checks in docs/FIREBASE_FIRESTORE_MIGRATION_PLAN.md pass.

The old database contents were not automatically imported after the legacy services were stopped. Existing Firebase Auth identities remain; account entitlements and license records must be verified in Firestore and restored through the Admin Panel if they are absent.

## Development

Run the Admin app from the admin directory:

    npm install
    npm run dev

Build verification:

    npm run build
