import { extractPhoneMatches, formatPhoneDisplay, normalizeToE164 } from '../shared/phone';
import type { ExtensionMessage } from '../shared/types';

export const RHIVE_SHADOW_HOST_ID = 'rhive-c2c-shadow-host';
export const RHIVE_PHONE_ATTR = 'data-rhive-phone';

const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEXTAREA',
  'INPUT',
  'SELECT',
  'OPTION',
  'CODE',
  'PRE',
  'SVG',
  'CANVAS',
  'IFRAME',
  'BUTTON',
]);

export type ClickToCallAction = 'call' | 'sms' | 'dispatch_honey';

export interface ClickToCallDispatcher {
  send(action: ClickToCallAction, phoneE164: string, contactName?: string): void;
}

export function createRuntimeDispatcher(): ClickToCallDispatcher {
  return {
    send(action, phoneE164, contactName) {
      const sourceUrl = typeof window !== 'undefined' ? window.location.href : undefined;
      const typeMap: Record<ClickToCallAction, 'CLICK_TO_CALL' | 'CLICK_TO_SMS' | 'CLICK_TO_DISPATCH_HONEY'> = {
        call: 'CLICK_TO_CALL',
        sms: 'CLICK_TO_SMS',
        dispatch_honey: 'CLICK_TO_DISPATCH_HONEY',
      };
      const message: ExtensionMessage = {
        type: typeMap[action],
        target: 'background',
        payload: { phone: phoneE164, contactName, sourceUrl },
      };
      if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
        void chrome.runtime.sendMessage(message).catch(() => {
          // Extension reloaded or SW sleeping
        });
      }
    },
  };
}

function isEditableOrIgnored(node: Node | null): boolean {
  let el: HTMLElement | null =
    node instanceof HTMLElement ? node : (node?.parentElement ?? null);
  while (el) {
    if (el.id === RHIVE_SHADOW_HOST_ID) return true;
    if (el.hasAttribute(RHIVE_PHONE_ATTR)) return true;
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.isContentEditable) return true;
    if (el.getAttribute('role') === 'textbox') return true;
    el = el.parentElement;
  }
  return false;
}

/**
 * Lightweight, non-intrusive DOM text-node scanner that wraps detected phone numbers
 * with `[data-rhive-phone="+1..."]` spans without breaking host layout or editors.
 */
export function scanRootForPhones(root: ParentNode = document.body): number {
  if (!root || typeof document === 'undefined') return 0;

  let wrappedCount = 0;

  // Tag existing tel: anchor links without altering their text/DOM structure
  if ('querySelectorAll' in root) {
    const telLinks = root.querySelectorAll<HTMLAnchorElement>('a[href^="tel:"], a[href^="TEL:"]');
    for (const anchor of telLinks) {
      if (anchor.hasAttribute(RHIVE_PHONE_ATTR)) continue;
      const e164 = normalizeToE164(anchor.getAttribute('href') || '');
      if (e164) {
        anchor.setAttribute(RHIVE_PHONE_ATTR, e164);
        wrappedCount += 1;
      }
    }
  }

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const value = node.nodeValue;
      if (!value || value.length < 10) return NodeFilter.FILTER_REJECT;
      if (!/\d{3}/.test(value)) return NodeFilter.FILTER_REJECT;
      if (isEditableOrIgnored(node)) return NodeFilter.FILTER_REJECT;
      if (node.parentElement?.closest('a[href^="tel:"], a[href^="TEL:"]')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const textNodes: Text[] = [];
  let current: Node | null = walker.nextNode();
  while (current) {
    textNodes.push(current as Text);
    current = walker.nextNode();
  }

  for (const textNode of textNodes) {
    const text = textNode.nodeValue || '';
    const matches = extractPhoneMatches(text);
    if (matches.length === 0) continue;

    const fragment = document.createDocumentFragment();
    let cursor = 0;

    for (const match of matches) {
      if (match.start > cursor) {
        fragment.appendChild(document.createTextNode(text.slice(cursor, match.start)));
      }
      const span = document.createElement('span');
      span.setAttribute(RHIVE_PHONE_ATTR, match.e164);
      span.textContent = match.raw;
      span.style.textDecoration = 'underline';
      span.style.textDecorationColor = 'rgba(236, 2, 139, 0.72)';
      span.style.textDecorationStyle = 'dotted';
      span.style.textUnderlineOffset = '2px';
      span.style.cursor = 'pointer';
      fragment.appendChild(span);
      wrappedCount += 1;
      cursor = match.end;
    }

    if (cursor < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(cursor)));
    }

    textNode.parentNode?.replaceChild(fragment, textNode);
  }

  return wrappedCount;
}

const SHADOW_PILL_STYLES = `
  :host {
    all: initial;
    position: fixed;
    z-index: 2147483647;
    pointer-events: none;
    top: 0;
    left: 0;
  }
  .rhive-pill {
    position: fixed;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 5px 7px 5px 10px;
    border-radius: 9999px;
    background: #09090B;
    border: 1px solid rgba(236, 2, 139, 0.65);
    box-shadow: 0 10px 30px rgba(0, 0, 0, 0.55), 0 0 0 1px rgba(255, 255, 255, 0.06);
    color: #F4F4F5;
    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
    font-size: 12px;
    line-height: 1;
    pointer-events: auto;
    opacity: 0;
    transform: translateY(4px) scale(0.98);
    transition: opacity 120ms ease, transform 120ms ease;
    white-space: nowrap;
  }
  .rhive-pill[data-visible="true"] {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
  .rhive-brand {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-weight: 700;
    letter-spacing: 0.02em;
    color: #E4E4E7;
    padding-right: 4px;
    border-right: 1px solid rgba(255, 255, 255, 0.12);
  }
  .rhive-dot {
    width: 7px;
    height: 7px;
    border-radius: 9999px;
    background: #EC028B;
    box-shadow: 0 0 8px #EC028B;
  }
  .rhive-btn {
    appearance: none;
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 9999px;
    padding: 5px 9px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    color: #FAFAFA;
    background: #18181B;
    transition: background 120ms ease, border-color 120ms ease, transform 80ms ease;
  }
  .rhive-btn:hover {
    background: #27272A;
    border-color: rgba(255, 255, 255, 0.28);
  }
  .rhive-btn:active {
    transform: scale(0.96);
  }
  .rhive-btn-call {
    background: #EC028B;
    border-color: #EC028B;
    color: #FFFFFF;
  }
  .rhive-btn-call:hover {
    background: #D0027B;
    border-color: #F472B6;
  }
  .rhive-btn-honey {
    background: rgba(16, 185, 129, 0.16);
    border-color: rgba(16, 185, 129, 0.45);
    color: #6EE7B7;
  }
  .rhive-btn-honey:hover {
    background: rgba(16, 185, 129, 0.28);
    border-color: #34D399;
  }
`;

export interface ShadowPillController {
  host: HTMLElement;
  shadowRoot: ShadowRoot;
  showForElement(target: HTMLElement, phoneE164: string): void;
  hide(): void;
  destroy(): void;
}

/**
 * Renders the RHIVE dark-obsidian + `#EC028B` hover pill inside an isolated
 * Shadow DOM root so Gmail, Google Drive, Roofr, and web CSS never bleed in or out.
 */
export function createShadowPillController(
  dispatcher: ClickToCallDispatcher,
  doc: Document = document
): ShadowPillController {
  const existing = doc.getElementById(RHIVE_SHADOW_HOST_ID);
  if (existing) {
    existing.remove();
  }

  const host = doc.createElement('div');
  host.id = RHIVE_SHADOW_HOST_ID;
  const shadowRoot = host.attachShadow({ mode: 'open' });

  const style = doc.createElement('style');
  style.textContent = SHADOW_PILL_STYLES;

  const pill = doc.createElement('div');
  pill.className = 'rhive-pill';
  pill.setAttribute('data-visible', 'false');
  pill.setAttribute('role', 'toolbar');
  pill.setAttribute('aria-label', 'RHIVE Click-to-Call actions');

  const brand = doc.createElement('span');
  brand.className = 'rhive-brand';
  const dot = doc.createElement('span');
  dot.className = 'rhive-dot';
  const phoneLabel = doc.createElement('span');
  phoneLabel.className = 'rhive-phone-text';
  brand.append(dot, phoneLabel);

  const callBtn = doc.createElement('button');
  callBtn.type = 'button';
  callBtn.className = 'rhive-btn rhive-btn-call';
  callBtn.dataset.action = 'call';
  callBtn.textContent = 'Call';

  const smsBtn = doc.createElement('button');
  smsBtn.type = 'button';
  smsBtn.className = 'rhive-btn';
  smsBtn.dataset.action = 'sms';
  smsBtn.textContent = 'SMS';

  const honeyBtn = doc.createElement('button');
  honeyBtn.type = 'button';
  honeyBtn.className = 'rhive-btn rhive-btn-honey';
  honeyBtn.dataset.action = 'dispatch_honey';
  honeyBtn.textContent = 'Dispatch Honey';

  pill.append(brand, callBtn, smsBtn, honeyBtn);
  shadowRoot.append(style, pill);
  (doc.documentElement || doc.body).appendChild(host);

  let currentPhone: string | null = null;
  let hideTimer: number | null = null;

  const clearHideTimer = () => {
    if (hideTimer !== null) {
      globalThis.clearTimeout(hideTimer);
      hideTimer = null;
    }
  };

  const scheduleHide = () => {
    clearHideTimer();
    hideTimer = globalThis.setTimeout(() => {
      pill.setAttribute('data-visible', 'false');
      currentPhone = null;
    }, 220) as unknown as number;
  };

  pill.addEventListener('mouseenter', clearHideTimer);
  pill.addEventListener('mouseleave', scheduleHide);

  const onActionClick = (action: ClickToCallAction) => (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!currentPhone) return;
    dispatcher.send(action, currentPhone);
    pill.setAttribute('data-visible', 'false');
  };

  callBtn.addEventListener('click', onActionClick('call'));
  smsBtn.addEventListener('click', onActionClick('sms'));
  honeyBtn.addEventListener('click', onActionClick('dispatch_honey'));

  return {
    host,
    shadowRoot,
    showForElement(target, phoneE164) {
      clearHideTimer();
      currentPhone = phoneE164;
      phoneLabel.textContent = formatPhoneDisplay(phoneE164);

      const rect = target.getBoundingClientRect();
      const top = Math.max(8, rect.top > 48 ? rect.top - 38 : rect.bottom + 6);
      const viewportWidth = doc.defaultView?.innerWidth ?? 1280;
      const left = Math.min(Math.max(8, rect.left), Math.max(8, viewportWidth - 330));

      pill.style.top = `${top}px`;
      pill.style.left = `${left}px`;
      pill.setAttribute('data-visible', 'true');
    },
    hide() {
      scheduleHide();
    },
    destroy() {
      clearHideTimer();
      host.remove();
    },
  };
}

/**
 * Intercepts clicks on `<a href="tel:...">` links and `[data-rhive-phone]` spans
 * to trigger RHIVE Phone directly instead of launching broken OS handlers.
 */
export function attachTelClickInterceptor(
  dispatcher: ClickToCallDispatcher,
  pillController: ShadowPillController,
  doc: Document = document
): () => void {
  const onMouseOver = (event: MouseEvent) => {
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;

    const hit = target.closest<HTMLElement>(`[${RHIVE_PHONE_ATTR}], a[href^="tel:"], a[href^="TEL:"]`);
    if (!hit) return;

    const raw =
      hit.getAttribute(RHIVE_PHONE_ATTR) ||
      (hit instanceof HTMLAnchorElement ? hit.getAttribute('href') : '') ||
      hit.textContent ||
      '';
    const e164 = normalizeToE164(raw);
    if (!e164) return;

    pillController.showForElement(hit, e164);
  };

  const onMouseOut = (event: MouseEvent) => {
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest(`[${RHIVE_PHONE_ATTR}], a[href^="tel:"], a[href^="TEL:"]`)) {
      pillController.hide();
    }
  };

  const onClick = (event: MouseEvent) => {
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;
    const anchor = target.closest<HTMLAnchorElement>('a[href^="tel:"], a[href^="TEL:"]');
    if (!anchor) return;

    const e164 = normalizeToE164(anchor.getAttribute('href') || '');
    if (!e164) return;

    event.preventDefault();
    event.stopPropagation();
    dispatcher.send('call', e164, anchor.textContent?.trim() || undefined);
  };

  doc.addEventListener('mouseover', onMouseOver, true);
  doc.addEventListener('mouseout', onMouseOut, true);
  doc.addEventListener('click', onClick, true);

  return () => {
    doc.removeEventListener('mouseover', onMouseOver, true);
    doc.removeEventListener('mouseout', onMouseOut, true);
    doc.removeEventListener('click', onClick, true);
  };
}

export function initClickToCall(
  dispatcher: ClickToCallDispatcher = createRuntimeDispatcher(),
  doc: Document = document
): () => void {
  if (!doc.body) return () => {};

  const pillController = createShadowPillController(dispatcher, doc);
  const detachListeners = attachTelClickInterceptor(dispatcher, pillController, doc);

  scanRootForPhones(doc.body);

  let debounceTimer: number | null = null;
  const observer = new MutationObserver((mutations) => {
    const hasRelevantNodes = mutations.some(
      (m) =>
        m.addedNodes.length > 0 &&
        !(m.target instanceof HTMLElement && m.target.id === RHIVE_SHADOW_HOST_ID)
    );
    if (!hasRelevantNodes) return;
    if (debounceTimer !== null) {
      globalThis.clearTimeout(debounceTimer);
    }
    debounceTimer = globalThis.setTimeout(() => {
      scanRootForPhones(doc.body);
    }, 250) as unknown as number;
  });

  observer.observe(doc.body, { childList: true, subtree: true });

  return () => {
    if (debounceTimer !== null) globalThis.clearTimeout(debounceTimer);
    observer.disconnect();
    detachListeners();
    pillController.destroy();
  };
}

// Auto-mount only when executing inside a live browser page (not Vitest imports)
const isTestEnv = typeof globalThis !== 'undefined' && Boolean((globalThis as { __vitest_worker__?: unknown }).__vitest_worker__);
if (typeof window !== 'undefined' && typeof document !== 'undefined' && !isTestEnv) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => initClickToCall(), { once: true });
  } else {
    initClickToCall();
  }
}
