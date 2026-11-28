// @ts-check
/**
 * Automatic updates (electron-updater, GitHub releases feed). Only in packaged, signed builds: an unsigned build
 * could not prove an update came from us, so it never installs one and the person downloads new versions by hand.
 * Updates download in the background and install when the app restarts; the person is told in the tray.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** @param {{ app: import('electron').App, log: (m: string, x?: object) => void, onReady: (version: string) => void }} deps */
export async function startAutoUpdates({ app, log, onReady }) {
  if (!app.isPackaged) return { enabled: false, reason: 'development build' };
  let info;
  try {
    info = JSON.parse(await readFile(path.join(app.getAppPath(), 'package.json'), 'utf8')).hrmsBuild;
  } catch {
    info = null;
  }
  if (!info?.signed) return { enabled: false, reason: 'unsigned build' };
  const { default: updater } = await import('electron-updater');
  const { autoUpdater } = updater;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = info.channel !== 'stable';
  autoUpdater.on('error', (e) => log('update check failed', { error: String(e?.message ?? e) }));
  autoUpdater.on('update-downloaded', (u) => onReady(u.version));
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  await check();
  setInterval(check, 6 * 60 * 60 * 1000).unref?.();
  return { enabled: true };
}
