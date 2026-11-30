import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'native-assets', 'capacitor', 'res');
const target = path.join(root, 'android', 'app', 'src', 'main', 'res');

await mkdir(target, { recursive: true });
for (const name of ['mipmap-mdpi', 'mipmap-hdpi', 'mipmap-xhdpi', 'mipmap-xxhdpi', 'mipmap-xxxhdpi', 'mipmap-anydpi-v26', 'values']) {
  await cp(path.join(source, name), path.join(target, name), { recursive: true, force: true });
}
const manifest = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
let xml = await readFile(manifest, 'utf8');
if (!xml.includes('android.permission.POST_NOTIFICATIONS')) {
  xml = xml.replace(/<manifest\b[^>]*>/, match => `${match}\n    <uses-permission android:name="android.permission.POST_NOTIFICATIONS" />`);
  await writeFile(manifest, xml);
}
console.log('RapidResQ Android launcher icons synced.');
