// API-04 (owner (636) א): a webhook goes to public addresses only. The rule is judged on EVERY address the host resolves
// to, at the moment of sending (deliver-server.ts connects to the vetted address itself, so a second lookup cannot swap
// it). Pure, no I/O; unit-tested in tests/unit/webhooks.test.ts.

/** The four bytes of a dotted IPv4 address, or null. */
export function parseIpv4(text: string): number[] | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  const bytes: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    bytes.push(n);
  }
  return bytes;
}

/** The eight 16-bit groups of an IPv6 address (an embedded IPv4 tail allowed; a zone id refused), or null. */
export function parseIpv6(text: string): number[] | null {
  if (text.includes("%") || !text.includes(":")) return null;
  let rest = text;
  let tail: number[] = [];
  const lastColon = rest.lastIndexOf(":");
  const last = rest.slice(lastColon + 1);
  if (last.includes(".")) {
    const v4 = parseIpv4(last);
    if (!v4) return null;
    tail = [(v4[0] << 8) | v4[1], (v4[2] << 8) | v4[3]];
    rest = rest.slice(0, lastColon + 1);
    if (!rest.endsWith("::")) rest = rest.slice(0, -1);
  }
  const halves = rest.split("::");
  if (halves.length > 2) return null;
  const read = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const left = read(halves[0]);
  const right = halves.length === 2 ? read(halves[1]) : [];
  if (!left || !right) return null;
  const total = left.length + right.length + tail.length;
  if (halves.length === 2) {
    if (total > 7) return null;
    return [...left, ...new Array<number>(8 - total).fill(0), ...right, ...tail];
  }
  return total === 8 ? [...left, ...tail] : null;
}

const inV4 = (b: number[], net: number[], bits: number) => {
  const value = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  const base = ((net[0] << 24) | (net[1] << 16) | (net[2] << 8) | net[3]) >>> 0;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (value & mask) >>> 0 === (base & mask) >>> 0;
};

// Not public: this network, private, CGNAT, loopback, link-local (cloud metadata), IETF, documentation, benchmarking,
// 6to4 relay, multicast, reserved and broadcast
const V4_BLOCKED: [number[], number][] = [
  [[0, 0, 0, 0], 8],
  [[10, 0, 0, 0], 8],
  [[100, 64, 0, 0], 10],
  [[127, 0, 0, 0], 8],
  [[169, 254, 0, 0], 16],
  [[172, 16, 0, 0], 12],
  [[192, 0, 0, 0], 24],
  [[192, 0, 2, 0], 24],
  [[192, 88, 99, 0], 24],
  [[192, 168, 0, 0], 16],
  [[198, 18, 0, 0], 15],
  [[198, 51, 100, 0], 24],
  [[203, 0, 113, 0], 24],
  [[224, 0, 0, 0], 4],
  [[240, 0, 0, 0], 4],
];

export function isPublicIpv4(bytes: number[]): boolean {
  return !V4_BLOCKED.some(([net, bits]) => inV4(bytes, net, bits));
}

function isPublicIpv6(g: number[]): boolean {
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d): judged as the IPv4 address
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) {
    if (g[5] === 0 && g[6] === 0 && g[7] <= 1) return false; // :: and ::1
    return isPublicIpv4([g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff]);
  }
  // only global unicast 2000::/3
  if ((g[0] & 0xe000) !== 0x2000) return false;
  // 2001::/23 IETF (Teredo 2001::/32, benchmarking, ORCHID), 2001:db8::/32 documentation, 2002::/16 6to4 (an IPv4 inside)
  if (g[0] === 0x2001 && g[1] < 0x0200) return false;
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false;
  if (g[0] === 0x2002) return false;
  // 3fff::/20 documentation
  if (g[0] === 0x3fff && g[1] < 0x1000) return false;
  return true;
}

/** Whether an address (as the resolver answers it) may be sent to: public IPv4 or global IPv6 only. */
export function isPublicAddress(address: string): boolean {
  const v4 = parseIpv4(address);
  if (v4) return isPublicIpv4(v4);
  const v6 = parseIpv6(address);
  if (v6) return isPublicIpv6(v6);
  return false;
}
