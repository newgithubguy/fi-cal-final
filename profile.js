const API_BASE_URL = "/api";

const usernameDisplay = document.getElementById("profileUsernameDisplay");
const messageEl = document.getElementById("profileMessage");
const nameForm = document.getElementById("nameForm");
const firstNameInput = document.getElementById("firstNameInput");
const lastNameInput = document.getElementById("lastNameInput");
const currentEmail = document.getElementById("currentEmail");
const emailForm = document.getElementById("emailForm");
const newEmailInput = document.getElementById("newEmailInput");
const emailCodeLabel = document.getElementById("emailCodeLabel");
const emailCodeInput = document.getElementById("emailCodeInput");
const emailSubmitBtn = document.getElementById("emailSubmitBtn");
const emailUnavailable = document.getElementById("emailUnavailable");
const alertsForm = document.getElementById("alertsForm");
const alertNegative = document.getElementById("alertNegative");
const alertBills = document.getElementById("alertBills");
const reminderDaysInput = document.getElementById("reminderDaysInput");
const alertsUnavailable = document.getElementById("alertsUnavailable");
const testAlertBtn = document.getElementById("testAlertBtn");
const deleteForm = document.getElementById("deleteForm");
const deleteConfirmInput = document.getElementById("deleteConfirmInput");
const deleteAccountBtn = document.getElementById("deleteAccountBtn");

let codeRequested = false;

function setMessage(text, type = "info") {
  messageEl.textContent = text;
  messageEl.dataset.type = type;
}

async function apiRequest(path, options = {}) {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    ...options
  });

  let payload = {};
  try {
    payload = await response.json();
  } catch {
    payload = {};
  }

  if (response.status === 401) {
    window.location.href = "/login.html";
    throw new Error("Please sign in again.");
  }

  if (!response.ok) {
    throw new Error(payload.error || "Request failed");
  }

  return payload;
}

function resetEmailForm() {
  codeRequested = false;
  emailCodeLabel.hidden = true;
  emailCodeInput.value = "";
  emailCodeInput.required = false;
  newEmailInput.readOnly = false;
  newEmailInput.value = "";
  emailSubmitBtn.textContent = "Send verification code";
}

async function loadProfile() {
  const profile = await apiRequest("/profile");

  const fullName = `${profile.firstName} ${profile.lastName}`.trim();
  usernameDisplay.textContent = `Logged in as: ${fullName || profile.username}`;
  firstNameInput.value = profile.firstName;
  lastNameInput.value = profile.lastName;
  currentEmail.textContent = profile.email
    ? `Current email: ${profile.email}`
    : "No email address saved yet.";

  emailUnavailable.hidden = profile.emailAvailable;
  newEmailInput.disabled = !profile.emailAvailable;
  emailSubmitBtn.disabled = !profile.emailAvailable;

  alertNegative.checked = profile.preferences.alertsNegativeBalance;
  alertBills.checked = profile.preferences.alertsBillReminders;
  reminderDaysInput.value = profile.preferences.reminderDays;

  const canAlert = profile.emailAvailable && Boolean(profile.email);
  testAlertBtn.disabled = !canAlert;
  if (!profile.emailAvailable) {
    alertsUnavailable.textContent = "Email is not set up on this server yet, so alerts cannot be sent. Ask an administrator to enable it.";
  } else if (!profile.email) {
    alertsUnavailable.textContent = "Add and verify an email address (on the left) to turn on alerts.";
  }
  alertsUnavailable.hidden = canAlert;
}

nameForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await apiRequest("/profile", {
      method: "PUT",
      body: JSON.stringify({ firstName: firstNameInput.value.trim(), lastName: lastNameInput.value.trim() })
    });
    setMessage("Name saved.", "success");
    await loadProfile();
  } catch (error) {
    setMessage(error.message, "error");
  }
});

emailForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  emailSubmitBtn.disabled = true;

  try {
    if (!codeRequested) {
      await apiRequest("/profile/email/request-code", {
        method: "POST",
        body: JSON.stringify({ email: newEmailInput.value.trim() })
      });
      codeRequested = true;
      newEmailInput.readOnly = true;
      emailCodeLabel.hidden = false;
      emailCodeInput.required = true;
      emailCodeInput.focus();
      emailSubmitBtn.textContent = "Verify email";
      setMessage(`We sent a 6-digit code to ${newEmailInput.value.trim()}.`, "success");
    } else {
      await apiRequest("/profile/email/verify", {
        method: "POST",
        body: JSON.stringify({ code: emailCodeInput.value })
      });
      resetEmailForm();
      setMessage("Email verified and saved.", "success");
      await loadProfile();
    }
  } catch (error) {
    setMessage(error.message, "error");
  } finally {
    emailSubmitBtn.disabled = false;
  }
});

alertsForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    await apiRequest("/profile/preferences", {
      method: "PUT",
      body: JSON.stringify({
        alertsNegativeBalance: alertNegative.checked,
        alertsBillReminders: alertBills.checked,
        reminderDays: Number.parseInt(reminderDaysInput.value, 10)
      })
    });
    setMessage("Alert settings saved.", "success");
  } catch (error) {
    setMessage(error.message, "error");
  }
});

testAlertBtn.addEventListener("click", async () => {
  testAlertBtn.disabled = true;
  setMessage("Sending test email...");
  try {
    await apiRequest("/profile/alerts/test", { method: "POST", body: "{}" });
    setMessage("Test email sent. Check your inbox.", "success");
  } catch (error) {
    setMessage(error.message, "error");
  } finally {
    testAlertBtn.disabled = false;
  }
});

deleteConfirmInput.addEventListener("input", () => {
  deleteAccountBtn.disabled = deleteConfirmInput.value !== "DELETE";
});

deleteForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (deleteConfirmInput.value !== "DELETE" || !window.confirm("Permanently delete your account and all of its data?")) {
    return;
  }

  try {
    await apiRequest("/profile", { method: "DELETE", body: JSON.stringify({ confirm: "DELETE" }) });
    window.location.href = "/login.html";
  } catch (error) {
    setMessage(error.message, "error");
  }
});

loadProfile().catch((error) => setMessage(error.message, "error"));
