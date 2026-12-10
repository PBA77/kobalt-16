/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Document } from '../src/document.js';

function sample(t, content) {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kobalt-doc-'));
	const file = path.join(folder, 'example.c');
	fs.writeFileSync(file, content);
	t.after(() => {
		fs.unlinkSync(file);
		fs.rmdirSync(folder);
	});
	return { doc: new Document(file), file };
}
test('typing, undo and save preserve BOM, mixed newlines and graphemes', (t) => {
	const initial = '\uFEFFż👩‍🚀\r\nb\nc';
	const { doc, file } = sample(t, initial);
	doc.move(doc.at(1, Infinity));
	doc.move(doc.step(-1), true);
	assert.equal(doc.slice(doc.start, doc.end), '👩‍🚀');
	doc.replace('x');
	doc.save();
	assert.equal(fs.readFileSync(file, 'utf8'), '\uFEFFżx\r\nb\nc');
	doc.undo();
	doc.save();
	assert.equal(fs.readFileSync(file, 'utf8'), initial);
});
test('a concurrent disk edit survives save, and a clean buffer follows external edits', (t) => {
	const { doc, file } = sample(t, 'old\n');
	fs.writeFileSync(file, 'agent one\n');
	doc.refresh();
	assert.equal(doc.buffer.getLinesRawContent(), 'agent one\n');
	doc.replace('local ');
	fs.writeFileSync(file, 'agent two\n');
	assert.throws(() => doc.save(), /dysku/);
	assert.equal(fs.readFileSync(file, 'utf8'), 'agent two\n');
	assert.equal(doc.buffer.getLinesRawContent(), 'local agent one\n');
});
test('save as refuses to replace an existing file', (t) => {
	const { file } = sample(t, 'original');
	const d = new Document();
	d.replace('draft');
	assert.throws(() => d.save(file), { code: 'EEXIST' });
	assert.equal(fs.readFileSync(file, 'utf8'), 'original');
	assert.equal(d.dirty, true);
});

test('cold JavaScript grammar closes a block comment on the first line', async () => {
	const { grammars, prepareTokens, ink } = await import('../src/syntax.js');
	const { fileURLToPath } = await import('node:url');
	const doc = new Document();
	doc.pendingPath = 'sample.js';
	doc.replace("/* comment */\nimport path from 'node:path';");
	const setup = await grammars(fileURLToPath(new URL('../../', import.meta.url)));
	await setup(doc);
	while (!prepareTokens(doc, 2)) { await new Promise(resolve => setImmediate(resolve)); }
	const colors = doc.cache[1].tokens.map(token => ink(token.scopes));
	assert.ok(colors.includes('string') && !colors.includes('comment'));
});
