/**
 * A conflicting claim is safe to retire only when its owner is known and differs
 * from the pending setup being monitored. Null is deliberately treated as unknown.
 */
export function isClaimOwnedByAnotherSetup(ownerId: string | null, setupId: string): boolean {
  return ownerId !== null && ownerId !== setupId;
}
