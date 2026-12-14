# Portainer Setup Guide - Finance Calendar Mobile

This guide shows how to deploy the **mobile-friendly** app using Portainer.

## Prerequisites

- Docker installed on the host
- Portainer installed and running
- Access to this repository

## Deploy with a Stack (Recommended)

1. Open Portainer and go to **Stacks**
2. Click **Add Stack**
3. Name it: `finance-calendar-mobile`
4. Paste the stack content from [portainer-stack.yml](portainer-stack.yml)
5. Click **Deploy the stack**

Access the app:
- http://localhost:8081
- http://YOUR_MACHINE_IP:8081

## Stack YAML (copy/paste)

```yaml
services:
  finance-calendar-mobile:
    build:
      context: https://github.com/newgithubguy/fi-cal-final.git#main
      dockerfile: Dockerfile
      args:
        APP_VERSION: "1.7.0"
    container_name: finance-calendar-mobile
    ports:
      - "8081:3000"
    volumes:
      - finance-calendar-mobile-data:/data
    environment:
      - TZ=UTC
      - NODE_ENV=production
      - DB_PATH=/data/finance.db
      - SESSION_SECRET=change-this-to-random-secret-in-production
      - APP_VERSION=1.7.0
    restart: unless-stopped
    healthcheck:
      test: ["CMD", "node", "-e", "require('http').get('http://localhost:3000/api/health', (r) => {if (r.statusCode !== 200) process.exit(1)})"]
      interval: 30s
      timeout: 10s
      retries: 3
      start_period: 10s

volumes:
  finance-calendar-mobile-data:
    driver: local
```

## Updating in Portainer

1. Go to **Stacks** → `finance-calendar-mobile`
2. Click **Update the stack** (or **Pull and redeploy** if your Portainer shows that action)
3. If updates still do not appear, rebuild image with no cache from CLI

### GitHub + Portainer Update Checklist

1. Confirm the stack uses `build.context: https://github.com/newgithubguy/fi-cal-final.git#main`.
2. Click **Update the stack** or **Pull and redeploy**.
3. If updates are still stale, enable a no-cache rebuild and redeploy.
4. Hard refresh the browser.

Recent updates (v1.7.0) add a light/dark theme toggle, collapsible sidebar panels, a consistent SVG icon set, clearer calendar amounts (day change above the running balance, red tint on overdrawn days) and better phone layouts. Earlier (v1.6.0): opt-in email alerts (negative balance warnings and bill reminders), a Profile page, monthly budgets, conflict-aware saving, sessions that survive restarts, and automatic database backups. Before that (v1.5.0): email sign-in with SMTP settings in the Admin Console, registration with first name, last name and email, drag-and-drop account ordering, and previous/current/following month transaction panels.

## Security Note

Change `SESSION_SECRET` in the stack to a long random value before production use.

If you use email sign-in, keep the `/data` volume: it holds the database and the `.settings.key` file that encrypts the saved SMTP password. SMTP can be configured in the Admin Console, or with optional `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, and `BASE_URL` environment variables. Rebuild the image without cache after updating so the new `nodemailer` dependency is installed.
