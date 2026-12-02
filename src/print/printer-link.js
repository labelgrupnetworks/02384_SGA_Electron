'use strict';

const http = require('node:http');
const net = require('node:net');
const ipp = require('./ipp');

const CONNECT_TIMEOUT_MS = 5000;
const IO_TIMEOUT_MS = 30000;
const DEFAULT_IPP_PATH = '/ipp/print';

class PrintError extends Error {
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}

// Jobs to the same destination go one after another so they never interleave.
const queues = new Map();

function serialized(host, port, task) {
    const key = `${host}:${port}`;
    const run = (queues.get(key) ?? Promise.resolve()).catch(() => {}).then(task);
    queues.set(key, run);
    run.finally(() => { if (queues.get(key) === run) queues.delete(key); }).catch(() => {});
    return run;
}

function clampCopies(copies) {
    return Math.min(99, Math.max(1, Number.parseInt(copies, 10) || 1));
}

function sendRaw({ host, port, payload, copies = 1 }) {
    return serialized(host, port, () => new Promise((resolve, reject) => {
        const socket = net.createConnection({ host, port });
        let settled = false;
        const finish = (error) => {
            if (settled) return;
            settled = true;
            socket.destroy();
            error ? reject(error) : resolve();
        };
        socket.setTimeout(CONNECT_TIMEOUT_MS, () => finish(new PrintError('timeout', `Tiempo de espera agotado con ${host}:${port}`)));
        socket.on('error', (e) => finish(new PrintError('connect', e.message || `No se pudo conectar con ${host}:${port}`)));
        socket.on('connect', () => {
            socket.setTimeout(IO_TIMEOUT_MS);
            const data = Buffer.concat(Array.from({ length: clampCopies(copies) }, () => payload));
            socket.end(data, () => finish());
        });
    }));
}

function postIpp({ host, port, path, body }) {
    return new Promise((resolve, reject) => {
        const request = http.request({
            host, port, path, method: 'POST', timeout: IO_TIMEOUT_MS,
            headers: { 'Content-Type': 'application/ipp', 'Content-Length': body.length },
        }, (response) => {
            const chunks = [];
            response.on('data', (c) => chunks.push(c));
            response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks) }));
        });
        request.on('timeout', () => request.destroy(new PrintError('timeout', `Tiempo de espera agotado con ${host}:${port}`)));
        request.on('error', (e) => reject(e instanceof PrintError ? e : new PrintError('connect', e.message || `No se pudo conectar con ${host}:${port}`)));
        request.end(body);
    });
}

async function printPdf({ host, port, path = DEFAULT_IPP_PATH, pdf, copies = 1, jobName = 'Verentia' }) {
    if (!ipp.isSafePath(path)) throw new PrintError('bad_request', 'Ruta IPP no válida');

    const body = ipp.buildPrintJob({
        printerUri: `ipp://${host}:${port}${path}`,
        userName: 'verentia',
        jobName: String(jobName).slice(0, 100) || 'Verentia',
        documentFormat: 'application/pdf',
        copies: clampCopies(copies),
        document: pdf,
    });

    const response = await serialized(host, port, () => postIpp({ host, port, path, body }));

    if (response.status !== 200) throw new PrintError('ipp_http', `La impresora respondió HTTP ${response.status} en ${path}`);

    let parsed;
    try {
        parsed = ipp.parseResponse(response.body);
    } catch (e) {
        throw new PrintError('protocol', e.message);
    }
    if (!parsed.ok) {
        throw new PrintError('ipp_error', `IPP 0x${parsed.statusCode.toString(16).padStart(4, '0')}${parsed.statusMessage ? `: ${parsed.statusMessage}` : ''}`);
    }

    return parsed.jobId;
}

module.exports = { sendRaw, printPdf, PrintError, DEFAULT_IPP_PATH };
