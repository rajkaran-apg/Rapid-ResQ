import { q } from './db.js';
import { config } from './config.js';

let firebaseMessagingPromise;
let webPushPromise;

export function pushReadiness() {
  let firebase = false;
  try {
    const account = JSON.parse(config.firebaseServiceAccountJson || 'null');
    firebase = !!(account?.project_id && account?.client_email && account?.private_key);
  } catch { /* Invalid service account stays disabled; in-app alerts still work. */ }
  return {
    web: !!(config.vapidPublicKey && config.vapidPrivateKey && config.vapidSubject),
    firebase
  };
}

async function getWebPush() {
  if (!pushReadiness().web) return null;
  if (!webPushPromise) webPushPromise = import('web-push').then(module => {
    const webPush = module.default || module;
    webPush.setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
    return webPush;
  });
  return webPushPromise;
}

async function getFirebaseMessaging() {
  if (!pushReadiness().firebase) return null;
  if (!firebaseMessagingPromise) firebaseMessagingPromise = (async () => {
    const serviceAccount = JSON.parse(config.firebaseServiceAccountJson);
    const [{ cert, getApps, initializeApp }, { getMessaging }] = await Promise.all([
      import('firebase-admin/app'), import('firebase-admin/messaging')
    ]);
    const name = 'rapidresq-notifications';
    const app = getApps().find(existing => existing.name === name)
      || initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.project_id }, name);
    return getMessaging(app);
  })();
  return firebaseMessagingPromise;
}

async function recipientsFor(audience) {
  const provider = audience === 'ops'
    ? `u.role in ('ADMIN','DISPATCHER')`
    : `u.role='RESPONDER' and u.team_id=$1`;
  const params = audience === 'ops' ? [] : [audience.slice('team:'.length)];
  return q(`select p.id,p.provider,p.endpoint,p.subscription_json
    from push_subscriptions p join users u on u.id=p.user_id
    where u.active=true and ${provider}`, params);
}

export async function sendPushNotification(audience, notification) {
  const [webPush, firebaseMessaging, recipients] = await Promise.all([
    getWebPush().catch(error => { console.error('Web Push unavailable:', error.message); return null; }),
    getFirebaseMessaging().catch(error => { console.error('Firebase Push unavailable:', error.message); return null; }),
    recipientsFor(audience)
  ]);
  if (!recipients.length) return;

  const path = notification.incidentId ? `/app/incident/${notification.incidentId}` : '/app/alerts';
  const body = JSON.stringify({
    title: notification.title,
    body: 'A new RapidResQ update is ready. Tap to review.',
    path,
    notificationId: notification.id
  });
  await Promise.allSettled(recipients.map(async recipient => {
    try {
      if (recipient.provider === 'web' && webPush && recipient.subscriptionJson) {
        await webPush.sendNotification(JSON.parse(recipient.subscriptionJson), body, { TTL: 60, urgency: 'high' });
      } else if (recipient.provider === 'fcm' && firebaseMessaging) {
        await firebaseMessaging.send({
          token: recipient.endpoint,
          notification: { title: notification.title, body: 'A new RapidResQ update is ready. Tap to review.' },
          data: { path, notificationId: notification.id },
          android: { priority: 'high' }
        });
      }
    } catch (error) {
      if (recipient.provider === 'web' && [404, 410].includes(error.statusCode)) {
        await q('delete from push_subscriptions where id=$1', [recipient.id]);
      } else if (recipient.provider === 'fcm' && ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(error.code)) {
        await q('delete from push_subscriptions where id=$1', [recipient.id]);
      } else console.warn('Push delivery failed:', recipient.provider, error.code || error.statusCode || error.message);
    }
  }));
}
