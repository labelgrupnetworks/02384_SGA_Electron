const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const http = require('node:http');
const express = require('express');
const policy = require('../src/print/destination-policy');
const ipp = require('../src/print/ipp');
const { registerPrintRoutes } = require('../src/server/print-routes');

const silent = { info() {}, warn() {}, error() {} };

async function startApp(options) {
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    registerPrintRoutes(app, silent, options);
    const server = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    return {
        base: `http://127.0.0.1:${server.address().port}`,
        close: () => new Promise((r) => server.close(() => r())),
    };
}

const post = (base, path, body) => fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

test('the destination policy only allows private IPv4 literals on 9100 and 631', () => {
    assert.equal(policy.isAllowed('192.168.1.20', 9100), true);
    assert.equal(policy.isAllowed('10.1.2.3', 631), true);
    assert.equal(policy.isAllowed('172.20.0.5', 9100), true);
    assert.equal(policy.isAllowed('8.8.8.8', 9100), false);
    assert.equal(policy.isAllowed('127.0.0.1', 9100), false);
    assert.equal(policy.isAllowed('172.32.0.1', 9100), false);
    assert.equal(policy.isAllowed('192.168.1.20', 22), false);
    assert.equal(policy.isAllowed('printer.local', 9100), false);
    assert.equal(policy.isAllowed('192.168.1.20.evil', 9100), false);
});

test('a forbidden destination is refused with 403 and nothing is opened', async () => {
    const app = await startApp();
    try {
        const res = await post(app.base, '/print-zpl', { ip: '8.8.8.8', port: 9100, data: '^XA^XZ' });
        assert.equal(res.status, 403);
        assert.equal((await res.json()).error.code, 'forbidden_destination');
    } finally { await app.close(); }
});

test('missing parameters answer 400', async () => {
    const app = await startApp({ isAllowed: () => true });
    try {
        assert.equal((await post(app.base, '/print-zpl', { ip: '10.0.0.1' })).status, 400);
        assert.equal((await post(app.base, '/print-pdf', { pdf: 'x' })).status, 400);
    } finally { await app.close(); }
});

test('ZPL is written raw to the printer socket, once per copy', async () => {
    const received = [];
    const printer = net.createServer((socket) => socket.on('data', (d) => received.push(d)));
    await new Promise((r) => printer.listen(0, '127.0.0.1', r));
    const app = await startApp({ isAllowed: () => true });
    try {
        const res = await post(app.base, '/print-zpl', {
            ip: '127.0.0.1', port: printer.address().port, data: '^XA^FDHI^FS^XZ', copies: 2,
        });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { success: true, bytes: 14 });
        await new Promise((r) => setTimeout(r, 50));
        assert.equal(Buffer.concat(received).toString(), '^XA^FDHI^FS^XZ^XA^FDHI^FS^XZ');
    } finally { await app.close(); printer.close(); }
});

test('a PDF goes to the printer as an IPP Print-Job and the job id comes back', async () => {
    let request;
    const printer = http.createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            request = { path: req.url, type: req.headers['content-type'], body: Buffer.concat(chunks) };
            // successful-ok with job-id 42
            const reply = Buffer.concat([
                Buffer.from([1, 1, 0, 0, 0, 0, 0, 1, 0x02, 0x21, 0, 6]), Buffer.from('job-id'),
                Buffer.from([0, 4, 0, 0, 0, 42, 0x03]),
            ]);
            res.writeHead(200, { 'Content-Type': 'application/ipp' });
            res.end(reply);
        });
    });
    await new Promise((r) => printer.listen(0, '127.0.0.1', r));
    const app = await startApp({ isAllowed: () => true });
    try {
        const pdf = Buffer.from('%PDF-1.4 test');
        const res = await post(app.base, '/print-pdf', {
            ip: '127.0.0.1', port: printer.address().port, pdf: pdf.toString('base64'), copies: 3, jobName: 'albaran.pdf',
        });
        assert.equal(res.status, 200);
        assert.deepEqual(await res.json(), { success: true, bytes: pdf.length, jobId: 42 });
        assert.equal(request.path, '/ipp/print');
        assert.equal(request.type, 'application/ipp');
        assert.ok(request.body.includes(Buffer.from('application/pdf')));
        assert.ok(request.body.includes(Buffer.from('albaran.pdf')));
        assert.ok(request.body.subarray(request.body.length - pdf.length).equals(pdf));
    } finally { await app.close(); printer.close(); }
});

test('something that is not a PDF is rejected before reaching the printer', async () => {
    const app = await startApp({ isAllowed: () => true });
    try {
        const res = await post(app.base, '/print-pdf', {
            ip: '10.0.0.1', port: 631, pdf: Buffer.from('not a pdf').toString('base64'),
        });
        assert.equal(res.status, 400);
    } finally { await app.close(); }
});

test('an unsafe IPP path is refused', async () => {
    assert.equal(ipp.isSafePath('/ipp/print'), true);
    assert.equal(ipp.isSafePath('/a b'), false);
    assert.equal(ipp.isSafePath('/a\r\nHost: x'), false);
    assert.equal(ipp.isSafePath('ipp/print'), false);
});

test('an IPP error status is reported', () => {
    const reply = Buffer.from([1, 1, 0x04, 0x00, 0, 0, 0, 1, 0x03]);
    const parsed = ipp.parseResponse(reply);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.statusCode, 0x0400);
});
