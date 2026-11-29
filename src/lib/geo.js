import { Capacitor } from '@capacitor/core';
import { Geolocation } from '@capacitor/geolocation';

const LAST_LOCATION_KEY = 'rq_last_location';

const hasLocationPermission = status =>
  status?.location === 'granted' || status?.coarseLocation === 'granted';

export async function getPosition() {
  const native = Capacitor.isNativePlatform();

  if (native) {
    let permissions = await Geolocation.checkPermissions();
    if (!hasLocationPermission(permissions)) {
      permissions = await Geolocation.requestPermissions({
        permissions: ['location', 'coarseLocation']
      });
    }
    if (!hasLocationPermission(permissions)) {
      const error = new Error('Location permission was denied.');
      error.code = 'LOCATION_PERMISSION_DENIED';
      throw error;
    }
  }

  try {
    const position = await Geolocation.getCurrentPosition({
      enableHighAccuracy: true,
      timeout: 30000,
      maximumAge: 10000
    });
    return rememberLocation(position.coords.latitude, position.coords.longitude);
  } catch (error) {
    const detail = String(error?.message || '').toLowerCase();
    const permissionOrSettingsError = error?.code === 'LOCATION_PERMISSION_DENIED'
      || detail.includes('permission')
      || detail.includes('denied')
      || detail.includes('disabled')
      || detail.includes('not enabled');

    if (!native || permissionOrSettingsError) throw error;

    // Approximate-only permission can still provide a useful location on Android.
    const position = await Geolocation.getCurrentPosition({
      enableHighAccuracy: false,
      timeout: 30000,
      maximumAge: 30000
    });
    return rememberLocation(position.coords.latitude, position.coords.longitude);
  }
}

function rememberLocation(lat, lng) {
  const point = { lat, lng, at: Date.now() };
  try { localStorage.setItem(LAST_LOCATION_KEY, JSON.stringify(point)); } catch { /* storage may be unavailable */ }
  return { lat, lng };
}

export function getLastKnownPosition() {
  try {
    const point = JSON.parse(localStorage.getItem(LAST_LOCATION_KEY) || 'null');
    return point && Number.isFinite(point.lat) && Number.isFinite(point.lng) ? point : null;
  } catch { return null; }
}

export function locationErrorMessage(error) {
  const detail = String(error?.message || '').toLowerCase();
  if (error?.code === 'LOCATION_PERMISSION_DENIED' || detail.includes('permission') || detail.includes('denied')) {
    return 'Allow location access for RapidResQ in your phone settings, then try again.';
  }
  if (detail.includes('disabled') || detail.includes('not enabled') || detail.includes('settings')) {
    return 'Turn on Location in your phone settings and try again.';
  }
  if (detail.includes('timeout') || detail.includes('unavailable') || detail.includes('time')) {
    return 'Could not get a location fix. Turn on Location and try again near a window, or choose a point on the map.';
  }
  if (detail.includes('manifest') || error?.code === 'OS-PLUG-GLOC-0018') {
    return 'Location access needs an app update. Install the latest RapidResQ APK and allow location when prompted.';
  }
  return 'Could not get your location. Turn on Location or choose a point on the map.';
}

export async function reverseGeocode(lat, lng) {
  try {
    const response = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}`);
    return (await response.json()).display_name || '';
  } catch { return ''; }
}
