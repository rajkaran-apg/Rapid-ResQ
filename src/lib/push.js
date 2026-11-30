import { Capacitor } from '@capacitor/core';
import { api } from './api.js';

const nativePushPlugin = async () => (await import('@capacitor/push-notifications')).PushNotifications;

function withTimeout(promise, message, ms = 12_000) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); })
  ]).finally(() => clearTimeout(timer));
}

function vapidBytes(value) {
  const padded = value + '='.repeat((4 - value.length % 4) % 4);
  const decoded = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(decoded, char => char.charCodeAt(0));
}

async function enableAndroidPush(onStatus) {
  onStatus('Loading Android notification support…');
  const PushNotifications = await withTimeout(nativePushPlugin(), 'Could not load Android notification support. Reinstall the latest RapidResQ APK.', 8_000);
  onStatus('Checking notification permission…');
  let permission = await withTimeout(PushNotifications.checkPermissions(), 'Android did not respond to the notification permission check.', 8_000);
  if (permission.receive !== 'granted') permission = await withTimeout(PushNotifications.requestPermissions(), 'Android did not respond to the notification permission request.', 20_000);
  if (permission.receive !== 'granted') throw new Error('Allow notifications in Android settings to continue.');

  onStatus('Waiting for Firebase to register this device…');
  const token = await new Promise((resolve, reject) => {
    let tokenListener, errorListener, timer, settled = false;
    const remove = listener => {
      if (!listener) return;
      try { void listener.remove().catch(() => {}); } catch { /* The native bridge may already be unavailable. */ }
    };
    const clean = () => {
      clearTimeout(timer);
      remove(tokenListener);
      remove(errorListener);
    };
    const succeed = value => { if (settled) return; settled = true; clean(); resolve(value); };
    const fail = error => { if (settled) return; settled = true; clean(); reject(error); };
    timer = setTimeout(() => fail(new Error('Firebase device registration timed out. Check that Google Play services are available, then try again.')), 20_000);
    void (async () => {
      tokenListener = await PushNotifications.addListener('registration', result => succeed(result.value));
      if (settled) { remove(tokenListener); return; }
      errorListener = await PushNotifications.addListener('registrationError', error => fail(new Error(error.error || 'Could not register this Android device for push.')));
      if (settled) { remove(errorListener); return; }
      await PushNotifications.register();
    })().catch(fail);
  });
  onStatus('Saving this device to your account…');
  await withTimeout(api('/notifications/push-subscriptions', { method: 'POST', body: { provider: 'fcm', token } }), 'Firebase registered, but RapidResQ did not respond. Check internet and try again.');
}

async function enableWebPush(onStatus) {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    throw new Error('Push notifications are not supported by this browser.');
  }
  onStatus('Checking browser push setup…');
  const config = await withTimeout(api('/notifications/push-config'), 'RapidResQ server did not respond. Check internet and try again.');
  if (!config.webPushPublicKey) throw new Error('Web push is not configured yet.');
  let permission = Notification.permission;
  if (permission === 'default') permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Allow notifications in your browser settings to continue.');
  onStatus('Registering this browser…');
  const registration = await navigator.serviceWorker.register('/push-sw.js');
  const ready = await navigator.serviceWorker.ready;
  const subscription = await (ready || registration).pushManager.getSubscription()
    || await (ready || registration).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidBytes(config.webPushPublicKey) });
  onStatus('Saving this browser to your account…');
  await withTimeout(api('/notifications/push-subscriptions', { method: 'POST', body: { provider: 'web', subscription: subscription.toJSON() } }), 'RapidResQ server did not respond. Check internet and try again.');
}

export async function enablePushNotifications(onStatus = () => {}) {
  if (Capacitor.isNativePlatform()) return enableAndroidPush(onStatus);
  return enableWebPush(onStatus);
}

export async function disablePushNotifications(provider) {
  if (provider === 'fcm' && Capacitor.isNativePlatform()) {
    try { await (await nativePushPlugin()).unregister(); } catch { /* Remove the server record even if the OS token already expired. */ }
  } else if (provider === 'web' && 'serviceWorker' in navigator) {
    const registration = await navigator.serviceWorker.getRegistration('/push-sw.js');
    const subscription = await registration?.pushManager.getSubscription();
    await subscription?.unsubscribe();
  }
  await api('/notifications/push-subscriptions', { method: 'DELETE', body: { provider } });
}

export async function listenForPushActions() {
  if (!Capacitor.isNativePlatform()) return () => {};
  try {
    const PushNotifications = await nativePushPlugin();
    const handle = await PushNotifications.addListener('pushNotificationActionPerformed', action => {
      const path = action.notification?.data?.path;
      if (typeof path === 'string' && path.startsWith('/app/')) window.location.hash = path;
    });
    return () => handle.remove();
  } catch { return () => {}; }
}
