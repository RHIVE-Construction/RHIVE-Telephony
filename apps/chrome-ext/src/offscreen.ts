import { OffscreenVoiceEngine } from './offscreen/voiceEngine';
import type { ExtensionMessage } from './shared/types';

const engine = new OffscreenVoiceEngine({
  emitEvent: (message) => {
    void chrome.runtime.sendMessage(message).catch(() => {
      // Background waking or shutting down
    });
  },
});

chrome.runtime.onMessage.addListener((message: ExtensionMessage, _sender, sendResponse) => {
  if (!message || message.target !== 'offscreen') {
    return false;
  }

  const run = async () => {
    switch (message.type) {
      case 'OFFSCREEN_PING':
        return { ok: true, state: engine.getDeviceState() };
      case 'OFFSCREEN_INIT_DEVICE':
        await engine.initDevice(message.payload);
        return { ok: true, state: engine.getDeviceState() };
      case 'OFFSCREEN_PLACE_CALL':
        await engine.placeCall(message.payload);
        return { ok: true };
      case 'OFFSCREEN_ACCEPT_CALL':
        engine.acceptIncoming();
        return { ok: true };
      case 'OFFSCREEN_REJECT_CALL':
        engine.rejectIncoming();
        return { ok: true };
      case 'OFFSCREEN_HANGUP_CALL':
        engine.hangup();
        return { ok: true };
      case 'OFFSCREEN_MUTE_CALL':
        engine.setMute(message.payload.muted);
        return { ok: true };
      case 'OFFSCREEN_HOLD_CALL':
        engine.setHold(message.payload.onHold);
        return { ok: true };
      case 'OFFSCREEN_SEND_DIGITS':
        engine.sendDigits(message.payload.digits);
        return { ok: true };
      case 'OFFSCREEN_PRESENCE_SYNC':
        engine.syncPresence(message.payload.presenceMode);
        return { ok: true };
      case 'OFFSCREEN_DEMO_INCOMING':
        engine.simulateDemoIncoming();
        return { ok: true };
      case 'OFFSCREEN_DESTROY_DEVICE':
        engine.destroy();
        return { ok: true };
      default:
        return { ok: false, error: 'Unsupported offscreen command' };
    }
  };

  run()
    .then((result) => sendResponse(result))
    .catch((err) =>
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      })
    );

  return true;
});
