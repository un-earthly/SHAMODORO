const DISCORD_APP_ID = process.env.DISCORD_APP_ID;
const DISCORD_BOT_TOKEN = process.env.DISCORD_BOT_TOKEN;

const commands = [
  {
    name: 'start',
    description: 'Start a SHAMODORO session',
    options: [
      { name: 'task', description: 'Task title', type: 3, required: true },
      { name: 'minutes', description: 'Duration in minutes', type: 4, required: false },
    ],
  },
  {
    name: 'done',
    description: 'Mark current session as complete',
  },
  {
    name: 'bail',
    description: 'Bail on current session',
  },
  {
    name: 'status',
    description: 'Check current session status',
  },
  {
    name: 'streak',
    description: 'Show your streaks',
  },
];

async function register() {
  const url = `https://discord.com/api/v10/applications/${DISCORD_APP_ID}/commands`;
  for (const cmd of commands) {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bot ${DISCORD_BOT_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(cmd),
    });
    if (!res.ok) {
      console.error(`Failed to register ${cmd.name}: ${await res.text()}`);
    } else {
      console.log(`Registered ${cmd.name}`);
    }
  }
}

register();
