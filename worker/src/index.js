const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', ...CORS },
  });
}

// ─── Supabase ────────────────────────────────────────────────────────────────

async function sbRequest(env, path, { method = 'GET', body, headers = {}, useServiceRole = true } = {}) {
  const key = useServiceRole ? env.SUPABASE_SERVICE_ROLE_KEY : env.SUPABASE_ANON_KEY;
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Supabase ${method} ${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

async function getUser(env, token) {
  const res = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: env.SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  return res.json();
}

// ─── OpenAI ──────────────────────────────────────────────────────────────────

async function callAI(env, system, userMsg) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'gpt-4o',
      max_tokens: 300,
      messages: [{ role: 'system', content: system }, { role: 'user', content: userMsg }],
    }),
  });
  if (!res.ok) throw new Error(`OpenAI: ${res.status}`);
  const data = await res.json();
  return data.choices?.[0]?.message?.content || '';
}

async function generateShame(env, { taskTitle, failStreak, completionPercent, timeOfDay, failureReason }) {
  const tone = failStreak <= 2 ? 'mildly disappointed'
    : failStreak <= 4 ? 'sarcastic'
    : failStreak <= 6 ? 'roasting'
    : 'apocalyptically enraged';
  return callAI(env,
    `You are SHAMODORO, a punishment-based productivity timer. Generate a short, cutting shame message for someone who failed their focus session. Tone: ${tone}. Keep it under 2 sentences.`,
    `Task: "${taskTitle}". Fail streak: ${failStreak}. Completed ${completionPercent}% of the session. Time: ${timeOfDay}. Reason: ${failureReason}.`
  );
}

async function generateWin(env, { taskTitle, winStreak, durationMinutes }) {
  const tone = winStreak === 1 ? 'quietly approving'
    : winStreak <= 3 ? 'warm'
    : winStreak <= 5 ? 'impressed'
    : 'legendary celebration';
  return callAI(env,
    `You are SHAMODORO, a punishment-based productivity timer. Generate a short, encouraging win message. Tone: ${tone}. Keep it under 2 sentences.`,
    `Task: "${taskTitle}". Win streak: ${winStreak}. Session length: ${durationMinutes} minutes.`
  );
}

async function generateDailySummary(env, sessions) {
  return callAI(env,
    `You are SHAMODORO. Generate a short, witty daily productivity summary based on the user's sessions today. Be concise.`,
    `Today's sessions: ${JSON.stringify(sessions)}`
  );
}

// ─── Discord ─────────────────────────────────────────────────────────────────

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) bytes[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  return bytes;
}

async function verifyDiscordSignature(body, signature, timestamp, publicKey) {
  const data = new TextEncoder().encode(timestamp + body);
  const key = await crypto.subtle.importKey('raw', hexToBytes(publicKey), { name: 'Ed25519' }, false, ['verify']);
  return crypto.subtle.verify('Ed25519', key, hexToBytes(signature), data);
}

async function postWebhook(url, content) {
  if (!url) return;
  await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  });
}

async function sendDM(env, discordUserId, content) {
  if (!discordUserId || !env.DISCORD_BOT_TOKEN) return;
  const dmRes = await fetch('https://discord.com/api/v10/users/@me/channels', {
    method: 'POST',
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ recipient_id: discordUserId }),
  });
  if (!dmRes.ok) return;
  const dm = await dmRes.json();
  await fetch(`https://discord.com/api/v10/channels/${dm.id}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  });
}

function isPublic(failStreak) { return failStreak >= 5; }
function shouldMention(failStreak) { return failStreak >= 7; }

// ─── Handlers ────────────────────────────────────────────────────────────────

async function handleGenerateMessage(request, env) {
  const token = request.headers.get('Authorization')?.replace('Bearer ', '');
  if (!token) return json({ error: 'unauthorized' }, 401);

  const user = await getUser(env, token);
  if (!user) return json({ error: 'unauthorized' }, 401);

  const uid = user.id;
  const { type, taskTitle, failStreak, winStreak, completionPercent, failureReason, durationMinutes, sessionId } = await request.json();

  const [profile] = await sbRequest(env, `/profiles?id=eq.${uid}&select=dm_webhook_url,channel_webhook_url,discord_user_id`);

  let message = '';
  if (type === 'shame') {
    const timeOfDay = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: 'numeric', hour12: true });
    message = await generateShame(env, { taskTitle, failStreak, completionPercent, timeOfDay, failureReason });
    const mention = shouldMention(failStreak) && profile?.discord_user_id ? `<@${profile.discord_user_id}> ` : '';
    await postWebhook(profile?.channel_webhook_url, mention + message);
    if (sessionId) await sbRequest(env, `/sessions?id=eq.${sessionId}`, { method: 'PATCH', body: { shame_message: message } });
  } else if (type === 'win') {
    message = await generateWin(env, { taskTitle, winStreak, durationMinutes });
    await postWebhook(profile?.channel_webhook_url, `✅ ${message}`);
    if (sessionId) await sbRequest(env, `/sessions?id=eq.${sessionId}`, { method: 'PATCH', body: { win_message: message } });
  }

  return json({ message });
}

async function handleDiscordInteractions(request, env) {
  const signature = request.headers.get('x-signature-ed25519');
  const timestamp = request.headers.get('x-signature-timestamp');
  const body = await request.text();

  if (!signature || !timestamp) return new Response('missing signature', { status: 401 });

  const valid = await verifyDiscordSignature(body, signature, timestamp, env.DISCORD_PUBLIC_KEY);
  if (!valid) return new Response('invalid signature', { status: 401 });

  const payload = JSON.parse(body);
  const { type, data, member, user, token } = payload;
  const discordUserId = member?.user?.id || user?.id;

  if (type === 1) return json({ type: 1 });

  const profiles = await sbRequest(env, `/profiles?discord_user_id=eq.${discordUserId}&select=id,fail_streak,win_streak,dm_webhook_url,channel_webhook_url,discord_user_id`);
  if (!profiles?.length) {
    return json({ type: 4, data: { content: 'Discord user ID not linked. Add it in SHAMODORO settings first.' } });
  }

  const profile = profiles[0];
  const uid = profile.id;
  const commandName = data?.name;

  const currentSessions = await sbRequest(env, `/current_sessions?user_id=eq.${uid}&select=*`);
  const current = currentSessions?.[0] || null;

  if (commandName === 'status') {
    if (!current) return json({ type: 4, data: { content: 'No active session.' } });
    const remainingMs = new Date(current.expires_at).getTime() - Date.now();
    const minutes = Math.max(0, Math.ceil(remainingMs / 60000));
    return json({ type: 4, data: { content: `Active: **${current.task_title}** — about ${minutes} min remaining.` } });
  }

  if (commandName === 'streak') {
    return json({ type: 4, data: { content: `Win streak: ${profile.win_streak} | Fail streak: ${profile.fail_streak}` } });
  }

  if (commandName === 'start') {
    if (current) return json({ type: 4, data: { content: 'A session is already active.' } });
    const task = data.options?.find(o => o.name === 'task')?.value || 'Untitled';
    const minutes = data.options?.find(o => o.name === 'minutes')?.value || 25;
    const now = Date.now();
    await sbRequest(env, '/current_sessions', {
      method: 'POST',
      body: {
        user_id: uid,
        task_title: task,
        duration_minutes: minutes,
        started_at: new Date(now).toISOString(),
        expires_at: new Date(now + minutes * 60000).toISOString(),
        last_heartbeat: new Date(now).toISOString(),
        state: 'RUNNING',
      },
    });
    return json({ type: 4, data: { content: `Session started: **${task}** for ${minutes} minutes.` } });
  }

  // done/bail need deferred response — respond immediately then follow up
  if (commandName === 'done' || commandName === 'bail') {
    if (!current) return json({ type: 4, data: { content: 'No active session.' } });

    // Send deferred response synchronously, then process async
    const deferredResponse = json({ type: 5 });

    const processAsync = async () => {
      const now = Date.now();
      const durationMs = now - new Date(current.started_at).getTime();
      const durationMinutes = Math.round(durationMs / 60000);
      const outcome = commandName === 'done' ? 'SUCCESS' : 'FAILURE';
      const failStreak = outcome === 'FAILURE' ? profile.fail_streak + 1 : 0;
      const winStreak = outcome === 'SUCCESS' ? profile.win_streak + 1 : 0;
      const completionPercent = outcome === 'FAILURE'
        ? Math.min(100, Math.round((durationMs / (current.duration_minutes * 60000)) * 100))
        : 100;

      let message = outcome === 'SUCCESS' ? 'Good work.' : 'You bailed.';
      try {
        if (outcome === 'SUCCESS') {
          message = await generateWin(env, { taskTitle: current.task_title, winStreak, durationMinutes });
        } else {
          const timeOfDay = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: 'numeric', hour12: true });
          message = await generateShame(env, { taskTitle: current.task_title, failStreak, completionPercent, timeOfDay, failureReason: 'Discord /bail' });
        }
      } catch (e) { console.error(e); }

      const [{ id: sessionId }] = await sbRequest(env, '/sessions', {
        method: 'POST',
        body: {
          user_id: uid,
          task_title: current.task_title,
          duration_minutes: current.duration_minutes,
          started_at: current.started_at,
          ended_at: new Date(now).toISOString(),
          state: outcome,
          failure_reason: outcome === 'FAILURE' ? 'Discord /bail' : null,
          completion_percent: completionPercent,
          fail_streak_at_time: failStreak,
          win_streak_at_time: winStreak,
          [outcome === 'FAILURE' ? 'shame_message' : 'win_message']: message,
        },
      });

      await Promise.all([
        sbRequest(env, `/current_sessions?user_id=eq.${uid}`, { method: 'DELETE' }),
        sbRequest(env, '/rpc/increment_profile_stats', {
          method: 'POST',
          body: { uid, is_win: false, focus_minutes: 0, new_fail_streak: failStreak, new_win_streak: winStreak },
        }),
      ]);

      if (outcome === 'FAILURE') {
        const target = isPublic(failStreak) ? profile.channel_webhook_url : profile.dm_webhook_url;
        const mention = shouldMention(failStreak) && profile.discord_user_id ? `<@${profile.discord_user_id}> ` : '';
        await postWebhook(target, mention + message);
      } else {
        await postWebhook(profile.dm_webhook_url, message);
      }

      await fetch(`https://discord.com/api/v10/webhooks/${env.DISCORD_APP_ID}/${token}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: `${outcome === 'SUCCESS' ? '✅' : '❌'} ${message}` }),
      });
    };

    // Fire and forget — Worker stays alive via waitUntil on the caller
    processAsync().catch(console.error);
    return deferredResponse;
  }

  return json({ type: 4, data: { content: 'Unknown command.' } });
}

async function handleCronTick(env) {
  const now = Date.now();
  const staleThreshold = new Date(now - 75000).toISOString();

  const sessions = await sbRequest(env, `/current_sessions?select=*,profiles(fail_streak,win_streak,dm_webhook_url,channel_webhook_url,discord_user_id,summary_time,timezone)`);
  if (!sessions?.length) return;

  for (const session of sessions) {
    const profile = session.profiles;
    const uid = session.user_id;
    const expiresAt = new Date(session.expires_at).getTime();
    const lastHeartbeat = session.last_heartbeat;
    const isExpired = expiresAt <= now;
    const isStale = lastHeartbeat < staleThreshold;

    if (!isExpired && !isStale) continue;

    const failReason = isExpired ? 'Timer expired (cron)' : 'Tab closed / crash (cron)';
    const failStreak = (profile.fail_streak || 0) + 1;
    const winStreak = 0;
    const durationMs = now - new Date(session.started_at).getTime();
    const completionPercent = Math.min(100, Math.round((durationMs / (session.duration_minutes * 60000)) * 100));
    const timeOfDay = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: 'numeric', hour12: true });

    let message = 'Timer expired. Shame.';
    try {
      message = await generateShame(env, { taskTitle: session.task_title, failStreak, completionPercent, timeOfDay, failureReason: failReason });
    } catch (e) { console.error(e); }

    await sbRequest(env, '/sessions', {
      method: 'POST',
      body: {
        user_id: uid,
        task_title: session.task_title,
        duration_minutes: session.duration_minutes,
        started_at: session.started_at,
        ended_at: new Date(now).toISOString(),
        state: 'FAILURE',
        failure_reason: failReason,
        completion_percent: completionPercent,
        fail_streak_at_time: failStreak,
        win_streak_at_time: winStreak,
        shame_message: message,
      },
    });

    await Promise.all([
      sbRequest(env, `/current_sessions?user_id=eq.${uid}`, { method: 'DELETE' }),
      sbRequest(env, '/rpc/increment_profile_stats', {
        method: 'POST',
        body: {
          uid,
          is_win: outcome === 'SUCCESS',
          focus_minutes: outcome === 'SUCCESS' ? durationMinutes : 0,
          new_fail_streak: failStreak,
          new_win_streak: winStreak,
        },
      }),
    ]);

    const mention = shouldMention(failStreak) && profile.discord_user_id ? `<@${profile.discord_user_id}> ` : '';
    await postWebhook(profile.channel_webhook_url, mention + message);
  }

  // Daily summary
  for (const session of sessions) {
    const profile = session.profiles;
    const uid = session.user_id;
    if (!profile?.summary_time) continue;
    const [h, m] = profile.summary_time.split(':').map(Number);
    const nowDate = new Date();
    if (nowDate.getHours() !== h || nowDate.getMinutes() !== m) continue;

    const todayStart = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).toISOString();
    const todaySessions = await sbRequest(env, `/sessions?user_id=eq.${uid}&started_at=gte.${todayStart}&select=task_title,state,completion_percent`);
    if (!todaySessions?.length) continue;

    let summary = 'Daily summary.';
    try { summary = await generateDailySummary(env, todaySessions); } catch (e) { console.error(e); }
    await postWebhook(profile.channel_webhook_url, `📊 ${summary}`);
  }
}

async function handleDiscordOAuth(request, env) {
  const token = request.headers.get('Authorization')?.replace('Bearer ', '');
  if (!token) return json({ error: 'unauthorized' }, 401);
  const user = await getUser(env, token);
  if (!user) return json({ error: 'unauthorized' }, 401);

  const { code, redirectUri } = await request.json();

  const tokenRes = await fetch('https://discord.com/api/v10/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.DISCORD_APP_ID,
      client_secret: env.DISCORD_CLIENT_SECRET,
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
    }),
  });

  if (!tokenRes.ok) {
    const err = await tokenRes.text();
    throw new Error(`Discord token exchange failed: ${err}`);
  }

  const tokenData = await tokenRes.json();
  const webhook = tokenData.webhook;
  if (!webhook?.url) throw new Error('No webhook in Discord response');

  await sbRequest(env, `/profiles?id=eq.${user.id}`, {
    method: 'PATCH',
    body: { channel_webhook_url: webhook.url },
  });

  return json({ ok: true });
}

// ─── Entry point ─────────────────────────────────────────────────────────────

export default {
  async fetch(request, env, ctx) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });

    const { pathname } = new URL(request.url);

    if (pathname === '/generate-message' && request.method === 'POST') {
      return handleGenerateMessage(request, env).catch(e => json({ error: e.message }, 500));
    }
    if (pathname === '/discord' && request.method === 'POST') {
      return handleDiscordInteractions(request, env).catch(e => json({ error: e.message }, 500));
    }
    if (pathname === '/discord-oauth' && request.method === 'POST') {
      return handleDiscordOAuth(request, env).catch(e => json({ error: e.message }, 500));
    }

    return new Response('Not Found', { status: 404 });
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(handleCronTick(env).catch(console.error));
  },
};
