const API_BASE_URL = window.location.protocol === "file:" ? "http://localhost:3000/api" : "/api";
const IMPORT_NO_VALID_ROWS_MESSAGE = "No valid transactions found in the CSV file.";
const IMPORT_READ_ERROR_MESSAGE = "Could not import this CSV file.";
const TOAST_DURATION_MS = 3000;

// Budget / Goal account types. Every type has its own icon (in icons.svg);
// the icon is shown in the type picker and on the account in the sidebar,
// where it fills up as the balance approaches the target.
const GOAL_TYPES = [
  { id: "savings", label: "Savings", icon: "piggy-bank" },
  { id: "vacation", label: "Vacation", icon: "plane" },
  { id: "car", label: "Car", icon: "car" },
  { id: "home", label: "Home", icon: "home" },
  { id: "emergency", label: "Emergency fund", icon: "shield" },
  { id: "debt", label: "Debt payoff", icon: "credit-card" },
  { id: "budget", label: "Budget envelope", icon: "wallet" },
  { id: "education", label: "Education", icon: "graduation-cap" },
  { id: "gift", label: "Gift", icon: "gift" },
  { id: "custom", label: "Custom goal", icon: "target" }
];

function goalTypeInfo(goalType) {
  return GOAL_TYPES.find((type) => type.id === goalType) || GOAL_TYPES[GOAL_TYPES.length - 1];
}

function isGoalAccount(account) {
  return account?.accountType === "goal" && Number(account.goalTarget) > 0;
}

// The date goal progress is shown as of, following the calendar: the day
// the user clicked when it is in the month being viewed, otherwise the end
// of the month being viewed. So clicking further down the calendar (a later
// day, or paging to later months) shows how full the goal will be by then,
// counting scheduled and recurring deposits up to that date.
function getGoalReferenceDateKey() {
  const todayKey = toDateKey(new Date());
  try {
    if (!currentMonth) return todayKey;
    const viewedMonthKey = toDateKey(currentMonth).slice(0, 7);
    if (selectedDateKey && selectedDateKey.slice(0, 7) === viewedMonthKey) {
      return selectedDateKey;
    }
    const endOfViewedMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 0);
    return toDateKey(endOfViewedMonth);
  } catch {
    return todayKey;
  }
}

function formatGoalAsOf(dateKey) {
  if (!dateKey || dateKey === toDateKey(new Date())) return "";
  const date = new Date(`${dateKey}T00:00:00`);
  const label = date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  return dateKey > toDateKey(new Date()) ? `by ${label}` : `as of ${label}`;
}

// Saved amount for a goal account as of a date: every transaction dated on
// or before it counts (recurring ones once per occurrence), so transfers in
// and income raise it, spending or transfers out lower it.
function getAccountBalance(account, asOfKey = toDateKey(new Date())) {
  let balance = 0;
  // The active account's live transactions are in the global array;
  // account.transactions only syncs on save, which made goal progress
  // lag until the next save/day click after adding a transaction.
  const source = account && typeof activeAccountId !== "undefined" && account.id === activeAccountId
    && typeof transactions !== "undefined" && Array.isArray(transactions)
    ? transactions
    : account?.transactions;
  for (const txn of source || []) {
    if (txn.isRecurringInstance || !txn.date) continue;
    const amount = Number(txn.amount || 0);
    if (!txn.recurrence || txn.recurrence === "one-time") {
      if (txn.date <= asOfKey) balance += amount;
      continue;
    }
    const excludedDates = new Set(txn.excludedDates || []);
    const anchorDay = new Date(`${txn.date}T00:00:00`).getDate();
    let occurrence = txn.date;
    for (let guard = 0; guard < 10000 && occurrence && occurrence <= asOfKey; guard += 1) {
      if (txn.recurrenceEndDate && occurrence > txn.recurrenceEndDate) break;
      if (!excludedDates.has(occurrence)) balance += amount;
      occurrence = getNextRecurrenceDate(occurrence, txn.recurrence, anchorDay);
    }
  }
  return balance;
}

function getGoalProgress(account, asOfKey = getGoalReferenceDateKey()) {
  const target = Number(account?.goalTarget) || 0;
  const saved = getAccountBalance(account, asOfKey);
  const percent = target > 0 ? (saved / target) * 100 : 0;
  return {
    saved,
    target,
    percent,
    fillPercent: Math.min(100, Math.max(0, percent)),
    asOfKey,
    asOfLabel: formatGoalAsOf(asOfKey)
  };
}

// Credit card accounts: the signed balance is unchanged (charges are
// expenses, payments are transfers/income in), so a card in use sits
// negative. Owed, available credit, and utilization are derived from the
// balance and the credit limit; statement balance + payment due date are
// stored fields the user updates each statement cycle.
function isCreditAccount(account) {
  return account?.accountType === "credit" && Number(account.creditLimit) > 0;
}

function creditUtilizationLevel(utilizationPercent) {
  if (utilizationPercent > 80) return "bad";
  if (utilizationPercent >= 30) return "warn";
  return "good";
}

function getCreditStatus(account, asOfKey = getGoalReferenceDateKey()) {
  const limit = Number(account?.creditLimit) || 0;
  const balance = getAccountBalance(account, asOfKey);
  const owed = Math.max(0, -balance);
  const available = limit + balance;
  const utilization = limit > 0 ? (owed / limit) * 100 : 0;
  return {
    balance,
    owed,
    limit,
    available,
    utilization,
    fillPercent: Math.min(100, Math.max(0, utilization)),
    level: creditUtilizationLevel(utilization),
    asOfKey,
    asOfLabel: formatGoalAsOf(asOfKey)
  };
}

function formatCreditDueText(account, todayKey = toDateKey(new Date())) {
  const statement = Number(account?.statementBalance);
  const due = account?.paymentDueDate || null;
  if (!Number.isFinite(statement) || statement <= 0 || !due) return "";
  const label = new Date(`${due}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return due < todayKey
    ? `${formatCurrency(statement)} was due ${label}`
    : `${formatCurrency(statement)} due ${label}`;
}

function isCreditPaymentOverdue(account, todayKey = toDateKey(new Date())) {
  return Number(account?.statementBalance) > 0
    && Boolean(account?.paymentDueDate)
    && account.paymentDueDate < todayKey;
}

// Sum of scheduled linked-transfer payments into a card between today and
// its due date (inclusive), counting recurring occurrences. Used to avoid
// reserving a statement payment twice when it is already scheduled.
function scheduledCardPayments(account, fromKey, toKey) {
  let total = 0;
  const source = account && typeof activeAccountId !== "undefined" && account.id === activeAccountId
    && typeof transactions !== "undefined" && Array.isArray(transactions)
    ? transactions
    : account?.transactions;
  for (const txn of source || []) {
    if (txn.isRecurringInstance || !txn.date || !txn.linkedTransactionId) continue;
    const amount = Number(txn.amount || 0);
    if (amount <= 0) continue;
    if (!txn.recurrence || txn.recurrence === "one-time") {
      if (txn.date >= fromKey && txn.date <= toKey) total += amount;
      continue;
    }
    const excludedDates = new Set(txn.excludedDates || []);
    const anchorDay = new Date(`${txn.date}T00:00:00`).getDate();
    let occurrence = txn.date;
    for (let guard = 0; guard < 10000 && occurrence && occurrence <= toKey; guard += 1) {
      if (txn.recurrenceEndDate && occurrence > txn.recurrenceEndDate) break;
      if (occurrence >= fromKey && !excludedDates.has(occurrence)) total += amount;
      occurrence = getNextRecurrenceDate(occurrence, txn.recurrence, anchorDay);
    }
  }
  return total;
}

// Statement payments coming due in the next `days` days that are not
// already covered by a scheduled transfer into the card. A regular
// account's Safe to Spend reserves this amount so it does not call money
// spendable when a card payment is about to take it. Overdue statements
// (due date already past) are not reserved; the card header flags them.
function getCardPaymentReserve(days = 60, todayKey = toDateKey(new Date())) {
  const end = new Date(`${todayKey}T00:00:00`);
  end.setDate(end.getDate() + days);
  const endKey = toDateKey(end);
  const items = [];
  let total = 0;
  const list = typeof accounts !== "undefined" && Array.isArray(accounts) ? accounts : [];
  for (const account of list) {
    if (!isCreditAccount(account)) continue;
    const statement = Number(account.statementBalance);
    const due = account.paymentDueDate || null;
    if (!Number.isFinite(statement) || statement <= 0 || !due) continue;
    if (due < todayKey || due > endKey) continue;
    if (scheduledCardPayments(account, todayKey, due) >= statement) continue;
    items.push({ account, amount: statement, dueKey: due });
    total += statement;
  }
  return { total, items };
}

// How many contribution dates fall from startKey through endKey inclusive
// for a recurrence, assuming the first contribution is on startKey.
function countContributionDates(startKey, endKey, recurrence) {
  if (!startKey || !endKey || endKey < startKey) return 0;
  const anchorDay = new Date(`${startKey}T00:00:00`).getDate();
  let count = 0;
  let occurrence = startKey;
  while (occurrence && occurrence <= endKey && count < 10000) {
    count += 1;
    occurrence = getNextRecurrenceDate(occurrence, recurrence, anchorDay);
  }
  return count;
}

function ceilToCent(value) {
  return Math.ceil(value * 100) / 100;
}

// Contribution plan for a goal: what is saved today, what scheduled
// deposits already project by the target date, the shortfall, and the
// extra amount per week / two weeks / month that would close it.
function getGoalPlan(account, overrides = {}) {
  const target = Number(overrides.target ?? account?.goalTarget) || 0;
  const targetDate = overrides.targetDate !== undefined ? overrides.targetDate : (account?.goalTargetDate || null);
  const todayKey = toDateKey(new Date());
  const saved = overrides.saved !== undefined ? overrides.saved : getAccountBalance(account, todayKey);
  const projected = overrides.projected !== undefined
    ? overrides.projected
    : (targetDate ? getAccountBalance(account, targetDate) : saved);
  const remaining = Math.max(0, target - saved);
  const shortfall = Math.max(0, target - projected);

  let status = "behind";
  if (target > 0 && saved >= target) status = "reached";
  else if (!targetDate) status = "no-date";
  else if (projected >= target) status = "on-track";
  else if (targetDate < todayKey) status = "overdue";

  const per = {};
  for (const recurrence of ["weekly", "bi-weekly", "monthly"]) {
    const count = targetDate && targetDate >= todayKey
      ? countContributionDates(todayKey, targetDate, recurrence)
      : 0;
    per[recurrence] = count > 0 && shortfall > 0 ? ceilToCent(shortfall / count) : 0;
  }

  return { target, targetDate, todayKey, saved, projected, remaining, shortfall, status, per };
}

function formatGoalPlanText(plan) {
  if (!plan || plan.target <= 0) return "";
  const dateLabel = plan.targetDate
    ? new Date(`${plan.targetDate}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
    : "";
  if (plan.status === "reached") return "Goal reached.";
  if (plan.status === "no-date") {
    return `${formatCurrency(plan.remaining)} to go — add a target date to see a contribution plan.`;
  }
  if (plan.status === "on-track") {
    return `On track for ${dateLabel} — scheduled deposits reach ${formatCurrency(plan.projected)}.`;
  }
  if (plan.status === "overdue") {
    return `Target date ${dateLabel} has passed with ${formatCurrency(plan.shortfall)} still to go.`;
  }
  return `${formatCurrency(plan.shortfall)} short by ${dateLabel} — add ${formatCurrency(plan.per.monthly)}/month, ${formatCurrency(plan.per["bi-weekly"])}/2 weeks, or ${formatCurrency(plan.per.weekly)}/week.`;
}

// Bill paid checkoff: paidDates on the base transaction lists the
// occurrence dates marked paid (one-time transactions use their own date).
function isPaidOccurrence(item) {
  return Array.isArray(item?.paidDates) && item.paidDates.includes(item.date);
}

function isOverdueBill(item, todayKey = toDateKey(new Date())) {
  // Overdue only applies within the current month: unpaid bills from earlier
  // months no longer flag as overdue once the month rolls over.
  return Number(item?.amount) < 0
    && !item.linkedTransactionId
    && item.date < todayKey
    && String(item.date || '').slice(0, 7) === todayKey.slice(0, 7)
    && !isPaidOccurrence(item);
}

function togglePaidDate(txn, dateKey) {
  if (!Array.isArray(txn.paidDates)) txn.paidDates = [];
  const index = txn.paidDates.indexOf(dateKey);
  if (index >= 0) txn.paidDates.splice(index, 1);
  else txn.paidDates.push(dateKey);
  txn.paidDates.sort();
  return index < 0;
}

// Unpaid bills summary for the active account: overdue count/total and
// what is due in the next 7 days. Transfers are not bills.
function getBillsSummary() {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayKey = toDateKey(today);
  const weekEnd = new Date(today);
  weekEnd.setDate(weekEnd.getDate() + 7);
  const weekEndKey = toDateKey(weekEnd);
  const lookback = new Date(today.getFullYear(), today.getMonth(), 1);

  let overdueCount = 0;
  let overdueTotal = 0;
  let dueSoonCount = 0;
  let dueSoonTotal = 0;
  for (const item of expandRecurringTransactions(lookback, weekEnd)) {
    if (Number(item.amount) >= 0 || item.linkedTransactionId || isPaidOccurrence(item)) continue;
    if (item.date < todayKey) {
      overdueCount += 1;
      overdueTotal += Math.abs(item.amount);
    } else if (item.date <= weekEndKey) {
      dueSoonCount += 1;
      dueSoonTotal += Math.abs(item.amount);
    }
  }
  return { overdueCount, overdueTotal, dueSoonCount, dueSoonTotal };
}

function formatBillsSummaryText(summary) {
  const parts = [];
  if (summary.overdueCount > 0) {
    parts.push(`${summary.overdueCount} overdue bill${summary.overdueCount === 1 ? '' : 's'} (${formatCurrency(summary.overdueTotal)})`);
  }
  if (summary.dueSoonCount > 0) {
    parts.push(`${formatCurrency(summary.dueSoonTotal)} in bills due in the next 7 days`);
  }
  return parts.join(' · ');
}

// What-if simulation: project the active account with one hypothetical
// transaction added, without saving anything. The hypothetical may recur
// (same frequencies and optional end date as a real transaction); every
// occurrence from today through the one-year horizon counts.
function simulateWhatIf(signedAmount, dateKey, recurrence = 'one-time', recurrenceEndDate = null) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const todayKey = toDateKey(today);
  const horizonEnd = new Date(today);
  horizonEnd.setDate(horizonEnd.getDate() + 365);
  const horizonEndKey = toDateKey(horizonEnd);
  const totals = getDailyTotalsMapForRange(today, horizonEnd);

  // Occurrence dates for the hypothetical, keyed for the day-by-day scan.
  // Occurrences before today are skipped, matching the one-off behavior
  // where a past what-if date does not change the projection.
  const whatIfByDate = new Map();
  let occurrenceCount = 0;
  let lastOccurrenceKey = null;
  let continuesBeyondHorizon = false;
  if (isRecurringRecurrence(recurrence)) {
    const anchorDay = new Date(`${dateKey}T00:00:00`).getDate();
    let occurrence = dateKey;
    for (let guard = 0; guard < 10000 && occurrence; guard += 1) {
      if (recurrenceEndDate && occurrence > recurrenceEndDate) break;
      if (occurrence > horizonEndKey) {
        continuesBeyondHorizon = true;
        break;
      }
      if (occurrence >= todayKey) {
        whatIfByDate.set(occurrence, (whatIfByDate.get(occurrence) || 0) + signedAmount);
        occurrenceCount += 1;
        lastOccurrenceKey = occurrence;
      }
      occurrence = getNextRecurrenceDate(occurrence, recurrence, anchorDay);
    }
  } else if (dateKey >= todayKey && dateKey <= horizonEndKey) {
    whatIfByDate.set(dateKey, signedAmount);
    occurrenceCount = 1;
    lastOccurrenceKey = dateKey;
  }

  function scan(withWhatIf) {
    let running = getBalanceBefore(todayKey);
    let lowest60 = null;
    let firstNegative = null;
    for (let day = new Date(today); day <= horizonEnd; day.setDate(day.getDate() + 1)) {
      const key = toDateKey(day);
      running += totals.get(key) || 0;
      if (withWhatIf) running += whatIfByDate.get(key) || 0;
      const offset = Math.round((day - today) / 86400000);
      if (offset <= 60 && (!lowest60 || running < lowest60.balance)) {
        lowest60 = { dateKey: key, balance: running };
      }
      if (!firstNegative && running < 0) {
        firstNegative = { dateKey: key, balance: running };
      }
    }
    return { lowest60, firstNegative };
  }

  const dayAfter = new Date(`${dateKey}T00:00:00`);
  dayAfter.setDate(dayAfter.getDate() + 1);
  const balanceOnDateBefore = getBalanceBefore(toDateKey(dayAfter));
  let appliedByDate = 0;
  for (const [key, amount] of whatIfByDate) {
    if (key <= dateKey) appliedByDate += amount;
  }
  const balanceOnDateAfter = balanceOnDateBefore + appliedByDate;
  const before = scan(false);
  const after = scan(true);
  return {
    todayKey,
    horizonEndKey,
    occurrenceCount,
    lastOccurrenceKey,
    continuesBeyondHorizon,
    totalAmount: signedAmount * occurrenceCount,
    balanceOnDateBefore,
    balanceOnDateAfter,
    lowestBefore: before.lowest60,
    lowestAfter: after.lowest60,
    firstNegativeBefore: before.firstNegative,
    firstNegativeAfter: after.firstNegative,
    causesNegative: Boolean(after.firstNegative)
      && (!before.firstNegative || after.firstNegative.dateKey < before.firstNegative.dateKey)
  };
}

// Recurring expenses across all accounts, as a subscriptions list.
const SUBSCRIPTION_MONTHLY_FACTOR = {
  daily: 365 / 12,
  weekly: 52 / 12,
  'bi-weekly': 26 / 12,
  monthly: 1,
  quarterly: 1 / 3,
  yearly: 1 / 12
};

function nextOccurrenceOnOrAfter(txn, fromKey) {
  const recurring = txn.recurrence && txn.recurrence !== 'one-time';
  const moveWeekend = normalizeMoveWeekendToFriday(txn.moveWeekendToFriday) && recurring;
  const excluded = new Set(txn.excludedDates || []);
  const display = (key) => (moveWeekend ? moveDateToFridayIfWeekend(key) : key);
  if (!recurring) {
    const key = display(txn.date);
    return key >= fromKey && !excluded.has(key) ? key : null;
  }
  const anchorDay = new Date(`${txn.date}T00:00:00`).getDate();
  let current = txn.date;
  for (let guard = 0; guard < 20000 && current; guard += 1) {
    if (txn.recurrenceEndDate && current > txn.recurrenceEndDate) return null;
    const key = display(current);
    if (key >= fromKey && !excluded.has(key) && !excluded.has(current)) return key;
    current = getNextRecurrenceDate(current, txn.recurrence, anchorDay);
  }
  return null;
}

function getSubscriptions() {
  const todayKey = toDateKey(new Date());
  const subs = [];
  for (const account of accounts) {
    const sourceTxns = account.id === activeAccountId ? transactions : (account.transactions || []);
    for (const txn of sourceTxns) {
      if (!txn.recurrence || txn.recurrence === 'one-time') continue;
      if (Number(txn.amount) >= 0 || txn.linkedTransactionId) continue;
      if (txn.recurrenceEndDate && txn.recurrenceEndDate < todayKey) continue;
      const factor = SUBSCRIPTION_MONTHLY_FACTOR[txn.recurrence];
      if (!factor) continue;
      const monthly = Math.abs(Number(txn.amount)) * factor;
      subs.push({
        accountName: account.name,
        description: txn.description,
        payee: txn.payee || '',
        amount: Math.abs(Number(txn.amount)),
        recurrence: txn.recurrence,
        monthly,
        yearly: monthly * 12,
        nextDue: nextOccurrenceOnOrAfter(txn, todayKey)
      });
    }
  }
  subs.sort((a, b) => b.monthly - a.monthly);
  return {
    subs,
    monthlyTotal: subs.reduce((sum, sub) => sum + sub.monthly, 0),
    yearlyTotal: subs.reduce((sum, sub) => sum + sub.yearly, 0)
  };
}

function generateUuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }

  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0"));
    return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10, 16).join("")}`;
  }

  return `uuid-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

const yearSelect = document.getElementById("yearSelect");
const monthSelect = document.getElementById("monthSelect");
const calendarGrid = document.getElementById("calendarGrid");
const transactionForm = document.getElementById("transactionForm");
const dateInput = document.getElementById("dateInput");
const dateHint = document.getElementById("dateHint");
const descriptionInput = document.getElementById("descriptionInput");
const descriptionHint = document.getElementById("descriptionHint");
const payeeInput = document.getElementById("payeeInput");
const notesInput = document.getElementById("notesInput");
const amountInput = document.getElementById("amountInput");
const transactionTypeInput = document.getElementById("transactionTypeInput");
const colorInput = document.getElementById("colorInput");
const amountHint = document.getElementById("amountHint");
const recurrenceInput = document.getElementById("recurrenceInput");
const recurrenceEndDateInput = document.getElementById("recurrenceEndDateInput");
const recurrenceEndDateHint = document.getElementById("recurrenceEndDateHint");
const recurrenceEndDateLabel = document.getElementById("recurrenceEndDateLabel");
const weekendMoveToFridayInput = document.getElementById("weekendMoveToFridayInput");
const weekendMoveToFridayLabel = document.getElementById("weekendMoveToFridayLabel");
const transactionList = document.getElementById("transactionList");
const transactionListTitle = document.getElementById("transactionListTitle");
const monthPanels = Array.from(document.querySelectorAll(".month-panel"));
const transactionSearchInput = document.getElementById("transactionSearchInput");
const transactionSearchCount = document.getElementById("transactionSearchCount");
const monthChangeDisplay = document.getElementById("monthChangeDisplay");
const currentAccountDisplay = document.getElementById("currentAccountDisplay");
const endBalanceDisplay = document.getElementById("endBalanceDisplay");
const endOfYearBalanceDisplay = document.getElementById("endOfYearBalanceDisplay");
const firstNegativeBalanceBtn = document.getElementById("firstNegativeBalanceBtn");
const firstNegativeBalanceDisplay = document.getElementById("firstNegativeBalanceDisplay");
const lowestAheadBtn = document.getElementById("lowestAheadBtn");
const lowestAheadDisplay = document.getElementById("lowestAheadDisplay");
const negativeWarningLabel = document.getElementById("negativeWarningLabel");
const lowestAheadLabel = document.getElementById("lowestAheadLabel");
const startingBalanceDisplay = document.getElementById("startingBalanceDisplay");
const calendarWorkspace = document.getElementById("calendarWorkspace");
const workspacePanels = document.getElementById("workspacePanels");
const currentMonthSidebar = document.getElementById("currentMonthSidebar");
const toggleRightPanelBtn = document.getElementById("toggleRightPanelBtn");
const calendarWindow = document.getElementById("calendarWindow");
const calendarDragHandle = document.getElementById("calendarDragHandle");
const panelDragHandle = document.getElementById("panelDragHandle");
const panelLeftBtn = document.getElementById("panelLeftBtn");
const panelRightBtn = document.getElementById("panelRightBtn");
const panelBottomBtn = document.getElementById("panelBottomBtn");
const exportCsvButton = document.getElementById("exportCsv");
const importCsvInput = document.getElementById("importCsv");
const importModeSelect = document.getElementById("importMode");
const importPreviewModal = document.getElementById("importPreviewModal");
const importPreviewTitle = document.getElementById("importPreviewTitle");
const previewRowsRead = document.getElementById("previewRowsRead");
const previewValidRows = document.getElementById("previewValidRows");
const previewWillImport = document.getElementById("previewWillImport");
const previewDuplicates = document.getElementById("previewDuplicates");
const previewInvalid = document.getElementById("previewInvalid");
const previewCancel = document.getElementById("previewCancel");
const previewConfirm = document.getElementById("previewConfirm");
const clearAllModal = document.getElementById("clearAllModal");
const clearAllCancel = document.getElementById("clearAllCancel");
const clearAllConfirm = document.getElementById("clearAllConfirm");
const editTransactionModal = document.getElementById("editTransactionModal");
const editTransactionForm = document.getElementById("editTransactionForm");
const editDateInput = document.getElementById("editDateInput");
const editDateHint = document.getElementById("editDateHint");
const editPayeeInput = document.getElementById("editPayeeInput");
const editDescriptionInput = document.getElementById("editDescriptionInput");
const editDescriptionHint = document.getElementById("editDescriptionHint");
const editAmountInput = document.getElementById("editAmountInput");
const editTransactionTypeInput = document.getElementById("editTransactionTypeInput");
const editColorInput = document.getElementById("editColorInput");
const editAmountHint = document.getElementById("editAmountHint");
const editRecurrenceInput = document.getElementById("editRecurrenceInput");
const editRecurrenceEndDateInput = document.getElementById("editRecurrenceEndDateInput");
const editRecurrenceEndDateHint = document.getElementById("editRecurrenceEndDateHint");
const editRecurrenceEndDateLabel = document.getElementById("editRecurrenceEndDateLabel");
const editWeekendMoveToFridayInput = document.getElementById("editWeekendMoveToFridayInput");
const editWeekendMoveToFridayLabel = document.getElementById("editWeekendMoveToFridayLabel");
const editNotesInput = document.getElementById("editNotesInput");
const editAccountInput = document.getElementById("editAccountInput");
const editAccountLabel = document.getElementById("editAccountLabel");
const editCancel = document.getElementById("editCancel");
const editRecurringModal = document.getElementById("editRecurringModal");
const editAllOccurrencesBtn = document.getElementById("editAllOccurrencesBtn");
const editThisOnlyBtn = document.getElementById("editThisOnlyBtn");
const editRecurringCancel = document.getElementById("editRecurringCancel");
const exportDateRangeModal = document.getElementById("exportDateRangeModal");
const exportDateRangeForm = document.getElementById("exportDateRangeForm");
const exportFromDate = document.getElementById("exportFromDate");
const exportToDate = document.getElementById("exportToDate");
const exportTransactionCount = document.getElementById("exportTransactionCount");
const exportCancel = document.getElementById("exportCancel");
const accountsList = document.getElementById("accountsList");
const recentTransactionsList = document.getElementById("recentTransactionsList");
const selectedDayTransactionsList = document.getElementById("selectedDayTransactionsList");
const selectedDayTransactionsSubtitle = document.getElementById("selectedDayTransactionsSubtitle");
const quickNotesInput = document.getElementById("quickNotesInput");
const addAccountBtn = document.getElementById("addAccountBtn");
const isTransferInput = document.getElementById("isTransferInput");
const transferAccountInput = document.getElementById("transferAccountInput");
const transferAccountLabel = document.getElementById("transferAccountLabel");
const editIsTransferInput = document.getElementById("editIsTransferInput");
const editTransferAccountInput = document.getElementById("editTransferAccountInput");
const editTransferAccountLabel = document.getElementById("editTransferAccountLabel");
const calculatorDisplay = document.getElementById("calculatorDisplay");
const calculatorKeys = document.getElementById("calculatorKeys");
const calculatorBody = document.getElementById("calculatorBody");
const graphLink = document.querySelector('a.graph-link[href="graph.html"]');
const PANEL_LAYOUT_STORAGE_KEY = "finance-calendar-panel-layout";
const RIGHT_PANEL_VISIBILITY_KEY = "finance-calendar-right-panel-visible";
const MANUAL_TRANSACTION_NOTEPAD_KEY = "finance-calendar-manual-transactions-notepad";
const ACCOUNT_QUICK_NOTES_KEY = "finance-calendar-account-quick-notes";
const DEFAULT_TRANSACTION_COLOR = "#3b82f6";

function updateTransactionTypeSelectColor(selectElement) {
  if (!selectElement) return;
  const selectedType = selectElement.value === "income" ? "income" : "expense";
  selectElement.classList.remove("type-income", "type-expense");
  selectElement.classList.add(selectedType === "income" ? "type-income" : "type-expense");
}

// Account management
let accounts = [];
let activeAccountId = null;
let transactions = [];
let payeeHistory = [];
let descriptionHistory = [];
let amountHistory = [];
let manualTransactionsNotepad = {};
let accountQuickNotes = {};
const HISTORY_MAX_ITEMS = 100;

// Empty lists get a short message plus an optional hint about what to do next.
function fillEmptyState(element, message, hint) {
  element.textContent = message;
  if (hint) {
    const hintEl = document.createElement("span");
    hintEl.className = "empty-state-hint";
    hintEl.textContent = hint;
    element.appendChild(hintEl);
  }
}

function loadSidebarNotepads() {
  try {
    const parsedManualTransactions = JSON.parse(localStorage.getItem(MANUAL_TRANSACTION_NOTEPAD_KEY) || "{}");
    manualTransactionsNotepad = parsedManualTransactions && typeof parsedManualTransactions === "object" ? parsedManualTransactions : {};
  } catch {
    manualTransactionsNotepad = {};
  }

  try {
    const parsedQuickNotes = JSON.parse(localStorage.getItem(ACCOUNT_QUICK_NOTES_KEY) || "{}");
    accountQuickNotes = parsedQuickNotes && typeof parsedQuickNotes === "object" ? parsedQuickNotes : {};
  } catch {
    accountQuickNotes = {};
  }
}

function saveSidebarNotepads() {
  try {
    localStorage.setItem(MANUAL_TRANSACTION_NOTEPAD_KEY, JSON.stringify(manualTransactionsNotepad));
    localStorage.setItem(ACCOUNT_QUICK_NOTES_KEY, JSON.stringify(accountQuickNotes));
  } catch {
    // Ignore localStorage failures.
  }
}

function formatManualTransactionNotepadItem(entry) {
  const amountText = formatCurrency(Number(entry.amount || 0));
  const descriptionText = entry.description || "Transaction";
  return `${entry.date || ""} • ${descriptionText} • ${amountText}`;
}

function renderRecentTransactionsNotepad() {
  if (!recentTransactionsList) return;

  const accountKey = activeAccountId || "default";
  const entries = Array.isArray(manualTransactionsNotepad[accountKey]) ? manualTransactionsNotepad[accountKey] : [];

  recentTransactionsList.innerHTML = "";

  if (!entries.length) {
    const empty = document.createElement("li");
    empty.className = "notepad-empty";
    fillEmptyState(empty, "No manual transactions yet.", "Add your first transaction with the form below the calendar.");
    recentTransactionsList.appendChild(empty);
    return;
  }

  entries.slice(0, 10).forEach((entry) => {
    const item = document.createElement("li");
    item.className = "recent-transaction-item";
    item.textContent = formatManualTransactionNotepadItem(entry);

    const dateKey = typeof entry.date === "string" ? entry.date : "";
    const canNavigate = /^\d{4}-\d{2}-\d{2}$/.test(dateKey);

    if (canNavigate) {
      item.setAttribute("role", "button");
      item.tabIndex = 0;
      item.title = `Jump to ${dateKey}`;

      item.addEventListener("click", () => {
        navigateToTransactionDate(dateKey);
      });

      item.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          navigateToTransactionDate(dateKey);
        }
      });
    }

    recentTransactionsList.appendChild(item);
  });
}

function getTransactionsForDateKey(dateKey) {
  if (!dateKey) {
    return [];
  }

  const selectedDate = new Date(dateKey);
  const expandStart = new Date(selectedDate);
  expandStart.setFullYear(expandStart.getFullYear() - 1);
  const expandEnd = new Date(selectedDate);
  expandEnd.setFullYear(expandEnd.getFullYear() + 1);

  return expandRecurringTransactions(expandStart, expandEnd).filter((item) => item.date === dateKey);
}

function getAllCalendarTransactionsForSearch() {
  if (!transactions.length) {
    return [];
  }

  const validDateKeys = transactions
    .map((txn) => txn.date)
    .filter((dateKey) => /^\d{4}-\d{2}-\d{2}$/.test(dateKey));

  if (!validDateKeys.length) {
    return [];
  }

  const startKey = validDateKeys.reduce((earliest, dateKey) => (dateKey < earliest ? dateKey : earliest), validDateKeys[0]);
  const searchStart = new Date(`${startKey}T00:00:00`);

  const explicitEndKeys = [
    ...validDateKeys,
    ...transactions
      .map((txn) => txn.recurrenceEndDate)
      .filter((dateKey) => /^\d{4}-\d{2}-\d{2}$/.test(dateKey || "")),
  ];

  const explicitEndKey = explicitEndKeys.reduce((latest, dateKey) => (dateKey > latest ? dateKey : latest), explicitEndKeys[0]);
  const explicitSearchEnd = new Date(`${explicitEndKey}T00:00:00`);

  const hasOpenEndedRecurring = transactions.some(
    (txn) => isRecurringRecurrence(txn.recurrence) && !txn.recurrenceEndDate
  );

  const recurringHorizonEnd = new Date();
  recurringHorizonEnd.setFullYear(recurringHorizonEnd.getFullYear() + 1);

  let searchEnd = explicitSearchEnd;
  if (hasOpenEndedRecurring && recurringHorizonEnd > searchEnd) {
    searchEnd = recurringHorizonEnd;
  }

  // Protect UI responsiveness if a very long history is present.
  const maxSearchSpanStart = new Date(searchEnd);
  maxSearchSpanStart.setFullYear(maxSearchSpanStart.getFullYear() - 5);
  if (searchStart < maxSearchSpanStart) {
    searchStart.setTime(maxSearchSpanStart.getTime());
  }

  return sortTransactions(expandRecurringTransactions(searchStart, searchEnd));
}

function renderSelectedDayTransactionsNotepad() {
  if (!selectedDayTransactionsList || !selectedDayTransactionsSubtitle) {
    return;
  }

  selectedDayTransactionsSubtitle.textContent = selectedDateKey || "No day selected";
  selectedDayTransactionsList.innerHTML = "";

  const dayItems = getTransactionsForDateKey(selectedDateKey);

  if (!dayItems.length) {
    const empty = document.createElement("li");
    empty.className = "notepad-empty";
    fillEmptyState(
      empty,
      selectedDateKey ? `No transactions for ${selectedDateKey}.` : "No transactions for the selected day.",
      selectedDateKey ? "Pick another day, or add one below." : "Click a day on the calendar to see it here."
    );
    selectedDayTransactionsList.appendChild(empty);
    return;
  }

  dayItems.forEach((item) => {
    const entry = document.createElement("li");
    entry.className = "selected-day-transaction";

    const topRow = document.createElement("div");
    topRow.className = "selected-day-transaction-top";

    const description = document.createElement("span");
    description.className = "selected-day-transaction-description";
    description.textContent = item.description || "Transaction";

    const amount = document.createElement("strong");
    amount.className = item.amount >= 0 ? "positive" : "negative";
    amount.textContent = formatCurrency(item.amount);

    const meta = document.createElement("div");
    meta.className = "selected-day-transaction-meta";
    const payeeText = item.payee || "No payee";
    const notesText = item.notes ? ` • ${item.notes}` : "";
    const recurringText = item.isRecurring ? " • recurring" : "";
    meta.textContent = `${payeeText}${recurringText}${notesText}`;

    topRow.append(description, amount);
    entry.append(topRow, meta);
    selectedDayTransactionsList.appendChild(entry);
  });
}

function renderQuickNotesNotepad() {
  if (!quickNotesInput) return;
  const accountKey = activeAccountId || "default";
  quickNotesInput.value = accountQuickNotes[accountKey] || "";
}

function renderSidebarNotepads() {
  renderRecentTransactionsNotepad();
  renderSelectedDayTransactionsNotepad();
  renderQuickNotesNotepad();
}

function recordManualTransactionForNotepad(transaction) {
  if (!transaction) return;
  const accountKey = activeAccountId || "default";
  const currentEntries = Array.isArray(manualTransactionsNotepad[accountKey]) ? manualTransactionsNotepad[accountKey] : [];
  const nextEntries = [
    {
      date: transaction.date,
      description: transaction.description,
      amount: transaction.amount,
      id: transaction.id,
    },
    ...currentEntries,
  ].slice(0, 10);

  manualTransactionsNotepad[accountKey] = nextEntries;
  saveSidebarNotepads();
  renderRecentTransactionsNotepad();
}

if (quickNotesInput) {
  quickNotesInput.addEventListener("input", () => {
    const accountKey = activeAccountId || "default";
    accountQuickNotes[accountKey] = quickNotesInput.value;
    saveSidebarNotepads();
  });
}

if (transactionSearchInput) {
  transactionSearchInput.addEventListener("input", () => {
    renderTransactions();
  });

  transactionSearchInput.addEventListener("search", () => {
    renderTransactions();
  });
}

// Initialize async
let currentMonth = new Date();
currentMonth.setDate(1);
let selectedDateKey = toDateKey(new Date());
let editingTransactionId = null;
let editingOccurrenceDate = null;
let editingTransactionAccountId = null;

function isRecurringRecurrence(value) {
  return Boolean(value) && value !== "one-time" && value !== "none";
}

function normalizeTransactionColor(value) {
  if (typeof value !== "string") {
    return DEFAULT_TRANSACTION_COLOR;
  }

  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }

  return DEFAULT_TRANSACTION_COLOR;
}

function normalizeMoveWeekendToFriday(value) {
  return value === true;
}

function updateRecurrenceEndDateFieldVisibility() {
  if (!recurrenceInput || !recurrenceEndDateLabel || !recurrenceEndDateInput) {
    return;
  }

  const recurring = isRecurringRecurrence(recurrenceInput.value);
  recurrenceEndDateLabel.classList.toggle("hidden", !recurring);

  if (weekendMoveToFridayLabel && weekendMoveToFridayInput) {
    weekendMoveToFridayLabel.classList.toggle("hidden", !recurring);
  }

  if (!recurring) {
    recurrenceEndDateInput.value = "";
    if (weekendMoveToFridayInput) {
      weekendMoveToFridayInput.checked = false;
    }
    setRecurrenceEndDateValidationHint();
  }
}

function updateEditRecurrenceEndDateFieldVisibility() {
  if (!editRecurrenceInput || !editRecurrenceEndDateLabel || !editRecurrenceEndDateInput) {
    return;
  }

  const recurring = isRecurringRecurrence(editRecurrenceInput.value);
  editRecurrenceEndDateLabel.classList.toggle("hidden", !recurring);

  if (editWeekendMoveToFridayLabel && editWeekendMoveToFridayInput) {
    editWeekendMoveToFridayLabel.classList.toggle("hidden", !recurring);
  }

  if (!recurring) {
    editRecurrenceEndDateInput.value = "";
    if (editWeekendMoveToFridayInput) {
      editWeekendMoveToFridayInput.checked = false;
    }
    setEditRecurrenceEndDateValidationHint();
  }
}

try {
  const urlParams = new URLSearchParams(window.location.search);
  const requestedDateKey = urlParams.get("date");
  if (requestedDateKey && /^\d{4}-\d{2}-\d{2}$/.test(requestedDateKey)) {
    const [year, month] = requestedDateKey.split("-").map(Number);
    selectedDateKey = requestedDateKey;
    currentMonth = new Date(year, month - 1, 1);
  }
} catch {
  // Ignore URL parsing issues and keep defaults.
}

function applyPanelLayout(layout) {
  if (!calendarWorkspace) return;

  const normalizedLayout = "bottom";
  calendarWorkspace.classList.remove("layout-left", "layout-right");
  calendarWorkspace.classList.add("layout-bottom");

  if (panelLeftBtn) {
    panelLeftBtn.setAttribute("aria-pressed", String(normalizedLayout === "left"));
  }

  if (panelRightBtn) {
    panelRightBtn.setAttribute("aria-pressed", String(normalizedLayout === "right"));
  }

  if (panelBottomBtn) {
    panelBottomBtn.setAttribute("aria-pressed", String(normalizedLayout === "bottom"));
  }
}

function setPanelLayout(layout) {
  const normalizedLayout = "bottom";
  applyPanelLayout(normalizedLayout);

  try {
    localStorage.setItem(PANEL_LAYOUT_STORAGE_KEY, normalizedLayout);
  } catch {
    // Ignore localStorage failures.
  }
}

function getSavedPanelLayout() {
  return "bottom";
}

function applyRightPanelVisibility(visible) {
  if (!toggleRightPanelBtn) {
    return;
  }

  const shouldShow = Boolean(visible);
  document.body.classList.toggle("right-panel-hidden", !shouldShow);
  if (currentMonthSidebar) {
    currentMonthSidebar.classList.toggle("hidden", !shouldShow);
  }
  toggleRightPanelBtn.setAttribute("aria-expanded", String(shouldShow));
  toggleRightPanelBtn.setAttribute("aria-label", shouldShow ? "Hide month panel" : "Show month panel");
  toggleRightPanelBtn.title = shouldShow ? "Hide month panel" : "Show month panel";

  try {
    localStorage.setItem(RIGHT_PANEL_VISIBILITY_KEY, String(shouldShow));
  } catch {
    // Ignore localStorage failures.
  }
}

function getSavedRightPanelVisibility() {
  try {
    const savedValue = localStorage.getItem(RIGHT_PANEL_VISIBILITY_KEY);
    if (savedValue === "false") {
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

if (panelLeftBtn) {
  panelLeftBtn.addEventListener("click", () => {
    setPanelLayout("left");
  });
}

if (panelRightBtn) {
  panelRightBtn.addEventListener("click", () => {
    setPanelLayout("right");
  });
}

if (panelBottomBtn) {
  panelBottomBtn.addEventListener("click", () => {
    setPanelLayout("bottom");
  });
}

if (toggleRightPanelBtn) {
  toggleRightPanelBtn.addEventListener("click", () => {
    const isExpanded = toggleRightPanelBtn.getAttribute("aria-expanded") !== "false";
    applyRightPanelVisibility(!isExpanded);
  });
}

setPanelLayout(getSavedPanelLayout());
applyRightPanelVisibility(getSavedRightPanelVisibility());

monthPanels.forEach((panel) => {
  const toggle = panel.querySelector(".month-panel-toggle");
  const body = panel.querySelector(".month-panel-body");
  const label = panel.dataset.monthLabel;
  if (!toggle || !body) {
    return;
  }

  toggle.addEventListener("click", () => {
    const isCollapsed = body.classList.toggle("hidden");
    toggle.textContent = isCollapsed ? "+" : "−";
    toggle.setAttribute("aria-expanded", String(!isCollapsed));
    toggle.setAttribute("aria-label", `${isCollapsed ? "Expand" : "Collapse"} ${label} month transactions`);
  });
});

let pendingEditData = null;

document.getElementById("prevMonth").addEventListener("click", () => {
  currentMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 1, 1);
  render();
});

document.getElementById("nextMonth").addEventListener("click", () => {
  currentMonth = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 1);
  render();
});

if (addAccountBtn) {
  addAccountBtn.addEventListener("click", addAccount);
}

const whatIfBtn = document.getElementById("whatIfBtn");
if (whatIfBtn) {
  whatIfBtn.addEventListener("click", openWhatIfModal);
}

const subscriptionsBtn = document.getElementById("subscriptionsBtn");
if (subscriptionsBtn) {
  subscriptionsBtn.addEventListener("click", openSubscriptionsModal);
}

// Logout button
const logoutBtn = document.getElementById("logoutBtn");
if (logoutBtn) {
  logoutBtn.addEventListener("click", async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/auth/logout`, {
        method: 'POST',
        credentials: 'include'
      });
      
      if (response.ok) {
        window.location.href = '/login.html';
      } else {
        showToast({ message: 'Logout failed', type: 'error' });
      }
    } catch (error) {
      console.error('Logout error:', error);
      showToast({ message: 'Logout failed', type: 'error' });
    }
  });
}

// Settings button and Delete All modal
const settingsBtn = document.getElementById("settingsBtn");
const managePayeesBtn = document.getElementById("managePayeesBtn");
const deleteAllDataModal = document.getElementById("deleteAllDataModal");
const deleteAllCancel = document.getElementById("deleteAllCancel");
const deleteAllConfirm = document.getElementById("deleteAllConfirm");
const deleteAllConfirmation = document.getElementById("deleteAllConfirmation");

if (managePayeesBtn) {
  managePayeesBtn.addEventListener("click", () => {
    openManagePayeesDescriptionsModal();
  });
}

if (settingsBtn) {
  settingsBtn.addEventListener("click", () => {
    deleteAllDataModal.removeAttribute("hidden");
    deleteAllDataModal.setAttribute("aria-hidden", "false");
    deleteAllConfirmation.value = "";
    deleteAllConfirm.disabled = true;
  });
}

if (deleteAllCancel) {
  deleteAllCancel.addEventListener("click", () => {
    deleteAllDataModal.setAttribute("hidden", "");
    deleteAllDataModal.setAttribute("aria-hidden", "true");
  });
}

if (deleteAllConfirmation) {
  deleteAllConfirmation.addEventListener("input", () => {
    deleteAllConfirm.disabled = deleteAllConfirmation.value !== "DELETE ALL";
  });
}

if (deleteAllConfirm) {
  deleteAllConfirm.addEventListener("click", async () => {
    if (deleteAllConfirmation.value === "DELETE ALL") {
      await deleteAllData();
      deleteAllDataModal.setAttribute("hidden", "");
      deleteAllDataModal.setAttribute("aria-hidden", "true");
    }
  });
}

// Manage Payees/Descriptions modal
const managePayeesDescriptionsModal = document.getElementById("managePayeesDescriptionsModal");
const payeesTabBtn = document.getElementById("payeesTabBtn");
const descriptionsTabBtn = document.getElementById("descriptionsTabBtn");
const amountsTabBtn = document.getElementById("amountsTabBtn");
const payeesList = document.getElementById("payeesList");
const descriptionsList = document.getElementById("descriptionsList");
const amountsList = document.getElementById("amountsList");
const payeesEmpty = document.getElementById("payeesEmpty");
const descriptionsEmpty = document.getElementById("descriptionsEmpty");
const amountsEmpty = document.getElementById("amountsEmpty");
const closeManageModal = document.getElementById("closeManageModal");

if (payeesTabBtn) {
  payeesTabBtn.addEventListener("click", () => {
    switchManageTab("payees");
  });
}

if (descriptionsTabBtn) {
  descriptionsTabBtn.addEventListener("click", () => {
    switchManageTab("descriptions");
  });
}

if (amountsTabBtn) {
  amountsTabBtn.addEventListener("click", () => {
    switchManageTab("amounts");
  });
}

if (closeManageModal) {
  closeManageModal.addEventListener("click", () => {
    managePayeesDescriptionsModal.setAttribute("hidden", "");
    managePayeesDescriptionsModal.setAttribute("aria-hidden", "true");
  });
}

function switchManageTab(tab) {
  const payeesTab = document.getElementById("payeesTab");
  const descriptionsTab = document.getElementById("descriptionsTab");
  const amountsTab = document.getElementById("amountsTab");
  
  if (tab === "payees") {
    payeesTab.classList.add("active");
    descriptionsTab.classList.remove("active");
    amountsTab.classList.remove("active");
    payeesTabBtn.classList.add("active");
    descriptionsTabBtn.classList.remove("active");
    amountsTabBtn.classList.remove("active");
    renderPayeesList();
    return;
  }

  if (tab === "descriptions") {
    descriptionsTab.classList.add("active");
    payeesTab.classList.remove("active");
    amountsTab.classList.remove("active");
    descriptionsTabBtn.classList.add("active");
    payeesTabBtn.classList.remove("active");
    amountsTabBtn.classList.remove("active");
    renderDescriptionsList();
    return;
  }

  amountsTab.classList.add("active");
  payeesTab.classList.remove("active");
  descriptionsTab.classList.remove("active");
  amountsTabBtn.classList.add("active");
  payeesTabBtn.classList.remove("active");
  descriptionsTabBtn.classList.remove("active");
  renderAmountsList();
}

function openManagePayeesDescriptionsModal() {
  managePayeesDescriptionsModal.removeAttribute("hidden");
  managePayeesDescriptionsModal.setAttribute("aria-hidden", "false");
  switchManageTab("payees");
}

function renderPayeesList() {
  payeesList.innerHTML = "";
  
  if (payeeHistory.length === 0) {
    payeesEmpty.style.display = "block";
    return;
  }
  
  payeesEmpty.style.display = "none";
  
  payeeHistory.forEach((payee, index) => {
    const li = document.createElement("li");
    li.className = "manage-item";

    const itemText = document.createElement("span");
    itemText.className = "manage-item-text";
    itemText.textContent = payee;

    const actions = document.createElement("div");
    actions.className = "manage-item-actions";

    const editBtn = document.createElement("button");
    editBtn.className = "manage-edit-btn";
    editBtn.title = "Edit";
    editBtn.type = "button";
    editBtn.appendChild(FiCalUI.icon("edit"));
    editBtn.setAttribute("aria-label", "Edit");
    editBtn.onclick = () => editPayee(index);

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "manage-delete-btn";
    deleteBtn.title = "Delete";
    deleteBtn.type = "button";
    deleteBtn.appendChild(FiCalUI.icon("x"));
    deleteBtn.setAttribute("aria-label", "Delete");
    deleteBtn.onclick = () => deletePayee(index);

    actions.appendChild(editBtn);
    actions.appendChild(deleteBtn);
    li.appendChild(itemText);
    li.appendChild(actions);
    payeesList.appendChild(li);
  });
}

function renderDescriptionsList() {
  descriptionsList.innerHTML = "";
  
  if (descriptionHistory.length === 0) {
    descriptionsEmpty.style.display = "block";
    return;
  }
  
  descriptionsEmpty.style.display = "none";
  
  descriptionHistory.forEach((description, index) => {
    const li = document.createElement("li");
    li.className = "manage-item";

    const itemText = document.createElement("span");
    itemText.className = "manage-item-text";
    itemText.textContent = description;

    const actions = document.createElement("div");
    actions.className = "manage-item-actions";

    const editBtn = document.createElement("button");
    editBtn.className = "manage-edit-btn";
    editBtn.title = "Edit";
    editBtn.type = "button";
    editBtn.appendChild(FiCalUI.icon("edit"));
    editBtn.setAttribute("aria-label", "Edit");
    editBtn.onclick = () => editDescription(index);

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "manage-delete-btn";
    deleteBtn.title = "Delete";
    deleteBtn.type = "button";
    deleteBtn.appendChild(FiCalUI.icon("x"));
    deleteBtn.setAttribute("aria-label", "Delete");
    deleteBtn.onclick = () => deleteDescription(index);

    actions.appendChild(editBtn);
    actions.appendChild(deleteBtn);
    li.appendChild(itemText);
    li.appendChild(actions);
    descriptionsList.appendChild(li);
  });
}

function renderAmountsList() {
  amountsList.innerHTML = "";

  if (amountHistory.length === 0) {
    amountsEmpty.style.display = "block";
    return;
  }

  amountsEmpty.style.display = "none";

  amountHistory.forEach((amountValue, index) => {
    const li = document.createElement("li");
    li.className = "manage-item";

    const numericAmount = Number(amountValue);
    const displayValue = Number.isFinite(numericAmount)
      ? formatCurrency(numericAmount)
      : amountValue;

    const itemText = document.createElement("span");
    itemText.className = "manage-item-text";
    itemText.textContent = displayValue;

    const actions = document.createElement("div");
    actions.className = "manage-item-actions";

    const editBtn = document.createElement("button");
    editBtn.className = "manage-edit-btn";
    editBtn.title = "Edit";
    editBtn.type = "button";
    editBtn.appendChild(FiCalUI.icon("edit"));
    editBtn.setAttribute("aria-label", "Edit");
    editBtn.onclick = () => editAmountHistoryItem(index);

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "manage-delete-btn";
    deleteBtn.title = "Delete";
    deleteBtn.type = "button";
    deleteBtn.appendChild(FiCalUI.icon("x"));
    deleteBtn.setAttribute("aria-label", "Delete");
    deleteBtn.onclick = () => deleteAmountHistoryItem(index);

    actions.appendChild(editBtn);
    actions.appendChild(deleteBtn);
    li.appendChild(itemText);
    li.appendChild(actions);
    amountsList.appendChild(li);
  });
}

function editPayee(index) {
  const currentPayee = payeeHistory[index];
  const newPayee = prompt("Edit payee:", currentPayee);
  
  if (newPayee !== null && newPayee.trim()) {
    const trimmed = newPayee.trim();
    payeeHistory[index] = trimmed;
    saveEntryHistories();
    renderPayeesList();
  }
}

function deletePayee(index) {
  if (confirm(`Delete "${payeeHistory[index]}"?`)) {
    payeeHistory.splice(index, 1);
    saveEntryHistories();
    renderPayeesList();
  }
}

function editDescription(index) {
  const currentDescription = descriptionHistory[index];
  const newDescription = prompt("Edit description:", currentDescription);
  
  if (newDescription !== null && newDescription.trim()) {
    const trimmed = newDescription.trim();
    descriptionHistory[index] = trimmed;
    saveEntryHistories();
    renderDescriptionsList();
  }
}

function deleteDescription(index) {
  if (confirm(`Delete "${descriptionHistory[index]}"?`)) {
    descriptionHistory.splice(index, 1);
    saveEntryHistories();
    renderDescriptionsList();
  }
}

function editAmountHistoryItem(index) {
  const currentAmount = amountHistory[index];
  const newAmountInput = prompt("Edit amount:", currentAmount);

  if (newAmountInput === null) {
    return;
  }

  const parsedAmount = Number(newAmountInput);
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    alert("Please enter a valid amount greater than 0.");
    return;
  }

  amountHistory[index] = formatAmountForHistory(parsedAmount);
  saveEntryHistories();
  renderAmountsList();
}

function deleteAmountHistoryItem(index) {
  if (confirm(`Delete amount "${amountHistory[index]}"?`)) {
    amountHistory.splice(index, 1);
    saveEntryHistories();
    renderAmountsList();
  }
}

// Recurring transaction deletion modal
let pendingRecurringDelete = null; // Store the transaction being deleted
const deleteRecurringModal = document.getElementById("deleteRecurringModal");
const deletePreviousBtn = document.getElementById("deletePreviousBtn");
const deleteThisOnlyBtn = document.getElementById("deleteThisOnlyBtn");
const deleteFutureBtn = document.getElementById("deleteFutureBtn");
const deleteAllOccurrencesBtn = document.getElementById("deleteAllOccurrencesBtn");
const deleteRecurringCancel = document.getElementById("deleteRecurringCancel");

if (!deleteRecurringModal) {
  console.error('deleteRecurringModal not found in DOM');
}

function openDeleteRecurringModal(txn) {
  if (!deleteRecurringModal) {
    console.error('Modal not found, cannot open');
    return;
  }
  pendingRecurringDelete = txn;
  deleteRecurringModal.removeAttribute("hidden");
  deleteRecurringModal.setAttribute("aria-hidden", "false");
}

function closeDeleteRecurringModal() {
  if (deleteRecurringModal) {
    deleteRecurringModal.setAttribute("hidden", "");
    deleteRecurringModal.setAttribute("aria-hidden", "true");
  }
  pendingRecurringDelete = null;
}

if (deletePreviousBtn) {
  deletePreviousBtn.addEventListener("click", () => {
    if (!pendingRecurringDelete) return;
    
    const recurringItem = pendingRecurringDelete;
    const originalTxn = transactions.find(tx => tx.id === recurringItem.originalId);
    
    if (!originalTxn) return;
    
    // Delete linked transaction if exists
    if (originalTxn.linkedTransactionId && originalTxn.linkedAccountId) {
      deleteLinkedTransaction(originalTxn.linkedTransactionId, originalTxn.linkedAccountId);
    }
    
    // Set recurrence end date to the day before this occurrence
    const thisDate = new Date(recurringItem.date + 'T00:00:00');
    thisDate.setDate(thisDate.getDate() - 1);
    originalTxn.recurrenceEndDate = toDateKey(thisDate);
    
    commitTransactions(transactions);
    closeDeleteRecurringModal();
  });
}

if (deleteThisOnlyBtn) {
  deleteThisOnlyBtn.addEventListener("click", () => {
    if (!pendingRecurringDelete) return;
    
    const recurringItem = pendingRecurringDelete;
    const originalTxn = transactions.find(tx => tx.id === recurringItem.originalId);
    
    if (!originalTxn) return;
    
    // Delete linked transaction if exists
    if (originalTxn.linkedTransactionId && originalTxn.linkedAccountId) {
      deleteLinkedTransaction(originalTxn.linkedTransactionId, originalTxn.linkedAccountId);
    }
    
    // Add this date to the excluded dates list
    if (!originalTxn.excludedDates) {
      originalTxn.excludedDates = [];
    }
    if (!originalTxn.excludedDates.includes(recurringItem.date)) {
      originalTxn.excludedDates.push(recurringItem.date);
    }
    
    commitTransactions(transactions);
    closeDeleteRecurringModal();
  });
}

if (deleteFutureBtn) {
  deleteFutureBtn.addEventListener("click", () => {
    if (!pendingRecurringDelete) return;
    
    const recurringItem = pendingRecurringDelete;
    const originalTxn = transactions.find(tx => tx.id === recurringItem.originalId);
    
    if (!originalTxn) return;
    
    // Delete linked transaction if exists
    if (originalTxn.linkedTransactionId && originalTxn.linkedAccountId) {
      deleteLinkedTransaction(originalTxn.linkedTransactionId, originalTxn.linkedAccountId);
    }
    
    // Set recurrence end date to the day before this occurrence
    const thisDate = new Date(recurringItem.date + 'T00:00:00');
    thisDate.setDate(thisDate.getDate() - 1);
    originalTxn.recurrenceEndDate = toDateKey(thisDate);
    
    commitTransactions(transactions);
    closeDeleteRecurringModal();
  });
}

if (deleteAllOccurrencesBtn) {
  deleteAllOccurrencesBtn.addEventListener("click", () => {
    if (!pendingRecurringDelete) return;
    
    const recurringItem = pendingRecurringDelete;
    const originalTxn = transactions.find(tx => tx.id === recurringItem.originalId);
    
    if (!originalTxn) return;
    
    // Delete linked transaction if exists
    if (originalTxn.linkedTransactionId && originalTxn.linkedAccountId) {
      deleteLinkedTransaction(originalTxn.linkedTransactionId, originalTxn.linkedAccountId);
    }
    
    // Delete the original recurring transaction completely
    const remainingTransactions = transactions.filter(tx => tx.id !== recurringItem.originalId);
    commitTransactions(remainingTransactions);
    closeDeleteRecurringModal();
  });
}

if (deleteRecurringCancel) {
  deleteRecurringCancel.addEventListener("click", () => {
    closeDeleteRecurringModal();
  });
}

if (isTransferInput) {
  isTransferInput.addEventListener("change", () => {
    if (isTransferInput.checked) {
      updateTransferAccountOptions(transferAccountInput, transferAccountLabel);
      transferAccountLabel.classList.remove("hidden");
    } else {
      transferAccountLabel.classList.add("hidden");
    }
  });
}

if (editIsTransferInput) {
  editIsTransferInput.addEventListener("change", () => {
    if (editIsTransferInput.checked) {
      updateTransferAccountOptions(
        editTransferAccountInput,
        editTransferAccountLabel,
        editAccountInput ? editAccountInput.value : activeAccountId
      );
      editTransferAccountLabel.classList.remove("hidden");
    } else {
      editTransferAccountLabel.classList.add("hidden");
    }
  });
}

if (recurrenceInput) {
  recurrenceInput.addEventListener("change", () => {
    updateRecurrenceEndDateFieldVisibility();
    setRecurrenceEndDateValidationHint();
  });
}

if (editRecurrenceInput) {
  editRecurrenceInput.addEventListener("change", () => {
    updateEditRecurrenceEndDateFieldVisibility();
    setEditRecurrenceEndDateValidationHint();
  });
}

if (recurrenceEndDateInput) {
  recurrenceEndDateInput.addEventListener("change", () => {
    setRecurrenceEndDateValidationHint();
  });

  recurrenceEndDateInput.addEventListener("blur", () => {
    setRecurrenceEndDateValidationHint();
  });
}

if (editRecurrenceEndDateInput) {
  editRecurrenceEndDateInput.addEventListener("change", () => {
    setEditRecurrenceEndDateValidationHint();
  });

  editRecurrenceEndDateInput.addEventListener("blur", () => {
    setEditRecurrenceEndDateValidationHint();
  });
}

const SIDEBAR_PANELS_KEY = "finance-calendar-sidebar-panels";

function readSidebarPanelState() {
  try {
    const parsed = JSON.parse(localStorage.getItem(SIDEBAR_PANELS_KEY) || "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

// Sidebar sections collapse independently and remember their state between visits.
function setupSidebarPanels() {
  const state = readSidebarPanelState();

  document.querySelectorAll("[data-panel-id]").forEach((section) => {
    const panelId = section.dataset.panelId;
    const toggle = section.querySelector(".panel-toggle");
    const body = section.querySelector(".panel-body");
    if (!panelId || !toggle || !body) {
      return;
    }

    const applyCollapsed = (collapsed) => {
      section.classList.toggle("is-collapsed", collapsed);
      body.classList.toggle("hidden", collapsed);
      toggle.setAttribute("aria-expanded", String(!collapsed));
    };

    applyCollapsed(typeof state[panelId] === "boolean" ? state[panelId] : section.dataset.defaultCollapsed === "true");

    toggle.addEventListener("click", () => {
      const collapsed = !section.classList.contains("is-collapsed");
      applyCollapsed(collapsed);

      try {
        localStorage.setItem(SIDEBAR_PANELS_KEY, JSON.stringify({ ...readSidebarPanelState(), [panelId]: collapsed }));
      } catch {
        // Ignore localStorage failures.
      }
    });
  });
}

setupSidebarPanels();

if (calculatorKeys && calculatorDisplay) {
  let calculatorExpression = calculatorDisplay.value || "0";

  const isEditableElement = (element) => {
    if (!(element instanceof HTMLElement)) {
      return false;
    }

    if (element.isContentEditable) {
      return true;
    }

    if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
      return true;
    }

    if (element instanceof HTMLInputElement) {
      return !element.readOnly && element.type !== "button" && element.type !== "submit";
    }

    return false;
  };

  const updateCalculatorDisplay = (value) => {
    calculatorDisplay.value = value;
  };

  const sanitizeExpression = (value) => {
    if (!/^[0-9+\-*/().\s]+$/.test(value)) {
      return null;
    }
    return value.replace(/\s+/g, "");
  };

  const evaluateExpression = (value) => {
    const sanitized = sanitizeExpression(value);
    if (sanitized === null || sanitized.length === 0) {
      return "Error";
    }
    try {
      const result = Function(`"use strict"; return (${sanitized});`)();
      if (!Number.isFinite(result)) {
        return "Error";
      }
      return String(result);
    } catch {
      return "Error";
    }
  };

  const appendValue = (value) => {
    if (calculatorExpression === "0" && /[0-9.]/.test(value)) {
      calculatorExpression = value === "." ? "0." : value;
    } else {
      calculatorExpression += value;
    }
    updateCalculatorDisplay(calculatorExpression);
  };

  const clearExpression = () => {
    calculatorExpression = "0";
    updateCalculatorDisplay(calculatorExpression);
  };

  const backspace = () => {
    if (calculatorExpression.length <= 1) {
      calculatorExpression = "0";
    } else {
      calculatorExpression = calculatorExpression.slice(0, -1);
    }
    updateCalculatorDisplay(calculatorExpression);
  };

  const handleEquals = () => {
    const result = evaluateExpression(calculatorExpression);
    calculatorExpression = result === "Error" ? "0" : result;
    updateCalculatorDisplay(result);
  };

  calculatorKeys.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;

    const action = target.getAttribute("data-action");
    const value = target.getAttribute("data-value");

    if (action === "clear") {
      clearExpression();
      return;
    }

    if (action === "backspace") {
      backspace();
      return;
    }

    if (action === "equals") {
      handleEquals();
      return;
    }

    if (value) {
      appendValue(value);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (calculatorBody?.classList.contains("hidden") || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }

    if (isEditableElement(event.target) || isEditableElement(document.activeElement)) {
      return;
    }

    const { key, code } = event;
    const value = /^Digit[0-9]$|^Numpad[0-9]$/.test(code) ? code.slice(-1) : /^[0-9]$/.test(key) ? key : null;

    if (value !== null) {
      event.preventDefault();
      appendValue(value);
      return;
    }

    if (key === "." || code === "NumpadDecimal") {
      event.preventDefault();
      appendValue(".");
      return;
    }

    if (["+", "-", "*", "/", "(", ")"].includes(key)) {
      event.preventDefault();
      appendValue(key);
      return;
    }

    if (key === "Enter" || key === "=" || code === "NumpadEnter") {
      event.preventDefault();
      handleEquals();
      return;
    }

    if (key === "Backspace") {
      event.preventDefault();
      backspace();
      return;
    }

    if (key === "Delete") {
      event.preventDefault();
      clearExpression();
    }
  });
}

if (graphLink) {
  graphLink.addEventListener("click", async (event) => {
    event.preventDefault();

    try {
      await persistChanges();
    } catch (error) {
      console.error("Error persisting changes before opening graph:", error);
    }

    window.location.href = graphLink.href;
  });
}

document.getElementById("yearSelect").addEventListener("change", () => {
  const year = parseInt(yearSelect.value);
  const month = currentMonth.getMonth();
  currentMonth = new Date(year, month, 1);
  render();
});

document.getElementById("monthSelect").addEventListener("change", () => {
  const year = currentMonth.getFullYear();
  const month = parseInt(monthSelect.value);
  currentMonth = new Date(year, month, 1);
  render();
});

descriptionInput.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") {
    return;
  }

  event.preventDefault();

  if (!descriptionInput.value.trim()) {
    setDescriptionValidationHint({ showRequiredWhenEmpty: true });
    descriptionInput.focus();
    return;
  }

  setDescriptionValidationHint();
  amountInput.focus();
});

descriptionInput.addEventListener("input", () => {
  setDescriptionValidationHint();
});

descriptionInput.addEventListener("blur", () => {
  setDescriptionValidationHint({ showRequiredWhenEmpty: true });
});

amountInput.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") {
    return;
  }

  event.preventDefault();

  if (isTransactionFormValid()) {
    setAmountValidationHint();
    transactionForm.requestSubmit();
    return;
  }

  setAmountValidationHint({ showRequiredWhenEmpty: true });
  amountInput.focus();
});

amountInput.addEventListener("input", () => {
  setAmountValidationHint();
});

if (transactionTypeInput) {
  transactionTypeInput.classList.add("transaction-type-select");
  updateTransactionTypeSelectColor(transactionTypeInput);
  transactionTypeInput.addEventListener("change", () => {
    updateTransactionTypeSelectColor(transactionTypeInput);
  });
}

amountInput.addEventListener("blur", () => {
  setAmountValidationHint({ showRequiredWhenEmpty: true });
});

editAmountInput.addEventListener("input", () => {
  setEditAmountValidationHint();
});

editAmountInput.addEventListener("blur", () => {
  setEditAmountValidationHint({ showRequiredWhenEmpty: true });
});

if (editTransactionTypeInput) {
  editTransactionTypeInput.classList.add("transaction-type-select");
  updateTransactionTypeSelectColor(editTransactionTypeInput);
  editTransactionTypeInput.addEventListener("change", () => {
    updateTransactionTypeSelectColor(editTransactionTypeInput);
  });
}

if (editAccountInput) {
  editAccountInput.addEventListener("change", () => {
    updateTransferAccountOptions(
      editTransferAccountInput,
      editTransferAccountLabel,
      editAccountInput.value || activeAccountId
    );
  });
}

editDateInput.addEventListener("change", () => {
  setEditDateValidationHint();
  setEditRecurrenceEndDateValidationHint();
});

editDateInput.addEventListener("blur", () => {
  setEditDateValidationHint({ showRequiredWhenEmpty: true });
});

editDescriptionInput.addEventListener("input", () => {
  setEditDescriptionValidationHint();
});

editDescriptionInput.addEventListener("blur", () => {
  setEditDescriptionValidationHint({ showRequiredWhenEmpty: true });
});

dateInput.addEventListener("change", () => {
  if (!dateInput.value) {
    setDateValidationHint({ showRequiredWhenEmpty: true });
    return;
  }

  selectedDateKey = dateInput.value;
  setDateValidationHint();
  setRecurrenceEndDateValidationHint();
  render();
});

dateInput.addEventListener("blur", () => {
  setDateValidationHint({ showRequiredWhenEmpty: true });
});

document.getElementById("clearAll").addEventListener("click", async () => {
  const year = currentMonth.getFullYear();
  const month = currentMonth.getMonth();
  
  // Filter to check if there are any transactions in current month
  const hasTransactionsInMonth = transactions.some(t => {
    const tDate = new Date(t.date + 'T00:00:00');
    return tDate.getFullYear() === year && tDate.getMonth() === month;
  });
  
  if (!hasTransactionsInMonth) {
    return;
  }
  const confirmed = await openClearAllConfirm();
  if (!confirmed) {
    return;
  }
  
  // Keep only transactions NOT in the current month
  const remainingTransactions = transactions.filter(t => {
    const tDate = new Date(t.date + 'T00:00:00');
    return !(tDate.getFullYear() === year && tDate.getMonth() === month);
  });
  
  commitTransactions(remainingTransactions);
});

exportCsvButton.addEventListener("click", () => {
  // Reset modal fields
  exportFromDate.value = "";
  exportToDate.value = "";
  updateExportTransactionCount();
  
  // Show modal
  exportDateRangeModal.removeAttribute("hidden");
});

exportCancel.addEventListener("click", () => {
  exportDateRangeModal.setAttribute("hidden", "");
});

exportDateRangeForm.addEventListener("submit", (event) => {
  event.preventDefault();
  
  // Get date range values as strings (YYYY-MM-DD format)
  const fromDate = exportFromDate.value || null;
  const toDate = exportToDate.value || null;
  
  // Filter transactions by date range (compare strings directly to avoid timezone issues)
  let filteredTransactions = transactions;
  if (fromDate) {
    filteredTransactions = filteredTransactions.filter(t => t.date >= fromDate);
  }
  if (toDate) {
    filteredTransactions = filteredTransactions.filter(t => t.date <= toDate);
  }
  
  // Generate and download CSV
  const csv = toCsv(filteredTransactions);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  
  // Create filename with date range
  let filename = "finance-transactions";
  if (exportFromDate.value) {
    filename += `-from-${exportFromDate.value}`;
  }
  if (exportToDate.value) {
    filename += `-to-${exportToDate.value}`;
  }
  const stamp = new Date().toISOString().slice(0, 10);
  filename += `-export-${stamp}.csv`;
  
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
  
  // Close modal
  exportDateRangeModal.setAttribute("hidden", "");
});

// Update transaction count when date range changes
exportFromDate.addEventListener("change", updateExportTransactionCount);
exportToDate.addEventListener("change", updateExportTransactionCount);

// Close modal on backdrop click
exportDateRangeModal.addEventListener("click", (event) => {
  if (event.target === exportDateRangeModal) {
    exportDateRangeModal.setAttribute("hidden", "");
  }
});

// Close modal on Escape key
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !exportDateRangeModal.hasAttribute("hidden")) {
    exportDateRangeModal.setAttribute("hidden", "");
  }
});

function updateExportTransactionCount() {
  const fromDate = exportFromDate.value || null;
  const toDate = exportToDate.value || null;
  
  let count = transactions.length;
  if (fromDate || toDate) {
    count = transactions.filter(t => {
      // Compare date strings directly (YYYY-MM-DD format)
      if (fromDate && t.date < fromDate) return false;
      if (toDate && t.date > toDate) return false;
      return true;
    }).length;
  }
  
  exportTransactionCount.textContent = count === transactions.length ? "All" : count;
}

importCsvInput.addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) {
    return;
  }

  try {
    const content = await file.text();
    const parsedImport = parseCsv(content);
    if (!parsedImport.validRows.length) {
      showToast({ message: IMPORT_NO_VALID_ROWS_MESSAGE, type: "warning" });
      resetImportFileInput();
      return;
    }

    const importMode = importModeSelect.value;
    const preview = analyzeImport({
      existing: transactions,
      incoming: parsedImport.validRows,
      importMode,
      invalidRows: parsedImport.invalidRows,
      totalRows: parsedImport.totalRows,
    });

    const shouldProceed = await openImportPreview(preview);

    if (!shouldProceed) {
      resetImportFileInput();
      return;
    }

    if (importMode === "replace") {
      const dedupedImported = dedupeTransactions(parsedImport.validRows);
      commitTransactions(dedupedImported);
    } else {
      const mergedTransactions = mergeTransactions(transactions, parsedImport.validRows);
      commitTransactions(mergedTransactions);
    }

    showToast({ message: buildImportSummaryText({ importMode, preview }), type: "success" });
  } catch {
    showToast({ message: IMPORT_READ_ERROR_MESSAGE, type: "error" });
  } finally {
    resetImportFileInput();
  }
});

transactionForm.addEventListener("submit", (event) => {
  event.preventDefault();

  const date = dateInput.value;
  const description = descriptionInput.value.trim();
  const payee = payeeInput.value.trim();
  const notes = notesInput.value.trim();
  const rawAmount = Number(amountInput.value);
  const transactionType = transactionTypeInput && transactionTypeInput.value === "income" ? "income" : "expense";
  const amountMagnitude = Math.abs(rawAmount);
  const amount = transactionType === "expense" ? -amountMagnitude : amountMagnitude;
  const color = normalizeTransactionColor(colorInput ? colorInput.value : DEFAULT_TRANSACTION_COLOR);
  const recurrence = recurrenceInput.value;
  const recurrenceEndDateValue = recurrenceEndDateInput ? recurrenceEndDateInput.value : "";
  const moveWeekendToFriday = isRecurringRecurrence(recurrence) && weekendMoveToFridayInput
    ? weekendMoveToFridayInput.checked
    : false;
  const isTransfer = isTransferInput.checked;
  const transferToAccountId = transferAccountInput.value;

  if (!date || !description || Number.isNaN(rawAmount) || rawAmount === 0) {
    setDateValidationHint({ showRequiredWhenEmpty: true });
    setDescriptionValidationHint({ showRequiredWhenEmpty: true });
    setAmountValidationHint({ showRequiredWhenEmpty: true });
    setRecurrenceEndDateValidationHint();
    return;
  }

  const recurrenceEndDateValidationMessage = setRecurrenceEndDateValidationHint();
  if (recurrenceEndDateValidationMessage) {
    recurrenceEndDateInput.focus();
    return;
  }

  if (isTransfer && !transferToAccountId) {
    alert("Please select an account to transfer to.");
    return;
  }

  const recurrenceEndDate = isRecurringRecurrence(recurrence) && recurrenceEndDateValue
    ? recurrenceEndDateValue
    : null;

  const newTransactionId = generateUuid();
  const linkedTransactionId = isTransfer ? generateUuid() : null;

  const newTransaction = {
    id: newTransactionId,
    date,
    description,
    payee,
    notes,
    amount,
    color,
    recurrence,
    recurrenceEndDate,
    moveWeekendToFriday,
    linkedTransactionId,
    linkedAccountId: isTransfer ? transferToAccountId : null,
  };

  const nextTransactions = [...transactions, newTransaction];

  // If it's a transfer, create the linked transaction in the other account
  if (isTransfer && transferToAccountId) {
    const targetAccount = accounts.find(acc => acc.id === transferToAccountId);
    if (targetAccount) {
      const linkedTransaction = {
        id: linkedTransactionId,
        date,
        description,
        payee,
        notes,
        amount: -amount, // Opposite amount
        color,
        recurrence,
        recurrenceEndDate,
        moveWeekendToFriday,
        linkedTransactionId: newTransactionId,
        linkedAccountId: activeAccountId,
      };
      
      targetAccount.transactions = targetAccount.transactions || [];
      targetAccount.transactions.push(linkedTransaction);
      saveAccounts();
    }
  }

  // Track payee and description in history
  if (payee) payeeHistory = addToHistory(payee, payeeHistory);
  if (description) descriptionHistory = addToHistory(description, descriptionHistory);
  if (amountMagnitude > 0) amountHistory = addToHistory(formatAmountForHistory(amountMagnitude), amountHistory);
  saveEntryHistories();
  recordManualTransactionForNotepad(newTransaction);

  commitTransactions(nextTransactions);
  transactionForm.reset();
  if (transactionTypeInput) {
    transactionTypeInput.value = "expense";
    updateTransactionTypeSelectColor(transactionTypeInput);
  }
  if (colorInput) {
    colorInput.value = DEFAULT_TRANSACTION_COLOR;
  }
  recurrenceInput.value = "one-time";
  updateRecurrenceEndDateFieldVisibility();
  if (weekendMoveToFridayInput) {
    weekendMoveToFridayInput.checked = false;
  }
  dateInput.value = selectedDateKey;
  isTransferInput.checked = false;
  transferAccountLabel.classList.add("hidden");
  updateTransferAccountOptions();
  setDateValidationHint();
  setDescriptionValidationHint();
  setAmountValidationHint();
  setRecurrenceEndDateValidationHint();
  descriptionInput.focus();
});

function loadTransactions() {
  const activeAccount = accounts.find(acc => acc.id === activeAccountId);
  if (!activeAccount) {
    return [];
  }

  try {
    const parsed = activeAccount.transactions || [];
    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .filter((entry) => entry && entry.date && entry.description && Number.isFinite(Number(entry.amount)))
      .map((entry) => ({
        id: entry.id || generateUuid(),
        date: entry.date,
        payee: entry.payee || entry.vendor || '',
        description: entry.description,
        notes: entry.notes || '',
        amount: Number(entry.amount),
        color: normalizeTransactionColor(entry.color),
        recurrence: entry.recurrence || 'one-time',
        moveWeekendToFriday: normalizeMoveWeekendToFriday(entry.moveWeekendToFriday),
        excludedDates: Array.isArray(entry.excludedDates) ? entry.excludedDates : [],
        paidDates: Array.isArray(entry.paidDates) ? entry.paidDates : [],
        recurrenceEndDate: typeof entry.recurrenceEndDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(entry.recurrenceEndDate)
          ? entry.recurrenceEndDate
          : null,
        linkedTransactionId: entry.linkedTransactionId || null,
        linkedAccountId: entry.linkedAccountId || null,
      }))
      .sort((a, b) => a.date.localeCompare(b.date));
  } catch {
    return [];
  }
}

async function loadAccountsFromAPI() {
  try {
    const response = await fetch(`${API_BASE_URL}/accounts`, {
      credentials: 'include'
    });
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`API Error: ${response.status} - ${errorText}`);
    }
    const loadedAccounts = await response.json();
    return loadedAccounts.map((account) => ({
      ...account,
      transactions: (account.transactions || []).filter((txn) => !txn.isRecurringInstance)
    }));
  } catch (error) {
    console.error('Error loading accounts:', error);
    console.error('Failed to connect to API. Check that the server is running and accessible.');
    showToast({ 
      message: `Failed to load accounts: ${error.message}`, 
      type: 'error'
    });
    // null (not an empty list) so a failed load can never be mistaken for "no accounts yet".
    return null;
  }
}

// What the server last confirmed, so each save only sends accounts whose transactions changed.
let accountRevisions = {};
let savedTransactionSnapshots = {};
let savedAccountMeta = '';
let saveRequestChain = Promise.resolve();

function canonicalTransactionsSnapshot(list) {
  return JSON.stringify(
    (list || [])
      .filter((txn) => !txn.isRecurringInstance)
      .map((txn) => ({
        id: txn.id,
        date: txn.date,
        payee: txn.payee || '',
        description: txn.description,
        notes: txn.notes || '',
        amount: Number(txn.amount),
        color: normalizeTransactionColor(txn.color),
        recurrence: txn.recurrence || 'one-time',
        excludedDates: Array.isArray(txn.excludedDates) ? [...txn.excludedDates].sort() : [],
        paidDates: Array.isArray(txn.paidDates) ? [...txn.paidDates].sort() : [],
        recurrenceEndDate: txn.recurrenceEndDate || null,
        moveWeekendToFriday: txn.moveWeekendToFriday === true,
        linkedTransactionId: txn.linkedTransactionId || null,
        linkedAccountId: txn.linkedAccountId || null
      }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  );
}

function getAccountMetaSnapshot() {
  return JSON.stringify(accounts.map((account) => [
    account.id,
    account.name,
    account.color || null,
    account.accountType || "regular",
    account.goalType || null,
    account.goalTarget ?? null,
    account.goalTargetDate || null,
    account.creditLimit ?? null,
    account.statementBalance ?? null,
    account.paymentDueDate || null
  ]));
}

function rememberSavedAccounts() {
  accountRevisions = {};
  savedTransactionSnapshots = {};
  for (const account of accounts) {
    accountRevisions[account.id] = Number.isInteger(account.revision) ? account.revision : 0;
    savedTransactionSnapshots[account.id] = canonicalTransactionsSnapshot(account.transactions);
  }
  savedAccountMeta = getAccountMetaSnapshot();
}

async function reloadAccountsAfterConflict() {
  showToast({
    message: 'Your data was changed in another window or device. The latest version was loaded; your last change here was not saved.',
    type: 'error'
  });

  const latest = await loadAccountsFromAPI();
  if (!latest || !latest.length) {
    return;
  }

  accounts = latest;
  rememberSavedAccounts();
  if (!accounts.find((account) => account.id === activeAccountId)) {
    activeAccountId = accounts[0].id;
  }
  transactions = loadTransactions();
  isDirty = false;
  render();
}

// Resolves to 'saved' when the server has the current data, 'conflict' when another window or
// device changed it (the latest data is reloaded), or 'failed'.
function saveAccountsToAPI() {
  const run = async () => {
    const pendingSnapshots = {};
    const payload = accounts.map((account) => {
      const entry = {
        id: account.id,
        name: account.name,
        color: account.color || null,
        accountType: account.accountType || "regular",
        goalType: account.goalType || null,
        goalTarget: account.goalTarget ?? null,
        goalTargetDate: account.goalTargetDate || null,
        creditLimit: account.creditLimit ?? null,
        statementBalance: account.statementBalance ?? null,
        paymentDueDate: account.paymentDueDate || null
      };
      const snapshot = canonicalTransactionsSnapshot(account.transactions);
      if (savedTransactionSnapshots[account.id] !== snapshot) {
        entry.transactions = (account.transactions || []).filter((txn) => !txn.isRecurringInstance);
        entry.baseRevision = Number.isInteger(accountRevisions[account.id]) ? accountRevisions[account.id] : null;
        pendingSnapshots[account.id] = snapshot;
      }
      return entry;
    });

    const accountMeta = getAccountMetaSnapshot();
    if (!Object.keys(pendingSnapshots).length && accountMeta === savedAccountMeta) {
      return 'saved';
    }

    try {
      const response = await fetch(`${API_BASE_URL}/accounts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        credentials: 'include'
      });

      if (response.status === 409) {
        await reloadAccountsAfterConflict();
        return 'conflict';
      }

      if (!response.ok) {
        throw new Error(`Failed to save accounts (${response.status})`);
      }

      const result = await response.json();
      Object.assign(accountRevisions, result.revisions || {});
      Object.assign(savedTransactionSnapshots, pendingSnapshots);
      savedAccountMeta = accountMeta;
      return 'saved';
    } catch (error) {
      console.error('Error saving accounts:', error);
      return 'failed';
    }
  };

  saveRequestChain = saveRequestChain.then(run, run);
  return saveRequestChain;
}

async function loadActiveAccountIdFromAPI() {
  try {
    const response = await fetch(`${API_BASE_URL}/active-account`, {
      credentials: 'include'
    });
    if (!response.ok) {
      throw new Error('Failed to load active account');
    }
    const data = await response.json();
    return data.activeAccountId;
  } catch (error) {
    console.error('Error loading active account:', error);
    return null;
  }
}

async function saveActiveAccountIdToAPI() {
  try {
    const response = await fetch(`${API_BASE_URL}/active-account`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ activeAccountId }),
      credentials: 'include'
    });
    if (!response.ok) {
      throw new Error('Failed to save active account');
    }
    return await response.json();
  } catch (error) {
    console.error('Error saving active account:', error);
  }
}

// Legacy storage functions for backwards compatibility
function migrateOldTransactions() {
  return [];
}

// Synchronous wrapper functions that update in-memory state
function saveAccounts() {
  // Just mark dirty, actual save happens in persistChanges()
  markDirty();
}

function saveActiveAccountId() {
  // Just mark dirty, actual save happens in persistChanges()
  markDirty();
}

function persistTransactions() {
  // Just mark dirty, actual save happens in persistChanges()
  markDirty();
}

async function loadEntryHistories() {
  try {
    if (!activeAccountId) return;
    const response = await fetch(`${API_BASE_URL}/entry-histories/${activeAccountId}`, {
      credentials: 'include'
    });
    if (!response.ok) throw new Error('Failed to load entry histories');
    const data = await response.json();
    payeeHistory = data.payees || [];
    descriptionHistory = data.descriptions || [];
    amountHistory = data.amounts || [];
  } catch (error) {
    console.error('Error loading entry histories:', error);
    payeeHistory = [];
    descriptionHistory = [];
    amountHistory = [];
  }
}

async function saveEntryHistories() {
  try {
    if (!activeAccountId) return;
    const response = await fetch(`${API_BASE_URL}/entry-histories/${activeAccountId}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ payees: payeeHistory, descriptions: descriptionHistory, amounts: amountHistory }),
      credentials: 'include'
    });
    if (!response.ok) throw new Error('Failed to save entry histories');
  } catch (error) {
    console.error('Error saving entry histories:', error);
  }
}

function addToHistory(value, historyArray, maxItems = HISTORY_MAX_ITEMS) {
  if (!value || !value.trim()) return historyArray;
  const trimmed = value.trim();
  // Remove if already exists, then add to front
  const filtered = historyArray.filter(item => item !== trimmed);
  return [trimmed, ...filtered].slice(0, maxItems);
}

function formatAmountForHistory(value) {
  const amount = Math.abs(Number(value));
  if (!Number.isFinite(amount) || amount <= 0) {
    return '';
  }
  return amount.toFixed(2);
}

function renderSuggestionsForInput(inputElement, historyArray) {
  const dataListId = inputElement.getAttribute('list');
  if (!dataListId) return;
  
  const dataList = document.getElementById(dataListId);
  if (!dataList) return;
  
  const value = inputElement.value.trim().toLowerCase();
  const filtered = historyArray.filter(item => 
    !value || String(item).toLowerCase().includes(value)
  ).slice(0, 10);

  dataList.replaceChildren();
  filtered.forEach((item) => {
    const option = document.createElement('option');
    option.value = String(item);
    dataList.appendChild(option);
  });
}

// Setup input history and suggestions
if (payeeInput) {
  // Create datalist if it doesn't exist
  if (!document.getElementById('payeeSuggestions')) {
    const dataList = document.createElement('datalist');
    dataList.id = 'payeeSuggestions';
    document.body.appendChild(dataList);
    payeeInput.setAttribute('list', 'payeeSuggestions');
  }
  
  payeeInput.addEventListener('input', () => {
    renderSuggestionsForInput(payeeInput, payeeHistory);
  });

  payeeInput.addEventListener('focus', () => {
    renderSuggestionsForInput(payeeInput, payeeHistory);
  });
}

if (descriptionInput) {
  // Create datalist if it doesn't exist
  if (!document.getElementById('descriptionSuggestions')) {
    const dataList = document.createElement('datalist');
    dataList.id = 'descriptionSuggestions';
    document.body.appendChild(dataList);
    descriptionInput.setAttribute('list', 'descriptionSuggestions');
  }
  
  descriptionInput.addEventListener('input', () => {
    renderSuggestionsForInput(descriptionInput, descriptionHistory);
  });

  descriptionInput.addEventListener('focus', () => {
    renderSuggestionsForInput(descriptionInput, descriptionHistory);
  });
}

if (amountInput) {
  if (!document.getElementById('amountSuggestions')) {
    const dataList = document.createElement('datalist');
    dataList.id = 'amountSuggestions';
    document.body.appendChild(dataList);
    amountInput.setAttribute('list', 'amountSuggestions');
  }

  amountInput.addEventListener('input', () => {
    renderSuggestionsForInput(amountInput, amountHistory);
  });

  amountInput.addEventListener('focus', () => {
    renderSuggestionsForInput(amountInput, amountHistory);
  });
}

if (editPayeeInput) {
  if (!document.getElementById('editPayeeSuggestions')) {
    const dataList = document.createElement('datalist');
    dataList.id = 'editPayeeSuggestions';
    document.body.appendChild(dataList);
    editPayeeInput.setAttribute('list', 'editPayeeSuggestions');
  }
  
  editPayeeInput.addEventListener('input', () => {
    renderSuggestionsForInput(editPayeeInput, payeeHistory);
  });

  editPayeeInput.addEventListener('focus', () => {
    renderSuggestionsForInput(editPayeeInput, payeeHistory);
  });
}

if (editDescriptionInput) {
  if (!document.getElementById('editDescriptionSuggestions')) {
    const dataList = document.createElement('datalist');
    dataList.id = 'editDescriptionSuggestions';
    document.body.appendChild(dataList);
    editDescriptionInput.setAttribute('list', 'editDescriptionSuggestions');
  }
  
  editDescriptionInput.addEventListener('input', () => {
    renderSuggestionsForInput(editDescriptionInput, descriptionHistory);
  });

  editDescriptionInput.addEventListener('focus', () => {
    renderSuggestionsForInput(editDescriptionInput, descriptionHistory);
  });
}

if (editAmountInput) {
  if (!document.getElementById('editAmountSuggestions')) {
    const dataList = document.createElement('datalist');
    dataList.id = 'editAmountSuggestions';
    document.body.appendChild(dataList);
    editAmountInput.setAttribute('list', 'editAmountSuggestions');
  }

  editAmountInput.addEventListener('input', () => {
    renderSuggestionsForInput(editAmountInput, amountHistory);
  });

  editAmountInput.addEventListener('focus', () => {
    renderSuggestionsForInput(editAmountInput, amountHistory);
  });
}


// Dirty flag for debounced persistence
let isDirty = false;
let persistTimer = null;
let isPersisting = false;
let hasShownSaveError = false;

function markDirty() {
  isDirty = true;
  if (persistTimer) {
    clearTimeout(persistTimer);
  }
  // Persist changes 500ms after last change
  persistTimer = setTimeout(() => {
    persistChanges();
  }, 500);
}

async function persistChanges() {
  persistTimer = null;
  if (!isDirty) return;
  if (isPersisting) {
    // A save is already running; run again once it finishes.
    persistTimer = setTimeout(persistChanges, 300);
    return;
  }

  isPersisting = true;
  isDirty = false;

  try {
    // Update active account transactions in memory
    const activeAccount = accounts.find(acc => acc.id === activeAccountId);
    if (activeAccount) {
      activeAccount.transactions = transactions;
    }

    const status = await saveAccountsToAPI();
    if (status === 'saved') {
      await saveActiveAccountIdToAPI();
      hasShownSaveError = false;
    } else if (status === 'failed') {
      // Keep the changes and retry shortly. (A conflict reloads the latest data instead.)
      isDirty = true;
      if (!persistTimer) {
        persistTimer = setTimeout(persistChanges, 5000);
      }
      if (!hasShownSaveError) {
        hasShownSaveError = true;
        showToast({ message: 'Could not save your changes. Retrying...', type: 'error' });
      }
    }
  } catch (error) {
    console.error('Error persisting changes:', error);
    isDirty = true;
    if (!persistTimer) {
      persistTimer = setTimeout(persistChanges, 5000);
    }
  } finally {
    isPersisting = false;
  }
}

window.addEventListener('beforeunload', (event) => {
  if (isDirty || isPersisting) {
    event.preventDefault();
    event.returnValue = '';
  }
});

function commitTransactions(nextTransactions) {
  transactions = sortTransactions(nextTransactions);
  persistTransactions();
  render();
}

function toCsv(rows) {
  const header = ["date", "payee", "description", "notes", "amount", "recurrence"];
  const lines = [header.join(",")];
  for (const row of rows) {
    const escapedPayee = (row.payee || "").replace(/"/g, '""');
    const escapedDescription = row.description.replace(/"/g, '""');
    const escapedNotes = (row.notes || "").replace(/"/g, '""');
    const recurrence = row.recurrence || "one-time";
    lines.push(`${row.date},"${escapedPayee}","${escapedDescription}","${escapedNotes}",${row.amount},${recurrence}`);
  }
  return `${lines.join("\n")}\n`;
}

function parseCsv(content) {
  const lines = content
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (!lines.length) {
    return {
      validRows: [],
      invalidRows: 0,
      totalRows: 0,
    };
  }

  const result = [];
  let invalidRows = 0;
  
  // Check if first line is a header and detect format
  const hasHeader = /^date\s*,/i.test(lines[0]);
  const headerLine = hasHeader ? lines[0].toLowerCase() : "";
  
  // Determine column order: check if payee/vendor comes before description
  const payeeBeforeDesc = (headerLine.indexOf("payee") > 0 && headerLine.indexOf("payee") < headerLine.indexOf("description")) ||
                          (headerLine.indexOf("vendor") > 0 && headerLine.indexOf("vendor") < headerLine.indexOf("description"));
  const hasNotesColumn = /notes/i.test(headerLine);
  const hasPayeeColumn = /payee|vendor/i.test(headerLine);
  
  const startIndex = hasHeader ? 1 : 0;
  const totalRows = Math.max(lines.length - startIndex, 0);

  for (let index = startIndex; index < lines.length; index++) {
    const values = splitCsvLine(lines[index]);
    if (values.length < 3) {
      invalidRows++;
      continue;
    }

    let date, description, payee, notes, amount, recurrence;
    
    if (payeeBeforeDesc && hasNotesColumn) {
      // New format: date, payee, description, notes, amount, recurrence
      date = values[0].trim();
      payee = values.length > 1 ? values[1].trim() : "";
      description = values.length > 2 ? values[2].trim() : "";
      notes = values.length > 3 ? values[3].trim() : "";
      amount = Number(values.length > 4 ? values[4] : 0);
      recurrence = values.length > 5 ? values[5].trim() : "one-time";
    } else if (hasNotesColumn && !payeeBeforeDesc) {
      // Format: date, description, payee, notes, amount, recurrence
      date = values[0].trim();
      description = values[1].trim();
      payee = values.length > 2 ? values[2].trim() : "";
      notes = values.length > 3 ? values[3].trim() : "";
      amount = Number(values.length > 4 ? values[4] : 0);
      recurrence = values.length > 5 ? values[5].trim() : "one-time";
    } else if (hasPayeeColumn && !payeeBeforeDesc) {
      // Previous format: date, description, payee, amount, recurrence
      date = values[0].trim();
      description = values[1].trim();
      payee = values.length > 2 ? values[2].trim() : "";
      notes = "";
      amount = Number(values.length > 3 ? values[3] : 0);
      recurrence = values.length > 4 ? values[4].trim() : "one-time";
    } else {
      // Old format: date, description, amount, recurrence (or just date, description, amount)
      date = values[0].trim();
      description = values[1].trim();
      payee = "";
      notes = "";
      amount = Number(values[2]);
      recurrence = values.length > 3 ? values[3].trim() : "one-time";
    }

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !description || !Number.isFinite(amount) || amount === 0) {
      invalidRows++;
      continue;
    }

    result.push({
      id: generateUuid(),
      date,
      description,
      payee,
      notes,
      amount,
      recurrence: recurrence || "one-time",
      moveWeekendToFriday: false,
      excludedDates: [],
      recurrenceEndDate: null,
    });
  }

  return {
    validRows: result,
    invalidRows,
    totalRows,
  };
}

function analyzeImport({ existing, incoming, importMode, invalidRows, totalRows }) {
  const existingKeys = new Set(existing.map(getTransactionDedupKey));
  const seenIncoming = new Set();
  let duplicateRows = 0;
  let newRows = 0;

  for (const row of incoming) {
    const key = getTransactionDedupKey(row);
    if (importMode === "merge") {
      if (existingKeys.has(key) || seenIncoming.has(key)) {
        duplicateRows++;
      } else {
        newRows++;
        seenIncoming.add(key);
      }
      continue;
    }

    if (seenIncoming.has(key)) {
      duplicateRows++;
    } else {
      newRows++;
      seenIncoming.add(key);
    }
  }

  return {
    importMode,
    totalRows,
    validRows: incoming.length,
    invalidRows,
    duplicateRows,
    newRows,
  };
}

function openImportPreview(preview) {
  importPreviewTitle.textContent = `Import Preview (${preview.importMode === "replace" ? "Replace" : "Merge"})`;
  previewRowsRead.textContent = String(preview.totalRows);
  previewValidRows.textContent = String(preview.validRows);
  previewWillImport.textContent = String(preview.newRows);
  previewDuplicates.textContent = String(preview.duplicateRows);
  previewInvalid.textContent = String(preview.invalidRows);

  return openConfirmationModal({
    modal: importPreviewModal,
    cancelButton: previewCancel,
    confirmButton: previewConfirm,
    focusButton: previewConfirm,
  });
}

function openClearAllConfirm() {
  return openConfirmationModal({
    modal: clearAllModal,
    cancelButton: clearAllCancel,
    confirmButton: clearAllConfirm,
    focusButton: clearAllConfirm,
  });
}

function openConfirmationModal({ modal, cancelButton, confirmButton, focusButton }) {
  modal.hidden = false;
  modal.setAttribute("aria-hidden", "false");

  return new Promise((resolve) => {
    const closeModal = (result) => {
      modal.hidden = true;
      modal.setAttribute("aria-hidden", "true");
      modal.removeEventListener("click", onBackdropClick);
      document.removeEventListener("keydown", onKeyDown);
      cancelButton.removeEventListener("click", onCancelClick);
      confirmButton.removeEventListener("click", onConfirmClick);
      resolve(result);
    };

    const onCancelClick = () => closeModal(false);
    const onConfirmClick = () => closeModal(true);
    const onBackdropClick = (event) => {
      if (event.target === modal) {
        closeModal(false);
      }
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        closeModal(false);
      }
    };

    cancelButton.addEventListener("click", onCancelClick);
    confirmButton.addEventListener("click", onConfirmClick);
    modal.addEventListener("click", onBackdropClick);
    document.addEventListener("keydown", onKeyDown);
    focusButton.focus();
  });
}

function buildImportSummaryText({ importMode, preview }) {
  const actionText = importMode === "replace" ? "Replaced with" : "Imported";
  return `${actionText} ${preview.newRows} transaction(s). Skipped ${preview.duplicateRows} duplicate row(s) and ${preview.invalidRows} invalid row(s).`;
}

function resetImportFileInput() {
  importCsvInput.value = "";
}

function showToast({ message, type = "info" }) {
  const toastRoot = getOrCreateToastRoot();
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.setAttribute("role", "status");
  toast.textContent = message;

  toastRoot.appendChild(toast);

  requestAnimationFrame(() => {
    toast.classList.add("toast-visible");
  });

  window.setTimeout(() => {
    toast.classList.remove("toast-visible");
    toast.addEventListener(
      "transitionend",
      () => {
        toast.remove();
      },
      { once: true }
    );
  }, TOAST_DURATION_MS);
}

function getOrCreateToastRoot() {
  let root = document.getElementById("toastRoot");
  if (root) {
    return root;
  }

  root = document.createElement("div");
  root.id = "toastRoot";
  root.className = "toast-root";
  root.setAttribute("aria-live", "polite");
  root.setAttribute("aria-atomic", "true");
  document.body.appendChild(root);
  return root;
}

function splitCsvLine(line) {
  const values = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const char = line[i];

    if (char === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (char === "," && !inQuotes) {
      values.push(current);
      current = "";
      continue;
    }

    current += char;
  }

  values.push(current);
  return values;
}

function mergeTransactions(existing, incoming) {
  const existingKeys = new Set(existing.map(getTransactionDedupKey));
  const merged = [...existing];

  for (const row of incoming) {
    const key = getTransactionDedupKey(row);
    if (existingKeys.has(key)) {
      continue;
    }

    existingKeys.add(key);
    merged.push(row);
  }

  return sortTransactions(merged);
}

function dedupeTransactions(items) {
  const seen = new Set();
  const deduped = [];

  for (const row of items) {
    const key = getTransactionDedupKey(row);
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    deduped.push(row);
  }

  return deduped;
}

function getTransactionDedupKey(transaction) {
  const normalizedDescription = transaction.description.trim().replace(/\s+/g, " ").toLowerCase();
  const cents = Math.round(transaction.amount * 100);
  return `${transaction.date}|${normalizedDescription}|${cents}`;
}

function sortTransactions(items) {
  const sorted = [...items];
  sorted.sort((a, b) => {
    if (a.date !== b.date) {
      return a.date.localeCompare(b.date);
    }
    if (a.description !== b.description) {
      return a.description.localeCompare(b.description);
    }
    return a.amount - b.amount;
  });
  return sorted;
}

function toDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getDaysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function addMonthsClamped(baseDate, monthsToAdd, preferredDay) {
  const source = new Date(baseDate);
  const targetMonthIndex = source.getMonth() + monthsToAdd;
  const targetYear = source.getFullYear() + Math.floor(targetMonthIndex / 12);
  const normalizedMonth = ((targetMonthIndex % 12) + 12) % 12;
  const day = Number.isInteger(preferredDay) ? preferredDay : source.getDate();
  const clampedDay = Math.min(day, getDaysInMonth(targetYear, normalizedMonth));
  return new Date(targetYear, normalizedMonth, clampedDay);
}

function formatCurrency(value) {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  }).format(value);
}

function formatCurrencyCompact(value) {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    notation: "compact",
    maximumFractionDigits: Math.abs(value) >= 1000 ? 1 : 0,
  }).format(value);
}

function getNextRecurrenceDate(dateStr, recurrence, preferredDay = null) {
  const date = new Date(dateStr + 'T00:00:00');
  
  switch (recurrence) {
    case 'daily':
      date.setDate(date.getDate() + 1);
      break;
    case 'weekly':
      date.setDate(date.getDate() + 7);
      break;
    case 'bi-weekly':
      date.setDate(date.getDate() + 14);
      break;
    case 'monthly':
      return toDateKey(addMonthsClamped(date, 1, preferredDay));
    case 'quarterly':
      return toDateKey(addMonthsClamped(date, 3, preferredDay));
    case 'yearly':
      return toDateKey(addMonthsClamped(date, 12, preferredDay));
    default:
      return null;
  }
  
  return toDateKey(date);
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

function getLastOccurrenceBeforeDate(startDate, recurrence, targetDate) {
  if (!startDate || !recurrence || !targetDate || targetDate <= startDate) {
    return null;
  }

  let currentDate = startDate;
  let lastOccurrence = startDate;
  const anchorDay = new Date(`${startDate}T00:00:00`).getDate();

  while (true) {
    const nextDate = getNextRecurrenceDate(currentDate, recurrence, anchorDay);
    if (!nextDate || nextDate >= targetDate) {
      break;
    }

    lastOccurrence = nextDate;
    currentDate = nextDate;
  }

  return lastOccurrence;
}

function expandRecurringTransactions(startDate, endDate) {
  const expanded = [];
  const startKey = toDateKey(startDate);
  const endKey = toDateKey(endDate);
  
  for (const txn of transactions) {
    const shouldMoveWeekendToFriday = normalizeMoveWeekendToFriday(txn.moveWeekendToFriday) && isRecurringRecurrence(txn.recurrence);
    const excludedDates = new Set(txn.excludedDates || []);
    const firstOccurrenceDate = shouldMoveWeekendToFriday ? moveDateToFridayIfWeekend(txn.date) : txn.date;

    // Add the original transaction if it's in range
    if (
      firstOccurrenceDate >= startKey
      && firstOccurrenceDate <= endKey
      && !excludedDates.has(firstOccurrenceDate)
      && !excludedDates.has(txn.date)
    ) {
      expanded.push({
        ...txn,
        date: firstOccurrenceDate,
      });
    }
    
    // If it's recurring, generate instances
    if (txn.recurrence && txn.recurrence !== 'one-time') {
      const recurrenceEndDate = txn.recurrenceEndDate;
      let currentDate = txn.date;
      const anchorDay = new Date(`${txn.date}T00:00:00`).getDate();
      
      // Generate recurring instances
      while (true) {
        const nextDate = getNextRecurrenceDate(currentDate, txn.recurrence, anchorDay);
        if (!nextDate || nextDate > endKey) break;
        
        // Stop if we've reached the recurrence end date
        if (recurrenceEndDate && nextDate > recurrenceEndDate) break;

        const occurrenceDate = shouldMoveWeekendToFriday ? moveDateToFridayIfWeekend(nextDate) : nextDate;
        
        if (
          occurrenceDate >= startKey
          && occurrenceDate <= endKey
          && !excludedDates.has(occurrenceDate)
          && !excludedDates.has(nextDate)
        ) {
          expanded.push({
            ...txn,
            id: `${txn.id}-recur-${nextDate}`,
            date: occurrenceDate,
            isRecurring: true,
            originalId: txn.id,
          });
        }
        
        currentDate = nextDate;
      }
    }
  }
  
  return expanded;
}

function getDailyTotalsMap() {
  // Get the current month's start and end dates for expansion
  const monthStart = new Date(currentMonth.getFullYear(), currentMonth.getMonth(), 1);
  const monthEnd = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + 1, 0);
  
  // Expand one year before and one year after to capture recurring transactions
  const expandStart = new Date(monthStart);
  expandStart.setFullYear(expandStart.getFullYear() - 1);
  const expandEnd = new Date(monthEnd);
  expandEnd.setFullYear(expandEnd.getFullYear() + 1);

  const totals = getDailyTotalsMapForRange(expandStart, expandEnd);
  return totals;
}

function getDailyTotalsMapForRange(startDate, endDate) {
  const totals = new Map();
  const allTransactions = expandRecurringTransactions(startDate, endDate);

  for (const item of allTransactions) {
    totals.set(item.date, (totals.get(item.date) || 0) + item.amount);
  }

  return totals;
}

function getFirstNegativeBalancePointForYear(year, threshold = 0) {
  const yearStart = new Date(year, 0, 1);
  const yearEnd = new Date(year, 11, 31);
  // The warning is forward-looking: a negative day that has already passed
  // (and recovered) should not keep displaying. Start scanning today, or
  // Jan 1 when viewing a future year; a past year never warns. If the
  // balance is still negative today, today is the warning day.
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const scanStart = yearStart > today ? yearStart : today;
  if (scanStart > yearEnd) {
    return null;
  }
  const scanStartKey = toDateKey(scanStart);
  const yearTotals = getDailyTotalsMapForRange(scanStart, yearEnd);
  let runningBalance = getBalanceBefore(scanStartKey);

  for (let day = new Date(scanStart); day <= yearEnd; day.setDate(day.getDate() + 1)) {
    const dateKey = toDateKey(day);
    runningBalance += yearTotals.get(dateKey) || 0;

    if (runningBalance < threshold) {
      return {
        dateKey,
        dayLabel: day.toLocaleDateString(undefined, { month: "long", day: "numeric" }),
      };
    }
  }

  return null;
}

// Lowest projected end-of-day balance from today through the next `days`
// days. When it is positive, that amount is what could be spent today
// without the projected balance dropping below zero in that window.
function getLowestBalanceAhead(days = 60) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const end = new Date(today);
  end.setDate(end.getDate() + days);
  const totals = getDailyTotalsMapForRange(today, end);
  let runningBalance = getBalanceBefore(toDateKey(today));
  let lowest = null;

  for (let day = new Date(today); day <= end; day.setDate(day.getDate() + 1)) {
    const dateKey = toDateKey(day);
    runningBalance += totals.get(dateKey) || 0;
    if (!lowest || runningBalance < lowest.balance) {
      lowest = {
        dateKey,
        balance: runningBalance,
        dayLabel: day.toLocaleDateString(undefined, { month: "short", day: "numeric" }),
      };
    }
  }

  return lowest;
}

function getBalanceBefore(dateKey) {
  // Expand transactions from way before to the target date
  const targetDate = new Date(dateKey + 'T00:00:00');
  const expandStart = new Date(targetDate);
  expandStart.setFullYear(expandStart.getFullYear() - 10);
  
  const allTransactions = expandRecurringTransactions(expandStart, targetDate);
  
  return allTransactions
    .filter((item) => item.date < dateKey)
    .reduce((sum, item) => sum + item.amount, 0);
}

// One "Label  $amount" line for a calendar cell; the label is hidden visually on narrow screens.
function createAmountLine(className, label, amount) {
  const line = document.createElement("div");
  line.className = className;
  line.title = label;
  if (amount > 0) line.classList.add("positive");
  if (amount < 0) line.classList.add("negative");

  const labelEl = document.createElement("span");
  labelEl.className = "amount-label";
  labelEl.textContent = label;

  const valueEl = document.createElement("span");
  valueEl.className = "amount-value";

  // Very narrow cells (phones) show the compact form; CSS picks whichever fits.
  const fullEl = document.createElement("span");
  fullEl.className = "amount-full";
  fullEl.textContent = formatCurrency(amount);
  const compactEl = document.createElement("span");
  compactEl.className = "amount-compact";
  compactEl.textContent = formatCurrencyCompact(amount);
  valueEl.append(fullEl, compactEl);

  line.append(labelEl, valueEl);
  return line;
}

function renderCalendar() {
  const year = currentMonth.getFullYear();
  const month = currentMonth.getMonth();
  
  // Sync selectors with current month
  yearSelect.value = year;
  monthSelect.value = month;

  const firstOfMonth = new Date(year, month, 1);
  const lastOfMonth = new Date(year, month + 1, 0);
  const startOffset = firstOfMonth.getDay();
  const totalDays = lastOfMonth.getDate();

  const gridStart = new Date(year, month, 1 - startOffset);
  const dailyTotals = getDailyTotalsMap();
  const todayKey = toDateKey(new Date());
  const gridEnd = new Date(gridStart);
  gridEnd.setDate(gridEnd.getDate() + 41);
  const overdueBillDates = new Set(
    expandRecurringTransactions(gridStart, gridEnd)
      .filter((item) => isOverdueBill(item, todayKey))
      .map((item) => item.date)
  );

  calendarGrid.innerHTML = "";

  const firstDayKey = toDateKey(firstOfMonth);
  let runningBalance = getBalanceBefore(firstDayKey);
  const startingBalance = runningBalance;
  let monthChange = 0;

  for (let cell = 0; cell < 42; cell++) {
    const date = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate() + cell);
    const dateKey = toDateKey(date);
    const isOddDayNumber = date.getDate() % 2 === 1;
    const isCurrentMonth = date.getMonth() === month;
    const isWeekend = date.getDay() === 0 || date.getDay() === 6;
    const dayAmount = dailyTotals.get(dateKey) || 0;

    if (isCurrentMonth) {
      monthChange += dayAmount;
      runningBalance += dayAmount;
    }

    const day = document.createElement("article");
    day.className = `day${isCurrentMonth ? "" : " other-month"}`;
    day.classList.add(isOddDayNumber ? "odd-day" : "even-day");

    if (isCurrentMonth && isWeekend) {
      day.classList.add("weekend-day");
    }

    if (isCurrentMonth) {
      day.classList.add("clickable-day");
      if (dateKey === selectedDateKey) {
        day.classList.add("selected-day");
      }
      if (dateKey === todayKey) {
        day.classList.add("today");
      }
      day.tabIndex = 0;
      day.setAttribute("role", "button");
      day.setAttribute("aria-label", `Add transaction for ${dateKey}`);
      day.addEventListener("click", () => {
        selectCalendarDate(dateKey);
      });
      day.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          selectCalendarDate(dateKey);
        }
      });
    }

    const dayNum = document.createElement("div");
    dayNum.className = "day-number";
    dayNum.textContent = String(date.getDate());
    if (overdueBillDates.has(dateKey)) {
      day.classList.add("has-overdue-bill");
      const badge = document.createElement("span");
      badge.className = "overdue-bill-badge";
      badge.textContent = "!";
      badge.title = "Overdue unpaid bill";
      dayNum.appendChild(badge);
    }

    const dayBalance = isCurrentMonth ? runningBalance : getBalanceBefore(dateKey) + dayAmount;

    const dailyTotal = createAmountLine("daily-total", "Day", dayAmount);
    const balanceTotal = createAmountLine("balance-total", "Balance", dayBalance);

    const overdrawnThreshold = (() => {
      const active = accounts.find((acc) => acc.id === activeAccountId);
      return isCreditAccount(active) ? -Number(active.creditLimit) : 0;
    })();
    if (dayBalance < overdrawnThreshold) {
      day.classList.add("is-overdrawn");
    }

    day.append(dayNum, dailyTotal, balanceTotal);
    calendarGrid.appendChild(day);
  }

  startingBalanceDisplay.textContent = formatCurrency(startingBalance);
  monthChangeDisplay.textContent = formatCurrency(monthChange);
  if (currentAccountDisplay) {
    const activeAccount = accounts.find((acc) => acc.id === activeAccountId) || accounts[0];
    if (activeAccount && isCreditAccount(activeAccount)) {
      const status = getCreditStatus(activeAccount);
      const nameEl = document.createElement("span");
      nameEl.textContent = activeAccount.name;
      const progressEl = document.createElement("span");
      progressEl.className = "current-account-goal-progress";
      progressEl.textContent = `${formatCurrency(status.owed)} owed · ${formatCurrency(status.available)} available · ${Math.round(status.utilization)}% used${status.asOfLabel ? ` ${status.asOfLabel}` : ''}`;
      const children = [createCreditIcon(activeAccount, status), nameEl, progressEl];
      const dueText = formatCreditDueText(activeAccount);
      if (dueText) {
        const dueEl = document.createElement("span");
        dueEl.className = `current-account-credit-due${isCreditPaymentOverdue(activeAccount) ? ' overdue' : ''}`;
        dueEl.textContent = dueText;
        children.push(dueEl);
      }
      const billsText = formatBillsSummaryText(getBillsSummary());
      if (billsText) {
        const billsEl = document.createElement("span");
        billsEl.className = "current-account-bills";
        billsEl.textContent = billsText;
        children.push(billsEl);
      }
      currentAccountDisplay.replaceChildren(...children);
    } else if (activeAccount && isGoalAccount(activeAccount)) {
      const progress = getGoalProgress(activeAccount);
      const nameEl = document.createElement("span");
      nameEl.textContent = activeAccount.name;
      const progressEl = document.createElement("span");
      progressEl.className = "current-account-goal-progress";
      progressEl.textContent = `${formatCurrency(progress.saved)} of ${formatCurrency(progress.target)} · ${Math.round(progress.percent)}%${progress.asOfLabel ? ` ${progress.asOfLabel}` : ''}`;
      const planEl = document.createElement("span");
      planEl.className = "current-account-goal-plan";
      planEl.textContent = formatGoalPlanText(getGoalPlan(activeAccount));
      const autoBtn = document.createElement("button");
      autoBtn.type = "button";
      autoBtn.className = "goal-auto-transfer-btn";
      autoBtn.textContent = "Auto-transfer";
      autoBtn.title = "Set up a recurring transfer into this goal";
      autoBtn.onclick = () => openGoalAutoTransferModal(activeAccount);
      const children = [createGoalIcon(activeAccount, progress), nameEl, progressEl, autoBtn, planEl];
      const billsText = formatBillsSummaryText(getBillsSummary());
      if (billsText) {
        const billsEl = document.createElement("span");
        billsEl.className = "current-account-bills";
        billsEl.textContent = billsText;
        children.push(billsEl);
      }
      currentAccountDisplay.replaceChildren(...children);
    } else {
      const nameEl = document.createElement("span");
      nameEl.textContent = activeAccount ? activeAccount.name : "No account selected";
      const children = [nameEl];
      const billsText = activeAccount ? formatBillsSummaryText(getBillsSummary()) : "";
      if (billsText) {
        const billsEl = document.createElement("span");
        billsEl.className = "current-account-bills";
        billsEl.textContent = billsText;
        children.push(billsEl);
      }
      currentAccountDisplay.replaceChildren(...children);
    }
    updateCurrentAccountFieldColor(activeAccount);
  }
  const endOfMonthBalance = startingBalance + monthChange;
  endBalanceDisplay.textContent = formatCurrency(endOfMonthBalance);
  const endOfYearBalance = getBalanceBefore(`${year + 1}-01-01`);
  endOfYearBalanceDisplay.textContent = formatCurrency(endOfYearBalance);
  const statsAccount = accounts.find((acc) => acc.id === activeAccountId) || accounts[0];
  const statsIsCredit = isCreditAccount(statsAccount);
  // On a credit card, negative is normal: the warning becomes the first
  // projected day the balance drops below the credit limit.
  const firstNegativePoint = getFirstNegativeBalancePointForYear(
    year, statsIsCredit ? -Number(statsAccount.creditLimit) : 0);
  if (negativeWarningLabel) {
    negativeWarningLabel.textContent = statsIsCredit ? "Over-limit Warning" : "Negative Balance Warning";
  }

  if (firstNegativeBalanceDisplay) {
    firstNegativeBalanceDisplay.textContent = firstNegativePoint
      ? firstNegativePoint.dayLabel
      : "None";
    firstNegativeBalanceDisplay.className = firstNegativePoint ? "negative" : "";
  }

  if (firstNegativeBalanceBtn) {
    if (firstNegativePoint) {
      firstNegativeBalanceBtn.dataset.targetDate = firstNegativePoint.dateKey;
      firstNegativeBalanceBtn.classList.remove("is-disabled");
      firstNegativeBalanceBtn.removeAttribute("aria-disabled");
      firstNegativeBalanceBtn.title = statsIsCredit
        ? `Projected to go over the ${formatCurrency(statsAccount.creditLimit)} limit on ${firstNegativePoint.dateKey}. Go to that day`
        : `Go to ${firstNegativePoint.dateKey}`;
    } else {
      delete firstNegativeBalanceBtn.dataset.targetDate;
      firstNegativeBalanceBtn.classList.add("is-disabled");
      firstNegativeBalanceBtn.setAttribute("aria-disabled", "true");
      firstNegativeBalanceBtn.title = statsIsCredit
        ? `No projected over-limit day found in ${year}`
        : `No negative balance day found in ${year}`;
    }
  }

  const lowestAhead = getLowestBalanceAhead(60);
  if (lowestAheadLabel) {
    lowestAheadLabel.textContent = statsIsCredit ? "Available Credit (60 days)" : "Safe to Spend (60 days)";
  }
  if (lowestAheadDisplay && lowestAhead) {
    if (statsIsCredit) {
      // Headroom left at the lowest projected point in the window.
      const availableAhead = Number(statsAccount.creditLimit) + lowestAhead.balance;
      lowestAheadDisplay.textContent = `${formatCurrency(availableAhead)} · ${lowestAhead.dayLabel}`;
      lowestAheadDisplay.className = availableAhead < 0 ? "negative" : "positive";
      if (lowestAheadBtn) {
        lowestAheadBtn.dataset.targetDate = lowestAhead.dateKey;
        lowestAheadBtn.title = availableAhead >= 0
          ? `Available credit at the lowest projected point in the next 60 days: ${formatCurrency(availableAhead)} on ${lowestAhead.dateKey} (${formatCurrency(Math.max(0, -lowestAhead.balance))} owed of the ${formatCurrency(statsAccount.creditLimit)} limit). Click to go to that day.`
          : `Projected to be ${formatCurrency(-availableAhead)} over the ${formatCurrency(statsAccount.creditLimit)} limit on ${lowestAhead.dateKey}. Click to go to that day.`;
      }
    } else {
      // Regular accounts reserve upcoming card statement payments that are
      // not already scheduled, so Safe to Spend does not promise money a
      // card payment is about to take. Goal accounts are unchanged.
      const reserve = isGoalAccount(statsAccount) ? { total: 0, items: [] } : getCardPaymentReserve(60);
      const safeToSpend = lowestAhead.balance - reserve.total;
      lowestAheadDisplay.textContent = `${formatCurrency(safeToSpend)} · ${lowestAhead.dayLabel}`;
      lowestAheadDisplay.className = safeToSpend < 0 ? "negative" : "positive";
      if (lowestAheadBtn) {
        lowestAheadBtn.dataset.targetDate = lowestAhead.dateKey;
        const reserveNote = reserve.total > 0
          ? ` Reserves ${reserve.items.map((item) => `${formatCurrency(item.amount)} for ${item.account.name} due ${item.dueKey}`).join(", ")} (not yet scheduled as a transfer).`
          : "";
        lowestAheadBtn.title = (safeToSpend >= 0
          ? `Lowest projected balance in the next 60 days: ${formatCurrency(lowestAhead.balance)} on ${lowestAhead.dateKey}. Spending up to ${formatCurrency(safeToSpend)} today keeps the projection at or above zero. Click to go to that day.`
          : `Projected balance drops to ${formatCurrency(lowestAhead.balance)} on ${lowestAhead.dateKey}, so there is no safe-to-spend cushion in the next 60 days. Click to go to that day.`) + reserveNote;
      }
    }
  }

  monthChangeDisplay.className = monthChange === 0 ? "" : monthChange > 0 ? "positive" : "negative";
  endBalanceDisplay.className = endOfMonthBalance === 0 ? "" : endOfMonthBalance > 0 ? "positive" : "negative";
  endOfYearBalanceDisplay.className = endOfYearBalance === 0 ? "" : endOfYearBalance > 0 ? "positive" : "negative";
}

if (firstNegativeBalanceBtn) {
  firstNegativeBalanceBtn.addEventListener("click", () => {
    const targetDate = firstNegativeBalanceBtn.dataset.targetDate;
    if (!targetDate) {
      return;
    }

    const [targetYear, targetMonth] = targetDate.split("-").map(Number);
    currentMonth = new Date(targetYear, targetMonth - 1, 1);
    selectCalendarDate(targetDate);
  });
}

if (lowestAheadBtn) {
  lowestAheadBtn.addEventListener("click", () => {
    const targetDate = lowestAheadBtn.dataset.targetDate;
    if (!targetDate) {
      return;
    }

    const [targetYear, targetMonth] = targetDate.split("-").map(Number);
    currentMonth = new Date(targetYear, targetMonth - 1, 1);
    selectCalendarDate(targetDate);
  });
}

function renderTransactions() {
  transactionList.innerHTML = "";
  const normalizedSearchTerm = (transactionSearchInput?.value || "").trim().toLowerCase();
  const isSearchingWholeCalendar = Boolean(normalizedSearchTerm);

  if (isSearchingWholeCalendar) {
    transactionListTitle.textContent = "Transactions - Search Results";
  } else if (selectedDateKey) {
    transactionListTitle.textContent = `Transactions - ${selectedDateKey}`;
  } else {
    transactionListTitle.textContent = "Transactions";
  }

  const sourceItems = isSearchingWholeCalendar
    ? getAllCalendarTransactionsForSearch()
    : getTransactionsForDateKey(selectedDateKey);

  const visibleItems = isSearchingWholeCalendar
    ? sourceItems.filter((item) => matchesTransactionSearch(item, normalizedSearchTerm))
    : sourceItems;

  if (transactionSearchCount) {
    if (isSearchingWholeCalendar) {
      const matchLabel = visibleItems.length === 1 ? "match" : "matches";
      transactionSearchCount.textContent = `${visibleItems.length} ${matchLabel}`;
      transactionSearchCount.classList.remove("hidden");
    } else {
      transactionSearchCount.textContent = "";
      transactionSearchCount.classList.add("hidden");
    }
  }

  if (!sourceItems.length) {
    const empty = document.createElement("li");
    empty.className = "empty-state";
    fillEmptyState(
      empty,
      isSearchingWholeCalendar
        ? "No transactions available to search."
        : selectedDateKey
          ? `No transactions for ${selectedDateKey}.`
          : "No transactions for this month yet.",
      isSearchingWholeCalendar ? "" : "Use Add Transaction above to record your first one for this day."
    );
    transactionList.appendChild(empty);
    return;
  }

  if (!visibleItems.length) {
    const empty = document.createElement("li");
    empty.className = "empty-state";
    fillEmptyState(empty, `No transactions match "${transactionSearchInput?.value.trim() || ""}".`, "Try a different date, merchant, description or amount.");
    transactionList.appendChild(empty);
    return;
  }

  for (const item of visibleItems) {
    const row = document.createElement("li");

    const date = document.createElement("span");
    date.textContent = item.date;

    const payee = document.createElement("span");
    payee.textContent = item.payee || "—";
    payee.className = "payee";

    const recurrence = document.createElement("span");
    recurrence.textContent = item.recurrence && item.recurrence !== 'one-time' ? item.recurrence : "—";
    recurrence.className = "recurrence";

    const description = document.createElement("span");
    description.textContent = item.description + (item.isRecurring ? " (recurring)" : "");
    
    // Add linked indicator if transaction is linked to another account
    if (item.linkedTransactionId && item.linkedAccountId) {
      const linkedIndicator = document.createElement("span");
      linkedIndicator.className = "linked-indicator";
      linkedIndicator.append(FiCalUI.icon("link"), getAccountNameById(item.linkedAccountId));
      linkedIndicator.title = `Linked to ${getAccountNameById(item.linkedAccountId)}`;
      description.appendChild(linkedIndicator);
    }

    const notes = document.createElement("span");
    notes.textContent = item.notes || "—";
    notes.className = "notes";

    const amount = document.createElement("strong");
    amount.textContent = formatCurrency(item.amount);
    amount.className = item.amount >= 0 ? "positive" : "negative";

    // Paid checkoff state for this occurrence.
    const paid = isPaidOccurrence(item);
    const overdue = isOverdueBill(item);
    if (paid) row.classList.add("is-paid");
    if (overdue) row.classList.add("is-overdue");
    if (paid || overdue) {
      const badge = document.createElement("span");
      badge.className = paid ? "paid-badge" : "overdue-badge";
      if (paid) badge.append(FiCalUI.icon("check"), document.createTextNode(item.amount < 0 ? "Paid" : "Received"));
      else badge.textContent = "Overdue";
      description.appendChild(badge);
    }

    // Get the ID to use for operations
    const idToUse = resolveBaseTransactionId(item.originalId || item.id);

    const paidButton = document.createElement("button");
    paidButton.type = "button";
    paidButton.className = paid ? "paid-btn is-paid" : "paid-btn";
    paidButton.textContent = paid ? "Paid" : (item.amount < 0 ? "Mark paid" : "Mark received");
    paidButton.title = paid ? "Click to mark unpaid" : "Click to mark this occurrence paid";
    paidButton.setAttribute("aria-pressed", String(paid));
    paidButton.addEventListener("click", () => {
      const baseTxn = transactions.find((tx) => tx.id === idToUse);
      if (!baseTxn) return;
      const nowPaid = togglePaidDate(baseTxn, item.date);
      // Keep the other side of a transfer in sync.
      if (baseTxn.linkedTransactionId && baseTxn.linkedAccountId) {
        const linkedAccount = accounts.find((acc) => acc.id === baseTxn.linkedAccountId);
        const linkedTxn = linkedAccount?.transactions?.find((tx) => tx.id === baseTxn.linkedTransactionId);
        if (linkedTxn) {
          if (!Array.isArray(linkedTxn.paidDates)) linkedTxn.paidDates = [];
          const has = linkedTxn.paidDates.includes(item.date);
          if (nowPaid && !has) linkedTxn.paidDates.push(item.date);
          if (!nowPaid && has) linkedTxn.paidDates = linkedTxn.paidDates.filter((d) => d !== item.date);
          linkedTxn.paidDates.sort();
        }
      }
      commitTransactions([...transactions]);
    });

    // Edit button (only for non-recurring instances)
    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.className = "edit-btn";
    editButton.textContent = "Edit";
    editButton.addEventListener("click", () => {
      openEditTransactionModal(idToUse, item);
    });

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "remove-btn";
    removeButton.textContent = "Remove";
    removeButton.addEventListener("click", () => {
      const txnToDelete = transactions.find(tx => tx.id === idToUse);
      
      if (!txnToDelete) return;
      
      // Handle recurring transaction deletion - check the displayed item, not the original
      if (item.isRecurring && item.originalId) {
        // This is a recurring instance - show modal with options
        // Pass the item which has the date of this specific occurrence
        openDeleteRecurringModal(item);
      } else {
        // Normal transaction or original recurring transaction - delete it
        if (txnToDelete.linkedTransactionId && txnToDelete.linkedAccountId) {
          deleteLinkedTransaction(txnToDelete.linkedTransactionId, txnToDelete.linkedAccountId);
        }
        
        const remainingTransactions = transactions.filter((tx) => tx.id !== idToUse);
        commitTransactions(remainingTransactions);
      }
    });

    row.append(date, payee, recurrence, description, notes, amount, paidButton, editButton, removeButton);
    transactionList.appendChild(row);
  }
}

function renderMonthPanels() {
  monthPanels.forEach((panel) => {
    renderMonthPanel(panel, Number.parseInt(panel.dataset.monthOffset, 10) || 0);
  });
}

function renderMonthPanelSummary(list, items) {
  let summary = list.previousElementSibling;
  if (!summary || !summary.classList.contains("month-panel-summary")) {
    summary = document.createElement("div");
    summary.className = "month-panel-summary";
    list.before(summary);
  }

  const income = items.reduce((sum, item) => (item.amount > 0 ? sum + item.amount : sum), 0);
  const expenses = items.reduce((sum, item) => (item.amount < 0 ? sum - item.amount : sum), 0);
  const net = income - expenses;

  const cells = [
    ["Income", formatCurrency(income), "positive"],
    ["Expenses", formatCurrency(expenses), "negative"],
    ["Net", formatCurrency(net), net < 0 ? "negative" : net > 0 ? "positive" : ""]
  ];

  summary.replaceChildren(...cells.map(([label, value, tone]) => {
    const cell = document.createElement("div");
    cell.className = "month-panel-total";
    const labelEl = document.createElement("span");
    labelEl.textContent = label;
    const valueEl = document.createElement("strong");
    valueEl.textContent = value;
    if (tone) {
      valueEl.className = tone;
    }
    cell.append(labelEl, valueEl);
    return cell;
  }));
}

function renderMonthPanel(panel, monthOffset) {
  const list = panel.querySelector(".month-transaction-list");
  if (!list) {
    return;
  }

  const monthStart = new Date(currentMonth.getFullYear(), currentMonth.getMonth() + monthOffset, 1);
  const monthEnd = new Date(monthStart.getFullYear(), monthStart.getMonth() + 1, 0);
  const monthName = monthStart.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const title = panel.querySelector(".month-panel-title");
  if (title) {
    title.textContent = `${monthName} Transactions`;
  }

  const startKey = toDateKey(monthStart);
  const endKey = toDateKey(monthEnd);

  const visibleItems = expandRecurringTransactions(monthStart, monthEnd)
    .filter((item) => item.date >= startKey && item.date <= endKey)
    .sort((a, b) => a.date.localeCompare(b.date) || a.description.localeCompare(b.description));

  list.innerHTML = "";
  renderMonthPanelSummary(list, visibleItems);

  if (!visibleItems.length) {
    const empty = document.createElement("li");
    empty.className = "month-transaction-empty";
    fillEmptyState(empty, "No transactions for this month.");
    list.appendChild(empty);
    return;
  }

  visibleItems.forEach((item) => {
    const row = document.createElement("li");
    row.className = "current-month-transaction";
    row.tabIndex = 0;
    row.title = `Jump to ${item.date}`;

    const date = document.createElement("span");
    date.className = "month-transaction-date";
    date.textContent = item.date.slice(5);

    const description = document.createElement("span");
    description.className = "month-transaction-description";
    description.textContent = item.description || "Transaction";

    const amount = document.createElement("strong");
    amount.className = item.amount >= 0 ? "positive" : "negative";
    amount.textContent = formatCurrency(item.amount);

    row.append(date, description, amount);
    row.addEventListener("click", () => navigateToTransactionDate(item.date));
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        navigateToTransactionDate(item.date);
      }
    });

    list.appendChild(row);
  });
}

function matchesTransactionSearch(item, searchTerm) {
  if (!searchTerm) {
    return true;
  }

  const amountValue = Number(item.amount || 0);
  const searchParts = [
    item.date,
    item.payee,
    item.description,
    item.notes,
    item.recurrence,
    String(amountValue),
    String(Math.abs(amountValue)),
    formatCurrency(amountValue),
    formatCurrency(Math.abs(amountValue)),
  ];

  const normalizedText = searchParts
    .filter(Boolean)
    .join(" ")
    .toLowerCase();

  return normalizedText.includes(searchTerm);
}

function toRgbaFromHex(color, alpha) {
  if (typeof color !== "string") {
    return null;
  }

  const match = color.trim().match(/^#([0-9a-fA-F]{6})$/);
  if (!match) {
    return null;
  }

  const hex = match[1];
  const red = Number.parseInt(hex.slice(0, 2), 16);
  const green = Number.parseInt(hex.slice(2, 4), 16);
  const blue = Number.parseInt(hex.slice(4, 6), 16);

  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function updateCurrentAccountFieldColor(activeAccount) {
  const currentAccountField = currentAccountDisplay?.closest(".current-account-inline");
  if (!currentAccountField) {
    return;
  }

  currentAccountField.classList.remove("has-account-color");
  currentAccountField.style.removeProperty("--account-color");
  currentAccountField.style.removeProperty("--account-color-soft");

  if (!activeAccount?.color) {
    return;
  }

  currentAccountField.classList.add("has-account-color");
  currentAccountField.style.setProperty("--account-color", activeAccount.color);
  currentAccountField.style.setProperty(
    "--account-color-soft",
    toRgbaFromHex(activeAccount.color, 0.18) || "var(--accent-soft)"
  );
}

function render() {
  renderCalendar();
  renderTransactions();
  renderMonthPanels();
  renderSelectedDayTransactionsNotepad();
  renderAccounts();
}

// The goal type's icon in a circle that fills from the bottom as the
// balance approaches the target (a piggy bank filling up, and so on).
function createGoalIcon(account, progress) {
  const info = goalTypeInfo(account.goalType);
  const wrap = document.createElement('div');
  wrap.className = 'goal-icon-wrap';
  wrap.title = `${info.label} goal: ${formatCurrency(progress.saved)} of ${formatCurrency(progress.target)} (${Math.round(progress.percent)}%)${progress.asOfLabel ? ` ${progress.asOfLabel}` : ''}`;

  // The icon itself fills with green: an outline copy with a solid green
  // copy clipped to the fill level, so at 25% only the bottom quarter of
  // the piggy bank (or plane, car, ...) is green, at 75% three quarters,
  // and so on. No liquid level or horizontal line behind it.
  const stack = document.createElement('span');
  stack.className = 'goal-icon-stack';
  stack.appendChild(FiCalUI.icon(info.icon, 'goal-icon goal-icon-outline'));
  const filledIcon = FiCalUI.icon(info.icon, 'goal-icon goal-icon-filled');
  filledIcon.style.clipPath = `inset(${100 - progress.fillPercent}% 0 0 0)`;
  stack.appendChild(filledIcon);
  wrap.appendChild(stack);
  return wrap;
}

// The credit-card icon in a circle, filling from the bottom as utilization
// rises: green under 30% used, amber 30-80%, red over 80%.
function createCreditIcon(account, status) {
  const wrap = document.createElement('div');
  wrap.className = `goal-icon-wrap credit-icon-wrap credit-level-${status.level}`;
  wrap.title = `Credit card: ${formatCurrency(status.owed)} owed of ${formatCurrency(status.limit)} limit (${Math.round(status.utilization)}% used), ${formatCurrency(status.available)} available${status.asOfLabel ? ` ${status.asOfLabel}` : ''}`;
  const stack = document.createElement('span');
  stack.className = 'goal-icon-stack';
  stack.appendChild(FiCalUI.icon('credit-card', 'goal-icon goal-icon-outline'));
  const filledIcon = FiCalUI.icon('credit-card', 'goal-icon goal-icon-filled credit-icon-filled');
  filledIcon.style.clipPath = `inset(${100 - status.fillPercent}% 0 0 0)`;
  stack.appendChild(filledIcon);
  wrap.appendChild(stack);
  return wrap;
}

function renderAccounts() {
  if (!accountsList) return;

  accountsList.innerHTML = '';

  accounts.forEach((account, index) => {
    const li = document.createElement('li');
    li.className = 'account-item';
    li.style.removeProperty('--account-color');
    li.style.removeProperty('--account-color-soft');
    li.style.removeProperty('--account-color-soft-strong');

    if (account.color) {
      li.classList.add('has-account-color');
      li.style.setProperty('--account-color', account.color);
      li.style.setProperty('--account-color-soft', toRgbaFromHex(account.color, 0.14) || 'var(--accent-soft)');
      li.style.setProperty('--account-color-soft-strong', toRgbaFromHex(account.color, 0.24) || 'var(--accent-soft)');
    }

    if (account.id === activeAccountId) {
      li.classList.add('active');
    }

    const goal = isGoalAccount(account);
    const credit = isCreditAccount(account);
    const progress = goal ? getGoalProgress(account) : null;
    const creditStatus = credit ? getCreditStatus(account) : null;
    if (goal) {
      li.classList.add('goal-account');
      if (progress.percent >= 100) li.classList.add('goal-complete');
      li.appendChild(createGoalIcon(account, progress));
    } else if (credit) {
      li.classList.add('credit-account');
      li.appendChild(createCreditIcon(account, creditStatus));
    } else if (account.color) {
      const colorIndicator = document.createElement('div');
      colorIndicator.className = 'account-color-indicator';
      colorIndicator.style.backgroundColor = account.color;
      li.appendChild(colorIndicator);
    }

    const mainSpan = document.createElement('span');
    mainSpan.className = 'account-main';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'account-name';
    nameSpan.textContent = account.name;
    mainSpan.appendChild(nameSpan);

    if (!goal && !credit) {
      const balanceAccount = account.id === activeAccountId
        ? { ...account, transactions }
        : account;
      const balanceToday = getAccountBalance(balanceAccount, toDateKey(new Date()));
      const balanceText = document.createElement('span');
      balanceText.className = `account-balance-text${balanceToday < 0 ? ' negative' : ''}`;
      balanceText.textContent = formatCurrency(balanceToday);
      balanceText.title = `Balance today: ${formatCurrency(balanceToday)}`;
      mainSpan.appendChild(balanceText);
    }

    if (credit) {
      const progressText = document.createElement('span');
      progressText.className = 'goal-progress-text credit-progress-text';
      progressText.textContent = `${formatCurrencyCompact(creditStatus.owed)} owed of ${formatCurrencyCompact(creditStatus.limit)} · ${Math.round(creditStatus.utilization)}% used${creditStatus.asOfLabel ? ` ${creditStatus.asOfLabel}` : ''}`;
      progressText.title = `${formatCurrency(creditStatus.owed)} owed of ${formatCurrency(creditStatus.limit)} limit${creditStatus.asOfLabel ? ` ${creditStatus.asOfLabel}` : ''}`;
      mainSpan.appendChild(progressText);

      const availableText = document.createElement('span');
      availableText.className = `credit-available-text${creditStatus.available < 0 ? ' negative' : ''}`;
      const dueText = formatCreditDueText(account);
      availableText.textContent = `${formatCurrencyCompact(creditStatus.available)} available${dueText ? ` · ${dueText}` : ''}`;
      availableText.title = `${formatCurrency(creditStatus.available)} available credit${dueText ? ` · ${dueText}` : ''}`;
      if (isCreditPaymentOverdue(account)) availableText.classList.add('overdue');
      mainSpan.appendChild(availableText);

      const track = document.createElement('span');
      track.className = 'goal-track';
      const fillBar = document.createElement('span');
      fillBar.className = `goal-fill credit-fill credit-level-${creditStatus.level}`;
      fillBar.style.width = `${creditStatus.fillPercent}%`;
      track.appendChild(fillBar);
      mainSpan.appendChild(track);
    }

    if (goal) {
      const progressText = document.createElement('span');
      progressText.className = 'goal-progress-text';
      progressText.textContent = progress.percent >= 100
        ? `${formatCurrencyCompact(progress.saved)} of ${formatCurrencyCompact(progress.target)} · Goal reached`
        : `${formatCurrencyCompact(progress.saved)} of ${formatCurrencyCompact(progress.target)} · ${Math.round(progress.percent)}%${progress.asOfLabel ? ` ${progress.asOfLabel}` : ''}`;
      progressText.title = `${formatCurrency(progress.saved)} of ${formatCurrency(progress.target)}${progress.asOfLabel ? ` ${progress.asOfLabel}` : ''}`;
      mainSpan.appendChild(progressText);

      const track = document.createElement('span');
      track.className = 'goal-track';
      const fillBar = document.createElement('span');
      fillBar.className = 'goal-fill';
      fillBar.style.width = `${progress.fillPercent}%`;
      track.appendChild(fillBar);
      mainSpan.appendChild(track);
    }

    const renameBtn = document.createElement('button');
    renameBtn.className = 'rename-account-btn';
    renameBtn.type = 'button';
    renameBtn.appendChild(FiCalUI.icon('edit'));
    renameBtn.title = goal ? 'Edit goal' : credit ? 'Edit credit card' : 'Rename account';
    renameBtn.setAttribute('aria-label', goal ? `Edit goal ${account.name}` : credit ? `Edit credit card ${account.name}` : `Rename account ${account.name}`);
    renameBtn.onclick = (e) => {
      e.stopPropagation();
      if (goal || credit) {
        openGoalAccountModal(account);
      } else {
        renameAccount(account.id);
      }
    };

    const colorBtn = document.createElement('button');
    colorBtn.className = 'account-color-btn';
    colorBtn.type = 'button';
    colorBtn.appendChild(FiCalUI.icon('palette'));
    colorBtn.title = 'Change account color';
    colorBtn.setAttribute('aria-label', `Change color for account ${account.name}`);
    colorBtn.onclick = (e) => {
      e.stopPropagation();
      openAccountColorPicker(account.id);
    };

    li.appendChild(mainSpan);
    li.appendChild(renameBtn);
    li.appendChild(colorBtn);

    // Goal accounts are savings buckets, not the primary spending account,
    // and the sidebar is tight with the icon and progress, so no star here.
    // Credit cards get no star either.
    if (index > 0 && !goal && !credit) {
      const setPrimaryBtn = document.createElement('button');
      setPrimaryBtn.className = 'set-primary-btn';
      setPrimaryBtn.type = 'button';
      setPrimaryBtn.appendChild(FiCalUI.icon('star'));
      setPrimaryBtn.title = 'Make this the primary account';
      setPrimaryBtn.setAttribute('aria-label', `Make ${account.name} the primary account`);
      setPrimaryBtn.onclick = (e) => {
        e.stopPropagation();
        setPrimaryAccount(account.id);
      };
      li.appendChild(setPrimaryBtn);
    }

    if (index > 0) {
      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'delete-account-btn';
      deleteBtn.type = 'button';
      deleteBtn.appendChild(FiCalUI.icon('x'));
      deleteBtn.title = 'Delete account';
      deleteBtn.setAttribute('aria-label', `Delete account ${account.name}`);
      deleteBtn.onclick = (e) => {
        e.stopPropagation();
        deleteAccount(account.id);
      };
      li.appendChild(deleteBtn);
    }

    li.onclick = () => switchAccount(account.id);

    li.draggable = true;
    li.dataset.accountId = account.id;
    li.title = 'Drag to reorder';
    li.addEventListener('dragstart', (e) => {
      draggedAccountId = account.id;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', account.id);
      li.classList.add('dragging');
    });
    li.addEventListener('dragend', () => {
      draggedAccountId = null;
      clearAccountDropIndicators();
      li.classList.remove('dragging');
    });
    li.addEventListener('dragover', (e) => {
      if (!draggedAccountId || draggedAccountId === account.id) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      const placeAfter = isPointerInLowerHalf(e, li);
      clearAccountDropIndicators();
      li.classList.add(placeAfter ? 'drop-after' : 'drop-before');
    });
    li.addEventListener('dragleave', (e) => {
      if (!li.contains(e.relatedTarget)) {
        li.classList.remove('drop-before', 'drop-after');
      }
    });
    li.addEventListener('drop', (e) => {
      if (!draggedAccountId || draggedAccountId === account.id) return;
      e.preventDefault();
      const placeAfter = isPointerInLowerHalf(e, li);
      const movedId = draggedAccountId;
      draggedAccountId = null;
      clearAccountDropIndicators();
      moveAccount(movedId, account.id, placeAfter);
    });

    accountsList.appendChild(li);
  });

  const netWorthEl = document.getElementById('netWorthSummary');
  if (netWorthEl) {
    const todayKey = toDateKey(new Date());
    let total = 0;
    let regularTotal = 0;
    let goalTotal = 0;
    let cardTotal = 0;
    for (const account of accounts) {
      const balanceAccount = account.id === activeAccountId
        ? { ...account, transactions }
        : account;
      const balance = getAccountBalance(balanceAccount, todayKey);
      total += balance;
      if (isGoalAccount(account)) goalTotal += balance;
      else if (isCreditAccount(account)) cardTotal += balance;
      else regularTotal += balance;
    }
    netWorthEl.replaceChildren();
    const label = document.createElement('span');
    label.className = 'net-worth-label';
    label.textContent = 'Net worth (today)';
    const value = document.createElement('strong');
    value.className = `net-worth-value${total < 0 ? ' negative' : ''}`;
    value.textContent = formatCurrency(total);
    const detail = document.createElement('span');
    detail.className = 'net-worth-detail';
    const detailParts = [`Accounts ${formatCurrency(regularTotal)}`];
    if (goalTotal !== 0) detailParts.push(`Goals ${formatCurrency(goalTotal)}`);
    if (cardTotal !== 0) detailParts.push(`Cards ${formatCurrency(cardTotal)}`);
    detail.textContent = detailParts.join(' · ');
    netWorthEl.append(label, value, detail);
  }

  updateTransferAccountOptions(transferAccountInput, transferAccountLabel);
  updateTransferAccountOptions(
    editTransferAccountInput,
    editTransferAccountLabel,
    editAccountInput ? editAccountInput.value : activeAccountId
  );
}

function switchAccount(accountId) {
  if (activeAccountId === accountId) return;
  
  activeAccountId = accountId;
  saveActiveAccountId();
  transactions = loadTransactions();
  renderSidebarNotepads();
  render();
}

function renameAccount(accountId) {
  const account = accounts.find(acc => acc.id === accountId);
  if (!account) return;
  
  const newName = prompt('Enter new account name:', account.name);
  if (newName === null) return; // User cancelled
  
  const trimmedName = newName.trim();
  if (!trimmedName) {
    alert('Account name cannot be empty.');
    return;
  }
  
  account.name = trimmedName;
  saveAccounts();
  render();
}

function openAccountColorPicker(accountId) {
  const account = accounts.find(acc => acc.id === accountId);
  if (!account) return;

  // Color palette options
  const colors = [
    '#3b82f6', '#ef4444', '#10b981', '#f59e0b', '#8b5cf6',
    '#ec4899', '#14b8a6', '#6366f1', '#f97316', '#06b6d4'
  ];

  // Create a simple color picker modal
  const modal = document.createElement('div');
  modal.className = 'color-picker-modal';
  modal.innerHTML = `
    <div class="color-picker-content">
      <h3>Choose Account Color</h3>
      <div class="color-palette">
        ${colors.map(color => `
          <button type="button" class="color-option" style="background-color: ${color}" 
            data-color="${color}" title="${color}"></button>
        `).join('')}
      </div>
      <div class="color-picker-actions">
        <button id="clearColorBtn" type="button" class="btn-secondary">No Color</button>
        <button id="closeColorPickerBtn" type="button" class="btn-secondary">Cancel</button>
      </div>
    </div>
  `;
  
  document.body.appendChild(modal);
  
  // Handle color selection
  modal.querySelectorAll('.color-option').forEach(btn => {
    btn.onclick = () => {
      account.color = btn.dataset.color;
      saveAccounts();
      render();
      document.body.removeChild(modal);
    };
  });
  
  // Handle clear color
  modal.querySelector('#clearColorBtn').onclick = () => {
    account.color = null;
    saveAccounts();
    render();
    document.body.removeChild(modal);
  };
  
  // Handle close
  modal.querySelector('#closeColorPickerBtn').onclick = () => {
    document.body.removeChild(modal);
  };
  
  // Close on background click
  modal.onclick = (e) => {
    if (e.target === modal) {
      document.body.removeChild(modal);
    }
  };
}

function addAccount() {
  openGoalAccountModal(null);
}

// Create a regular, Budget / Goal, or credit card account, or edit an
// existing goal or card. A goal account is a normal account in the sidebar
// plus a goal type (which picks its icon), a target amount, and an optional
// target date. A credit card adds a credit limit, an optional statement
// balance, and an optional payment due date; charges are expenses and
// payments are transfers in, so the signed balance reads as amount owed.
function openGoalAccountModal(existingAccount) {
  const editing = Boolean(existingAccount);
  const editingCredit = editing && existingAccount.accountType === "credit";
  let accountType = editing ? (editingCredit ? "credit" : "goal") : "regular";
  let selectedGoalType = existingAccount?.goalType || "savings";

  const modal = document.createElement('div');
  modal.className = 'color-picker-modal goal-account-modal';
  modal.innerHTML = `
    <div class="color-picker-content goal-account-content" role="dialog" aria-modal="true" aria-label="${editing ? (editingCredit ? 'Edit credit card' : 'Edit goal') : 'Add account'}">
      <h3>${editing ? (editingCredit ? 'Edit Credit Card' : 'Edit Budget / Goal') : 'Add Account'}</h3>
      ${editing ? '' : `
      <div class="goal-type-toggle" role="group" aria-label="Account type">
        <button type="button" data-account-type="regular">Regular account</button>
        <button type="button" data-account-type="goal">Budget / Goal</button>
        <button type="button" data-account-type="credit">Credit Card</button>
      </div>`}
      <label class="goal-field">
        <span>Name</span>
        <input type="text" class="goal-name-input" maxlength="100" placeholder="e.g. Vacation fund" />
      </label>
      <div class="goal-fields">
        <span class="goal-field-label">Goal type</span>
        <div class="goal-type-grid"></div>
        <label class="goal-field">
          <span>Target amount</span>
          <input type="number" class="goal-target-input" min="0.01" step="0.01" placeholder="e.g. 5000" />
        </label>
        ${editing ? '' : `
        <label class="goal-field">
          <span>Starting amount (optional)</span>
          <input type="number" class="goal-starting-input" min="0" step="0.01" placeholder="0.00" />
        </label>`}
        <label class="goal-field">
          <span>Target date (optional)</span>
          <input type="date" class="goal-date-input" />
        </label>
        <p class="goal-plan-hint" aria-live="polite"></p>
        <p class="goal-hint">Add money by transferring from another account or adding income here. The icon fills up as you get closer to the target. After creating the goal, use Auto-transfer in the header to set up recurring contributions.</p>
      </div>
      <div class="credit-fields">
        <label class="goal-field">
          <span>Credit limit</span>
          <input type="number" class="credit-limit-input" min="0.01" step="0.01" placeholder="e.g. 5000" />
        </label>
        ${editing ? '' : `
        <label class="goal-field">
          <span>Current amount owed (optional)</span>
          <input type="number" class="credit-owed-input" min="0" step="0.01" placeholder="0.00" />
        </label>`}
        <label class="goal-field">
          <span>Statement balance (optional)</span>
          <input type="number" class="credit-statement-input" min="0" step="0.01" placeholder="0.00" />
        </label>
        <label class="goal-field">
          <span>Payment due date (optional)</span>
          <input type="date" class="credit-due-input" />
        </label>
        <p class="goal-hint">Add charges as expenses on this account and payments as transfers in from checking. The sidebar shows amount owed, available credit, and percent of the limit used. Update the statement balance and due date each statement cycle.</p>
      </div>
      <p class="goal-error" aria-live="polite"></p>
      <div class="color-picker-actions">
        <button type="button" class="btn-secondary goal-cancel-btn">Cancel</button>
        <button type="button" class="btn-primary goal-save-btn">${editing ? (editingCredit ? 'Save card' : 'Save goal') : 'Create account'}</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const nameInput = modal.querySelector('.goal-name-input');
  const goalFields = modal.querySelector('.goal-fields');
  const creditFields = modal.querySelector('.credit-fields');
  const creditLimitInput = modal.querySelector('.credit-limit-input');
  const creditOwedInput = modal.querySelector('.credit-owed-input');
  const creditStatementInput = modal.querySelector('.credit-statement-input');
  const creditDueInput = modal.querySelector('.credit-due-input');
  const targetInput = modal.querySelector('.goal-target-input');
  const startingInput = modal.querySelector('.goal-starting-input');
  const dateInputEl = modal.querySelector('.goal-date-input');
  const errorEl = modal.querySelector('.goal-error');
  const typeGrid = modal.querySelector('.goal-type-grid');

  nameInput.value = existingAccount?.name || '';
  targetInput.value = existingAccount?.goalTarget ?? '';
  dateInputEl.value = existingAccount?.goalTargetDate || '';
  creditLimitInput.value = existingAccount?.creditLimit ?? '';
  creditStatementInput.value = existingAccount?.statementBalance ?? '';
  creditDueInput.value = existingAccount?.paymentDueDate || '';

  // One button per goal type, each with its own icon.
  for (const type of GOAL_TYPES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'goal-type-option';
    btn.dataset.goalType = type.id;
    btn.appendChild(FiCalUI.icon(type.icon, 'goal-type-icon'));
    const label = document.createElement('span');
    label.textContent = type.label;
    btn.appendChild(label);
    btn.onclick = () => {
      selectedGoalType = type.id;
      refreshGoalTypeSelection();
      if (!nameInput.value.trim()) {
        nameInput.placeholder = `e.g. ${type.label}`;
      }
    };
    typeGrid.appendChild(btn);
  }

  function refreshGoalTypeSelection() {
    typeGrid.querySelectorAll('.goal-type-option').forEach((btn) => {
      const selected = btn.dataset.goalType === selectedGoalType;
      btn.classList.toggle('selected', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
  }

  function refreshAccountType() {
    goalFields.style.display = accountType === 'goal' ? '' : 'none';
    creditFields.style.display = accountType === 'credit' ? '' : 'none';
    modal.querySelectorAll('[data-account-type]').forEach((btn) => {
      const selected = btn.dataset.accountType === accountType;
      btn.classList.toggle('selected', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
    if (accountType === 'goal' && !nameInput.value.trim()) {
      nameInput.placeholder = `e.g. ${goalTypeInfo(selectedGoalType).label}`;
    }
    if (accountType === 'credit' && !nameInput.value.trim()) {
      nameInput.placeholder = 'e.g. Visa card';
    }
  }

  modal.querySelectorAll('[data-account-type]').forEach((btn) => {
    btn.onclick = () => {
      accountType = btn.dataset.accountType;
      errorEl.textContent = '';
      refreshAccountType();
    };
  });

  function closeModal() {
    document.body.removeChild(modal);
  }

  modal.querySelector('.goal-cancel-btn').onclick = closeModal;
  modal.onclick = (e) => {
    if (e.target === modal) closeModal();
  };

  modal.querySelector('.goal-save-btn').onclick = () => {
    const name = nameInput.value.trim()
      || (accountType === 'goal' ? goalTypeInfo(selectedGoalType).label
        : accountType === 'credit' ? 'Credit card' : `Account ${accounts.length + 1}`);
    const goalTarget = Number(targetInput.value);
    const startingAmount = startingInput ? Number(startingInput.value || 0) : 0;
    const creditLimit = Number(creditLimitInput.value);
    const owedAmount = creditOwedInput ? Number(creditOwedInput.value || 0) : 0;
    const statementRaw = creditStatementInput.value.trim();
    const statementBalance = statementRaw === '' ? null : Number(statementRaw);

    if (accountType === 'goal' && (!Number.isFinite(goalTarget) || goalTarget <= 0)) {
      errorEl.textContent = 'Enter a target amount above zero.';
      targetInput.focus();
      return;
    }
    if (accountType === 'goal' && (!Number.isFinite(startingAmount) || startingAmount < 0)) {
      errorEl.textContent = 'Starting amount cannot be negative.';
      startingInput?.focus();
      return;
    }
    if (accountType === 'credit' && (!Number.isFinite(creditLimit) || creditLimit <= 0)) {
      errorEl.textContent = 'Enter a credit limit above zero.';
      creditLimitInput.focus();
      return;
    }
    if (accountType === 'credit' && (!Number.isFinite(owedAmount) || owedAmount < 0)) {
      errorEl.textContent = 'Amount owed cannot be negative.';
      creditOwedInput?.focus();
      return;
    }
    if (accountType === 'credit' && statementBalance !== null
      && (!Number.isFinite(statementBalance) || statementBalance < 0)) {
      errorEl.textContent = 'Statement balance cannot be negative.';
      creditStatementInput.focus();
      return;
    }

    if (editing) {
      existingAccount.name = name;
      if (editingCredit) {
        existingAccount.accountType = 'credit';
        existingAccount.creditLimit = creditLimit;
        existingAccount.statementBalance = statementBalance;
        existingAccount.paymentDueDate = creditDueInput.value || null;
      } else {
        existingAccount.accountType = 'goal';
        existingAccount.goalType = selectedGoalType;
        existingAccount.goalTarget = goalTarget;
        existingAccount.goalTargetDate = dateInputEl.value || null;
      }
      saveAccounts();
      closeModal();
      render();
      return;
    }

    const newAccount = {
      id: generateUuid(),
      name,
      transactions: [],
      accountType,
      goalType: accountType === 'goal' ? selectedGoalType : null,
      goalTarget: accountType === 'goal' ? goalTarget : null,
      goalTargetDate: accountType === 'goal' ? (dateInputEl.value || null) : null,
      creditLimit: accountType === 'credit' ? creditLimit : null,
      statementBalance: accountType === 'credit' ? statementBalance : null,
      paymentDueDate: accountType === 'credit' ? (creditDueInput.value || null) : null
    };

    if (accountType === 'credit' && owedAmount > 0) {
      newAccount.transactions.push({
        id: generateUuid(),
        date: toDateKey(new Date()),
        description: 'Starting balance owed',
        payee: '',
        notes: '',
        amount: -owedAmount,
        color: null,
        recurrence: 'one-time',
        recurrenceEndDate: null,
        moveWeekendToFriday: false,
        linkedTransactionId: null,
        linkedAccountId: null
      });
    }

    if (accountType === 'goal' && startingAmount > 0) {
      newAccount.transactions.push({
        id: generateUuid(),
        date: toDateKey(new Date()),
        description: 'Starting balance',
        payee: '',
        notes: '',
        amount: startingAmount,
        color: null,
        recurrence: 'one-time',
        recurrenceEndDate: null,
        moveWeekendToFriday: false,
        linkedTransactionId: null,
        linkedAccountId: null
      });
    }

    accounts.push(newAccount);
    saveAccounts();
    closeModal();
    switchAccount(newAccount.id);
  };

  const planHintEl = modal.querySelector('.goal-plan-hint');
  function refreshGoalPlanHint() {
    if (!planHintEl) return;
    const target = Number(targetInput.value);
    if (!Number.isFinite(target) || target <= 0) {
      planHintEl.textContent = '';
      return;
    }
    const overrides = { target, targetDate: dateInputEl.value || null };
    if (!editing) {
      const starting = Number(startingInput?.value || 0);
      overrides.saved = Number.isFinite(starting) ? starting : 0;
      overrides.projected = overrides.saved;
    }
    planHintEl.textContent = formatGoalPlanText(getGoalPlan(existingAccount, overrides));
  }
  [targetInput, startingInput, dateInputEl].forEach((input) => {
    input?.addEventListener('input', refreshGoalPlanHint);
    input?.addEventListener('change', refreshGoalPlanHint);
  });

  refreshGoalTypeSelection();
  refreshAccountType();
  refreshGoalPlanHint();
  nameInput.focus();
}

// Set up a recurring transfer from another account into a goal, with the
// amount prefilled from the contribution plan for the chosen frequency.
function openGoalAutoTransferModal(goalAccount) {
  const plan = getGoalPlan(goalAccount);
  const sourceAccounts = accounts.filter((acc) => acc.id !== goalAccount.id);
  if (sourceAccounts.length === 0) {
    alert('Create another account first to transfer from.');
    return;
  }
  const existing = (goalAccount.transactions || []).find((txn) =>
    txn.linkedTransactionId && txn.recurrence && txn.recurrence !== 'one-time' && Number(txn.amount) > 0);

  const modal = document.createElement('div');
  modal.className = 'color-picker-modal goal-account-modal';
  modal.innerHTML = `
    <div class="color-picker-content goal-account-content" role="dialog" aria-modal="true" aria-label="Goal auto-transfer">
      <h3>Auto-transfer to ${goalAccount.name.replace(/[<>&"]/g, '')}</h3>
      <p class="goal-plan-hint"></p>
      ${existing ? '<p class="goal-hint">A recurring transfer into this goal already exists. Adding another will run alongside it.</p>' : ''}
      <label class="goal-field">
        <span>From account</span>
        <select class="goal-auto-source"></select>
      </label>
      <label class="goal-field">
        <span>Frequency</span>
        <select class="goal-auto-frequency">
          <option value="weekly">Weekly</option>
          <option value="bi-weekly">Every 2 weeks (paycheck)</option>
          <option value="monthly" selected>Monthly</option>
        </select>
      </label>
      <label class="goal-field">
        <span>Amount</span>
        <input type="number" class="goal-auto-amount" min="0.01" step="0.01" />
      </label>
      <label class="goal-field">
        <span>First transfer</span>
        <input type="date" class="goal-auto-start" />
      </label>
      <label class="goal-field">
        <span>Last transfer (optional)</span>
        <input type="date" class="goal-auto-end" />
      </label>
      <p class="goal-error" aria-live="polite"></p>
      <div class="color-picker-actions">
        <button type="button" class="btn-secondary goal-auto-cancel">Cancel</button>
        <button type="button" class="btn-primary goal-auto-save">Create auto-transfer</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const sourceSelect = modal.querySelector('.goal-auto-source');
  for (const acc of sourceAccounts) {
    const option = document.createElement('option');
    option.value = acc.id;
    option.textContent = acc.name;
    sourceSelect.appendChild(option);
  }
  const primary = sourceAccounts.find((acc) => !isGoalAccount(acc) && !isCreditAccount(acc)) || sourceAccounts[0];
  sourceSelect.value = primary.id;

  const frequencySelect = modal.querySelector('.goal-auto-frequency');
  const amountInputEl = modal.querySelector('.goal-auto-amount');
  const startInput = modal.querySelector('.goal-auto-start');
  const endInput = modal.querySelector('.goal-auto-end');
  const errorEl = modal.querySelector('.goal-error');
  modal.querySelector('.goal-plan-hint').textContent = formatGoalPlanText(plan);
  startInput.value = plan.todayKey;
  endInput.value = plan.targetDate || '';

  function refreshAmount() {
    const suggested = plan.per[frequencySelect.value];
    if (suggested > 0) amountInputEl.value = suggested.toFixed(2);
  }
  frequencySelect.onchange = refreshAmount;
  refreshAmount();

  function closeModal() {
    document.body.removeChild(modal);
  }
  modal.querySelector('.goal-auto-cancel').onclick = closeModal;
  modal.onclick = (e) => {
    if (e.target === modal) closeModal();
  };

  modal.querySelector('.goal-auto-save').onclick = () => {
    const amount = Number(amountInputEl.value);
    const startDate = startInput.value;
    const endDate = endInput.value || null;
    if (!Number.isFinite(amount) || amount <= 0) {
      errorEl.textContent = 'Enter an amount above zero.';
      amountInputEl.focus();
      return;
    }
    if (!startDate) {
      errorEl.textContent = 'Pick the first transfer date.';
      startInput.focus();
      return;
    }
    if (endDate && endDate < startDate) {
      errorEl.textContent = 'Last transfer cannot be before the first.';
      endInput.focus();
      return;
    }
    const source = accounts.find((acc) => acc.id === sourceSelect.value);
    if (!source) return;

    const description = `Goal contribution: ${goalAccount.name}`;
    const sourceTxnId = generateUuid();
    const goalTxnId = generateUuid();
    const base = {
      date: startDate,
      description,
      payee: '',
      notes: '',
      color: null,
      recurrence: frequencySelect.value,
      recurrenceEndDate: endDate,
      moveWeekendToFriday: false
    };
    source.transactions = source.transactions || [];
    goalAccount.transactions = goalAccount.transactions || [];
    source.transactions.push({
      ...base, id: sourceTxnId, amount: -amount,
      linkedTransactionId: goalTxnId, linkedAccountId: goalAccount.id
    });
    goalAccount.transactions.push({
      ...base, id: goalTxnId, amount,
      linkedTransactionId: sourceTxnId, linkedAccountId: source.id
    });
    saveAccounts();
    closeModal();
    render();
    showToast({ message: `Auto-transfer created: ${formatCurrency(amount)} ${frequencySelect.value} from ${source.name} to ${goalAccount.name}.`, type: 'success' });
  };
}

// What-if mode: test a hypothetical purchase/income against the calendar
// projection without saving it.
function openWhatIfModal() {
  const activeAccount = accounts.find((acc) => acc.id === activeAccountId);
  const modal = document.createElement('div');
  modal.className = 'color-picker-modal goal-account-modal';
  modal.innerHTML = `
    <div class="color-picker-content goal-account-content" role="dialog" aria-modal="true" aria-label="What-if">
      <h3>What-if${activeAccount ? ` — ${activeAccount.name.replace(/[<>&"]/g, '')}` : ''}</h3>
      <p class="goal-hint">Test a purchase or income — one-time or recurring — against the projection. Nothing is saved unless you add it for real.</p>
      <label class="goal-field">
        <span>Description</span>
        <input type="text" class="whatif-description" maxlength="100" placeholder="e.g. New TV" />
      </label>
      <label class="goal-field">
        <span>Type</span>
        <select class="whatif-type">
          <option value="expense" selected>Expense</option>
          <option value="income">Income</option>
        </select>
      </label>
      <label class="goal-field">
        <span>Amount</span>
        <input type="number" class="whatif-amount" min="0.01" step="0.01" placeholder="e.g. 600" />
      </label>
      <label class="goal-field">
        <span>Date</span>
        <input type="date" class="whatif-date" />
      </label>
      <label class="goal-field">
        <span>Recurrence</span>
        <select class="whatif-recurrence">
          <option value="one-time" selected>One-time</option>
          <option value="daily">Daily</option>
          <option value="weekly">Weekly</option>
          <option value="bi-weekly">Bi-weekly</option>
          <option value="monthly">Monthly</option>
          <option value="quarterly">Quarterly</option>
          <option value="yearly">Yearly</option>
        </select>
      </label>
      <label class="goal-field whatif-end-field hidden">
        <span>Recurrence End Date (optional)</span>
        <input type="date" class="whatif-end-date" />
      </label>
      <div class="whatif-result" aria-live="polite"></div>
      <div class="color-picker-actions">
        <button type="button" class="btn-secondary whatif-cancel">Close</button>
        <button type="button" class="btn-primary whatif-add" disabled>Add for real</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);

  const descInput = modal.querySelector('.whatif-description');
  const typeSelect = modal.querySelector('.whatif-type');
  const amountEl = modal.querySelector('.whatif-amount');
  const dateEl = modal.querySelector('.whatif-date');
  const recurrenceSelect = modal.querySelector('.whatif-recurrence');
  const endField = modal.querySelector('.whatif-end-field');
  const endDateEl = modal.querySelector('.whatif-end-date');
  const resultEl = modal.querySelector('.whatif-result');
  const addBtn = modal.querySelector('.whatif-add');
  dateEl.value = selectedDateKey && selectedDateKey >= toDateKey(new Date())
    ? selectedDateKey
    : toDateKey(new Date());

  function refresh() {
    const recurring = isRecurringRecurrence(recurrenceSelect.value);
    endField.classList.toggle('hidden', !recurring);
    if (!recurring) endDateEl.value = '';
    const amount = Number(amountEl.value);
    const dateKey = dateEl.value;
    const endDateKey = recurring && endDateEl.value ? endDateEl.value : null;
    if (!Number.isFinite(amount) || amount <= 0 || !dateKey) {
      resultEl.textContent = 'Enter an amount and date to see the impact.';
      resultEl.className = 'whatif-result';
      addBtn.disabled = true;
      return;
    }
    if (endDateKey && endDateKey < dateKey) {
      resultEl.textContent = 'The recurrence end date is before the start date — pick a later end date, or clear it to keep going.';
      resultEl.className = 'whatif-result is-warn';
      addBtn.disabled = true;
      return;
    }
    addBtn.disabled = false;
    const signed = typeSelect.value === 'income' ? amount : -amount;
    const sim = simulateWhatIf(signed, dateKey, recurrenceSelect.value, endDateKey);
    const dateLabel = new Date(`${dateKey}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    const lowLabel = (low) => low
      ? `${formatCurrency(low.balance)} on ${new Date(`${low.dateKey}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
      : '—';
    const lines = [
      `Balance on ${dateLabel}: ${formatCurrency(sim.balanceOnDateBefore)} → ${formatCurrency(sim.balanceOnDateAfter)}`,
      `Lowest in next 60 days: ${lowLabel(sim.lowestBefore)} → ${lowLabel(sim.lowestAfter)}`
    ];
    if (recurring) {
      const times = `${sim.occurrenceCount} time${sim.occurrenceCount === 1 ? '' : 's'}`;
      const through = sim.continuesBeyondHorizon
        ? 'in the next year (and continuing after that)'
        : sim.lastOccurrenceKey
          ? `through ${new Date(`${sim.lastOccurrenceKey}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`
          : 'in the next year';
      lines.push(`Recurring ${recurrenceSelect.value}: ${formatCurrency(amount)} × ${times} ${through} — ${formatCurrency(Math.abs(sim.totalAmount))} total.`);
    }
    if (sim.causesNegative) {
      lines.push(`Warning: this pushes the balance negative on ${sim.firstNegativeAfter.dateKey} (${formatCurrency(sim.firstNegativeAfter.balance)}).`);
      resultEl.className = 'whatif-result is-bad';
    } else if (sim.firstNegativeAfter) {
      lines.push(`Heads up: the balance already goes negative on ${sim.firstNegativeAfter.dateKey} either way.`);
      resultEl.className = 'whatif-result is-warn';
    } else {
      lines.push('Looks safe — no negative balance projected in the next year.');
      resultEl.className = 'whatif-result is-good';
    }
    resultEl.replaceChildren(...lines.map((line) => {
      const p = document.createElement('p');
      p.textContent = line;
      return p;
    }));
  }
  [descInput, typeSelect, amountEl, dateEl, recurrenceSelect, endDateEl].forEach((input) => {
    input.addEventListener('input', refresh);
    input.addEventListener('change', refresh);
  });
  refresh();
  amountEl.focus();

  function closeModal() {
    document.body.removeChild(modal);
  }
  modal.querySelector('.whatif-cancel').onclick = closeModal;
  modal.onclick = (e) => {
    if (e.target === modal) closeModal();
  };
  addBtn.onclick = () => {
    const amount = Number(amountEl.value);
    if (!Number.isFinite(amount) || amount <= 0 || !dateEl.value) return;
    closeModal();
    selectCalendarDate(dateEl.value);
    if (descriptionInput) descriptionInput.value = descInput.value.trim() || 'What-if purchase';
    if (amountInput) amountInput.value = amount.toFixed(2);
    if (transactionTypeInput) {
      transactionTypeInput.value = typeSelect.value;
      updateTransactionTypeSelectColor(transactionTypeInput);
    }
    if (dateInput) dateInput.value = dateEl.value;
    if (recurrenceInput) {
      recurrenceInput.value = recurrenceSelect.value;
      updateRecurrenceEndDateFieldVisibility();
      if (recurrenceEndDateInput && isRecurringRecurrence(recurrenceSelect.value)) {
        recurrenceEndDateInput.value = endDateEl.value;
      }
      if (weekendMoveToFridayInput) weekendMoveToFridayInput.checked = false;
    }
    descriptionInput?.focus();
    transactionForm?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    showToast({ message: 'Filled in the Add Transaction form — review and save to add it for real.', type: 'info' });
  };
}

// Subscriptions view: every recurring expense across all accounts.
function openSubscriptionsModal() {
  const { subs, monthlyTotal, yearlyTotal } = getSubscriptions();
  const modal = document.createElement('div');
  modal.className = 'color-picker-modal goal-account-modal';
  modal.innerHTML = `
    <div class="color-picker-content goal-account-content subscriptions-content" role="dialog" aria-modal="true" aria-label="Subscriptions">
      <h3>Subscriptions &amp; recurring bills</h3>
      <p class="goal-plan-hint"></p>
      <div class="subscriptions-list"></div>
      <div class="color-picker-actions">
        <button type="button" class="btn-primary subscriptions-close">Close</button>
      </div>
    </div>
  `;
  document.body.appendChild(modal);
  modal.querySelector('.goal-plan-hint').textContent = subs.length
    ? `${subs.length} recurring expense${subs.length === 1 ? '' : 's'} · ${formatCurrency(monthlyTotal)}/month · ${formatCurrency(yearlyTotal)}/year`
    : 'No recurring expenses found. Add a recurring expense and it will show up here.';

  const listEl = modal.querySelector('.subscriptions-list');
  for (const sub of subs) {
    const row = document.createElement('div');
    row.className = 'subscription-row';
    const main = document.createElement('div');
    main.className = 'subscription-main';
    const title = document.createElement('strong');
    title.textContent = sub.payee ? `${sub.description} — ${sub.payee}` : sub.description;
    const detail = document.createElement('span');
    detail.className = 'subscription-detail';
    const nextLabel = sub.nextDue
      ? new Date(`${sub.nextDue}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
      : 'no upcoming date';
    detail.textContent = `${sub.accountName} · ${formatCurrency(sub.amount)} ${sub.recurrence} · next ${nextLabel}`;
    main.append(title, detail);
    const cost = document.createElement('div');
    cost.className = 'subscription-cost';
    const monthly = document.createElement('strong');
    monthly.textContent = `${formatCurrency(sub.monthly)}/mo`;
    const yearly = document.createElement('span');
    yearly.className = 'subscription-detail';
    yearly.textContent = `${formatCurrency(sub.yearly)}/yr`;
    cost.append(monthly, yearly);
    row.append(main, cost);
    listEl.appendChild(row);
  }

  function closeModal() {
    document.body.removeChild(modal);
  }
  modal.querySelector('.subscriptions-close').onclick = closeModal;
  modal.onclick = (e) => {
    if (e.target === modal) closeModal();
  };
}

async function deleteAccount(accountId) {
  // Prevent deletion of the main account
  if (accounts.length > 0 && accounts[0].id === accountId) {
    alert('Cannot delete the main account. You must keep at least one account.');
    return;
  }
  
  const account = accounts.find(acc => acc.id === accountId);
  if (!account) return;
  
  if (!confirm(`Delete "${account.name}"? This will permanently delete all transactions in this account.`)) {
    return;
  }

  try {
    const response = await fetch(`${API_BASE_URL}/accounts/${encodeURIComponent(accountId)}`, {
      method: 'DELETE',
      credentials: 'include'
    });
    // 404 means the server never had it (it was created and removed before saving).
    if (!response.ok && response.status !== 404) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || `Request failed (${response.status})`);
    }
  } catch (error) {
    console.error('Error deleting account:', error);
    showToast({ message: `Could not delete the account: ${error.message}`, type: 'error' });
    return;
  }

  delete accountRevisions[accountId];
  delete savedTransactionSnapshots[accountId];
  accounts = accounts.filter(acc => acc.id !== accountId);
  delete manualTransactionsNotepad[accountId];
  delete accountQuickNotes[accountId];
  saveSidebarNotepads();
  
  if (activeAccountId === accountId) {
    activeAccountId = accounts[0].id;
    saveActiveAccountId();
    transactions = loadTransactions();
  }
  
  saveAccounts();
  render();
}

let draggedAccountId = null;

function isPointerInLowerHalf(event, element) {
  const rect = element.getBoundingClientRect();
  return event.clientY > rect.top + rect.height / 2;
}

function clearAccountDropIndicators() {
  if (!accountsList) return;
  accountsList.querySelectorAll('.drop-before, .drop-after').forEach((el) => {
    el.classList.remove('drop-before', 'drop-after');
  });
}

function moveAccount(movedId, targetId, placeAfter) {
  const moved = accounts.find(acc => acc.id === movedId);
  if (!moved || movedId === targetId) return;

  const remaining = accounts.filter(acc => acc.id !== movedId);
  const targetIndex = remaining.findIndex(acc => acc.id === targetId);
  if (targetIndex === -1) return;

  remaining.splice(placeAfter ? targetIndex + 1 : targetIndex, 0, moved);
  if (remaining.every((acc, i) => acc === accounts[i])) return;

  accounts = remaining;
  saveAccounts();
  renderAccounts();
}

function setPrimaryAccount(accountId) {
  const account = accounts.find(acc => acc.id === accountId);
  if (!account || accounts[0].id === accountId) return;
  
  // Move the clicked account to the front
  accounts = accounts.filter(acc => acc.id !== accountId);
  accounts.unshift(account);
  
  saveAccounts();
  renderAccounts();
}

async function deleteAllData() {
  try {
    // Clear database on server
    const response = await fetch(`${API_BASE_URL}/clear-all`, {
      method: 'DELETE',
      credentials: 'include'
    });
    
    if (!response.ok) {
      throw new Error('Failed to clear database');
    }
    
    // Clear local state
    accounts = [];
    activeAccountId = null;
    transactions = [];
    payeeHistory = [];
    descriptionHistory = [];
    amountHistory = [];
    manualTransactionsNotepad = {};
    accountQuickNotes = {};
    saveSidebarNotepads();
    
    // Reload to get fresh state
    await initialize();
  } catch (error) {
    console.error('Error deleting all data:', error);
    alert('Failed to delete all data. Please try again.');
  }
}


function updateAccountOptions(selectElement, selectedAccountId = activeAccountId) {
  if (!selectElement) return;

  const previousValue = selectElement.value;
  selectElement.innerHTML = '';

  accounts.forEach((account) => {
    const option = document.createElement('option');
    option.value = account.id;
    option.textContent = account.name;
    selectElement.appendChild(option);
  });

  selectElement.value = selectedAccountId || previousValue || '';
}

function updateTransferAccountOptions(selectElement, labelElement, excludedAccountId = activeAccountId) {
  if (!selectElement) return;

  const previousValue = selectElement.value;
  selectElement.innerHTML = '';
  
  accounts.forEach(account => {
    if (account.id !== excludedAccountId) {
      const option = document.createElement('option');
      option.value = account.id;
      option.textContent = account.name;
      selectElement.appendChild(option);
    }
  });

  if (previousValue && Array.from(selectElement.options).some((option) => option.value === previousValue)) {
    selectElement.value = previousValue;
  } else {
    selectElement.value = '';
  }
}

function deleteLinkedTransaction(linkedTransactionId, linkedAccountId) {
  const linkedAccount = accounts.find(acc => acc.id === linkedAccountId);
  if (linkedAccount) {
    linkedAccount.transactions = (linkedAccount.transactions || []).filter(
      t => t.id !== linkedTransactionId
    );
    saveAccounts();
  }
}

function updateLinkedTransaction(txn, linkedOwnerAccountId = activeAccountId) {
  if (!txn.linkedTransactionId || !txn.linkedAccountId) return;
  
  const linkedAccount = accounts.find(acc => acc.id === txn.linkedAccountId);
  if (linkedAccount) {
    const linkedTxn = (linkedAccount.transactions || []).find(
      t => t.id === txn.linkedTransactionId
    );
    if (linkedTxn) {
      linkedTxn.date = txn.date;
      linkedTxn.description = txn.description;
      linkedTxn.payee = txn.payee;
      linkedTxn.notes = txn.notes;
      linkedTxn.amount = -txn.amount; // Keep opposite amount
      linkedTxn.color = normalizeTransactionColor(txn.color);
      linkedTxn.recurrence = txn.recurrence;
      linkedTxn.recurrenceEndDate = txn.recurrenceEndDate || null;
      linkedTxn.moveWeekendToFriday = normalizeMoveWeekendToFriday(txn.moveWeekendToFriday);
      linkedTxn.linkedAccountId = linkedOwnerAccountId;
      saveAccounts();
    }
  }
}

function getAccountNameById(accountId) {
  const account = accounts.find(acc => acc.id === accountId);
  return account ? account.name : 'Unknown Account';
}

function resolveBaseTransactionId(transactionId) {
  if (transactions.some((txn) => txn.id === transactionId)) {
    return transactionId;
  }

  if (typeof transactionId === "string" && transactionId.includes("-recur-")) {
    const [candidateId] = transactionId.split("-recur-");
    if (candidateId && transactions.some((txn) => txn.id === candidateId)) {
      return candidateId;
    }
  }

  return transactionId;
}

function selectCalendarDate(dateKey) {
  selectedDateKey = dateKey;
  dateInput.value = dateKey;
  render();
  focusEntryFieldAfterDatePick();
}

function navigateToTransactionDate(dateKey) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
    return;
  }

  const [year, month] = dateKey.split("-").map(Number);
  currentMonth = new Date(year, month - 1, 1);
  selectCalendarDate(dateKey);
}

function isTransactionFormValid() {
  const date = dateInput.value;
  const description = descriptionInput.value.trim();
  const amount = Number(amountInput.value);
  return Boolean(date) && Boolean(description) && Number.isFinite(amount) && amount !== 0;
}

function setDateValidationHint(options = {}) {
  const showRequiredWhenEmpty = Boolean(options.showRequiredWhenEmpty);
  const message = getDateValidationMessage({
    dateValue: dateInput.value,
    showRequiredWhenEmpty,
  });
  applyFieldValidationState({ input: dateInput, hint: dateHint, message });
}

function getDateValidationMessage({ dateValue, showRequiredWhenEmpty }) {
  if (!dateValue) {
    return showRequiredWhenEmpty ? "Date is required." : "";
  }
  return "";
}

function setDescriptionValidationHint(options = {}) {
  const showRequiredWhenEmpty = Boolean(options.showRequiredWhenEmpty);
  const message = getDescriptionValidationMessage({
    descriptionValue: descriptionInput.value,
    showRequiredWhenEmpty,
  });
  applyFieldValidationState({ input: descriptionInput, hint: descriptionHint, message });
}

function setEditDateValidationHint(options = {}) {
  if (!editDateInput || !editDateHint) {
    return "";
  }

  const showRequiredWhenEmpty = Boolean(options.showRequiredWhenEmpty);
  const message = getDateValidationMessage({
    dateValue: editDateInput.value,
    showRequiredWhenEmpty,
  });

  applyFieldValidationState({ input: editDateInput, hint: editDateHint, message });
  return message;
}

function setEditDescriptionValidationHint(options = {}) {
  if (!editDescriptionInput || !editDescriptionHint) {
    return "";
  }

  const showRequiredWhenEmpty = Boolean(options.showRequiredWhenEmpty);
  const message = getDescriptionValidationMessage({
    descriptionValue: editDescriptionInput.value,
    showRequiredWhenEmpty,
  });

  applyFieldValidationState({ input: editDescriptionInput, hint: editDescriptionHint, message });
  return message;
}

function getDescriptionValidationMessage({ descriptionValue, showRequiredWhenEmpty }) {
  if (!descriptionValue.trim()) {
    return showRequiredWhenEmpty ? "Description is required." : "";
  }
  return "";
}

function setAmountValidationHint(options = {}) {
  const showRequiredWhenEmpty = Boolean(options.showRequiredWhenEmpty);
  const message = getAmountValidationMessage({
    rawAmountValue: amountInput.value,
    showRequiredWhenEmpty,
  });
  applyFieldValidationState({ input: amountInput, hint: amountHint, message });
}

function setEditAmountValidationHint(options = {}) {
  if (!editAmountInput || !editAmountHint) {
    return "";
  }

  const showRequiredWhenEmpty = Boolean(options.showRequiredWhenEmpty);
  const message = getAmountValidationMessage({
    rawAmountValue: editAmountInput.value,
    showRequiredWhenEmpty,
  });

  applyFieldValidationState({ input: editAmountInput, hint: editAmountHint, message });
  return message;
}

function getAmountValidationMessage({ rawAmountValue, showRequiredWhenEmpty }) {
  if (!rawAmountValue) {
    return showRequiredWhenEmpty ? "Amount is required." : "";
  }

  const parsedAmount = Number(rawAmountValue);
  if (!Number.isFinite(parsedAmount)) {
    return "Enter a valid number.";
  }

  if (parsedAmount === 0) {
    return "Amount cannot be zero.";
  }

  return "";
}

function getRecurrenceEndDateValidationMessage({ startDateValue, recurrenceValue, recurrenceEndDateValue }) {
  if (!isRecurringRecurrence(recurrenceValue) || !recurrenceEndDateValue) {
    return "";
  }

  if (startDateValue && recurrenceEndDateValue < startDateValue) {
    return "End date must be on or after the start date.";
  }

  return "";
}

function setRecurrenceEndDateValidationHint() {
  if (!recurrenceEndDateInput || !recurrenceEndDateHint) {
    return "";
  }

  const message = getRecurrenceEndDateValidationMessage({
    startDateValue: dateInput?.value || "",
    recurrenceValue: recurrenceInput?.value || "one-time",
    recurrenceEndDateValue: recurrenceEndDateInput.value,
  });

  applyFieldValidationState({ input: recurrenceEndDateInput, hint: recurrenceEndDateHint, message });
  return message;
}

function setEditRecurrenceEndDateValidationHint() {
  if (!editRecurrenceEndDateInput || !editRecurrenceEndDateHint) {
    return "";
  }

  const message = getRecurrenceEndDateValidationMessage({
    startDateValue: editDateInput?.value || "",
    recurrenceValue: editRecurrenceInput?.value || "one-time",
    recurrenceEndDateValue: editRecurrenceEndDateInput.value,
  });

  applyFieldValidationState({ input: editRecurrenceEndDateInput, hint: editRecurrenceEndDateHint, message });
  return message;
}

function applyFieldValidationState({ input, hint, message }) {
  hint.textContent = message;
  hint.classList.toggle("visible", Boolean(message));
  input.classList.toggle("input-invalid", Boolean(message));
}

function populateYearSelect() {
  const currentYear = new Date().getFullYear();
  const years = new Set();
  const maxYear = 2299;
  
  // Add years from current - 5 through configured maximum year
  for (let i = currentYear - 5; i <= maxYear; i++) {
    years.add(i);
  }
  
  // Add years from existing transactions
  for (const txn of transactions) {
    const year = parseInt(txn.date.substring(0, 4));
    years.add(year);
  }
  
  const sortedYears = Array.from(years).sort();
  yearSelect.innerHTML = sortedYears.map(year => 
    `<option value="${year}" ${year === currentYear ? 'selected' : ''}>${year}</option>`
  ).join('');
}

function openEditTransactionModal(transactionId, sourceItem = null) {
  const resolvedTransactionId = resolveBaseTransactionId(transactionId);
  editingTransactionId = resolvedTransactionId;
  editingTransactionAccountId = activeAccountId;
  
  // Find the transaction to edit
  const txn = transactions.find(t => t.id === resolvedTransactionId);
  if (!txn) return;

  const isRecurringOccurrence = Boolean(sourceItem && sourceItem.isRecurring && sourceItem.date);
  editingOccurrenceDate = isRecurringOccurrence ? sourceItem.date : txn.date;
  
  // Populate form fields
  editDateInput.value = editingOccurrenceDate;
  editPayeeInput.value = txn.payee || '';
  editDescriptionInput.value = txn.description || '';
  editAmountInput.value = Math.abs(Number(txn.amount));
  if (editTransactionTypeInput) {
    editTransactionTypeInput.value = Number(txn.amount) < 0 ? "expense" : "income";
    updateTransactionTypeSelectColor(editTransactionTypeInput);
  }
  if (editColorInput) {
    editColorInput.value = normalizeTransactionColor(txn.color);
  }
  setEditDateValidationHint();
  setEditDescriptionValidationHint();
  setEditAmountValidationHint();
  editRecurrenceInput.value = txn.recurrence || 'one-time';
  if (editWeekendMoveToFridayInput) {
    editWeekendMoveToFridayInput.checked = normalizeMoveWeekendToFriday(txn.moveWeekendToFriday);
  }
  if (editRecurrenceEndDateInput) {
    editRecurrenceEndDateInput.value = txn.recurrenceEndDate || '';
  }
  updateEditRecurrenceEndDateFieldVisibility();
  setEditRecurrenceEndDateValidationHint();
  editNotesInput.value = txn.notes || '';
    if (editAccountInput) {
      updateAccountOptions(editAccountInput, activeAccountId);
    }
  
    // Handle transfer fields
    const isLinked = Boolean(txn.linkedTransactionId && txn.linkedAccountId);
    editIsTransferInput.checked = isLinked;
    if (isLinked) {
      updateTransferAccountOptions(editTransferAccountInput, editTransferAccountLabel, editAccountInput ? editAccountInput.value : activeAccountId);
      editTransferAccountInput.value = txn.linkedAccountId;
      editTransferAccountLabel.classList.remove('hidden');
    } else {
      editTransferAccountLabel.classList.add('hidden');
    }
  
  editTransactionModal.hidden = false;
  editTransactionModal.setAttribute('aria-hidden', 'false');
  editDateInput.focus();
}

function closeEditTransactionModal(options = {}) {
  const keepEditingTransactionId = Boolean(options.keepEditingTransactionId);
  const keepEditingOccurrenceDate = Boolean(options.keepEditingOccurrenceDate);
  const keepEditingAccountId = Boolean(options.keepEditingAccountId);
  if (!keepEditingTransactionId) {
    editingTransactionId = null;
  }
  if (!keepEditingOccurrenceDate) {
    editingOccurrenceDate = null;
  }
  if (!keepEditingAccountId) {
    editingTransactionAccountId = null;
  }
  editTransactionModal.hidden = true;
  editTransactionModal.setAttribute('aria-hidden', 'true');
}

editCancel.addEventListener("click", closeEditTransactionModal);

editTransactionForm.addEventListener("submit", (event) => {
  event.preventDefault();
  
  if (!editingTransactionId) return;

  const editedDate = editDateInput.value;
  const editedPayee = editPayeeInput.value.trim();
  const editedDescription = editDescriptionInput.value.trim();
  const editedNotes = editNotesInput.value.trim();
  const editedRecurrence = editRecurrenceInput.value;
  const rawEditedAmount = Number(editAmountInput.value);
  const editedTransactionType = editTransactionTypeInput && editTransactionTypeInput.value === "income" ? "income" : "expense";
  const editedAmountMagnitude = Math.abs(rawEditedAmount);
  const editedAmount = editedTransactionType === "expense" ? -editedAmountMagnitude : editedAmountMagnitude;
  const editedColor = normalizeTransactionColor(editColorInput ? editColorInput.value : DEFAULT_TRANSACTION_COLOR);
  const editedRecurrenceEndDateValue = editRecurrenceEndDateInput ? editRecurrenceEndDateInput.value : "";
  const editedMoveWeekendToFriday = isRecurringRecurrence(editedRecurrence) && editWeekendMoveToFridayInput
    ? editWeekendMoveToFridayInput.checked
    : false;

  const editDateValidationMessage = setEditDateValidationHint({ showRequiredWhenEmpty: true });
  const editDescriptionValidationMessage = setEditDescriptionValidationHint({ showRequiredWhenEmpty: true });
  const editAmountValidationMessage = setEditAmountValidationHint({ showRequiredWhenEmpty: true });
  const editRecurrenceEndDateValidationMessage = setEditRecurrenceEndDateValidationHint();

  if (editDateValidationMessage || editDescriptionValidationMessage || editAmountValidationMessage || editRecurrenceEndDateValidationMessage) {
    if (editDateValidationMessage) {
      editDateInput.focus();
      return;
    }

    if (editDescriptionValidationMessage) {
      editDescriptionInput.focus();
      return;
    }

    if (editRecurrenceEndDateValidationMessage) {
      editRecurrenceEndDateInput.focus();
      return;
    }

    editAmountInput.focus();
    return;
  }
  
  const txn = transactions.find(t => t.id === editingTransactionId);
  if (!txn) return;

  // Check if this is a recurring transaction
  const isRecurring = txn.recurrence && txn.recurrence !== 'one-time' && txn.recurrence !== 'none';
  const editedRecurrenceEndDate = isRecurringRecurrence(editedRecurrence) && editedRecurrenceEndDateValue
    ? editedRecurrenceEndDateValue
    : null;
  
  // Collect form data
  pendingEditData = {
    date: editDateInput.value,
    seriesSplitDate: editingOccurrenceDate || editDateInput.value,
    payee: editPayeeInput.value.trim(),
    description: editDescriptionInput.value.trim(),
    amount: editedAmount,
    color: editedColor,
    recurrence: editRecurrenceInput.value,
    recurrenceEndDate: editedRecurrenceEndDate,
    moveWeekendToFriday: editedMoveWeekendToFriday,
    notes: editNotesInput.value.trim(),
    isTransfer: editIsTransferInput.checked,
    transferToAccountId: editTransferAccountInput.value,
    accountId: editAccountInput ? editAccountInput.value : activeAccountId,
    sourceAccountId: editingTransactionAccountId || activeAccountId,
    wasLinked: Boolean(txn.linkedTransactionId && txn.linkedAccountId)
  };

  // If recurring, show the modal to ask how to apply changes
  if (isRecurring) {
    closeEditTransactionModal({
      keepEditingTransactionId: true,
      keepEditingOccurrenceDate: true,
      keepEditingAccountId: true
    });
    editRecurringModal.hidden = false;
    editRecurringModal.setAttribute('aria-hidden', 'false');
    return;
  }
  
  // Otherwise, apply the edit directly
  applyEditToTransaction(editingTransactionId, pendingEditData, false);
});

// Modal handlers for editing recurring transactions
if (editRecurringCancel) {
  editRecurringCancel.addEventListener('click', () => {
    editRecurringModal.hidden = true;
    editRecurringModal.setAttribute('aria-hidden', 'true');
    editingTransactionId = null;
    editingOccurrenceDate = null;
    pendingEditData = null;
  });
}

if (editAllOccurrencesBtn) {
  editAllOccurrencesBtn.addEventListener('click', () => {
    editRecurringModal.hidden = true;
    editRecurringModal.setAttribute('aria-hidden', 'true');
    applyEditToTransaction(editingTransactionId, pendingEditData, true);
  });
}

if (editThisOnlyBtn) {
  editThisOnlyBtn.addEventListener('click', () => {
    editRecurringModal.hidden = true;
    editRecurringModal.setAttribute('aria-hidden', 'true');
    applyEditToTransaction(editingTransactionId, pendingEditData, false);
  });
}

// Function to apply edit to transaction(s)
function applyEditToTransaction(transactionId, editData, applyToAll) {
  const txn = transactions.find(t => t.id === transactionId);
  if (!txn) return;
  
  const wasLinked = editData.wasLinked;
  const isTransfer = editData.isTransfer;
  const transferToAccountId = editData.transferToAccountId;
  const sourceAccountId = editData.sourceAccountId || activeAccountId;
  const targetAccountId = editData.accountId || sourceAccountId;
  const sourceAccount = accounts.find((acc) => acc.id === sourceAccountId);
  const targetAccount = accounts.find((acc) => acc.id === targetAccountId);

  if (!sourceAccount || !targetAccount) {
    alert("Please select a valid account.");
    return;
  }

  const moveEditedTransaction = (editedTxn) => {
    if (sourceAccountId === targetAccountId) {
      return;
    }

    transactions = transactions.filter((item) => item.id !== editedTxn.id);
    sourceAccount.transactions = (sourceAccount.transactions || []).filter((item) => item.id !== editedTxn.id);
    targetAccount.transactions = targetAccount.transactions || [];
    if (!targetAccount.transactions.some((item) => item.id === editedTxn.id)) {
      targetAccount.transactions.push(editedTxn);
    }
    saveAccounts();
  };
  
  // If applyToAll is true and it's a recurring transaction, update the base transaction
  // which will affect all future generated instances
  if (applyToAll) {
    // Find the base recurring transaction (the one without isRecurringInstance flag)
    const baseId = txn.isRecurringInstance ? txn.id.split('-')[0] : txn.id;
    const baseTxn = transactions.find(t => t.id === baseId && !t.isRecurringInstance);
    
    if (baseTxn) {
      const splitFromDate = editData.seriesSplitDate || editData.date;
      const isRecurringSeries = baseTxn.recurrence && baseTxn.recurrence !== 'one-time' && baseTxn.recurrence !== 'none';
      const shouldSplitForFutureOnly = isRecurringSeries && splitFromDate > baseTxn.date;

      if (shouldSplitForFutureOnly) {
        const splitEndDate = getLastOccurrenceBeforeDate(baseTxn.date, baseTxn.recurrence, splitFromDate) || baseTxn.date;
        baseTxn.recurrenceEndDate = splitEndDate;

        // Keep old linked series for past only
        if (baseTxn.linkedTransactionId && baseTxn.linkedAccountId) {
          const linkedAccount = accounts.find(acc => acc.id === baseTxn.linkedAccountId);
          const linkedTxn = linkedAccount?.transactions?.find(t => t.id === baseTxn.linkedTransactionId);
          if (linkedTxn) {
            linkedTxn.recurrenceEndDate = splitEndDate;
            saveAccounts();
          }
        }

        const futureTxn = {
          id: generateUuid(),
          date: editData.date,
          payee: editData.payee,
          description: editData.description,
          amount: editData.amount,
          color: editData.color,
          recurrence: editData.recurrence,
          moveWeekendToFriday: editData.moveWeekendToFriday,
          notes: editData.notes,
          excludedDates: [],
          recurrenceEndDate: editData.recurrenceEndDate,
          linkedTransactionId: null,
          linkedAccountId: null,
        };

        if (isTransfer) {
          if (!transferToAccountId) {
            alert("Please select an account to transfer to.");
            return;
          }

          const linkedId = generateUuid();
          futureTxn.linkedTransactionId = linkedId;
          futureTxn.linkedAccountId = transferToAccountId;

          const targetAccount = accounts.find(acc => acc.id === transferToAccountId);
          if (targetAccount) {
            const linkedTransaction = {
              id: linkedId,
              date: editData.date,
              description: editData.description,
              payee: editData.payee,
              notes: editData.notes,
              amount: -editData.amount,
              color: editData.color,
              recurrence: editData.recurrence,
              moveWeekendToFriday: editData.moveWeekendToFriday,
              linkedTransactionId: futureTxn.id,
              linkedAccountId: targetAccountId,
              excludedDates: [],
              recurrenceEndDate: editData.recurrenceEndDate,
            };
            targetAccount.transactions = targetAccount.transactions || [];
            targetAccount.transactions.push(linkedTransaction);
            saveAccounts();
          }
        }

        if (sourceAccountId === targetAccountId) {
          transactions.push(futureTxn);
        } else {
          targetAccount.transactions = targetAccount.transactions || [];
          targetAccount.transactions.push(futureTxn);
          saveAccounts();
        }
      } else {
      // Handle unlinking
      if (wasLinked && !isTransfer) {
        deleteLinkedTransaction(baseTxn.linkedTransactionId, baseTxn.linkedAccountId);
        baseTxn.linkedTransactionId = null;
        baseTxn.linkedAccountId = null;
      }
      
      // Handle new linking
      if (!wasLinked && isTransfer) {
        if (!transferToAccountId) {
          alert("Please select an account to transfer to.");
          return;
        }
        const linkedId = generateUuid();
        baseTxn.linkedTransactionId = linkedId;
        baseTxn.linkedAccountId = transferToAccountId;
        
        const targetAccount = accounts.find(acc => acc.id === transferToAccountId);
        if (targetAccount) {
          const linkedTransaction = {
            id: linkedId,
            date: editData.date,
            description: editData.description,
            payee: editData.payee,
            notes: editData.notes,
            amount: -editData.amount,
            color: editData.color,
            recurrence: editData.recurrence,
            moveWeekendToFriday: editData.moveWeekendToFriday,
            recurrenceEndDate: editData.recurrenceEndDate,
            linkedTransactionId: baseTxn.id,
            linkedAccountId: targetAccountId,
          };
          targetAccount.transactions = targetAccount.transactions || [];
          targetAccount.transactions.push(linkedTransaction);
          saveAccounts();
        }
      }
      
      // Handle change in linked account
      if (wasLinked && isTransfer && baseTxn.linkedAccountId !== transferToAccountId) {
        deleteLinkedTransaction(baseTxn.linkedTransactionId, baseTxn.linkedAccountId);
        
        const linkedId = generateUuid();
        baseTxn.linkedTransactionId = linkedId;
        baseTxn.linkedAccountId = transferToAccountId;
        
        const targetAccount = accounts.find(acc => acc.id === transferToAccountId);
        if (targetAccount) {
          const linkedTransaction = {
            id: linkedId,
            date: editData.date,
            description: editData.description,
            payee: editData.payee,
            notes: editData.notes,
            amount: -editData.amount,
            color: editData.color,
            recurrence: editData.recurrence,
            moveWeekendToFriday: editData.moveWeekendToFriday,
            recurrenceEndDate: editData.recurrenceEndDate,
            linkedTransactionId: baseTxn.id,
            linkedAccountId: targetAccountId,
          };
          targetAccount.transactions = targetAccount.transactions || [];
          targetAccount.transactions.push(linkedTransaction);
          saveAccounts();
        }
      }
      
      // Update base transaction properties
      baseTxn.date = editData.date;
      baseTxn.payee = editData.payee;
      baseTxn.description = editData.description;
      baseTxn.amount = editData.amount;
      baseTxn.color = editData.color;
      baseTxn.recurrence = editData.recurrence;
      baseTxn.recurrenceEndDate = editData.recurrenceEndDate;
      baseTxn.moveWeekendToFriday = editData.moveWeekendToFriday;
      baseTxn.notes = editData.notes;
      moveEditedTransaction(baseTxn);
      
      // Update linked transaction if it exists
      if (baseTxn.linkedTransactionId && baseTxn.linkedAccountId) {
        updateLinkedTransaction(baseTxn, targetAccountId);
      }
      }
    }
  } else {
    const isRecurringSeries = txn.recurrence && txn.recurrence !== 'one-time' && txn.recurrence !== 'none';

    if (!isRecurringSeries) {
      const previousLinkedTransactionId = txn.linkedTransactionId;
      const previousLinkedAccountId = txn.linkedAccountId;

      txn.date = editData.date;
      txn.payee = editData.payee;
      txn.description = editData.description;
      txn.amount = editData.amount;
      txn.color = editData.color;
      txn.notes = editData.notes;

      if (wasLinked && !isTransfer) {
        deleteLinkedTransaction(previousLinkedTransactionId, previousLinkedAccountId);
        txn.linkedTransactionId = null;
        txn.linkedAccountId = null;
      }

      if (!wasLinked && isTransfer) {
        if (!transferToAccountId) {
          alert("Please select an account to transfer to.");
          return;
        }

        const linkedId = generateUuid();
        txn.linkedTransactionId = linkedId;
        txn.linkedAccountId = transferToAccountId;

        const transferTargetAccount = accounts.find(acc => acc.id === transferToAccountId);
        if (transferTargetAccount) {
          const linkedTransaction = {
            id: linkedId,
            date: editData.date,
            description: editData.description,
            payee: editData.payee,
            notes: editData.notes,
            amount: -editData.amount,
            color: editData.color,
            recurrence: 'one-time',
            moveWeekendToFriday: false,
            recurrenceEndDate: null,
            linkedTransactionId: txn.id,
            linkedAccountId: targetAccountId,
          };
          transferTargetAccount.transactions = transferTargetAccount.transactions || [];
          transferTargetAccount.transactions.push(linkedTransaction);
          saveAccounts();
        }
      }

      if (wasLinked && isTransfer && previousLinkedAccountId !== transferToAccountId) {
        deleteLinkedTransaction(previousLinkedTransactionId, previousLinkedAccountId);

        const linkedId = generateUuid();
        txn.linkedTransactionId = linkedId;
        txn.linkedAccountId = transferToAccountId;

        const transferTargetAccount = accounts.find(acc => acc.id === transferToAccountId);
        if (transferTargetAccount) {
          const linkedTransaction = {
            id: linkedId,
            date: editData.date,
            description: editData.description,
            payee: editData.payee,
            notes: editData.notes,
            amount: -editData.amount,
            color: editData.color,
            recurrence: 'one-time',
            moveWeekendToFriday: false,
            recurrenceEndDate: null,
            linkedTransactionId: txn.id,
            linkedAccountId: targetAccountId,
          };
          transferTargetAccount.transactions = transferTargetAccount.transactions || [];
          transferTargetAccount.transactions.push(linkedTransaction);
          saveAccounts();
        }
      }

      if (wasLinked && isTransfer && previousLinkedAccountId === transferToAccountId) {
        txn.linkedTransactionId = previousLinkedTransactionId;
        txn.linkedAccountId = previousLinkedAccountId;
      }

      if (sourceAccountId !== targetAccountId) {
        transactions = transactions.filter((item) => item.id !== txn.id);
        sourceAccount.transactions = (sourceAccount.transactions || []).filter((item) => item.id !== txn.id);
        targetAccount.transactions = targetAccount.transactions || [];
        if (!targetAccount.transactions.some((item) => item.id === txn.id)) {
          targetAccount.transactions.push(txn);
        }
        saveAccounts();
      }

      if (txn.linkedTransactionId && txn.linkedAccountId) {
        updateLinkedTransaction(txn, targetAccountId);
      }

      if (editData.payee) payeeHistory = addToHistory(editData.payee, payeeHistory);
      if (editData.description) descriptionHistory = addToHistory(editData.description, descriptionHistory);
      if (Math.abs(editData.amount) > 0) amountHistory = addToHistory(formatAmountForHistory(editData.amount), amountHistory);
      saveEntryHistories();

      commitTransactions(transactions);
      closeEditTransactionModal();
      showToast({ message: "Transaction updated successfully.", type: "success" });
      pendingEditData = null;
      return;
    }

    // Apply to this occurrence only - create exclusion for recurring instances
    if (txn.isRecurringInstance) {
      // Find the base transaction
      const baseId = txn.id.split('-')[0];
      const baseTxn = transactions.find(t => t.id === baseId && !t.isRecurringInstance);
      
      if (baseTxn) {
        // Add this date to excluded dates
        if (!baseTxn.excludedDates) {
          baseTxn.excludedDates = [];
        }
        if (!baseTxn.excludedDates.includes(txn.date)) {
          baseTxn.excludedDates.push(txn.date);
        }
      }
      
      // Create a new one-time transaction with the edited values
      const newTxn = {
        id: generateUuid(),
        date: editData.date,
        payee: editData.payee,
        description: editData.description,
        amount: editData.amount,
        color: editData.color,
        recurrence: 'one-time',
        moveWeekendToFriday: false,
        recurrenceEndDate: null,
        notes: editData.notes
      };
      
      // Handle transfer for new transaction
      if (isTransfer) {
        if (!transferToAccountId) {
          alert("Please select an account to transfer to.");
          return;
        }
        const linkedId = generateUuid();
        newTxn.linkedTransactionId = linkedId;
        newTxn.linkedAccountId = transferToAccountId;
        
        const targetAccount = accounts.find(acc => acc.id === transferToAccountId);
        if (targetAccount) {
          const linkedTransaction = {
            id: linkedId,
            date: editData.date,
            description: editData.description,
            payee: editData.payee,
            notes: editData.notes,
            amount: -editData.amount,
            color: editData.color,
            recurrence: 'one-time',
            moveWeekendToFriday: false,
            recurrenceEndDate: null,
            linkedTransactionId: newTxn.id,
            linkedAccountId: targetAccountId,
          };
          targetAccount.transactions = targetAccount.transactions || [];
          targetAccount.transactions.push(linkedTransaction);
          saveAccounts();
        }
      }

      if (sourceAccountId === targetAccountId) {
        transactions.push(newTxn);
      } else {
        targetAccount.transactions = targetAccount.transactions || [];
        targetAccount.transactions.push(newTxn);
        saveAccounts();
      }
    } else {
      // It's a base recurring transaction - for "this occurrence only":
      // exclude this occurrence date and create a new one-time transaction,
      // leaving the base series intact.
      const occurrenceDate = editData.seriesSplitDate || txn.date;

      if (!txn.excludedDates) {
        txn.excludedDates = [];
      }
      if (!txn.excludedDates.includes(occurrenceDate)) {
        txn.excludedDates.push(occurrenceDate);
      }

      // Create a new one-time transaction with the edited values
      const newTxn = {
        id: generateUuid(),
        date: editData.date,
        payee: editData.payee,
        description: editData.description,
        amount: editData.amount,
        color: editData.color,
        recurrence: 'one-time',
        moveWeekendToFriday: false,
        recurrenceEndDate: null,
        notes: editData.notes
      };

      // Handle transfer for new transaction
      if (isTransfer) {
        if (!transferToAccountId) {
          alert("Please select an account to transfer to.");
          return;
        }
        const linkedId = generateUuid();
        newTxn.linkedTransactionId = linkedId;
        newTxn.linkedAccountId = transferToAccountId;

        const targetAccount = accounts.find(acc => acc.id === transferToAccountId);
        if (targetAccount) {
          const linkedTransaction = {
            id: linkedId,
            date: editData.date,
            description: editData.description,
            payee: editData.payee,
            notes: editData.notes,
            amount: -editData.amount,
            color: editData.color,
            recurrence: 'one-time',
            moveWeekendToFriday: false,
            recurrenceEndDate: null,
            linkedTransactionId: newTxn.id,
            linkedAccountId: targetAccountId,
          };
          targetAccount.transactions = targetAccount.transactions || [];
          targetAccount.transactions.push(linkedTransaction);
          saveAccounts();
        }
      }

      if (sourceAccountId === targetAccountId) {
        transactions.push(newTxn);
      } else {
        targetAccount.transactions = targetAccount.transactions || [];
        targetAccount.transactions.push(newTxn);
        saveAccounts();
      }
    }
  }
  
  // Track payee and description in history
  if (editData.payee) payeeHistory = addToHistory(editData.payee, payeeHistory);
  if (editData.description) descriptionHistory = addToHistory(editData.description, descriptionHistory);
  if (Math.abs(editData.amount) > 0) amountHistory = addToHistory(formatAmountForHistory(editData.amount), amountHistory);
  saveEntryHistories();
  
  commitTransactions(transactions);
  closeEditTransactionModal();
  showToast({ message: "Transaction updated successfully.", type: "success" });
  pendingEditData = null;
}

// Initialize
// Initialize
populateYearSelect();
yearSelect.value = currentMonth.getFullYear();
monthSelect.value = currentMonth.getMonth();

function focusEntryFieldAfterDatePick() {
  if (descriptionInput.value.trim()) {
    amountInput.focus();
    return;
  }

  descriptionInput.focus();
}

// Existing accounts without a name (or, once email sign-in is on, a verified email) are asked to add them.
function promptForProfile(authData) {
  const modal = document.getElementById('profileModal');
  if (!modal || sessionStorage.getItem('finance-calendar-profile-dismissed') === 'true') {
    return;
  }

  const form = document.getElementById('profileForm');
  const firstNameInput = document.getElementById('profileFirstNameInput');
  const lastNameInput = document.getElementById('profileLastNameInput');
  const emailLabel = document.getElementById('profileEmailLabel');
  const emailInput = document.getElementById('profileEmailInput');
  const codeLabel = document.getElementById('profileCodeLabel');
  const codeInput = document.getElementById('profileCodeInput');
  const message = document.getElementById('profileMessage');
  const submitBtn = document.getElementById('profileSubmitBtn');
  const laterBtn = document.getElementById('profileLaterBtn');

  const needsEmail = Boolean(authData.emailVerificationAvailable && !authData.profile.email);
  let codeSent = false;

  firstNameInput.value = authData.profile.firstName;
  lastNameInput.value = authData.profile.lastName;
  emailLabel.classList.toggle('hidden', !needsEmail);
  emailInput.required = needsEmail;
  message.textContent = '';

  const closeModal = () => {
    modal.setAttribute('hidden', '');
    modal.setAttribute('aria-hidden', 'true');
  };

  const postJson = async (method, path, body) => {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'include'
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(data.error || 'Something went wrong. Please try again.');
    }
    return data;
  };

  laterBtn.onclick = () => {
    sessionStorage.setItem('finance-calendar-profile-dismissed', 'true');
    closeModal();
  };

  form.onsubmit = async (event) => {
    event.preventDefault();
    submitBtn.disabled = true;
    message.textContent = '';

    try {
      if (codeSent) {
        await postJson('POST', '/profile/email/verify', { code: codeInput.value });
        closeModal();
        showToast({ message: 'Profile saved. Your email is verified.', type: 'success' });
        return;
      }

      const firstName = firstNameInput.value.trim();
      const lastName = lastNameInput.value.trim();
      await postJson('PUT', '/profile', { firstName, lastName });

      const usernameDisplay = document.getElementById('usernameDisplay');
      if (usernameDisplay) {
        usernameDisplay.textContent = `Logged in as: ${firstName} ${lastName}`;
      }

      if (!needsEmail) {
        closeModal();
        showToast({ message: 'Profile saved.', type: 'success' });
        return;
      }

      await postJson('POST', '/profile/email/request-code', { email: emailInput.value.trim() });
      codeSent = true;
      emailInput.readOnly = true;
      codeLabel.classList.remove('hidden');
      codeInput.required = true;
      codeInput.focus();
      submitBtn.textContent = 'Verify email';
      message.textContent = `We sent a 6-digit code to ${emailInput.value.trim()}. Enter it above.`;
    } catch (error) {
      message.textContent = error.message;
    } finally {
      submitBtn.disabled = false;
    }
  };

  modal.removeAttribute('hidden');
  modal.setAttribute('aria-hidden', 'false');
  (firstNameInput.value ? (lastNameInput.value ? emailInput : lastNameInput) : firstNameInput).focus();
}

async function initialize() {
  try {
    loadSidebarNotepads();
    // Check authentication first
    const authResponse = await fetch(`${API_BASE_URL}/auth/status`, {
      credentials: 'include'
    });
    const authData = await authResponse.json();
    
    if (!authData.authenticated) {
      window.location.href = '/login.html';
      return;
    }
    
    // Display name (falls back to the username for accounts without a name yet)
    const usernameDisplay = document.getElementById('usernameDisplay');
    const profileName = authData.profile
      ? `${authData.profile.firstName} ${authData.profile.lastName}`.trim()
      : '';
    if (usernameDisplay) {
      usernameDisplay.textContent = `Logged in as: ${profileName || authData.username}`;
    }

    if (authData.profile && !authData.profileComplete) {
      promptForProfile(authData);
    }

    const adminConsoleLink = document.getElementById('adminConsoleLink');
    if (adminConsoleLink) {
      adminConsoleLink.hidden = !authData.isAdmin;
    }
    
    // Verify API connectivity first
    console.log(`Attempting to connect to API at: ${API_BASE_URL}`);
    try {
      const healthCheck = await fetch(`${API_BASE_URL}/health`);
      if (!healthCheck.ok) {
        console.warn('Health check failed:', healthCheck.status);
      } else {
        console.log('API health check passed');
      }
    } catch (healthErr) {
      console.error('API health check failed:', healthErr);
      showToast({
        message: `Cannot connect to server at ${API_BASE_URL}. Make sure the server is running.`,
        type: 'error'
      });
    }
    
    // Load accounts from API (null means the request failed, which must never look like "no accounts")
    const loadedAccounts = await loadAccountsFromAPI();
    if (loadedAccounts === null) {
      showToast({ message: 'Could not load your data, so nothing was changed. Please refresh the page.', type: 'error' });
      return;
    }
    accounts = loadedAccounts;
    rememberSavedAccounts();
    
    // Load active account ID
    activeAccountId = await loadActiveAccountIdFromAPI();
    
    // Initialize default account if none exists
    if (accounts.length === 0) {
      const defaultAccount = {
        id: generateUuid(),
        name: "Main Account",
        transactions: []
      };
      accounts = [defaultAccount];
      activeAccountId = defaultAccount.id;
      await saveAccountsToAPI();
      await saveActiveAccountIdToAPI();
    }
    
    // Ensure active account is valid
    if (!accounts.find(acc => acc.id === activeAccountId)) {
      activeAccountId = accounts[0]?.id || null;
      await saveActiveAccountIdToAPI();
    }
    
    // Load transactions and entry histories for active account
    transactions = loadTransactions();
    await loadEntryHistories();
    
    // Initialize UI
    if (dateInput) dateInput.value = selectedDateKey;
    if (colorInput) colorInput.value = DEFAULT_TRANSACTION_COLOR;
    updateRecurrenceEndDateFieldVisibility();
    setRecurrenceEndDateValidationHint();
    if (transferAccountInput) updateTransferAccountOptions(transferAccountInput, transferAccountLabel);
    if (editAccountInput) updateAccountOptions(editAccountInput, activeAccountId);
    if (editTransferAccountInput) {
      updateTransferAccountOptions(
        editTransferAccountInput,
        editTransferAccountLabel,
        editAccountInput ? editAccountInput.value : activeAccountId
      );
    }
    renderSidebarNotepads();
    
    render();
  } catch (error) {
    console.error('Error during initialization:', error);
    showToast({ message: 'Failed to load data. Please refresh the page.', type: 'error' });
  }
}

// Start initialization once DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initialize);
} else {
  // DOM is already loaded
  initialize();
}
