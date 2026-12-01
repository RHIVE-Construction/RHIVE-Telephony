import { createBackgroundController, type ChromeEnv } from './background/controller';
import type { ExtensionMessage } from './shared/types';

function createChromeEnv(): ChromeEnv {
  return {
    runtime: {
      getURL: (path) => chrome.runtime.getURL(path),
      getContexts: chrome.runtime.getContexts
        ? (filter) =>
            chrome.runtime.getContexts(filter as chrome.runtime.ContextFilter) as Promise<
              Array<{ contextType?: string; documentUrl?: string }>
            >
        : undefined,
      sendMessage: (msg) => chrome.runtime.sendMessage(msg),
    },
    offscreen: {
      createDocument: (opts) =>
        chrome.offscreen.createDocument({
          url: opts.url,
          reasons: opts.reasons as chrome.offscreen.Reason[],
          justification: opts.justification,
        }),
      closeDocument: () => chrome.offscreen.closeDocument(),
    },
    storage: {
      local: {
        get: (keys) => chrome.storage.local.get(keys),
        set: (items) => chrome.storage.local.set(items),
        remove: (keys) => chrome.storage.local.remove(keys),
      },
    },
    sidePanel: chrome.sidePanel
      ? {
          open: (opts) => chrome.sidePanel.open(opts as chrome.sidePanel.OpenOptions),
          setPanelBehavior: (opts) => chrome.sidePanel.setPanelBehavior(opts),
        }
      : undefined,
    notifications: chrome.notifications
      ? {
          create: (id, opts) =>
            new Promise<string>((resolve) => {
              chrome.notifications.create(id, opts, (createdId) => resolve(createdId));
            }),
          clear: (id) =>
            new Promise<boolean>((resolve) => {
              chrome.notifications.clear(id, (wasCleared) => resolve(wasCleared));
            }),
        }
      : undefined,
    contextMenus: chrome.contextMenus
      ? {
          removeAll: (cb) =>
            cb ? chrome.contextMenus.removeAll(cb) : chrome.contextMenus.removeAll(),
          create: (props) =>
            chrome.contextMenus.create({
              id: props.id,
              parentId: props.parentId,
              title: props.title,
              contexts: props.contexts as [chrome.contextMenus.ContextType, ...chrome.contextMenus.ContextType[]],
            }),
        }
      : undefined,
    windows: chrome.windows
      ? {
          getLastFocused: () => chrome.windows.getLastFocused(),
        }
      : undefined,
    action: chrome.action
      ? {
          setBadgeText: (details) => chrome.action.setBadgeText(details),
          setBadgeBackgroundColor: (details) => chrome.action.setBadgeBackgroundColor(details),
        }
      : undefined,
  };
}

const controller = createBackgroundController({ chromeApi: createChromeEnv() });

chrome.runtime.onInstalled.addListener(() => {
  void chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true });
  void controller.registerContextMenus();
  void controller.initOffscreenDevice();
});

chrome.runtime.onStartup.addListener(() => {
  void chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true });
  void controller.registerContextMenus();
  void controller.initOffscreenDevice();
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  void controller.handleContextMenuClick(info, tab);
});

chrome.notifications.onClicked.addListener((notificationId) => {
  void controller.handleNotificationAction(notificationId);
});

chrome.notifications.onButtonClicked.addListener((notificationId, buttonIndex) => {
  void controller.handleNotificationAction(notificationId, buttonIndex);
});

chrome.runtime.onMessage.addListener((message: ExtensionMessage, sender, sendResponse) => {
  if (message?.target && message.target !== 'background') {
    return false;
  }
  controller
    .handleMessage(message, sender)
    .then((response) => {
      sendResponse(response);
    })
    .catch((err) => {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  return true;
});
