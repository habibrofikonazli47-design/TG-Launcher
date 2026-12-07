# TG Launcher Firebase / Firestore Migration Plan

## Current production architecture (audited from main)

- **Firebase Authentication**: Android users authenticate with Firebase ID tokens. The Next.js admin backend verifies those tokens through Firebase Identity Toolkit.
- **Neon**: remains the primary database for admin configuration, account plans, entitlements, license keys, and admin-managed settings.
- **Supabase**: remains the active TG Social data backend. The Next.js API proxies authenticated requests to the `tg-social-api` Edge Function.
- **Firebase Firestore**: project `tg-launcher-d0912`, default database in `asia-southeast2`. Firebase Admin SDK connectivity is verified from Vercel. The database currently has zero collections.
- **Legacy Firebase Realtime Database**: Android `NuxSocialManager` still references `nux-production-default-rtdb.asia-southeast1.firebasedatabase.app` for selected legacy Social paths.

## Existing Social API coverage

The Supabase Edge Function already implements:
- `profile`
- `friends`
- `search`
- `presence`
- `messages`
- `voice_rooms`
- `world_invites`

Next.js routes proxy several of these operations. The Android client already uses the Next.js/Supabase path for friends, search, presence, chat messages, and world-invite operations.

## Remaining legacy RTDB dependencies in Android

The current `NuxSocialManager.kt` still contains direct RTDB requests for:
- Legacy profile lookup/fallback and profile mirror writes
- Typing indicators
- Voice-room metadata and participant records
- Voice-room chat messages and participant heartbeats

These must not be redirected to Firestore by changing only the hostname. Their data shapes, access checks, ordering, heartbeat behavior, and client polling semantics need an explicit replacement.

### Voice-room security and compatibility findings

- Supabase currently owns room discovery and metadata (`id`, `room_name`, `created_by`, `visibility`, `max_participants`, `is_active`, `created_at`). The token route also checks account status, expiry, admin voice switches, and Free/Premium entitlement before issuing LiveKit credentials.
- Android separately stores room password, host display fields, participant maps, and chat in RTDB. The current join-password comparison happens on the Android client before writing the participant node; the Supabase join operation itself checks public/friends/private visibility but does not validate a room password. This is not a server-enforced password gate and must not be copied into Firestore as-is.
- The current client creates a room in Supabase first, then writes RTDB room/participant data and a legacy root mirror. If RTDB setup fails, the Supabase room may already exist. A replacement must use server-side transactions/compensating cleanup or a staged room state to avoid orphaned active rooms.
- Room participant capacity is currently checked by the Android UI/model, not atomically enforced by the Supabase join operation. Firestore implementation must enforce `maxParticipants` atomically in a transaction and prevent duplicate/racing joins from exceeding capacity.
- The Android client sends sender identity/name/photo and timestamps for voice-room chat. A server endpoint must derive sender UID and authoritative timestamp from the verified Firebase identity; client-supplied sender identity must not be trusted.
- Do not store plaintext room passwords in Firestore. Use a server-verified password hash (or remove password locking only after an explicit product decision), rate-limit attempts, and never return the hash to room listings.
- Preserve LiveKit as media transport. LiveKit token issuance remains gated by the existing admin switches, active account, expiry, plan/feature overrides, room visibility, and membership checks.

## Proposed Firestore collection layout (target design; not deployed)

- `socialProfiles/{uid}`
- `socialPresence/{uid}`
- `socialFriendships/{friendshipId}`
- `socialConversations/{conversationId}/messages/{messageId}`
- `socialConversations/{conversationId}/typing/{uid}`
- `socialVoiceRooms/{roomId}`
- `socialVoiceRooms/{roomId}/participants/{uid}`
- `socialVoiceRooms/{roomId}/messages/{messageId}`

All writes should initially go through authenticated server-side API routes using Firebase Admin SDK. Firestore client rules should remain deny-by-default until each access pattern has been reviewed. Never expose service-account credentials in the Android APK.

## Safe migration sequence

1. Keep current Neon and Supabase production paths running.
2. Add and test Firestore server-side repository helpers and authenticated endpoints in parallel; do not switch Android traffic yet.
3. Add schema validation, ownership checks, friend visibility checks, bounded queries, and rate limits.
4. Validate the profile/presence shadow mirrors against Supabase; only after parity and integration tests should reads be moved to Firestore. Typing already uses Firestore server-side.
5. Migrate voice-room participants/messages only after the replacement preserves room entitlement, visibility, participant limits, heartbeat cleanup, and LiveKit token authorization.
6. Backfill legacy data only where required and after validating export/import counts. Do not delete the source database during verification.
7. Run Android integration tests for login, friends, chat, presence, voice rooms, and background behavior.
8. Retire old RTDB paths only after production telemetry confirms no remaining clients depend on them.

## Domain configuration findings

- The canonical admin/API domain is `https://tg-launcher-admin-sigma.vercel.app`.
- Android authentication and entitlement APIs already use this canonical domain.
- The update endpoint already uses this canonical domain.
- `NuxConfig.SERVER_BASE_URL` defaults to this domain in Gradle, but its derived `/upload/image` and `/android-key` paths do not currently correspond to routes found in the admin API tree. Do not treat those paths as valid merely because the host is correct.
- The LiveKit token route exists at `/api/social/voice/token`; the Android voice manager calls this route.
- Keep the canonical domain centralized and verify every path before changing production build configuration.

## Current verification

The protected Firebase Admin diagnostic endpoint successfully returned:
- `connected: true`
- `projectId: tg-launcher-d0912`
- `databaseId: (default)`
- `collectionCount: 0`

This confirms server connectivity only. It does not mean Social data has been migrated to Firestore.

## Detailed Android RTDB call-site inventory (2026-12-08)

A follow-up read-only pass mapped the remaining calls in `NuxSocialManager.kt` to their owning methods and logical paths. This is an implementation checklist, not permission to change the production data source.

| Android method / flow | Current RTDB path(s) | Replacement requirement |
|---|---|---|
| `fetchUserProfile(uid, token)` | `shared_social/public_profiles/{uid}`, then legacy `android/users/{uid}/profile`, `windows/users/{uid}/profile`, and `users/{uid}/profile` fallbacks; also reads `users/{uid}` | Authenticated profile API must preserve the intended legacy fallback policy during a controlled transition; define which source is authoritative and stop exposing legacy account records after reconciliation. |
| Profile photo mirror | `shared_social/public_profiles/{uid}` | Server derives UID from verified Firebase token; allowlist avatar/profile fields; no client-selected UID writes. |
| `fetchVoiceRooms()` and room cleanup | `shared_social/voice_rooms/{roomId}`, `shared_social/voice_rooms/{roomId}/participants/{uid}`, plus legacy `voice_rooms/{roomId}/participants/{uid}` cleanup | Server-side room listing, expiry cleanup, and idempotent legacy mirror retirement; preserve visibility and entitlement rules. |
| Voice-room creation | `shared_social/voice_rooms/{roomId}` and legacy root `voice_rooms/{roomId}` | Create room and host participant in a Firestore transaction or staged server workflow; do not leave an active room if participant setup fails. |
| `joinVoiceRoom()` | `shared_social/voice_rooms/{roomId}/participants/{uid}` | Server verifies room visibility, entitlement, password if retained, and capacity atomically before adding participant. |
| `joinVoiceRoomInternal()` heartbeat | `shared_social/voice_rooms/{roomId}/participants/{uid}` | Server-owned heartbeat timestamp/expiry; clients must not set authoritative timestamps or another UID. |
| `leaveVoiceRoom()` | Deletes participant under `shared_social/voice_rooms/{roomId}` and legacy `voice_rooms/{roomId}`; checks participants and may remove empty room | Authenticated leave endpoint; server decides room deletion and cleans legacy mirror only after verifying membership/state. |
| `fetchVoiceRoomMessages(roomId)` | `shared_social/voice_rooms/{roomId}/messages` | Paginated, membership-authorized message read with stable ordering and bounded history. |
| `sendVoiceRoomMessage(text)` | `shared_social/voice_rooms/{roomId}/messages` | Server derives sender UID/name/photo and timestamp; validate membership, text length, rate limits, and room state. |

### Required migration guardrails for these call sites

- Do not simply change `RTDB_BASE` or rewrite the hostname. Each call has different read/write semantics and some paths are legacy compatibility mirrors.
- Keep LiveKit as the audio/video media transport; only migrate room metadata, participant presence, and text messages.
- Do not copy client-side room-password checks or capacity checks into the new design. Password verification must be server-side (store only a strong hash if the lock feature remains), and capacity must be transactionally enforced.
- Use stable document IDs and idempotency keys for create/join/leave/message operations so retries cannot duplicate participants or messages.
- Before removing each legacy path, compare source and destination records, run authenticated Android integration tests, observe production traffic, and retain a rollback window.

