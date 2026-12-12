# Changelog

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