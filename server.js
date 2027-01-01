const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const cors = require('cors');
const bodyParser = require('body-parser');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const nodemailer = require('nodemailer');
const createAlertService = require('./alerts');

const app = express();
const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const DB_PATH = process.env.DB_PATH || '/data/finance.db';

// Ensure data directory exists
const dataDir = path.dirname(DB_PATH);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

// Secrets that must survive restarts are generated once and kept next to the database.
function loadPersistedSecret(fileName) {
  const secretPath = path.join(dataDir, fileName);
  try {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 32) {
      return existing;
    }
  } catch {
    // Fall through and create a new secret.
  }

  const secret = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(secretPath, secret, { mode: 0o600 });
  return secret;
}

const SESSION_SECRET = process.env.SESSION_SECRET || loadPersistedSecret('.session.secret');

if (!process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET not set; using a generated secret stored next to the database (sessions survive restarts).');
} else if (process.env.SESSION_SECRET === 'change-this-to-random-secret-in-production') {
  console.warn('SESSION_SECRET is still the placeholder value. Set it to a long random value.');
}

// Middleware
app.use(cors({
  origin: true,
  credentials: true
}));
app.use(bodyParser.json({ limit: '10mb' }));

// Sessions are stored in SQLite so users stay signed in across server restarts.
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7;

class SqliteSessionStore extends session.Store {
  get(sid, callback) {
    dbGet('SELECT sess, expires FROM sessions WHERE sid = ?', [sid])
      .then((row) => {
        if (!row || row.expires < Date.now()) {
          return callback(null, null);
        }

        try {
          return callback(null, JSON.parse(row.sess));
        } catch {
          return dbRun('DELETE FROM sessions WHERE sid = ?', [sid]).then(() => callback(null, null), callback);
        }
      })
      .catch(callback);
  }

  set(sid, sess, callback) {
    const expires = sess.cookie && sess.cookie.expires
      ? new Date(sess.cookie.expires).getTime()
      : Date.now() + SESSION_TTL_MS;
    dbRun(
      'INSERT INTO sessions (sid, sess, expires) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires = excluded.expires',
      [sid, JSON.stringify(sess), expires]
    ).then(() => callback && callback(null), (error) => callback && callback(error));
  }

  touch(sid, sess, callback) {
    const expires = sess.cookie && sess.cookie.expires
      ? new Date(sess.cookie.expires).getTime()
      : Date.now() + SESSION_TTL_MS;
    dbRun('UPDATE sessions SET expires = ? WHERE sid = ?', [expires, sid])
      .then(() => callback && callback(null), (error) => callback && callback(error));
  }

  destroy(sid, callback) {
    dbRun('DELETE FROM sessions WHERE sid = ?', [sid])
      .then(() => callback && callback(null), (error) => callback && callback(error));
  }
}

function destroyUserSessions(userId, exceptSid = null) {
  return dbRun(
    "DELETE FROM sessions WHERE json_extract(sess, '$.userId') = ? AND sid != ?",
    [userId, exceptSid || '']
  );
}

app.use(session({
  store: new SqliteSessionStore(),
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  proxy: true,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: SESSION_TTL_MS
  }
}));

// Site activity: stamp last_active_at on authenticated API requests so the
// Admin console can show who is online before a deploy. Timestamp only, no
// page or content details. Writes throttled to once a minute per user.
const lastActivityWriteByUser = new Map();
app.use((req, res, next) => {
  const userId = req.session && req.session.userId;
  if (userId && req.path.startsWith('/api/')) {
    const now = Date.now();
    if (now - (lastActivityWriteByUser.get(userId) || 0) >= 60000) {
      lastActivityWriteByUser.set(userId, now);
      dbRun('UPDATE users SET last_active_at = ? WHERE id = ?', [new Date(now).toISOString(), userId])
        .catch(() => { /* activity stamp is best-effort */ });
    }
  }
  next();
});

// Always revalidate app shell assets so deployments pick up latest UI changes.
app.use((req, res, next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api/')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    res.setHeader('Surrogate-Control', 'no-store');
  }
  next();
});

// Only serve the browser files; keep server code, configuration, and data files private.
const PUBLIC_EXTENSIONS = new Set(['.html', '.css', '.js', '.png', '.ico', '.svg', '.webp', '.jpg', '.jpeg', '.webmanifest']);
const PRIVATE_FILES = new Set(['/server.js', '/alerts.js']);

app.use((req, res, next) => {
  if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api/')) {
    return next();
  }

  let requestPath;
  try {
    requestPath = decodeURIComponent(req.path);
  } catch {
    return res.status(400).end();
  }

  const lowerPath = requestPath.toLowerCase();
  const ext = path.extname(lowerPath);
  const isPrivate = PRIVATE_FILES.has(lowerPath)
    || lowerPath.startsWith('/node_modules/')
    || lowerPath.split('/').some((segment) => segment.startsWith('.'))
    || (ext && !PUBLIC_EXTENSIONS.has(ext));

  if (isPrivate) {
    return res.status(404).end();
  }

  next();
});

app.use(express.static(path.join(__dirname), { dotfiles: 'ignore' }));

app.get('/admin', (req, res) => {
  if (!req.session || !req.session.userId) {
    return res.redirect('/login.html?admin=1');
  }

  if (!req.session.isAdmin) {
    return res.redirect('/index.html');
  }

  res.sendFile(path.join(__dirname, 'admin.html'));
});

// Handle favicon requests to prevent 404 errors
app.get('/favicon.ico', (req, res) => {
  res.status(204).end();
});

// Health check endpoint - useful for debugging
app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    environment: process.env.NODE_ENV || 'development'
  });
});

// Release notes shown on the public What's New page; WHATS_NEW.md stays the single source.
app.get('/api/whats-new', (req, res) => {
  fs.readFile(path.join(__dirname, 'WHATS_NEW.md'), 'utf8', (error, content) => {
    if (error) {
      return res.status(404).json({ error: 'Release notes not available' });
    }

    res.type('text/plain').send(content);
  });
});

// Initialize SQLite database
let resolveDbReady;
const dbReady = new Promise((resolve) => {
  resolveDbReady = resolve;
});

const db = new sqlite3.Database(DB_PATH, (err) => {
  if (err) {
    console.error('Error opening database:', err);
  } else {
    console.log('Connected to SQLite database');
    // Writers on other connections (see withTransaction) hold the lock briefly; wait instead of failing.
    db.configure('busyTimeout', 10000);
    initializeDatabase();
  }
});

function initializeDatabase() {
  db.serialize(() => {
    // Create users table
    db.run(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        is_admin INTEGER NOT NULL DEFAULT 0,
        last_active_at TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Create accounts table
    db.run(`
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES users(id)
      )
    `);

    // Create transactions table
    db.run(`
      CREATE TABLE IF NOT EXISTS transactions (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        date TEXT NOT NULL,
        payee TEXT,
        description TEXT NOT NULL,
        notes TEXT,
        amount REAL NOT NULL,
        color TEXT,
        recurrence TEXT,
        excluded_dates TEXT,
        paid_dates TEXT,
        recurrence_end_date TEXT,
        move_weekend_to_friday INTEGER,
        linked_transaction_id TEXT,
        linked_account_id TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (account_id) REFERENCES accounts(id)
      )
    `);

    db.run('ALTER TABLE transactions ADD COLUMN color TEXT', (err) => {
      if (err && !String(err.message || '').includes('duplicate column name')) {
        console.error('Error adding color column:', err);
      }
    });

    db.run('ALTER TABLE transactions ADD COLUMN excluded_dates TEXT', (err) => {
      if (err && !String(err.message || '').includes('duplicate column name')) {
        console.error('Error adding excluded_dates column:', err);
      }
    });

    db.run('ALTER TABLE transactions ADD COLUMN paid_dates TEXT', (err) => {
      if (err && !String(err.message || '').includes('duplicate column name')) {
        console.error('Error adding paid_dates column:', err);
      }
    });

    db.run('ALTER TABLE transactions ADD COLUMN recurrence_end_date TEXT', (err) => {
      if (err && !String(err.message || '').includes('duplicate column name')) {
        console.error('Error adding recurrence_end_date column:', err);
      }
    });

    db.run('ALTER TABLE transactions ADD COLUMN move_weekend_to_friday INTEGER', (err) => {
      if (err && !String(err.message || '').includes('duplicate column name')) {
        console.error('Error adding move_weekend_to_friday column:', err);
      }
    });

    db.run('ALTER TABLE accounts ADD COLUMN color TEXT', (err) => {
      if (err && !String(err.message || '').includes('duplicate column name')) {
        console.error('Error adding color column to accounts:', err);
      }
    });

    db.run(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS sessions (
        sid TEXT PRIMARY KEY,
        sess TEXT NOT NULL,
        expires INTEGER NOT NULL
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS user_preferences (
        user_id TEXT PRIMARY KEY,
        alerts_negative_balance INTEGER NOT NULL DEFAULT 0,
        alerts_bill_reminders INTEGER NOT NULL DEFAULT 0,
        reminder_days INTEGER NOT NULL DEFAULT 2
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS alert_log (
        user_id TEXT NOT NULL,
        alert_key TEXT NOT NULL,
        sent_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, alert_key)
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS budgets (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        account_id TEXT NOT NULL,
        group_by TEXT NOT NULL,
        category TEXT NOT NULL,
        monthly_limit REAL NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        UNIQUE (user_id, account_id, group_by, category)
      )
    `);

    db.run(`
      CREATE TABLE IF NOT EXISTS login_codes (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        code_hash TEXT NOT NULL,
        token_hash TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        used INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        first_name TEXT,
        last_name TEXT,
        user_id TEXT
      )
    `);

    // Create active account table (per user)
    db.run(`
      CREATE TABLE IF NOT EXISTS active_account (
        user_id TEXT PRIMARY KEY,
        account_id TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (account_id) REFERENCES accounts(id)
      )
    `);

    // Create entry histories table
    db.run(`
      CREATE TABLE IF NOT EXISTS entry_histories (
        key TEXT PRIMARY KEY,
        account_id TEXT,
        entries TEXT,
        FOREIGN KEY (account_id) REFERENCES accounts(id)
      )
    `);

    // Run compatibility migrations for older single-user database files.
    db.run('SELECT 1', () => {
      migrateLegacySchema()
        .catch((err) => {
          console.error('Error running schema migration:', err);
        })
        .finally(() => resolveDbReady());
    });
  });
}

// Runs `work` inside one atomic transaction on its own connection, so statements from other
// requests can never become part of it (or be rolled back with it).
class HttpError extends Error {
  constructor(status, message, details = {}) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function withTransaction(work) {
  return new Promise((resolve, reject) => {
    const txDb = new sqlite3.Database(DB_PATH, (openError) => {
      if (openError) {
        reject(openError);
        return;
      }

      txDb.configure('busyTimeout', 10000);

      const tx = {
        run: (sql, params = []) => new Promise((res, rej) => {
          txDb.run(sql, params, function onRun(err) {
            if (err) rej(err);
            else res(this);
          });
        }),
        get: (sql, params = []) => new Promise((res, rej) => {
          txDb.get(sql, params, (err, row) => (err ? rej(err) : res(row)));
        }),
        all: (sql, params = []) => new Promise((res, rej) => {
          txDb.all(sql, params, (err, rows) => (err ? rej(err) : res(rows || [])));
        })
      };

      (async () => {
        let result;
        try {
          await tx.run('BEGIN IMMEDIATE');
          result = await work(tx);
          await tx.run('COMMIT');
        } catch (error) {
          try {
            await tx.run('ROLLBACK');
          } catch {
            // Nothing to roll back.
          }
          throw error;
        }
        return result;
      })()
        .then(resolve, reject)
        .finally(() => txDb.close());
    });
  });
}

async function migrateLegacySchema() {
  const userColumns = await dbAll('PRAGMA table_info(users)');
  const userColumnNames = new Set(userColumns.map((col) => col.name));

  if (!userColumnNames.has('is_admin')) {
    await dbRun('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
    console.log('Migration: added users.is_admin');
  }

  if (!userColumnNames.has('last_active_at')) {
    await dbRun('ALTER TABLE users ADD COLUMN last_active_at TEXT');
    console.log('Migration: added users.last_active_at');
  }

  if (!userColumnNames.has('email')) {
    await dbRun('ALTER TABLE users ADD COLUMN email TEXT');
    console.log('Migration: added users.email');
  }
  await dbRun('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email)');

  for (const column of ['first_name', 'last_name']) {
    if (!userColumnNames.has(column)) {
      await dbRun(`ALTER TABLE users ADD COLUMN ${column} TEXT`);
      console.log(`Migration: added users.${column}`);
    }
  }

  const loginCodeColumns = new Set((await dbAll('PRAGMA table_info(login_codes)')).map((col) => col.name));
  for (const column of ['first_name', 'last_name', 'user_id']) {
    if (!loginCodeColumns.has(column)) {
      await dbRun(`ALTER TABLE login_codes ADD COLUMN ${column} TEXT`);
      console.log(`Migration: added login_codes.${column}`);
    }
  }

  const adminCount = await dbGet('SELECT COUNT(*) AS count FROM users WHERE is_admin = 1');
  if (!adminCount || adminCount.count === 0) {
    const firstUser = await dbGet('SELECT id FROM users ORDER BY created_at ASC, rowid ASC LIMIT 1');
    if (firstUser) {
      await dbRun('UPDATE users SET is_admin = 1 WHERE id = ?', [firstUser.id]);
      console.log('Migration: promoted first user to admin');
    }
  }

  const accountsColumns = await dbAll('PRAGMA table_info(accounts)');
  const accountColumnNames = new Set(accountsColumns.map((col) => col.name));

  if (!accountColumnNames.has('user_id')) {
    await dbRun('ALTER TABLE accounts ADD COLUMN user_id TEXT');
    console.log('Migration: added accounts.user_id');
  }

  if (!accountColumnNames.has('color')) {
    await dbRun('ALTER TABLE accounts ADD COLUMN color TEXT');
    console.log('Migration: added accounts.color');
  }

  if (!accountColumnNames.has('position')) {
    await dbRun('ALTER TABLE accounts ADD COLUMN position INTEGER');
    await dbRun('UPDATE accounts SET position = rowid WHERE position IS NULL');
    console.log('Migration: added accounts.position');
  }

  if (!accountColumnNames.has('revision')) {
    await dbRun('ALTER TABLE accounts ADD COLUMN revision INTEGER NOT NULL DEFAULT 0');
    console.log('Migration: added accounts.revision');
  }

  // Budget / Goal accounts: a regular account plus a goal type (which picks its
  // icon), a target amount, and an optional target date. Progress is the
  // account balance against the target, so no separate balance is stored.
  const goalColumns = [
    ['account_type', "TEXT NOT NULL DEFAULT 'regular'"],
    ['goal_type', 'TEXT'],
    ['goal_target', 'REAL'],
    ['goal_target_date', 'TEXT'],
    // Credit card accounts: limit, statement balance, payment due date.
    // The signed balance stays the source of truth (charges negative,
    // payments positive); owed/available/utilization are derived.
    ['credit_limit', 'REAL'],
    ['statement_balance', 'REAL'],
    ['payment_due_date', 'TEXT']
  ];
  for (const [column, definition] of goalColumns) {
    if (!accountColumnNames.has(column)) {
      await dbRun(`ALTER TABLE accounts ADD COLUMN ${column} ${definition}`);
      console.log(`Migration: added accounts.${column}`);
    }
  }

  const transactionsColumns = await dbAll('PRAGMA table_info(transactions)');
  const transactionColumnNames = new Set(transactionsColumns.map((col) => col.name));

  if (!transactionColumnNames.has('linked_transaction_id')) {
    await dbRun('ALTER TABLE transactions ADD COLUMN linked_transaction_id TEXT');
    console.log('Migration: added transactions.linked_transaction_id');
  }

  if (!transactionColumnNames.has('linked_account_id')) {
    await dbRun('ALTER TABLE transactions ADD COLUMN linked_account_id TEXT');
    console.log('Migration: added transactions.linked_account_id');
  }

  if (!transactionColumnNames.has('move_weekend_to_friday')) {
    await dbRun('ALTER TABLE transactions ADD COLUMN move_weekend_to_friday INTEGER');
    console.log('Migration: added transactions.move_weekend_to_friday');
  }

  const entryHistoryColumns = await dbAll('PRAGMA table_info(entry_histories)');
  const entryHistoryColumnNames = new Set(entryHistoryColumns.map((col) => col.name));

  if (!entryHistoryColumnNames.has('account_id')) {
    await dbRun('ALTER TABLE entry_histories ADD COLUMN account_id TEXT');
    console.log('Migration: added entry_histories.account_id');
  }

  const activeAccountColumns = await dbAll('PRAGMA table_info(active_account)');
  const activeAccountColumnNames = new Set(activeAccountColumns.map((col) => col.name));
  const hasExpectedActiveAccountShape =
    activeAccountColumnNames.has('user_id') && activeAccountColumnNames.has('account_id');

  if (!hasExpectedActiveAccountShape) {
    await dbRun('DROP TABLE IF EXISTS active_account');
    await dbRun(`
      CREATE TABLE IF NOT EXISTS active_account (
        user_id TEXT PRIMARY KEY,
        account_id TEXT,
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (account_id) REFERENCES accounts(id)
      )
    `);
    console.log('Migration: recreated active_account with multi-user columns');
  }
}

// Helper function to run database queries with promises
function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function(err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows || []);
    });
  });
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

// Helper function to expand recurring transactions
function expandRecurringTransactions(transactions, months = 12) {
  const expanded = [];
  const today = new Date();
  const endDate = new Date(today);
  endDate.setMonth(endDate.getMonth() + months);
  const validRecurrences = new Set(['daily', 'weekly', 'bi-weekly', 'monthly', 'quarterly', 'yearly']);
  const nonRecurringValues = new Set(['', 'none', 'one-time']);

  for (const txn of transactions) {
    // Add the original transaction
    expanded.push(txn);

    // If it has recurrence, generate future instances
    if (txn.recurrence && !nonRecurringValues.has(txn.recurrence)) {
      if (!validRecurrences.has(txn.recurrence)) {
        console.warn('Skipping unknown recurrence type', {
          id: txn.id,
          recurrence: txn.recurrence,
          date: txn.date
        });
        continue;
      }

      const startDate = new Date(`${txn.date}T00:00:00`);
      if (Number.isNaN(startDate.getTime())) {
        console.warn('Skipping recurrence with invalid date', {
          id: txn.id,
          recurrence: txn.recurrence,
          date: txn.date
        });
        continue;
      }

      const excludedDates = new Set(txn.excludedDates || []);
      const recurrenceEndDate =txn.recurrenceEndDate ? new Date(`${txn.recurrenceEndDate}T00:00:00`) : null;
      let currentDate = new Date(startDate);
      const anchorDay = startDate.getDate();
      let safetyCounter = 0;

      // Generate instances up to endDate
      while (true) {
        const nextDate = new Date(currentDate);

        // Calculate next occurrence based on recurrence type
        switch (txn.recurrence) {
          case 'daily':
            nextDate.setDate(nextDate.getDate() + 1);
            break;
          case 'weekly':
            nextDate.setDate(nextDate.getDate() + 7);
            break;
          case 'bi-weekly':
            nextDate.setDate(nextDate.getDate() + 14);
            break;
          case 'monthly':
            nextDate.setTime(addMonthsClamped(nextDate, 1, anchorDay).getTime());
            break;
          case 'quarterly':
            nextDate.setTime(addMonthsClamped(nextDate, 3, anchorDay).getTime());
            break;
          case 'yearly':
            nextDate.setTime(addMonthsClamped(nextDate, 12, anchorDay).getTime());
            break;
          default:
            break;
        }

        if (Number.isNaN(nextDate.getTime())) break;
        if (nextDate <= currentDate) break;
        if (nextDate > endDate) break;
        
        // Stop if we've reached the recurrence end date
        if (recurrenceEndDate && nextDate > recurrenceEndDate) break;

        currentDate = nextDate;
        
        const dateStr = currentDate.toISOString().split('T')[0];
        
        // Skip if this date is excluded
        if (excludedDates.has(dateStr)) {
          continue;
        }

        // Create a new transaction instance
        const recurringInstance = {
          ...txn,
          id: `${txn.id}-${dateStr}`,
          date: dateStr,
          isRecurringInstance: true // Mark as generated instance
        };

        expanded.push(recurringInstance);

        safetyCounter += 1;
        if (safetyCounter > 1000) {
          console.warn('Stopping recurring expansion after safety limit', {
            id: txn.id,
            recurrence: txn.recurrence,
            date: txn.date
          });
          break;
        }
      }
    }
  }

  // Sort by date
  expanded.sort((a, b) => a.date.localeCompare(b.date));

  return expanded;
}

// Authentication middleware
function requireAuth(req, res, next) {
  if (!req.session || !req.session.userId) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.session || !req.session.userId) {
    return res.status(401).json({ error: 'Not authenticated' });
  }

  if (!req.session.isAdmin) {
    return res.status(403).json({ error: 'Admin access required' });
  }

  next();
}

// Helper to generate UUID
function generateUuid() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

// Authentication Routes

// Register: only used to create the very first (admin) account. After that, new users
// register with first name, last name and email through the email sign-in flow.
app.post('/api/auth/register', async (req, res) => {
  try {
    const userCountRow = await dbGet('SELECT COUNT(*) AS count FROM users');
    if (userCountRow && userCountRow.count > 0) {
      return res.status(403).json({ error: 'Registration is by email. Use "Create account" with your email address.' });
    }

    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '').trim();
    const firstName = normalizeName(req.body?.firstName);
    const lastName = normalizeName(req.body?.lastName);
    const email = normalizeEmail(req.body?.email);

    if (!firstName || !lastName) {
      return res.status(400).json({ error: 'First name and last name are required' });
    }

    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Enter a valid email address' });
    }

    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }
    
    if (password.length < 4) {
      return res.status(400).json({ error: 'Password must be at least 4 characters' });
    }
    
    // Check if user exists
    const existing = await dbGet('SELECT id FROM users WHERE username = ?', [username]);
    if (existing) {
      return res.status(400).json({ error: 'Username already exists' });
    }

    const isAdmin = 1;
    
    // Hash password
    const passwordHash = await bcrypt.hash(password, 10);
    const userId = generateUuid();
    
    // Create user
    await dbRun(
      'INSERT INTO users (id, username, email, first_name, last_name, password_hash, is_admin) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [userId, username, email, firstName, lastName, passwordHash, isAdmin]
    );
    
    // Create session
    req.session.userId = userId;
    req.session.username = username;
    req.session.isAdmin = Boolean(isAdmin);
    
    res.json({ success: true, username, isAdmin: Boolean(isAdmin) });
  } catch (error) {
    console.error('Registration error:', error);
    res.status(500).json({ error: 'Registration failed' });
  }
});

// Login
app.post('/api/auth/login', async (req, res) => {
  try {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '').trim();
    
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }
    
    // Find user
    const user = await dbGet('SELECT * FROM users WHERE username = ?', [username]);
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    
    // Verify password
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    
    // Create session
    req.session.userId = user.id;
    req.session.username = user.username;
    req.session.isAdmin = Boolean(user.is_admin);
    
    res.json({ success: true, username: user.username, isAdmin: Boolean(user.is_admin) });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Login failed' });
  }
});

// Admin-only login
app.post('/api/auth/admin/login', async (req, res) => {
  try {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '').trim();

    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }

    const user = await dbGet('SELECT * FROM users WHERE username = ?', [username]);
    if (!user) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    if (!user.is_admin) {
      return res.status(403).json({ error: 'Admin account required' });
    }

    req.session.userId = user.id;
    req.session.username = user.username;
    req.session.isAdmin = true;

    res.json({ success: true, username: user.username, isAdmin: true });
  } catch (error) {
    console.error('Admin login error:', error);
    res.status(500).json({ error: 'Admin login failed' });
  }
});

// Logout
app.post('/api/auth/logout', (req, res) => {
  req.session.destroy((err) => {
    if (err) {
      return res.status(500).json({ error: 'Logout failed' });
    }
    res.json({ success: true });
  });
});

// Check auth status
app.get('/api/auth/status', async (req, res) => {
  if (!req.session || !req.session.userId) {
    return res.json({ authenticated: false });
  }

  const status = {
    authenticated: true,
    username: req.session.username,
    isAdmin: Boolean(req.session.isAdmin)
  };

  try {
    const user = await dbGet('SELECT first_name, last_name, email FROM users WHERE id = ?', [req.session.userId]);
    if (user) {
      // The email only has to be collected once email sign-in is available to verify it.
      const emailVerificationAvailable = isEmailLoginAvailable(await getSmtpConfig());
      status.profile = {
        firstName: user.first_name || '',
        lastName: user.last_name || '',
        email: user.email || ''
      };
      status.emailVerificationAvailable = emailVerificationAvailable;
      status.profileComplete = Boolean(user.first_name && user.last_name && (user.email || !emailVerificationAvailable));
    }
  } catch (error) {
    console.error('Auth status profile error:', error);
  }

  res.json(status);
});

// Email sign-in (one-time code / magic link) and SMTP settings

const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
const MAX_CODES_PER_EMAIL = 5;
const RATE_WINDOW_MS = 15 * 60 * 1000;
const SETTINGS_KEY_PATH = path.join(dataDir, '.settings.key');

// Key used to encrypt the SMTP password and to hash one-time codes.
// Set SETTINGS_ENCRYPTION_KEY to manage it yourself; otherwise one is generated next to the database.
function loadSettingsKey() {
  if (process.env.SETTINGS_ENCRYPTION_KEY) {
    return crypto.createHash('sha256').update(process.env.SETTINGS_ENCRYPTION_KEY).digest();
  }

  try {
    const existing = Buffer.from(fs.readFileSync(SETTINGS_KEY_PATH, 'utf8').trim(), 'hex');
    if (existing.length === 32) {
      return existing;
    }
  } catch {
    // Fall through and create a new key.
  }

  const key = crypto.randomBytes(32);
  fs.writeFileSync(SETTINGS_KEY_PATH, key.toString('hex'), { mode: 0o600 });
  return key;
}

const SETTINGS_KEY = loadSettingsKey();

function encryptSecret(plainText) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', SETTINGS_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString('base64')).join(':');
}

function decryptSecret(payload, key = SETTINGS_KEY) {
  const [iv, tag, encrypted] = String(payload).split(':').map((part) => Buffer.from(part, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

function hashValue(value) {
  return crypto.createHmac('sha256', SETTINGS_KEY).update(String(value)).digest('hex');
}

function safeEqualHex(a, b) {
  const bufA = Buffer.from(String(a), 'hex');
  const bufB = Buffer.from(String(b), 'hex');
  return bufA.length === bufB.length && crypto.timingSafeEqual(bufA, bufB);
}

const rateBuckets = new Map();

function allowRequest(bucket, key, max, windowMs = RATE_WINDOW_MS) {
  const now = Date.now();
  const mapKey = `${bucket}:${key}`;
  const hits = (rateBuckets.get(mapKey) || []).filter((time) => now - time < windowMs);

  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) {
      if (!v.some((time) => now - time < windowMs)) {
        rateBuckets.delete(k);
      }
    }
  }

  if (hits.length >= max) {
    rateBuckets.set(mapKey, hits);
    return false;
  }

  hits.push(now);
  rateBuckets.set(mapKey, hits);
  return true;
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizeName(value) {
  const name = String(value || '').trim().replace(/\s+/g, ' ');
  return name.length >= 1 && name.length <= 50 && !/[\x00-\x1f<>]/.test(name) ? name : '';
}

function isValidEmail(value) {
  return value.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(value);
}

function isValidFromAddress(value) {
  const match = String(value).match(/<([^<>]+)>\s*$/);
  return isValidEmail(normalizeEmail(match ? match[1] : value));
}

async function getSetting(key) {
  const row = await dbGet('SELECT value FROM settings WHERE key = ?', [key]);
  return row ? row.value : null;
}

async function setSetting(key, value) {
  await dbRun(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value]
  );
}

async function readStoredSmtp() {
  try {
    const raw = await getSetting('smtp');
    return raw ? JSON.parse(raw) : {};
  } catch (error) {
    console.error('Failed to read SMTP settings:', error);
    return {};
  }
}

// Settings saved in the admin console win; SMTP_* / BASE_URL environment variables are the fallback.
async function getSmtpConfig() {
  const stored = await readStoredSmtp();
  const env = process.env;
  const pick = (storedValue, envValue) => (storedValue !== undefined && storedValue !== null && storedValue !== ''
    ? storedValue
    : envValue);

  let pass = env.SMTP_PASS || '';
  if (stored.passEnc) {
    try {
      pass = decryptSecret(stored.passEnc);
    } catch (error) {
      console.error('Failed to decrypt stored SMTP password:', error.message);
      pass = '';
    }
  }

  return {
    enabled: stored.enabled !== undefined ? Boolean(stored.enabled) : Boolean(env.SMTP_HOST),
    host: String(pick(stored.host, env.SMTP_HOST) || ''),
    port: Number.parseInt(pick(stored.port, env.SMTP_PORT), 10) || 587,
    secure: stored.secure !== undefined ? Boolean(stored.secure) : env.SMTP_SECURE === 'true',
    user: String(pick(stored.user, env.SMTP_USER) || ''),
    pass,
    from: String(pick(stored.from, env.SMTP_FROM) || ''),
    baseUrl: String(pick(stored.baseUrl, env.BASE_URL) || '').replace(/\/+$/, '')
  };
}

function isEmailLoginAvailable(config) {
  return Boolean(config.enabled && config.host && config.from);
}

async function sendEmail(config, message) {
  const transport = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: config.user ? { user: config.user, pass: config.pass } : undefined,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000
  });

  try {
    await transport.sendMail({ from: config.from, ...message });
  } finally {
    transport.close();
  }
}

app.get('/api/auth/config', async (req, res) => {
  try {
    const userCount = await dbGet('SELECT COUNT(*) AS count FROM users');
    res.json({
      emailLoginEnabled: isEmailLoginAvailable(await getSmtpConfig()),
      needsSetup: !userCount || userCount.count === 0
    });
  } catch (error) {
    console.error('Auth config error:', error);
    res.json({ emailLoginEnabled: false, needsSetup: false });
  }
});

app.post('/api/auth/email/request-code', async (req, res) => {
  try {
    const config = await getSmtpConfig();
    if (!isEmailLoginAvailable(config)) {
      return res.status(503).json({ error: 'Email sign-in is not enabled' });
    }

    if (!allowRequest('request-code', req.ip, 20)) {
      return res.status(429).json({ error: 'Too many requests. Please try again later.' });
    }

    const email = normalizeEmail(req.body?.email);
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Enter a valid email address' });
    }

    // Names are sent when registering; they are only used if no account exists for this email yet.
    const hasNames = Boolean(req.body?.firstName || req.body?.lastName);
    const firstName = normalizeName(req.body?.firstName);
    const lastName = normalizeName(req.body?.lastName);
    if (hasNames && (!firstName || !lastName)) {
      return res.status(400).json({ error: 'First name and last name are required (50 characters max)' });
    }

    // Every address gets the same response, so this cannot be used to discover registered emails.
    const now = Date.now();
    const recent = await dbGet(
      'SELECT COUNT(*) AS count FROM login_codes WHERE email = ? AND created_at > ?',
      [email, now - RATE_WINDOW_MS]
    );
    if (recent && recent.count >= MAX_CODES_PER_EMAIL) {
      return res.json({ success: true });
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const token = crypto.randomBytes(32).toString('hex');

    await dbRun('UPDATE login_codes SET used = 1 WHERE email = ? AND used = 0 AND user_id IS NULL', [email]);
    await dbRun(
      'INSERT INTO login_codes (id, email, code_hash, token_hash, expires_at, created_at, first_name, last_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [generateUuid(), email, hashValue(code), hashValue(token), now + CODE_TTL_MS, now, firstName || null, lastName || null]
    );

    // The link only uses the configured base URL, never the request's Host header.
    const link = config.baseUrl ? `${config.baseUrl}/login.html?token=${token}` : null;
    const minutes = CODE_TTL_MS / 60000;
    const text = [
      `Your Fi-Cal sign-in code is: ${code}`,
      link ? `\nOr sign in directly with this link:\n${link}` : '',
      `\nThis code expires in ${minutes} minutes and can be used once.`,
      'If you did not request it, you can ignore this email.'
    ].join('\n');
    const html = `
      <p>Your Fi-Cal sign-in code is:</p>
      <p style="font-size:28px;font-weight:bold;letter-spacing:4px">${code}</p>
      ${link ? `<p><a href="${link}">Sign in to Fi-Cal</a></p>` : ''}
      <p>This code expires in ${minutes} minutes and can be used once. If you did not request it, you can ignore this email.</p>`;

    try {
      await sendEmail(config, { to: email, subject: `Your Fi-Cal sign-in code: ${code}`, text, html });
    } catch (error) {
      console.error('Failed to send sign-in email:', error.message);
      return res.status(502).json({ error: 'Could not send the email. Please try again later.' });
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Request code error:', error);
    res.status(500).json({ error: 'Could not send a sign-in code' });
  }
});

async function completeEmailLogin(req, res, loginCode) {
  let user = await dbGet('SELECT * FROM users WHERE email = ?', [loginCode.email]);

  // A new account needs a first and last name. They come from the registration request, or from
  // this request when someone signs in with an email that has no account yet.
  let firstName = '';
  let lastName = '';
  if (!user) {
    firstName = loginCode.first_name || normalizeName(req.body?.firstName);
    lastName = loginCode.last_name || normalizeName(req.body?.lastName);
    if (!firstName || !lastName) {
      return res.json({ success: false, needsProfile: true });
    }
  }

  const claimed = await dbRun('UPDATE login_codes SET used = 1 WHERE id = ? AND used = 0', [loginCode.id]);
  if (!claimed.changes) {
    return res.status(401).json({ error: 'Invalid or expired code' });
  }

  if (!user) {
    const usernameTaken = await dbGet('SELECT id FROM users WHERE username = ?', [loginCode.email]);
    if (usernameTaken) {
      return res.status(409).json({ error: 'An account with this name already exists. Ask an admin to link your email.' });
    }

    const userId = generateUuid();
    const unusablePasswordHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);
    await dbRun(
      'INSERT INTO users (id, username, email, first_name, last_name, password_hash, is_admin) VALUES (?, ?, ?, ?, ?, ?, 0)',
      [userId, loginCode.email, loginCode.email, firstName, lastName, unusablePasswordHash]
    );
    user = { id: userId, username: loginCode.email };
  }

  // Email sign-in never grants admin access; admins must use the password-based admin login.
  req.session.userId = user.id;
  req.session.username = user.username;
  req.session.isAdmin = false;

  res.json({ success: true, username: user.username, isAdmin: false });
}

app.post('/api/auth/email/verify-code', async (req, res) => {
  try {
    if (!allowRequest('verify', req.ip, 30)) {
      return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
    }

    const email = normalizeEmail(req.body?.email);
    const code = String(req.body?.code || '').replace(/\s+/g, '');
    if (!isValidEmail(email) || !/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'Enter the 6-digit code from your email' });
    }

    const loginCode = await dbGet(
      'SELECT * FROM login_codes WHERE email = ? AND used = 0 AND user_id IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1',
      [email, Date.now()]
    );

    if (!loginCode || loginCode.attempts >= MAX_CODE_ATTEMPTS) {
      return res.status(401).json({ error: 'Invalid or expired code' });
    }

    if (!safeEqualHex(hashValue(code), loginCode.code_hash)) {
      await dbRun('UPDATE login_codes SET attempts = attempts + 1 WHERE id = ?', [loginCode.id]);
      return res.status(401).json({ error: 'Invalid or expired code' });
    }

    await completeEmailLogin(req, res, loginCode);
  } catch (error) {
    console.error('Verify code error:', error);
    res.status(500).json({ error: 'Sign-in failed' });
  }
});

app.post('/api/auth/email/verify-link', async (req, res) => {
  try {
    if (!allowRequest('verify', req.ip, 30)) {
      return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
    }

    const token = String(req.body?.token || '');
    if (!/^[0-9a-f]{64}$/.test(token)) {
      return res.status(401).json({ error: 'Invalid or expired link' });
    }

    const loginCode = await dbGet(
      'SELECT * FROM login_codes WHERE token_hash = ? AND used = 0 AND user_id IS NULL AND expires_at > ?',
      [hashValue(token), Date.now()]
    );

    if (!loginCode) {
      return res.status(401).json({ error: 'Invalid or expired link' });
    }

    await completeEmailLogin(req, res, loginCode);
  } catch (error) {
    console.error('Verify link error:', error);
    res.status(500).json({ error: 'Sign-in failed' });
  }
});

// Profile completion for existing users (first name, last name, verified email)

app.put('/api/profile', requireAuth, async (req, res) => {
  try {
    const firstName = normalizeName(req.body?.firstName);
    const lastName = normalizeName(req.body?.lastName);
    if (!firstName || !lastName) {
      return res.status(400).json({ error: 'First name and last name are required (50 characters max)' });
    }

    await dbRun('UPDATE users SET first_name = ?, last_name = ? WHERE id = ?', [firstName, lastName, req.session.userId]);
    res.json({ success: true });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(500).json({ error: 'Failed to save your name' });
  }
});

app.post('/api/profile/email/request-code', requireAuth, async (req, res) => {
  try {
    const config = await getSmtpConfig();
    if (!isEmailLoginAvailable(config)) {
      return res.status(503).json({ error: 'Email verification is not available right now' });
    }

    if (!allowRequest('profile-email', `${req.session.userId}`, 10)) {
      return res.status(429).json({ error: 'Too many requests. Please try again later.' });
    }

    const email = normalizeEmail(req.body?.email);
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Enter a valid email address' });
    }

    const owner = await dbGet('SELECT id FROM users WHERE email = ? AND id != ?', [email, req.session.userId]);
    if (owner) {
      return res.status(400).json({ error: 'That email address is already used by another account' });
    }

    const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    const now = Date.now();

    await dbRun('UPDATE login_codes SET used = 1 WHERE user_id = ? AND used = 0', [req.session.userId]);
    await dbRun(
      'INSERT INTO login_codes (id, email, code_hash, token_hash, expires_at, created_at, user_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [generateUuid(), email, hashValue(code), hashValue(crypto.randomBytes(32).toString('hex')), now + CODE_TTL_MS, now, req.session.userId]
    );

    try {
      await sendEmail(config, {
        to: email,
        subject: `Your Fi-Cal verification code: ${code}`,
        text: `Your Fi-Cal email verification code is: ${code}\n\nThis code expires in ${CODE_TTL_MS / 60000} minutes. If you did not request it, you can ignore this email.`
      });
    } catch (error) {
      console.error('Failed to send verification email:', error.message);
      return res.status(502).json({ error: 'Could not send the email. Please try again later.' });
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Profile email request error:', error);
    res.status(500).json({ error: 'Could not send a verification code' });
  }
});

app.post('/api/profile/email/verify', requireAuth, async (req, res) => {
  try {
    if (!allowRequest('verify', req.ip, 30)) {
      return res.status(429).json({ error: 'Too many attempts. Please try again later.' });
    }

    const code = String(req.body?.code || '').replace(/\s+/g, '');
    if (!/^\d{6}$/.test(code)) {
      return res.status(400).json({ error: 'Enter the 6-digit code from your email' });
    }

    const loginCode = await dbGet(
      'SELECT * FROM login_codes WHERE user_id = ? AND used = 0 AND expires_at > ? ORDER BY created_at DESC LIMIT 1',
      [req.session.userId, Date.now()]
    );

    if (!loginCode || loginCode.attempts >= MAX_CODE_ATTEMPTS) {
      return res.status(401).json({ error: 'Invalid or expired code' });
    }

    if (!safeEqualHex(hashValue(code), loginCode.code_hash)) {
      await dbRun('UPDATE login_codes SET attempts = attempts + 1 WHERE id = ?', [loginCode.id]);
      return res.status(401).json({ error: 'Invalid or expired code' });
    }

    const owner = await dbGet('SELECT id FROM users WHERE email = ? AND id != ?', [loginCode.email, req.session.userId]);
    if (owner) {
      return res.status(400).json({ error: 'That email address is already used by another account' });
    }

    const claimed = await dbRun('UPDATE login_codes SET used = 1 WHERE id = ? AND used = 0', [loginCode.id]);
    if (!claimed.changes) {
      return res.status(401).json({ error: 'Invalid or expired code' });
    }

    await dbRun('UPDATE users SET email = ? WHERE id = ?', [loginCode.email, req.session.userId]);
    res.json({ success: true, email: loginCode.email });
  } catch (error) {
    console.error('Profile email verify error:', error);
    res.status(500).json({ error: 'Could not verify the code' });
  }
});

app.get('/api/admin/smtp', requireAdmin, async (req, res) => {
  try {
    const config = await getSmtpConfig();
    res.json({
      enabled: config.enabled,
      host: config.host,
      port: config.port,
      secure: config.secure,
      user: config.user,
      hasPassword: Boolean(config.pass),
      from: config.from,
      baseUrl: config.baseUrl
    });
  } catch (error) {
    console.error('Load SMTP settings error:', error);
    res.status(500).json({ error: 'Failed to load SMTP settings' });
  }
});

app.put('/api/admin/smtp', requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const enabled = Boolean(body.enabled);
    const host = String(body.host || '').trim();
    const port = Number.parseInt(body.port, 10);
    const secure = Boolean(body.secure);
    const user = String(body.user || '').trim();
    const from = String(body.from || '').trim();
    const baseUrl = String(body.baseUrl || '').trim().replace(/\/+$/, '');

    if (host.length > 255 || /[\s/]/.test(host)) {
      return res.status(400).json({ error: 'Enter a valid SMTP host name' });
    }

    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return res.status(400).json({ error: 'Port must be between 1 and 65535' });
    }

    if (from && !isValidFromAddress(from)) {
      return res.status(400).json({ error: 'From address must be an email like "Fi-Cal <no-reply@example.com>"' });
    }

    if (baseUrl && !/^https?:\/\/[^\s/]+(\/\S*)?$/i.test(baseUrl)) {
      return res.status(400).json({ error: 'Base URL must start with http:// or https://' });
    }

    if (enabled && (!host || !from)) {
      return res.status(400).json({ error: 'Host and From address are required to enable email sign-in' });
    }

    const stored = await readStoredSmtp();
    const next = { enabled, host, port, secure, user, from, baseUrl, passEnc: stored.passEnc };

    if (body.clearPassword) {
      delete next.passEnc;
    } else if (typeof body.password === 'string' && body.password !== '') {
      next.passEnc = encryptSecret(body.password);
    }

    await setSetting('smtp', JSON.stringify(next));
    res.json({ success: true });
  } catch (error) {
    console.error('Save SMTP settings error:', error);
    res.status(500).json({ error: 'Failed to save SMTP settings' });
  }
});

app.post('/api/admin/smtp/test', requireAdmin, async (req, res) => {
  try {
    const to = normalizeEmail(req.body?.to);
    if (!isValidEmail(to)) {
      return res.status(400).json({ error: 'Enter a valid recipient email address' });
    }

    const config = await getSmtpConfig();
    if (!config.host || !config.from) {
      return res.status(400).json({ error: 'Save a host and From address first' });
    }

    await sendEmail(config, {
      to,
      subject: 'Fi-Cal SMTP test',
      text: 'This is a test email from Fi-Cal. Your SMTP settings work.'
    });

    res.json({ success: true });
  } catch (error) {
    console.error('SMTP test error:', error.message);
    res.status(502).json({ error: `Could not send test email: ${error.message}` });
  }
});

app.get('/api/admin/activity', requireAdmin, async (req, res) => {
  try {
    const now = Date.now();
    const onlineWindowMs = 10 * 60 * 1000;
    const rows = await dbAll(
      'SELECT id, username, first_name, last_name, is_admin, last_active_at FROM users'
    );
    const users = rows.map((user) => {
      const lastActiveMs = user.last_active_at ? Date.parse(user.last_active_at) : NaN;
      const hasActivity = Number.isFinite(lastActiveMs);
      return {
        id: user.id,
        username: user.username,
        name: `${user.first_name || ''} ${user.last_name || ''}`.trim() || user.username,
        isAdmin: Boolean(user.is_admin),
        isCurrentUser: user.id === req.session.userId,
        lastActiveAt: hasActivity ? new Date(lastActiveMs).toISOString() : null,
        minutesAgo: hasActivity ? Math.max(0, Math.floor((now - lastActiveMs) / 60000)) : null,
        online: hasActivity && now - lastActiveMs <= onlineWindowMs
      };
    }).sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return (b.lastActiveAt || '').localeCompare(a.lastActiveAt || '');
    });
    const activeCount = users.filter((u) => u.online && !u.isCurrentUser).length;
    res.json({
      users,
      activeCount,
      safeToDeploy: activeCount === 0,
      onlineWindowMinutes: 10,
      serverTime: new Date(now).toISOString()
    });
  } catch (error) {
    console.error('Admin activity error:', error);
    res.status(500).json({ error: 'Failed to load site activity' });
  }
});

app.get('/api/admin/users', requireAdmin, async (req, res) => {
  try {
    const users = await dbAll(
      `SELECT
        u.id,
        u.username,
        u.email,
        u.first_name,
        u.last_name,
        u.is_admin,
        u.created_at,
        COUNT(DISTINCT a.id) AS account_count,
        COUNT(DISTINCT t.id) AS transaction_count
      FROM users u
      LEFT JOIN accounts a ON a.user_id = u.id
      LEFT JOIN transactions t ON t.account_id = a.id
      GROUP BY u.id, u.username, u.email, u.first_name, u.last_name, u.is_admin, u.created_at
      ORDER BY u.created_at ASC, u.username ASC`
    );

    res.json({
      users: users.map((user) => ({
        id: user.id,
        username: user.username,
        email: user.email || '',
        firstName: user.first_name || '',
        lastName: user.last_name || '',
        isAdmin: Boolean(user.is_admin),
        createdAt: user.created_at,
        accountCount: user.account_count || 0,
        transactionCount: user.transaction_count || 0,
        isCurrentUser: user.id === req.session.userId
      }))
    });
  } catch (error) {
    console.error('List users error:', error);
    res.status(500).json({ error: 'Failed to load users' });
  }
});

app.post('/api/admin/users', requireAdmin, async (req, res) => {
  try {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '').trim();
    const { isAdmin } = req.body;

    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }

    if (password.length < 4) {
      return res.status(400).json({ error: 'Password must be at least 4 characters' });
    }

    const existing = await dbGet('SELECT id FROM users WHERE username = ?', [username]);
    if (existing) {
      return res.status(400).json({ error: 'Username already exists' });
    }

    const email = normalizeEmail(req.body?.email);
    const firstName = normalizeName(req.body?.firstName);
    const lastName = normalizeName(req.body?.lastName);

    if (!firstName || !lastName) {
      return res.status(400).json({ error: 'First name and last name are required (50 characters max)' });
    }

    if (!isValidEmail(email)) {
      return res.status(400).json({ error: 'Enter a valid email address' });
    }

    if (await dbGet('SELECT id FROM users WHERE email = ?', [email])) {
      return res.status(400).json({ error: 'Email is already linked to another user' });
    }

    const userId = generateUuid();
    const passwordHash = await bcrypt.hash(password, 10);
    const adminFlag = isAdmin ? 1 : 0;

    await dbRun(
      'INSERT INTO users (id, username, email, first_name, last_name, password_hash, is_admin) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [userId, username.trim(), email, firstName, lastName, passwordHash, adminFlag]
    );

    res.status(201).json({ success: true, id: userId });
  } catch (error) {
    console.error('Create user error:', error);
    res.status(500).json({ error: 'Failed to create user' });
  }
});

app.patch('/api/admin/users/:userId', requireAdmin, async (req, res) => {
  try {
    const { userId } = req.params;
    const { isAdmin } = req.body;
    const hasPassword = Object.prototype.hasOwnProperty.call(req.body || {}, 'password');
    const password = hasPassword ? String(req.body.password || '').trim() : undefined;
    const targetUser = await dbGet('SELECT id, is_admin FROM users WHERE id = ?', [userId]);

    if (!targetUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (typeof isAdmin === 'boolean') {
      if (req.session.userId === userId && !isAdmin) {
        return res.status(400).json({ error: 'You cannot remove your own admin access' });
      }

      if (!isAdmin) {
        const adminCount = await dbGet('SELECT COUNT(*) AS count FROM users WHERE is_admin = 1');
        if (targetUser.is_admin && adminCount && adminCount.count <= 1) {
          return res.status(400).json({ error: 'At least one admin must remain' });
        }
      }

      await dbRun('UPDATE users SET is_admin = ? WHERE id = ?', [isAdmin ? 1 : 0, userId]);
    }

    if (hasPassword) {
      if (password.length < 4) {
        return res.status(400).json({ error: 'Password must be at least 4 characters' });
      }

      const passwordHash = await bcrypt.hash(password, 10);
      await dbRun('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, userId]);
      await destroyUserSessions(userId, req.sessionID);
    }

    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'firstName')
      || Object.prototype.hasOwnProperty.call(req.body || {}, 'lastName')) {
      const firstName = normalizeName(req.body.firstName);
      const lastName = normalizeName(req.body.lastName);
      if (!firstName || !lastName) {
        return res.status(400).json({ error: 'First name and last name are required (50 characters max)' });
      }

      await dbRun('UPDATE users SET first_name = ?, last_name = ? WHERE id = ?', [firstName, lastName, userId]);
    }

    if (Object.prototype.hasOwnProperty.call(req.body || {}, 'email')) {
      const email = normalizeEmail(req.body.email);
      if (email) {
        if (!isValidEmail(email)) {
          return res.status(400).json({ error: 'Enter a valid email address' });
        }

        const emailOwner = await dbGet('SELECT id FROM users WHERE email = ? AND id != ?', [email, userId]);
        if (emailOwner) {
          return res.status(400).json({ error: 'Email is already linked to another user' });
        }
      }

      await dbRun('UPDATE users SET email = ? WHERE id = ?', [email || null, userId]);
    }

    res.json({ success: true });
  } catch (error) {
    console.error('Update user error:', error);
    res.status(500).json({ error: 'Failed to update user' });
  }
});

app.delete('/api/admin/users/:userId', requireAdmin, async (req, res) => {
  try {
    const { userId } = req.params;

    if (req.session.userId === userId) {
      return res.status(400).json({ error: 'You cannot delete your own account' });
    }

    const targetUser = await dbGet('SELECT id, is_admin FROM users WHERE id = ?', [userId]);
    if (!targetUser) {
      return res.status(404).json({ error: 'User not found' });
    }

    if (targetUser.is_admin) {
      const adminCount = await dbGet('SELECT COUNT(*) AS count FROM users WHERE is_admin = 1');
      if (adminCount && adminCount.count <= 1) {
        return res.status(400).json({ error: 'At least one admin must remain' });
      }
    }

    await withTransaction(async (tx) => {
      await deleteUserData(tx, userId);
      await tx.run('DELETE FROM user_preferences WHERE user_id = ?', [userId]);
      await tx.run('DELETE FROM users WHERE id = ?', [userId]);
    });
    await destroyUserSessions(userId);

    res.json({ success: true });
  } catch (error) {
    console.error('Delete user error:', error);
    res.status(500).json({ error: 'Failed to delete user' });
  }
});

// API Routes

// Get all accounts
app.get('/api/accounts', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    const accounts = await dbAll('SELECT * FROM accounts WHERE user_id = ? ORDER BY position ASC, rowid ASC', [userId]);
    
    // Fetch transactions for each account
    const accountsWithTransactions = await Promise.all(
      accounts.map(async (account) => {
        const transactions = await dbAll(
          'SELECT * FROM transactions WHERE account_id = ? ORDER BY date ASC',
          [account.id]
        );
        
        // Map transactions to camelCase
        const mappedTransactions = transactions.map((txn) => ({
          excludedDates: (() => {
            if (!txn.excluded_dates) {
              return [];
            }

            try {
              const parsed = JSON.parse(txn.excluded_dates);
              return Array.isArray(parsed) ? parsed : [];
            } catch {
              return [];
            }
          })(),
          paidDates: (() => {
            if (!txn.paid_dates) return [];
            try {
              const parsed = JSON.parse(txn.paid_dates);
              return Array.isArray(parsed) ? parsed : [];
            } catch {
              return [];
            }
          })(),
          id: txn.id,
          date: txn.date,
          payee: txn.payee,
          description: txn.description,
          notes: txn.notes,
          amount: txn.amount,
          color: txn.color || null,
          recurrence: txn.recurrence,
          recurrenceEndDate: txn.recurrence_end_date || null,
          moveWeekendToFriday: txn.move_weekend_to_friday === 1,
          linkedTransactionId: txn.linked_transaction_id || null,
          linkedAccountId: txn.linked_account_id || null,
        }));
        
        // Expand recurring transactions
        const expandedTransactions = expandRecurringTransactions(mappedTransactions);
        
        return {
          id: account.id,
          name: account.name,
          color: account.color || null,
          accountType: account.account_type === 'goal' || account.account_type === 'credit'
            ? account.account_type : 'regular',
          goalType: account.goal_type || null,
          goalTarget: account.goal_target ?? null,
          goalTargetDate: account.goal_target_date || null,
          creditLimit: account.credit_limit ?? null,
          statementBalance: account.statement_balance ?? null,
          paymentDueDate: account.payment_due_date || null,
          revision: account.revision || 0,
          transactions: expandedTransactions
        };
      })
    );
    
    res.json(accountsWithTransactions);
  } catch (error) {
    console.error('Error fetching accounts:', error);
    res.status(500).json({ error: 'Failed to fetch accounts' });
  }
});

const TXN_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function optionalText(value, maxLength) {
  return typeof value === 'string' && value !== '' ? value.slice(0, maxLength) : null;
}

function normalizeTransactionPayload(txn) {
  if (!txn || typeof txn !== 'object') {
    throw new HttpError(400, 'Invalid transaction');
  }

  const amount = Number(txn.amount);
  const description = typeof txn.description === 'string' ? txn.description.trim() : '';
  if (typeof txn.id !== 'string' || !txn.id || txn.id.length > 200
    || !TXN_DATE_PATTERN.test(String(txn.date)) || !description || !Number.isFinite(amount)) {
    throw new HttpError(400, 'Each transaction needs an id, a date, a description, and an amount');
  }

  const excludedDates = Array.isArray(txn.excludedDates)
    ? txn.excludedDates.filter((value) => typeof value === 'string' && TXN_DATE_PATTERN.test(value))
    : [];

  const paidDates = Array.isArray(txn.paidDates)
    ? [...new Set(txn.paidDates.filter((value) => typeof value === 'string' && TXN_DATE_PATTERN.test(value)))].sort()
    : [];

  return {
    id: txn.id,
    date: txn.date,
    payee: optionalText(txn.payee, 200),
    description: description.slice(0, 200),
    notes: optionalText(txn.notes, 1000),
    amount,
    color: optionalText(txn.color, 20),
    recurrence: optionalText(txn.recurrence, 20) || 'one-time',
    excludedDates: JSON.stringify(excludedDates),
    paidDates: JSON.stringify(paidDates),
    recurrenceEndDate: typeof txn.recurrenceEndDate === 'string' && TXN_DATE_PATTERN.test(txn.recurrenceEndDate)
      ? txn.recurrenceEndDate
      : null,
    moveWeekendToFriday: txn.moveWeekendToFriday === true ? 1 : 0,
    linkedTransactionId: optionalText(txn.linkedTransactionId, 200),
    linkedAccountId: optionalText(txn.linkedAccountId, 200)
  };
}

function sendRouteError(res, error, fallbackMessage) {
  if (error instanceof HttpError) {
    return res.status(error.status).json({ error: error.message, ...error.details });
  }

  console.error(fallbackMessage, error);
  return res.status(500).json({ error: fallbackMessage });
}

// Save accounts. This never deletes anything: it creates/updates accounts (name, color, order) and,
// only for accounts that include a `transactions` array, replaces that account's transactions.
// Everything is applied in one transaction. When `baseRevision` is sent for an account and the
// stored revision differs, another window or device changed it, so the save is rejected (409).
app.post('/api/accounts', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    const accountsPayload = Array.isArray(req.body) ? req.body : [req.body];
    const seenIds = new Set();

    for (const account of accountsPayload) {
      if (!account || typeof account.id !== 'string' || !account.id || account.id.length > 200
        || typeof account.name !== 'string' || !account.name.trim() || seenIds.has(account.id)) {
        throw new HttpError(400, 'Each account needs a unique id and a name');
      }

      if (account.transactions !== undefined && !Array.isArray(account.transactions)) {
        throw new HttpError(400, 'Account transactions must be a list');
      }

      seenIds.add(account.id);
    }

    const GOAL_TYPES = new Set([
      'savings', 'vacation', 'car', 'home', 'emergency',
      'debt', 'budget', 'education', 'gift', 'custom'
    ]);

    const normalized = accountsPayload.map((account) => {
      const accountType = account.accountType === 'goal' || account.accountType === 'credit'
        ? account.accountType : 'regular';
      const goalTarget = Number(account.goalTarget);
      if (accountType === 'goal' && (!Number.isFinite(goalTarget) || goalTarget <= 0)) {
        throw new HttpError(400, 'A Budget / Goal account needs a target amount above zero');
      }
      const creditLimit = Number(account.creditLimit);
      if (accountType === 'credit' && (!Number.isFinite(creditLimit) || creditLimit <= 0)) {
        throw new HttpError(400, 'A credit card account needs a credit limit above zero');
      }
      const hasStatement = account.statementBalance !== null
        && account.statementBalance !== undefined && account.statementBalance !== '';
      const statementBalance = hasStatement ? Number(account.statementBalance) : null;
      if (accountType === 'credit' && hasStatement
        && (!Number.isFinite(statementBalance) || statementBalance < 0)) {
        throw new HttpError(400, 'Statement balance cannot be negative');
      }
      return {
        id: account.id,
        name: account.name.trim().slice(0, 100),
        color: optionalText(account.color, 20),
        accountType,
        goalType: accountType === 'goal'
          ? (GOAL_TYPES.has(account.goalType) ? account.goalType : 'custom')
          : null,
        goalTarget: accountType === 'goal' ? goalTarget : null,
        goalTargetDate: accountType === 'goal'
          && typeof account.goalTargetDate === 'string'
          && TXN_DATE_PATTERN.test(account.goalTargetDate)
          ? account.goalTargetDate
          : null,
        creditLimit: accountType === 'credit' ? creditLimit : null,
        statementBalance: accountType === 'credit' ? statementBalance : null,
        paymentDueDate: accountType === 'credit'
          && typeof account.paymentDueDate === 'string'
          && TXN_DATE_PATTERN.test(account.paymentDueDate)
          ? account.paymentDueDate
          : null,
        baseRevision: Number.isInteger(account.baseRevision) ? account.baseRevision : null,
        transactions: Array.isArray(account.transactions) ? account.transactions.map(normalizeTransactionPayload) : null
      };
    });

    const revisions = await withTransaction(async (tx) => {
      const result = {};

      for (const [position, account] of normalized.entries()) {
        const existing = await tx.get('SELECT user_id, revision FROM accounts WHERE id = ?', [account.id]);
        if (existing && existing.user_id !== userId) {
          throw new HttpError(403, 'Account not found or access denied');
        }

        if (existing) {
          await tx.run(
            'UPDATE accounts SET name = ?, color = ?, position = ?, account_type = ?, goal_type = ?, goal_target = ?, goal_target_date = ?, credit_limit = ?, statement_balance = ?, payment_due_date = ? WHERE id = ?',
            [account.name, account.color, position, account.accountType, account.goalType,
              account.goalTarget, account.goalTargetDate, account.creditLimit,
              account.statementBalance, account.paymentDueDate, account.id]
          );
        } else {
          await tx.run(
            'INSERT INTO accounts (id, user_id, name, color, position, revision, account_type, goal_type, goal_target, goal_target_date, credit_limit, statement_balance, payment_due_date) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)',
            [account.id, userId, account.name, account.color, position, account.accountType,
              account.goalType, account.goalTarget, account.goalTargetDate, account.creditLimit,
              account.statementBalance, account.paymentDueDate]
          );
        }

        let revision = existing ? existing.revision : 0;

        if (account.transactions) {
          if (existing && account.baseRevision !== null && account.baseRevision !== existing.revision) {
            throw new HttpError(409, 'Your data was changed in another window or device.', {
              conflictAccountIds: [account.id]
            });
          }

          await tx.run('DELETE FROM transactions WHERE account_id = ?', [account.id]);

          for (const txn of account.transactions) {
            // A transaction can move between this user's own accounts, never into someone else's.
            await tx.run(
              'DELETE FROM transactions WHERE id = ? AND account_id IN (SELECT id FROM accounts WHERE user_id = ?)',
              [txn.id, userId]
            );

            try {
              await tx.run(
                `INSERT INTO transactions
                 (id, account_id, date, payee, description, notes, amount, color, recurrence, excluded_dates, paid_dates, recurrence_end_date, move_weekend_to_friday, linked_transaction_id, linked_account_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                  txn.id, account.id, txn.date, txn.payee, txn.description, txn.notes, txn.amount, txn.color,
                  txn.recurrence, txn.excludedDates, txn.paidDates, txn.recurrenceEndDate, txn.moveWeekendToFriday,
                  txn.linkedTransactionId, txn.linkedAccountId
                ]
              );
            } catch (insertError) {
              if (insertError && insertError.code === 'SQLITE_CONSTRAINT') {
                throw new HttpError(400, 'A transaction id is already in use');
              }
              throw insertError;
            }
          }

          revision += 1;
          await tx.run('UPDATE accounts SET revision = ? WHERE id = ?', [revision, account.id]);
        }

        result[account.id] = revision;
      }

      return result;
    });

    res.json({ success: true, revisions });
  } catch (error) {
    sendRouteError(res, error, 'Failed to save accounts');
  }
});

// Delete one account (and its transactions, history and budgets). The last account cannot be deleted.
app.delete('/api/accounts/:accountId', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    const { accountId } = req.params;

    await withTransaction(async (tx) => {
      const account = await tx.get('SELECT id FROM accounts WHERE id = ? AND user_id = ?', [accountId, userId]);
      if (!account) {
        throw new HttpError(404, 'Account not found');
      }

      const count = await tx.get('SELECT COUNT(*) AS count FROM accounts WHERE user_id = ?', [userId]);
      if (count.count <= 1) {
        throw new HttpError(400, 'You must keep at least one account');
      }

      await tx.run('DELETE FROM transactions WHERE account_id = ?', [accountId]);
      await tx.run('DELETE FROM entry_histories WHERE account_id = ?', [accountId]);
      await tx.run('DELETE FROM budgets WHERE account_id = ?', [accountId]);
      await tx.run('DELETE FROM active_account WHERE user_id = ? AND account_id = ?', [userId, accountId]);
      await tx.run('DELETE FROM accounts WHERE id = ?', [accountId]);
    });

    res.json({ success: true });
  } catch (error) {
    sendRouteError(res, error, 'Failed to delete account');
  }
});

// Get active account ID
app.get('/api/active-account', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    const result = await dbGet('SELECT account_id FROM active_account WHERE user_id = ?', [userId]);
    res.json({ activeAccountId: result?.account_id || null });
  } catch (error) {
    console.error('Error fetching active account:', error);
    res.status(500).json({ error: 'Failed to fetch active account' });
  }
});

// Set active account ID
app.post('/api/active-account', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    const { activeAccountId } = req.body;

    if (activeAccountId) {
      const ownedAccount = await dbGet('SELECT id FROM accounts WHERE id = ? AND user_id = ?', [activeAccountId, userId]);
      if (!ownedAccount) {
        return res.status(403).json({ error: 'Account not found or access denied' });
      }
    }
    
    await dbRun(
      'INSERT OR REPLACE INTO active_account (user_id, account_id) VALUES (?, ?)',
      [userId, activeAccountId]
    );
    
    res.json({ success: true });
  } catch (error) {
    console.error('Error setting active account:', error);
    res.status(500).json({ error: 'Failed to set active account' });
  }
});

// Get entry histories
app.get('/api/entry-histories/:accountId', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    const { accountId } = req.params;
    
    // Verify account belongs to user
    const account = await dbGet('SELECT id FROM accounts WHERE id = ? AND user_id = ?', [accountId, userId]);
    if (!account) {
      return res.status(403).json({ error: 'Account not found or access denied' });
    }
    const payeeResult = await dbGet(
      'SELECT entries FROM entry_histories WHERE key = ? AND account_id = ?',
      [`payee-${accountId}`, accountId]
    );
    const descriptionResult = await dbGet(
      'SELECT entries FROM entry_histories WHERE key = ? AND account_id = ?',
      [`description-${accountId}`, accountId]
    );
    const amountResult = await dbGet(
      'SELECT entries FROM entry_histories WHERE key = ? AND account_id = ?',
      [`amount-${accountId}`, accountId]
    );
    
    res.json({
      payees: payeeResult ? JSON.parse(payeeResult.entries) : [],
      descriptions: descriptionResult ? JSON.parse(descriptionResult.entries) : [],
      amounts: amountResult ? JSON.parse(amountResult.entries) : []
    });
  } catch (error) {
    console.error('Error fetching entry histories:', error);
    res.status(500).json({ error: 'Failed to fetch entry histories' });
  }
});

// Save entry histories
app.post('/api/entry-histories/:accountId', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    const { accountId } = req.params;
    
    // Verify account belongs to user
    const account = await dbGet('SELECT id FROM accounts WHERE id = ? AND user_id = ?', [accountId, userId]);
    if (!account) {
      return res.status(403).json({ error: 'Account not found or access denied' });
    }
    const { payees, descriptions, amounts } = req.body;
    
    await dbRun(
      'INSERT OR REPLACE INTO entry_histories (key, account_id, entries) VALUES (?, ?, ?)',
      [`payee-${accountId}`, accountId, JSON.stringify(payees || [])]
    );
    
    await dbRun(
      'INSERT OR REPLACE INTO entry_histories (key, account_id, entries) VALUES (?, ?, ?)',
      [`description-${accountId}`, accountId, JSON.stringify(descriptions || [])]
    );

    await dbRun(
      'INSERT OR REPLACE INTO entry_histories (key, account_id, entries) VALUES (?, ?, ?)',
      [`amount-${accountId}`, accountId, JSON.stringify(amounts || [])]
    );
    
    res.json({ success: true });
  } catch (error) {
    console.error('Error saving entry histories:', error);
    res.status(500).json({ error: 'Failed to save entry histories' });
  }
});

// Removes everything a user owns except the user row itself.
async function deleteUserData(tx, userId) {
  await tx.run('DELETE FROM transactions WHERE account_id IN (SELECT id FROM accounts WHERE user_id = ?)', [userId]);
  await tx.run('DELETE FROM entry_histories WHERE account_id IN (SELECT id FROM accounts WHERE user_id = ?)', [userId]);
  await tx.run('DELETE FROM budgets WHERE user_id = ?', [userId]);
  await tx.run('DELETE FROM alert_log WHERE user_id = ?', [userId]);
  await tx.run('DELETE FROM user_preferences WHERE user_id = ?', [userId]);
  await tx.run('DELETE FROM login_codes WHERE user_id = ?', [userId]);
  await tx.run('DELETE FROM active_account WHERE user_id = ?', [userId]);
  await tx.run("DELETE FROM sessions WHERE json_extract(sess, '$.userId') = ?", [userId]);
  await tx.run('DELETE FROM accounts WHERE user_id = ?', [userId]);
}

// Clear all database data
app.delete('/api/clear-all', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    await withTransaction((tx) => deleteUserData(tx, userId));
    await destroyUserSessions(userId);
    req.session.destroy(() => {
      console.log('Database cleared successfully');
      res.json({ success: true, message: 'All data cleared' });
    });
  } catch (error) {
    sendRouteError(res, error, 'Failed to clear database');
  }
});

// Profile, preferences, and data export

function mapPreferences(row) {
  return {
    alertsNegativeBalance: Boolean(row && row.alerts_negative_balance),
    alertsBillReminders: Boolean(row && row.alerts_bill_reminders),
    reminderDays: row ? row.reminder_days : 2
  };
}

app.get('/api/profile', requireAuth, async (req, res) => {
  try {
    const user = await dbGet(
      'SELECT username, first_name, last_name, email, is_admin FROM users WHERE id = ?',
      [req.session.userId]
    );
    if (!user) {
      return res.status(404).json({ error: 'Account not found' });
    }

    const preferences = await dbGet('SELECT * FROM user_preferences WHERE user_id = ?', [req.session.userId]);
    const emailAvailable = isEmailLoginAvailable(await getSmtpConfig());

    res.json({
      username: user.username,
      firstName: user.first_name || '',
      lastName: user.last_name || '',
      email: user.email || '',
      isAdmin: Boolean(user.is_admin),
      emailAvailable,
      preferences: mapPreferences(preferences)
    });
  } catch (error) {
    sendRouteError(res, error, 'Failed to load your profile');
  }
});

app.put('/api/profile/preferences', requireAuth, async (req, res) => {
  try {
    const body = req.body || {};
    const negative = body.alertsNegativeBalance === true ? 1 : 0;
    const bills = body.alertsBillReminders === true ? 1 : 0;
    const reminderDays = Number.parseInt(body.reminderDays, 10);

    if (!Number.isInteger(reminderDays) || reminderDays < 0 || reminderDays > 14) {
      throw new HttpError(400, 'Reminder days must be between 0 and 14');
    }

    if (negative || bills) {
      const user = await dbGet('SELECT email FROM users WHERE id = ?', [req.session.userId]);
      if (!user || !user.email) {
        throw new HttpError(400, 'Add and verify your email address before turning on email alerts');
      }

      if (!isEmailLoginAvailable(await getSmtpConfig())) {
        throw new HttpError(400, 'Email is not set up on this server yet. Ask an administrator to enable it.');
      }
    }

    await dbRun(
      `INSERT INTO user_preferences (user_id, alerts_negative_balance, alerts_bill_reminders, reminder_days)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         alerts_negative_balance = excluded.alerts_negative_balance,
         alerts_bill_reminders = excluded.alerts_bill_reminders,
         reminder_days = excluded.reminder_days`,
      [req.session.userId, negative, bills, reminderDays]
    );

    // Turning alerts off and on again should start fresh.
    if (!negative) {
      await dbRun("DELETE FROM alert_log WHERE user_id = ? AND alert_key LIKE 'neg:%'", [req.session.userId]);
    }
    if (!bills) {
      await dbRun("DELETE FROM alert_log WHERE user_id = ? AND alert_key LIKE 'bills:%'", [req.session.userId]);
    }

    res.json({ success: true });
  } catch (error) {
    sendRouteError(res, error, 'Failed to save your preferences');
  }
});

app.post('/api/profile/alerts/test', requireAuth, async (req, res) => {
  try {
    if (!allowRequest('alert-test', req.session.userId, 5)) {
      throw new HttpError(429, 'Too many test emails. Please try again later.');
    }

    const user = await dbGet('SELECT id, email FROM users WHERE id = ?', [req.session.userId]);
    if (!user || !user.email) {
      throw new HttpError(400, 'Add and verify your email address first');
    }

    const preferences = await dbGet('SELECT reminder_days FROM user_preferences WHERE user_id = ?', [req.session.userId]);
    const result = await alertService.sendTestAlert(user, preferences ? preferences.reminder_days : 2);
    if (!result.sent) {
      throw new HttpError(400, result.reason);
    }

    res.json({ success: true });
  } catch (error) {
    if (!(error instanceof HttpError)) {
      console.error('Test alert error:', error.message);
      return res.status(502).json({ error: 'Could not send the test email. Please try again later.' });
    }
    sendRouteError(res, error, 'Could not send the test email');
  }
});

// Everything the user owns, as a JSON download.
app.get('/api/export', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    const user = await dbGet('SELECT username, first_name, last_name, email FROM users WHERE id = ?', [userId]);
    const accounts = await dbAll(
      'SELECT id, name, color, account_type, goal_type, goal_target, goal_target_date, credit_limit, statement_balance, payment_due_date FROM accounts WHERE user_id = ? ORDER BY position ASC, rowid ASC',
      [userId]
    );

    const exportedAccounts = [];
    for (const account of accounts) {
      const rows = await dbAll('SELECT * FROM transactions WHERE account_id = ? ORDER BY date ASC', [account.id]);
      const histories = await dbAll('SELECT key, entries FROM entry_histories WHERE account_id = ?', [account.id]);
      const history = {};
      for (const row of histories) {
        try {
          history[row.key.split('-')[0]] = JSON.parse(row.entries);
        } catch {
          // Skip unreadable history entries.
        }
      }

      exportedAccounts.push({
        id: account.id,
        name: account.name,
        color: account.color || null,
        accountType: account.account_type === 'goal' || account.account_type === 'credit'
          ? account.account_type : 'regular',
        goalType: account.goal_type || null,
        goalTarget: account.goal_target ?? null,
        goalTargetDate: account.goal_target_date || null,
        creditLimit: account.credit_limit ?? null,
        statementBalance: account.statement_balance ?? null,
        paymentDueDate: account.payment_due_date || null,
        transactions: rows.map((row) => ({
          id: row.id,
          date: row.date,
          payee: row.payee,
          description: row.description,
          notes: row.notes,
          amount: row.amount,
          color: row.color,
          recurrence: row.recurrence,
          excludedDates: (() => {
            try {
              const parsed = JSON.parse(row.excluded_dates || '[]');
              return Array.isArray(parsed) ? parsed : [];
            } catch {
              return [];
            }
          })(),
          paidDates: (() => {
            try {
              const parsed = JSON.parse(row.paid_dates || '[]');
              return Array.isArray(parsed) ? parsed : [];
            } catch {
              return [];
            }
          })(),
          recurrenceEndDate: row.recurrence_end_date,
          moveWeekendToFriday: row.move_weekend_to_friday === 1,
          linkedTransactionId: row.linked_transaction_id,
          linkedAccountId: row.linked_account_id
        })),
        entryHistory: history
      });
    }

    const budgets = await dbAll(
      'SELECT account_id, group_by, category, monthly_limit FROM budgets WHERE user_id = ?',
      [userId]
    );
    const preferences = await dbGet('SELECT * FROM user_preferences WHERE user_id = ?', [userId]);

    const fileDate = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="fi-cal-export-${fileDate}.json"`);
    res.send(JSON.stringify({
      app: 'fi-cal',
      exportedAt: new Date().toISOString(),
      user: {
        username: user.username,
        firstName: user.first_name || '',
        lastName: user.last_name || '',
        email: user.email || ''
      },
      preferences: mapPreferences(preferences),
      accounts: exportedAccounts,
      budgets: budgets.map((budget) => ({
        accountId: budget.account_id,
        groupBy: budget.group_by,
        category: budget.category,
        monthlyLimit: budget.monthly_limit
      }))
    }, null, 2));
  } catch (error) {
    sendRouteError(res, error, 'Failed to export your data');
  }
});

// Delete the signed-in user's own account and everything in it.
app.delete('/api/profile', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    if (req.body?.confirm !== 'DELETE') {
      throw new HttpError(400, 'Type DELETE to confirm');
    }

    const user = await dbGet('SELECT is_admin FROM users WHERE id = ?', [userId]);
    if (!user) {
      throw new HttpError(404, 'Account not found');
    }

    if (user.is_admin) {
      const adminCount = await dbGet('SELECT COUNT(*) AS count FROM users WHERE is_admin = 1');
      if (adminCount && adminCount.count <= 1) {
        throw new HttpError(400, 'You are the only administrator. Make another user an admin first.');
      }
    }

    await withTransaction(async (tx) => {
      await deleteUserData(tx, userId);
      await tx.run('DELETE FROM user_preferences WHERE user_id = ?', [userId]);
      await tx.run('DELETE FROM login_codes WHERE user_id = ?', [userId]);
      await tx.run('DELETE FROM users WHERE id = ?', [userId]);
    });
    await destroyUserSessions(userId);

    req.session.destroy(() => res.json({ success: true }));
  } catch (error) {
    sendRouteError(res, error, 'Failed to delete your account');
  }
});

// Budgets: a monthly spending limit for a category (or merchant) of one account.
const BUDGET_GROUPS = new Set(['description', 'merchant']);

async function requireOwnedAccount(userId, accountId) {
  const account = typeof accountId === 'string'
    ? await dbGet('SELECT id FROM accounts WHERE id = ? AND user_id = ?', [accountId, userId])
    : null;
  if (!account) {
    throw new HttpError(403, 'Account not found or access denied');
  }
}

app.get('/api/budgets', requireAuth, async (req, res) => {
  try {
    await requireOwnedAccount(req.session.userId, req.query.accountId);
    const rows = await dbAll(
      'SELECT id, group_by, category, monthly_limit FROM budgets WHERE user_id = ? AND account_id = ? ORDER BY category COLLATE NOCASE',
      [req.session.userId, req.query.accountId]
    );
    res.json(rows.map((row) => ({
      id: row.id,
      groupBy: row.group_by,
      category: row.category,
      monthlyLimit: row.monthly_limit
    })));
  } catch (error) {
    sendRouteError(res, error, 'Failed to load budgets');
  }
});

app.put('/api/budgets', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    const { accountId } = req.body || {};
    const groupBy = String(req.body?.groupBy || '');
    const category = String(req.body?.category || '').trim().slice(0, 100);
    const monthlyLimit = Number(req.body?.monthlyLimit);

    await requireOwnedAccount(userId, accountId);

    if (!BUDGET_GROUPS.has(groupBy) || !category) {
      throw new HttpError(400, 'Choose a category for the budget');
    }

    if (!Number.isFinite(monthlyLimit) || monthlyLimit <= 0 || monthlyLimit > 1e9) {
      throw new HttpError(400, 'The monthly limit must be greater than zero');
    }

    const limit = Math.round(monthlyLimit * 100) / 100;
    await dbRun(
      `INSERT INTO budgets (id, user_id, account_id, group_by, category, monthly_limit)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, account_id, group_by, category) DO UPDATE SET monthly_limit = excluded.monthly_limit`,
      [generateUuid(), userId, accountId, groupBy, category, limit]
    );

    res.json({ success: true });
  } catch (error) {
    sendRouteError(res, error, 'Failed to save the budget');
  }
});

app.delete('/api/budgets/:budgetId', requireAuth, async (req, res) => {
  try {
    const result = await dbRun('DELETE FROM budgets WHERE id = ? AND user_id = ?', [req.params.budgetId, req.session.userId]);
    if (!result.changes) {
      throw new HttpError(404, 'Budget not found');
    }
    res.json({ success: true });
  } catch (error) {
    sendRouteError(res, error, 'Failed to delete the budget');
  }
});

// Database backups (administrators)
const BACKUP_DIR = path.join(dataDir, 'backups');
const BACKUP_NAME_PATTERN = /^finance-\d{8}-\d{6}\.db$/;
const BACKUP_KEEP = Math.max(1, Number.parseInt(process.env.BACKUP_KEEP || '7', 10) || 7);
const BACKUP_INTERVAL_HOURS = Number.parseFloat(process.env.BACKUP_INTERVAL_HOURS || '24');

function listBackups() {
  if (!fs.existsSync(BACKUP_DIR)) {
    return [];
  }

  return fs.readdirSync(BACKUP_DIR)
    .filter((name) => BACKUP_NAME_PATTERN.test(name))
    .map((name) => {
      const stats = fs.statSync(path.join(BACKUP_DIR, name));
      return { name, size: stats.size, createdAt: stats.mtime.toISOString() };
    })
    .sort((a, b) => b.name.localeCompare(a.name));
}

async function createBackup() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const name = `finance-${stamp}.db`;
  const target = path.join(BACKUP_DIR, name);

  // VACUUM INTO writes a consistent copy even while the app is running.
  await dbRun('VACUUM INTO ?', [target]);

  for (const old of listBackups().slice(BACKUP_KEEP)) {
    try {
      fs.unlinkSync(path.join(BACKUP_DIR, old.name));
    } catch (error) {
      console.error('Could not remove old backup:', error.message);
    }
  }

  return name;
}

app.get('/api/admin/backups', requireAdmin, (req, res) => {
  res.json({ backups: listBackups(), keep: BACKUP_KEEP, intervalHours: BACKUP_INTERVAL_HOURS });
});

app.post('/api/admin/backups', requireAdmin, async (req, res) => {
  try {
    const name = await createBackup();
    res.status(201).json({ success: true, name });
  } catch (error) {
    sendRouteError(res, error, 'Failed to create a backup');
  }
});

app.get('/api/admin/backups/:name', requireAdmin, (req, res) => {
  if (!BACKUP_NAME_PATTERN.test(req.params.name)) {
    return res.status(404).json({ error: 'Backup not found' });
  }

  const file = path.join(BACKUP_DIR, req.params.name);
  if (!fs.existsSync(file)) {
    return res.status(404).json({ error: 'Backup not found' });
  }

  res.download(file, req.params.name);
});

// Full backup: one passphrase-encrypted file with the whole database plus the key that protects the
// saved SMTP password, so everything can be restored on a brand-new installation.
// Layout: magic | salt(16) | iv(12) | auth tag(16) | AES-256-GCM(gzip(metaLength(4) | meta JSON | database)).
const FULL_BACKUP_MAGIC = Buffer.from('FICALBK1');
const FULL_BACKUP_MIN_PASSPHRASE = 8;
const FULL_BACKUP_HEADER_BYTES = FULL_BACKUP_MAGIC.length + 16 + 12 + 16;
const RESTORE_TABLES = ['users', 'accounts', 'transactions', 'settings', 'user_preferences', 'budgets', 'active_account', 'entry_histories', 'alert_log'];

let appVersion = 'unknown';
try {
  appVersion = require('./package.json').version;
} catch {
  // Version is informational only.
}

function sealFullBackup(meta, databaseBytes, passphrase) {
  const metaBytes = Buffer.from(JSON.stringify(meta), 'utf8');
  const lengthBytes = Buffer.alloc(4);
  lengthBytes.writeUInt32BE(metaBytes.length);

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', crypto.scryptSync(passphrase, salt, 32), iv);
  const encrypted = Buffer.concat([
    cipher.update(zlib.gzipSync(Buffer.concat([lengthBytes, metaBytes, databaseBytes]))),
    cipher.final()
  ]);

  return Buffer.concat([FULL_BACKUP_MAGIC, salt, iv, cipher.getAuthTag(), encrypted]);
}

function openFullBackup(file, passphrase) {
  if (file.length <= FULL_BACKUP_HEADER_BYTES || !file.subarray(0, FULL_BACKUP_MAGIC.length).equals(FULL_BACKUP_MAGIC)) {
    throw new HttpError(400, 'This is not a Fi-Cal full backup file');
  }

  let offset = FULL_BACKUP_MAGIC.length;
  const salt = file.subarray(offset, offset += 16);
  const iv = file.subarray(offset, offset += 12);
  const tag = file.subarray(offset, offset += 16);

  let plain;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', crypto.scryptSync(passphrase, salt, 32), iv);
    decipher.setAuthTag(tag);
    plain = zlib.gunzipSync(Buffer.concat([decipher.update(file.subarray(offset)), decipher.final()]));
  } catch {
    throw new HttpError(400, 'Wrong passphrase, or the backup file is damaged');
  }

  try {
    const metaLength = plain.readUInt32BE(0);
    return {
      meta: JSON.parse(plain.subarray(4, 4 + metaLength).toString('utf8')),
      databaseBytes: plain.subarray(4 + metaLength)
    };
  } catch {
    throw new HttpError(400, 'The backup file is damaged');
  }
}

function openSqliteFile(file, mode) {
  return new Promise((resolve, reject) => {
    const handle = new sqlite3.Database(file, mode, (error) => (error ? reject(error) : resolve(handle)));
  });
}

function sqliteAll(handle, sql) {
  return new Promise((resolve, reject) => {
    handle.all(sql, (error, rows) => (error ? reject(error) : resolve(rows || [])));
  });
}

function sqliteExec(handle, sql) {
  return new Promise((resolve, reject) => {
    handle.exec(sql, (error) => (error ? reject(error) : resolve()));
  });
}

function closeSqlite(handle) {
  return new Promise((resolve) => handle.close(() => resolve()));
}

app.post('/api/admin/full-backup', requireAdmin, async (req, res) => {
  const passphrase = typeof req.body?.passphrase === 'string' ? req.body.passphrase : '';
  if (passphrase.length < FULL_BACKUP_MIN_PASSPHRASE) {
    return res.status(400).json({ error: `Use a passphrase of at least ${FULL_BACKUP_MIN_PASSPHRASE} characters` });
  }

  const temp = path.join(dataDir, `full-backup-${crypto.randomBytes(6).toString('hex')}.tmp.db`);
  try {
    await dbRun('VACUUM INTO ?', [temp]);

    // Sign-in sessions and one-time codes are not part of a backup.
    const copy = await openSqliteFile(temp, sqlite3.OPEN_READWRITE);
    try {
      await sqliteExec(copy, 'DELETE FROM sessions; DELETE FROM login_codes;');
    } finally {
      await closeSqlite(copy);
    }

    const file = sealFullBackup(
      { format: 1, createdAt: new Date().toISOString(), appVersion, settingsKey: SETTINGS_KEY.toString('hex') },
      fs.readFileSync(temp),
      passphrase
    );

    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    res.set({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `attachment; filename="fical-full-backup-${stamp}.fcbackup"`,
      'Cache-Control': 'no-store'
    });
    res.send(file);
  } catch (error) {
    sendRouteError(res, error, 'Failed to create the full backup');
  } finally {
    fs.rmSync(temp, { force: true });
  }
});

async function restoreFromDatabaseFile(file, meta) {
  const source = await openSqliteFile(file, sqlite3.OPEN_READONLY);
  try {
    let sourceTables;
    try {
      sourceTables = new Set((await sqliteAll(source, "SELECT name FROM sqlite_master WHERE type = 'table'")).map((row) => row.name));
    } catch {
      throw new HttpError(400, 'The backup does not contain a valid database');
    }

    if (!sourceTables.has('users')) {
      throw new HttpError(400, 'The backup does not contain any users');
    }

    return await withTransaction(async (tx) => {
      // Checked again inside the write lock so two restores can never overlap.
      const current = await tx.get('SELECT COUNT(*) AS count FROM users');
      if (current.count > 0) {
        throw new HttpError(409, 'This server already has users. Restore is only available on a new, empty installation.');
      }

      const counts = {};
      for (const table of RESTORE_TABLES) {
        if (!sourceTables.has(table)) {
          continue;
        }

        // Only columns that exist on both sides are copied, so backups from other versions still load.
        const targetColumns = new Set((await tx.all(`PRAGMA table_info(${table})`)).map((column) => column.name));
        const columns = (await sqliteAll(source, `PRAGMA table_info(${table})`))
          .map((column) => column.name)
          .filter((name) => targetColumns.has(name));
        if (!columns.length) {
          continue;
        }

        const quoted = columns.map((name) => `"${name}"`).join(', ');
        const rows = await sqliteAll(source, `SELECT ${quoted} FROM ${table}`);
        const insert = `INSERT OR REPLACE INTO ${table} (${quoted}) VALUES (${columns.map(() => '?').join(', ')})`;
        for (const row of rows) {
          await tx.run(insert, columns.map((name) => row[name]));
        }
        counts[table] = rows.length;
      }

      const admins = await tx.get('SELECT COUNT(*) AS count FROM users WHERE is_admin = 1');
      if (!counts.users || !admins.count) {
        throw new HttpError(400, 'The backup must contain at least one administrator');
      }

      // The saved SMTP password was encrypted with the old server's key; re-encrypt it with this one.
      let smtpPasswordRestored = null;
      const smtpRow = await tx.get("SELECT value FROM settings WHERE key = 'smtp'");
      if (smtpRow) {
        try {
          const stored = JSON.parse(smtpRow.value);
          if (stored.passEnc) {
            try {
              const oldKey = Buffer.from(String(meta.settingsKey || ''), 'hex');
              stored.passEnc = encryptSecret(decryptSecret(stored.passEnc, oldKey));
              smtpPasswordRestored = true;
            } catch {
              delete stored.passEnc;
              smtpPasswordRestored = false;
            }
            await tx.run("UPDATE settings SET value = ? WHERE key = 'smtp'", [JSON.stringify(stored)]);
          }
        } catch {
          smtpPasswordRestored = false;
        }
      }

      return { users: counts.users, accounts: counts.accounts || 0, transactions: counts.transactions || 0, smtpPasswordRestored };
    });
  } finally {
    await closeSqlite(source);
  }
}

// Public on purpose, but only works while the server has no users, so a live server can't be overwritten.
let restoreInProgress = false;
app.post('/api/restore', express.raw({ type: 'application/octet-stream', limit: '200mb' }), async (req, res) => {
  if (restoreInProgress) {
    return res.status(409).json({ error: 'A restore is already running' });
  }

  restoreInProgress = true;
  const temp = path.join(dataDir, `restore-${crypto.randomBytes(6).toString('hex')}.tmp.db`);
  try {
    if (!allowRequest('restore', req.ip, 10)) {
      throw new HttpError(429, 'Too many attempts. Please try again later.');
    }

    const existing = await dbGet('SELECT COUNT(*) AS count FROM users');
    if (existing.count > 0) {
      throw new HttpError(409, 'This server already has users. Restore is only available on a new, empty installation.');
    }

    if (!Buffer.isBuffer(req.body) || !req.body.length) {
      throw new HttpError(400, 'Choose a backup file to restore');
    }

    let passphrase = '';
    try {
      passphrase = decodeURIComponent(req.get('x-backup-passphrase') || '');
    } catch {
      passphrase = '';
    }
    if (!passphrase) {
      throw new HttpError(400, 'Enter the backup passphrase');
    }

    const { meta, databaseBytes } = openFullBackup(req.body, passphrase);
    fs.writeFileSync(temp, databaseBytes, { mode: 0o600 });
    res.json({ success: true, ...(await restoreFromDatabaseFile(temp, meta)) });
  } catch (error) {
    sendRouteError(res, error, 'Failed to restore the backup');
  } finally {
    restoreInProgress = false;
    fs.rmSync(temp, { force: true });
  }
});

function startBackupSchedule() {
  if (!(BACKUP_INTERVAL_HOURS > 0)) {
    return;
  }

  const intervalMs = BACKUP_INTERVAL_HOURS * 60 * 60 * 1000;
  const runIfDue = async () => {
    try {
      const latest = listBackups()[0];
      if (!latest || Date.now() - new Date(latest.createdAt).getTime() >= intervalMs) {
        console.log(`Automatic backup created: ${await createBackup()}`);
      }
    } catch (error) {
      console.error('Automatic backup failed:', error);
    }
  };

  setTimeout(runIfDue, 2 * 60 * 1000).unref();
  setInterval(runIfDue, Math.min(intervalMs, 60 * 60 * 1000)).unref();
}

const alertService = createAlertService({ dbAll, dbGet, dbRun, getSmtpConfig, isEmailLoginAvailable, sendEmail });

// Start serving only after the schema is ready.
dbReady.then(() => {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
    console.log(`Access from other computers: http://<your-computer-ip>:${PORT}`);
  });
  alertService.start();
  startBackupSchedule();
});

// Graceful shutdown
process.on('SIGINT', () => {
  db.close((err) => {
    if (err) console.error(err);
    console.log('Database closed');
    process.exit(0);
  });
});
