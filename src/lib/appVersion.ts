import packageJson from '../../package.json';

export const FALLBACK_APP_VERSION: string = packageJson.version;

interface ChromeManifestLike {
  runtime?: {
    getManifest?: () => { version?: unknown } | undefined;
  };
}

/**
 * Returns the live extension version from `chrome.runtime.getManifest().version`,
 * falling back to the build-time `package.json` version in non-extension contexts.
 */
export function getAppVersion(): string {
  try {
    const chromeLike = (globalThis as unknown as { chrome?: ChromeManifestLike }).chrome;
    const manifestVersion = chromeLike?.runtime?.getManifest?.()?.version;
    if (typeof manifestVersion === 'string' && manifestVersion.trim().length > 0) {
      return manifestVersion.trim();
    }
  } catch {
    // Fallback to build-time package.json version outside extension runtime
  }
  return FALLBACK_APP_VERSION;
}
