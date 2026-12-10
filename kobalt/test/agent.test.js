/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Chat, projectPath } from '../src/agent/chat.js';
import { Claude } from '../src/agent/claude.js';
import { Codex } from '../src/agent/codex.js';
import { inspectFile } from '../src/agent/preview.js';

function setup(t) {
	const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'kobalt-agent-test-')));
	const file = path.join(root, 'model.pas');
	fs.writeFileSync(file, 'old\n');
	t.after(() => {
		fs.unlinkSync(file);
		fs.rmdirSync(root);
	});
	return { chat: new Chat(root, () => {}), file, root };
}

test('streamed answer, patch and final link point to the same change', (t) => {
	const { chat, file, root } = setup(t);
	chat.begin('Zmień plik');
	chat.delta('answer', 'Go');
	chat.delta('answer', 'towe.');
	chat.file('change', file, '@@ -1 +1 @@\n-old\n+new', 'Zmieniono');
	chat.message('answer', 'Gotowe. [plik](model.pas:1)');
	assert.deepEqual(
		chat.items.map((r) => r.kind),
		['user', 'assistant', 'file']
	);
	let jump;
	const preview = inspectFile(root, chat.items.at(-1), (...args) => (jump = args));
	preview.go();
	assert.deepEqual(jump, [file, 1]);
	assert.ok(preview.lines.includes('+new'));
});

test('references outside the project, including symlinks, do not open', (t) => {
	const { root } = setup(t);
	const link = path.join(root, 'outside');
	fs.symlinkSync(os.tmpdir(), link);
	try {
		assert.equal(projectPath(root, '../other'), null);
		assert.equal(projectPath(root, 'outside/future.txt'), null);
	} finally {
		fs.unlinkSync(link);
	}
});

test('Claude sends only explicit permission decisions and captures the resulting edit', async (t) => {
	const { chat, file } = setup(t);
	const provider = new Claude(chat);
	const args = { file_path: file, old_string: 'old', new_string: 'new' };
	const options = { signal: new AbortController().signal, toolUseID: 'e' };
	const pending = provider.permission('Edit', args, options);
	assert.match(chat.requests[0].detail, /old_string/);
	chat.requests[0].answer(true);
	assert.deepEqual(await pending, { behavior: 'allow', updatedInput: args });
	const denied = provider.permission('Bash', { command: 'pnpm test' }, options);
	chat.requests[0].answer(false);
	assert.equal((await denied).behavior, 'deny');
	const hook = { tool_name: 'Edit', tool_input: args, tool_use_id: 'e' };
	provider.hook({ ...hook, hook_event_name: 'PreToolUse' });
	fs.writeFileSync(file, 'new\n');
	provider.hook({ ...hook, hook_event_name: 'PostToolUse' });
	const change = chat.items.find((r) => r.kind === 'file');
	assert.match(change.patch, /\n-old\n\+new/);
	assert.equal(change.status, 'Zmieniono');
});

test('Codex requests are answered per operation and a cancelled question clears the UI', async (t) => {
	const { chat } = setup(t);
	const codex = new Codex(chat);
	const promise = codex.serverRequest(10, 'item/commandExecution/requestApproval', { command: 'pnpm test' });
	assert.match(chat.requests[0].detail, /pnpm test/);
	chat.requests[0].answer(true);
	assert.deepEqual(await promise, { decision: 'accept' });
	const request = codex.serverRequest(11, 'item/permissions/requestApproval', {
		permissions: { network: { enabled: true } }
	});
	chat.cancelRequest(11);
	assert.deepEqual(await request, { permissions: {}, scope: 'turn' });
	assert.equal(chat.requests.length, 0);
});
