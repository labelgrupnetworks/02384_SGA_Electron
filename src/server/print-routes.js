'use strict';

const policy = require('../print/destination-policy');
const { sendRaw, printPdf, PrintError } = require('../print/printer-link');

const PDF_SIGNATURE = '%PDF-';

function fail(res, status, code, message) {
    return res.status(status).json({ success: false, error: { code, message } });
}

function decode(data, encoding) {
    switch (encoding) {
        case 'text': return Buffer.from(String(data), 'utf8');
        case 'base64': return Buffer.from(String(data), 'base64');
        case 'hex': {
            const clean = String(data).replace(/[^0-9a-fA-F]/g, '');
            if (clean.length % 2 !== 0) throw new Error('HEX con longitud impar');
            return Buffer.from(clean, 'hex');
        }
        default: throw new Error(`encoding no soportado: ${encoding}`);
    }
}

/**
 * Printing without CUPS (same contract as the Android print bridge, `print-v1`):
 *   POST /print-zpl  { ip, port?, data, encoding?, copies? }   raw socket, 9100 by default
 *   POST /print-pdf  { ip, port?, pdf (base64), path?, copies?, jobName? }   IPP, 631 by default
 * The backend (SGA, print_mode = bridge) decides the destination; this service only forwards it
 * to private-network printers on ports 9100/631.
 */
function registerPrintRoutes(expressApp, logger, { isAllowed = policy.isAllowed } = {}) {
    for (const [route, isPdf] of [['/print-zpl', false], ['/print-pdf', true]]) {
        expressApp.post(route, async (req, res) => {
            const body = req.body ?? {};
            const payloadKey = isPdf ? 'pdf' : 'data';
            const port = Number(body.port ?? (isPdf ? 631 : 9100));

            if (!body.ip || body[payloadKey] === undefined) {
                return fail(res, 400, 'bad_request', `Faltan parámetros requeridos: ip, ${payloadKey}`);
            }
            if (!isAllowed(body.ip, port)) {
                logger.warn(`⛔ ${route}: destino no permitido ${body.ip}:${port}`);
                return fail(res, 403, 'forbidden_destination', `Destino no permitido: ${body.ip}:${port}`);
            }

            try {
                if (isPdf) {
                    const pdf = Buffer.from(String(body.pdf), 'base64');
                    if (pdf.length < 5 || pdf.toString('latin1', 0, 5) !== PDF_SIGNATURE) {
                        return fail(res, 400, 'bad_request', 'El documento no es un PDF');
                    }
                    const jobId = await printPdf({
                        host: body.ip, port, path: body.path, pdf, copies: body.copies, jobName: body.jobName,
                    });
                    logger.info(`🖨️ PDF a ${body.ip}:${port} (${pdf.length} bytes)`);
                    return res.json({ success: true, bytes: pdf.length, ...(jobId != null ? { jobId } : {}) });
                }

                let payload;
                try {
                    payload = decode(body.data, body.encoding ?? 'text');
                } catch (e) {
                    return fail(res, 400, 'bad_request', e.message);
                }
                await sendRaw({ host: body.ip, port, payload, copies: body.copies });
                logger.info(`🖨️ ZPL a ${body.ip}:${port} (${payload.length} bytes)`);
                return res.json({ success: true, bytes: payload.length });
            } catch (error) {
                const code = error instanceof PrintError ? error.code : 'protocol';
                logger.warn(`⚠️ ${route} ${code}: ${error.message}`);
                return fail(res, 500, code, error.message);
            }
        });
    }
}

module.exports = { registerPrintRoutes };
