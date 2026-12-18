import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Page } from 'playwright';
import { LOGIN_GRACE_MS, watchSignIn } from '../src/login-check';

/** Just enough of a Playwright Page: url(), mainFrame() and 'framenavigated'. */
class FakePage extends EventEmitter {
  private current = 'https://cerebra.example/process-view';
  private readonly main = {};
  url() {
    return this.current;
  }
  mainFrame() {
    return this.main;
  }
  go(url: string) {
    this.current = url;
    this.emit('framenavigated', this.main);
  }
}

const LOGIN = 'https://login.microsoftonline.com/tenant/oauth2/v2.0/authorize';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('watchSignIn (SRW-FR-11)', () => {
  it('a pass through the sign-in page while the page signs in again is not an ended sign-in', () => {
    const page = new FakePage();
    const ended = vi.fn();
    watchSignIn(page as unknown as Page, ended);
    page.go(LOGIN);
    vi.advanceTimersByTime(3000);
    page.go('https://cerebra.example/process-view');
    vi.advanceTimersByTime(LOGIN_GRACE_MS * 2);
    expect(ended).not.toHaveBeenCalled();
  });

  it('staying on the sign-in page for the grace time is', () => {
    const page = new FakePage();
    const ended = vi.fn();
    watchSignIn(page as unknown as Page, ended);
    page.go(LOGIN);
    page.go(`${LOGIN}?step=2`); // moving within the sign-in pages doesn't restart the clock
    vi.advanceTimersByTime(LOGIN_GRACE_MS - 1);
    expect(ended).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('check() covers a page that opened straight on the sign-in page; stop() cancels', () => {
    const page = new FakePage();
    const ended = vi.fn();
    const w = watchSignIn(page as unknown as Page, ended);
    (page as unknown as { current: string }).current = LOGIN; // no navigation event
    w.check();
    w.stop();
    vi.advanceTimersByTime(LOGIN_GRACE_MS * 2);
    expect(ended).not.toHaveBeenCalled();
    w.check();
    vi.advanceTimersByTime(LOGIN_GRACE_MS);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('ignores navigation in frames other than the main one', () => {
    const page = new FakePage();
    const ended = vi.fn();
    watchSignIn(page as unknown as Page, ended);
    (page as unknown as { current: string }).current = LOGIN;
    page.emit('framenavigated', {}); // an iframe
    vi.advanceTimersByTime(LOGIN_GRACE_MS * 2);
    expect(ended).not.toHaveBeenCalled();
  });
});
