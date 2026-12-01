import type { ExtensionMessage, ExtensionSession, LiveExtensionState } from '../shared/types';
import { DEFAULT_API_BASE_URL, INITIAL_RECORDER_STATUS } from '../shared/types';

export interface ExtensionBridge {
  send<T = Record<string, unknown>>(message: ExtensionMessage): Promise<T>;
  subscribe(listener: (message: ExtensionMessage) => void): () => void;
  isChromeRuntime(): boolean;
}

const FALLBACK_SESSION: ExtensionSession = {
  authToken: null,
  apiBaseUrl: DEFAULT_API_BASE_URL,
  user: null,
  voiceToken: null,
  presenceMode: 'ring_me',
  selectedCallerId: null,
  demoMode: false,
};

const FALLBACK_LIVE_STATE: LiveExtensionState = {
  deviceState: 'uninitialized',
  deviceError: null,
  activeCall: null,
  dossier: null,
  transcripts: [],
  hints: [],
  recorder: { ...INITIAL_RECORDER_STATUS },
  pendingIntent: null,
};

export function createExtensionBridge(): ExtensionBridge {
  const hasChromeRuntime =
    typeof chrome !== 'undefined' &&
    Boolean(chrome.runtime && typeof chrome.runtime.sendMessage === 'function');

  return {
    isChromeRuntime: () => hasChromeRuntime,

    async send<T = Record<string, unknown>>(message: ExtensionMessage): Promise<T> {
      if (!hasChromeRuntime) {
        if (message.type === 'SESSION_GET') {
          return { ok: true, session: { ...FALLBACK_SESSION } } as unknown as T;
        }
        if (message.type === 'GET_LIVE_STATE') {
          return { ok: true, state: structuredClone(FALLBACK_LIVE_STATE) } as unknown as T;
        }
        return { ok: true } as unknown as T;
      }

      return (await chrome.runtime.sendMessage({
        ...message,
        target: message.target ?? 'background',
      })) as T;
    },

    subscribe(listener) {
      if (!hasChromeRuntime || !chrome.runtime.onMessage) {
        return () => {};
      }
      const handler = (message: ExtensionMessage) => {
        if (!message || typeof message !== 'object') return;
        if (message.target && message.target !== 'sidepanel') return;
        listener(message);
      };
      chrome.runtime.onMessage.addListener(handler);
      return () => {
        chrome.runtime.onMessage.removeListener(handler);
      };
    },
  };
}
