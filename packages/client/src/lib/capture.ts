/**
 * Opens the quick capture dialog from anywhere (Home header, top bar, command palette). The shell owns the dialog and
 * listens for this event, so callers need no access to its state.
 */
const EVENT = 'kladde:capture';

export function openCapture(): void {
  window.dispatchEvent(new Event(EVENT));
}

export function onCaptureRequest(handler: () => void): () => void {
  window.addEventListener(EVENT, handler);
  return () => window.removeEventListener(EVENT, handler);
}
