# SHAMODORO

Punishment-based Pomodoro timer with AI-generated Discord shame.

## Prerequisites

- Firebase Blaze (pay-as-you-go) plan — Cloud Functions and Cloud Scheduler require it.
- Node.js 20+

## Setup

### 1. Firebase

This project uses Firebase Hosting, Firestore, Cloud Functions, Auth, and Cloud Scheduler.

```bash
npx -y firebase-tools@latest use shamodoro-app
```

### 2. Secrets

Set the following secrets:

```bash
npx -y firebase-tools@latest functions:secrets:set CLAUDE_API_KEY
npx -y firebase-tools@latest functions:secrets:set DISCORD_PUBLIC_KEY
npx -y firebase-tools@latest functions:secrets:set DISCORD_APP_ID
npx -y firebase-tools@latest functions:secrets:set DISCORD_BOT_TOKEN
```

### 3. Discord App

1. Create a Discord app at https://discord.com/developers/applications
2. Copy the **Public Key**, **App ID**, and **Bot Token** into the Firebase secrets above.
3. In your Discord server, create two webhooks:
   - A DM webhook (for private shame)
   - A public channel webhook (for public shame)
4. Copy both webhook URLs into the SHAMODORO settings panel after signing in.
5. Copy your Discord **User ID** into the SHAMODORO settings panel.
6. Point the **Interactions Endpoint URL** to:
   ```
   https://asia-south1-shamodoro-app.cloudfunctions.net/discordInteractions
   ```

### 4. Register Discord Commands

```bash
export DISCORD_APP_ID=...
export DISCORD_BOT_TOKEN=...
node scripts/register-commands.js
```

### 5. Deploy

```bash
npx -y firebase-tools@latest deploy
```

## Worst-case Failure Detection

- **Instant**: timer expiry, user bail, tab hidden > 30 seconds.
- **Backstop** (cron): tab close or browser crash — detected within ~75 seconds.
