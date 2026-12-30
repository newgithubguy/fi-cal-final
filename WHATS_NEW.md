# What's New

## Latest Updates (v1.9.0)

**Credit Cards:**
- **Credit card accounts.** Adding an account now also offers **Credit Card**, with a credit limit, current amount owed, and optional statement balance and payment due date. Charges are expenses and payments are transfers in from checking.
- The sidebar shows what you owe, your available credit, and the percent of the limit used, with the card icon filling up as you use more — green under 30%, amber 30-80%, red over 80%. Click ahead on the calendar to preview what you will owe by then.
- On a card, the Negative Balance Warning becomes an **Over-limit Warning** and Safe to Spend becomes **Available Credit (60 days)**.
- Your checking account's Safe to Spend now reserves an upcoming statement payment, unless you have already scheduled a transfer to the card that covers it.
- Net worth subtracts what you owe on cards, shown separately as Cards.

**Also in this release:**
- **In-app User Guide** with screenshots, linked from the top bar.
- **Recurring What-if:** test a repeating expense or income, with an optional end date.
- **Compact Edit Transaction** dialog — two columns, fits without scrolling.
- Account names in the sidebar are larger and wrap instead of truncating, and goal progress updates immediately when you add a transaction.
- Fixed the phone screen stretching wider than the display when adding a transaction.

## Previous Updates (v1.8.0)

**Goals & Planning:**
- **Budget / Goal accounts.** Create a goal (Savings, Vacation, Car, Home, Emergency fund, Debt payoff, Budget envelope, Education, Gift, or Custom) and it appears in the sidebar with its own icon that fills up as you save. Click ahead on the calendar to preview how full it will be.
- **Goal planner and auto-transfer.** Set a target date and Fi-Cal shows whether you are on track or how much extra to set aside per month, paycheck, or week — with one button to create the recurring transfer.
- **Safe to Spend (60 days)** shows the lowest projected balance ahead, and **What-if** tests a purchase against the calendar before you commit.

**Bills & Subscriptions:**
- **Bill paid checkoff.** Mark each bill occurrence paid; overdue bills stand out in the list and on the calendar, and the header summarizes what is overdue and due in the next 7 days.
- **Subscriptions view** lists every recurring expense with monthly/yearly cost and next due date.

**Sidebar:**
- Regular accounts show today's balance, with a **Net worth (today)** total above the account list.

**Backup & Restore:**
- **Full backup and restore for moving to a new server.** The Admin Console can download one passphrase-encrypted backup file with the whole database and SMTP settings, and a brand-new install can restore from it on the login page.
- Redesigned login page with a feature list and calendar preview.

**Fix:**
- The Negative Balance Warning no longer shows negative days that have already passed.

## Previous Updates (v1.7.0)

**Look & Feel:**
- **Dark mode.** Use the sun/moon button in the top corner of any page. It follows your device setting until you pick one, and remembers your choice. Charts switch too.
- **Tidier sidebar.** Recent Transactions, Highlighted Day, Notes and Calculator each fold away and stay that way next time. Notes and Calculator start folded.
- **Clearer calendar.** Each day shows that day's change with the running balance beneath it. Days that end below zero get a soft red tint.
- **Cleaner icons and header.** One consistent icon set replaces the emoji, and the page header is more compact on every page.
- **Easier on phones.** Bigger tap targets, compact amounts such as $1.8K in the small calendar cells, and controls that wrap instead of spilling off the screen.
- **Easier to read.** Larger small text, better contrast, amounts that line up, and a visible outline when you navigate with the keyboard.

**Fix:**
- **Clear all data** now also removes your alert settings and sign-in codes, and signs you out.

## Previous Updates (v1.6.0)

**Email Alerts (you choose):**
- New **Profile** page (👤 Profile in the top bar). Turn on a **negative balance warning** and/or **upcoming bill reminders**. Both are off until you switch them on, and you can turn them off any time.
- Bill reminders are one email a day listing what is due, sent a number of days before (you pick 0-14; the default is 2). Transfers between your own accounts are not treated as bills.
- Use **Send me a test email** to see exactly what an alert looks like.

**Budgets & Totals:**
- On the Categories page, set a **monthly budget** for any category or merchant. Bars turn amber at 80% and red when you go over.
- Each month panel on the right now shows **Income, Expenses, and Net** for that month.

**Your Data:**
- **Download my data** on the Profile page exports everything you have as a file. You can also delete your own account there.
- Administrators get **automatic daily database backups**, a **Back up now** button, and downloads in the Admin Console.

**Safer & Smoother:**
- Changes are saved more safely: if you edit in two windows or devices at once, the app now warns you and loads the latest data instead of silently overwriting it.
- You stay signed in even when the server restarts.
- You can change your name and verified email yourself on the Profile page.

## Previous Updates (v1.5.0)

**Email Sign-in & Registration:**
- Sign in with your email address using a 6-digit code or a one-click magic link.
- New users register with just their first name, last name, and email — no password to remember. A code is emailed to confirm the address.
- Existing users are asked to add their name and a verified email the next time they log in (you can choose "Remind me later").
- Admins configure the email provider in the **Admin Console** under **SMTP provider**, and can send a test email to confirm it works. They can also set or change any user's name and email.

**Accounts:**
- Drag and drop accounts in the sidebar to reorder them. Dropping an account at the very top makes it the primary account.

**Month Panels:**
- The right side now shows three collapsible panels: **Previous**, **Current**, and **Following** month transactions. Click any row to jump to that date.
- The old full-height right sidebar background is gone, leaving just the panels.

## Previous Updates (v1.4.0)

**Graph Improvements:**
- A gold dashed **Today** line now appears on the Graph page, marking the current date on line and bar charts.
- Makes it easy to see where today falls relative to your income and expense trends.
- Automatically hidden when today is outside the selected date range or when viewing a pie chart.

**Bug Fix:**
- Account label colors now correctly persist after refreshing the page or restarting the server.

## Previous Updates (v1.3.2)

**Maintenance Release:**
- Updated the app release version to 1.3.2.
- Synced Docker, Compose, and Portainer tags with the new release version.
- Refreshed static asset version strings so deployments pick up the latest UI files.

## Previous Updates (v1.3.0)

**Maintenance Release:**
- Updated the app release version to 1.3.0.
- Synced Docker, Compose, and Portainer tags with the new release version.
- Refreshed static asset version strings so deployments pick up the latest UI files.

## Previous Feature Updates (v1.2.0)

**Account Management:**
- Assign custom colors to accounts by clicking the 🎨 button - choose from 10 preset colors or no color.
- Color-coded account indicators in the sidebar make it easy to visually distinguish accounts at a glance.

**Payee & Description Management:**
- Click the 📝 button to open the Payee & Description manager.
- Organize and clean up your transaction entry history.
- Edit any payee or description entry by clicking the ✎ button.
- Delete unwanted payees or descriptions by clicking the × button.
- Switch between Payees and Descriptions tabs to manage each separately.

## Previous Updates (v1.1.1)

- Enter transaction amounts as positive numbers and choose Expense or Income from a dropdown.
- See the selected transaction type more clearly with red Expense and green Income labels.
- Edit transactions with the same Income / Expense workflow used when adding them.
- Work in a cleaner layout with Add Transaction above Transactions.
- Click a calendar day and, if it is not today, the selected day now turns white for better visibility.
- Read clearer field labels with Payee / Description in the transaction forms.
- Benefit from improved recurrence handling, including proper support for one-time and daily entries.

## Why It Matters

- Faster transaction entry with fewer sign mistakes and better account organization.
- Better visual feedback in both the form, calendar, and account list.
- More consistent behavior between the add and edit workflows.
- Cleaner server-side recurrence handling with fewer false warnings.
- Full control over your transaction history with edit and delete capabilities.