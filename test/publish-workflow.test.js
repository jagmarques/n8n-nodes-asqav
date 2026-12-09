'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PKG_ROOT = path.resolve(__dirname, '..');
const SCRIPT = path.join(PKG_ROOT, 'scripts', 'check-tag-version.mjs');
const { version } = require(path.join(PKG_ROOT, 'package.json'));

function publishRunCommands() {
	const workflow = fs.readFileSync(path.join(PKG_ROOT, '.github', 'workflows', 'publish.yml'), 'utf8');
	return [...workflow.matchAll(/^\s+run:\s*(.+)$/gm)].map((match) => match[1].trim());
}

function indexOfCommand(commands, prefix) {
	return commands.findIndex((command) => command.startsWith(prefix));
}

test('tag check accepts a tag equal to the package version', () => {
	const result = spawnSync(process.execPath, [SCRIPT, version], { encoding: 'utf8' });
	assert.strictEqual(result.status, 0);
});

test('tag check rejects a tag that differs from the package version', () => {
	const result = spawnSync(process.execPath, [SCRIPT, `${version}.1`], { encoding: 'utf8' });
	assert.strictEqual(result.status, 1);
	assert.match(result.stderr, /does not match package\.json version/);
});

test('tag check rejects a missing tag', () => {
	const result = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
	assert.strictEqual(result.status, 1);
});

test('publish workflow verifies, lints, tests and builds before publishing', () => {
	const commands = publishRunCommands();
	const publish = indexOfCommand(commands, 'npm publish');
	assert.ok(publish > -1, 'publish step present');
	for (const prefix of [
		'npm ci',
		'node scripts/check-tag-version.mjs "$GITHUB_REF_NAME"',
		'npm run lint',
		'npm test',
		'npm run build',
	]) {
		const position = indexOfCommand(commands, prefix);
		assert.ok(position > -1, `${prefix} step present`);
		assert.ok(position < publish, `${prefix} runs before publish`);
	}
});

test('publish workflow builds before testing because the tests load dist', () => {
	const commands = publishRunCommands();
	const build = indexOfCommand(commands, 'npm run build');
	const unitTests = indexOfCommand(commands, 'npm test');
	assert.ok(build > -1, 'build step present');
	assert.ok(build < unitTests, 'build runs before npm test');
});

test('publish workflow installs before running any gate', () => {
	const commands = publishRunCommands();
	const install = indexOfCommand(commands, 'npm ci');
	for (const prefix of ['node scripts/check-tag-version.mjs', 'npm run lint', 'npm test', 'npm run build']) {
		assert.ok(install < indexOfCommand(commands, prefix), `npm ci runs before ${prefix}`);
	}
});
