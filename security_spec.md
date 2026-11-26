# Security Specification — Josour Firebase Integration

## 1. Data Invariants
- Every document under `/users/{userId}` can only be read, created, or updated by the verified owner (`request.auth.uid == userId && request.auth.token.email_verified == true`).
- `uid` on `/users/{userId}` must equal `request.auth.uid` on create and remain immutable on update.
- Every document under `/users/{userId}/savedSnapshots/{snapshotId}` must belong to an existing parent `/users/{userId}` (or verified owner `userId`), enforce `data.userId == request.auth.uid`, enforce bounded string sizes, and validate `createdAt == request.time`.
- `list` queries on `savedSnapshots` strictly enforce `resource.data.userId == request.auth.uid && request.auth.uid == userId`.
- All other paths are denied by the global catch-all rule (`allow read, write: if false`).

## 2. Dirty Dozen Payloads (Verified Denied)
1. **Unauthenticated read on `/users/uid1`**: `request.auth == null` -> DENIED.
2. **Cross-user read on `/users/uid2` by `uid1`**: `uid1 != uid2` -> DENIED.
3. **Unverified email write on `/users/uid1`**: `email_verified == false` -> DENIED.
4. **UID Spoofing on create `/users/uid1` with `uid: "uid2"`**: `incoming().uid != request.auth.uid` -> DENIED.
5. **Shadow / Ghost field on `/users/uid1` (`isAdmin: true`)**: `.keys().hasOnly(...)` -> DENIED.
6. **Client-forged `createdAt` timestamp on `/users/uid1`**: `incoming().createdAt != request.time` -> DENIED.
7. **Mutating immutable `createdAt` or `uid` on update `/users/uid1`**: `affectedKeys().hasOnly(...)` + immutability check -> DENIED.
8. **Invalid `preferredTool` enum (`"hacked"`)**: enum check -> DENIED.
9. **Oversized `note` (> 240 chars) or `snapshotId` (> 128 chars or invalid regex)**: `.size()` + `isValidId()` -> DENIED.
10. **Cross-user `savedSnapshots` create under `/users/uid2/savedSnapshots/s1` by `uid1`**: `isOwner(userId)` + `userId == request.auth.uid` -> DENIED.
11. **Direct update on immutable `savedSnapshots` with forged `userId` or `createdAt`**: update denied/restricted -> DENIED.
12. **Blanket list query on `/users`**: no `allow list` on `/users` -> DENIED.
