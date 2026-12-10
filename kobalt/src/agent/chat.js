/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import fs from 'node:fs';
import path from 'node:path';
import { localize as l } from '../../../src/vs/nls.ts';

export function projectPath(root, name) {
	if (typeof name !== 'string' || !name || name.includes('\0')) {
		return null;
	}
	const absolute = path.resolve(root, name);
	const inside = (file) => {
		const rel = path.relative(root, file);
		return rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
	};
	if (!inside(absolute)) {
		return null;
	}
	// Check the closest existing parent as well, including for proposed new files.
	let parent = absolute;
	try {
		while (!fs.existsSync(parent)) {
			parent = path.dirname(parent);
		}
		const real = fs.realpathSync(parent);
		if (real !== root && !inside(real)) {
			return null;
		}
	} catch {
		return null;
	}
	return absolute;
}

export function changeCount(patch) {
	let plus = 0,
		minus = 0;
	for (const line of patch.split('\n')) {
		if (line.startsWith('+') && !line.startsWith('+++ ')) {
			plus++;
		}
		if (line.startsWith('-') && !line.startsWith('--- ')) {
			minus++;
		}
	}
	return '+' + plus + ' −' + minus;
}

export class Chat {
	constructor(root, render) {
		this.root = root;
		this.render = render;
		this.items = [];
		this.index = new Map();
		this.requests = [];
		this.turnFiles = new Map();
		this.busy = false;
	}
	put(id, kind, text, more = {}) {
		let row = this.index.get(id);
		if (!row) {
			row = { id, kind, text: '' };
			this.index.set(id, row);
			this.items.push(row);
		}
		Object.assign(row, { kind, text }, more);
		this.render();
	}
	delta(id, text) {
		this.put(id, 'assistant', (this.index.get(id)?.text || '') + text);
	}
	message(id, text) {
		this.put(id, 'assistant', text);
		for (const match of text.matchAll(/\[[^\]\n]*\]\(([^)\n]+)\)|\x60([^\x60\n]+)\x60/g)) {
			const raw = (match[1] || match[2]).trim();
			const parts = /^(.*?)(?::(\d+)(?::\d+)?|#L(\d+)(?:-L?\d+)?)?$/.exec(raw);
			const file = projectPath(this.root, parts[1]);
			if (file && fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
				const line = Number(parts[2] || parts[3]) || 1;
				this.file(id + ':' + file + ':' + line, file, '', '', line);
			}
		}
	}
	file(id, name, patch = '', status = '', line = 1) {
		const file = projectPath(this.root, name);
		if (!file) {
			return;
		}
		const relative = path.relative(this.root, file);
		const existing = this.turnFiles.get(file);
		if (existing && !status && !patch && existing.status) {
			return;
		}
		const key = existing?.id ?? id;
		this.put(key, 'file', relative, {
			file,
			patch: patch || existing?.patch || '',
			status: status || existing?.status || '',
			line
		});
		this.turnFiles.set(file, this.index.get(key));
	}
	begin(text) {
		if (this.busy) {
			return false;
		}
		this.busy = true;
		this.turnFiles.clear();
		this.put(Symbol(), 'user', text);
		return true;
	}
	finish(error) {
		this.busy = false;
		if (error) {
			this.put(Symbol(), 'error', String(error.message || error));
		}
		for (const r of [...this.requests]) {
			r.answer(null);
		}
		this.render();
	}
	ask(title, detail, { signal, id, question = false, secret = false } = {}) {
		if (signal?.aborted) {
			return Promise.resolve(null);
		}
		return new Promise((resolve) => {
			const abort = () => request.answer(null);
			const request = {
				title,
				detail,
				id,
				question,
				secret,
				answer: (value) => {
					const at = this.requests.indexOf(request);
					if (at < 0) {
						return;
					}
					this.requests.splice(at, 1);
					signal?.removeEventListener('abort', abort);
					resolve(value);
					this.render();
				}
			};
			this.requests.push(request);
			signal?.addEventListener('abort', abort, { once: true });
			this.render();
		});
	}
	async elicit(request, options) {
		const title = 'MCP · ' + request.serverName;
		const schema = request.requestedSchema;
		if (request.mode === 'url' || !schema || !Object.keys(schema.properties || {}).length) {
			const yes = await this.ask(title, [request.message, request.url].filter(Boolean).join('\n'), options);
			return yes
				? { action: 'accept', ...(request.mode === 'url' ? {} : { content: {} }) }
				: { action: 'decline' };
		}
		const detail = request.message + '\n' + JSON.stringify(schema, null, 2);
		let label = title + ' · odpowiedź JSON';
		for (;;) {
			const value = await this.ask(label, detail, { ...options, question: true });
			if (value === null) {
				return { action: 'decline' };
			}
			try {
				const content = JSON.parse(value);
				if (content && typeof content === 'object' && !Array.isArray(content)) {
					return { action: 'accept', content };
				}
			} catch {}
			label = 'Wpisz obiekt JSON lub naciśnij Esc';
		}
	}
	cancelRequest(id) {
		this.requests.find((r) => r.id === id)?.answer(null);
	}
	decision(title, allowed) {
		this.put(
			Symbol(),
			'action',
			title + ' · ' + (allowed ? l('allowed', 'Zezwolono') : l('denied', 'Odmówiono'))
		);
	}
}
