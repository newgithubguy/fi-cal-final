# Changelog

## Unreleased

### Added
- **Full backup and restore for moving to a new server.** The Admin Console can download one passphrase-encrypted `.fcbackup` file containing the whole database and the SMTP settings. A brand-new install (no users) shows **Restore from a backup** on the login page; the saved SMTP password is re-encrypted with the new server's key. Restore is refused once any user exists.
- Redesigned login page with a feature list and calendar preview, a public in-app **What's New** page (`/whats-new.html`), and `USER_GUIDE.md`.

## 2026-12-13 (v1.7.0)

### Added
- **Dark mode** with a light/dark toggle on every page. It follows your system setting until you choose, and your choice is remembered. Charts redraw in the new theme immediately.
- **Collapsible sidebar panels** (Recent Transactions, Highlighted Day, Notes, Calculator). Each remembers whether it was open or closed; Notes and Calculator start collapsed.
- **Overdrawn days** in the calendar get a subtle red tint, and the running balance is now the prominent (bold, larger) figure in each day cell, shown beneath the day's change.
- A consistent **SVG icon set** (`icons.svg`) replaces the emoji icons, so icons look the same on every device and follow the theme colors.
- Helpful **empty-state hints** in the sidebar and transaction lists.

### Changed
- Compact, left-aligned page header with the logo, title and theme toggle; the same header style is used on the Graph, Categories, Profile and Admin pages.
- Amounts use tabular numerals and are right-aligned so digits line up. On phones, very narrow calendar cells show compact amounts (for example `$1.8K`).
- Smaller text was raised to a shared type scale (nothing below 0.8rem except phone calendar amounts), and a few colors were adjusted for contrast (muted text, green amounts, gold text).
- Transitions only animate the properties that change and respect the system "reduce motion" setting. All buttons and inputs now show a visible keyboard focus ring.
- Touch targets are 40-44px on phones.
- The calendar controls wrap instead of overflowing on mid-size screens.
- Login page now uses the shared theme colors.

### Fixed
- "Clear all data" now also removes the user's alert preferences, login codes and sessions, and signs them out.

## 2026-12-12 (v1.6.0)

### Added
- Added a **Profile** page (`profile.html`): edit your name, change your email with a code-verified flow, choose email alerts, export your data, and delete your own account.
- Added optional **email alerts** that each user turns on or off (all off by default): a negative balance warning (looks 60 days ahead, sent once per episode) and upcoming bill reminders (a daily digest sent a chosen number of days before bills are due, default 2). Includes a **Send me a test email** button. Requires SMTP to be enabled and a verified email.
- Added **Monthly Budgets** on the Categories page: set a monthly limit per category (or merchant) with progress bars that turn amber at 80% and red when over.
- Added **Income / Expenses / Net totals** to each of the previous, current, and following month panels.
- Added **Export everything**: `GET /api/export` downloads all of a user's accounts, transactions, budgets, and settings as JSON.
- Added **database backups** for administrators: automatic daily backups (`BACKUP_INTERVAL_HOURS`, `BACKUP_KEEP`), a **Back up now** button, and downloads in the Admin Console. Backups use `VACUUM INTO`, so they are consistent while the app runs.
- Added `DELETE /api/accounts/:id` and `DELETE /api/profile`.
- Added `user_preferences`, `alert_log`, `budgets`, and `sessions` tables and `accounts.position` / `accounts.revision` columns, all with automatic migration.

### Changed
- **Safer saving:** saving no longer deletes and re-inserts everything. Accounts are saved by name, color, and order; only accounts whose transactions changed are sent, and all changes are applied in one database transaction. Each account carries a revision, so a save made from an out-of-date window or device is rejected and the latest data is reloaded instead of overwriting newer changes.
- A failed load can no longer be mistaken for "no accounts" and replace your data with an empty account.
- Failed saves are retried automatically, and the browser warns before you leave with unsaved changes.
- **Sessions are now stored in SQLite**, so users stay signed in across server restarts. When `SESSION_SECRET` is not set, a secret is generated once and stored next to the database.
- The server only serves the browser files (HTML, JS, CSS, images). Server code, configuration, and data files are no longer reachable over HTTP.
- Admin password resets sign the user out everywhere else.
- Category and merchant names are escaped when rendered on the Categories page.

### Fixed
- Clearing all data now also removes entry histories (they were left behind) and budgets.
- Creating or saving an account with an id owned by another user is rejected instead of overwriting it.

## 2026-12-12 (v1.5.0)

### Added
- Added email sign-in with a one-time 6-digit code or magic link. Codes expire after 10 minutes, work once, lock after 5 wrong attempts, and requests are rate limited.
- Added **SMTP provider** settings and a **Send test email** tool to the Admin Console. The SMTP password is stored encrypted. `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, and `BASE_URL` environment variables act as defaults.
- Added first name, last name, and email to user accounts (`users.email`, `users.first_name`, `users.last_name` with automatic database migration).
- Added a profile prompt that asks existing users to add their name and a code-verified email on their next login.
- Added **Set name** and **Set email** actions and name display to the Admin Console user table.
- Added drag-and-drop reordering of accounts in the accounts sidebar; dropping an account at the top makes it the primary account.
- Added collapsible **Previous Month** and **Following Month** transaction panels above and below the current month panel on the right.
- Added `nodemailer` dependency and `settings` / `login_codes` database tables.

### Changed
- New users now register with first name, last name, and email only (no password) and confirm with an emailed code. The first account on a new install still uses username and password and becomes the administrator.
- The Admin Console Add user form now requires first name, last name, and email.
- Email sign-in sessions never receive admin access; admins use the password-based admin login.
- Removed the full-height right sidebar chrome; the month transaction panels now float on the page background.
- The header now shows the user's full name when available.

### Security
- Magic links are built from the configured public site URL only, never from the request Host header.
- Login codes and tokens are stored hashed; sign-in responses do not reveal whether an email has an account.

## 2026-04-30 (v1.4.0)

### Added
- Added a vertical "Today" marker line on the Graph page for line and bar chart modes.
- The marker is a gold dashed vertical line with a "Today" label, matching the app accent color.
- The line is automatically hidden when the current date falls outside the selected date range.
- Account label colors now persist correctly after page reload and server restart.

### Fixed
- Fixed account color not being saved to or returned from the database when saving or loading accounts.

## 2026-03-24 (v1.3.2)

### Changed
- Bumped application version metadata from 1.3.0 to 1.3.2.
- Updated Docker, Compose, and Portainer version tags for the 1.3.2 release.
- Refreshed static asset cache-busting query strings for the 1.3.2 release.

## 2026-03-24 (v1.3.0)

### Changed
- Bumped application version metadata from 1.2.0 to 1.3.0.
- Updated Docker, Compose, and Portainer version tags for the 1.3.0 release.
- Refreshed cache-busting version strings for static assets.

## 2026-03-23 (v1.2.0)

### Added
- Added account color customization with 10-color preset palette.
- Added colored indicator dot on account names in the sidebar.
- Added **Manage Payees & Descriptions** modal accessible via the 📝 button.
- Added ability to edit payee entries in the manager.
- Added ability to delete payee entries from history.
- Added ability to edit description entries in the manager.
- Added ability to delete description entries from history.
- Added tab-based navigation between Payees and Descriptions in the manager.
- Added `color` column to accounts table with automatic database migration.

### Changed
- Updated color picker modal with smooth animations and better UX.
- Improved account button layout to include color picker button.

### Fixed
- None

## 2026-03-23 (v1.1.1)

### Added
- Added an Income / Expense selector to the Add Transaction form.
- Added an Income / Expense selector to the Edit Transaction form.
- Added color-coded transaction type dropdown styling: Expense is red and Income is green.
- Added a repository .gitignore file to exclude node_modules from version control.

### Changed
- Moved the Transactions panel below the Add Transaction panel.
- Refined stacked workspace panel sizing for a cleaner vertical layout.
- Updated the Payee label text to Payee / Description in add and edit transaction forms.
- Updated selected non-today calendar days to use a white background.
- Updated documentation to reflect the current transaction entry workflow and layout.

### Fixed
- Fixed add transaction amount handling so users no longer need to enter negative numbers for expenses.
- Fixed edit transaction amount handling so transaction type controls the stored amount sign.
- Fixed server-side recurrence expansion so one-time transactions are not treated as unknown recurrence types.
- Fixed server-side recurrence handling to support daily recurrence consistently with the UI.