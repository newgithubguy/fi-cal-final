// Email alerts (negative balance warning and upcoming bill reminders).
// Each user opts in from their profile page; nothing is sent unless they turn an alert on.

function pad(value) {
  return String(value).padStart(2, '0');
}

function toDateKey(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addDaysKey(dateKey, days) {
  const date = new Date(`${dateKey}T00:00:00`);
  date.setDate(date.getDate() + days);
  return toDateKey(date);
}

function getDaysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function addMonthsClamped(baseDate, monthsToAdd, preferredDay) {
  const targetMonthIndex = baseDate.getMonth() + monthsToAdd;
  const year = baseDate.getFullYear() + Math.floor(targetMonthIndex / 12);
  const month = ((targetMonthIndex % 12) + 12) % 12;
  const day = Math.min(preferredDay, getDaysInMonth(year, month));
  return new Date(year, month, day);
}

function getNextRecurrenceDate(dateKey, recurrence, preferredDay) {
  const date = new Date(`${dateKey}T00:00:00`);

  switch (recurrence) {
    case 'daily':
      date.setDate(date.getDate() + 1);
      return toDateKey(date);
    case 'weekly':
      date.setDate(date.getDate() + 7);
      return toDateKey(date);
    case 'bi-weekly':
      date.setDate(date.getDate() + 14);
      return toDateKey(date);
    case 'monthly':
      return toDateKey(addMonthsClamped(date, 1, preferredDay));
    case 'quarterly':
      return toDateKey(addMonthsClamped(date, 3, preferredDay));
    case 'yearly':
      return toDateKey(addMonthsClamped(date, 12, preferredDay));
    default:
      return null;
  }
}

function moveDateToFridayIfWeekend(dateKey) {
  const date = new Date(`${dateKey}T00:00:00`);
  if (date.getDay() === 6) {
    date.setDate(date.getDate() - 1);
    return toDateKey(date);
  }
  if (date.getDay() === 0) {
    date.setDate(date.getDate() - 2);
    return toDateKey(date);
  }
  return dateKey;
}

function isRecurring(recurrence) {
  return Boolean(recurrence) && recurrence !== 'one-time' && recurrence !== 'none';
}

// Mirrors the calendar's own expansion so alerts agree with what the user sees on screen.
function expandOccurrences(transactions, startKey, endKey) {
  const occurrences = [];

  for (const txn of transactions) {
    const recurring = isRecurring(txn.recurrence);
    const moveWeekend = txn.moveWeekendToFriday === true && recurring;
    const excluded = new Set(txn.excludedDates || []);
    const first = moveWeekend ? moveDateToFridayIfWeekend(txn.date) : txn.date;

    if (first >= startKey && first <= endKey && !excluded.has(first) && !excluded.has(txn.date)) {
      occurrences.push({ ...txn, date: first });
    }

    if (!recurring) {
      continue;
    }

    const anchorDay = new Date(`${txn.date}T00:00:00`).getDate();
    let current = txn.date;

    for (let guard = 0; guard < 20000; guard += 1) {
      const next = getNextRecurrenceDate(current, txn.recurrence, anchorDay);
      if (!next || next > endKey) break;
      if (txn.recurrenceEndDate && next > txn.recurrenceEndDate) break;

      const occurrenceDate = moveWeekend ? moveDateToFridayIfWeekend(next) : next;
      if (occurrenceDate >= startKey && occurrenceDate <= endKey
        && !excluded.has(occurrenceDate) && !excluded.has(next)) {
        occurrences.push({ ...txn, id: `${txn.id}-recur-${next}`, date: occurrenceDate, isRecurring: true });
      }

      current = next;
    }
  }

  return occurrences;
}

function findFirstNegative(transactions, todayKey, horizonDays) {
  const endKey = addDaysKey(todayKey, horizonDays);
  const before = expandOccurrences(transactions, '0000-01-01', addDaysKey(todayKey, -1))
    .reduce((sum, item) => sum + item.amount, 0);

  const totals = new Map();
  for (const item of expandOccurrences(transactions, todayKey, endKey)) {
    totals.set(item.date, (totals.get(item.date) || 0) + item.amount);
  }

  let running = before;
  const alreadyNegative = before < 0;
  for (let dateKey = todayKey; dateKey <= endKey; dateKey = addDaysKey(dateKey, 1)) {
    running += totals.get(dateKey) || 0;
    if (running < 0) {
      return { dateKey, balance: running, alreadyNegative };
    }
  }

  return null;
}

function formatMoney(value) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value);
}

function formatDay(dateKey) {
  return new Date(`${dateKey}T00:00:00`).toLocaleDateString('en-US', {
    weekday: 'short', month: 'long', day: 'numeric', year: 'numeric'
  });
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const NEGATIVE_HORIZON_DAYS = 60;
const SEND_AFTER_HOUR = 6;

module.exports = function createAlertService(deps) {
  const { dbAll, dbGet, dbRun, getSmtpConfig, isEmailLoginAvailable, sendEmail } = deps;
  let running = false;
  let timer = null;

  async function loadUserAccounts(userId) {
    const accounts = await dbAll(
      'SELECT id, name FROM accounts WHERE user_id = ? ORDER BY position ASC, rowid ASC',
      [userId]
    );

    for (const account of accounts) {
      const rows = await dbAll('SELECT * FROM transactions WHERE account_id = ?', [account.id]);
      account.transactions = rows.map((row) => {
        let excludedDates = [];
        let paidDates = [];
        try {
          const parsed = JSON.parse(row.excluded_dates || '[]');
          excludedDates = Array.isArray(parsed) ? parsed : [];
        } catch {
          excludedDates = [];
        }
        try {
          const parsed = JSON.parse(row.paid_dates || '[]');
          paidDates = Array.isArray(parsed) ? parsed : [];
        } catch {
          paidDates = [];
        }

        return {
          id: row.id,
          date: row.date,
          description: row.description,
          payee: row.payee || '',
          amount: Number(row.amount),
          recurrence: row.recurrence || 'one-time',
          recurrenceEndDate: row.recurrence_end_date || null,
          moveWeekendToFriday: row.move_weekend_to_friday === 1,
          excludedDates,
          paidDates,
          linkedTransactionId: row.linked_transaction_id || null
        };
      });
    }

    return accounts;
  }

  function findNegativeWarnings(accounts, todayKey) {
    const warnings = [];
    for (const account of accounts) {
      const found = findFirstNegative(account.transactions, todayKey, NEGATIVE_HORIZON_DAYS);
      if (found) {
        warnings.push({ account, ...found });
      }
    }
    return warnings;
  }

  // Bills are expenses; transfers between a user's own accounts are not bills.
  function findBillsDue(accounts, dateKey) {
    const bills = [];
    for (const account of accounts) {
      for (const item of expandOccurrences(account.transactions, dateKey, dateKey)) {
        if (item.amount < 0 && !item.linkedTransactionId && !(item.paidDates || []).includes(item.date)) {
          bills.push({ accountName: account.name, description: item.description, payee: item.payee, amount: item.amount });
        }
      }
    }
    return bills;
  }

  function footer(config) {
    const link = config.baseUrl ? `${config.baseUrl}/profile.html` : null;
    return {
      text: link
        ? `\nYou can turn these alerts off any time on your profile page: ${link}`
        : '\nYou can turn these alerts off any time on your Fi-Cal profile page.',
      html: link
        ? `<p style="color:#666;font-size:12px">You can turn these alerts off any time on your <a href="${escapeHtml(link)}">profile page</a>.</p>`
        : '<p style="color:#666;font-size:12px">You can turn these alerts off any time on your Fi-Cal profile page.</p>'
    };
  }

  function buildNegativeEmail(config, warnings) {
    const lines = warnings.map((warning) => warning.alreadyNegative
      ? `${warning.account.name} is below zero right now (projected ${formatMoney(warning.balance)} on ${formatDay(warning.dateKey)}).`
      : `${warning.account.name} is projected to go below zero on ${formatDay(warning.dateKey)} (${formatMoney(warning.balance)}).`);
    const foot = footer(config);
    const first = warnings[0];

    return {
      subject: warnings.length === 1
        ? `Fi-Cal: ${first.account.name} may go negative ${first.alreadyNegative ? 'now' : `on ${first.dateKey}`}`
        : `Fi-Cal: ${warnings.length} accounts may go negative`,
      text: `Negative balance warning\n\n${lines.join('\n')}\n${foot.text}`,
      html: `<h3>Negative balance warning</h3><ul>${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul>${foot.html}`
    };
  }

  function buildBillsEmail(config, dateKey, bills, daysAhead) {
    const total = bills.reduce((sum, bill) => sum + Math.abs(bill.amount), 0);
    const lines = bills.map((bill) => `${bill.description}${bill.payee ? ` (${bill.payee})` : ''} - ${formatMoney(Math.abs(bill.amount))} [${bill.accountName}]`);
    const foot = footer(config);
    const when = daysAhead === 0 ? 'today' : daysAhead === 1 ? 'tomorrow' : `in ${daysAhead} days`;

    return {
      subject: `Fi-Cal: ${bills.length} bill${bills.length === 1 ? '' : 's'} due ${when} (${formatMoney(total)})`,
      text: `Upcoming bills for ${formatDay(dateKey)}\n\n${lines.join('\n')}\n\nTotal: ${formatMoney(total)}\n${foot.text}`,
      html: `<h3>Upcoming bills for ${escapeHtml(formatDay(dateKey))}</h3><ul>${lines.map((line) => `<li>${escapeHtml(line)}</li>`).join('')}</ul><p><strong>Total: ${escapeHtml(formatMoney(total))}</strong></p>${foot.html}`
    };
  }

  async function checkUser(user, config, now) {
    const todayKey = toDateKey(now);
    const accounts = await loadUserAccounts(user.id);
    let sent = 0;

    if (user.alerts_negative_balance) {
      const warnings = findNegativeWarnings(accounts, todayKey);
      const activeKeys = new Set();
      const fresh = [];

      for (const warning of warnings) {
        // One alert per episode: a balance that stays negative is keyed "now" so it is not repeated daily.
        const key = `neg:${warning.account.id}:${warning.alreadyNegative ? 'now' : warning.dateKey}`;
        activeKeys.add(key);
        const logged = await dbGet('SELECT 1 AS found FROM alert_log WHERE user_id = ? AND alert_key = ?', [user.id, key]);
        if (!logged) {
          fresh.push({ warning, key });
        }
      }

      // Accounts that recovered are re-armed so a later dip alerts again.
      for (const account of accounts) {
        const stale = await dbAll('SELECT alert_key FROM alert_log WHERE user_id = ? AND alert_key LIKE ?', [user.id, `neg:${account.id}:%`]);
        for (const row of stale) {
          if (!activeKeys.has(row.alert_key)) {
            await dbRun('DELETE FROM alert_log WHERE user_id = ? AND alert_key = ?', [user.id, row.alert_key]);
          }
        }
      }

      if (fresh.length) {
        await sendEmail(config, { to: user.email, ...buildNegativeEmail(config, fresh.map((item) => item.warning)) });
        for (const item of fresh) {
          await dbRun('INSERT OR IGNORE INTO alert_log (user_id, alert_key, sent_at) VALUES (?, ?, ?)', [user.id, item.key, Date.now()]);
        }
        sent += 1;
      }
    }

    if (user.alerts_bill_reminders && now.getHours() >= SEND_AFTER_HOUR) {
      const daysAhead = Math.min(Math.max(user.reminder_days, 0), 14);
      const dueKey = addDaysKey(todayKey, daysAhead);
      const key = `bills:${dueKey}`;
      const logged = await dbGet('SELECT 1 AS found FROM alert_log WHERE user_id = ? AND alert_key = ?', [user.id, key]);

      if (!logged) {
        const bills = findBillsDue(accounts, dueKey);
        if (bills.length) {
          await sendEmail(config, { to: user.email, ...buildBillsEmail(config, dueKey, bills, daysAhead) });
          await dbRun('INSERT OR IGNORE INTO alert_log (user_id, alert_key, sent_at) VALUES (?, ?, ?)', [user.id, key, Date.now()]);
          sent += 1;
        }
      }
    }

    return sent;
  }

  async function runAlertCheck(now = new Date()) {
    if (running) {
      return 0;
    }

    running = true;
    let sent = 0;

    try {
      const config = await getSmtpConfig();
      if (!isEmailLoginAvailable(config)) {
        return 0;
      }

      const users = await dbAll(
        `SELECT u.id, u.email, p.alerts_negative_balance, p.alerts_bill_reminders, p.reminder_days
         FROM users u JOIN user_preferences p ON p.user_id = u.id
         WHERE u.email IS NOT NULL AND u.email != ''
           AND (p.alerts_negative_balance = 1 OR p.alerts_bill_reminders = 1)`
      );

      for (const user of users) {
        try {
          sent += await checkUser(user, config, now);
        } catch (error) {
          console.error(`Alert check failed for user ${user.id}:`, error.message);
        }
      }

      // Bill reminders are only needed for a short while after they are sent.
      await dbRun("DELETE FROM alert_log WHERE alert_key LIKE 'bills:%' AND sent_at < ?", [Date.now() - 1000 * 60 * 60 * 24 * 60]);
    } catch (error) {
      console.error('Alert check failed:', error);
    } finally {
      running = false;
    }

    return sent;
  }

  // Sends the user a snapshot of what the alerts would currently say, regardless of their on/off settings.
  async function sendTestAlert(user, reminderDays) {
    const config = await getSmtpConfig();
    if (!isEmailLoginAvailable(config)) {
      return { sent: false, reason: 'Email is not enabled on this server.' };
    }

    const now = new Date();
    const todayKey = toDateKey(now);
    const accounts = await loadUserAccounts(user.id);
    const warnings = findNegativeWarnings(accounts, todayKey);
    const daysAhead = Math.min(Math.max(reminderDays, 0), 14);
    const dueKey = addDaysKey(todayKey, daysAhead);
    const bills = findBillsDue(accounts, dueKey);
    const foot = footer(config);

    const textParts = ['This is a test of your Fi-Cal email alerts.'];
    const htmlParts = ['<h3>Fi-Cal alert test</h3>'];

    if (warnings.length) {
      const negative = buildNegativeEmail(config, warnings);
      textParts.push(negative.text.replace(foot.text, ''));
      htmlParts.push(negative.html.replace(foot.html, ''));
    } else {
      textParts.push(`No account is projected to go below zero in the next ${NEGATIVE_HORIZON_DAYS} days.`);
      htmlParts.push(`<p>No account is projected to go below zero in the next ${NEGATIVE_HORIZON_DAYS} days.</p>`);
    }

    if (bills.length) {
      const billsEmail = buildBillsEmail(config, dueKey, bills, daysAhead);
      textParts.push(billsEmail.text.replace(foot.text, ''));
      htmlParts.push(billsEmail.html.replace(foot.html, ''));
    } else {
      textParts.push(`No bills are due ${daysAhead === 0 ? 'today' : daysAhead === 1 ? 'tomorrow' : `in ${daysAhead} days`} (${formatDay(dueKey)}).`);
      htmlParts.push(`<p>No bills are due on ${escapeHtml(formatDay(dueKey))}.</p>`);
    }

    textParts.push(foot.text);
    htmlParts.push(foot.html);

    await sendEmail(config, {
      to: user.email,
      subject: 'Fi-Cal: test alert',
      text: textParts.join('\n\n'),
      html: htmlParts.join('')
    });

    return { sent: true };
  }

  function start() {
    // First check shortly after boot, then every 30 minutes.
    setTimeout(() => runAlertCheck(), 60 * 1000).unref();
    timer = setInterval(() => runAlertCheck(), 30 * 60 * 1000);
    timer.unref();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { start, stop, runAlertCheck, sendTestAlert, expandOccurrences, findFirstNegative };
};
