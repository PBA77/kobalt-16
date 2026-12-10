/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import stringWidth from 'string-width';
export const graphemes = new Intl.Segmenter();
const colors = {
	menu: [17, 252],
	hot: [88, 252],
	brand: [229, 18],
	desk: [147, 17],
	frame: [87, 19],
	inactive: [111, 18],
	tree: [153, 18],
	folder: [123, 18],
	selected: [17, 117],
	tab: [153, 17],
	currentTab: [229, 19],
	code: [229, 19],
	comment: [87, 19],
	keyword: [231, 19],
	string: [156, 19],
	number: [222, 19],
	gutter: [111, 19],
	status: [153, 17],
	alert: [224, 52],
	removed: [217, 19],
	dialog: [17, 252],
	field: [229, 18]
};
const styles = {};
for (const [name, [fg, bg]] of Object.entries(colors)) {
	for (const [key, back] of [
		[name, bg],
		[name + 'Active', 20],
		[name + 'Select', 60]
	]) {
		styles[key] = '\x1b[38;5;' + fg + ';48;5;' + back + 'm';
	}
}

export function glyphs(text) {
	if (/^[\x20-\x7e]*$/.test(text)) {
		return text;
	}
	return Array.from(graphemes.segment(text), (item) => item.segment);
}
export function cellWidth(ch, column = 0) {
	if (ch === '\t') {
		return 4 - (column % 4);
	}
	if (ch.length === 1 && ch.charCodeAt(0) < 127) {
		return 1;
	}
	return Math.max(1, stringWidth(ch));
}
export function cells(text) {
	let width = 0;
	for (const ch of glyphs(text)) {
		width += cellWidth(ch, width);
	}
	return width;
}
export class Screen {
	constructor(width, height) {
		this.width = width;
		this.height = height;
		this.rows = Array.from({ length: height }, () => Array(width).fill(null));
	}
	put(x, y, text, style = 'code', limit = this.width - x) {
		if (y < 0 || y >= this.height) {
			return x;
		}
		const right = Math.min(this.width, x + limit);
		for (let ch of glyphs(text)) {
			const w = cellWidth(ch, x);
			if (x + w > right) {
				break;
			}
			if (x >= 0) {
				if (/[\u0000-\u001f\u007f-\u009f]/.test(ch)) {
					ch = ch === '\t' ? ' '.repeat(w) : '·';
				}
				this.rows[y][x] = [ch, style];
				for (let n = 1; n < w; n++) {
					this.rows[y][x + n] = ['', style];
				}
			}
			x += w;
		}
		return x;
	}
	fill(x, y, width, style) {
		this.put(x, y, ' '.repeat(Math.max(0, width)), style);
	}
	box(x, y, width, height, title, body = 'tree', edge = 'frame') {
		if (width < 2 || height < 2) {
			return;
		}
		this.put(x, y, '╔' + '═'.repeat(width - 2) + '╗', edge);
		this.put(x, y + height - 1, '╚' + '═'.repeat(width - 2) + '╝', edge);
		if (title) {
			this.put(x + 2, y, ' ' + title + ' ', edge, width - 4);
		}
		for (let i = 1; i < height - 1; i++) {
			this.put(x, y + i, '║', edge);
			this.fill(x + 1, y + i, width - 2, body);
			this.put(x + width - 1, y + i, '║', edge);
		}
	}
	flush(old, cursor) {
		const lines = [],
			out = ['\x1b[?25l'];
		for (let y = 0; y < this.height; y++) {
			let line = '',
				style = '';
			for (const cell of this.rows[y]) {
				const [ch, next] = cell ?? [' ', 'desk'];
				if (style !== next) {
					line += styles[next];
					style = next;
				}
				line += ch;
			}
			lines.push(line);
			if (line !== old?.[y]) {
				out.push('\x1b[' + (y + 1) + ';1H', line);
			}
		}
		if (cursor && cursor.x >= 0 && cursor.x < this.width && cursor.y >= 0 && cursor.y < this.height) {
			out.push('\x1b[' + (cursor.y + 1) + ';' + (cursor.x + 1) + 'H\x1b[2 q\x1b[?25h');
		}
		process.stdout.write(out.join(''));
		return lines;
	}
}
