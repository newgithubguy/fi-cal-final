# Fi-Cal User Guide

A step-by-step guide to using Finance Calendar (Fi-Cal). Follow the sections in order the first time, then use the table of contents as a reference.

## Contents

1. [Getting started](#1-getting-started)
2. [Signing in and registering](#2-signing-in-and-registering)
3. [Tour of the main screen](#3-tour-of-the-main-screen)
4. [Set up your accounts](#4-set-up-your-accounts)
5. [Add transactions](#5-add-transactions)
6. [Recurring transactions](#6-recurring-transactions)
7. [Transfers between accounts](#7-transfers-between-accounts)
8. [Read the calendar and balances](#8-read-the-calendar-and-balances)
9. [Find, edit and remove transactions](#9-find-edit-and-remove-transactions)
10. [Import and export CSV](#10-import-and-export-csv)
11. [Graphs](#11-graphs)
12. [Categories and budgets](#12-categories-and-budgets)
13. [Profile, alerts and your data](#13-profile-alerts-and-your-data)
14. [Sidebar tools](#14-sidebar-tools)
15. [Administrator guide](#15-administrator-guide)
16. [Tips and troubleshooting](#16-tips-and-troubleshooting)

---

## 1. Getting started

1. Open the app in your browser:
   - Local install: `http://localhost:3000`
   - Docker: `http://localhost:8081` (or `http://YOUR_MACHINE_IP:8081`)
2. Sign in or register (see the next section).
3. Create at least one account, then start adding transactions.

To install or deploy the app, see [README.md](README.md) and [DOCKER_SETUP.md](DOCKER_SETUP.md).

## 2. Signing in and registering

### First run (new install)

1. Open the app. The login page shows a **setup** form.
2. Enter **First name**, **Last name**, **Email address**, **Username** and **Password**.
3. Click the submit button. This first account becomes the **administrator**.

### Signing in with username and password

1. Enter your **Username** and **Password**.
2. Click **Login**.

Administrators can also use **Admin Login**.

### Signing in with email (code or magic link)

Available once an administrator has enabled email sign-in (see [section 15](#15-administrator-guide)).

1. On the login page, click **Sign in with email**.
2. Enter your **Email address** and click **Email me a sign-in code**.
3. Open the email. Either type the **6-digit code** into the page and click **Verify and sign in**, or click the magic link if one is included.
4. Codes expire after 10 minutes, work once, and lock after 5 wrong attempts. Use **Use a different email** to start over.

### Registering a new account

1. On the login page, click **Register**.
2. Enter your **First name**, **Last name** and **Email address**. There is no password.
3. Enter the code that is emailed to you. Your account is created when the code is accepted.

> Registration requires email sign-in to be enabled by an administrator.

### Completing your profile

If your account has no name or verified email, you are asked to complete it when you next sign in. Fill in the form and click **Save**, or click **Remind me later** to skip it for this session.

### Signing out

Click **Logout** in the top-right corner of the main screen.

## 3. Tour of the main screen

| Area | What it does |
| --- | --- |
| **Left sidebar** | Your accounts, plus collapsible **Recent Transactions**, **Highlighted Day**, **Notes** and **Calculator** panels. |
| **Top bar** | App title, your username, theme toggle (sun/moon) and **Logout**. |
| **Month controls** | Previous/next arrows, **Year** and **Month** selectors, the current account name, and links to **Graph**, **Categories**, **Profile** and (admins only) **Admin**. |
| **Summary row** | **Starting Balance**, **Month Change**, **End of Month**, **End of Year** and **Negative Balance Warning**. |
| **Calendar** | One cell per day with that day's change and the running balance. |
| **Add Transaction** | The form for new transactions, below the calendar. |
| **Transactions** | The list for the selected month, with search, import/export and Clear All. |
| **Right panels** | Previous, current and following month transactions with income, expense and net totals. Use the panel icon in the month controls to hide or show them. |

**Dark mode:** click the sun/moon button on any page. It follows your device setting until you choose one, then remembers your choice.

## 4. Set up your accounts

Each account has its own calendar, transactions and notes.

### Create an account

1. In the left sidebar, click **+** (Add new account).
2. Choose **Regular account**, **Budget / Goal**, or **Credit Card**, type a name, and fill in that type's fields. A credit card needs its credit limit; current amount owed, statement balance, and payment due date are optional.
3. Click the account name to switch to it. The **Current Account** label shows which one is active.

### Manage accounts

| Task | How |
| --- | --- |
| Rename | Click the **edit (pencil)** button next to the account. |
| Change colour | Click the **colour** button and choose one of 10 presets, or remove the colour. |
| Make primary | Click the **star** on a non-primary account. It moves to the top. |
| Reorder | Drag an account above or below another. Dropping it at the very top makes it primary. |
| Delete | Click **×**. The primary account cannot be deleted. |

### Starting balance

There is no separate balance field. **Starting Balance** in the summary row is the running total of all earlier transactions in the account. To match your real balance, add an **Income** transaction (for example "Opening balance") dated before your first entry.

## 5. Add transactions

1. Click a day on the calendar to prefill the **Date**, or pick a date in the form.
2. Fill in the **Add Transaction** form:
   - **Date** (required)
   - **Merchant / Account** (optional): for example Walmart, Employer, Landlord
   - **Description** (required): for example Groceries, Salary, Rent
   - **Amount** (required): always enter a positive number greater than zero
   - **Type**: **Expense** (red) or **Income** (green). The app applies the sign for you.
   - **Color**: optional tag colour, also used in category charts. Defaults to blue.
   - **Recurrence**: one-time by default (see the next section)
   - **Notes** (optional, up to 200 characters)
3. Click **Add**.

Missing or invalid fields show a hint under the field. Saved merchants, descriptions and amounts are suggested as you type.

### Manage saved merchants, descriptions and amounts

1. In the sidebar header, click the **notebook** icon.
2. Choose the **Payees**, **Descriptions** or **Amounts** tab.
3. Click the **pencil** to edit an entry or **×** to delete it.
4. Click **Close**.

## 6. Recurring transactions

1. In the **Add Transaction** form, set **Recurrence** to Daily, Weekly, Bi-weekly, Monthly, Quarterly or Yearly.
2. Optionally set a **Recurrence End Date** to stop the series.
3. Optionally tick **If this recurring date lands on a weekend, move it to Friday**.
4. Click **Add**. Future occurrences appear on the calendar automatically.

### Editing a recurring transaction

1. Click **Edit** on the transaction and change the details.
2. Click **Save Changes**.
3. Choose **Apply to All Occurrences** or **Apply to This Occurrence Only**.

### Deleting a recurring transaction

Click **Remove** on an occurrence, then choose:

- **Delete All Previous (including this)**
- **Delete Only This Occurrence**
- **Delete All Future (including this)**
- **Delete All Occurrences**

## 7. Transfers between accounts

1. In the **Add Transaction** form, tick **Transfer to another account**.
2. Choose the destination under **Transfer to Account**.
3. Enter the details and click **Add**.

A matching transaction with the opposite amount is created in the other account. The two are linked: editing one updates the other, and deleting one removes both. A link badge on the transaction shows the other account.

## 8. Read the calendar and balances

- Each day shows that day's change, with the running balance beneath it. Days that end below zero have a soft red tint.
- Click a day to select it. Its transactions (including recurring ones) appear in the **Highlighted Day** panel, and the date is prefilled in the form.
- Use the arrows or the **Year** and **Month** selectors to move between months.
- **Negative Balance Warning** shows the first upcoming day your balance drops below zero. Click it to jump to that day. It reads **None** when no negative balance is projected; negative days already past do not keep showing.
- **Safe to Spend (60 days)** shows the lowest projected balance over the next 60 days and the day it happens. When it is positive, that amount could be spent today without the projection dropping below zero in that window. Click it to jump to the low day.
- **What-if** (top of the calendar) tests a hypothetical expense or income without saving it, showing the balance and 60-day low before/after and whether it would go negative. **Subscriptions** lists all recurring expenses with monthly/yearly costs and next due dates. The sidebar shows each regular account's balance today and a **Net worth (today)** total.
- **Mark paid** on a transaction checks off that occurrence (income reads **Mark received**). Paid items get a green Paid badge; unpaid bills past their date get a red Overdue badge and a red marker on the calendar day, and the Current Account header summarizes overdue and next-7-days bills. Each month of a recurring bill is checked off separately.
- **Credit card accounts** show amount owed, available credit, and percent of the limit used in the sidebar (green under 30% used, amber 30-80%, red over 80%), plus the statement amount and due date when set. Add charges as expenses and payments as transfers in from checking, and update the statement balance and due date each statement cycle (pencil button). On a card, **Negative Balance Warning** becomes **Over-limit Warning** and **Safe to Spend** becomes **Available Credit (60 days)**. A regular account's Safe to Spend reserves an upcoming statement payment unless it is already scheduled as a transfer.
- **Budget / Goal accounts** show a filling icon and progress in the sidebar. With a target date, the header also shows whether scheduled deposits are on track or the extra amount needed per month, two weeks, or week; **Auto-transfer** there creates that recurring transfer from another account.
- The right-hand panels list the previous, current and following month. Click a row to jump to that date.

## 9. Find, edit and remove transactions

### Search

Type in **Search transactions...** above the list. A count of matches is shown next to the box.

### Edit

1. Click **Edit** on a transaction.
2. Change any field, including type, colour, recurrence and notes.
3. Click **Save Changes** (or **Cancel**).

### Remove

- Click **Remove** on a transaction. Linked transfers remove both sides. Recurring occurrences ask what to delete (see [section 6](#6-recurring-transactions)).
- **Clear All** deletes every transaction in the **currently selected month** after you confirm with **Delete Month**.

## 10. Import and export CSV

### Export

1. Click **Export CSV**.
2. Choose a date range, or export everything.
3. Click **Export CSV** in the dialog.

Recurring transactions are expanded into individual rows within the range.

### Import

1. Choose the import mode:
   - **Merge Import** adds rows to your existing data.
   - **Replace Import** overwrites existing data.
2. Click **Import CSV** and choose a `.csv` file.
3. Review the **Import Preview** (valid, duplicate and invalid counts).
4. Click **Confirm Import**, or **Cancel**.

Expected columns: `date, payee, description, notes, amount, recurrence`. Payee, notes and recurrence are optional, and recurrence defaults to one-time. Duplicate rows are skipped.

## 11. Graphs

1. Click **Graph** in the month controls.
2. Pick the view:
   - **Time Range**: last 30, 60, 90 (default), 180 days or a year
   - **Specific Month**: choose a year and month
3. Choose the chart type: **Line**, **Bar** or **Pie**.
4. Read the chart:
   - The bold line is your running balance. A dashed line marks the starting balance.
   - A gold dashed **Today** line marks the current date (line and bar charts only).
   - The **Summary** box below shows totals for the period.
5. Click **Refresh** to reload data, or **Back to Calendar** to return.

## 12. Categories and budgets

### Category breakdown

1. Click **Categories** in the month controls.
2. Choose **Time Range** or **Specific Month**.
3. Choose **Group by**: **Description** or **Merchant / Account**.
4. Review the **Expenses by Category** and **Income by Category** charts and lists, and the **Summary** totals. Slices use your transaction colours when set.

### Monthly budgets

1. On the Categories page, scroll to **Monthly Budgets**.
2. Choose a category (or merchant, depending on **Group by**).
3. Enter a **Monthly limit** and click **Set budget**.
4. Progress bars show spending for the selected month: green normally, amber at 80%, red when over budget.

## 13. Profile, alerts and your data

Click **Profile** in the month controls.

### Change your name

Edit your first and last name and click **Save name**.

### Change your email

1. Enter the new address and click **Send verification code**.
2. Enter the code you receive to confirm.

### Email alerts (optional)

Alerts are off by default. They require an administrator to enable SMTP and a verified email on your account.

1. In **Email alerts**, turn on either or both:
   - **Negative balance warning**: emails you when an account is projected to go below zero within 60 days.
   - **Upcoming bill reminders**: a daily digest of expenses due in 0–14 days (default 2). Transfers between your accounts are not counted.
2. Click **Save alert settings**.
3. Click **Send me a test email** to preview an alert.

### Download your data

Click **Download my data** to save everything as a JSON file.

### Delete your account

1. In **Delete my account**, type `DELETE` in the confirmation box.
2. Click **Delete my account** and accept the browser confirmation. Your accounts, transactions and budgets are permanently removed.

### Settings: delete all data

In the sidebar header, click the **gear** icon, then **Delete All Data**. Type `DELETE ALL` to enable the confirm button. This removes all accounts, transactions, alert settings and sign-in codes, and signs you out.

## 14. Sidebar tools

Each panel opens and closes independently and remembers its state. Click a panel title to fold or unfold it.

- **Recent Transactions**: your last 10 manually entered transactions.
- **Highlighted Day**: transactions for the day selected on the calendar.
- **Notes**: free-text notes for the current account (up to 1200 characters). Starts folded.
- **Calculator**: supports `+ − × ÷` and parentheses. **C** clears and **⌫** deletes a digit. You can type with the number row or numpad. Starts folded.

## 15. Administrator guide

Administrators see an **Admin** link in the month controls (or go to `/admin`).

### Create and manage users

1. In **Add user**, enter first name, last name, email, username and a temporary password. Tick **Grant admin access** if needed, then click **Create user**.
2. In **Manage users**, each row offers:
   - The **Admin/Standard** checkbox to change role
   - **Reset password**
   - **Set email** / **Change email**
   - **Set name** / **Edit name**
   - **Delete** (disabled for your own account)
3. Click **Refresh** to reload the list.

### Enable email sign-in

1. In **SMTP provider**, tick **Enable email sign-in (code / magic link)**.
2. Enter the **SMTP host**, **Port** (587 by default), **Username**, **Password** and **From address**. Tick **Use TLS from the start** for port 465.
3. Optionally set **Public site URL** (for example `https://fical.example.com`) to include a magic link. Leave it blank to email the code only.
4. Click **Save SMTP settings**.
5. In **Send a test email**, enter an address and click **Send test email**. Save first, because the test uses saved values.

The SMTP password is stored encrypted and is never shown again. Email sign-in never grants admin access.

### Back up the database

- Automatic backups run daily by default (`BACKUP_INTERVAL_HOURS`, `BACKUP_KEEP`).
- Click **Back up now** for an immediate copy.
- Use **Download** next to a backup in the list to save it. Keep downloads private, since they contain all users' data and password hashes. These copies do not include the SMTP encryption key, so use a full backup (below) when moving to a new server.

### Move everything to a new server (full backup and restore)

1. In the Admin Console, scroll to **Full backup**.
2. Enter a passphrase (at least 8 characters) twice and click **Download full backup**. Save the `.fcbackup` file somewhere safe and remember the passphrase, because it cannot be recovered.
3. Start the new container with an empty data volume and open its login page.
4. Under **Admin Login**, click **Restore from a backup** (it only appears while the server has no users).
5. Choose the `.fcbackup` file, enter the passphrase and click **Restore**.
6. The page reloads. Sign in with your usual username and password. Everyone else signs in again too, since sessions are not carried over.

The file includes all users, accounts, transactions, budgets, alert settings and the SMTP provider settings, with the saved SMTP password re-protected for the new server. Restore is refused if the new server already has users.

## 16. Tips and troubleshooting

- **Amounts won't save:** amounts must be greater than zero. Use the **Type** dropdown for income or expense.
- **"Newer data loaded" message:** the same data was changed in another window or device. Your out-of-date change was not applied, so review the latest data and redo it if needed.
- **Can't register or use email sign-in:** ask an administrator to enable SMTP in the Admin Console.
- **Not receiving alerts:** confirm your email is verified, alerts are saved on the Profile page, and SMTP is enabled.
- **Port already in use (local install):** stop the other process on port 3000, then run `npm start` again.
- **Check the server is running:** open `/api/health`.
- **Offline mode:** opening `index.html` directly gives a basic version with browser-only storage and limited features.
- **Release notes:** see [WHATS_NEW.md](WHATS_NEW.md) and [CHANGELOG.md](CHANGELOG.md).
