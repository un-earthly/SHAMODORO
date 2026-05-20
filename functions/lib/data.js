const { getFirestore } = require('firebase-admin/firestore');

function db() {
  return getFirestore();
}

async function getUserDoc(uid) {
  const snap = await db().collection('users').doc(uid).get();
  return snap.exists ? snap.data() : null;
}

async function getCurrentSession(uid) {
  const snap = await db().collection('users').doc(uid).collection('current').doc('session').get();
  return snap.exists ? { id: snap.id, ...snap.data() } : null;
}

async function getSettings(uid) {
  const user = await getUserDoc(uid);
  return user?.settings || {};
}

async function resolveSession(uid, sessionId, update) {
  const batch = db().batch();
  const sessionRef = db().collection('users').doc(uid).collection('sessions').doc(sessionId);
  const currentRef = db().collection('users').doc(uid).collection('current').doc('session');
  batch.set(sessionRef, update, { merge: true });
  batch.delete(currentRef);
  await batch.commit();
}

async function getSessionsForDay(uid, date) {
  const start = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const end = new Date(start.getTime() + 86400000);
  const snap = await db()
    .collection('users')
    .doc(uid)
    .collection('sessions')
    .where('startedAt', '>=', start)
    .where('startedAt', '<', end)
    .orderBy('startedAt', 'desc')
    .get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

module.exports = { getUserDoc, getCurrentSession, getSettings, resolveSession, getSessionsForDay };
