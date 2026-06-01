const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const OPENAI_MODEL = 'gpt-4o';
const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

async function callClaude({ system, messages, maxTokens = 300 }) {
  const res = await fetch(OPENAI_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${OPENAI_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: OPENAI_MODEL,
      max_tokens: maxTokens,
      messages: [{ role: 'system', content: system }, ...messages],
    }),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`OpenAI API error ${res.status}: ${text}`);
  }
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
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
