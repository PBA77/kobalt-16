/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import fs from 'node:fs';
import path from 'node:path';
import { projectPath } from './chat.js';

export function inspectFile(root, data, open) {
	const file = projectPath(root, data.file);
	if (!file) {
		throw Error('Plik jest poza projektem.');
	}
	const patch = typeof data.patch === 'string' ? data.patch : '';
	const lines = patch.split('\n');
	let line = Math.max(1, Number(data.line) || 1);
	const hunk = lines.findIndex((row) => /^@@ -\d+(?:,\d+)? \+\d+/.test(row));
	if (hunk >= 0) {
		line = Number(/ \+(\d+)/.exec(lines[hunk])[1]);
		for (let i = hunk + 1; i < lines.length && lines[i].startsWith(' '); i++) {
			line++;
		}
		line = Math.max(1, line);
	}
	const go = () => {
		const safe = projectPath(root, file);
		if (!safe) {
			throw Error('Plik jest poza projektem.');
		}
		open(safe, line);
	};
	if (!patch) {
		go();
		return null;
	}
	return { file, title: path.relative(root, file), lines, go, offset: 0, left: 0 };
}

export function drawPreview(s, view) {
	const { width: w, height: h } = s;
	const height = h - 2,
		visible = Math.max(1, height - 3);
	view.offset = Math.max(0, Math.min(view.offset, view.lines.length - visible));
	s.box(0, 1, w, height, 'Zmiany · ' + view.title, 'code', 'frame');
	for (let n = 0; n < visible; n++) {
		const line = view.lines[view.offset + n];
		if (line === undefined) {
			break;
		}
		const style = line.startsWith('@@')
			? 'comment'
			: line.startsWith('+')
				? 'string'
				: line.startsWith('-')
					? 'removed'
					: 'code';
		s.put(2, 2 + n, line.slice(view.left), style, w - 4);
	}
	const hint =
		(fs.existsSync(view.file) ? 'Enter Plik   ' : '') + '↑↓ Przewiń   ←→ Poziomo   F5 Agent   Esc Zamknij';
	s.put(2, h - 3, hint, 'currentTab', w - 4);
}
export function previewKey(view, key, rows, close) {
	switch (key.name) {
		case 'escape':
			close();
			break;
		case 'return':
			if (fs.existsSync(view.file)) {
				view.go();
				close();
			}
			break;
		case 'up':
			view.offset--;
			break;
		case 'down':
			view.offset++;
			break;
		case 'pageup':
			view.offset -= rows;
			break;
		case 'pagedown':
			view.offset += rows;
			break;
		case 'home':
			view.offset = 0;
			break;
		case 'end':
			view.offset = view.lines.length;
			break;
		case 'left':
			view.left = Math.max(0, view.left - 8);
			break;
		case 'right':
			view.left += 8;
			break;
	}
}
