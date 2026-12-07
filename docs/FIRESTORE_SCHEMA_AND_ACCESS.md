# Firestore Server-Side Schema and Access Contract

Status: design baseline for the `firebase-firestore-migration` branch. This document does not declare production cutover complete.

## Access model

- Android signs in with Firebase Authentication and sends its Firebase ID token to the TG Launcher API.
- Next.js API routes verify the ID token, derive the UID from the verified identity, and use Firebase Admin SDK for Firestore operations.
- Admin SDK is server-trusted and bypasses Firestore Security Rules.
- Direct Android/client Firestore access is not approved. `firestore.rules` therefore denies all client reads and writes.
- Never place service-account JSON, private keys, or Admin SDK credentials in the APK or public repository.

## Collections

| Collection | Document ID | Purpose | Required ownership / validation |
|---|---|---|---|
| `users` | Firebase UID | Account profile, plan and entitlement mirror | UID from verified token; plan changes admin-only |
| `plans` | `free`, `premium` | Feature and limit definitions | Admin-only writes |
| `appSettings` | Setting key | Admin-managed launcher configuration | Admin-only writes; public API returns an allowlisted projection |
| `licenseKeys` | Stable license record ID | License metadata and activation state | Admin-only reads/writes; never expose raw key material |
| `licenseDevices` | Stable license+device ID | Device activation records | Server verifies license ownership and device limits |
| `announcements` | Announcement ID | Announcement content and targeting | Admin-only writes; public reads filter enabled/date/platform |
| `adminAuditLogs` | Event ID | Append-only administrative audit events | Server-only append; no client update/delete |
| `socialProfiles` | Firebase UID | Public Social profile | Owner may update allowlisted fields; server controls moderation fields |
| `socialPresence` | Firebase UID | Online/in-game/away state and heartbeat | UID from token; bounded status enum and server timestamp |
| `socialFriendships` | Stable relationship ID | Friend requests, accepted and blocked relationships | Server verifies both participants and state transitions |
| `socialConversations` | Stable conversation ID | Conversation metadata | Server verifies membership before access |
| `socialConversations/{id}/members` | Firebase UID | Membership index | Server-only writes |
| `socialConversations/{id}/messages` | Message ID | Chat messages | Sender UID from token; membership check; bounded content and pagination |
| `socialConversations/{id}/typing` | Firebase UID | Short-lived typing state | Server verifies accepted friendship; TTL/expiry enforced |
| `socialVoiceRooms` | Room ID | Voice room metadata, visibility, capacity, active state, password hash only if password-lock is retained | Server verifies room visibility, entitlement, and host/admin ownership; never return password hashes |
| `socialVoiceRooms/{id}/participants` | Firebase UID | Room presence and heartbeat | Server transaction enforces membership and participant limits; server timestamps and expiry |
| `socialVoiceRooms/{id}/messages` | Message ID | Ephemeral room chat | Server derives sender UID/name from verified identity, validates bounded text, and verifies active room membership |
| `worldInvites` | Invite ID | Private-world invitations | Server verifies inviter, friend relationship, expiry and one-time use |

## Data invariants

1. Firebase UID is the canonical user identifier. Never trust a UID supplied in a request body or query when it can be derived from the verified token.
2. Free/Premium decisions must preserve current admin overrides, plan status, expiry, feature overrides, and device/license limits. A Firestore mirror must not become authoritative until parity tests pass.
3. Every social read must enforce the same visibility rules as the current API, including accepted friendship and conversation/room membership.
4. Use server timestamps for authoritative event times. Client timestamps may be retained only as non-authoritative display metadata.
5. Use bounded page sizes and stable ordering for messages, friends, audit events, and room participants.
6. Use deterministic IDs or idempotency keys for backfill and retryable writes. Preserve source IDs where possible.
7. Expire transient presence/typing/participant records through explicit expiry fields and scheduled cleanup; do not assume Firestore TTL is configured.
8. Voice-room join/capacity checks must be transactional; client-side participant counts are display-only and cannot authorize admission.
9. Never persist plaintext voice-room passwords or trust client-supplied sender identity, host identity, or authoritative timestamps.
8. Do not dual-write production data until retries, idempotency, reconciliation, and partial-failure behavior are tested.

## Current implementation boundaries

- Firestore Admin SDK connectivity is available through `admin/lib/firebase-admin.ts`.
- `/api/social/typing` already uses Firestore for typing documents.
- Profile, friends, search, presence, messages, voice-room metadata, and world-invite operations still include Supabase/Neon paths.
- Android `NuxSocialManager.kt` still has direct legacy RTDB reads/writes for profile fallback/mirroring and voice-room metadata, participants, heartbeat, cleanup, and voice-room messages. Current password checks and participant capacity checks are client-side; they must be moved to server enforcement before Firestore cutover.
- LiveKit remains the media transport; moving room metadata to Firestore does not replace LiveKit.

## Deploying rules

The checked-in `firestore.rules` file is a source-controlled safety baseline only. It is not deployed automatically by this commit. Deploy only after confirming the Firebase project selected by the Firebase CLI is `tg-launcher-d0912` and reviewing the production impact. Admin SDK API routes continue to work because Admin SDK bypasses Firestore Security Rules.

## Cutover gate

No source database may be disabled or deleted until all data domains have a tested Firestore implementation, source/destination reconciliation is clean, Android integration tests pass, production telemetry shows no legacy traffic, and the rollback window has ended.
