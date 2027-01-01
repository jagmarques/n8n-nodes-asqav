type DecisionReceipt = {
	policyDecision?: unknown;
	decision?: unknown;
	payload?: unknown;
};

const AFFIRMATIVE = new Set(['permit', 'allow']);
const PASSIVE = new Set(['observation']);

function rawDecisionValues(receipt: DecisionReceipt): unknown[] {
	const values: unknown[] = [receipt.policyDecision, receipt.decision];
	const payload = receipt.payload;
	if (typeof payload === 'object' && payload !== null) {
		const record = payload as Record<string, unknown>;
		values.push(record.policy_decision, record.decision);
	}
	return values.filter((value) => value !== undefined && value !== null);
}

function stringTokens(values: unknown[]): string[] {
	return values
		.filter((value): value is string => typeof value === 'string')
		.map((value) => value.trim().toLowerCase())
		.filter((value) => value !== '');
}

// Any refusal or unknown token fails closed; a permit needs one affirmative field
export function permitsAction(receipt: DecisionReceipt): boolean {
	const values = rawDecisionValues(receipt);
	const tokens = stringTokens(values);
	if (tokens.length === 0 || tokens.length !== values.length) return false;
	if (!tokens.some((token) => AFFIRMATIVE.has(token))) return false;
	return tokens.every((token) => AFFIRMATIVE.has(token) || PASSIVE.has(token));
}

export function decisionSummary(receipt: DecisionReceipt): string {
	const tokens = stringTokens(rawDecisionValues(receipt));
	return tokens.length > 0 ? tokens.join('/') : 'missing';
}
