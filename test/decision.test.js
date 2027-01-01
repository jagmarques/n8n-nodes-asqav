'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { permitsAction } = require('../dist/nodes/Asqav/decision.js');

test('requires an affirmative decision and rejects any refusal field', () => {
	assert.equal(permitsAction({}), false);
	assert.equal(permitsAction({ policyDecision: 'deny', decision: 'allow' }), false);
	assert.equal(permitsAction({ policyDecision: 'none' }), false);
	assert.equal(permitsAction({ policyDecision: 'rate_limit' }), false);
	assert.equal(permitsAction({ policyDecision: 'permit', decision: 'observation' }), true);
	assert.equal(permitsAction({ decision: 'allow' }), true);
	assert.equal(permitsAction({ policyDecision: 'permit', decision: 'deny' }), false);
	assert.equal(permitsAction({ policyDecision: 'permit', decision: 'rate_limit' }), false);
	assert.equal(permitsAction({ policyDecision: 'permit', decision: 'none' }), false);
	assert.equal(permitsAction({ policyDecision: 'permit', decision: 'unexpected' }), false);
	assert.equal(permitsAction({ decision: 'observation' }), false);
	assert.equal(permitsAction({ policyDecision: 'permit', payload: { decision: 'deny' } }), false);
	assert.equal(permitsAction({ policyDecision: 'permit', payload: { policy_decision: 'deny' } }), false);
	assert.equal(permitsAction({ policyDecision: 'permit', payload: { decision: 'observation' } }), true);
	assert.equal(permitsAction({ policyDecision: 'permit', decision: true }), false);
	assert.equal(permitsAction({ policyDecision: 'permit', decision: '' }), false);
});
