/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import tm from 'vscode-textmate';
import onig from 'vscode-oniguruma';

const require = createRequire(import.meta.url);
const pascal = {
	scopeName: 'source.kobalt-pascal',
	patterns: [
		{ name: 'comment.block.pascal', begin: '\\{', end: '\\}' },
		{ name: 'comment.block.pascal', begin: '\\(\\*', end: '\\*\\)' },
		{ name: 'comment.line.pascal', match: '//.*$' },
		{ name: 'string.quoted.single', begin: "'", end: "'(?!')", patterns: [{ match: "''" }] },
		{
			name: 'keyword.pascal',
			match:
				'(?i)\\b(program|unit|interface|implementation|uses|var|const|type|array|of|record|set|file|procedure|function|begin|end|if|then|else|for|to|downto|do|while|repeat|until|case|with|div|mod|and|or|not|in|nil|class|object|try|except|finally|raise|constructor|destructor|packed|forward)\\b'
		},
		{ name: 'constant.numeric', match: '\\b\\d+(?:\\.\\d+)?\\b|\\$[a-fA-F0-9]+' }
	]
};

export async function grammars(root) {
	const wasm = fs.readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'));
	await onig.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
	const paths = new Map(),
		scopes = new Map(),
		extensions = new Map(),
		names = new Map();
	const directory = path.join(root, 'extensions');
	for (const item of fs.readdirSync(directory)) {
		const manifest = path.join(directory, item, 'package.json');
		if (!fs.existsSync(manifest)) {
			continue;
		}
		const data = JSON.parse(fs.readFileSync(manifest, 'utf8')).contributes;
		for (const lang of data?.languages ?? []) {
			for (const ext of lang.extensions ?? []) {
				extensions.set(ext.toLowerCase(), lang.id);
			}
			for (const name of lang.filenames ?? []) {
				names.set(name, lang.id);
			}
		}
		for (const grammar of data?.grammars ?? []) {
			paths.set(grammar.scopeName, path.join(directory, item, grammar.path));
			if (grammar.language) {
				scopes.set(grammar.language, grammar.scopeName);
			}
		}
	}
	const registry = new tm.Registry({
		onigLib: Promise.resolve({
			createOnigScanner: (patterns) => new onig.OnigScanner(patterns),
			createOnigString: (str) => new onig.OnigString(str)
		}),
		loadGrammar: async (scope) => {
			if (scope === pascal.scopeName) {
				return pascal;
			}
			const file = paths.get(scope);
			return file ? tm.parseRawGrammar(await fs.promises.readFile(file, 'utf8'), file) : null;
		}
	});
	return async (doc) => {
		const ext = path.extname(doc.name).toLowerCase();
		const lang = /\.(pas|pp|dpr|lpr)$/i.test(doc.name)
			? 'Pascal'
			: (names.get(doc.name) ?? extensions.get(ext));
		const scope = lang === 'Pascal' ? pascal.scopeName : scopes.get(lang);
		doc.lang = lang || 'TXT';
		doc.grammar = scope ? await registry.loadGrammar(scope) : null;
		doc.cache.length = 0;
	};
}

export function prepareTokens(doc, last) {
	if (!doc.grammar) {
		return true;
	}
	const end = Math.min(last, doc.buffer.getLineCount());
	const deadline = performance.now() + 12;
	while (doc.cache.length < end && performance.now() < deadline) {
		const line = doc.buffer.getLineContent(doc.cache.length + 1);
		const previous = doc.cache.at(-1)?.ruleStack ?? tm.INITIAL;
		const result = doc.grammar.tokenizeLine(line, previous, line.length < 5000 ? 0 : 35);
		// A partial scan may stop inside a string or comment before its closing delimiter.
		if (result.stoppedEarly) { result.ruleStack = previous; }
		doc.cache.push(result);
	}
	return doc.cache.length >= end;
}

export function ink(scopes) {
	for (let i = scopes.length - 1; i >= 0; i--) {
		const scope = scopes[i];
		if (scope.startsWith('comment')) {
			return 'comment';
		}
		if (scope.startsWith('string')) {
			return 'string';
		}
		if (/^constant\.(numeric|language)/.test(scope)) {
			return 'number';
		}
		if (/^(keyword(?!\.operator)|storage|support\.type)/.test(scope)) {
			return 'keyword';
		}
	}
	return 'code';
}
