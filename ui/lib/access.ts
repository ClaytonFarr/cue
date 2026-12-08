/** Terminal per-page access boundary. Reload must obtain fresh authorization before showing anything again. */
let version = 0;
let refusal = '';
/**
 * connection: the helper lost its Amp account session and restarts itself; signin: Amp did not confirm this browser's
 * owner; signedout: this computer is not signed in to Amp yet (a first run, or after `amp logout`).
 */
export type AccessKind = 'connection' | 'signin' | 'signedout';
let kind: AccessKind = 'signin';
export const accessKind = () => kind;
let scope: string | null = null;
const listeners = new Set<(message: string, scope: string | null) => void>();
export const accessVersion = () => version;
export const accessError = () => refusal;
export const accessScope = () => refusal ? null : scope;
export function onAccessRefused(listener: (message: string, scope: string | null) => void) {
  listeners.add(listener);
  if (refusal) listener(refusal, scope);
  return () => { listeners.delete(listener); };
}
export function refuseAccess(message = 'Access could not be verified. Protected work was removed.', why: AccessKind = 'signin') {
  if (refusal) return;
  refusal = message;
  kind = why;
  version++;
  for (const listener of listeners) listener(message, scope);
}
export function acceptScope(next: string) {
  if (refusal) return;
  let identity: unknown;
  try { identity = JSON.parse(next); } catch { /* Invalid scope must not authorize recovery. */ }
  if (!Array.isArray(identity) || identity.length !== 4 || identity[1] !== 'personal' || !identity.every(value => typeof value === 'string' && value.length > 0)) {
    refuseAccess('Verified personal recovery scope is unavailable. Protected work was removed.');
    return;
  }
  if (scope !== null && next !== scope) {
    refuseAccess('The authenticated owner or helper changed. Protected work was removed.');
    return;
  }
  scope = next;
}
