/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { Screen, cells, cellWidth, glyphs, graphemes } from '../screen.js';
import { input } from '../input.js';
import { openPanel } from '../panels.js';
import { Chat, changeCount } from './chat.js';
import { preview } from './bridge.js';
import { Codex } from './codex.js';
import { Claude } from './claude.js';

const [role, directory, bridge, editor] = process.argv.slice(2);
const root = fs.realpathSync(directory);
let old,
	scheduled = false,
	scroll = 0,
	selected = null,
	clicks = [],
	cursor = null,
	draft = '',
	caret = 0;
let currentRequest,
	answer = '',
	answerCaret = 0,
	detailTop = 0,
	hint = '';
const chat = new Chat(root, schedule);
const backend = role === 'Claude' ? new Claude(chat) : new Codex(chat);

function schedule() {
	if (scheduled) {
		return;
	}
	scheduled = true;
	setImmediate(() => {
		scheduled = false;
		render();
	});
}
function wrap(text, width) {
	width = Math.max(1, width);
	const lines = [];
	let current = '',
		n = 0;
	for (const ch of glyphs(text)) {
		if (ch === '\r') {
			continue;
		}
		if (ch === '\n') {
			lines.push(current);
			current = '';
			n = 0;
			continue;
		}
		const size = cellWidth(ch, n);
		if (n + size > width) {
			lines.push(current);
			current = '';
			n = 0;
		}
		current += ch === '\t' ? ' '.repeat(size) : ch;
		n += size;
	}
	lines.push(current);
	return lines;
}
function button(s, x, y, label, action, style = 'menu') {
	const end = s.put(x, y, label, style);
	clicks.push({ x, y, w: end - x, action });
	return end;
}
function render() {
	const w = process.stdout.columns || 80,
		h = process.stdout.rows || 16;
	const s = new Screen(w, h);
	clicks = [];
	cursor = null;
	if (w < 28 || h < 6) {
		s.put(0, 0, 'Agent · ' + role + '   F12 Zoom', 'menu');
		old = s.flush(old, null);
		return;
	}
	const request = chat.requests[0];
	if (request !== currentRequest) {
		answer = '';
		answerCaret = 0;
		detailTop = 0;
		currentRequest = request;
	}
	const composition = request?.question ? answer : draft;
	const index = request?.question ? answerCaret : caret;
	const displayed = request?.secret ? '•'.repeat(Array.from(composition).length) : composition;
	const promptWidth = w - 6;
	let promptLines = wrap(displayed, promptWidth);
	const before = wrap(
		request?.secret
			? '•'.repeat(Array.from(composition.slice(0, index)).length)
			: composition.slice(0, index),
		promptWidth
	);
	const activeLine = before.length - 1,
		col = cells(before.at(-1));
	const pHeight = Math.min(Math.max(1, Math.min(3, h - 6)), promptLines.length);
	const pStart = Math.max(0, Math.min(activeLine - pHeight + 1, promptLines.length - pHeight));
	const approval = request && !request.question;
	const promptY = h - 2 - (approval ? 1 : pHeight);
	const bodyTop = 1,
		bodyRows = Math.max(1, promptY - bodyTop - 1);
	s.box(0, 0, w, h - 1, 'Agent · ' + role, 'code', 'frame');
	const status = request ? 'CZEKA NA ODPOWIEDŹ' : chat.busy ? 'PRACUJE' : 'GOTOWY';
	s.put(w - cells(status) - 4, 0, ' ' + status + ' ', request ? 'number' : 'comment');
	const rows = [];
	function row(text, style, entry = null) {
		for (const line of wrap(text, w - 5)) {
			rows.push({ text: line, style, entry });
		}
	}
	if (request) {
		row(request.title, 'number');
		for (const line of request.detail.split('\n')) {
			row(line, 'keyword');
		}
		detailTop = Math.max(0, Math.min(detailTop, rows.length - bodyRows));
	} else {
		for (const entry of chat.items) {
			if (entry.kind === 'file') {
				row(
					'▸ ' +
						entry.text +
						(entry.patch ? '  ' + changeCount(entry.patch) : '') +
						(entry.status ? '  ' + entry.status : ''),
					'string',
					entry
				);
			} else {
				const prefix = { user: 'Ty  ', assistant: role + '  ', action: '· ', error: '! ' }[entry.kind];
				row(
					prefix + entry.text,
					{ user: 'number', assistant: 'code', action: 'comment', error: 'removed' }[entry.kind]
				);
			}
		}
		if (!rows.length) {
			row('Wiadomość do ' + role, 'gutter');
		}
		scroll = Math.max(0, Math.min(scroll, rows.length - bodyRows));
		if (selected) {
			const at = rows.findIndex((r) => r.entry === selected);
			if (at >= 0) {
				const first = rows.length - scroll - bodyRows;
				if (at < first) {
					scroll = Math.max(0, rows.length - at - bodyRows);
				} else if (at >= first + bodyRows) {
					scroll = Math.max(0, rows.length - at - 1);
				}
			}
		}
	}
	const top = request ? detailTop : Math.max(0, rows.length - bodyRows - scroll);
	for (let i = 0; i < bodyRows; i++) {
		const r = rows[top + i];
		if (!r) {
			break;
		}
		const style = r.entry && r.entry === selected ? 'selected' : r.style;
		s.put(2, bodyTop + i, r.text, style, w - 4);
		if (r.entry && !request) {
			clicks.push({ x: 1, y: bodyTop + i, w: w - 2, action: () => open(r.entry) });
		}
	}
	s.put(0, promptY - 1, '╟' + '─'.repeat(w - 2) + '╢', 'frame');
	if (approval) {
		let x = button(s, 2, promptY, ' F2 Zezwól raz ', () => respond(true), 'selected');
		button(s, x + 1, promptY, ' F3 Odmów ', () => respond(false), 'menu');
	} else {
		s.put(2, promptY, '>', 'number');
		for (let i = 0; i < pHeight; i++) {
			s.put(4, promptY + i, promptLines[pStart + i] || '', 'keyword', promptWidth);
		}
		if (!selected) {
			cursor = { x: Math.min(w - 2, 4 + col), y: promptY + activeLine - pStart };
		}
	}
	s.fill(0, h - 1, w, 'menu');
	let x = 0;
	if (request) {
		s.put(
			1,
			h - 1,
			request.question
				? 'Enter Odpowiedz   PgUp/PgDn Treść   Esc Anuluj'
				: 'PgUp/PgDn Treść żądania   Esc Odmów',
			'menu',
			w - 2
		);
	} else {
		const actions = selected
			? [
					[' Enter Podgląd ', () => open(selected)],
					[' Esc Wpisuj ', () => (selected = null)]
				]
			: [
					[' Enter Wyślij ', submit],
					[' Tab Pliki ', () => choose(1)],
					[' PgUp Historia ', () => (scroll += bodyRows)]
				];
		if (chat.busy) {
			actions.push([' Esc Przerwij ', () => backend.interrupt()]);
		}
		for (const [label, action] of actions) {
			x = button(s, x, h - 1, label, action);
		}
		if (hint) {
			s.put(x + 1, h - 1, hint, 'hot', w - x - 1);
		} else if (w - x >= 22) {
			const right = button(
				s,
				w - 20,
				h - 1,
				' F8 Codex ',
				() => openPanel('Codex', root, bridge, editor),
				role === 'Codex' ? 'brand' : 'menu'
			);
			button(
				s,
				right,
				h - 1,
				' F9 Claude ',
				() => openPanel('Claude', root, bridge, editor),
				role === 'Claude' ? 'brand' : 'menu'
			);
		}
	}
	old = s.flush(old, cursor);
}
function submit() {
	if (chat.requests.length) {
		return;
	}
	const value = draft.trim();
	if (!value) {
		return;
	}
	if (chat.busy) {
		hint = 'Agent pracuje';
		schedule();
		return;
	}
	hint = '';
	selected = null;
	scroll = 0;
	draft = '';
	caret = 0;
	if (chat.begin(value)) {
		backend.send(value);
	}
}
function choose(direction) {
	const files = chat.items.filter((i) => i.kind === 'file');
	if (!files.length) {
		hint = 'Brak odnośników';
		return;
	}
	const i = selected ? files.indexOf(selected) : direction > 0 ? files.length - 2 : 0;
	selected = files[(i + direction + files.length) % files.length];
	hint = '';
}
async function open(entry) {
	try {
		await preview(bridge, entry);
		execFileSync('tmux', ['select-pane', '-t', editor]);
		selected = null;
	} catch (e) {
		hint = e.message;
	}
	schedule();
}
function respond(value) {
	if (currentRequest && chat.requests[0] === currentRequest) {
		currentRequest.answer(value);
	}
	schedule();
}
function edit(text, key, str, index) {
	const segments = graphemes.segment(text);
	const left = index ? segments.containing(index - 1)?.index || 0 : 0;
	const right = index < text.length ? index + (segments.containing(index)?.segment.length || 1) : index;
	if (key?.name === 'left') {
		return [text, left];
	}
	if (key?.name === 'right') {
		return [text, right];
	}
	if (key?.name === 'home') {
		return [text, 0];
	}
	if (key?.name === 'end') {
		return [text, text.length];
	}
	if (key?.name === 'backspace') {
		return [text.slice(0, left) + text.slice(index), left];
	}
	if (key?.name === 'delete') {
		return [text.slice(0, index) + text.slice(right), index];
	}
	if (key?.ctrl && key.name === 'u') {
		return ['', 0];
	}
	if ((!key || (!key.ctrl && !key.meta)) && str) {
		return [text.slice(0, index) + str + text.slice(index), index + str.length];
	}
	return [text, index];
}
function keypress(str, key) {
	hint = '';
	if (key.name === 'f8' || key.name === 'f9') {
		openPanel(key.name === 'f8' ? 'Codex' : 'Claude', root, bridge, editor);
		return;
	}
	const request = chat.requests[0];
	if (request) {
		if (key.name === 'escape' || (!request.question && key.name === 'f3')) {
			respond(null);
			return;
		}
		if (!request.question && key.name === 'f2') {
			respond(true);
			return;
		}
		if (key.name === 'pageup' || key.name === 'pagedown') {
			detailTop += (key.name === 'pageup' ? -1 : 1) * Math.max(1, process.stdout.rows - 6);
			return;
		}
		if (request.question) {
			if (key.name === 'return') {
				if (answer.trim()) {
					respond(answer);
				}
				return;
			}
			[answer, answerCaret] = edit(answer, key, /[\x00-\x1f\x7f]/.test(str) ? '' : str, answerCaret);
		} else if (key.name === 'up' || key.name === 'down') {
			detailTop += key.name === 'up' ? -1 : 1;
		}
		return;
	}
	if (key.name === 'tab') {
		choose(key.shift ? -1 : 1);
		return;
	}
	if (selected) {
		if (key.name === 'return') {
			open(selected);
		} else if (key.name === 'escape') {
			selected = null;
		} else if (key.name === 'up' || key.name === 'down') {
			choose(key.name === 'up' ? -1 : 1);
		}
		return;
	}
	if (key.name === 'pageup' || key.name === 'pagedown') {
		scroll += (key.name === 'pageup' ? 1 : -1) * Math.max(1, process.stdout.rows - 5);
		return;
	}
	if (key.name === 'escape') {
		if (chat.busy) {
			backend.interrupt();
		} else {
			scroll = 0;
		}
		return;
	}
	if (key.name === 'return') {
		if (key.meta) {
			[draft, caret] = edit(draft, null, '\n', caret);
		} else {
			submit();
		}
		return;
	}
	if (key.name === 'up' && !draft) {
		draft = chat.items.findLast((r) => r.kind === 'user')?.text || '';
		caret = draft.length;
		return;
	}
	[draft, caret] = edit(draft, key, /[\x00-\x1f\x7f]/.test(str) ? '' : str, caret);
}
function run(action) {
	try {
		action();
	} catch (e) {
		hint = e.message;
	}
	schedule();
}
process.stdout.write('\x1b[?1049h\x1b[?7l\x1b[?2004h\x1b[?1000h\x1b[?1006h');
process.once('exit', () => {
	backend.close();
	process.stdout.write('\x1b[?1000l\x1b[?1006l\x1b[?2004l\x1b[?7h\x1b[0 q\x1b[0m\x1b[?25h\x1b[?1049l');
});
process.once('SIGTERM', () => process.exit(0));
process.once('SIGHUP', () => process.exit(0));
input(
	(str, key) => run(() => keypress(str, key)),
	(str) =>
		run(() => {
			const q = chat.requests[0];
			if (q?.question) {
				[answer, answerCaret] = edit(answer, null, str, answerCaret);
			} else if (!q && !selected) {
				[draft, caret] = edit(draft, null, str, caret);
			}
		}),
	(code, x, y, down) =>
		run(() => {
			if (!down) {
				return;
			}
			if (code === 64 || code === 65) {
				if (chat.requests.length) {
					detailTop += code === 64 ? -3 : 3;
				} else {
					selected = null;
					scroll += code === 64 ? 3 : -3;
				}
				return;
			}
			if (!(code & 3)) {
				clicks.findLast((hit) => hit.y === y && x >= hit.x && x < hit.x + hit.w)?.action();
			}
		})
);
process.stdout.on('resize', () => {
	old = null;
	schedule();
});
render();
