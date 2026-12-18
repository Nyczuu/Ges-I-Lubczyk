import type { Ticket } from '../types.ts';

/** Not stopped and no PR yet. */
export function isActive(t: Ticket): boolean {
  return t.status !== 'stopped' && !t.pr;
}

/** Active, past the gate and not waiting on another ticket. */
export function inImplementation(t: Ticket): boolean {
  return isActive(t) && t.gate === 'approved' && t.status !== 'held';
}
