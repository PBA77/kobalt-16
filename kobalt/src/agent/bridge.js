/* Copyright (c) Microsoft Corporation and Kobalt contributors. Licensed under the MIT License. */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

export function editorBridge(open) {
	const tmp = Buffer.byteLength(os.tmpdir()) < 65 ? os.tmpdir() : '/tmp';
	const dir = fs.mkdtempSync(path.join(tmp, 'k16-'));
	const address = path.join(dir, 'editor.sock');
	const server = net.createServer({ allowHalfOpen: true }, (socket) => {
		let text = '',
			bytes = 0;
		socket.setEncoding('utf8');
		socket.on('error', () => {});
		socket.on('data', (part) => {
			bytes += Buffer.byteLength(part);
			if (bytes > 16 * 1024 * 1024) {
				socket.destroy();
				return;
			}
			text += part;
		});
		socket.on('end', () => {
			try {
				open(JSON.parse(text));
				socket.end(JSON.stringify({ ok: true }));
			} catch (error) {
				socket.end(JSON.stringify({ error: error.message }));
			}
		});
	});
	server.listen(address);
	process.once('exit', () => {
		server.close();
		try {
			fs.unlinkSync(address);
		} catch {}
		try {
			fs.rmdirSync(dir);
		} catch {}
	});
	return address;
}

export function preview(address, file) {
	return new Promise((resolve, reject) => {
		const socket = net.createConnection(address);
		let result = '';
		socket.setEncoding('utf8');
		socket.on('error', reject);
		socket.on('data', (part) => (result += part));
		socket.once('connect', () =>
			socket.end(JSON.stringify({ file: file.file, patch: file.patch, line: file.line }))
		);
		socket.once('end', () => {
			try {
				const r = JSON.parse(result);
				if (!r.ok) {
					throw Error(r.error);
				}
				resolve();
			} catch (e) {
				reject(e);
			}
		});
	});
}
