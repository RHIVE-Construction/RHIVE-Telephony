# RHIVE Sovereign Phone — Chrome MV3 Side-Panel & Click-to-Call Extension

Phase 3 of the **RHIVE Sovereign Telephony OS** (`apps/chrome-ext/`).

## 3-Part Drop-Proof MV3 Audio Architecture

Chrome Manifest V3 Service Workers have no DOM/WebRTC access, and Side Panels can unload whenever collapsed. This extension isolates each responsibility cleanly:

1. **MV3 Service Worker (`src/background.ts` + `src/background/controller.ts`)**
   - Stores session & auth state in `chrome.storage.local`.
   - Enforces a race-condition lock (`ensureOffscreenDocument`) around `chrome.offscreen.createDocument({ reasons: ['AUDIO_PLAYBACK', 'USER_MEDIA'] })`.
   - Routes messages between `clickToCall.js`, `sidepanel.html`, and `offscreen.html`.
   - Automatically opens the Chrome Side Panel and fires a high-priority desktop notification (caller name + AI summary + `Answer` / `Send to Honey AI` actions) on `INCOMING_CALL`.
   - Registers the `"Call / Text via RHIVE Phone"` right-click context menu on selected phone numbers and `tel:` links.
2. **Hidden Drop-Proof WebRTC Engine (`offscreen.html` + `src/offscreen.ts`)**
   - Hosts `@twilio/voice-sdk` v2 `Device` so live calls survive tab switches, Gmail reloads, and Side Panel collapse/reopen.
   - Implements **Zero-Tax Client-Side Dual-Track Recording** (`AudioContext` + `MediaStreamDestination` + `MediaRecorder` mixing local mic + remote stream) uploading raw `audio/*` to `POST /api/v2/recordings/upload` (`$0.00/min` Twilio recording cost, `$0.00/mo` Twilio storage cost) and streaming live chunks to `/ws/copilot` (`$0.00/min` Twilio Media Stream cost).
3. **Shadow DOM Click-to-Call (`src/content/clickToCall.ts`) & Compact React Side Panel (`src/sidepanel/`)**
   - Non-intrusive DOM phone scanner & `tel:` click interceptor across Gmail, Google Drive, Roofr, and general web pages using an isolated Shadow DOM hover pill (`Call` / `SMS` / `Dispatch Honey`).
   - React 19 + TypeScript + Tailwind CSS dark Side Panel featuring Role Badge, 1-tap `On Roof / Honey Shield` presence toggle (`PATCH /api/v2/me/presence`), Live Co-Pilot Card (Google Drive link, dual-speaker transcript, silent objection hints, 1-tap `Hand to Honey AI`), Assigned-DID Quick Dialpad (`GET /api/v2/me`), and Guarded Autopilot 1-Tap Approval Queue (`GET /api/v2/approvals`).

## Build & Load in Chrome

```bash
cd apps/chrome-ext
npm install
npx tsc --noEmit
npx vitest run
npm run build
```

1. Open `chrome://extensions` in Google Chrome.
2. Enable **Developer mode** (top right).
3. Click **Load unpacked** and select `apps/chrome-ext/dist/`.
4. Pin **RHIVE Sovereign Phone** to the toolbar and click the icon to open the Side Panel.
