import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import packageJson from '../../../package.json';
import { DEFAULT_LOCALE, setLocale } from '../../i18n';
import { FALLBACK_APP_VERSION, getAppVersion } from '../../lib/appVersion';
import { SettingsModal } from '../SettingsModal';

describe('SettingsModal Version Row & getAppVersion()', () => {
  beforeEach(() => {
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
    setLocale(DEFAULT_LOCALE, { persist: false });
  });

  afterEach(() => {
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
    setLocale(DEFAULT_LOCALE, { persist: false });
  });

  it('reads chrome.runtime.getManifest().version when available and falls back to package.json version otherwise', () => {
    expect(FALLBACK_APP_VERSION).toBe(packageJson.version);
    expect(getAppVersion()).toBe(packageJson.version);

    (globalThis as unknown as { chrome?: unknown }).chrome = {
      runtime: {
        getManifest: () => ({ version: '9.8.7' }),
      },
    };
    expect(getAppVersion()).toBe('9.8.7');

    // Blank / malformed manifest version falls back cleanly
    (globalThis as unknown as { chrome?: unknown }).chrome = {
      runtime: {
        getManifest: () => ({ version: '   ' }),
      },
    };
    expect(getAppVersion()).toBe(packageJson.version);

    // Throwing getManifest falls back cleanly
    (globalThis as unknown as { chrome?: unknown }).chrome = {
      runtime: {
        getManifest: () => {
          throw new Error('unavailable');
        },
      },
    };
    expect(getAppVersion()).toBe(packageJson.version);
  });

  it('renders localized Version row with tabular monospace version pill in zh-CN and en', () => {
    const zhHtml = renderToStaticMarkup(
      React.createElement(SettingsModal, { onClose: () => {} })
    );
    expect(zhHtml).toContain('data-testid="settings-version-row"');
    expect(zhHtml).toContain('版本');
    expect(zhHtml).toContain(`data-testid="settings-version-value"`);
    expect(zhHtml).toContain(`v${packageJson.version}`);
    expect(zhHtml).toContain('font-mono');
    expect(zhHtml).toContain('tabular-nums');

    setLocale('en', { persist: false });
    (globalThis as unknown as { chrome?: unknown }).chrome = {
      runtime: {
        getManifest: () => ({ version: '0.7.2' }),
      },
    };
    const enHtml = renderToStaticMarkup(
      React.createElement(SettingsModal, { onClose: () => {} })
    );
    expect(enHtml).toContain('Version');
    expect(enHtml).toContain('v0.7.2');
  });
});
