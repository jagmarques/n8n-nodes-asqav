import type {
	IDataObject,
	IExecuteFunctions,
	INode,
	INodeExecutionData,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';
import { AsqavClient } from '@asqav/sdk';
import { decisionSummary, permitsAction } from './decision';

function hashKey(apiKey: string): string {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < apiKey.length; i++) {
		const ch = apiKey.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
}

const isText = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

const isSignature = (value: unknown): boolean =>
	isText(value) ||
	['alg', 'kid', 'sig'].every((part) => isText((value as Record<string, unknown> | null)?.[part]));

function parseContext(value: unknown, node: INode, itemIndex: number): Record<string, unknown> {
	if (value === undefined || value === null) return {};
	if (typeof value === 'string' && value.trim() === '') return {};
	const context: unknown = typeof value === 'string' ? JSON.parse(value) : value;
	if (typeof context !== 'object' || context === null || Array.isArray(context)) {
		throw new NodeOperationError(node, 'Context must be a JSON object', { itemIndex });
	}
	return context as Record<string, unknown>;
}

function withText(error: unknown): Error {
	if (error instanceof Error && isText(error.message)) return error;
	return new Error('Asqav refused the action without a reason', { cause: error });
}

export class Asqav implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Asqav: Sign Action',
		name: 'asqav',
		icon: { light: 'file:asqav.svg', dark: 'file:asqav.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["actionType"]}}',
		description: 'Sign a workflow action with Asqav and attach a verifiable compliance receipt',
		defaults: {
			name: 'Asqav: Sign Action',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		credentials: [
			{
				name: 'asqavApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Action Type',
				name: 'actionType',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'api:call',
				description:
					'Namespaced action identifier to sign, for example "api:call" or "tool:invoke"',
			},
			{
				displayName: 'Context',
				name: 'context',
				type: 'json',
				default: '{}',
				description:
					'Optional JSON object of action context. Sent verbatim to Asqav and bound into the signed receipt.',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				options: [
					{
						displayName: 'Agent Name',
						name: 'agentName',
						type: 'string',
						default: 'n8n',
						description: 'Name of the signing agent registered with Asqav',
					},
					{
						displayName: 'Receipt Type',
						name: 'receiptType',
						type: 'options',
						default: 'protectmcp:decision',
						description: 'Receipt namespace per the IETF Compliance Receipts profile',
						options: [
							{ name: 'Acknowledgment', value: 'protectmcp:acknowledgment' },
							{ name: 'Decision', value: 'protectmcp:decision' },
							{ name: 'Lifecycle', value: 'protectmcp:lifecycle' },
							{ name: 'Observation', value: 'protectmcp:observation' },
							{ name: 'Restraint', value: 'protectmcp:restraint' },
						],
					},
					{
						displayName: 'Risk Class',
						name: 'riskClass',
						type: 'options',
						default: 'unknown',
						description: 'Risk classification stamped on the receipt',
						options: [
							{ name: 'Unknown', value: 'unknown' },
							{ name: 'Low', value: 'low' },
							{ name: 'Medium', value: 'medium' },
							{ name: 'High', value: 'high' },
						],
					},
					{
						displayName: 'Compliance Mode',
						name: 'complianceMode',
						type: 'boolean',
						default: false,
						description:
							'Whether to emit the receipt under the IETF Compliance Receipts profile (fail-closed anchoring, raised retention)',
					},
				],
			},
		],
	};

	// Signing happens here, on execute. n8n community nodes have no install or
	// load-time hook, so every receipt is produced as the workflow runs
	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		const credentials = await this.getCredentials('asqavApi');
		const apiKey = credentials.apiKey;
		// The SDK falls back to env and file keys on empty input, so require a key
		if (typeof apiKey !== 'string' || apiKey.trim() === '') {
			throw new NodeOperationError(this.getNode(), 'Asqav API credential is missing an API key');
		}

		const keyHash = hashKey(apiKey);
		const client = new AsqavClient({ apiKey });
		const agentCache = new Map<string, ReturnType<typeof client.createAgent>>();

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const actionType = this.getNodeParameter('actionType', itemIndex) as string;
				const context = parseContext(
					this.getNodeParameter('context', itemIndex, {}),
					this.getNode(),
					itemIndex,
				);
				const options = this.getNodeParameter('options', itemIndex, {}) as {
					agentName?: string;
					receiptType?: string;
					riskClass?: string;
					complianceMode?: boolean;
				};

				const agentName = options.agentName ?? 'n8n';
				const cacheKey = `${keyHash}:${agentName}`;
				let agentPromise = agentCache.get(cacheKey);
				if (!agentPromise) {
					agentPromise = client.createAgent({ name: agentName });
					agentPromise.catch(() => agentCache.delete(cacheKey));
					agentCache.set(cacheKey, agentPromise);
				}
				const agent = await agentPromise;

				const signOptions: Parameters<typeof agent.sign>[0] = { actionType, context };
				if (options.receiptType) {
					signOptions.receiptType = options.receiptType as typeof signOptions.receiptType;
				}
				if (options.riskClass) {
					signOptions.riskClass = options.riskClass as typeof signOptions.riskClass;
				}
				if (options.complianceMode) {
					signOptions.complianceMode = options.complianceMode;
				}

				const res = await agent.sign(signOptions);
				if (!isText(res.signatureId) || !isSignature(res.signature)) {
					throw new NodeOperationError(this.getNode(), 'Asqav answered without a signature', {
						itemIndex,
					});
				}

				if (!permitsAction(res)) {
					throw new NodeOperationError(
						this.getNode(),
						`Asqav policy decision blocked this action: ${decisionSummary(res)}`,
						{ itemIndex },
					);
				}

				const newItem: INodeExecutionData = {
					json: { ...items[itemIndex].json, asqavReceipt: res },
					pairedItem: { item: itemIndex },
				};
				if (items[itemIndex].binary !== undefined) {
					newItem.binary = items[itemIndex].binary;
				}
				returnData.push(newItem);
			} catch (caught) {
				const error = withText(caught);
				if (this.continueOnFail()) {
					const json: IDataObject = { ...items[itemIndex].json, error: error.message };
					// A receipt from an earlier node does not cover a failed item
					delete json.asqavReceipt;
					returnData.push({ json, pairedItem: { item: itemIndex } });
					continue;
				}
				throw new NodeOperationError(this.getNode(), error, { itemIndex });
			}
		}

		return [returnData];
	}
}
