# Changelog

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
