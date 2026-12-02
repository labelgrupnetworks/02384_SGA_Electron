'use strict';

/**
 * Anti-SSRF: the print endpoints only open sockets to allowed destinations. Only literal IPv4
 * addresses are accepted (no host names, which would allow DNS rebinding). Same rules as the
 * Android print bridge: ports 9100 (raw) and 631 (IPP) inside private networks.
 */
const ALLOWED_PORTS = [9100, 631];
const ALLOWED_CIDRS = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'];

function parseIpv4(text) {
    const parts = String(text).trim().split('.');
    if (parts.length !== 4) return null;
    let acc = 0;
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return null;
        const n = Number(part);
        if (n > 255) return null;
        acc = acc * 256 + n;
    }
    return acc;
}

function parseCidr(cidr) {
    const [address, bitsText = '32'] = cidr.split('/');
    const bits = Number(bitsText);
    const ip = parseIpv4(address);
    if (ip === null || !Number.isInteger(bits) || bits < 0 || bits > 32) return null;
    const size = 2 ** (32 - bits);
    return { start: Math.floor(ip / size) * size, size };
}

const NETWORKS = ALLOWED_CIDRS.map(parseCidr);

function isAllowed(host, port) {
    if (!ALLOWED_PORTS.includes(Number(port))) return false;
    const ip = parseIpv4(host);
    if (ip === null) return false;
    return NETWORKS.some(({ start, size }) => ip >= start && ip < start + size);
}

module.exports = { isAllowed, parseIpv4, ALLOWED_PORTS, ALLOWED_CIDRS };
