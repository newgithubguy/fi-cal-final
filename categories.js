const API_BASE_URL = '/api';

const timeRangeSelect = document.getElementById("timeRange");
const yearSelect = document.getElementById("yearSelect");
const monthSelect = document.getElementById("monthSelect");
const viewModeRadios = document.querySelectorAll('input[name="viewMode"]');
const timeRangeControls = document.getElementById("timeRangeControls");
const monthSelectorControls = document.getElementById("monthSelectorControls");
const totalIncomeDisplay = document.getElementById("totalIncome");
const totalExpensesDisplay = document.getElementById("totalExpenses");
const netAmountDisplay = document.getElementById("netAmount");
const refreshDataBtn = document.getElementById("refreshDataBtn");
const expensesList = document.getElementById("expensesList");
const incomeList = document.getElementById("incomeList");
const groupBySelect = document.getElementById("groupBySelect");
const expensesHeading = document.getElementById("expensesHeading");
const incomeHeading = document.getElementById("incomeHeading");

let expensesChart = null;
let incomeChart = null;
let accounts = [];
let activeAccountId = null;
let transactions = [];
let viewMode = "timeRange";
let groupBy = "description";

const DEFAULT_EXPENSE_COLORS = [
  '#ef4444', '#f97316', '#f59e0b', '#eab308', '#84cc16',
  '#22c55e', '#10b981', '#14b8a6', '#06b6d4', '#0ea5e9',
  '#3b82f6', '#6366f1', '#8b5cf6', '#a855f7', '#d946ef',
  '#ec4899', '#f43f5e'
];

const DEFAULT_INCOME_COLORS = [
  '#10b981', '#14b8a6', '#06b6d4', '#0ea5e9', '#3b82f6',
  '#6366f1', '#8b5cf6', '#a855f7', '#22c55e', '#84cc16',
  '#eab308', '#f59e0b', '#f97316', '#ef4444', '#ec4899'
];

function themeColor(name, fallback) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function normalizeColor(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return trimmed.toLowerCase();
  }

  return null;
}

async function loadAccountsFromAPI() {
  try {
    const response = await fetch(`${API_BASE_URL}/accounts`, { credentials: 'include' });
    if (!response.ok) {
      throw new Error('Failed to load accounts');
    }
    const loadedAccounts = await response.json();
    return loadedAccounts.map((account) => ({
      ...account,
      transactions: (account.transactions || []).filter((txn) => !txn.isRecurringInstance),
    }));
  } catch (error) {
    console.error('Error loading accounts:', error);
    return [];
  }
}

async function loadActiveAccountIdFromAPI() {
  try {
    const response = await fetch(`${API_BASE_URL}/active-account`, { credentials: 'include' });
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

function selectActiveAccountTransactions() {
  const activeAccount = accounts.find(acc => acc.id === activeAccountId) || accounts[0];
  if (!activeAccount || !Array.isArray(activeAccount.transactions)) {
    return [];
  }
  return activeAccount.transactions;
}

function toDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatCurrency(value) {
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  }).format(value);
}

function atStartOfDay(date) {
  const normalized = new Date(date);
  normalized.setHours(0, 0, 0, 0);
  return normalized;
}

function getRangeDates(days) {
  const endDate = atStartOfDay(new Date());
  const startDate = new Date(endDate);

  // "Last Year" should represent a true year-back window, not a fixed 365-day slice.
  if (days === 365) {
    startDate.setFullYear(startDate.getFullYear() - 1);
    return { startDate, endDate };
  }

  startDate.setDate(startDate.getDate() - (days - 1));
  return { startDate, endDate };
}

function getDaysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function addMonthsClamped(baseDate, monthsToAdd, preferredDay) {
  const result = new Date(baseDate);
  const targetMonth = result.getMonth() + monthsToAdd;
  const targetYear = result.getFullYear() + Math.floor(targetMonth / 12);
  const normalizedMonth = ((targetMonth % 12) + 12) % 12;
  const maxDay = getDaysInMonth(targetYear, normalizedMonth);
  result.setFullYear(targetYear, normalizedMonth, Math.min(preferredDay, maxDay));
  return result;
}

function getNextRecurrenceDate(dateStr, recurrence, preferredDay = null) {
  const date = new Date(dateStr + 'T00:00:00');
  const anchorDay = preferredDay !== null ? preferredDay : date.getDate();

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
      date.setTime(addMonthsClamped(date, 1, anchorDay).getTime());
      break;
    case 'quarterly':
      date.setTime(addMonthsClamped(date, 3, anchorDay).getTime());
      break;
    case 'yearly': {
      const yr = date.getFullYear() + 1;
      const mo = date.getMonth();
      date.setFullYear(yr, mo, Math.min(anchorDay, getDaysInMonth(yr, mo)));
      break;
    }
    default:
      return null;
  }

  return toDateKey(date);
}

function expandRecurringTransactions(startDate, endDate) {
  const expanded = [];
  const startKey = toDateKey(startDate);
  const endKey = toDateKey(endDate);
  
  for (const txn of transactions) {
    const excludedDates = new Set(Array.isArray(txn.excludedDates) ? txn.excludedDates : []);
    const recurrenceEndDate = typeof txn.recurrenceEndDate === 'string' ? txn.recurrenceEndDate : null;

    // Add the original transaction if it's in range
    if (txn.date >= startKey && txn.date <= endKey && !excludedDates.has(txn.date)) {
      expanded.push(txn);
    }
    
    // If it's recurring, generate instances
    if (txn.recurrence && txn.recurrence !== 'one-time') {
      const anchorDay = new Date(txn.date + 'T00:00:00').getDate();
      let currentDate = txn.date;

      // Generate recurring instances
      while (true) {
        const nextDate = getNextRecurrenceDate(currentDate, txn.recurrence, anchorDay);
        if (!nextDate || nextDate > endKey) break;
        if (recurrenceEndDate && nextDate > recurrenceEndDate) break;

        if (nextDate >= startKey && !excludedDates.has(nextDate)) {
          expanded.push({
            ...txn,
            id: `${txn.id}-recur-${nextDate}`,
            date: nextDate,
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

function selectCategoryColorsByAmount(categoryColorWeights) {
  const categoryColors = new Map();

  for (const [category, colorWeights] of categoryColorWeights.entries()) {
    let selectedColor = null;
    let maxWeight = -1;

    for (const [color, weight] of colorWeights.entries()) {
      if (weight > maxWeight) {
        maxWeight = weight;
        selectedColor = color;
      }
    }

    if (selectedColor) {
      categoryColors.set(category, selectedColor);
    }
  }

  return categoryColors;
}

function prepareCategoryData(days) {
  const { startDate, endDate } = getRangeDates(days);

  const allTransactions = expandRecurringTransactions(startDate, endDate);
  
  const expensesByCategory = new Map();
  const incomeByCategory = new Map();
  const expenseColorWeights = new Map();
  const incomeColorWeights = new Map();
  let totalIncome = 0;
  let totalExpenses = 0;
  
  for (const txn of allTransactions) {
    const category = groupBy === 'merchant'
      ? (txn.payee || 'Unknown')
      : (txn.description || 'Uncategorized');
    const amount = Math.abs(txn.amount);
    const color = normalizeColor(txn.color);
    
    if (txn.amount < 0) {
      // Expense
      expensesByCategory.set(category, (expensesByCategory.get(category) || 0) + amount);
      if (color) {
        const colorWeights = expenseColorWeights.get(category) || new Map();
        colorWeights.set(color, (colorWeights.get(color) || 0) + amount);
        expenseColorWeights.set(category, colorWeights);
      }
      totalExpenses += amount;
    } else if (txn.amount > 0) {
      // Income
      incomeByCategory.set(category, (incomeByCategory.get(category) || 0) + amount);
      if (color) {
        const colorWeights = incomeColorWeights.get(category) || new Map();
        colorWeights.set(color, (colorWeights.get(color) || 0) + amount);
        incomeColorWeights.set(category, colorWeights);
      }
      totalIncome += amount;
    }
  }
  
  return {
    expensesByCategory,
    incomeByCategory,
    expenseCategoryColors: selectCategoryColorsByAmount(expenseColorWeights),
    incomeCategoryColors: selectCategoryColorsByAmount(incomeColorWeights),
    totalIncome,
    totalExpenses,
  };
}

function prepareMonthCategoryData(year, month) {
  const startDate = new Date(year, month, 1);
  const endDate = new Date(year, month + 1, 0);
  
  const allTransactions = expandRecurringTransactions(startDate, endDate);
  
  const expensesByCategory = new Map();
  const incomeByCategory = new Map();
  const expenseColorWeights = new Map();
  const incomeColorWeights = new Map();
  let totalIncome = 0;
  let totalExpenses = 0;
  
  for (const txn of allTransactions) {
    const category = groupBy === 'merchant'
      ? (txn.payee || 'Unknown')
      : (txn.description || 'Uncategorized');
    const amount = Math.abs(txn.amount);
    const color = normalizeColor(txn.color);
    
    if (txn.amount < 0) {
      // Expense
      expensesByCategory.set(category, (expensesByCategory.get(category) || 0) + amount);
      if (color) {
        const colorWeights = expenseColorWeights.get(category) || new Map();
        colorWeights.set(color, (colorWeights.get(color) || 0) + amount);
        expenseColorWeights.set(category, colorWeights);
      }
      totalExpenses += amount;
    } else if (txn.amount > 0) {
      // Income
      incomeByCategory.set(category, (incomeByCategory.get(category) || 0) + amount);
      if (color) {
        const colorWeights = incomeColorWeights.get(category) || new Map();
        colorWeights.set(color, (colorWeights.get(color) || 0) + amount);
        incomeColorWeights.set(category, colorWeights);
      }
      totalIncome += amount;
    }
  }
  
  return {
    expensesByCategory,
    incomeByCategory,
    expenseCategoryColors: selectCategoryColorsByAmount(expenseColorWeights),
    incomeCategoryColors: selectCategoryColorsByAmount(incomeColorWeights),
    totalIncome,
    totalExpenses,
  };
}

function populateYearSelect() {
  const years = new Set();
  const currentYear = new Date().getFullYear();
  const maxYear = 2299;
  
  // Add current year range through configured maximum year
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

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderCategoryList(container, categoryMap, total) {
  if (categoryMap.size === 0) {
    container.innerHTML = '<p class="empty-message">No transactions found</p>';
    return;
  }
  
  // Sort by amount descending
  const sorted = Array.from(categoryMap.entries()).sort((a, b) => b[1] - a[1]);
  
  let html = '<div class="category-breakdown">';
  for (const [category, amount] of sorted) {
    const percentage = total > 0 ? (amount / total * 100).toFixed(1) : 0;
    html += `
      <div class="category-row">
        <div class="category-info">
          <span class="category-name">${escapeHtml(category)}</span>
          <span class="category-amount">${formatCurrency(amount)}</span>
        </div>
        <div class="category-bar-container">
          <div class="category-bar" style="width: ${percentage}%"></div>
          <span class="category-percentage">${percentage}%</span>
        </div>
      </div>
    `;
  }
  html += '</div>';
  
  container.innerHTML = html;
}

function updateCharts() {
  let categoryData;
  renderBudgets();
  
  if (viewMode === "timeRange") {
    const days = parseInt(timeRangeSelect.value);
    categoryData = prepareCategoryData(days);
  } else {
    const year = parseInt(yearSelect.value);
    const month = parseInt(monthSelect.value);
    categoryData = prepareMonthCategoryData(year, month);
  }

  // Update section headings based on group-by selection
  const groupLabel = groupBy === 'merchant' ? 'Merchant / Account' : 'Category';
  if (expensesHeading) expensesHeading.textContent = `Expenses by ${groupLabel}`;
  if (incomeHeading) incomeHeading.textContent = `Income by ${groupLabel}`;
  
  // Update summary stats
  totalIncomeDisplay.textContent = formatCurrency(categoryData.totalIncome);
  totalExpensesDisplay.textContent = formatCurrency(categoryData.totalExpenses);
  const net = categoryData.totalIncome - categoryData.totalExpenses;
  netAmountDisplay.textContent = formatCurrency(net);
  netAmountDisplay.className = net === 0 ? "" : net > 0 ? "positive" : "negative";
  
  // Render category lists
  renderCategoryList(expensesList, categoryData.expensesByCategory, categoryData.totalExpenses);
  renderCategoryList(incomeList, categoryData.incomeByCategory, categoryData.totalIncome);
  
  // Update expenses chart
  if (expensesChart) {
    expensesChart.destroy();
  }
  
  if (categoryData.expensesByCategory.size > 0) {
    const expenseCtx = document.getElementById('expensesChart').getContext('2d');
    const expenseLabels = Array.from(categoryData.expensesByCategory.keys());
    const expenseData = Array.from(categoryData.expensesByCategory.values());
    const expenseColors = expenseLabels.map((category, index) => {
      return categoryData.expenseCategoryColors.get(category) || DEFAULT_EXPENSE_COLORS[index % DEFAULT_EXPENSE_COLORS.length];
    });
    
    expensesChart = new Chart(expenseCtx, {
      type: 'doughnut',
      data: {
        labels: expenseLabels,
        datasets: [{
          data: expenseData,
          backgroundColor: expenseColors,
          borderWidth: 2,
          borderColor: themeColor('--card', '#f8f4e8')
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: true,
        plugins: {
          legend: {
            position: 'bottom',
            labels: {
              boxWidth: 12,
              padding: 10,
              color: themeColor('--text', '#183038'),
              font: {
                size: 12
              }
            }
          },
          tooltip: {
            callbacks: {
              label: function(context) {
                const label = context.label || '';
                const value = context.parsed;
                const percentage = ((value / categoryData.totalExpenses) * 100).toFixed(1);
                return `${label}: ${formatCurrency(value)} (${percentage}%)`;
              }
            }
          }
        }
      }
    });
  }
  
  // Update income chart
  if (incomeChart) {
    incomeChart.destroy();
  }
  
  if (categoryData.incomeByCategory.size > 0) {
    const incomeCtx = document.getElementById('incomeChart').getContext('2d');
    const incomeLabels = Array.from(categoryData.incomeByCategory.keys());
    const incomeData = Array.from(categoryData.incomeByCategory.values());
    const incomeColors = incomeLabels.map((category, index) => {
      return categoryData.incomeCategoryColors.get(category) || DEFAULT_INCOME_COLORS[index % DEFAULT_INCOME_COLORS.length];
    });
    
    incomeChart = new Chart(incomeCtx, {
      type: 'doughnut',
      data: {
        labels: incomeLabels,
        datasets: [{
          data: incomeData,
          backgroundColor: incomeColors,
          borderWidth: 2,
          borderColor: themeColor('--card', '#f8f4e8')
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: true,
        plugins: {
          legend: {
            position: 'bottom',
            labels: {
              boxWidth: 12,
              padding: 10,
              color: themeColor('--text', '#183038'),
              font: {
                size: 12
              }
            }
          },
          tooltip: {
            callbacks: {
              label: function(context) {
                const label = context.label || '';
                const value = context.parsed;
                const percentage = ((value / categoryData.totalIncome) * 100).toFixed(1);
                return `${label}: ${formatCurrency(value)} (${percentage}%)`;
              }
            }
          }
        }
      }
    });
  }
}

// Monthly budgets: a spending limit per category (or merchant) for the active account.
const budgetList = document.getElementById("budgetList");
const budgetSubtitle = document.getElementById("budgetSubtitle");
const budgetMessage = document.getElementById("budgetMessage");
const budgetForm = document.getElementById("budgetForm");
const budgetCategory = document.getElementById("budgetCategory");
const budgetCategoryLabel = document.getElementById("budgetCategoryLabel");
const budgetLimit = document.getElementById("budgetLimit");
let budgets = [];

function setBudgetMessage(text, type = "info") {
  budgetMessage.textContent = text;
  budgetMessage.dataset.type = type;
}

async function budgetRequest(path, options = {}) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...options
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || 'Request failed');
  }
  return data;
}

async function loadBudgetsFromAPI() {
  if (!activeAccountId && accounts[0]) {
    activeAccountId = accounts[0].id;
  }
  if (!activeAccountId) {
    return [];
  }

  try {
    return await budgetRequest(`/budgets?accountId=${encodeURIComponent(activeAccountId)}`);
  } catch (error) {
    console.error('Error loading budgets:', error);
    return [];
  }
}

function getBudgetMonth() {
  if (viewMode === "month") {
    return { year: parseInt(yearSelect.value), month: parseInt(monthSelect.value) };
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() };
}

function renderBudgets() {
  if (!budgetList) {
    return;
  }

  const { year, month } = getBudgetMonth();
  const monthLabel = new Date(year, month, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const groupLabel = groupBy === 'merchant' ? 'merchant / account' : 'description';
  budgetSubtitle.textContent = `${monthLabel} spending against your limits, by ${groupLabel}.`;
  budgetCategoryLabel.textContent = groupBy === 'merchant' ? 'Merchant / Account' : 'Category';

  const spentByCategory = prepareMonthCategoryData(year, month).expensesByCategory;
  const activeBudgets = budgets.filter((budget) => budget.groupBy === groupBy);

  budgetList.replaceChildren();
  if (!activeBudgets.length) {
    const empty = document.createElement('p');
    empty.className = 'empty-message';
    empty.textContent = 'No budgets yet. Pick a category below and set a monthly limit.';
    budgetList.appendChild(empty);
  }

  for (const budget of activeBudgets) {
    const spent = spentByCategory.get(budget.category) || 0;
    const percent = budget.monthlyLimit > 0 ? (spent / budget.monthlyLimit) * 100 : 0;
    const state = percent > 100 ? 'over' : percent >= 80 ? 'warn' : 'ok';

    const row = document.createElement('div');
    row.className = `budget-row budget-${state}`;

    const top = document.createElement('div');
    top.className = 'budget-row-top';
    const name = document.createElement('span');
    name.className = 'category-name';
    name.textContent = budget.category;
    const amounts = document.createElement('span');
    amounts.className = 'budget-amounts';
    amounts.textContent = `${formatCurrency(spent)} of ${formatCurrency(budget.monthlyLimit)}`;
    top.append(name, amounts);

    const track = document.createElement('div');
    track.className = 'budget-track';
    const fill = document.createElement('div');
    fill.className = 'budget-fill';
    fill.style.width = `${Math.min(percent, 100)}%`;
    track.appendChild(fill);

    const bottom = document.createElement('div');
    bottom.className = 'budget-row-bottom';
    const status = document.createElement('span');
    status.textContent = percent > 100
      ? `Over by ${formatCurrency(spent - budget.monthlyLimit)}`
      : `${formatCurrency(budget.monthlyLimit - spent)} left (${Math.round(percent)}% used)`;
    const actions = document.createElement('span');
    actions.className = 'budget-actions';

    const editButton = document.createElement('button');
    editButton.type = 'button';
    editButton.textContent = 'Edit';
    editButton.addEventListener('click', () => {
      budgetCategory.value = budget.category;
      budgetLimit.value = budget.monthlyLimit;
      budgetLimit.focus();
    });

    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.textContent = 'Remove';
    removeButton.addEventListener('click', async () => {
      try {
        await budgetRequest(`/budgets/${encodeURIComponent(budget.id)}`, { method: 'DELETE' });
        budgets = budgets.filter((item) => item.id !== budget.id);
        setBudgetMessage('Budget removed.', 'success');
        renderBudgets();
      } catch (error) {
        setBudgetMessage(error.message, 'error');
      }
    });

    actions.append(editButton, removeButton);
    bottom.append(status, actions);
    row.append(top, track, bottom);
    budgetList.appendChild(row);
  }

  // Offer every expense category seen in the last year (plus any that already have a budget).
  const candidates = new Map(prepareCategoryData(365).expensesByCategory);
  for (const [category, amount] of spentByCategory) {
    candidates.set(category, Math.max(candidates.get(category) || 0, amount));
  }
  for (const budget of activeBudgets) {
    if (!candidates.has(budget.category)) {
      candidates.set(budget.category, 0);
    }
  }

  const previous = budgetCategory.value;
  budgetCategory.replaceChildren();
  for (const [category] of Array.from(candidates.entries()).sort((a, b) => b[1] - a[1])) {
    const option = document.createElement('option');
    option.value = category;
    option.textContent = category;
    budgetCategory.appendChild(option);
  }
  if (previous && candidates.has(previous)) {
    budgetCategory.value = previous;
  }
  budgetForm.querySelector('button[type="submit"]').disabled = candidates.size === 0;
}

budgetForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    await budgetRequest('/budgets', {
      method: 'PUT',
      body: JSON.stringify({
        accountId: activeAccountId,
        groupBy,
        category: budgetCategory.value,
        monthlyLimit: Number(budgetLimit.value)
      })
    });
    budgets = await loadBudgetsFromAPI();
    budgetLimit.value = '';
    setBudgetMessage('Budget saved.', 'success');
    renderBudgets();
  } catch (error) {
    setBudgetMessage(error.message, 'error');
  }
});

// Event listeners
timeRangeSelect.addEventListener('change', updateCharts);

// Group by select
groupBySelect.addEventListener('change', () => {
  groupBy = groupBySelect.value;
  updateCharts();
});

// View mode radio buttons
viewModeRadios.forEach(radio => {
  radio.addEventListener('change', (e) => {
    viewMode = e.target.value;
    
    if (viewMode === 'timeRange') {
      timeRangeControls.style.display = 'block';
      monthSelectorControls.style.display = 'none';
    } else {
      timeRangeControls.style.display = 'none';
      monthSelectorControls.style.display = 'block';
    }
    
    updateCharts();
  });
});

// Year and month selects
yearSelect.addEventListener('change', updateCharts);
monthSelect.addEventListener('change', updateCharts);

// Refresh button
if (refreshDataBtn) {
  refreshDataBtn.addEventListener('click', async () => {
    refreshDataBtn.disabled = true;
    refreshDataBtn.replaceChildren(FiCalUI.icon('refresh'), 'Refreshing...');
    await initialize();
    refreshDataBtn.disabled = false;
    refreshDataBtn.replaceChildren(FiCalUI.icon('refresh'), 'Refresh');
  });
}

// Charts take their colors from the theme, so redraw them when it changes.
window.addEventListener('fical-themechange', () => {
  updateCharts();
});

// Initialize
async function initialize() {
  try {
    accounts = await loadAccountsFromAPI();
    activeAccountId = await loadActiveAccountIdFromAPI();
    transactions = selectActiveAccountTransactions();
    budgets = await loadBudgetsFromAPI();
    populateYearSelect();
    monthSelect.value = new Date().getMonth();
    updateCharts();
  } catch (error) {
    console.error('Error initializing category data:', error);
  }
}

// Reload data when page becomes visible
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) {
    initialize();
  }
});

initialize();
