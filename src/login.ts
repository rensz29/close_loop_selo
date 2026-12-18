// npm run login (SRW-FR-2): a visible browser on the Process View. The engineer signs in with
// Microsoft and MFA; once the Process View answers, the profile is kept and the browser closes.
import './env';
import { openContext, firstPage } from './browser';
import { ConfigError, loadConfig } from './config';
import { isLoginUrl, parseGetData, safeUrl } from './getdata';

const WAIT_MINUTES = 10;

async function main(): Promise<number> {
  const cfg = loadConfig(process.env, { mode: 'discover' });
  console.log(`Opening a browser window on ${safeUrl(cfg.cerebraUrl)}`);
  console.log('Sign in there with Microsoft and MFA.');
  console.log('If Microsoft asks "Stay signed in?", choose Yes: without it the watcher can\'t reuse the sign-in.');
  console.log(`This waits up to ${WAIT_MINUTES} minutes for the Process View to load, then closes by itself.\n`);

  const context = await openContext(cfg, { headless: false });
  const page = await firstPage(context);

  const loaded = new Promise<string>((resolve) => {
    context.on('response', (r) => {
      const ref = parseGetData(r.url());
      if (ref && r.ok() && !isLoginUrl(page.url())) resolve(ref.endpoint);
    });
  });
  const closed = new Promise<'closed'>((resolve) => context.on('close', () => resolve('closed')));
  const timedOut = new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), WAIT_MINUTES * 60_000).unref());

  page.goto(cfg.cerebraUrl, { waitUntil: 'domcontentloaded', timeout: 120_000 }).catch((e: Error) => {
    console.error(`Could not open the Process View: ${e.message.split('\n')[0]}`);
  });

  const result = await Promise.race([loaded, closed, timedOut]);
  if (result === 'closed') {
    console.error('The window was closed before the Process View loaded. Nothing was saved. Run npm run login again.');
    return 1;
  }
  if (result === 'timeout') {
    console.error(`The Process View didn't load within ${WAIT_MINUTES} minutes (the page is at ${safeUrl(page.url())}).`);
    await context.close();
    return 1;
  }
  console.log(`Signed in: the Process View answered (${result}).`);
  await page.waitForTimeout(5000); // let the page finish storing its sign-in
  await context.close();
  console.log(`The sign-in is kept in ${cfg.profileDir}. Treat that folder like a password.`);
  console.log('Next: npm run discover');
  return 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof ConfigError ? e.message : `Login failed: ${(e as Error).message}`);
    if (e instanceof ConfigError) console.error('Copy .env.example to .env and fill it in.');
    process.exit(1);
  },
);
