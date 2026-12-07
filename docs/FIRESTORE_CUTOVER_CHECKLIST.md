# Firebase Firestore Cutover Checklist

Updated: 2026-12-08

## Current service status

- Firebase project: tg-launcher-d0912.
- Firebase Authentication: ACTIVE; remains the identity provider.
- Firebase Firestore: connected and configured for server-side Firebase Admin SDK access.
- LiveKit: retained for voice media and private-world transport.
- Neon TG Launcher: all known Postgres endpoints disabled.
- Supabase TG Social: project paused.
- Firebase Realtime Database: still active. Do not disable until the new Android build is verified and the Firestore API cutover is deployed to production.

The user explicitly approved disabling Neon and Supabase even if features depending on them stopped. The replacement implementation is being built on branch firestore-core-cutover; it is not yet deployed to production.

## Implemented on firestore-core-cutover

- Admin app settings, public launcher config, Free/Premium plans, user profile and entitlements.
- License key fingerprint creation/list/status, activation, and device registration/release.
- AI quota transaction accounting, admin overview, audit logging, database health and AI-log cleanup.
- Firebase Authentication-backed registration/login/session refresh with Firestore user profiles and Firestore OTP storage.
- Social profiles, friend requests, search, presence, direct messages, typing, report submission and moderation.
- Voice Room discovery, password hashing/verification, admission/capacity checks, participant heartbeat/leave, and room chat.
- Private-world invitations and LiveKit transport-token authorization.
- Android NuxSocialManager now uses the Firestore-backed API for Social profiles, friendships, presence, chat, typing and Voice Room state. Direct RTDB access was removed from that manager.
- Legacy Neon SQL adapter and Supabase Social proxy adapter removed from the Admin runtime; Neon driver dependency removed.
- Firestore rules remain deny-by-default; Firestore Admin SDK is server-only.

## Validation status

- [x] Admin Panel Next.js production build passes in an isolated build environment.
- [x] TypeScript type checking passes.
- [x] Android Gradle compile / debug APK CI passed on the cutover branch (GitHub Actions run 47945592674).
- [ ] Deploy firestore.indexes.json to Firebase project tg-launcher-d0912.
- [ ] Vercel preview deployment and runtime smoke tests. Current Vercel deployment API daily quota is exhausted; preview has not been created from the latest branch commit.
- [ ] Test Firestore reads/writes in preview with configured Firebase Admin credentials.
- [ ] Test Android login/session, profile, friends, presence, chat, typing, Voice Room create/join/password/capacity/heartbeat/leave/chat, and private-world invite flows.
- [ ] Verify existing production app versions and old clients before disabling Firebase RTDB.
- [ ] Merge and deploy only after the above checks pass.

## Data loss / migration caveat

The legacy databases were disabled before a complete backfill. The earlier Neon inventory (profiles 6, plans 2, app_settings 8, license_keys 11, admin_audit_logs 138; other inspected Social tables 0) is an audit snapshot, not exported data. The Supabase table inventory was also zero-row at the time inspected. Firebase RTDB data was not fully inventoried or exported.

Do not claim that historical Neon/Supabase records have been imported. Firebase Auth identities remain active. Missing Firestore profiles are created as Free by default, and default Free/Premium plan documents are seeded on first lookup. Reissue or restore missing Premium entitlements and license keys through Admin after verifying the account. Raw license keys are never written to Firestore; only SHA-256 fingerprints are stored.

## Firestore collections

- users/{uid}
- plans/{free|premium}
- appSettings/{category}
- licenseKeys/{licenseId} (fingerprint only)
- licenseDevices/{hashedLicenseDeviceId}
- licenses/{licenseId}
- aiUsage/{uid_YYYY-MM-DD}
- adminAuditLogs/{eventId}
- socialProfiles/{uid}
- socialUsernames/{usernameLower}
- socialPresence/{uid}
- socialFriendships/{friendshipId}
- socialConversations/{conversationId}/members/{uid}
- socialConversations/{conversationId}/messages/{messageId}
- socialConversations/{conversationId}/typing/{uid}
- socialVoiceRooms/{roomId}/participants/{uid}
- socialVoiceRooms/{roomId}/messages/{messageId}
- worldInvites/{sessionId}/members/{uid}
- emailOtpVerifications/{emailHash}
- emailOtpRateLimits/{emailHash}

## Final retirement order

1. Finish Android CI and Firestore index deployment.
2. Deploy preview and verify all server routes with real Firebase Admin connectivity.
3. Merge to main and deploy production.
4. Run production smoke tests and confirm the installed Android app uses the new APIs.
5. Disable Firebase RTDB only after telemetry and compatibility checks confirm no production callers remain.
