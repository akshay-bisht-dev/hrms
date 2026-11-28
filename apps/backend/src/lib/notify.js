// @ts-check
/**
 * Fire-and-forget notifications for services. Call it after the change is committed, so a rolled-back change
 * never notifies anyone. A failure to notify is logged and never fails the action that caused it.
 */

/** @typedef {{ type: string, toEmployees?: (string | null | undefined)[], toUsers?: (string | null | undefined)[], params?: Record<string, string> }} NotifyEvent */

/** @type {(e: NotifyEvent) => Promise<void>} */
let impl = async () => {};

/** @param {(e: NotifyEvent) => Promise<void>} fn */
export const setNotifier = (fn) => {
  impl = fn;
};

/** @param {NotifyEvent} event */
export async function notify(event) {
  try {
    await impl(event);
  } catch {
    /* logged by the notifier; never break the caller */
  }
}
