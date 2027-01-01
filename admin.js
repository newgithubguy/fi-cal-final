const API_BASE_URL = window.location.protocol === "file:" ? "http://localhost:3000/api" : "/api";

const createUserForm = document.getElementById("createUserForm");
const newUsernameInput = document.getElementById("newUsername");
const newPasswordInput = document.getElementById("newPassword");
const newIsAdminInput = document.getElementById("newIsAdmin");
const newEmailInput = document.getElementById("newEmail");
const newFirstNameInput = document.getElementById("newFirstName");
const newLastNameInput = document.getElementById("newLastName");
const smtpForm = document.getElementById("smtpForm");
const smtpTestForm = document.getElementById("smtpTestForm");
const smtpMessage = document.getElementById("smtpMessage");
const smtpFields = {
  enabled: document.getElementById("smtpEnabled"),
  host: document.getElementById("smtpHost"),
  port: document.getElementById("smtpPort"),
  secure: document.getElementById("smtpSecure"),
  user: document.getElementById("smtpUser"),
  password: document.getElementById("smtpPassword"),
  clearPassword: document.getElementById("smtpClearPassword"),
  from: document.getElementById("smtpFrom"),
  baseUrl: document.getElementById("smtpBaseUrl")
};
const smtpPasswordHint = document.getElementById("smtpPasswordHint");
const smtpClearPasswordRow = document.getElementById("smtpClearPasswordRow");
const smtpTestToInput = document.getElementById("smtpTestTo");
const usersTableBody = document.getElementById("usersTableBody");
const adminMessage = document.getElementById("adminMessage");
const refreshUsersBtn = document.getElementById("refreshUsersBtn");
const adminUsernameDisplay = document.getElementById("adminUsernameDisplay");
const activityBanner = document.getElementById("activityBanner");
const activityList = document.getElementById("activityList");
const refreshActivityBtn = document.getElementById("refreshActivityBtn");

function setMessage(message, type = "info") {
  adminMessage.textContent = message;
  adminMessage.dataset.type = type;
}

function setSmtpMessage(message, type = "info") {
  smtpMessage.textContent = message;
  smtpMessage.dataset.type = type;
}

function formatCreatedAt(value) {
  if (!value) {
    return "Unknown";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleString();
}

function buildUserRow(user) {
  const row = document.createElement("tr");

  const userCell = document.createElement("td");
  const userName = document.createElement("div");
  userName.className = "admin-user-name";
  const fullName = `${user.firstName || ""} ${user.lastName || ""}`.trim();
  userName.textContent = fullName || user.username;
  userCell.appendChild(userName);

  if (fullName) {
    const usernameMeta = document.createElement("div");
    usernameMeta.className = "admin-user-meta";
    usernameMeta.textContent = `Username: ${user.username}`;
    userCell.appendChild(usernameMeta);
  }

  if (user.email) {
    const emailMeta = document.createElement("div");
    emailMeta.className = "admin-user-meta";
    emailMeta.textContent = user.email;
    userCell.appendChild(emailMeta);
  }

  if (user.isCurrentUser) {
    const currentSessionMeta = document.createElement("div");
    currentSessionMeta.className = "admin-user-meta";
    currentSessionMeta.textContent = "Current session";
    userCell.appendChild(currentSessionMeta);
  }
  row.appendChild(userCell);

  const roleCell = document.createElement("td");
  const label = document.createElement("label");
  label.className = `admin-toggle ${user.isCurrentUser ? "is-locked" : ""}`;

  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = Boolean(user.isAdmin);
  checkbox.disabled = Boolean(user.isCurrentUser);
  checkbox.dataset.action = "toggle-admin";
  checkbox.dataset.userId = user.id;
  label.appendChild(checkbox);

  const statusText = document.createElement("span");
  statusText.textContent = user.isAdmin ? "Admin" : "Standard";
  label.appendChild(statusText);
  roleCell.appendChild(label);
  row.appendChild(roleCell);

  const createdCell = document.createElement("td");
  createdCell.textContent = formatCreatedAt(user.createdAt);
  row.appendChild(createdCell);

  const dataCell = document.createElement("td");
  dataCell.textContent = `${user.accountCount} accounts, ${user.transactionCount} transactions`;
  row.appendChild(dataCell);

  const actionsCell = document.createElement("td");
  const actionsWrap = document.createElement("div");
  actionsWrap.className = "admin-actions";

  const resetButton = document.createElement("button");
  resetButton.type = "button";
  resetButton.className = "back-link admin-action-btn";
  resetButton.dataset.action = "reset-password";
  resetButton.dataset.userId = user.id;
  resetButton.dataset.username = user.username;
  resetButton.textContent = "Reset password";
  actionsWrap.appendChild(resetButton);

  const emailButton = document.createElement("button");
  emailButton.type = "button";
  emailButton.className = "back-link admin-action-btn";
  emailButton.dataset.action = "set-email";
  emailButton.dataset.userId = user.id;
  emailButton.dataset.username = user.username;
  emailButton.dataset.email = user.email || "";
  emailButton.textContent = user.email ? "Change email" : "Set email";
  actionsWrap.appendChild(emailButton);

  const nameButton = document.createElement("button");
  nameButton.type = "button";
  nameButton.className = "back-link admin-action-btn";
  nameButton.dataset.action = "set-name";
  nameButton.dataset.userId = user.id;
  nameButton.dataset.username = user.username;
  nameButton.dataset.firstName = user.firstName || "";
  nameButton.dataset.lastName = user.lastName || "";
  nameButton.textContent = user.firstName || user.lastName ? "Edit name" : "Set name";
  actionsWrap.appendChild(nameButton);

  const deleteButton = document.createElement("button");
  deleteButton.type = "button";
  deleteButton.className = "admin-delete-btn";
  deleteButton.dataset.action = "delete-user";
  deleteButton.dataset.userId = user.id;
  deleteButton.dataset.username = user.username;
  deleteButton.disabled = Boolean(user.isCurrentUser);
  deleteButton.textContent = "Delete";
  actionsWrap.appendChild(deleteButton);

  actionsCell.appendChild(actionsWrap);
  row.appendChild(actionsCell);

  return row;
}

async function apiRequest(path, options = {}) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    ...options
  });

  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }

  if (!response.ok) {
    throw new Error(payload.error || "Request failed");
  }

  return payload;
}

async function loadUsers() {
  usersTableBody.innerHTML = '<tr><td colspan="5" class="admin-empty">Loading users...</td></tr>';

  try {
    const { users } = await apiRequest("/admin/users");

    if (!users.length) {
      usersTableBody.innerHTML = '<tr><td colspan="5" class="admin-empty">No users found.</td></tr>';
      return;
    }

    usersTableBody.innerHTML = "";
    users.forEach((user) => {
      usersTableBody.appendChild(buildUserRow(user));
    });
  } catch (error) {
    usersTableBody.innerHTML = "";
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 5;
    cell.className = "admin-empty";
    cell.textContent = error.message;
    row.appendChild(cell);
    usersTableBody.appendChild(row);
    setMessage(error.message, "error");
  }
}

async function checkAdminAccess() {
  try {
    const auth = await apiRequest("/auth/status", { method: "GET" });
    if (!auth.authenticated) {
      window.location.href = "/login.html";
      return false;
    }

    if (!auth.isAdmin) {
      window.location.href = "/index.html";
      return false;
    }

    adminUsernameDisplay.textContent = `Logged in as: ${auth.username}`;
    return true;
  } catch {
    window.location.href = "/login.html";
    return false;
  }
}

createUserForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  const username = newUsernameInput.value.trim();
  const password = newPasswordInput.value;
  const isAdmin = newIsAdminInput.checked;
  const email = newEmailInput.value.trim();
  const firstName = newFirstNameInput.value.trim();
  const lastName = newLastNameInput.value.trim();

  if (!username || !password || !firstName || !lastName || !email) {
    setMessage("First name, last name, email, username and password are required.", "error");
    return;
  }

  try {
    await apiRequest("/admin/users", {
      method: "POST",
      body: JSON.stringify({ username, password, isAdmin, email, firstName, lastName })
    });

    createUserForm.reset();
    setMessage(`Created user ${username}.`, "success");
    await loadUsers();
  } catch (error) {
    setMessage(error.message, "error");
  }
});

refreshUsersBtn.addEventListener("click", async () => {
  setMessage("Refreshing users...");
  await loadUsers();
  setMessage("User list refreshed.", "success");
});

usersTableBody.addEventListener("click", async (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) {
    return;
  }

  const action = target.dataset.action;
  const userId = target.dataset.userId;
  const username = target.dataset.username;

  if (!action || !userId) {
    return;
  }

  if (action === "set-name") {
    const nextFirst = window.prompt(`First name for ${username}:`, target.dataset.firstName || "");
    if (nextFirst === null) {
      return;
    }

    const nextLast = window.prompt(`Last name for ${username}:`, target.dataset.lastName || "");
    if (nextLast === null) {
      return;
    }

    try {
      await apiRequest(`/admin/users/${userId}`, {
        method: "PATCH",
        body: JSON.stringify({ firstName: nextFirst.trim(), lastName: nextLast.trim() })
      });
      setMessage(`Name updated for ${username}.`, "success");
      await loadUsers();
    } catch (error) {
      setMessage(error.message, "error");
    }
    return;
  }

  if (action === "set-email") {
    const nextEmail = window.prompt(
      `Email for ${username} (used for email sign-in). Leave blank to remove:`,
      target.dataset.email || ""
    );
    if (nextEmail === null) {
      return;
    }

    try {
      await apiRequest(`/admin/users/${userId}`, {
        method: "PATCH",
        body: JSON.stringify({ email: nextEmail.trim() })
      });
      setMessage(`Email updated for ${username}.`, "success");
      await loadUsers();
    } catch (error) {
      setMessage(error.message, "error");
    }
    return;
  }
  if (action === "reset-password") {
    const nextPassword = window.prompt(`Enter a new password for ${username}:`);
    if (nextPassword === null) {
      return;
    }

    const normalizedPassword = nextPassword.trim();
    if (normalizedPassword.length < 4) {
      setMessage("Password must be at least 4 characters (excluding spaces).", "error");
      return;
    }

    const confirmPassword = window.prompt(`Re-enter the new password for ${username}:`);
    if (confirmPassword === null) {
      return;
    }

    if (confirmPassword.trim() !== normalizedPassword) {
      setMessage("Passwords did not match. Password was not changed.", "error");
      return;
    }

    try {
      await apiRequest(`/admin/users/${userId}`, {
        method: "PATCH",
        body: JSON.stringify({ password: normalizedPassword })
      });
      setMessage(`Password updated for ${username}.`, "success");
    } catch (error) {
      setMessage(error.message, "error");
    }
    return;
  }

  if (action === "delete-user") {
    const confirmed = window.confirm(`Delete ${username} and all of their data?`);
    if (!confirmed) {
      return;
    }

    try {
      await apiRequest(`/admin/users/${userId}`, {
        method: "DELETE"
      });
      setMessage(`Deleted ${username}.`, "success");
      await loadUsers();
    } catch (error) {
      setMessage(error.message, "error");
    }
  }
});

usersTableBody.addEventListener("change", async (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement) || target.dataset.action !== "toggle-admin") {
    return;
  }

  const userId = target.dataset.userId;
  const isAdmin = target.checked;

  try {
    await apiRequest(`/admin/users/${userId}`, {
      method: "PATCH",
      body: JSON.stringify({ isAdmin })
    });
    setMessage("User role updated.", "success");
    await loadUsers();
  } catch (error) {
    target.checked = !isAdmin;
    setMessage(error.message, "error");
  }
});

async function loadSmtpSettings() {
  try {
    const settings = await apiRequest("/admin/smtp");
    smtpFields.enabled.checked = Boolean(settings.enabled);
    smtpFields.host.value = settings.host || "";
    smtpFields.port.value = settings.port || 587;
    smtpFields.secure.checked = Boolean(settings.secure);
    smtpFields.user.value = settings.user || "";
    smtpFields.password.value = "";
    smtpFields.clearPassword.checked = false;
    smtpFields.from.value = settings.from || "";
    smtpFields.baseUrl.value = settings.baseUrl || "";
    smtpClearPasswordRow.hidden = !settings.hasPassword;
    smtpPasswordHint.textContent = settings.hasPassword
      ? "A password is saved. Leave blank to keep it."
      : "No password saved.";
  } catch (error) {
    setSmtpMessage(error.message, "error");
  }
}

smtpForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  setSmtpMessage("Saving...");

  try {
    await apiRequest("/admin/smtp", {
      method: "PUT",
      body: JSON.stringify({
        enabled: smtpFields.enabled.checked,
        host: smtpFields.host.value.trim(),
        port: smtpFields.port.value,
        secure: smtpFields.secure.checked,
        user: smtpFields.user.value.trim(),
        password: smtpFields.password.value,
        clearPassword: smtpFields.clearPassword.checked,
        from: smtpFields.from.value.trim(),
        baseUrl: smtpFields.baseUrl.value.trim()
      })
    });
    setSmtpMessage("SMTP settings saved.", "success");
    await loadSmtpSettings();
  } catch (error) {
    setSmtpMessage(error.message, "error");
  }
});

smtpTestForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  setSmtpMessage("Sending test email...");

  try {
    await apiRequest("/admin/smtp/test", {
      method: "POST",
      body: JSON.stringify({ to: smtpTestToInput.value.trim() })
    });
    setSmtpMessage("Test email sent. Check the inbox.", "success");
  } catch (error) {
    setSmtpMessage(error.message, "error");
  }
});

function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function setBackupMessage(message, type = "info") {
  const el = document.getElementById("backupMessage");
  el.textContent = message;
  el.dataset.type = type;
}

async function loadBackups() {
  const tbody = document.getElementById("backupsTableBody");
  try {
    const { backups, keep, intervalHours } = await apiRequest("/admin/backups");
    document.getElementById("backupInfo").textContent = intervalHours > 0
      ? `Automatic backups run about every ${intervalHours} hour(s); the newest ${keep} are kept.`
      : `Automatic backups are off (BACKUP_INTERVAL_HOURS=0). Manual backups keep the newest ${keep}.`;

    tbody.innerHTML = "";
    if (!backups.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="admin-empty">No backups yet.</td></tr>';
      return;
    }

    for (const backup of backups) {
      const row = document.createElement("tr");
      const nameCell = document.createElement("td");
      nameCell.textContent = backup.name;
      const createdCell = document.createElement("td");
      createdCell.textContent = formatCreatedAt(backup.createdAt);
      const sizeCell = document.createElement("td");
      sizeCell.textContent = formatBytes(backup.size);
      const linkCell = document.createElement("td");
      const link = document.createElement("a");
      link.className = "back-link";
      link.href = `${API_BASE_URL}/admin/backups/${encodeURIComponent(backup.name)}`;
      link.textContent = "Download";
      linkCell.appendChild(link);
      row.append(nameCell, createdCell, sizeCell, linkCell);
      tbody.appendChild(row);
    }
  } catch (error) {
    tbody.innerHTML = "";
    setBackupMessage(error.message, "error");
  }
}

document.getElementById("backupNowBtn").addEventListener("click", async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  setBackupMessage("Creating backup...");
  try {
    const { name } = await apiRequest("/admin/backups", { method: "POST", body: "{}" });
    setBackupMessage(`Created ${name}.`, "success");
    await loadBackups();
  } catch (error) {
    setBackupMessage(error.message, "error");
  } finally {
    button.disabled = false;
  }
});

function setFullBackupMessage(message, type = "info") {
  const el = document.getElementById("fullBackupMessage");
  el.textContent = message;
  el.dataset.type = type;
}

document.getElementById("fullBackupForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const passphrase = document.getElementById("fullBackupPassphrase").value;
  if (passphrase !== document.getElementById("fullBackupConfirm").value) {
    setFullBackupMessage("The passphrases do not match.", "error");
    return;
  }

  const button = form.querySelector("button[type=submit]");
  button.disabled = true;
  setFullBackupMessage("Creating full backup...");
  try {
    const response = await fetch(`${API_BASE_URL}/admin/full-backup`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passphrase })
    });

    if (!response.ok) {
      let message = "Failed to create the full backup";
      try {
        message = (await response.json()).error || message;
      } catch {
        // Keep the generic message.
      }
      throw new Error(message);
    }

    const match = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(await response.blob());
    link.download = match ? match[1] : "fical-full-backup.fcbackup";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(link.href);

    form.reset();
    setFullBackupMessage("Full backup downloaded. Keep the file and the passphrase safe.", "success");
  } catch (error) {
    setFullBackupMessage(error.message, "error");
  } finally {
    button.disabled = false;
  }
});


function formatActivityAgo(user) {
  if (user.minutesAgo === null || user.minutesAgo === undefined) {
    return "never active yet";
  }
  if (user.minutesAgo < 1) return "active just now";
  if (user.minutesAgo === 1) return "active 1 min ago";
  if (user.minutesAgo < 60) return `active ${user.minutesAgo} min ago`;
  const hours = Math.floor(user.minutesAgo / 60);
  if (hours < 24) return `active ${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "active 1 day ago" : `active ${days} days ago`;
}

async function loadActivity() {
  if (!activityBanner || !activityList) return;
  try {
    const response = await fetch(`${API_BASE_URL}/admin/activity`, { credentials: "include" });
    if (!response.ok) throw new Error("Failed to load site activity");
    const data = await response.json();

    activityBanner.classList.toggle("is-safe", Boolean(data.safeToDeploy));
    activityBanner.classList.toggle("is-busy", !data.safeToDeploy);
    activityBanner.textContent = data.safeToDeploy
      ? "Safe to bring down \u2014 nobody else active in the last 10 minutes."
      : `${data.activeCount} user${data.activeCount === 1 ? "" : "s"} active \u2014 wait or warn them before updating.`;

    activityList.replaceChildren();
    const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
    for (const user of data.users) {
      const recent = user.lastActiveAt && Date.parse(user.lastActiveAt) >= dayAgo;
      if (!user.online && !recent && user.minutesAgo !== null) continue;
      const row = document.createElement("div");
      row.className = `activity-row${user.online ? " is-online" : " is-recent"}`;
      const dot = document.createElement("span");
      dot.className = "activity-dot";
      const name = document.createElement("span");
      name.className = "activity-name";
      name.textContent = user.name + (user.isCurrentUser ? " (you)" : "") + (user.isAdmin && !user.isCurrentUser ? " \u00b7 Admin" : "");
      const meta = document.createElement("span");
      meta.className = "activity-meta";
      meta.textContent = formatActivityAgo(user);
      row.append(dot, name, meta);
      activityList.appendChild(row);
    }
    if (!activityList.children.length) {
      const empty = document.createElement("p");
      empty.className = "admin-user-meta";
      empty.textContent = "No activity recorded yet.";
      activityList.appendChild(empty);
    }
  } catch (error) {
    activityBanner.classList.remove("is-safe", "is-busy");
    activityBanner.textContent = "Could not load site activity.";
  }
}

if (refreshActivityBtn) {
  refreshActivityBtn.addEventListener("click", loadActivity);
}

async function initializeAdminConsole() {
  const allowed = await checkAdminAccess();
  if (!allowed) {
    return;
  }

  setMessage("Loading users...");
  await Promise.all([loadUsers(), loadSmtpSettings(), loadBackups(), loadActivity()]);
  setInterval(loadActivity, 30000);
  setMessage("Admin console ready.", "success");
}

initializeAdminConsole();
