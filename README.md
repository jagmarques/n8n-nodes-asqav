# n8n-nodes-asqav

Gate a workflow action on an Asqav policy decision, and prove what it tried. This is an n8n community node that signs each workflow action with Asqav, stops the workflow when the policy decision is not a permit, and attaches a verifiable record to the item. The node is a gate, not the acting step: place it in the workflow immediately before the node that performs the governed action.

Asqav governs the agents you wire through it. An agent that never routes through the governed path produces no receipt and is not detected.

Asqav is an AI agent governance service. It checks the action against your policies and signs the outcome server-side with post-quantum ML-DSA cryptography. A permitted action returns a receipt you can verify independently. A denied action gets a deny outcome from Asqav and leaves a forensic record of the attempt, never a permissive receipt. This node wraps the Asqav TypeScript SDK (`@asqav/sdk`).

This node is built and maintained by the Asqav team.

[n8n](https://n8n.io/) is a [fair-code licensed](https://docs.n8n.io/reference/license/) workflow automation platform.

[Installation](#installation)
[Operations](#operations)
[Credentials](#credentials)
[Compatibility](#compatibility)
[Usage](#usage)
[Resources](#resources)

## Installation

Published to npm as `n8n-nodes-asqav`, with SLSA provenance attestations from the GitHub Actions
publish workflow. Follow the [installation guide](https://docs.n8n.io/integrations/community-nodes/installation/)
in the n8n community nodes documentation and install by the npm package name:

```
n8n-nodes-asqav
```

The node runs on self-hosted n8n. To build from source instead:

```
git clone https://github.com/jagmarques/n8n-nodes-asqav.git
cd n8n-nodes-asqav
npm install
npm run build
```

## Operations

The node exposes a single operation, "Asqav: Sign Action". For every input item it:

1. Reads the configured action type and optional context.
2. Creates an Asqav agent and calls `agent.sign(...)`.
3. Stops the item with an error when the response does not carry a permit decision.
4. Appends the full signature response to `item.json.asqavReceipt`.

The receipt object includes `signatureId`, `actionId`, `signature`, `verificationUrl`, `chainHash`, and `timestamp`.

### Parameters

- Action Type: a required string holding the namespaced action identifier, for example `api:call`.
- Context: an optional JSON object bound into the signed receipt. Sent verbatim.
- Options, an optional collection:
  - Agent Name, default `n8n`
  - Receipt Type, an IETF Compliance Receipts namespace
  - Risk Class: `low`, `medium`, `high`, or `unknown`
  - Compliance Mode, a boolean

The node honours "Continue On Fail". When enabled, a failing or denied item passes through without an `asqavReceipt` and with an `error` field instead of stopping the workflow. Keep this option disabled when the node must stop a denied action.

### Workflow placement

The node does not perform or cancel the governed action itself. Place it immediately before the node that acts (for example an HTTP Request or database node). With "Continue On Fail" disabled, a denied item throws and downstream nodes do not run, so the action is gated. With it enabled, downstream nodes still run for that item.

## Credentials

Create an Asqav API key at [asqav.com](https://asqav.com) and add an "Asqav API" credential with that key. The credential test issues `GET https://api.asqav.com/api/v1/policies` with the `X-API-Key` header to confirm the key is valid.

## Compatibility

Built and tested against `n8n-workflow` 2.x and the `@n8n/node-cli` build tooling. Requires Node.js 20 or later (the runtime n8n ships with).

## Usage

Signing happens at execution time. n8n community nodes have no install or load hook, so a receipt is produced each time the node runs, once per input item.

An example template is included at [`workflows/sign-action-example.json`](workflows/sign-action-example.json). It wires:

```
Manual Trigger -> Action (Set) -> Asqav: Sign Action -> NoOp
```

Import it from the n8n canvas (Import from File), attach an Asqav API credential, and run. Each permitted item leaving the Asqav node carries `asqavReceipt`. The Set node builds sample item data; to gate a real action, place Asqav: Sign Action before the node that performs it.

## Resources

- [n8n community nodes documentation](https://docs.n8n.io/integrations/#community-nodes)
- [n8n-nodes-asqav on npm](https://www.npmjs.com/package/n8n-nodes-asqav)
- [Asqav](https://asqav.com)
- [@asqav/sdk on npm](https://www.npmjs.com/package/@asqav/sdk)
