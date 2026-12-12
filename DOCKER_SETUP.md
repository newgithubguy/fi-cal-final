# Docker Setup Guide - Finance Calendar Mobile

Use this guide to run the mobile project in Docker.

## Build From Source (Default)

By default, Docker Compose builds the image from this repository using `Dockerfile`.

## Quick Start

Optional: create a local environment override from the template.

```bash
cd /path/to/fi-cal-final
cp .env.example .env
```

On PowerShell:

```powershell
cd C:\path\to\fi-cal-final
Copy-Item .env.example .env
```

```bash
cd /path/to/fi-cal-final
docker compose up -d --build
```

Access:
- Local: http://localhost:8081
- Network: http://YOUR_MACHINE_IP:8081

## Stop

```bash
docker compose down
```

## Logs

```bash
docker compose logs -f
```

## Data Persistence

- SQLite path in container: `/data/finance.db`
- Docker volume: `finance-calendar-mobile-data`
- The volume also holds `.settings.key` (encrypts the SMTP password saved in the Admin Console), `.session.secret` (used when `SESSION_SECRET` is not set), and `backups/` (automatic database backups; tune with `BACKUP_INTERVAL_HOURS` and `BACKUP_KEEP`). Keep the volume (or set `SETTINGS_ENCRYPTION_KEY` / `SESSION_SECRET`) so email sign-in and sessions keep working across rebuilds.

## Rebuild After Updates

If you need a clean rebuild after updates:

```bash
cd /path/to/fi-cal-final
git pull origin main
docker compose down
docker compose build --no-cache
docker compose up -d
```

### GitHub + Docker Update Checklist

```bash
cd /path/to/fi-cal-final
git fetch origin
git pull origin main
docker compose up -d --build
```

## Optional: GHCR Deploys

If you switch compose files to use `ghcr.io/newgithubguy/fi-cal-final:latest`, authenticate first when the package is private:

```bash
echo YOUR_GITHUB_TOKEN | docker login ghcr.io -u YOUR_GITHUB_USERNAME --password-stdin
```

Then hard refresh your browser:
- Windows/Linux: Ctrl + Shift + R or Ctrl + F5
- Mac: Cmd + Shift + R

## Recent Updates

- Opt-in email alerts (negative balance warnings, bill reminders), Profile page, monthly budgets, month totals
- Conflict-aware saving, persistent sessions, automatic database backups (`BACKUP_INTERVAL_HOURS`, `BACKUP_KEEP`)
- Email sign-in (one-time code / magic link) with SMTP configured in the Admin Console (optional `SMTP_*` and `BASE_URL` environment variables)
- Registration with first name, last name and a verified email
- Drag-and-drop account ordering
- Previous / current / following month transaction panels
- Account color customization: Assign colors to accounts for better organization
- Payee & Description manager: Edit or delete saved payees and descriptions
- Keyboard calculator input support
- Highlighted-day sidebar transactions
- Compact side-by-side workspace panels below the calendar
- Income/Expense type selector with color-coded dropdown
