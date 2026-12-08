import crypto from 'node:crypto';

/** Amp's client message ID format. Kept apart from the socket so account-free code (the fixture journal) can use it. */
const B62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export function messageId() {
  const bytes = crypto.randomBytes(22);
  return 'M-' + Array.from(bytes, (b) => B62[b % 62]).join('');
}
