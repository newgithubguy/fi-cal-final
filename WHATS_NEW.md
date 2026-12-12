# What's New

## Latest Updates (v1.5.0)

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