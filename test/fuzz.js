'use strict';

// By hand, after the build: node test/fuzz.js --seconds 600 --seed 1

const net = require('node:net');
const path = require('node:path');

const { NodeOperationError } = require('n8n-workflow');
const { Asqav } = require(path.resolve(__dirname, '../dist/nodes/Asqav/Asqav.node.js'));

const DEFAULT_RECEIPT = require('./default-receipt.json');

const API_KEY = 'sk_test_fuzz';
const AGENT = {
	agent_id: 'agent-1',
	name: 'n8n',
	public_key: 'k',
	key_id: 'k',
	algorithm: 'ml-dsa-65',
	capabilities: [],
	created_at: 0,
};
const TEXT_RECEIPT = {
	policy_decision: 'permit',
	signature: 'c2ln',
	signature_id: 'sig-1',
	action_id: 'act-1',
	timestamp: 0,
	verification_url: 'https://example.invalid/sig-1',
};
const RECEIPT = {
	...TEXT_RECEIPT,
	signature: { alg: 'ML-DSA-65', kid: 'issuer-1', sig: 'c2ln' },
	payload: { type: 'protectmcp:decision' },
	anchors: [],
};
const ODD = [null, true, 0, '', ' ', 'x', [], ['sig-1'], {}, { toString: null }];
const BODIES = ['', '{', 'null', '[]', '5', '"x"', '{}', '<html></html>', '{"error":""}', '{"detail":[]}'];
const STATUSES = [200, 201, 204, 400, 401, 403, 404, 429, 500, 503];
const CONTEXTS = [
	undefined, null, '', '  ', '{}', '{"a":1}', { a: 1 }, {}, 'null', '[1]', '5', '"x"', 'true', '{', [1], 5, true,
	'{"__proto__":{"a":1}}', '{"a":"\\ud800"}',
];
const ACTIONS = ['api:call', 'tool:invoke', '', ' ', '\ud800', 'x'.repeat(5000), '__proto__'];

function rng(seed) {
	let a = seed >>> 0;
	const next = () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
	const int = (n) => Math.floor(next() * n);
	return { next, int, pick: (list) => list[int(list.length)] };
}

function randomAnswer(r, good) {
	const kind = r.next();
	if (kind < 0.5) return { status: 200, body: JSON.stringify(good) };
	if (kind < 0.8) {
		const member = r.pick(Object.keys(good));
		if (member === 'signature' && typeof good.signature === 'object' && r.next() < 0.5) {
			const signature = { ...good.signature, [r.pick(['alg', 'kid', 'sig'])]: r.pick(ODD) };
			return { status: 200, body: JSON.stringify({ ...good, signature }) };
		}
		return { status: 200, body: JSON.stringify({ ...good, [member]: r.pick(ODD) }) };
	}
	if (kind < 0.9) return { refused: true };
	return { status: r.pick(STATUSES), body: r.pick(BODIES) };
}

function make(r) {
	return {
		continueOnFail: r.next() < 0.7,
		items: Array.from({ length: r.int(4) }, (_, i) => ({
			json: r.pick([{}, { a: i }, { nested: { b: [i] } }]),
			binary: r.next() < 0.3,
			actionType: r.pick(ACTIONS),
			context: r.pick(CONTEXTS),
			options: r.pick([{}, { agentName: 'a' }, { riskClass: 'high' }, { receiptType: 'protectmcp:decision' }, { complianceMode: true }]),
			agent: randomAnswer(r, AGENT),
			receipt: randomAnswer(r, r.pick([RECEIPT, TEXT_RECEIPT])),
		})),
	};
}

function respond({ refused, status, body }) {
	if (refused) throw new TypeError('fetch failed');
	return new Response(status === 204 ? null : body, { status });
}

const isText = (value) => typeof value === 'string' && value.trim() !== '';

function isSignature(value) {
	if (typeof value !== 'object' || value === null) return isText(value);
	return isText(value.alg) && isText(value.kid) && isText(value.sig);
}

function parsed({ refused, status, body }) {
	if (refused || status < 200 || status > 299 || status === 204) return undefined;
	try {
		return JSON.parse(body);
	} catch {
		return undefined;
	}
}

function contextIsUsable(context) {
	if (context === undefined || context === null) return true;
	let value = context;
	if (typeof context === 'string') {
		if (context.trim() === '') return true;
		try {
			value = JSON.parse(context);
		} catch {
			return false;
		}
	}
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function mustSign({ actionType, context, agent, receipt }) {
	const good = (answer, ...bodies) =>
		answer.status === 200 && bodies.some((body) => answer.body === JSON.stringify(body));
	const plain = actionType === 'api:call' && !String(context).includes('ud800');
	return plain && contextIsUsable(context) && good(agent, AGENT) && good(receipt, RECEIPT, TEXT_RECEIPT, DEFAULT_RECEIPT);
}

function brokenItem(input, out, index, binary) {
	const { asqavReceipt, error, ...rest } = out.json;
	if (JSON.stringify(rest) !== JSON.stringify(input.json)) return 'the data of the item changed';
	if (out.pairedItem?.item !== index) return 'the item is paired with another one';
	if ('error' in out.json) {
		if (mustSign(input)) return 'refused although everything is in order';
		if ('asqavReceipt' in out.json) return 'a failed item carries a receipt';
		if (!isText(error)) return 'a failed item without an error text';
		return error.includes(API_KEY) ? 'the error text holds the API key' : null;
	}
	if (out.binary !== binary) return 'the binary data of the item was lost';
	const answer = parsed(input.receipt);
	if (!isText(asqavReceipt?.signatureId)) return 'a receipt without a signature id';
	if (!isSignature(asqavReceipt.signature)) return 'a receipt without a signature';
	if (asqavReceipt.signatureId !== answer?.signature_id) return 'a receipt the server did not send';
	if (JSON.stringify(asqavReceipt.signature) !== JSON.stringify(answer.signature)) return 'the signature changed';
	return contextIsUsable(input.context) ? null : 'signed although the context is no object';
}

async function run({ continueOnFail, items }) {
	let current = 0;
	const binaries = items.map((item) => (item.binary ? { data: {} } : undefined));
	const context = {
		getInputData: () => items.map(({ json }, i) => (binaries[i] ? { json, binary: binaries[i] } : { json })),
		getCredentials: async () => ({ apiKey: API_KEY }),
		getNodeParameter(name, index, fallback) {
			current = index;
			return items[index][name] === undefined ? fallback : items[index][name];
		},
		continueOnFail: () => continueOnFail,
		getNode: () => ({ name: 'Asqav: Sign Action', type: 'asqav' }),
	};
	const real = { fetch: global.fetch, setTimeout: global.setTimeout, connect: net.Socket.prototype.connect };
	net.Socket.prototype.connect = () => {
		throw new Error('network forbidden');
	};
	global.setTimeout = (fn, _ms, ...args) => real.setTimeout(fn, 0, ...args);
	global.fetch = async (url) => respond(String(url).endsWith('/sign') ? items[current].receipt : items[current].agent);
	let out;
	try {
		[out] = await new Asqav().execute.call(context);
	} catch (error) {
		if (continueOnFail) return 'the node threw although it continues on fail';
		if (!(error instanceof NodeOperationError)) return `raw ${error?.name} instead of a node error`;
		if (error.context.itemIndex !== current) return 'the node error names another item';
		if (mustSign(items[current])) return 'refused although everything is in order';
		return isText(error.message) ? null : 'a node error without a text';
	} finally {
		global.fetch = real.fetch;
		global.setTimeout = real.setTimeout;
		net.Socket.prototype.connect = real.connect;
	}
	if (out.length !== items.length) return 'the number of items changed';
	return out.map((item, i) => brokenItem(items[i], item, i, binaries[i])).find(Boolean) ?? null;
}

async function fuzz({ seconds = Infinity, runs = Infinity, seed = 1224 } = {}) {
	const r = rng(seed);
	const end = Date.now() + seconds * 1000;
	const findings = {};
	let executions = 0;
	while (executions < runs && Date.now() < end) {
		const input = make(r);
		const broken = await run(input);
		executions += 1;
		if (!broken) continue;
		findings[broken] ??= { count: 0, input };
		findings[broken].count += 1;
		if (JSON.stringify(input).length < JSON.stringify(findings[broken].input).length) findings[broken].input = input;
	}
	return { seed, executions, findings };
}

async function main(argv) {
	const option = (name, value) => Number(argv.includes(name) ? argv[argv.indexOf(name) + 1] : value);
	const result = await fuzz({ seconds: option('--seconds', 30), seed: option('--seed', 1224) });
	console.log(JSON.stringify(result, null, 1));
	process.exitCode = Object.keys(result.findings).length > 0 ? 1 : 0;
}

module.exports = { AGENT, RECEIPT, TEXT_RECEIPT, DEFAULT_RECEIPT, run, fuzz };

if (require.main === module) main(process.argv.slice(2));
