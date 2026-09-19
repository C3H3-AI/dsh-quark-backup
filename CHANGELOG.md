# Changelog

## [0.3.0] - 2026-09-19

### Added
- **Backup retry with exponential backoff** (`withRetry` / `backoffDelay` in
  `lib/quark.js`). `upload()` now retries a failed sync up to 3 attempts total,
  waiting 1s → 3s → 9s. The retry trail (which attempt, why it failed, how long
  it waited) is recorded in `stats.lastAttempts` and in each `history` entry, so
  a flaky network is visible after the fact instead of silently losing a backup.
  `stats.retriedSyncs` counts syncs that needed a retry.
  The sleep function is injectable, so tests assert the exact backoff intervals
  with a mock timer and never actually wait.
- **Storage usage** (`getStorageUsage`). Reads `get-user-info` and reports
  `vipInfo.used` / `vipInfo.capacity`; the panel shows "已用 X GB / 共 Y GB"
  plus a percentage bar. Percent is `null` (not `Infinity`) when capacity is 0,
  and a missing `vipInfo` is reported as an error rather than a fabricated size.
  New API action: `storage`.
- **Manual restore** (`findFile` / `download` / `restore`). Resolves a cloud
  filename to its FID, then downloads it via `download --fid`. New API action:
  `restore`.
- 43 new unit tests (`test/v030.test.js`); 111 total.

### Security
- Restore refuses to overwrite an existing local file unless the caller passes
  **both** `overwrite: true` and `confirmed: true`. Without confirmation the
  request returns `needs_confirm` **before** any CLI call is made, and the
  existing file is left byte-for-byte untouched (asserted in tests). The default
  path never passes `--overwrite`, so the CLI auto-renames on collision.

### Fixed
- Infrastructure failures are distinguished from transient ones. `ENOENT`,
  `EACCES`/`EPERM`, timeouts and a missing skill directory fail fast (`isFatalError`)
  instead of burning three attempts — this also preserves the pre-0.3.0 contract
  that a spawn failure rejects immediately.

### CLI capability notes (verified against `scripts/quark-drive.cjs`, 2026-09-19)
- `get-user-info` **exists** and emits
  `{ vipInfo: { vipType, expiresIn, used, capacity }, userInfo: { nickname } }`.
  The capacity fields are `used` / `capacity` — **not** `total_capacity` /
  `use_capacity` (those strings do not occur anywhere in the CLI).
- `download` **exists** but accepts only `--fid`, `--output-dir`, `--overwrite`.
  There is **no download-by-filename option**, so restore must resolve the name
  to a FID via `browse` first. It also does not overwrite by default.
- There is **no** dedicated quota/space command other than `get-user-info`.

## [0.2.0] - 2026-09-19

### Fixed
- **Environment detection**: the Quark CLI decides whether it is running inside
  an agent environment with `DSH_SESSION_ID || DSH_HOME`. The previous code
  injected `DSH_SHELL`, which **does not appear anywhere in the 509KB CLI** —
  a dead assignment whose comment was misleading. It happened to work because
  `DSH_HOME` was also set. Now `DSH_SESSION_ID` is injected explicitly, with a
  regression test asserting that `DSH_SHELL` alone is *not* sufficient.
- **`_result()` picked the wrong line**: it used `find()` (first match), but the
  CLI prints several `list` rows before the authoritative `result` row, so a
  mid-process row could be mistaken for the outcome. Now takes the *last* match.
- **Array leaked past the type guard**: `parseLine('[1,2]')` returned an array
  (`typeof [] === 'object'`), causing odd `.action` access downstream. Now
  rejected with `Array.isArray`.
- **Instant-upload (秒传) reported `uploaded: 0`** — success is determined by
  `code == 0`; `successCount` is now backfilled from the actual file count.

### Added
- **51 unit tests** (`node:test`, zero dependencies) — all network and CLI
  interaction is mocked; nothing under `test/` imports `child_process`.
- Warning banners on `scripts/test.js` and `scripts/sync-test.js`, which
  **really do upload** to Quark Drive. These are manual E2E helpers, not tests.
- `LICENSE` (MIT), `CHANGELOG.md`, `.gitignore`.

## [0.1.1] - 2026-09-14
- Initial release.
