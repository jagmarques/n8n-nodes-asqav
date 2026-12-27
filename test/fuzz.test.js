'use strict';

const test = require('node:test');
const assert = require('node:assert');

const { AGENT, RECEIPT, TEXT_RECEIPT, DEFAULT_RECEIPT, run, fuzz } = require('./fuzz.js');

const answer = (body, status = 200) => ({ status, body: JSON.stringify(body) });
const brokenRule = (changes, continueOnFail = true) =>
	run({
		continueOnFail,
		items: [
			{
				json: { a: 1 },
				binary: true,
				actionType: 'api:call',
				context: { a: 1 },
				options: {},
				agent: answer(AGENT),
				receipt: answer(RECEIPT),
				...changes,
			},
		],
	});

for (const context of [undefined, null, '', '  ', '{}', '{"a":1}', { a: 1 }]) {
	test(`signs with the context ${JSON.stringify(context)}`, async () => {
		assert.strictEqual(await brokenRule({ context }, false), null);
	});
}

const RECEIPTS = { default: DEFAULT_RECEIPT, envelope: RECEIPT, text: TEXT_RECEIPT };
for (const [form, receipt] of Object.entries(RECEIPTS)) {
	for (const options of [{}, { complianceMode: true }]) {
		test(`signs the ${form} receipt with the options ${JSON.stringify(options)}`, async () => {
			assert.strictEqual(await brokenRule({ receipt: answer(receipt), options }, false), null);
		});
	}
}

for (const part of ['alg', 'kid', 'sig']) {
	for (const value of [undefined, null, true, 0, '', ' ', ['x'], {}]) {
		test(`refuses a signature with ${part} ${JSON.stringify(value)}`, async () => {
			const signature = { ...RECEIPT.signature, [part]: value };
			assert.strictEqual(await brokenRule({ receipt: answer({ ...RECEIPT, signature }) }), null);
		});
	}
}

for (const changes of [{ context: '[1]' }, { receipt: answer({ ...RECEIPT, signature: {} }) }]) {
	test(`stops at the item for ${Object.keys(changes)[0]}`, async () => {
		assert.strictEqual(await brokenRule(changes, false), null);
	});
}

for (const member of ['signature_id', 'signature']) {
	for (const value of [null, true, 0, '', ' ', ['sig-1'], {}]) {
		test(`refuses a receipt with ${member} ${JSON.stringify(value)}`, async () => {
			assert.strictEqual(await brokenRule({ receipt: answer({ ...RECEIPT, [member]: value }) }), null);
		});
	}
}

for (const context of ['null', '[1]', '5', '"x"', 'true', [1], 5, true]) {
	test(`refuses the context ${JSON.stringify(context)}`, async () => {
		assert.strictEqual(await brokenRule({ context }), null);
	});
}

for (const continueOnFail of [true, false]) {
	for (const body of [{ error: '' }, { detail: [] }]) {
		test(`gives an error text for ${JSON.stringify(body)}, continue on fail ${continueOnFail}`, async () => {
			assert.strictEqual(await brokenRule({ receipt: answer(body, 403) }, continueOnFail), null);
		});
	}
}

test('fuzz', async () => {
	const { executions, findings } = await fuzz({ runs: 3000 });
	assert.strictEqual(executions, 3000);
	assert.deepStrictEqual(findings, {});
});
