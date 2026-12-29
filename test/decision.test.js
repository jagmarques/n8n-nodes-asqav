'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { permitsAction } = require('../nodes/Asqav/decision.ts');

test('NEGCTL requires an affirmative decision and gives policy precedence', () => {
	assert.equal(permitsAction({}), false);
	assert.equal(permitsAction({ policyDecision: 'deny', decision: 'allow' }), false);
	assert.equal(permitsAction({ policyDecision: 'none' }), false);
	assert.equal(permitsAction({ policyDecision: 'rate_limit' }), false);
	assert.equal(permitsAction({ policyDecision: 'permit', decision: 'observation' }), true);
	assert.equal(permitsAction({ decision: 'allow' }), true);
});
