const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const cors = require('cors');
const bodyParser = require('body-parser');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');
const nodemailer = require('nodemailer');

const app = express();
const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const DB_PATH = process.env.DB_PATH || '/data/finance.db';
const SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

if (!process.env.SESSION_SECRET) {
  console.warn('SESSION_SECRET not set; generated a random in-memory secret for this process only.');
}

// Ensure data directory exists
const dataDir = path.dirname(DB_PATH);
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

// Middleware
app.use(cors({
  origin: true,
  credentials: true
}));
app.use(bodyParser.json({ limit: '10mb' }));
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  proxy: true,
  cookie: {
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 1000 * 60 * 60 * 24 * 7 // 7 days
  }
}));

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

app.use(express.static(path.join(__dirname)));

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

// Initialize SQLite database
const db = new sqlite3.Database(DB_PATH, (err) => {
  if (err) {
    console.error('Error opening database:', err);
  } else {
    console.log('Connected to SQLite database');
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
      migrateLegacySchema().catch((err) => {
        console.error('Error running schema migration:', err);
      });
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

function decryptSecret(payload) {
  const [iv, tag, encrypted] = String(payload).split(':').map((part) => Buffer.from(part, 'base64'));
  const decipher = crypto.createDecipheriv('aes-256-gcm', SETTINGS_KEY, iv);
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

    await dbRun('DELETE FROM transactions WHERE account_id IN (SELECT id FROM accounts WHERE user_id = ?)', [userId]);
    await dbRun('DELETE FROM entry_histories WHERE account_id IN (SELECT id FROM accounts WHERE user_id = ?)', [userId]);
    await dbRun('DELETE FROM active_account WHERE user_id = ?', [userId]);
    await dbRun('DELETE FROM accounts WHERE user_id = ?', [userId]);
    await dbRun('DELETE FROM users WHERE id = ?', [userId]);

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
    const accounts = await dbAll('SELECT * FROM accounts WHERE user_id = ? ORDER BY rowid ASC', [userId]);
    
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

// Create account or replace all accounts
app.post('/api/accounts', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    const payload = req.body;
    const accountsPayload = Array.isArray(payload) ? payload : [payload];

    if (!accountsPayload.length) {
      return res.json({ success: true });
    }

    // Delete only this user's data
    await dbRun('DELETE FROM transactions WHERE account_id IN (SELECT id FROM accounts WHERE user_id = ?)', [userId]);
    await dbRun('DELETE FROM accounts WHERE user_id = ?', [userId]);

    for (const account of accountsPayload) {
      if (!account || !account.id || !account.name) {
        continue;
      }

      await dbRun(
        'INSERT OR REPLACE INTO accounts (id, user_id, name, color) VALUES (?, ?, ?, ?)',
        [account.id, userId, account.name, account.color || null]
      );

      for (const txn of account.transactions || []) {
        await dbRun(
          `INSERT OR REPLACE INTO transactions 
           (id, account_id, date, payee, description, notes, amount, color, recurrence, excluded_dates, recurrence_end_date, move_weekend_to_friday, linked_transaction_id, linked_account_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            txn.id,
            account.id,
            txn.date,
            txn.payee,
            txn.description,
            txn.notes,
            txn.amount,
            txn.color || null,
            txn.recurrence,
            JSON.stringify(Array.isArray(txn.excludedDates) ? txn.excludedDates : []),
            txn.recurrenceEndDate || null,
            txn.moveWeekendToFriday ? 1 : 0,
            txn.linkedTransactionId,
            txn.linkedAccountId
          ]
        );
      }
    }
    
    res.json({ success: true });
  } catch (error) {
    console.error('Error creating account:', error);
    res.status(500).json({ error: 'Failed to create account' });
  }
});

// Save transactions
app.post('/api/transactions', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    const { accountId, transactions } = req.body;
    
    // Verify account belongs to user
    const account = await dbGet('SELECT id FROM accounts WHERE id = ? AND user_id = ?', [accountId, userId]);
    if (!account) {
      return res.status(403).json({ error: 'Account not found or access denied' });
    }
    
    // Clear existing transactions for this account
    await dbRun('DELETE FROM transactions WHERE account_id = ?', [accountId]);
    
    // Insert new transactions
    for (const txn of transactions) {
      await dbRun(
        `INSERT INTO transactions 
         (id, account_id, date, payee, description, notes, amount, color, recurrence, excluded_dates, recurrence_end_date, move_weekend_to_friday, linked_transaction_id, linked_account_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          txn.id,
          accountId,
          txn.date,
          txn.payee,
          txn.description,
          txn.notes,
          txn.amount,
          txn.color || null,
          txn.recurrence,
          JSON.stringify(Array.isArray(txn.excludedDates) ? txn.excludedDates : []),
          txn.recurrenceEndDate || null,
          txn.moveWeekendToFriday ? 1 : 0,
          txn.linkedTransactionId,
          txn.linkedAccountId
        ]
      );
    }
    
    res.json({ success: true });
  } catch (error) {
    console.error('Error saving transactions:', error);
    res.status(500).json({ error: 'Failed to save transactions' });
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

// Clear all database data
app.delete('/api/clear-all', requireAuth, async (req, res) => {
  try {
    const userId = req.session.userId;
    await dbRun('DELETE FROM transactions WHERE account_id IN (SELECT id FROM accounts WHERE user_id = ?)', [userId]);
    await dbRun('DELETE FROM accounts WHERE user_id = ?', [userId]);
    await dbRun('DELETE FROM active_account WHERE user_id = ?', [userId]);
    await dbRun('DELETE FROM entry_histories WHERE account_id IN (SELECT id FROM accounts WHERE user_id = ?)', [userId]);
    
    console.log('Database cleared successfully');
    res.json({ success: true, message: 'All data cleared' });
  } catch (error) {
    console.error('Error clearing database:', error);
    res.status(500).json({ error: 'Failed to clear database' });
  }
});

// Start server
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on http://0.0.0.0:${PORT}`);
  console.log(`Access from other computers: http://<your-computer-ip>:${PORT}`);
});

// Graceful shutdown
process.on('SIGINT', () => {
  db.close((err) => {
    if (err) console.error(err);
    console.log('Database closed');
    process.exit(0);
  });
});
