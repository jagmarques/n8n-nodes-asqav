import { readFileSync } from 'node:fs';

const [tag] = process.argv.slice(2);
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

if (tag !== version) {
	console.error(`Tag ${tag} does not match package.json version ${version}`);
	process.exit(1);
}
