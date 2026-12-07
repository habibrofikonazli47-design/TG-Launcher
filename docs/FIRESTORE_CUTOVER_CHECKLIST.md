# Firebase Firestore Cutover Checklist

## Purpose

Move TG Launcher application data to Firebase Firestore while retaining Firebase Authentication. This is a staged migration plan; it does not authorize deleting or disabling any existing database.

## Audited production architecture

- Firebase Authentication is the Android identity provider.
- Firebase project: `tg-launcher-d0912`.
- Firestore Admin SDK connectivity from Vercel was previously verified; the diagnostic reported zero collections at that time.
- Neon PostgreSQL currently backs admin configuration, user profiles/entitlements, plans, licenses, announcements, and audit logs.
- Supabase Edge Function currently backs TG Social operations.
- Android still contains legacy Firebase Realtime Database references for selected Social/Voice paths.

## Read-only Neon inventory (2026-12-08)

The linked Neon project has these application tables and row counts:

| Table | Rows |
|---|---:|
| profiles | 6 |
| plans | 2 |
| app_settings | 8 |
| license_keys | 11 |
| licenses | 0 |
| license_devices | 0 |
| announcements | 0 |
| admin_audit_logs | 138 |
| social_profiles | 0 |
| social_friendships | 0 |
| social_conversations | 0 |
| social_conversation_members | 0 |
| social_messages | 0 |
| social_voice_rooms | 0 |

Plan codes are `free` and `premium`. Application settings keys are `accounts`, `appearance`, `game`, `general`, `renderer`, `security`, `social`, and `updates`.

Counts are an audit snapshot, not a migration payload. Do not export secrets, passwords, service-account credentials, or license key values into source control.

## Source access verification (2026-12-08)

The historical TG Launcher Neon production project recorded in earlier setup work is `aged-brook-60915896`. The currently connected Neon account exposes only `little-cell-63202888`, whose `neondb` database has no application tables. The historical project is not present in the active or recoverable project listing for this connection. Do not treat the empty `little-cell` project as the TG Launcher source and do not write migration data there. Re-establish access to `aged-brook-60915896` (or verify the current production `DATABASE_URL` target) before performing the core-data backfill.

The active TG Social Supabase project `fhwsyrabtglrsdrdbzae` is healthy; its inspected public Social tables currently report zero rows. This is only a table inventory, not proof that RTDB has no remaining records. The separate Supabase project `adp` is inactive and must not be modified as part of this cutover without a fresh source-of-truth check.

## Android legacy RTDB dependency audit (2026-12-08)

A read-only audit of `NuxSocialManager.kt` on `firebase-firestore-migration` confirms direct RTDB calls remain for legacy profile lookup/fallback and `photoURL` mirroring, plus voice-room metadata, participant heartbeats/cleanup, and voice-room messages. Typing indicators already use `/api/social/typing`; profile and presence already use `/api/social/profile` and `/api/social/presence` (currently Supabase-authoritative with Firestore shadow writes). Do not remove the RTDB base URL or switch the remaining calls until equivalent authenticated Firestore endpoints, authorization checks, and runtime parity tests exist.

## Proposed Firestore collections

- `users/{uid}`: profile, status, role, plan, expiry, feature overrides, limit overrides.
- `plans/{planCode}`: feature and limit definitions.
- `appSettings/{key}`: admin-managed settings.
- `licenseKeys/{licenseId}`: license metadata and activation state; protect key material.
- `licenseDevices/{licenseId_deviceId}`: device activation records.
- `announcements/{announcementId}`: announcement content and targeting.
- `adminAuditLogs/{eventId}`: append-only admin audit records.
- `socialProfiles/{uid}`, `socialPresence/{uid}`.
- `socialFriendships/{friendshipId}`.
- `socialConversations/{conversationId}`, with `members`, `messages`, and `typing` subcollections.
- `socialVoiceRooms/{roomId}`, with `participants` and transient `messages` subcollections.
- `worldInvites/{inviteId}`.

## Required migration controls

1. Keep Neon, Supabase, and legacy RTDB available during migration.
2. Implement Firestore server-side repositories using Firebase Admin SDK only. Never ship service-account credentials in the Android APK.
3. Keep Firestore client rules deny-by-default; route privileged operations through authenticated server endpoints.
4. Validate Firebase ID tokens on every user-scoped API request. Derive UID from the verified token, never from an untrusted request body.
5. Preserve authorization semantics: admin roles, Free/Premium entitlement precedence, expiry, per-user overrides, license limits, friend visibility, room membership, and LiveKit authorization.
6. Back up/export source data securely; compare source and destination counts and stable IDs before any read cutover.
7. Prefer staged read cutover by domain. Dual-write only with idempotency keys and reconciliation; avoid uncoordinated dual writes.
8. Run integration tests for login, registration, profile, plans, admin settings, licenses, friends, chat, presence, typing, voice, world invites, and update configuration.
9. Monitor errors and compare read/write telemetry before disabling any legacy path.
10. Keep each source available until its replacement is tested and cut over. A backup is preferred but is not a blocker when it cannot reasonably be created; document skipped/unrecoverable data and its potential loss. Do not claim that skipped data was migrated. Once the replacement is stable and the user-approved cutover is complete, retire the old service even if explicitly skipped data could not be recovered.

## Cutover order

1. Core account profiles, plans, app settings, and admin entitlements.
2. License keys, device activations, announcements, and audit logs.
3. Social profiles, friendships, search, and presence.
4. Conversations, messages, and typing indicators.
5. Voice room metadata, participants, and transient messages; retain LiveKit as the media transport.
6. World invites and any remaining legacy RTDB paths.
7. Final verification, agreed observation window, then retire Neon/Supabase/RTDB after telemetry confirms zero production dependencies. Data that was inaccessible or could not reasonably be exported may remain unmigrated and be lost, as explicitly accepted by the user; record it before retirement.

## Current status

- [x] Android install and launch confirmed by user on TG Launcher 1.1.7-tg404 (ARM64-only).
- [x] User login and registration confirmed by user.
- [x] Newly registered account visible in Admin Panel confirmed by user.
- [x] Read-only Neon inventory collected.
- [x] Firestore collection/access contract documented in `docs/FIRESTORE_SCHEMA_AND_ACCESS.md`.\n- [x] Deny-by-default client rules source file committed as `firestore.rules` (not yet deployed).\n- [ ] Firestore collections provisioned and production security rules deployed after project/impact review.
- [ ] Backfill and reconciliation completed for all accessible/exportable data; explicitly skipped inaccessible or non-exportable data is recorded with known scope and accepted loss.
- [x] Profile and presence API routes have non-blocking Firestore shadow writes on the migration branch; Supabase remains authoritative.\n- [ ] Shadow-write parity, error monitoring, and authenticated end-to-end tests completed.\n- [ ] Remaining API routes switched and integration-tested.
- [ ] Android legacy RTDB callers removed.
- [ ] Production cutover and rollback window completed.
- [ ] Legacy databases retired.

