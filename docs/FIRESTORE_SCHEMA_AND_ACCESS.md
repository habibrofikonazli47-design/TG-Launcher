# Firestore Server-Side Schema and Access Contract

Status: Firestore primary API implementation is on branch firestore-core-cutover. The branch has not been deployed to production.

## Access model

- Android authenticates with Firebase Authentication and sends its Firebase ID token to the TG Launcher API.
- Server routes validate the Firebase identity, derive UID from the verified token, and use Firebase Admin SDK for Firestore operations.
- Admin SDK is server-trusted and bypasses Firestore Security Rules.
- Direct Android/client Firestore access is not approved. firestore.rules intentionally denies all client reads and writes.
- Never place service-account JSON, private keys, or Admin SDK credentials in the APK or public repository.
- LiveKit remains the media transport. Firestore stores room metadata and membership only.

## Collections

| Collection | Document ID | Purpose | Required ownership / validation |
|---|---|---|---|
| users | Firebase UID | Account profile, status, role, plan, expiry, overrides | UID from verified token; plan changes admin-only |
| plans | free, premium | Feature and limit definitions | Admin-only writes; defaults seeded on first lookup |
| appSettings | Setting category | Admin-managed launcher settings | Admin-only writes; public API returns allowlisted projection |
| licenseKeys | License record ID | License metadata, SHA-256 key fingerprint, activation state | Admin-only writes; raw key never stored |
| licenseDevices | Hashed license+device ID | Device activation records | Server verifies ownership and device limits |
| licenses | License record ID | User/license activation metadata | Server-managed |
| aiUsage | UID + Jakarta date | Daily AI quota | Server transaction; client cannot choose UID |
| adminAuditLogs | Event ID | Append-only audit events | Server-only append |
| socialProfiles | Firebase UID | Public Social profile | Owner updates allowlisted fields; moderation fields server-only |
| socialUsernames | Normalized username | Username uniqueness reservation | Transactional server writes |
| socialPresence | Firebase UID | Online/in-game/away state | UID from token; bounded enum and server timestamp |
| socialFriendships | Friendship ID | Friend requests, accepted and blocked relationships | Server verifies both participants and state transitions |
| socialConversations | Conversation ID | Direct conversation metadata | Server verifies accepted friendship and membership |
| socialConversations/{id}/members | Firebase UID | Membership index | Server-only writes |
| socialConversations/{id}/messages | Message ID | Direct messages | Sender UID from token; membership check; bounded content |
| socialConversations/{id}/typing | Firebase UID | Short-lived typing state | Server verifies accepted friendship |
| socialVoiceRooms | Room ID | Voice metadata, visibility, capacity, active state, password hash | Server verifies entitlement, visibility, host, password and capacity |
| socialVoiceRooms/{id}/participants | Firebase UID | Voice presence and heartbeat | Server transaction enforces admission/capacity; expiry is server-derived |
| socialVoiceRooms/{id}/messages | Message ID | Voice-room chat | Sender identity from token; active participant check |
| worldInvites | Invite ID | Private-world invitations and hashed invite code | Server verifies inviter, friendship, expiry and membership |
| worldInvites/{id}/members | Firebase UID | Invitation membership state | Server-only state transitions |
| emailOtpVerifications | Hashed email | OTP hash, expiry, attempts, verification status | OTP stored as hash only; rate-limited |
| emailOtpRateLimits | Hashed email | OTP cooldown and hourly send counter | Transactional server writes |

## Data invariants

1. Firebase UID is canonical. Never trust a UID supplied in a request body when it can be derived from a verified token.
2. Free/Premium decisions preserve admin overrides, status, expiry, feature overrides and license/device limits.
3. Every Social read enforces accepted-friendship, conversation, or room membership rules.
4. Authoritative event times use server timestamps.
5. Messages, friends, audit events and participants use bounded page sizes.
6. Backfill/retry writes use deterministic IDs or idempotency keys where available.
7. Presence, typing and participant state use expiry fields; Firestore TTL is not assumed to be configured.
8. Voice-room capacity and password checks are server-side. Client participant counts are display-only.
9. Never persist plaintext voice-room passwords, OTPs, invite codes, or raw license keys.
10. LiveKit tokens are short-lived and are issued only after server-side entitlement and membership checks.

## Current implementation boundaries

- Admin settings, public app config, plans, user profiles, entitlements, license management, AI quota, admin overview/audit, and database diagnostics use Firestore in the cutover branch.
- Registration/login/session refresh still use Firebase Authentication; profile and OTP persistence use Firestore.
- Social profiles, friends, search, presence, direct messages, typing, reports, Voice Room state, and private-world invites use Firestore-backed server routes in the cutover branch.
- Android NuxSocialManager was changed to use the TG API for Social profile, presence, friends, chat, typing and Voice Room state. Direct RTDB paths were removed from that manager.
- The legacy Neon SQL adapter and Supabase Social proxy were removed from the Admin runtime.
- Firestore Admin SDK credentials are configured in Vercel production and preview environments; secret values are not exposed.
- The Admin Panel build passes in an isolated environment. Android CI is pending; the latest Vercel preview deployment cannot be created because the Vercel API daily deployment quota is exhausted.
- Firestore indexes are defined in firestore.indexes.json and firebase.json but have not yet been deployed to Firebase.
- Firebase RTDB is still active until production deployment and old-client compatibility are verified.
- Neon and Supabase are already disabled/paused. Their historical rows were not fully backfilled; see FIRESTORE_CUTOVER_CHECKLIST.md.

## Deploying rules and indexes

The checked-in firestore.rules file is a deny-by-default safety baseline. Deploy rules and indexes only to Firebase project tg-launcher-d0912. Admin SDK API routes continue to work because Admin SDK bypasses Firestore Security Rules. Deploy firestore.indexes.json before enabling private-world invitation queries in production.

## Production cutover gate

1. Android CI must pass.
2. Deploy Firestore indexes and confirm server-side Firestore connectivity in Vercel preview.
3. Test Admin, account, entitlement, license, AI quota, Social, Voice Room and private-world flows end-to-end.
4. Merge the reviewed branch and deploy production.
5. Confirm the new Android build uses the Firestore APIs.
6. Disable Firebase RTDB only after production telemetry and old-client compatibility checks show no remaining reads/writes.

Do not merge or claim all features are production-ready solely because the Admin Panel build passes.
