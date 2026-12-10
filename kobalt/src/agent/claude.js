/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import fs from 'node:fs';
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { createPatch } from 'diff';
import { projectPath } from './chat.js';

function executable() {
	for (const dir of (process.env.PATH || '').split(':')) {
		const name = path.join(dir, 'claude');
		try {
			fs.accessSync(name, fs.constants.X_OK);
			return name;
		} catch {}
	}
	throw Error('Nie znaleziono Claude Code w PATH.');
}
function readText(file) {
	try {
		const stat = fs.statSync(file);
		if (stat.isFile() && stat.size <= 2 * 1024 * 1024) {
			return fs.readFileSync(file, 'utf8');
		}
	} catch (e) {
		if (e.code === 'ENOENT') {
			return '';
		}
	}
	return null;
}
function patchText(hunks) {
	return hunks
		.map(
			(h) =>
				'@@ -' +
				h.oldStart +
				',' +
				h.oldLines +
				' +' +
				h.newStart +
				',' +
				h.newLines +
				' @@\n' +
				h.lines.join('\n')
		)
		.join('\n');
}

export class Claude {
	constructor(chat) {
		this.chat = chat;
		this.tools = new Map();
		this.queue = [];
	}
	async *messages() {
		while (this.live) {
			if (!this.queue.length) {
				await new Promise((r) => (this.wake = r));
			}
			while (this.queue.length) {
				yield {
					type: 'user',
					message: { role: 'user', content: this.queue.shift() },
					parent_tool_use_id: null
				};
			}
		}
	}
	async permission(name, input, { signal, toolUseID }) {
		if (name === 'AskUserQuestion' && Array.isArray(input.questions)) {
			const answers = {};
			for (const q of input.questions) {
				const value = await this.chat.ask(
					q.header,
					q.question + '\n' + (q.options || []).map((o) => o.label + ' — ' + o.description).join('\n'),
					{ signal, id: toolUseID, question: true }
				);
				if (value === null) {
					return { behavior: 'deny', message: 'Anulowano pytanie.' };
				}
				answers[q.question] = value;
			}
			return { behavior: 'allow', updatedInput: { ...input, answers } };
		}
		const allowed =
			(await this.chat.ask(name, JSON.stringify(input, null, 2), { signal, id: toolUseID })) === true;
		this.chat.decision(name, allowed);
		if (!allowed && this.tools.has(toolUseID)) {
			const { file } = this.tools.get(toolUseID);
			this.chat.file(toolUseID + ':file', file, '', 'Odmówiono');
			this.tools.delete(toolUseID);
		}
		return allowed
			? { behavior: 'allow', updatedInput: input }
			: { behavior: 'deny', message: 'Użytkownik odmówił.' };
	}
	hook(event) {
		const { tool_name: name, tool_input: args, tool_use_id: id } = event;
		const file = projectPath(this.chat.root, args?.file_path);
		if (!file || !['Edit', 'Write'].includes(name)) {
			return {};
		}
		if (event.hook_event_name === 'PreToolUse') {
			const before = readText(file);
			this.tools.set(id, { file, before });
			this.chat.file(id + ':file', file, '', 'Propozycja');
		} else {
			const before = this.tools.get(id)?.before;
			this.tools.delete(id);
			const ok = event.hook_event_name === 'PostToolUse';
			const after = ok ? readText(file) : null;
			const hunks = event.tool_response?.structuredPatch;
			const patch =
				ok && Array.isArray(hunks) && hunks.length
					? patchText(hunks)
					: typeof before === 'string' && typeof after === 'string'
						? createPatch(path.relative(this.chat.root, file), before, after)
						: '';
			this.chat.file(id + ':file', file, patch, ok ? 'Zmieniono' : 'Nie wykonano');
		}
		return {};
	}
	start() {
		const bin = executable();
		this.live = true;
		const hook = async (event) => this.hook(event);
		const runner = query({
			prompt: this.messages(),
			options: {
				cwd: this.chat.root,
				pathToClaudeCodeExecutable: bin,
				includePartialMessages: true,
				settingSources: ['user', 'project', 'local'],
				permissionMode: 'default',
				systemPrompt: { type: 'preset', preset: 'claude_code' },
				...(this.session ? { resume: this.session } : {}),
				canUseTool: (...args) => this.permission(...args),
				onElicitation: (request, options) => this.chat.elicit(request, options),
				hooks: Object.fromEntries(
					['PreToolUse', 'PostToolUse', 'PostToolUseFailure'].map((name) => [
						name,
						[{ matcher: 'Edit|Write', hooks: [hook] }]
					])
				)
			}
		});
		this.runner = runner;
		this.consume(runner);
	}
	async consume(runner) {
		let error;
		try {
			for await (const event of runner) {
				this.receive(event);
			}
		} catch (e) {
			error = e;
		}
		if (this.runner !== runner) {
			return;
		}
		this.live = false;
		this.runner = null;
		this.wake?.();
		this.wake = null;
		this.queue.length = 0;
		this.tools.clear();
		if (this.chat.busy) {
			this.chat.finish(error || 'Claude zakończył proces.');
		}
	}
	send(text) {
		try {
			this.spoke = false;
			this.authError = false;
			if (!this.runner) {
				this.start();
			}
			this.queue.push(text);
			this.wake?.();
			this.wake = null;
		} catch (e) {
			this.live = false;
			this.chat.finish(e);
		}
	}
	async interrupt() {
		try {
			await this.runner?.interrupt();
		} catch (e) {
			this.chat.put(Symbol(), 'error', e.message);
		}
	}
	close() {
		this.live = false;
		this.wake?.();
		this.runner?.close();
	}
	receive(event) {
		if (event.type === 'system' && event.subtype === 'init') {
			this.session = event.session_id;
		}
		if (event.parent_tool_use_id) {
			return;
		}
		if (event.type === 'stream_event') {
			const part = event.event;
			if (part.type === 'message_start') {
				this.streamingId = part.message.id;
			}
			if (part.type === 'content_block_delta' && part.delta.type === 'text_delta') {
				this.spoke = true;
				this.chat.delta(this.streamingId + ':' + part.index, part.delta.text);
			}
		}
		if (event.type === 'assistant') {
			if (event.error === 'authentication_failed') {
				this.authError = true;
			}
			event.message.content.forEach((block, i) => {
				if (block.type === 'text') {
					this.spoke = true;
					const id = event.message.id;
					const streamed = this.chat.items.findLast(
						(r) =>
							typeof r.id === 'string' &&
							r.id.startsWith(id + ':') &&
							r.kind === 'assistant' &&
							r.text === block.text
					);
					this.chat.message(streamed?.id || id + ':' + i, block.text);
				}
				if (block.type === 'tool_use') {
					const arg = block.input || {};
					this.chat.put(
						block.id,
						'action',
						block.name +
							(arg.command
								? '  ' + arg.command
								: arg.file_path
									? '  ' + path.relative(this.chat.root, path.resolve(this.chat.root, arg.file_path))
									: '')
					);
				}
			});
		}
		if (event.type === 'result') {
			if (!event.is_error && !this.spoke && event.result) {
				this.chat.message('result:' + event.uuid, event.result);
			}
			const issue = event.is_error ? event.errors?.join('\n') || event.result || event.subtype : null;
			const login = this.authError || (issue && /failed to authenticate|not logged in/i.test(issue));
			this.chat.finish(
				login
					? 'Claude wymaga logowania. W powłoce F7 uruchom claude auth login. Potem ponów wiadomość.'
					: issue
			);
			if (login) {
				this.session = null;
				this.live = false;
				this.wake?.();
				const q = this.runner;
				this.runner = null;
				q?.close();
			}
		}
	}
}
