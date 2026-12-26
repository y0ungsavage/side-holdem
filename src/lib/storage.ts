interface ChromeStorageLocalLike {
  get: (key: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove?: (key: string) => Promise<void>;
}

function getChromeStorageLocal(): ChromeStorageLocalLike | null {
  const g = globalThis as unknown as {
    chrome?: {
      storage?: {
        local?: ChromeStorageLocalLike;
      };
    };
  };
  return g.chrome?.storage?.local ?? null;
}

export async function readStored<T = unknown>(key: string): Promise<T | null> {
  try {
    const chromeLocal = getChromeStorageLocal();
    if (chromeLocal) {
      const result = await chromeLocal.get(key);
      const raw = result?.[key];
      return raw !== undefined ? (raw as T) : null;
    }
  } catch {
    // Fallback to localStorage below
  }

  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(key);
      if (raw) {
        return JSON.parse(raw) as T;
      }
    }
  } catch {
    // Ignore storage read failures
  }
  return null;
}

export async function writeStored(key: string, value: unknown): Promise<void> {
  try {
    const chromeLocal = getChromeStorageLocal();
    if (chromeLocal) {
      await chromeLocal.set({ [key]: value });
      return;
    }
  } catch {
    // Fallback to localStorage below
  }

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, JSON.stringify(value));
    }
  } catch {
    // Ignore storage write failures
  }
}

export async function deleteStored(key: string): Promise<void> {
  try {
    const chromeLocal = getChromeStorageLocal();
    if (chromeLocal?.remove) {
      await chromeLocal.remove(key);
      return;
    }
  } catch {
    // Fallback to localStorage below
  }

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage delete failures
  }
}
