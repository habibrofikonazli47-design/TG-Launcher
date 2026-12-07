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

## Supabase Edge Function parity blocker (2026-12-08)

A read-only inspection of the active `tg-social-api` Edge Function on project `fhwsyrabtglrsdrdbzae` reports version 7. Its deployed World Invite handler includes an `accept_session` action that is absent from the current migration-branch source. The active function and branch source are therefore not yet proven equivalent. Do not deploy the branch copy over the active function until all live actions, request/response shapes, authorization checks, and Android callers have been reconciled and tested. The migration-branch World Invite GET response now exposes `memberStatus` so Firestore shadows can preserve invited/accepted/joined state; this source change is not active until a reviewed Edge Function deployment is approved.

## Android legacy RTDB dependency audit (2026-12-08)

A read-only audit of `NuxSocialManager.kt` on `firebase-firestore-migration` confirms direct RTDB calls remain for legacy profile lookup/fallback and `photoURL` mirroring, plus voice-room metadata, participant heartbeats/cleanup, and voice-room messages. Typing indicators already use `/api/social/typing`; profile and presence already use `/api/social/profile` and `/api/social/presence` (currently Supabase-authoritative with Firestore shadow writes). Do not remove the RTDB base URL or switch the remaining calls until equivalent authenticated Firestore endpoints, authorization checks, and runtime parity tests exist.

## Admin/API Neon dependency inventory (2026-12-08)

A repository code search on the migration branch confirms that the Neon repository helper is still imported by these production API modules. These are migration blockers; do not disable Neon until each module has a Firestore-backed replacement and its behavior is integration-tested:

- `admin/lib/db.ts`: Neon SQL client and runtime schema creation for profiles, licenses, plans, settings, announcements, license keys/devices, audit logs, OTP verification/send logs, and AI usage.
- `admin/lib/social-db.ts`: social data repository also imports the database helper; inspect and migrate its remaining SQL operations with the Social cutover.
- `admin/app/api/admin/users/route.ts`: admin user/profile operations.
- `admin/app/api/admin/plans/route.ts`: Free/Premium plan definitions.
- `admin/app/api/admin/settings/route.ts`: admin-managed settings.
- `admin/app/api/admin/overview/route.ts`: admin dashboard metrics.
- `admin/app/api/admin/license-keys/route.ts`: license key and device management.
- `admin/app/api/admin/database/route.ts` and `admin/app/api/admin/database/test/route.ts`: Neon-specific database diagnostics/maintenance; replace with Firestore health/diagnostics or retire the Neon-only controls.
- `admin/app/api/auth/[...path]/route.ts`: account/auth flows, including profile and email OTP persistence.
- `admin/app/api/auth/android/activate/route.ts`: Android license activation.
- `admin/app/api/auth/android/ai-quota/route.ts`: AI usage quota accounting.
- `admin/app/api/app/config/route.ts` and `admin/app/api/app/entitlements/route.ts`: launcher config and entitlement reads.
- `admin/app/api/getAndroidVersion/route.ts`: version/update configuration.
- `admin/app/api/social/voice/token/route.ts`: existing voice entitlement check still reads Neon even though room metadata now has a Firestore shadow write.
- `admin/app/api/social/world-invites/transport-token/route.ts`: world-invite transport authorization still depends on the legacy repository.

The search also found the Neon driver dependency in `admin/package.json`. Remove it only after no production route imports the Neon repository. The current migration branch still has this dependency; no Neon shutdown is safe yet. Search results are an import/use inventory, not proof that every branch or dynamic SQL call has been exhaustively migrated.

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
- [x] Profile and presence API routes have non-blocking Firestore shadow writes on the migration branch; Supabase remains authoritative.
- [x] Admin users, plans, and settings routes have best-effort Firestore shadow writes on the migration branch; Neon remains authoritative and no read cutover has occurred.
- [x] License key metadata (fingerprint only), device bindings, Android activation results, entitlement profile/plan reads, public app config, and daily AI quota snapshots now have best-effort Firestore shadow writes; Neon remains authoritative and no read cutover has occurred.
- [x] Selected admin audit events (user entitlement, plan, settings, license operations, Android license activation) also have best-effort Firestore shadows; Neon audit log remains authoritative.
- [x] Social friendship reads, direct-message reads/sends, and World Invite session/member operations now have best-effort Firestore shadows; Supabase remains authoritative.\n- [ ] Shadow-write parity, error monitoring, and authenticated end-to-end tests completed.\n- [ ] Remaining API routes switched and integration-tested.
- [ ] Android legacy RTDB callers removed.
- [ ] Production cutover and rollback window completed.
- [ ] Legacy databases retired.

