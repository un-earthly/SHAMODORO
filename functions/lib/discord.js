const { verifyKey } = require('discord-interactions');

const DISCORD_PUBLIC_KEY = process.env.DISCORD_PUBLIC_KEY;

function verifyDiscordSignature(rawBody, signature, timestamp) {
  return verifyKey(rawBody, signature, timestamp, DISCORD_PUBLIC_KEY);
}

async function postWebhook(url, content) {
  if (!url) return;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ content }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Discord webhook error ${res.status}: ${text}`);
  }
}

module.exports = { verifyDiscordSignature, postWebhook };
