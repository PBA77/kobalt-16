/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
	PieceTreeBase,
	StringBuffer,
	createLineStartsFast
} from '../../src/vs/editor/common/model/pieceTreeTextBuffer/pieceTreeBase.ts';
import { Range } from '../../src/vs/editor/common/core/range.ts';
import { localize as l } from '../../src/vs/nls.ts';

const segmenter = new Intl.Segmenter();
const stamp = (stat) => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join('/');

export class Document {
	constructor(filename = null) {
		this.file = filename;
		this.pendingPath = null;
		this.cursor = 0;
		this.anchor = 0;
		this.top = 1;
		this.left = 0;
		this.cache = [];
		this.load(filename ? fs.readFileSync(filename) : Buffer.alloc(0));
	}

	load(bytes) {
		const bom = bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191]));
		const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
			bytes.subarray(bom ? 3 : 0)
		);
		if (text.includes('\0')) {
			throw Error(l('binary', 'Plik binarny'));
		}
		this.bom = bom;
		this.eol = text.match(/\r\n|\n|\r/)?.[0] ?? '\n';
		this.buffer = new PieceTreeBase(
			[new StringBuffer(text, createLineStartsFast(text))],
			this.eol === '\r\n' ? '\r\n' : '\n',
			false
		);
		this.cursor = Math.min(this.cursor, this.buffer.getLength());
		this.anchor = this.cursor;
		this.history = [];
		this.typing = null;
		this.redos = [];
		this.revision = this.saved = this.next = 0;
		this.disk = bytes;
		this.signature = this.file ? stamp(fs.statSync(this.file)) : '';
		this.conflict = false;
		this.cache.length = 0;
	}

	get dirty() {
		return this.saved !== this.revision;
	}
	get name() {
		return this.file || this.pendingPath
			? path.basename(this.file || this.pendingPath)
			: l('untitled', 'Bez nazwy');
	}
	get position() {
		return this.buffer.getPositionAt(this.cursor);
	}
	get start() {
		return Math.min(this.cursor, this.anchor);
	}
	get end() {
		return Math.max(this.cursor, this.anchor);
	}

	slice(start, end) {
		const a = this.buffer.getPositionAt(start),
			b = this.buffer.getPositionAt(end);
		return this.buffer.getValueInRange(new Range(a.lineNumber, a.column, b.lineNumber, b.column));
	}

	move(offset, select = false) {
		this.typing = null;
		this.cursor = Math.max(0, Math.min(this.buffer.getLength(), offset));
		if (!select) {
			this.anchor = this.cursor;
		}
	}

	at(line, column) {
		line = Math.max(1, Math.min(this.buffer.getLineCount(), line));
		const text = this.buffer.getLineContent(line);
		const clamped = Math.max(0, Math.min(text.length, column - 1));
		const index =
			clamped === text.length ? clamped : (segmenter.segment(text).containing(clamped)?.index ?? 0);
		return this.buffer.getOffsetAt(line, index + 1);
	}

	step(direction, word = false) {
		const { lineNumber, column } = this.position;
		const text = this.buffer.getLineContent(lineNumber),
			index = column - 1;
		if (direction < 0 && !index) {
			return lineNumber === 1 ? 0 : this.at(lineNumber - 1, Infinity);
		}
		if (direction > 0 && index >= text.length) {
			return lineNumber === this.buffer.getLineCount() ? this.cursor : this.at(lineNumber + 1, 1);
		}
		if (word) {
			const match =
				direction < 0
					? text.slice(0, index).match(/(?:[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]+)?\s*$/u)
					: text.slice(index).match(/^\s*(?:[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]+)/u);
			if (match?.[0]) {
				return this.cursor + direction * match[0].length;
			}
		}
		const part = segmenter.segment(text).containing(direction < 0 ? index - 1 : index);
		return this.at(lineNumber, part.index + 1 + (direction > 0 ? part.segment.length : 0));
	}

	apply(start, length, insert) {
		const line = this.buffer.getPositionAt(start).lineNumber;
		this.cache.length = Math.min(this.cache.length, line - 1);
		if (length) {
			this.buffer.delete(start, length);
		}
		if (insert) {
			this.buffer.insert(start, insert);
		}
		this.move(start + insert.length);
	}

	replace(value, typing = false) {
		const after = value.replace(/\r\n|\r|\n/g, this.eol);
		const start = this.start,
			before = this.slice(start, this.end);
		if (before === after) {
			this.move(start + after.length);
			return;
		}
		const previous = this.typing;
		const time = Date.now();
		const append =
			typing &&
			!before &&
			previous &&
			time - previous.time < 900 &&
			previous.edit.start + previous.edit.after.length === start &&
			this.revision !== this.saved;
		const edit = {
			start,
			before,
			after,
			prev: this.revision,
			next: ++this.next,
			anchor: this.anchor,
			cursor: this.cursor
		};
		this.apply(start, before.length, after);
		this.revision = edit.next;
		if (append) {
			previous.edit.after += after;
			previous.edit.next = edit.next;
			this.typing = { edit: previous.edit, time };
		} else {
			this.history.push(edit);
			this.typing = typing && !before ? { edit, time } : null;
		}
		this.redos.length = 0;
	}

	undo(redo = false) {
		const source = redo ? this.redos : this.history;
		const edit = source.pop();
		if (!edit) {
			return;
		}
		this.apply(edit.start, (redo ? edit.before : edit.after).length, redo ? edit.after : edit.before);
		if (!redo) {
			this.anchor = edit.anchor;
			this.cursor = edit.cursor;
		}
		this.revision = redo ? edit.next : edit.prev;
		(redo ? this.history : this.redos).push(edit);
	}

	refresh() {
		if (!this.file) {
			return;
		}
		try {
			const sig = stamp(fs.statSync(this.file));
			if (sig === this.signature) {
				return;
			}
			const bytes = fs.readFileSync(this.file);
			if (bytes.equals(this.disk)) {
				this.signature = sig;
				this.conflict = false;
			} else if (this.dirty) {
				this.conflict = true;
			} else {
				this.load(bytes);
			}
		} catch {
			this.conflict = true;
		}
	}

	save(destination = this.file) {
		const bytes = Buffer.from((this.bom ? '\uFEFF' : '') + this.buffer.getLinesRawContent());
		if (destination !== this.file || !this.file) {
			fs.writeFileSync(destination, bytes, { flag: 'wx' });
			this.file = fs.realpathSync(destination);
			this.pendingPath = null;
		} else {
			const changed = () => !fs.existsSync(destination) || !fs.readFileSync(destination).equals(this.disk);
			const check = () => {
				if (changed()) {
					this.conflict = true;
					throw Error(l('conflict', 'Plik zmienił się na dysku. Wybierz Zapisz jako lub Wczytaj ponownie.'));
				}
			};
			check();
			if (this.dirty) {
				fs.accessSync(destination, fs.constants.W_OK);
				const temp = path.join(path.dirname(destination), '.kobalt-' + randomUUID());
				try {
					fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 });
					fs.chmodSync(temp, fs.statSync(destination).mode & 0o777);
					check();
					fs.renameSync(temp, destination);
				} finally {
					if (fs.existsSync(temp)) {
						fs.unlinkSync(temp);
					}
				}
			}
		}
		this.disk = bytes;
		this.signature = stamp(fs.statSync(this.file));
		this.saved = this.revision;
		this.conflict = false;
	}
}
