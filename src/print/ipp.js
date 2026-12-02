'use strict';

/**
 * Minimal IPP/1.1 (RFC 8010) encoding for a single operation: Print-Job with one document
 * (typically application/pdf). Pure functions, same as the Android bridge.
 */
const OP_PRINT_JOB = 0x0002;

const TAG = {
    OPERATION_ATTRIBUTES: 0x01,
    JOB_ATTRIBUTES: 0x02,
    END: 0x03,
    INTEGER: 0x21,
    TEXT: 0x41,
    NAME: 0x42,
    URI: 0x45,
    CHARSET: 0x47,
    NATURAL_LANGUAGE: 0x48,
    MIME_MEDIA_TYPE: 0x49,
};

/** The path goes into the HTTP request line: only safe characters (no CR/LF or spaces). */
function isSafePath(path) {
    return typeof path === 'string' && path.startsWith('/') && path.length <= 128 && /^[A-Za-z0-9/_.-]+$/.test(path);
}

function u16(value) {
    const b = Buffer.alloc(2);
    b.writeUInt16BE(value);
    return b;
}

function u32(value) {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(value);
    return b;
}

function attribute(tag, name, value) {
    const v = Buffer.from(value, 'utf8');
    return Buffer.concat([Buffer.from([tag]), u16(name.length), Buffer.from(name, 'latin1'), u16(v.length), v]);
}

function buildPrintJob({ requestId = 1, printerUri, userName, jobName, documentFormat, copies, document }) {
    const parts = [
        u16(0x0101), u16(OP_PRINT_JOB), u32(requestId),
        Buffer.from([TAG.OPERATION_ATTRIBUTES]),
        attribute(TAG.CHARSET, 'attributes-charset', 'utf-8'),
        attribute(TAG.NATURAL_LANGUAGE, 'attributes-natural-language', 'en'),
        attribute(TAG.URI, 'printer-uri', printerUri),
        attribute(TAG.NAME, 'requesting-user-name', userName),
        attribute(TAG.NAME, 'job-name', jobName),
        attribute(TAG.MIME_MEDIA_TYPE, 'document-format', documentFormat),
    ];

    if (copies > 1) {
        parts.push(
            Buffer.from([TAG.JOB_ATTRIBUTES, TAG.INTEGER]),
            u16('copies'.length), Buffer.from('copies', 'latin1'), u16(4), u32(copies),
        );
    }

    parts.push(Buffer.from([TAG.END]), document);

    return Buffer.concat(parts);
}

function parseResponse(buffer) {
    if (buffer.length < 8) throw new Error('Respuesta IPP demasiado corta');

    const statusCode = buffer.readUInt16BE(2);
    let pos = 8;
    let statusMessage = null;
    let jobId = null;
    let lastName = '';

    while (pos < buffer.length) {
        const tag = buffer[pos];
        if (tag === TAG.END) break;
        pos += 1;
        if (tag <= 0x0f) continue; // group delimiter
        if (pos + 2 > buffer.length) break;
        const nameLength = buffer.readUInt16BE(pos); pos += 2;
        if (pos + nameLength + 2 > buffer.length) break;
        const name = buffer.toString('utf8', pos, pos + nameLength); pos += nameLength;
        const valueLength = buffer.readUInt16BE(pos); pos += 2;
        if (pos + valueLength > buffer.length) break;
        const effectiveName = name || lastName;

        if (effectiveName === 'status-message' && (tag === TAG.TEXT || tag === TAG.NAME)) {
            statusMessage = buffer.toString('utf8', pos, pos + valueLength);
        }
        if (effectiveName === 'job-id' && tag === TAG.INTEGER && valueLength === 4) {
            jobId = buffer.readUInt32BE(pos);
        }
        if (name) lastName = name;
        pos += valueLength;
    }

    // successful-ok (0x0000), ok-ignored (0x0001) and ok-conflicting (0x0002)
    return { statusCode, statusMessage, jobId, ok: statusCode < 0x0100 };
}

module.exports = { buildPrintJob, parseResponse, isSafePath, OP_PRINT_JOB };
