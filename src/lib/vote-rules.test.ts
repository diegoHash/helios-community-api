import { describe, expect, it } from 'vitest';
import { effectiveWeight, mayVote } from './vote-rules.js';

describe('reglas de voto', () => {
  const base = { status: 'OPEN', startsAt: new Date('2026-01-01'), endsAt: new Date('2026-12-31'), now: new Date('2026-06-01'), propertyOwnerId: 'owner-1', userId: 'owner-1', alreadyVoted: false };
  it('permite un inmueble propio dentro de la ventana', () => expect(mayVote(base)).toBe(true));
  it('bloquea BOLA sobre inmueble ajeno', () => expect(mayVote({ ...base, propertyOwnerId: 'owner-2' })).toBe(false));
  it('bloquea el segundo voto del inmueble', () => expect(mayVote({ ...base, alreadyVoted: true })).toBe(false));
  it('aplica voto unitario o alícuota', () => { expect(effectiveWeight('UNINOMINAL', 0.125)).toBe(1); expect(effectiveWeight('OWNERSHIP_SHARE', 0.125)).toBe(0.125); });
});
