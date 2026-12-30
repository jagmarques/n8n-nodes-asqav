export function permitsAction(receipt: { policyDecision?: string | null; decision?: string | null }): boolean {
	const decision = receipt.policyDecision ?? receipt.decision;
	return decision === 'permit' || decision === 'allow';
}
