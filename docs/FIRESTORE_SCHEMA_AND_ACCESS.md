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
10. Do not dual-write production data until retries, idempotency, reconciliation, and partial-failure behavior are tested.

## Current implementation boundaries

- Firestore Admin SDK connectivity is available through `admin/lib/firebase-admin.ts`.
- `admin/lib/firestore-shadow.ts` provides best-effort, server-only shadow writes for `users/{uid}`, `plans/{planCode}`, and `appSettings/{key}`. The admin users/plans/settings routes mirror the rows they read from Neon and mirror successful admin updates. Neon remains authoritative; these writes are not a read cutover or proof of parity.
- The same helper now shadows license metadata into `licenseKeys/{licenseId}` using only a SHA-256 fingerprint of the license key (never the raw key), device bindings into `licenseDevices/{hashedLicenseDeviceId}`, and daily AI quota snapshots into `aiUsage/{uid_date}`. Admin license list/create/status/device-release and Android activation flows mirror metadata; entitlement and AI-quota reads mirror the selected user/plan/settings and usage. Neon remains authoritative and these are still best-effort shadows, not a read cutover. A removed device deletes its shadow document.
- Admin user entitlement, plan, settings, license create/status/device release, and Android license activation events also write best-effort records to `adminAuditLogs/{eventId}`. The Neon audit log remains authoritative; no admin audit read path has switched.
- Social friendship list reads mirror relationship metadata into `socialFriendships/{id}`. Direct-message reads/sends mirror conversation metadata, membership, and message documents into `socialConversations/{conversationId}` and its `members`/`messages` subcollections. World Invite list/create/accept/close/heartbeat/revoke operations mirror session and member metadata into `worldInvites/{sessionId}`. Supabase remains authoritative; these are shadow writes only. Invite codes and invite-code hashes are never mirrored.
- Shadow writes include `_migration.source = neon`, schema version, and a server timestamp. They preserve the source record ID. Settings values may include encrypted LiveKit credential fields; plaintext credentials are never added by the mirror helper. Firestore access remains server-side and client rules remain deny-by-default.
- `/api/social/typing` already uses Firestore for typing documents.
- Profile, friends, search, presence, messages, and world-invite operations still include Supabase/Neon paths. Voice-room list/create API requests now perform best-effort Firestore metadata shadow writes after existing Neon entitlement and Supabase authorization checks; Supabase remains authoritative.
- Android `NuxSocialManager.kt` still has direct legacy RTDB reads/writes for profile fallback/mirroring and voice-room metadata, participants, heartbeat, cleanup, and voice-room messages. Current password checks and participant capacity checks are client-side; they must be moved to server enforcement before Firestore cutover.
- LiveKit remains the media transport; moving room metadata to Firestore does not replace LiveKit.

## Deploying rules

The checked-in `firestore.rules` file is a source-controlled safety baseline only. It is not deployed automatically by this commit. Deploy only after confirming the Firebase project selected by the Firebase CLI is `tg-launcher-d0912` and reviewing the production impact. Admin SDK API routes continue to work because Admin SDK bypasses Firestore Security Rules.

## Cutover gate

No source database may be disabled or deleted until all data domains have a tested Firestore implementation, source/destination reconciliation is clean, Android integration tests pass, production telemetry shows no legacy traffic, and the rollback window has ended.

## Voice Room API contract before RTDB retirement

The existing /api/social/voice/token route is a LiveKit token route and currently proxies room create/join/list operations to the existing Social backend. It must not be overloaded with arbitrary Firestore access or treated as a replacement for all RTDB calls.

The migration should expose authenticated server operations with the following responsibilities. Exact route names may follow the existing API conventions, but Android must never receive Firestore Admin credentials or write room documents directly.

| Operation | Request data accepted from Android | Server-derived / enforced behavior | Firestore effect |
|---|---|---|---|
| List rooms | Optional bounded page cursor | Verify user, Social/Voice feature switches, entitlement and room visibility | Read active room summaries only; never include password hashes |
| Create room | Room name, visibility, max participant setting, optional password | Derive host UID/name; validate entitlement, allowed visibility, capacity bounds and password policy | Create room and host participant atomically or through a staged operation with compensation |
| Join room | Room ID and password only when lock is enabled | Derive UID; verify visibility/friendship, room active state, entitlement, password hash and capacity inside a transaction | Add/update participant and server heartbeat atomically |
| Heartbeat | Room ID | Derive UID; confirm active membership; ignore client timestamps | Update server timestamp and expiry |
| Leave room | Room ID | Derive UID; confirm membership; decide host transfer/room close according to explicit policy | Remove participant; close room only when policy requires |
| Read room messages | Room ID and bounded cursor/page size | Verify active membership and enforce retention window | Read ordered message page |
| Send room message | Room ID and text | Derive sender UID/name/avatar and timestamp; validate length, membership and rate limit | Append message with server timestamp and stable idempotency key |
| Issue LiveKit token | Room ID and requested role only | Re-check entitlement, active room membership, room state and allowed publish/subscribe permissions | No Firestore mutation required; issue short-lived LiveKit token |

### Required error and retry behavior

- Use explicit 401 for missing/invalid Firebase identity, 403 for feature/entitlement/visibility denial, 404 for unavailable or non-visible rooms, 409 for capacity/state conflicts, 400 for invalid payloads, and 429 for rate limits.
- Return stable room/message IDs and server timestamps. Android retries must not create duplicate rooms, participants, or messages.
- Room creation must not leave an active Social/Firestore room without a host participant. Prefer a Firestore transaction for Firestore-owned state; if a cross-system staged operation is temporarily required, mark the room pending until all required steps succeed and compensate on failure.
- Keep LiveKit token issuance separate from room chat and participant heartbeat operations. Never infer media authorization merely from possession of a room ID.
- Do not switch Android call sites until every operation above is implemented and tested against the existing UI lifecycle, background behavior, and room polling cadence.
- Current production entitlement checks still read Neon and room metadata still proxies the Social backend. Keep those checks intact until the Neon source project is restored and the authoritative account/entitlement data has been migrated and reconciled.


## Database retirement order (mandatory; not yet authorized)

The requested end state is Firestore-only for application data, while Firebase Authentication remains the identity provider and LiveKit remains the media transport. “Turn off old databases” means retiring Neon PostgreSQL, Supabase TG Social, and Firebase Realtime Database only after their respective data domains have passed the gates below. It does **not** mean disabling Firebase Authentication.

| Legacy service | What must be migrated and proven first | Retirement condition |
|---|---|---|
| Neon PostgreSQL | Profiles, plans, app settings, entitlements/feature overrides, license keys and device activations, announcements, admin audit logs, plus any additional tables discovered in a fresh schema inventory | Source project identity and full export are verified; destination counts and stable IDs reconcile; admin/login/license/update integration tests pass; production reads/writes no longer depend on Neon; rollback window ends |
| Supabase TG Social | Profiles, friendships, conversations, members, messages, reports, room metadata, and any active world/social tables | Full table and storage inventory is reconciled; Firestore endpoints preserve authorization and moderation behavior; Android tests pass; telemetry confirms no Supabase traffic |
| Firebase Realtime Database | Legacy profile fallback/mirrors, voice room metadata, participants, heartbeat, cleanup, and voice-room messages | Every Android RTDB call site has a tested server API replacement; old-client compatibility window ends; RTDB telemetry confirms no remaining reads/writes |

### Current hard blocker

The historical Neon source project expected by the migration is `aged-brook-60915896`. The currently connected Neon account only exposes `little-cell-63202888`, which is not the verified TG Launcher source and must not be used as a substitute. The historical project is not currently present in the recoverable-project listing either. No backfill or destructive action may target the unrelated project. Restore access to the correct Neon project or have the production Vercel database connection independently verified against that exact source before starting Neon export/backfill.

### Final shutdown checklist

- [ ] Identify and verify every production source database and its project/database identity.
- [ ] Create encrypted, restorable backups where reasonably possible; never commit credentials or raw license secrets. If a source cannot be backed up/exported, record the affected data domain, known scope, reason, and explicitly accepted potential loss. Do not block cutover solely on an impossible backup.
- [ ] Complete idempotent backfill and reconcile per-collection/table counts, IDs, and critical field values for all accessible/exportable data. Mark skipped domains separately; never report them as migrated or reconciled.
- [ ] Complete parity tests for login, registration, admin settings, Free/Premium entitlements, licenses/devices, announcements, audit logs, friends, chat, presence, voice rooms, world invites, and app updates.
- [ ] Switch production reads/writes to Firestore behind a reversible release/feature flag.
- [ ] Observe production telemetry and confirm zero legacy database dependencies for the agreed rollback window.
- [ ] Obtain explicit final approval before disabling each legacy service; disable in a controlled order and retain backups through the retention period.

No legacy database has been disabled by this migration branch. The user has explicitly accepted that data which cannot reasonably be backed up/exported may be skipped and potentially lost; document those omissions before retirement. This does not authorize disabling a source while production still depends on it. This section is a retirement plan, not a claim that cutover is complete.
