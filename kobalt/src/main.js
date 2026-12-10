/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { localize as l } from '../../src/vs/nls.ts';
import { Document } from './document.js';
import { grammars, prepareTokens, ink } from './syntax.js';
import { input } from './input.js';
import { openPanel, panelCount, endSession } from './panels.js';
import { editorBridge } from './agent/bridge.js';
import { inspectFile, drawPreview, previewKey } from './agent/preview.js';
import { Tree } from './tree.js';
import { Screen, cells, glyphs, cellWidth, graphemes } from './screen.js';

const root = fs.realpathSync(process.argv[2]);
const repository = fileURLToPath(new URL('../../', import.meta.url));
const tree = new Tree(root);
let bridgeAddress;
const tabs = [];
let active = 0,
	focus = 'tree',
	modal = null,
	notice = '',
	menu = -1,
	item = 0;
let previous = null,
	scheduled = false,
	hits = [],
	caret,
	geometry,
	lastQuery = '',
	clip = '';
let syntax;
const doc = () => tabs[active];
const labels = {
	new: l('new', 'Nowy plik'),
	open: l('open', 'Otwórz ścieżkę…'),
	save: l('save', 'Zapisz'),
	saveAs: l('saveAs', 'Zapisz jako…'),
	reload: l('reload', 'Wczytaj ponownie'),
	close: l('close', 'Zamknij kartę'),
	quit: l('quit', 'Zakończ'),
	undo: l('undo', 'Cofnij'),
	redo: l('redo', 'Ponów'),
	cut: l('cut', 'Wytnij'),
	copy: l('copy', 'Kopiuj'),
	paste: l('paste', 'Wklej'),
	all: l('all', 'Zaznacz wszystko'),
	find: l('find', 'Znajdź…'),
	next: l('next', 'Znajdź następne'),
	line: l('line', 'Idź do wiersza…'),
	shell: 'Shell',
	codex: 'Codex',
	claude: 'Claude',
	help: l('help', 'Klawisze'),
	tree: l('files', 'Pliki'),
	tab: l('tab', 'Karty')
};
const menus = [
	[l('file', 'Plik'), ['new', 'open', 'save', 'saveAs', 'reload', 'close', 'quit']],
	[l('edit', 'Edycja'), ['undo', 'redo', 'cut', 'copy', 'paste', 'all']],
	[l('search', 'Szukaj'), ['find', 'next', 'line']],
	[l('terminal', 'Terminal'), ['shell', 'codex', 'claude']],
	[l('helpMenu', 'Pomoc'), ['help']]
];
const shortcuts = {
	new: '^N',
	open: '^P',
	save: 'F2',
	close: '^W',
	quit: '^Q',
	undo: '^Z',
	redo: '^Y',
	copy: '^C',
	paste: '^V',
	cut: '^X',
	all: '^A',
	find: 'F4',
	next: '^G',
	shell: 'F7',
	codex: 'F8',
	claude: 'F9',
	help: 'F1'
};
const bar = [
	['F1', 'help', 'Pomoc'],
	['F2', 'save', 'Zapisz'],
	['F3', 'tree', 'Pliki'],
	['F4', 'find', 'Szukaj'],
	['F6', 'tab', 'Karty'],
	['F7', 'shell', 'Shell'],
	['F8', 'codex', 'Codex'],
	['F9', 'claude', 'Claude'],
	['F10', 'menu', 'Menu']
];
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
function attempt(fn) {
	try {
		fn();
	} catch (error) {
		notice = error.message;
	}
	schedule();
}
function highlight(d) {
	if (syntax) {
		syntax(d)
			.then(schedule)
			.catch((error) => {
				notice = error.message;
				schedule();
			});
	}
}
function blank() {
	const d = new Document();
	tabs.push(d);
	active = tabs.length - 1;
	focus = 'editor';
	return d;
}
function openFile(file) {
	file = fs.realpathSync(file);
	if (fs.statSync(file).isDirectory()) {
		throw Error(l('isDir', 'Wybierz plik.'));
	}
	const which = tabs.findIndex((d) => d.file === file);
	if (which >= 0) {
		active = which;
		doc().refresh();
	} else {
		const d = new Document(file);
		if (tabs.length === 1 && !doc().file && !doc().pendingPath && !doc().dirty) {
			tabs[0] = d;
			active = 0;
		} else {
			tabs.push(d);
			active = tabs.length - 1;
		}
		highlight(d);
	}
	tree.reveal(file);
	focus = 'editor';
	notice = '';
}
function prompt(title, value, submit) {
	modal = { title, value, caret: value.length, submit };
	menu = -1;
}
function confirm(title, submit) {
	modal = { title, confirm: true, submit };
	menu = -1;
}
function switchTab(index) {
	active = (index + tabs.length) % tabs.length;
	doc().refresh();
	focus = 'editor';
	if (doc().file) {
		tree.reveal(doc().file);
	}
}
function saveAs() {
	const d = doc();
	prompt(labels.saveAs, d.file || d.pendingPath || '', (value) => {
		if (!value) {
			return;
		}
		d.save(path.resolve(root, value));
		tree.reveal(d.file);
		highlight(d);
		notice = l('saved', 'Zapisano');
	});
}
function closeTab() {
	tabs.splice(active, 1);
	active = Math.max(0, Math.min(active, tabs.length - 1));
	if (!tabs.length) {
		blank();
	}
	switchTab(active);
}
function finish() {
	restore();
	endSession();
	process.exit(0);
}
function search(value) {
	if (!value) {
		return;
	}
	lastQuery = value;
	const d = doc(),
		text = d.buffer.getLinesRawContent();
	let found = text.indexOf(value, d.end);
	if (found < 0) {
		found = text.indexOf(value);
	}
	if (found < 0) {
		notice = l('notFound', 'Nie znaleziono tekstu');
		return;
	}
	d.move(found);
	d.move(found + value.length, true);
	focus = 'editor';
}
function copy(cut) {
	const d = doc();
	if (d.start === d.end) {
		return;
	}
	clip = d.slice(d.start, d.end);
	const r = spawnSync('/usr/bin/pbcopy', [], { input: clip, encoding: 'utf8' });
	if (r.status !== 0) {
		notice = l('localClip', 'Skopiowano do schowka edytora');
	}
	if (cut) {
		d.replace('');
	}
}
function run(action) {
	menu = -1;
	notice = '';
	const d = doc();
	d.typing = null;
	switch (action) {
		case 'new':
			blank();
			break;
		case 'open':
			prompt(labels.open, '', (s) => {
				if (s) {
					openFile(path.resolve(root, s));
				}
			});
			break;
		case 'save':
			if (!d.file && !d.pendingPath) {
				saveAs();
			} else {
				const first = !d.file;
				d.save(d.file || d.pendingPath);
				if (first) {
					tree.reveal(d.file);
					highlight(d);
				}
				notice = l('saved', 'Zapisano');
			}
			break;
		case 'saveAs':
			saveAs();
			break;
		case 'reload':
			if (d.file) {
				const load = () => d.load(fs.readFileSync(d.file));
				if (d.dirty) {
					confirm(l('reloadDiscard', 'Wczytać z dysku i porzucić zmiany?'), load);
				} else {
					load();
				}
			}
			break;
		case 'close':
			if (d.dirty) {
				confirm(l('closeDirty', 'Zamknąć kartę bez zapisu?'), closeTab);
			} else {
				closeTab();
			}
			break;
		case 'quit': {
			const dirty = tabs.filter((t) => t.dirty).length,
				panels = panelCount();
			if (dirty || panels) {
				confirm(
					l('exitConfirm', 'Zakończyć? Niezapisane karty: {0}. Otwarte terminale: {1}.', dirty, panels),
					finish
				);
			} else {
				finish();
			}
			break;
		}
		case 'undo':
			d.undo();
			break;
		case 'redo':
			d.undo(true);
			break;
		case 'copy':
			copy(false);
			break;
		case 'cut':
			copy(true);
			break;
		case 'paste': {
			const r = spawnSync('/usr/bin/pbpaste', [], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
			d.replace(r.status === 0 ? r.stdout : clip);
			break;
		}
		case 'all':
			d.anchor = 0;
			d.cursor = d.buffer.getLength();
			focus = 'editor';
			break;
		case 'tree':
			focus = focus === 'tree' ? 'editor' : 'tree';
			if (focus === 'tree') {
				tree.reload();
			}
			break;
		case 'tab':
			switchTab(active + 1);
			break;
		case 'find':
			prompt(labels.find, d.start !== d.end ? d.slice(d.start, d.end) : lastQuery, search);
			break;
		case 'next':
			if (lastQuery) {
				search(lastQuery);
			} else {
				run('find');
			}
			break;
		case 'line':
			prompt(labels.line, '', (v) => {
				if (/^[1-9]\d*$/.test(v)) {
					d.move(d.at(Number(v), 1));
					focus = 'editor';
				}
			});
			break;
		case 'shell':
		case 'codex':
		case 'claude':
			if (action !== 'shell' && !bridgeAddress) {
				bridgeAddress = editorBridge(data => {
					const diff = inspectFile(root, data, (file, line) => { openFile(file); doc().move(doc().at(line, 1)); });
					modal = diff ? { diff } : null;
					menu = -1; schedule();
				});
			}
			openPanel(labels[action], root, bridgeAddress);
			break;
		case 'help':
			modal = { title: labels.help, help: true };
			break;
		case 'menu':
			menu = 0;
			item = 0;
			break;
	}
}
function selectTree() {
	const row = tree.rows[tree.index];
	if (!row) {
		return;
	}
	if (row.directory) {
		tree.toggle(row);
	} else {
		openFile(row.file);
	}
}
function touch(x, y, w, h, fn) {
	hits.push({ x, y, w, h, fn });
}
function renderTree(s, width, body) {
	const accent = focus === 'tree' ? 'frame' : 'inactive';
	s.box(0, 1, width, body, l('project', 'Projekt'), 'tree', accent);
	s.put(1, 2, ' ' + (path.basename(root) || '/'), 'folder', width - 2);
	const count = Math.max(0, body - 3);
	tree.top = Math.max(0, Math.min(tree.top, tree.index));
	if (tree.index >= tree.top + count) {
		tree.top = Math.max(0, tree.index - count + 1);
	}
	for (let n = 0; n < count; n++) {
		const i = tree.top + n,
			row = tree.rows[i];
		if (!row) {
			break;
		}
		const selected = i === tree.index;
		const style = selected && focus === 'tree' ? 'selected' : row.directory ? 'folder' : 'tree';
		s.fill(1, 3 + n, width - 2, style);
		const marker = row.directory ? (tree.expanded.has(row.file) ? '▾ ' : '▸ ') : '  ';
		s.put(1, 3 + n, ' ' + ' '.repeat(row.depth * 2) + marker + row.name, style, width - 2);
		touch(1, 3 + n, width - 2, 1, () => {
			tree.index = i;
			focus = 'tree';
			selectTree();
		});
	}
}
function renderEditor(s, x, width, body) {
	const d = doc(),
		pos = d.position;
	const rows = Math.max(0, body - 3);
	const gutter = Math.min(8, String(d.buffer.getLineCount()).length + 2);
	const tx = x + 1 + gutter,
		room = Math.max(1, width - gutter - 2);
	s.box(x, 1, width, body, l('editor', 'Edytor'), 'code', focus === 'editor' ? 'frame' : 'inactive');
	let tabX = x + 1;
	let first = active,
		space = cells(doc().name) + 6;
	while (first > 0 && space + cells(tabs[first - 1].name) + 6 < width - 2) {
		first--;
		space += cells(tabs[first].name) + 6;
	}
	s.fill(tabX, 2, width - 2, 'tab');
	for (let n = first; n < tabs.length && tabX < x + width - 1; n++) {
		const t = tabs[n],
			label = ' ' + (t.dirty ? '● ' : '') + t.name + ' ';
		const end = s.put(tabX, 2, label, n === active ? 'currentTab' : 'tab', x + width - 1 - tabX);
		touch(tabX, 2, end - tabX, 1, () => switchTab(n));
		tabX = end + 1;
	}
	d.top = Math.max(1, Math.min(d.top, pos.lineNumber));
	if (pos.lineNumber >= d.top + rows) {
		d.top = Math.max(1, pos.lineNumber - rows + 1);
	}
	const current = d.buffer.getLineContent(pos.lineNumber);
	const column = cells(current.slice(0, pos.column - 1));
	d.left = Math.max(0, Math.min(d.left, column));
	if (column >= d.left + room) {
		d.left = column - room + 1;
	}
	if (!prepareTokens(d, d.top + rows - 1)) {
		schedule();
	}
	for (let n = 0; n < rows; n++) {
		const line = d.top + n,
			y = 3 + n;
		if (line > d.buffer.getLineCount()) {
			break;
		}
		const activeLine = line === pos.lineNumber && focus === 'editor';
		s.fill(x + 1, y, width - 2, activeLine ? 'codeActive' : 'code');
		s.put(x + 1, y, String(line).padStart(gutter - 1) + ' ', activeLine ? 'gutterActive' : 'gutter');
		const text = d.buffer.getLineContent(line),
			groups = d.cache[line - 1]?.tokens || [];
		const base = d.buffer.getOffsetAt(line, 1);
		let cell = 0,
			index = 0,
			group = 0;
		for (const ch of glyphs(text)) {
			const w = cellWidth(ch, cell);
			while (group + 1 < groups.length && index >= groups[group].endIndex) {
				group++;
			}
			if (cell >= d.left && cell + w <= d.left + room) {
				const color = groups[group] ? ink(groups[group].scopes) : 'code';
				const selected = base + index >= d.start && base + index < d.end;
				s.put(
					tx + cell - d.left,
					y,
					ch === '\t' ? ' '.repeat(w) : ch,
					color + (selected ? 'Select' : activeLine ? 'Active' : '')
				);
			}
			cell += w;
			index += ch.length;
			if (cell >= d.left + room) {
				break;
			}
		}
	}
	geometry = { tx, rows, room };
	if (focus === 'editor' && !modal && menu < 0) {
		caret = { x: tx + column - d.left, y: 3 + pos.lineNumber - d.top };
	}
	touch(x + 1, 3, width - 2, rows, (mx, my) => {
		const line = Math.min(d.buffer.getLineCount(), d.top + my - 3);
		const target = Math.max(0, d.left + mx - tx),
			text = d.buffer.getLineContent(line);
		let col = 0,
			index = 0;
		for (const ch of glyphs(text)) {
			const w = cellWidth(ch, col);
			if (col + w > target) {
				break;
			}
			col += w;
			index += ch.length;
		}
		focus = 'editor';
		d.move(d.at(line, index + 1));
	});
}
const helpText = [
	'F2  Zapisz       F3  Drzewo plików       F4  Szukaj',
	'F5  Zmień panel  F6  Następna karta      F10 Menu',
	'F7  Powłoka      F8  Codex               F9  Claude',
	'F12 Powiększ aktywny panel / przywróć podział',
	'Ctrl+P Otwórz plik   Ctrl+N Nowy   Ctrl+W Zamknij',
	'Ctrl+Z / Y Cofnij / Ponów    Ctrl+G Szukaj dalej',
	'Shift+strzałki Zaznacz       Ctrl+C / X / V Schowek',
	'Ctrl+Q Zakończ   Esc Wróć    Na Macu: Fn + klawisz F'
];
function render() {
	if (!tabs.length) {
		return;
	}
	const w = process.stdout.columns || 80,
		h = process.stdout.rows || 24;
	const s = new Screen(w, h);
	hits = [];
	caret = null;
	if (w < 32 || h < 8) {
		s.put(0, 0, 'Kobalt 16 · powiększ terminal', 'menu');
		previous = s.flush(previous, null);
		return;
	}
	s.fill(0, 0, w, 'menu');
	let mx = s.put(0, 0, ' KOBALT 16 ', 'brand');
	const menuX = [];
	for (const [i, [name]] of menus.entries()) {
		menuX.push(mx);
		const end = s.put(mx, 0, ' ' + name + ' ', i === menu ? 'selected' : 'menu');
		touch(mx, 0, end - mx, 1, () => {
			menu = menu === i ? -1 : i;
			item = 0;
		});
		mx = end;
	}
	const treeW = w >= 72 ? Math.min(32, Math.max(20, Math.floor(w * 0.23))) : focus === 'tree' ? w : 0;
	const body = h - 3;
	if (treeW) {
		renderTree(s, treeW, body);
	}
	if (w - treeW >= 20) {
		renderEditor(s, treeW, w - treeW, body);
	}
	const d = doc();
	const pos = d.position;
	s.fill(0, h - 2, w, 'status');
	const status =
		' ' +
		(d.lang || 'TXT') +
		'  ' +
		(d.eol === '\r\n' ? 'CRLF' : d.eol === '\r' ? 'CR' : 'LF') +
		'  ' +
		pos.lineNumber +
		':' +
		pos.column +
		' ';
	const statusText =
		notice ||
		(d.conflict
			? l('changed', 'Plik zmienił się na dysku')
			: d.dirty
				? l('dirty', 'Zmieniony')
				: d.file
					? path.relative(root, d.file)
					: l('chooseFile', 'Enter otwiera plik · Ctrl+N tworzy nowy'));
	s.put(0, h - 2, ' ' + statusText, d.conflict ? 'alert' : 'status', Math.max(1, w - cells(status)));
	s.put(w - cells(status), h - 2, status, 'status');
	s.fill(0, h - 1, w, 'menu');
	let fx = 0;
	for (const [key, cmd, label] of bar) {
		if (w < 94 && ['help', 'tab'].includes(cmd)) {
			continue;
		}
		const start = fx;
		fx = s.put(fx, h - 1, ' ' + key, 'hot');
		fx = s.put(fx, h - 1, ' ' + label, 'menu');
		touch(start, h - 1, fx - start, 1, () => run(cmd));
	}
	if (menu >= 0) {
		const items = menus[menu][1],
			width = Math.min(29, w),
			x = Math.max(0, Math.min(menuX[menu], w - width));
		s.box(x, 1, width, items.length + 2, '', 'dialog', 'dialog');
		for (const [i, cmd] of items.entries()) {
			const style = i === item ? 'selected' : 'dialog';
			s.fill(x + 1, 2 + i, width - 2, style);
			s.put(x + 2, 2 + i, labels[cmd], style, width - 7);
			s.put(x + width - 5, 2 + i, shortcuts[cmd] || '', style, 4);
			touch(x + 1, 2 + i, width - 2, 1, () => run(cmd));
		}
	}
	if (modal?.diff) {
		drawPreview(s, modal.diff);
	} else if (modal) {
		const width = Math.min(w - 2, modal.help ? 65 : Math.max(44, Math.min(76, cells(modal.title) + 6)));
		const mHeight = modal.help ? Math.min(h, helpText.length + 3) : 5;
		const x = Math.floor((w - width) / 2),
			y = Math.floor((h - mHeight) / 2);
		s.box(x, y, width, mHeight, modal.help ? modal.title : '', 'dialog', 'dialog');
		if (modal.help) {
			for (let i = 0; i < Math.min(helpText.length, mHeight - 2); i++) {
				s.put(x + 2, y + 1 + i, helpText[i], 'dialog', width - 4);
			}
		} else {
			s.put(x + 2, y + 1, modal.title, 'dialog', width - 4);
			if (modal.confirm) {
				s.put(x + 2, y + 3, 'T / Y  Tak      Esc / N  Anuluj', 'hot', width - 4);
			} else {
				s.fill(x + 2, y + 2, width - 4, 'field');
				const before = modal.value.slice(0, modal.caret);
				const parts = Array.from(glyphs(before));
				let len = cells(before);
				while (len > width - 5 && parts.length) {
					len -= cellWidth(parts.shift());
				}
				s.put(x + 2, y + 2, parts.join('') + modal.value.slice(modal.caret), 'field', width - 4);
				s.put(x + 2, y + 3, 'Enter  OK     Esc  Anuluj', 'dialog', width - 4);
				caret = { x: x + 2 + len, y: y + 2 };
			}
		}
	}
	previous = s.flush(previous, caret);
}
function modalKey(str, key) {
	const m = modal;
	if (m.diff) { previewKey(m.diff, key, Math.max(1, process.stdout.rows - 6), () => modal = null); return; }
	if (key.name === 'escape') {
		modal = null;
		return;
	}
	if (m.help) {
		if (['return', 'space', 'f1'].includes(key.name)) {
			modal = null;
		}
		return;
	}
	if (m.confirm) {
		if (['t', 'y'].includes(key.name)) {
			modal = null;
			m.submit();
		} else if (['n', 'return'].includes(key.name)) {
			modal = null;
		}
		return;
	}
	if (key.name === 'return') {
		modal = null;
		m.submit(m.value);
		return;
	}
	if (key.ctrl && key.name === 'u') {
		m.value = '';
		m.caret = 0;
		return;
	}
	const parts = graphemes.segment(m.value);
	const back = m.caret ? (parts.containing(m.caret - 1)?.index ?? 0) : 0;
	const ahead =
		m.caret < m.value.length ? m.caret + (parts.containing(m.caret)?.segment.length ?? 1) : m.caret;
	switch (key.name) {
		case 'left':
			m.caret = back;
			break;
		case 'right':
			m.caret = ahead;
			break;
		case 'home':
			m.caret = 0;
			break;
		case 'end':
			m.caret = m.value.length;
			break;
		case 'backspace':
			m.value = m.value.slice(0, back) + m.value.slice(m.caret);
			m.caret = back;
			break;
		case 'delete':
			m.value = m.value.slice(0, m.caret) + m.value.slice(ahead);
			break;
		default:
			if (!key.ctrl && !key.meta && str && !/[\x00-\x1f\x7f]/.test(str)) {
				pasteText(str);
			}
	}
}
function pasteText(text) {
	if (modal) {
		if (modal.value !== undefined) {
			text = text.replace(/[\x00-\x1f\x7f]/g, '');
			modal.value = modal.value.slice(0, modal.caret) + text + modal.value.slice(modal.caret);
			modal.caret += text.length;
		}
	} else if (menu < 0 && focus === 'editor') {
		doc().replace(text);
	}
}
function treeKey(key) {
	const row = tree.rows[tree.index];
	switch (key.name) {
		case 'up':
			tree.index = Math.max(0, tree.index - 1);
			break;
		case 'down':
			tree.index = Math.min(Math.max(0, tree.rows.length - 1), tree.index + 1);
			break;
		case 'pageup':
			tree.index = Math.max(0, tree.index - 10);
			break;
		case 'pagedown':
			tree.index = Math.min(Math.max(0, tree.rows.length - 1), tree.index + 10);
			break;
		case 'home':
			tree.index = 0;
			break;
		case 'end':
			tree.index = Math.max(0, tree.rows.length - 1);
			break;
		case 'escape':
		case 'tab':
			focus = 'editor';
			break;
		case 'return':
			selectTree();
			break;
		case 'right':
			if (row?.directory) {
				if (!tree.expanded.has(row.file)) {
					tree.toggle(row);
				} else if (tree.rows[tree.index + 1]?.depth > row.depth) {
					tree.index++;
				}
			} else if (row) {
				openFile(row.file);
			}
			break;
		case 'left':
			if (row?.directory && tree.expanded.has(row.file)) {
				tree.toggle(row);
			} else if (row) {
				const i = tree.rows.findIndex((r) => r.file === path.dirname(row.file));
				if (i >= 0) {
					tree.index = i;
				}
			}
			break;
	}
}
const fnKeys = {
	f1: 'help',
	f2: 'save',
	f3: 'tree',
	f4: 'find',
	f6: 'tab',
	f7: 'shell',
	f8: 'codex',
	f9: 'claude',
	f10: 'menu'
};
const ctrlKeys = {
	a: 'all',
	c: 'copy',
	f: 'find',
	g: 'next',
	l: 'line',
	n: 'new',
	p: 'open',
	q: 'quit',
	s: 'save',
	v: 'paste',
	w: 'close',
	x: 'cut',
	y: 'redo',
	z: 'undo'
};
function onKey(str, key) {
	if (modal) {
		modalKey(str, key);
		return;
	}
	if (menu >= 0) {
		const items = menus[menu][1];
		if (key.name === 'up' || key.name === 'down') {
			item = (item + (key.name === 'up' ? -1 : 1) + items.length) % items.length;
		} else if (key.name === 'left' || key.name === 'right') {
			menu = (menu + (key.name === 'left' ? -1 : 1) + menus.length) % menus.length;
			item = 0;
		} else if (key.name === 'return') {
			run(items[item]);
		} else if (key.name === 'escape' || key.name === 'f10') {
			menu = -1;
		}
		return;
	}
	if (fnKeys[key.name]) {
		run(fnKeys[key.name]);
		return;
	}
	if (key.ctrl && ctrlKeys[key.name]) {
		run(ctrlKeys[key.name]);
		return;
	}
	if (focus === 'tree') {
		treeKey(key);
		return;
	}
	const d = doc(),
		pos = d.position,
		page = Math.max(1, (geometry?.rows || 10) - 1);
	switch (key.name) {
		case 'left':
		case 'right': {
			const left = key.name === 'left';
			d.move(
				d.start !== d.end && !key.shift && !key.ctrl
					? left
						? d.start
						: d.end
					: d.step(left ? -1 : 1, key.ctrl || key.meta),
				key.shift
			);
			break;
		}
		case 'up':
		case 'down':
		case 'pageup':
		case 'pagedown': {
			const delta = { up: -1, down: 1, pageup: -page, pagedown: page }[key.name];
			d.move(d.at(pos.lineNumber + delta, pos.column), key.shift);
			break;
		}
		case 'home':
			d.move(key.ctrl ? 0 : d.at(pos.lineNumber, 1), key.shift);
			break;
		case 'end':
			d.move(key.ctrl ? d.buffer.getLength() : d.at(pos.lineNumber, Infinity), key.shift);
			break;
		case 'backspace':
		case 'delete':
			if (d.start === d.end) {
				d.move(d.step(key.name === 'backspace' ? -1 : 1), true);
			}
			d.replace('');
			break;
		case 'return':
			d.replace('\n');
			break;
		case 'tab':
			d.replace('\t');
			break;
		case 'escape':
			d.move(d.cursor);
			break;
		default:
			if (!key.ctrl && !key.meta && str && !/[\x00-\x1f\x7f-\x9f]/.test(str)) {
				d.replace(str, true);
			}
	}
}
function mouse(code, x, y, down) {
	if (!down || modal) {
		return;
	}
	if (code === 64 || code === 65) {
		if (menu >= 0) {
			return;
		}
		const delta = code === 64 ? -3 : 3;
		if (geometry && x >= geometry.tx - 4) {
			const d = doc(),
				p = d.position;
			d.move(d.at(p.lineNumber + delta, p.column));
		} else {
			tree.index = Math.max(0, Math.min(tree.rows.length - 1, tree.index + delta));
		}
		return;
	}
	if ((code & 3) !== 0) {
		return;
	}
	const hit = hits.findLast((hit) => x >= hit.x && x < hit.x + hit.w && y >= hit.y && y < hit.y + hit.h);
	if (hit) {
		hit.fn(x, y);
	} else {
		menu = -1;
	}
}
let restored = false;
function restore() {
	if (restored) {
		return;
	}
	restored = true;
	process.stdout.write('\x1b[?1000l\x1b[?1006l\x1b[?2004l\x1b[?7h\x1b[0 q\x1b[0m\x1b[?25h\x1b[?1049l');
	if (process.stdin.isTTY) {
		process.stdin.setRawMode(false);
	}
}
process.on('exit', restore);
process.once('SIGTERM', () => process.exit(0));
process.once('SIGHUP', () => process.exit(0));
blank();
focus = 'tree';
for (const filename of process.argv.slice(3)) {
	try {
		if (!fs.existsSync(filename)) {
			const d = doc().file || doc().pendingPath || doc().dirty ? blank() : doc();
			d.pendingPath = filename;
			focus = 'editor';
		} else {
			openFile(filename);
		}
	} catch (error) {
		notice = error.message;
	}
}
process.stdout.write('\x1b[?1049h\x1b[?7l\x1b[?2004h\x1b[?1000h\x1b[?1006h');
input(
	(s, k) => attempt(() => onKey(s, k)),
	(s) => attempt(() => pasteText(s)),
	(...args) => attempt(() => mouse(...args))
);
process.stdout.on('resize', () => {
	previous = null;
	schedule();
});
setInterval(() => {
	const d = doc(),
		before = d.signature,
		conflict = d.conflict;
	d.refresh();
	if (d.signature !== before || d.conflict !== conflict) {
		schedule();
	}
}, 850).unref();
render();
grammars(repository)
	.then((resolve) => {
		syntax = resolve;
		tabs.forEach(highlight);
	})
	.catch((error) => {
		notice = error.message;
		schedule();
	});
