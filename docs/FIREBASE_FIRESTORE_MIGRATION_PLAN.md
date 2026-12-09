# TG Launcher Firebase / Firestore Cutover Plan

Updated: 2026-12-08

Build validation: Admin Panel production build passes in an isolated build environment; Android compilation is delegated to the branch CI workflow.

## Current infrastructure status

- Firebase project: tg-launcher-d0912.
- Firebase Authentication remains active and is still used for launcher identity.
- Firebase Firestore is the new primary application database target. Vercel has the Firebase Admin service-account environment variable configured for production and preview; secret contents are not exposed.
- LiveKit remains active for voice and private-world transport.
- Legacy Neon TG Launcher endpoints have been disabled.
- Legacy Supabase TG Social project is paused.
- Firebase Realtime Database has not been disabled yet. The Android Social client has been changed on this branch to use Firestore-backed API routes, but RTDB must not be shut down until the remaining application references are audited and a deployed build is verified.

## Work implemented on firestore-core-cutover

The following routes have been moved from Neon/Supabase to Firebase Firestore using Firebase Admin SDK:

- Admin app settings and public launcher config.
- Free/Premium plan records and default plan seeding.
- User profiles and plan/feature entitlements.
- Premium license fingerprints, activation, device registrations, and admin license management.
- AI daily quota using Firestore transactions.
- Admin overview, database diagnostics, cleanup of old AI usage records, and Social moderation.
- Social profile creation/update, friend profile reads, presence, friend requests, search, direct messages, typing indicators.
- Voice Room discovery, password verification, participant admission/capacity, heartbeat, leave, and room chat.
- Private-world invitations, membership transitions, and LiveKit transport-token authorization.
- Social health diagnostics.

Android NuxSocialManager now uses the TG API for profiles, presence, friendships, direct chat, typing, and Voice Room state; direct RTDB paths were removed from the Social manager. Voice-room passwords are hashed server-side and are not returned by listing APIs.

Default Free/Premium plans are seeded into Firestore on first plan lookup. Firestore client rules remain deny-by-default.

## Required before production cutover

1. Allow the latest Vercel preview deployment for firestore-core-cutover to finish. Build logs must be inspected; a queued deployment is not a successful build.
2. Deploy firestore.indexes.json to Firebase project tg-launcher-d0912.
3. Verify Firebase Admin can read/write Firestore from the preview deployment.
4. Test Admin login, settings read/write, plan edit, user entitlements, license creation/activation/device release, and AI quota.
5. Test Android registration/login/session refresh, profile update, friends/search/presence, direct chat/typing, Voice Room create/join/password rejection/capacity/heartbeat/leave/chat, and private-world invite create/accept/close/transport.
6. Add and test any missing Social reports / moderation path if that feature is enabled in the UI.
7. Confirm all runtime routes and Android sources no longer reference Neon, Supabase, or RTDB. Only then remove legacy environment variables and delete obsolete adapters.
8. Merge the tested branch into main, deploy production, and run smoke tests against the production domain before disabling any remaining Firebase RTDB resources.

## Data migration caveat

Neon and Supabase were shut down before a complete data export/cutover. No claim is made that historical Neon/Supabase rows have been imported. Firebase Authentication identities are separate and remain active, but old plan assignments, license records, app settings, Social relationships/messages, and audit history may be absent from Firestore. The new API creates missing user profiles as Free by default and seeds standard Free/Premium plan definitions. Reissue or restore missing Premium entitlements and licenses through the Admin Panel after verifying users.

Do not copy license keys in plaintext into Firestore. The new license flow stores SHA-256 fingerprints and returns a newly generated raw key only once when it is created.

## Firestore collections

- users/{uid}
- plans/{free|premium}
- appSettings/{category}
- licenseKeys/{licenseId} (stores key fingerprint only)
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

All service-account credentials must remain server-only. Do not enable broad client access to these collections.
