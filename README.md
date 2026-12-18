# Finance Calendar Mobile

Mobile-friendly version of the Finance Calendar app, based on the original project.

Simple browser-based finance tracker with:
- **Multi-account support** - Create separate calendars for different accounts
- **Account color customization** - Assign custom colors to accounts for visual organization
- **Drag-and-drop account ordering** - Reorder accounts by dragging them above or below each other
- **Email sign-in** - Passwordless login with a one-time code or magic link; SMTP is configured in the Admin Console
- **Registration with name and email** - New users provide first name, last name, and a verified email
- **Previous / current / following month panels** - Three collapsible transaction lists on the right, each with income, expense, and net totals
- **Email alerts (opt-in)** - Each user can turn on negative balance warnings and upcoming bill reminders from their Profile page
- **Monthly budgets** - Set spending limits per category on the Categories page with progress bars
- **Profile page** - Edit your name, verify a new email, manage alerts, export all your data, or delete your account
- **Light and dark themes** - Toggle on every page; follows your system setting until you choose and remembers your choice
- **Collapsible sidebar panels** - Recent Transactions, Highlighted Day, Notes and Calculator each open and close independently and remember their state
- **Safer saving & persistent sessions** - Conflict-aware saves and sign-in that survives restarts
- **Database backups** - Automatic daily backups plus on-demand backup and download for administrators
- **Linked transfers** - Transfer money between accounts (creates matching transactions)
- Calendar view with daily totals and running balance
- **Income vs Expenses graph** - Visualize financial trends over time
- **Category breakdown** - Analyze spending by category with doughnut charts
- **Recurring transactions** - Automatically expand weekly, bi-weekly, monthly, quarterly, and yearly transactions
- **Recurring end date support** - Optionally stop recurring series on a selected date
- **Transaction color tags** - Assign a color to each transaction and reuse those colors in category charts
- **Income / Expense selector** - Choose transaction type instead of manually entering negative amounts
- **Payee & Description management** - Edit or delete saved payees and descriptions from a centralized manager
- CSV import/export with recurring transaction expansion
- Built-in calculator positioned in the accounts sidebar
- Keyboard calculator support (top-row numbers and numpad)
- Highlighted-day sidebar window showing transactions for the selected date
- Compact workspace layout with Add Transaction stacked above Transactions below the calendar
- Data persistence with SQLite database (Docker) or browser storage

## Run

### Option 0: Docker Container (Mobile Project)

From the `fi-man-mobile` folder:

Optional: copy environment defaults and customize version/secret:

```bash
cp .env.example .env
```

PowerShell:

```powershell
Copy-Item .env.example .env
```

```bash
docker compose up -d --build
```

Then open: `http://localhost:8081`

Stop container:

```bash
docker compose down
```

### Option 1: Local Development (Recommended for Development)
Requires Node.js installed.

```bash
# Install dependencies
npm install

# Start the server
npm start

# Open in browser: http://localhost:3000
```

#### Local Run Checklist

1. Install Node.js 18+ (Node.js 20 recommended).
2. From the project root, run:

```bash
npm install
npm start
```

3. Open `http://localhost:3000`.
4. If this is first run, register a user account on the login page.

#### Local Troubleshooting

- If port 3000 is in use, stop the process using it and restart `npm start`.
- If dependencies fail to install, delete `node_modules` and rerun `npm install`.
- Verify the API is reachable at `http://localhost:3000/api/health`.

### Option 2: Docker Container (Best for Production/Sharing)
Requires Docker and Docker Compose.

```bash
# Quick start with Docker Compose
docker compose up -d --build
```

Access at: `http://localhost:8081` or `http://YOUR_MACHINE_IP:8081`

For detailed Docker setup instructions, see [DOCKER_SETUP.md](DOCKER_SETUP.md).

For post-deploy verification, use the [SMOKE_TEST.md](SMOKE_TEST.md) checklist.

**Prefer a UI?** Use [Portainer](PORTAINER_SETUP.md) for easy container management without command line.

### Option 3: Static HTML (Offline, Limited Features)
Open `index.html` directly in your browser for a basic offline experience (no persistent storage).

## Use

### Accounts
- Click the **+** button in the left sidebar to create new accounts
- Click an account name to switch between them
- Each account has its own separate transaction history
- Click the **✎ (edit)** button to rename any account
- Click the **🎨 (color)** button to change an account's color - choose from 10 preset colors or remove the color
- Click the **⭐ (star)** button on non-primary accounts to make them the primary account (moves them to the top)
- Drag an account above or below another account to reorder them (dropping it at the very top makes it the primary account)
- Click the **×** button to delete accounts (only available for non-primary accounts)
- The primary account (first account) is protected from deletion and cannot be switched with the "×" button

### Email Sign-in (Code / Magic Link)
- Open the **Admin Console** (`/admin`) and fill in **SMTP provider** (host, port, username, password, From address). Tick **Enable email sign-in**, save, then use **Send test email** to confirm it works.
- Set **Public site URL** (for example `https://fical.example.com`) to include a one-click magic link in the email; leave it blank to email the 6-digit code only. The link is built only from this setting, never from the request's Host header.
- The login page then shows **Sign in with email**. Codes expire after 10 minutes, work once, and are locked after 5 wrong attempts; requests are rate limited.
- **Registration:** the very first account on a new install is created with first name, last name, email, username and password and becomes the administrator. After that, **Register** asks new users for first name, last name and email only (no password): a code is emailed and the account is created once it is entered. Email sign-in with an address that has no account also asks for a name before creating one. Registration needs email sign-in to be enabled.
- **Existing users** without a name (or, once email sign-in is on, a verified email) are asked to complete their profile when they next log in; they can choose "Remind me later" for the session. The email is verified with a code before it is saved.
- To link an existing user to an email address, use **Set email** in the admin user table; **Set name** edits a user's name. The Add user form requires first name, last name and email.
- Email sign-in never grants admin access; admins sign in with the password-based admin login.
- The SMTP password is stored encrypted in the database. The encryption key is generated in `.settings.key` next to the database file (keep it on the same volume), or set `SETTINGS_ENCRYPTION_KEY` yourself.
- Optional environment variable defaults (used when nothing is saved in the admin console): `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `BASE_URL`.

### Email Alerts, Profile & Budgets
- Open **👤 Profile** (top bar) to edit your name, change your email (a code is emailed to verify it), export all of your data as JSON, or delete your account.
- **Email alerts are opt-in per user** and need SMTP enabled by an administrator plus a verified email on your account. On the Profile page you can turn on:
  - **Negative balance warning** - emails you when an account is projected to go below zero within the next 60 days. It is sent once per episode and re-arms after the balance recovers.
  - **Upcoming bill reminders** - one digest email per day listing expenses due a chosen number of days ahead (0-14, default 2). Transfers between your own accounts are not counted as bills.
  - Use **Send me a test email** to preview an alert. Alerts are checked every 30 minutes; bill reminders are sent after 6 AM server time (set `TZ` for your time zone).
- On the **Categories** page, **Monthly Budgets** lets you set a limit for any category (or merchant, depending on *Group by*). Progress is shown for the selected month (or the current month in time-range view): green, amber at 80%, red when over.

### Backups & Data Safety
- Administrators get automatic database backups (`BACKUP_INTERVAL_HOURS`, default 24, set 0 to turn off; `BACKUP_KEEP`, default 7) stored in `backups/` next to the database, plus **Back up now** and downloads in the Admin Console. Backups include all users' data and password hashes, so keep them private. They do not include `.settings.key`, which encrypts the saved SMTP password.
- **Moving to a new server:** in the Admin Console, **Full backup** downloads one passphrase-encrypted `.fcbackup` file with every user, account, transaction, budget and alert setting plus the SMTP settings (the saved password included). On a brand-new install with no users, the login page shows **Restore from a backup**; choose the file, enter the passphrase and click **Restore**. Restore is refused once the server has any users, sessions are not carried over, and a forgotten passphrase cannot be recovered.
- Saving is conflict-aware: if the same data is changed in another window or device, your out-of-date change is not applied; the latest data is loaded instead and you are told.
- Sessions are stored in the database, so users stay signed in when the server restarts.

### Payee & Description Management
- Click the **📝 (notebook)** icon in the accounts header to manage saved payees and descriptions
- Switch between **Payees** and **Descriptions** tabs
- **Edit** any entry by clicking the **✎** button
- **Delete** any entry by clicking the **×** button
- Useful for cleaning up or refining your transaction entry history

### Settings
- Click the **⚙ (gear)** icon in the accounts header to access app settings
  - **Delete All Data**: Permanently deletes all accounts, transactions, and settings (requires typing "DELETE ALL" to confirm)

### Transactions
1. Add transactions using date, payee / description, description, notes, amount, type, color, recurrence, and optional recurrence end date.
   - Select **Expense** or **Income** from the Type dropdown.
   - Enter the amount as a positive value and the app applies the correct sign automatically.
   - Payee / Description is optional (e.g., Walmart, Employer, Landlord)
   - Notes is optional for additional memo or details
   - Color is optional and defaults to blue; edit anytime in the transaction edit modal.
   - Click a calendar day to prefill the transaction date quickly.
   - Select recurrence frequency: one-time, daily, weekly, bi-weekly, monthly, quarterly, or yearly.
   - For recurring entries, you can set **Recurrence End Date** to stop the series automatically.
   - Recurring transactions automatically appear on future dates based on the selected frequency.
   - The Type dropdown is color-coded: Expense is red and Income is green.
   - Date, Description, and Amount show inline validation hints when required values are missing (Amount also blocks zero).

2. **Transfers Between Accounts**:
   - Check "Transfer to another account" when adding a transaction
   - Select which account to transfer to
   - A matching transaction with the opposite amount will automatically be created in the other account
   - Both transactions are linked - editing one updates the other
   - Deleting one transaction removes both linked transactions
   - Transfer links are shown as a badge on the transaction

3. Move between months with arrow buttons.
4. Review daily and balance totals directly in the calendar.
5. Click on a day to view all transactions for that specific date (including recurring instances).
   - The selected day turns white when it is not today.
6. Use the **Negative Balance Warning** summary box (next to End of Year) to jump directly to the first day balance drops below zero.

### Graphs & Analysis
- Click **📊 Graph** to see balance movement over time.
   - A bold balance line shows your running balance
   - A subtle dashed baseline shows the starting balance for the selected period
   - A gold dashed **Today** vertical line marks the current date (hidden when today is outside the selected range or on pie charts)
   - Income and expense impacts show how daily activity moves balance up or down
  - Switch between time range (30, 60, 90, 180, or 365 days) or specific month view
  - View summary statistics for the selected period
  - Data automatically refreshes when returning from the calendar
  - Use the **🔄 Refresh** button to manually reload data

- Click **📂 Categories** to analyze spending and income by category.
  - Doughnut charts showing percentage breakdown by category
  - Category names are based on transaction descriptions
   - Pie slices use transaction colors when available (falls back to default palette when not set)
  - View totals and percentages for each category
  - Filter by time range or specific month
  - List view shows all categories with visual bars and percentages

### Tools
- **Built-in Calculator**: Located in the left sidebar below accounts. Use for quick calculations while managing transactions.
  - Supports basic operations (+, −, ×, ÷)
   - Supports keyboard input (number row and numpad)
  - Collapsible for space management
  - Automatically repositions when adding new accounts

- **Highlighted Day Sidebar Window**: Located in the left sidebar under Recent Transactions.
   - Updates automatically when you click a date in the calendar
   - Lists current transactions for the selected day, including recurring occurrences

### Layout
- The **Add Transaction** window is shown above the **Transactions** window below the calendar.
- On smaller screens, these windows collapse into a single-column stacked layout.
- The right side shows three collapsible panels with the **previous**, **current**, and **following** month's transactions and their income / expense / net totals. Click a row to jump to that date.

## User Guide

- See [USER_GUIDE.md](USER_GUIDE.md) for step-by-step instructions on using the app.

## Release Notes

- See [CHANGELOG.md](CHANGELOG.md) for the detailed project changelog.
- See [WHATS_NEW.md](WHATS_NEW.md) for a user-facing summary of recent improvements.

### Import & Export
- Export transactions with **Export CSV**.
   - Select a date range to export specific transactions
   - CSV includes all recurring transaction instances within the selected date range
   - Recurring transactions are automatically expanded to show each occurrence (up to 12 months)
   - Export "All" transactions to get the complete dataset including all generated recurring instances
- Choose import mode:
   - **Merge Import** adds imported rows to existing data.
   - **Replace Import** overwrites existing data with imported rows.
- Import transactions with **Import CSV** (columns: date, payee, description, notes, amount, recurrence).
   - Payee, Notes, and Recurrence columns are optional.
   - Recurrence defaults to "one-time" if not provided.
   - Duplicate rows are skipped automatically.
   - An in-page preview dialog appears before applying import (valid, duplicate, invalid counts) with Confirm/Cancel.
   - Import results/errors are shown as small in-page toast notifications.
- Remove individual transactions or clear all data.
   - When removing a recurring transaction instance, a dialog appears with four options:
     - **Delete All Previous**: Removes the original transaction definition and all instances up to and including this date
     - **Delete Only This Occurrence**: Removes just this single instance (past and future occurrences remain)
     - **Delete All Future**: Removes the original transaction definition and all future instances (past occurrences are preserved)
     - **Delete All Occurrences**: Completely removes the recurring transaction and all of its occurrences
   - If you delete the original recurring transaction definition directly, all instances are removed
   - Clear All uses an in-page confirmation dialog.

## Data Storage

**Docker/Server:** Data is persisted in SQLite database stored at `/data/finance.db` (mounted volume).

**Browser (Offline):** Data is stored in browser's localStorage under the key `finance-calendar-transactions`.
