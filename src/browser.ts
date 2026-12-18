// One persistent Chromium profile, shared by login, discover and the watcher (SRW-E1, SRW-E10).
import fs from 'node:fs';
import { chromium, type BrowserContext, type Page } from 'playwright';
import type { Config } from './config';
import { displayOverride } from './display';

export async function openContext(cfg: Config, { headless }: { headless: boolean }): Promise<BrowserContext> {
  await fs.promises.mkdir(cfg.profileDir, { recursive: true, mode: 0o700 });
  await fs.promises.chmod(cfg.profileDir, 0o700); // the profile holds a live sign-in (SDLC §5)

  const display = headless ? undefined : displayOverride(process.env, fs.existsSync('/tmp/.X11-unix/X0'));
  return chromium.launchPersistentContext(cfg.profileDir, {
    headless,
    // "chromium" = the bundled full Chromium in both modes, so the visible sign-in and the
    // windowless watcher use the same browser on the same profile.
    channel: cfg.browserChannel,
    viewport: { width: 1600, height: 900 },
    ...(display ? { env: { ...process.env, DISPLAY: display } } : {}),
  });
}

export async function firstPage(context: BrowserContext): Promise<Page> {
  return context.pages()[0] ?? (await context.newPage());
}
