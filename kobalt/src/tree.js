/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import fs from 'node:fs';
import path from 'node:path';

export class Tree {
	constructor(root) {
		this.root = root;
		this.expanded = new Set([root]);
		this.index = 0;
		this.top = 0;
		this.reload();
	}
	reload() {
		const selected = this.rows?.[this.index]?.file;
		this.rows = [];
		const visit = (dir, depth) => {
			let entries;
			try {
				entries = fs.readdirSync(dir, { withFileTypes: true });
			} catch {
				return;
			}
			entries.sort(
				(a, b) =>
					Number(b.isDirectory()) - Number(a.isDirectory()) ||
					a.name.localeCompare(b.name, 'pl', { numeric: true })
			);
			for (const entry of entries) {
				const file = path.join(dir, entry.name);
				const directory = entry.isDirectory();
				this.rows.push({ file, directory, name: entry.name, depth });
				if (directory && this.expanded.has(file)) {
					visit(file, depth + 1);
				}
			}
		};
		visit(this.root, 0);
		const i = this.rows.findIndex((row) => row.file === selected);
		this.index = i >= 0 ? i : Math.max(0, Math.min(this.index, this.rows.length - 1));
	}
	toggle(row) {
		if (this.expanded.has(row.file)) {
			this.expanded.delete(row.file);
		} else {
			this.expanded.add(row.file);
		}
		this.reload();
	}
	reveal(file) {
		const rel = path.relative(this.root, file);
		if (rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
			return;
		}
		for (
			let dir = path.dirname(file);
			dir !== this.root && dir !== path.dirname(dir);
			dir = path.dirname(dir)
		) {
			this.expanded.add(dir);
		}
		this.reload();
		const index = this.rows.findIndex((row) => row.file === file);
		if (index >= 0) {
			this.index = index;
		}
	}
}
