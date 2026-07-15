export function effectiveWeight(mode: 'UNINOMINAL' | 'OWNERSHIP_SHARE', ownershipShare: number) {
  if (ownershipShare <= 0) throw new Error('La alícuota debe ser positiva');
  return mode === 'OWNERSHIP_SHARE' ? ownershipShare : 1;
}

export function mayVote(input: { status: string; startsAt: Date; endsAt: Date; now: Date; propertyOwnerId: string; userId: string; alreadyVoted: boolean }) {
  return input.status === 'OPEN' && input.now >= input.startsAt && input.now <= input.endsAt && input.propertyOwnerId === input.userId && !input.alreadyVoted;
}
