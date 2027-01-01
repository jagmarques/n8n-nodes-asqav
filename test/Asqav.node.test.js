'use strict';

const test = require('node:test');
const assert = require('node:assert');
const Module = require('node:module');
const path = require('node:path');

const PKG_ROOT = path.resolve(__dirname, '..');

// --- Mock @asqav/sdk before the node is required ---
const initCalls = [];
const clientCalls = [];
const agentCreateCalls = [];
const signCalls = [];
const mockBehavior = { signImpl: null };
let lastInitApiKey;

function resetMock() {
	initCalls.length = 0;
	clientCalls.length = 0;
	agentCreateCalls.length = 0;
	signCalls.length = 0;
	mockBehavior.signImpl = null;
	lastInitApiKey = undefined;
}

function makeAgent(apiKey, opts) {
	agentCreateCalls.push({ apiKey, name: opts.name });
	return {
		name: opts.name,
		async sign(signOptions) {
			signCalls.push(signOptions);
			if (mockBehavior.signImpl) {
				return mockBehavior.signImpl(signOptions, apiKey);
			}
			return {
				signature: 'base64-sig',
				signatureId: `sig_${signCalls.length}`,
				actionId: `act_${signCalls.length}`,
				timestamp: '2026-05-29T00:00:00Z',
				verificationUrl: `https://api.asqav.com/api/v1/verify/sig_${signCalls.length}`,
				chainHash: 'deadbeef',
				policyDecision: 'permit',
			};
		},
	};
}

function installSdkMock() {
	const sdkPath = require.resolve('@asqav/sdk', { paths: [PKG_ROOT] });
	class FakeAsqavClient {
		constructor(opts) {
			this.opts = opts;
			clientCalls.push(opts);
		}
		async createAgent(opts) {
			return makeAgent(this.opts && this.opts.apiKey, opts);
		}
	}
	const fakeExports = {
		AsqavClient: FakeAsqavClient,
		init(opts) {
			initCalls.push(opts);
			lastInitApiKey = opts && opts.apiKey;
		},
		Agent: {
			async create(opts) {
				await Promise.resolve();
				return makeAgent(lastInitApiKey, opts);
			},
		},
	};
	const cached = new Module(sdkPath, module);
	cached.filename = sdkPath;
	cached.loaded = true;
	cached.exports = fakeExports;
	require.cache[sdkPath] = cached;
}

function makeNode() {
	installSdkMock();
	const { Asqav } = require(path.join(PKG_ROOT, 'dist/nodes/Asqav/Asqav.node.js'));
	return new Asqav();
}

// --- Minimal IExecuteFunctions harness ---
function makeContext({ items, params, credentials, continueOnFail }) {
	return {
		getInputData() {
			return items;
		},
		async getCredentials(name) {
			assert.strictEqual(name, 'asqavApi');
			return credentials;
		},
		getNodeParameter(name, itemIndex, fallback) {
			const perItem = params[itemIndex] || {};
			if (name in perItem) return perItem[name];
			return fallback;
		},
		continueOnFail() {
			return continueOnFail;
		},
		getNode() {
			return { name: 'Asqav: Sign Action' };
		},
	};
}

test('signs two input items and attaches the mocked receipt to each', async () => {
	resetMock();

	const items = [{ json: { a: 1 } }, { json: { b: 2 } }];
	const ctx = makeContext({
		items,
		credentials: { apiKey: 'sk_test_123' },
		continueOnFail: false,
		params: [
			{ actionType: 'api:call', context: { model: 'gpt-4' }, options: { agentName: 'n8n' } },
			{ actionType: 'tool:invoke', context: {}, options: {} },
		],
	});

	const node = makeNode();
	const result = await node.execute.call(ctx);

	assert.strictEqual(result.length, 1);
	const out = result[0];
	assert.strictEqual(out.length, 2);

	// Per-execution client with the credential key; no module-global init
	assert.strictEqual(clientCalls.length, 1);
	assert.deepStrictEqual(clientCalls[0], { apiKey: 'sk_test_123' });
	assert.strictEqual(initCalls.length, 0);
	// Both items default to agent "n8n", so Agent.create runs once per execution
	assert.strictEqual(agentCreateCalls.length, 1);
	assert.deepStrictEqual(agentCreateCalls[0], { apiKey: 'sk_test_123', name: 'n8n' });

	// Each output item carries the mocked signatureId and preserves original json
	assert.strictEqual(out[0].json.a, 1);
	assert.strictEqual(out[0].json.asqavReceipt.signatureId, 'sig_1');
	assert.strictEqual(out[0].json.asqavReceipt.verificationUrl.includes('sig_1'), true);

	assert.strictEqual(out[1].json.b, 2);
	assert.strictEqual(out[1].json.asqavReceipt.signatureId, 'sig_2');

	// sign() received the right actionType/context per item
	assert.strictEqual(signCalls[0].actionType, 'api:call');
	assert.deepStrictEqual(signCalls[0].context, { model: 'gpt-4' });
	assert.strictEqual(signCalls[1].actionType, 'tool:invoke');

	assert.deepStrictEqual(out[0].pairedItem, { item: 0 });
	assert.deepStrictEqual(out[1].pairedItem, { item: 1 });
});

test('parses a JSON string context value', async () => {
	resetMock();
	const ctx = makeContext({
		items: [{ json: {} }],
		credentials: { apiKey: 'sk' },
		continueOnFail: false,
		params: [{ actionType: 'api:call', context: '{"k":"v"}', options: {} }],
	});
	const node = makeNode();
	const result = await node.execute.call(ctx);
	assert.strictEqual(result[0][0].json.asqavReceipt.signatureId, 'sig_1');
	assert.deepStrictEqual(signCalls[0].context, { k: 'v' });
});

test('continueOnFail passes failing item through with an error field', async () => {
	resetMock();

	let call = 0;
	mockBehavior.signImpl = async () => {
		call += 1;
		if (call === 1) {
			throw new Error('boom from sign');
		}
		return {
			signatureId: `sig_${call}`,
			verificationUrl: 'u',
			actionId: 'a',
			signature: 's',
			timestamp: 't',
			policyDecision: 'permit',
		};
	};

	const items = [{ json: { a: 1 } }, { json: { b: 2 } }];
	const ctx = makeContext({
		items,
		credentials: { apiKey: 'sk' },
		continueOnFail: true,
		params: [
			{ actionType: 'api:call', context: {}, options: {} },
			{ actionType: 'api:call', context: {}, options: {} },
		],
	});

	const node = makeNode();
	const result = await node.execute.call(ctx);
	const out = result[0];

	assert.strictEqual(out.length, 2);
	// First item failed -> error field, original json preserved, no receipt
	assert.strictEqual(out[0].json.a, 1);
	assert.strictEqual(out[0].json.error, 'boom from sign');
	assert.strictEqual(out[0].json.asqavReceipt, undefined);
	assert.strictEqual(out[1].json.asqavReceipt.signatureId, 'sig_2');
});

test('deny receipt fails only that item; permit and allow pass', async () => {
	resetMock();

	let call = 0;
	mockBehavior.signImpl = async () => {
		call += 1;
		if (call === 1) {
			return {
				signatureId: 'sig_deny',
				verificationUrl: 'u',
				actionId: 'a',
				signature: 's',
				timestamp: 't',
				policyDecision: 'deny',
			};
		}
		if (call === 2) {
			return {
				signatureId: 'sig_allow',
				verificationUrl: 'u',
				actionId: 'a',
				signature: 's',
				timestamp: 't',
				decision: 'allow',
			};
		}
		return {
			signatureId: 'sig_permit',
			verificationUrl: 'u',
			actionId: 'a',
			signature: 's',
			timestamp: 't',
			policyDecision: 'permit',
		};
	};

	const ctx = makeContext({
		items: [{ json: { a: 1 } }, { json: { b: 2 } }, { json: { c: 3 } }],
		credentials: { apiKey: 'sk' },
		continueOnFail: true,
		params: [
			{ actionType: 'api:call', context: {}, options: {} },
			{ actionType: 'api:call', context: {}, options: {} },
			{ actionType: 'api:call', context: {}, options: {} },
		],
	});

	const node = makeNode();
	const result = await node.execute.call(ctx);
	const out = result[0];

	assert.strictEqual(out.length, 3);
	assert.strictEqual(out[0].json.a, 1);
	assert.match(out[0].json.error, /policy decision blocked.*deny/);
	assert.strictEqual(out[0].json.asqavReceipt, undefined);
	assert.strictEqual(out[1].json.asqavReceipt.signatureId, 'sig_allow');
	assert.strictEqual(out[2].json.asqavReceipt.signatureId, 'sig_permit');
});

test('deny receipt throws when continueOnFail is false', async () => {
	resetMock();
	mockBehavior.signImpl = async () => ({
		signatureId: 'sig_deny',
		verificationUrl: 'u',
		actionId: 'a',
		signature: 's',
		timestamp: 't',
		policyDecision: 'deny',
	});

	const ctx = makeContext({
		items: [{ json: { a: 1 } }],
		credentials: { apiKey: 'sk' },
		continueOnFail: false,
		params: [{ actionType: 'api:call', context: {}, options: {} }],
	});

	const node = makeNode();
	await assert.rejects(node.execute.call(ctx), /policy decision blocked.*deny/);
});

test('concurrent executions with different keys sign under their own credential', async () => {
	resetMock();

	const gates = {};
	for (const apiKey of ['sk_alpha', 'sk_beta']) {
		let release;
		const promise = new Promise((resolve) => {
			release = resolve;
		});
		gates[apiKey] = { promise, release };
	}
	mockBehavior.signImpl = async (_signOptions, apiKey) => {
		await gates[apiKey].promise;
		return { signatureId: `sig_${apiKey}`, signature: 's', policyDecision: 'permit' };
	};

	const start = (apiKey) =>
		makeNode().execute.call(
			makeContext({
				items: [{ json: { key: apiKey } }],
				credentials: { apiKey },
				continueOnFail: false,
				params: [{ actionType: 'api:call', context: {}, options: {} }],
			}),
		);

	const alpha = start('sk_alpha');
	const beta = start('sk_beta');
	gates.sk_alpha.release();
	gates.sk_beta.release();
	const [[alphaItem]] = await alpha;
	const [[betaItem]] = await beta;

	assert.strictEqual(alphaItem.json.asqavReceipt.signatureId, 'sig_sk_alpha');
	assert.strictEqual(betaItem.json.asqavReceipt.signatureId, 'sig_sk_beta');
	assert.deepStrictEqual(clientCalls, [{ apiKey: 'sk_alpha' }, { apiKey: 'sk_beta' }]);
	assert.deepStrictEqual(agentCreateCalls, [
		{ apiKey: 'sk_alpha', name: 'n8n' },
		{ apiKey: 'sk_beta', name: 'n8n' },
	]);
	assert.strictEqual(initCalls.length, 0);
});

test('agent cache is execution-scoped: reused per key and name, recreated for a different key', async () => {
	resetMock();

	const run = (apiKey, agentNames) =>
		makeNode().execute.call(
			makeContext({
				items: agentNames.map(() => ({ json: {} })),
				credentials: { apiKey },
				continueOnFail: false,
				params: agentNames.map((agentName) => ({
					actionType: 'api:call',
					context: {},
					options: { agentName },
				})),
			}),
		);

	await run('sk_one', ['n8n', 'n8n', 'other']);
	await run('sk_two', ['n8n']);
	await run('sk_one', ['n8n']);

	assert.deepStrictEqual(agentCreateCalls, [
		{ apiKey: 'sk_one', name: 'n8n' },
		{ apiKey: 'sk_one', name: 'other' },
		{ apiKey: 'sk_two', name: 'n8n' },
		{ apiKey: 'sk_one', name: 'n8n' },
	]);
	assert.deepStrictEqual(clientCalls, [
		{ apiKey: 'sk_one' },
		{ apiKey: 'sk_two' },
		{ apiKey: 'sk_one' },
	]);
	assert.strictEqual(initCalls.length, 0);
});

test('NEGCTL an item without a permitting decision is rejected and keeps no receipt', async () => {
	resetMock();
	for (const result of [{}, { policyDecision: 'deny' }, { policyDecision: 'none' }, { policyDecision: 'rate_limit' }]) {
		mockBehavior.signImpl = async () => ({ signatureId: 'sig_1', signature: 's', ...result });
		const ctx = makeContext({
			items: [{ json: { a: 1, asqavReceipt: { signatureId: 'sig_earlier' } } }],
			credentials: { apiKey: 'sk' },
			continueOnFail: true,
			params: [{ actionType: 'api:call', context: {}, options: {} }],
		});
		const [[item]] = await makeNode().execute.call(ctx);
		assert.match(item.json.error, /policy decision blocked/);
		assert.ok(item.json.error.endsWith(result.policyDecision ?? 'missing'));
		assert.deepStrictEqual(Object.keys(item.json), ['a', 'error']);
	}
});

test('NEGCTL a deny policyDecision overrides an allow decision', async () => {
	resetMock();
	mockBehavior.signImpl = async () => ({
		signatureId: 'sig_1',
		signature: 's',
		policyDecision: 'deny',
		decision: 'allow',
	});
	const ctx = makeContext({
		items: [{ json: {} }],
		credentials: { apiKey: 'sk' },
		continueOnFail: false,
		params: [{ actionType: 'api:call', context: {}, options: {} }],
	});
	await assert.rejects(makeNode().execute.call(ctx), /policy decision blocked.*deny/);
});

test('NEGCTL a deny decision or payload blocks even beside a permit policyDecision', async () => {
	resetMock();
	for (const result of [
		{ policyDecision: 'permit', decision: 'deny' },
		{ policyDecision: 'permit', decision: 'rate_limit' },
		{ policyDecision: 'permit', payload: { decision: 'deny' } },
	]) {
		mockBehavior.signImpl = async () => ({ signatureId: 'sig_1', signature: 's', ...result });
		const ctx = makeContext({
			items: [{ json: { a: 1, asqavReceipt: { signatureId: 'sig_earlier' } } }],
			credentials: { apiKey: 'sk' },
			continueOnFail: true,
			params: [{ actionType: 'api:call', context: {}, options: {} }],
		});
		const [[item]] = await makeNode().execute.call(ctx);
		assert.match(item.json.error, /policy decision blocked.*(deny|rate_limit)/);
		assert.deepStrictEqual(Object.keys(item.json), ['a', 'error']);
	}

	mockBehavior.signImpl = async () => ({
		signatureId: 'sig_1',
		signature: 's',
		policyDecision: 'permit',
		decision: 'deny',
	});
	const ctx = makeContext({
		items: [{ json: { a: 1 } }],
		credentials: { apiKey: 'sk' },
		continueOnFail: false,
		params: [{ actionType: 'api:call', context: {}, options: {} }],
	});
	await assert.rejects(makeNode().execute.call(ctx), /policy decision blocked.*permit\/deny/);
});

test('NEGCTL a missing API key fails without using the environment key', async () => {
	resetMock();
	const previous = process.env.ASQAV_API_KEY;
	process.env.ASQAV_API_KEY = 'sk_env_fallback';
	try {
		for (const credentials of [{ apiKey: '' }, { apiKey: '  ' }, {}, { apiKey: null }, { apiKey: 123 }]) {
			const ctx = makeContext({
				items: [{ json: {} }],
				credentials,
				continueOnFail: true,
				params: [{ actionType: 'api:call', context: {}, options: {} }],
			});
			await assert.rejects(
				makeNode().execute.call(ctx),
				(error) => /missing an API key/.test(error.message) && !error.message.includes('sk_env_fallback'),
			);
		}
	} finally {
		if (previous === undefined) delete process.env.ASQAV_API_KEY;
		else process.env.ASQAV_API_KEY = previous;
	}
	assert.strictEqual(clientCalls.length, 0);
	assert.strictEqual(initCalls.length, 0);
	assert.strictEqual(agentCreateCalls.length, 0);
});

test('names the missing signature when the answer has none', async () => {
	resetMock();
	for (const signature of [null, {}, { alg: 'ML-DSA-65', kid: 'issuer-1' }]) {
		mockBehavior.signImpl = async () => ({ signatureId: 'sig_1', signature, policyDecision: 'permit' });
		const ctx = makeContext({
			items: [{ json: {} }],
			credentials: { apiKey: 'sk' },
			continueOnFail: true,
			params: [{ actionType: 'api:call', context: {}, options: {} }],
		});
		const [[item]] = await makeNode().execute.call(ctx);
		assert.strictEqual(item.json.error, 'Asqav answered without a signature');
	}
});
