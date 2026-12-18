// Sign-in ended? (SRW-FR-11). The page may pass through Microsoft's sign-in page for a moment while it
// signs in again by itself, so only staying there for LOGIN_GRACE_MS counts.
import type { Page } from 'playwright';
import { isLoginUrl } from './getdata';

export const LOGIN_GRACE_MS = 30_000;

export function watchSignIn(page: Page, onEnded: () => void, graceMs = LOGIN_GRACE_MS): { check: () => void; stop: () => void } {
  let timer: NodeJS.Timeout | undefined;
  const check = () => {
    if (!isLoginUrl(page.url())) {
      clearTimeout(timer);
      timer = undefined;
      return;
    }
    timer ??= setTimeout(() => {
      timer = undefined;
      if (isLoginUrl(page.url())) onEnded();
    }, graceMs);
  };
  page.on('framenavigated', (frame) => {
    if (frame === page.mainFrame()) check();
  });
  return {
    check,
    stop: () => {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
