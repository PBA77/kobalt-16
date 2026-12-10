/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { localize as l } from '../../src/vs/nls.ts';

const editor = process.env.TMUX_PANE;
const tmux = (...args) =>
	execFileSync('tmux', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
export function panelCount() {
	return tmux('list-panes', '-s', '-t', editor, '-F', '#{pane_id}').split('\n').length - 1;
}
export function openPanel(role, root, address, target = editor) {
	const program = role === 'Shell' ? process.env.SHELL || '/bin/sh' : role.toLowerCase();
	const exists = (process.env.PATH || '').split(':').some((dir) => {
		try {
			fs.accessSync(path.resolve(dir, program), fs.constants.X_OK);
			return true;
		} catch {
			return false;
		}
	});
	if (!exists) {
		throw Error(l('missingCli', 'Brak programu {0} w PATH.', program));
	}
	const list = tmux('list-panes', '-s', '-t', target, '-F', '#{pane_id} #{window_id} #{@kobalt_role}')
		.split('\n')
		.map((s) => s.split(' '));
	const win = list.find(([id]) => id === target)[1];
	const visible = list.find(([id, window]) => window === win && id !== target);
	const existing = list.find(([, , label]) => label === role);
	if (existing && visible?.[0] === existing[0]) {
		tmux('select-pane', '-t', existing[0]);
		return;
	}
	if (visible) {
		tmux('break-pane', '-d', '-s', visible[0]);
	}
	tmux('set-option', '-p', '-t', target, '@kobalt_role', 'Edytor');
	tmux('set-window-option', '-t', target, 'pane-border-status', 'top');
	if (existing) {
		tmux('join-pane', '-v', '-l', '45%', '-s', existing[0], '-t', target);
	} else {
		const agentEntry = fileURLToPath(
			new URL(
				import.meta.url.endsWith('/agent/pane.mjs') ? './pane.mjs' : './agent/pane.mjs',
				import.meta.url
			)
		);
		const command =
			role === 'Shell' ? [program, '-i'] : [process.execPath, agentEntry, role, root, address, target];
		const pane = tmux(
			'split-window',
			'-v',
			'-l',
			'45%',
			'-t',
			target,
			'-c',
			root,
			'-P',
			'-F',
			'#{pane_id}',
			'--',
			...command
		);
		tmux('set-option', '-p', '-t', pane, '@kobalt_role', role);
	}
}
export function endSession() {
	tmux('kill-session', '-t', editor);
}
