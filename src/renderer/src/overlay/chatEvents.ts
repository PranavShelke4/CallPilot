/**
 * Dispatched on window to open the chat bar and put the cursor in it (the Chat button, the
 * "Ask…" quick action, a file dropped on the overlay). Ctrl+Shift+Space comes from main as
 * `overlay:focusAsk`.
 */
export const FOCUS_ASK_EVENT = 'callpilot:focus-ask'
