/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { parsePatch, formatPatch } from 'diff';

export class Codex {
	constructor(chat) {
		this.chat = chat;
		this.pending = new Map();
		this.serial = 0;
		this.items = new Map();
		this.serverIds = new Set();
		this.stopRequested = false;
	}
	write(message) {
		if (!this.child?.stdin.writable) {
			throw Error('Codex jest rozłączony.');
		}
		this.child.stdin.write(JSON.stringify(message) + '\n');
	}
	request(method, params) {
		const id = ++this.serial;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(Error('Codex nie odpowiedział na ' + method));
			}, 60000);
			this.pending.set(id, { resolve, reject, timer });
			try {
				this.write({ id, method, params });
			} catch (e) {
				clearTimeout(timer);
				this.pending.delete(id);
				reject(e);
			}
		});
	}
	async connect() {
		const child = spawn('codex', ['app-server', '--listen', 'stdio://'], {
			cwd: this.chat.root,
			stdio: ['pipe', 'pipe', 'pipe']
		});
		this.child = child;
		const lines = createInterface({ input: child.stdout });
		let stderr = '';
		child.stderr.on('data', (bytes) => {
			stderr = (stderr + bytes).slice(-1800);
		});
		const disconnected = (error) => {
			if (this.child !== child) {
				return;
			}
			this.child = null;
			this.turn = null;
			for (const record of this.pending.values()) {
				clearTimeout(record.timer);
				record.reject(error);
			}
			this.pending.clear();
			this.serverIds.clear();
			if (this.chat.busy) {
				this.chat.finish(error);
			}
		};
		child.once('error', disconnected);
		child.stdin.on('error', disconnected);
		child.once('exit', (code, signal) =>
			disconnected(
				Error('Codex zakończył proces (' + (signal || code) + '). ' + stderr.trim().split('\n').at(-1))
			)
		);
		lines.on('line', (line) => {
			if (this.child !== child) {
				return;
			}
			try {
				this.receive(JSON.parse(line));
			} catch (e) {
				this.chat.put(Symbol(), 'error', e.message);
			}
		});
		await this.request('initialize', {
			clientInfo: { name: 'kobalt16', title: 'Kobalt 16', version: '0.2.0' },
			capabilities: {}
		});
		this.write({ method: 'initialized', params: {} });
		const options = {
			cwd: this.chat.root,
			approvalPolicy: 'on-request',
			sandbox: 'workspace-write',
			approvalsReviewer: 'user'
		};
		const result = this.thread
			? await this.request('thread/resume', { threadId: this.thread, ...options })
			: await this.request('thread/start', options);
		this.thread = result.thread.id;
	}
	async send(text) {
		this.stopRequested = false;
		try {
			if (!this.child) {
				await this.connect();
			}
			if (this.stopRequested) {
				this.chat.finish();
				return;
			}
			const r = await this.request('turn/start', { threadId: this.thread, input: [{ type: 'text', text }] });
			if (this.chat.busy && !this.turn) {
				this.turn = r.turn.id;
			}
			if (this.stopRequested && this.turn) {
				await this.interrupt();
			}
		} catch (e) {
			if (this.chat.busy) {
				this.chat.finish(e);
			}
			if (!this.thread) {
				this.close();
			}
		}
	}
	async interrupt() {
		this.stopRequested = true;
		if (this.turn && this.child) {
			try {
				await this.request('turn/interrupt', { threadId: this.thread, turnId: this.turn });
			} catch (e) {
				this.chat.put(Symbol(), 'error', e.message);
			}
		}
	}
	close() {
		this.child?.kill();
	}
	receive(message) {
		const { id, method, params: p = {} } = message;
		if (!method) {
			const record = this.pending.get(id);
			if (record) {
				clearTimeout(record.timer);
				this.pending.delete(id);
				if (message.error) {
					record.reject(Error(message.error.message));
				} else {
					record.resolve(message.result);
				}
			}
			return;
		}
		if (id !== undefined) {
			const child = this.child;
			this.serverIds.add(id);
			this.serverRequest(id, method, p)
				.then((result) => {
					if (this.child === child && this.serverIds.delete(id)) {
						this.write({ id, result });
					}
				})
				.catch((e) => {
					if (this.child === child && this.serverIds.delete(id)) {
						this.write({ id, error: { code: -32601, message: e.message } });
					}
				});
			return;
		}
		if (p.threadId && this.thread && this.thread !== p.threadId) {
			return;
		}
		switch (method) {
			case 'turn/started':
				this.turn = p.turn.id;
				break;
			case 'turn/completed':
				this.turn = null;
				this.items.clear();
				this.chat.finish(p.turn.status === 'failed' ? p.turn.error?.message || 'Codex zgłosił błąd.' : null);
				break;
			case 'error':
				if (!p.willRetry) {
					this.chat.put(Symbol(), 'error', p.error?.message || 'Błąd Codexa.');
				}
				break;
			case 'item/agentMessage/delta':
				this.chat.delta(p.itemId, p.delta);
				break;
			case 'item/started':
			case 'item/completed':
				this.item(p.item, method === 'item/completed');
				break;
			case 'turn/diff/updated':
				for (const file of parsePatch(p.diff || '')) {
					const name = (file.newFileName === '/dev/null' ? file.oldFileName : file.newFileName)?.replace(
						/^[ab]\//,
						''
					);
					if (name) {
						this.chat.file('turn:' + p.turnId + ':' + name, name, formatPatch(file), 'Zmiany w turze');
					}
				}
				break;
			case 'serverRequest/resolved':
				this.serverIds.delete(p.requestId);
				this.chat.cancelRequest(p.requestId);
				break;
		}
	}
	item(item, done) {
		if (item.type === 'fileChange' || item.type === 'commandExecution') {
			this.items.set(item.id, item);
		}
		switch (item.type) {
			case 'agentMessage':
				if (done && item.text) {
					this.chat.message(item.id, item.text);
				}
				break;
			case 'commandExecution':
				this.chat.put(
					item.id,
					'action',
					item.command + (done ? ' · ' + (item.exitCode ?? item.status) : ' …')
				);
				break;
			case 'mcpToolCall':
				this.chat.put(
					item.id,
					'action',
					item.server + ' / ' + item.tool + (done ? ' · ' + item.status : ' …')
				);
				break;
			case 'fileChange':
				for (const change of item.changes) {
					let patch = change.diff || '';
					if (change.kind.type !== 'update' && !patch.startsWith('@@') && !patch.startsWith('diff --git')) {
						patch = patch
							.split('\n')
							.map((line) => (change.kind.type === 'add' ? '+' : '-') + line)
							.join('\n');
					}
					const name = change.kind.move_path || change.path;
					this.chat.file(
						item.id + ':' + name,
						name,
						patch,
						done
							? { completed: 'Zmieniono', failed: 'Błąd', declined: 'Odmówiono' }[item.status] || item.status
							: 'Propozycja'
					);
				}
				break;
		}
	}
	async serverRequest(id, method, p) {
		const chat = this.chat;
		if (method === 'item/tool/requestUserInput') {
			const answers = {};
			for (const q of p.questions) {
				const value = await chat.ask(
					q.header,
					q.question + '\n' + (q.options || []).map((o) => o.label + ' — ' + o.description).join('\n'),
					{ id, question: true, secret: q.isSecret }
				);
				if (value === null) {
					break;
				}
				answers[q.id] = { answers: [value] };
			}
			return { answers };
		}
		const names = {
			'item/commandExecution/requestApproval': 'Uruchomienie polecenia',
			'item/fileChange/requestApproval': 'Zmiana plików',
			'item/permissions/requestApproval': 'Dodatkowe uprawnienia',
			execCommandApproval: 'Uruchomienie polecenia',
			applyPatchApproval: 'Zmiana plików'
		};
		if (names[method]) {
			const { threadId, turnId, itemId, startedAtMs, ...details } = p;
			const activity = this.items.get(itemId);
			const command = p.command || activity?.command;
			let detail;
			if (method === 'item/commandExecution/requestApproval' && (command || p.networkApprovalContext)) {
				detail = [
					command,
					p.cwd,
					p.reason,
					p.networkApprovalContext && JSON.stringify(p.networkApprovalContext, null, 2),
					p.additionalPermissions && JSON.stringify(p.additionalPermissions, null, 2)
				]
					.filter(Boolean)
					.join('\n');
			} else if (method === 'item/fileChange/requestApproval' && activity) {
				detail = [p.reason, p.grantRoot, ...activity.changes.map((c) => c.path + '\n' + c.diff)]
					.filter(Boolean)
					.join('\n');
			} else {
				detail = JSON.stringify(details, null, 2);
			}
			const yes = (await chat.ask(names[method], detail, { id })) === true;
			chat.decision(names[method], yes);
			if (method === 'item/permissions/requestApproval') {
				return { permissions: yes ? p.permissions : {}, scope: 'turn' };
			}
			if (method === 'execCommandApproval' || method === 'applyPatchApproval') {
				return { decision: yes ? 'approved' : 'denied' };
			}
			return { decision: yes ? 'accept' : 'decline' };
		}
		if (method === 'mcpServer/elicitation/request') {
			return chat.elicit(p, { id });
		}
		throw Error('Nieobsługiwane żądanie Codexa: ' + method);
	}
}
