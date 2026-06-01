const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { onCall, onRequest, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { setGlobalOptions } = require('firebase-functions/v2');
const { getFirestore, Timestamp } = require('firebase-admin/firestore');

const { nextCronTick } = require('./lib/time');
const { getShameTone, getWinTone, shouldMention, isPublic } = require('./lib/streak');
const { getUserDoc, getCurrentSession, getSettings, resolveSession, getSessionsForDay } = require('./lib/data');
const { verifyDiscordSignature, postWebhook } = require('./lib/discord');
const { generateShame, generateWin, generateDailySummary } = require('./lib/claude');

initializeApp();
setGlobalOptions({ region: 'asia-south1' });

// Helper to get uid from Discord user ID
async function getUidFromDiscordId(discordUserId) {
  const db = getFirestore();
  const snap = await db.collection('users').where('settings.discordUserId', '==', discordUserId).limit(1).get();
  if (snap.empty) return null;
  return snap.docs[0].id;
}

// 10.1 generateMessage
exports.generateMessage = onCall({ secrets: ['OPENAI_API_KEY'] }, async (request) => {
  const { auth } = request;
  if (!auth) throw new HttpsError('unauthenticated', 'Login required');
  const uid = auth.uid;
  const { type, taskTitle, failStreak, winStreak, completionPercent, failureReason, durationMinutes } = request.data;

  const settings = await getSettings(uid);
  let message = '';
  if (type === 'shame') {
    const timeOfDay = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: 'numeric', hour12: true });
    message = await generateShame({ taskTitle, failStreak, completionPercent, timeOfDay, failureReason });
    const target = isPublic(failStreak) ? settings.channelWebhook : settings.dmWebhook;
    if (target) {
      const mention = shouldMention(failStreak) ? `<@${settings.discordUserId}> ` : '';
      await postWebhook(target, mention + message);
    }
  } else if (type === 'win') {
    message = await generateWin({ taskTitle, winStreak, durationMinutes });
    if (settings.dmWebhook) {
      await postWebhook(settings.dmWebhook, message);
    }
  } else {
    throw new HttpsError('invalid-argument', 'Unknown message type');
  }

  return { message };
});

// 10.2 discordInteractions
exports.discordInteractions = onRequest({ secrets: ['DISCORD_PUBLIC_KEY', 'OPENAI_API_KEY', 'DISCORD_APP_ID'] }, async (req, res) => {
  const signature = req.headers['x-signature-ed25519'];
  const timestamp = req.headers['x-signature-timestamp'];

  if (!signature || !timestamp) {
    return res.status(401).send('missing signature');
  }

  if (!verifyDiscordSignature(Buffer.from(req.rawBody), signature, timestamp)) {
    return res.status(401).send('invalid request signature');
  }

  const { type, data, member, user, token } = req.body;
  const discordUserId = member?.user?.id || user?.id;

  // PING
  if (type === 1) {
    return res.json({ type: 1 });
  }

  const commandName = data?.name;
  const uid = await getUidFromDiscordId(discordUserId);
  if (!uid) {
    return res.json({
      type: 4,
      data: { content: 'Discord user ID not linked. Link it in SHAMODORO settings first.' },
    });
  }

  const db = getFirestore();
  const current = await getCurrentSession(uid);
  const userDoc = await getUserDoc(uid);
  const settings = userDoc?.settings || {};

  async function respond(content) {
    return res.json({ type: 4, data: { content } });
  }

  async function sendDeferredFollowUp(token, content) {
    try {
      await fetch(`https://discord.com/api/v10/webhooks/${process.env.DISCORD_APP_ID}/${token}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content }),
      });
    } catch (e) {
      console.error('Failed to send deferred follow-up:', e);
    }
  }

  if (commandName === 'start') {
    if (current) return respond('A session is already active.');
    const task = data.options?.find(o => o.name === 'task')?.value || 'Untitled';
    const minutes = data.options?.find(o => o.name === 'minutes')?.value || 25;
    const now = Date.now();
    const session = {
      taskTitle: task,
      durationMinutes: minutes,
      startedAt: Timestamp.fromMillis(now),
      expiresAt: Timestamp.fromMillis(now + minutes * 60000),
      lastHeartbeat: Timestamp.fromMillis(now),
      state: 'RUNNING',
    };
    await db.collection('users').doc(uid).collection('current').doc('session').set(session);
    return respond(`Session started: **${task}** for ${minutes} minutes.`);
  }

  if (commandName === 'done') {
    if (!current) return respond('No active session.');
    res.json({ type: 5 }); // deferred
    const now = Date.now();
    const durationMs = now - current.startedAt.toMillis();
    const durationMinutes = Math.round(durationMs / 60000);
    const winStreak = (userDoc?.winStreak || 0) + 1;
    const failStreak = 0;
    const newSessionRef = db.collection('users').doc(uid).collection('sessions').doc();
    let winMessage = 'Good work.';
    try {
      winMessage = await generateWin({ taskTitle: current.taskTitle, winStreak, durationMinutes });
    } catch (e) { console.error(e); }
    await db.runTransaction(async t => {
      const userRef = db.collection('users').doc(uid);
      t.update(userRef, { winStreak, failStreak });
      t.set(newSessionRef, {
        ...current,
        id: newSessionRef.id,
        resolvedAt: Timestamp.fromMillis(now),
        state: 'SUCCESS',
        actualMinutes: durationMinutes,
        message: winMessage,
      });
      t.delete(db.collection('users').doc(uid).collection('current').doc('session'));
    });
    if (settings.dmWebhook) await postWebhook(settings.dmWebhook, winMessage);
    await sendDeferredFollowUp(token, `Session complete! ${winMessage}`);
    return;
  }

  if (commandName === 'bail') {
    if (!current) return respond('No active session.');
    res.json({ type: 5 }); // deferred
    const now = Date.now();
    const durationMs = now - current.startedAt.toMillis();
    const completionPercent = Math.min(100, Math.round((durationMs / (current.durationMinutes * 60000)) * 100));
    const failStreak = (userDoc?.failStreak || 0) + 1;
    const winStreak = 0;
    const newSessionRef = db.collection('users').doc(uid).collection('sessions').doc();
    const timeOfDay = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: 'numeric', hour12: true });
    let bailMessage = 'You bailed.';
    try {
      bailMessage = await generateShame({ taskTitle: current.taskTitle, failStreak, completionPercent, timeOfDay, failureReason: 'Discord /bail' });
    } catch (e) { console.error(e); }
    await db.runTransaction(async t => {
      const userRef = db.collection('users').doc(uid);
      t.update(userRef, { winStreak, failStreak });
      t.set(newSessionRef, {
        ...current,
        id: newSessionRef.id,
        resolvedAt: Timestamp.fromMillis(now),
        state: 'FAILURE',
        completionPercent,
        failureReason: 'Discord /bail',
        message: bailMessage,
      });
      t.delete(db.collection('users').doc(uid).collection('current').doc('session'));
    });
    const target = isPublic(failStreak) ? settings.channelWebhook : settings.dmWebhook;
    if (target) {
      const mention = shouldMention(failStreak) ? `<@${settings.discordUserId}> ` : '';
      await postWebhook(target, mention + bailMessage);
    }
    await sendDeferredFollowUp(token, `You bailed. ${bailMessage}`);
    return;
  }

  if (commandName === 'status') {
    if (!current) return respond('No active session.');
    const remainingMs = current.expiresAt.toMillis() - Date.now();
    const minutes = Math.ceil(remainingMs / 60000);
    return respond(`Active: **${current.taskTitle}** — about ${minutes} minutes remaining.`);
  }

  if (commandName === 'streak') {
    return respond(`Win streak: ${userDoc?.winStreak || 0} | Fail streak: ${userDoc?.failStreak || 0}`);
  }

  return respond('Unknown command.');
});

// 10.3 cronTick
exports.cronTick = onSchedule({ schedule: 'every 1 minutes', secrets: ['OPENAI_API_KEY', 'DISCORD_BOT_TOKEN'] }, async (event) => {
  const db = getFirestore();
  const now = Date.now();
  const staleThreshold = Timestamp.fromMillis(now - 75000); // 75s

  const usersSnap = await db.collection('users').get();
  for (const userDoc of usersSnap.docs) {
    const uid = userDoc.id;
    const currentRef = db.collection('users').doc(uid).collection('current').doc('session');
    const currentSnap = await currentRef.get();
    if (!currentSnap.exists) continue;
    const session = currentSnap.data();

    // Expired?
    if (session.expiresAt.toMillis() <= now) {
      const failStreak = (userDoc.data().failStreak || 0) + 1;
      const winStreak = 0;
      const durationMs = now - session.startedAt.toMillis();
      const completionPercent = Math.min(100, Math.round((durationMs / (session.durationMinutes * 60000)) * 100));
      const newSessionRef = db.collection('users').doc(uid).collection('sessions').doc();
      const timeOfDay = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: 'numeric', hour12: true });
      let cronMessage = 'Timer expired. Shame.';
      try {
        cronMessage = await generateShame({ taskTitle: session.taskTitle, failStreak, completionPercent, timeOfDay, failureReason: 'Timer expired (cron)' });
      } catch (e) { console.error(e); }
      await db.runTransaction(async t => {
        t.update(userDoc.ref, { winStreak, failStreak });
        t.set(newSessionRef, {
          ...session,
          id: newSessionRef.id,
          resolvedAt: Timestamp.fromMillis(now),
          state: 'FAILURE',
          completionPercent,
          failureReason: 'Timer expired (cron)',
          message: cronMessage,
        });
        t.delete(currentRef);
      });
      const settings = userDoc.data().settings || {};
      const target = isPublic(failStreak) ? settings.channelWebhook : settings.dmWebhook;
      if (target) {
        const mention = shouldMention(failStreak) ? `<@${settings.discordUserId}> ` : '';
        await postWebhook(target, mention + cronMessage);
      }
      continue;
    }

    // Stale heartbeat?
    if (session.lastHeartbeat.toMillis() < staleThreshold.toMillis()) {
      const failStreak = (userDoc.data().failStreak || 0) + 1;
      const winStreak = 0;
      const durationMs = now - session.startedAt.toMillis();
      const completionPercent = Math.min(100, Math.round((durationMs / (session.durationMinutes * 60000)) * 100));
      const newSessionRef = db.collection('users').doc(uid).collection('sessions').doc();
      const timeOfDay = new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: 'numeric', hour12: true });
      let crashMessage = 'You vanished. Shame.';
      try {
        crashMessage = await generateShame({ taskTitle: session.taskTitle, failStreak, completionPercent, timeOfDay, failureReason: 'Tab closed / crash (cron)' });
      } catch (e) { console.error(e); }
      await db.runTransaction(async t => {
        t.update(userDoc.ref, { winStreak, failStreak });
        t.set(newSessionRef, {
          ...session,
          id: newSessionRef.id,
          resolvedAt: Timestamp.fromMillis(now),
          state: 'FAILURE',
          completionPercent,
          failureReason: 'Tab closed / crash (cron)',
          message: crashMessage,
        });
        t.delete(currentRef);
      });
      const settings = userDoc.data().settings || {};
      const target = isPublic(failStreak) ? settings.channelWebhook : settings.dmWebhook;
      if (target) {
        const mention = shouldMention(failStreak) ? `<@${settings.discordUserId}> ` : '';
        await postWebhook(target, mention + crashMessage);
      }
    }
  }

  // Daily summary at configured time
  for (const userDoc of usersSnap.docs) {
    const settings = userDoc.data().settings || {};
    if (!settings.summaryTime) continue;
    const [h, m] = settings.summaryTime.split(':').map(Number);
    const nowDate = new Date();
    if (nowDate.getHours() === h && nowDate.getMinutes() === m) {
      const uid = userDoc.id;
      const sessions = await getSessionsForDay(uid, nowDate);
      if (sessions.length > 0) {
        let summary = 'Daily summary.';
        try {
          summary = await generateDailySummary({ sessions });
        } catch (e) { console.error(e); }
        if (settings.dmWebhook) await postWebhook(settings.dmWebhook, summary);
      }
    }
  }
});
