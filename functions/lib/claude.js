const CLAUDE_API_KEY = process.env.CLAUDE_API_KEY;
const CLAUDE_MODEL = 'claude-sonnet-4-20250514';
const CLAUDE_URL = 'https://api.anthropic.com/v1/messages';

async function callClaude({ system, messages, maxTokens = 300 }) {
  const res = await fetch(CLAUDE_URL, {
    method: 'POST',
    headers: {
      'x-api-key': CLAUDE_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: maxTokens,
      system,
      messages,
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Claude API error ${res.status}: ${text}`);
  }
  const data = await res.json();
  return data.content?.[0]?.text || '';
}

async function generateShame({ taskTitle, failStreak, completionPercent, timeOfDay, failureReason }) {
  const tone = failStreak <= 2 ? 'mildly disappointed' : failStreak <= 4 ? 'sarcastic' : failStreak <= 6 ? 'roasting' : 'apocalyptically enraged';
  const system = `You are SHAMODORO, a punishment-based productivity timer. Generate a short, cutting shame message for someone who failed their focus session. Tone: ${tone}. Keep it under 2 sentences.`;
  const messages = [
    {
      role: 'user',
      content: `Task: "${taskTitle}". Fail streak: ${failStreak}. Completed ${completionPercent}% of the session. Time: ${timeOfDay}. Reason: ${failureReason}.`,
    },
  ];
  return callClaude({ system, messages });
}

async function generateWin({ taskTitle, winStreak, durationMinutes }) {
  const tone = winStreak === 1 ? 'quietly approving' : winStreak <= 3 ? 'warm' : winStreak <= 5 ? 'impressed' : 'legendary celebration';
  const system = `You are SHAMODORO, a punishment-based productivity timer. Generate a short, encouraging win message. Tone: ${tone}. Keep it under 2 sentences.`;
  const messages = [
    {
      role: 'user',
      content: `Task: "${taskTitle}". Win streak: ${winStreak}. Session length: ${durationMinutes} minutes.`,
    },
  ];
  return callClaude({ system, messages });
}

async function generateDailySummary({ sessions }) {
  const system = `You are SHAMODORO. Generate a short, witty daily productivity summary based on the user's sessions today. Be concise.`;
  const messages = [
    {
      role: 'user',
      content: `Today's sessions: ${JSON.stringify(sessions)}`,
    },
  ];
  return callClaude({ system, messages });
}

module.exports = { generateShame, generateWin, generateDailySummary };
