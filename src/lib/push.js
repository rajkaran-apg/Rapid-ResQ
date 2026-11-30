import { Capacitor } from '@capacitor/core';
import { api } from './api.js';

const nativePushPlugin = async () => (await import('@capacitor/push-notifications')).PushNotifications;

function vapidBytes(value) {
  const padded = value + '='.repeat((4 - value.length % 4) % 4);
  const decoded = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(decoded, char => char.charCodeAt(0));
}

async function enableAndroidPush() {
  const PushNotifications = await nativePushPlugin();
  let permission = await PushNotifications.checkPermissions();
  if (permission.receive !== 'granted') permission = await PushNotifications.requestPermissions();
  if (permission.receive !== 'granted') throw new Error('Allow notifications in Android settings to continue.');

  const token = await new Promise(async (resolve, reject) => {
    let tokenListener, errorListener, timer, settled = false;
    const clean = () => {
      clearTimeout(timer);
      for (const listener of [tokenListener, errorListener]) {
        try { void listener?.remove().catch(() => {}); } catch { /* A timed-out native bridge may not be available for cleanup. */ }
      }
    };
    const succeed = value => { if (settled) return; settled = true; clean(); resolve(value); };
    const fail = error => { if (settled) return; settled = true; clean(); reject(error); };
    try {
      tokenListener = await PushNotifications.addListener('registration', result => succeed(result.value));
      errorListener = await PushNotifications.addListener('registrationError', error => fail(new Error(error.error || 'Could not register this Android device for push.')));
      timer = setTimeout(() => fail(new Error('Android push registration timed out. Check Google Play services and try again.')), 15_000);
      await PushNotifications.register();
    } catch (error) { fail(error); }
  });
  await api('/notifications/push-subscriptions', { method: 'POST', body: { provider: 'fcm', token } });
}

async function enableWebPush() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    throw new Error('Push notifications are not supported by this browser.');
  }
  const config = await api('/notifications/push-config');
  if (!config.webPushPublicKey) throw new Error('Web push is not configured yet.');
  let permission = Notification.permission;
  if (permission === 'default') permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Allow notifications in your browser settings to continue.');
  const registration = await navigator.serviceWorker.register('/push-sw.js');
  const ready = await navigator.serviceWorker.ready;
  const subscription = await (ready || registration).pushManager.getSubscription()
    || await (ready || registration).pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidBytes(config.webPushPublicKey) });
  await api('/notifications/push-subscriptions', { method: 'POST', body: { provider: 'web', subscription: subscription.toJSON() } });
}

export async function enablePushNotifications() {
  if (Capacitor.isNativePlatform()) return enableAndroidPush();
  return enableWebPush();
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
