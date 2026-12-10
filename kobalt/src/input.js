/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import { PassThrough } from 'node:stream';
import { emitKeypressEvents } from 'node:readline';

export function input(onKey, onPaste, onMouse) {
	const keys = new PassThrough();
	emitKeypressEvents(keys, { escapeCodeTimeout: 45 });
	keys.on('keypress', (str, key) => {
		if (key) {
			onKey(str || '', key);
		}
	});
	const start = '\x1b[200~',
		end = '\x1b[201~',
		mouse = '\x1b[<';
	let pending = '',
		paste = null,
		timer;
	function consume(force) {
		clearTimeout(timer);
		while (pending) {
			if (paste !== null) {
				const stop = pending.indexOf(end);
				if (stop < 0) {
					const safe = Math.max(0, pending.length - end.length + 1);
					paste += pending.slice(0, safe);
					pending = pending.slice(safe);
					return;
				}
				paste += pending.slice(0, stop);
				pending = pending.slice(stop + end.length);
				onPaste(paste);
				paste = null;
				continue;
			}
			if (pending.startsWith(start)) {
				pending = pending.slice(start.length);
				paste = '';
				continue;
			}
			const report = /^\x1b\[<(\d+);(\d+);(\d+)([mM])/.exec(pending);
			if (report) {
				onMouse(Number(report[1]), Number(report[2]) - 1, Number(report[3]) - 1, report[4] === 'M');
				pending = pending.slice(report[0].length);
				continue;
			}
			if (
				!force &&
				(start.startsWith(pending) || mouse.startsWith(pending) || /^\x1b\[<[\d;]*$/.test(pending))
			) {
				timer = setTimeout(() => consume(true), 45);
				return;
			}
			const next = pending.indexOf('\x1b', 1);
			const cut = next < 0 ? pending.length : next;
			keys.write(pending.slice(0, cut));
			pending = pending.slice(cut);
		}
	}
	process.stdin.setRawMode(true);
	process.stdin.setEncoding('utf8');
	process.stdin.on('data', (chunk) => {
		pending += chunk;
		consume(false);
	});
	process.stdin.resume();
}
