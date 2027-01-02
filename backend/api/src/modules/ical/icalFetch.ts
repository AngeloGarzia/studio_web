import { lookup as dnsLookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";

export const ICAL_MAX_BYTES = 1_000_000;
export const ICAL_TIMEOUT_MS = 10_000;

export class IcalError extends Error {}

const AIRBNB_TLDS = ["fr", "com", "be", "ch", "lu", "ca", "es", "it", "de", "nl", "pt", "ie", "at", "co.uk", "com.mt", "mx", "com.br"];
const HOSTS = new Map<string, "Airbnb" | "Booking">([
  ...AIRBNB_TLDS.flatMap((tld) => [[`www.airbnb.${tld}`, "Airbnb"], [`airbnb.${tld}`, "Airbnb"]] as Array<[string, "Airbnb"]>),
  ["ical.booking.com", "Booking"],
  ["admin.booking.com", "Booking"]
]);

/** Seuls les hôtes iCal connus d’Airbnb et de Booking sont acceptés, en HTTPS. */
export function parseIcalUrl(raw: string): { url: string; provider: "Airbnb" | "Booking" } {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new IcalError("ICAL_URL_REFUSED");
  }
  const provider = HOSTS.get(u.hostname.toLowerCase());
  if (!provider || u.protocol !== "https:" || u.port || u.username || u.password) throw new IcalError("ICAL_URL_REFUSED");
  u.hash = "";
  return { url: u.toString(), provider };
}

const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]
] as Array<[string, number]>) blocked.addSubnet(net, bits, "ipv4");

const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new BlockList();
for (const [net, bits] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as Array<[string, number]>) {
  blockedV6.addSubnet(net, bits, "ipv6");
}

export function isPublicAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return !blocked.check(ip, "ipv4");
  if (family === 6) return globalV6.check(ip, "ipv6") && !blockedV6.check(ip, "ipv6");
  return false;
}

export async function readBounded(stream: AsyncIterable<Buffer | string>, max = ICAL_MAX_BYTES, expected?: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > max) throw new IcalError("ICAL_TOO_LARGE");
    chunks.push(buf);
  }
  if (expected !== undefined && size !== expected) throw new IcalError("ICAL_TRUNCATED");
  return Buffer.concat(chunks).toString("utf8");
}

type Lookup = (host: string) => Promise<Array<{ address: string; family: number }>>;

/** Connexion épinglée sur l’adresse vérifiée, sans redirection, avec délai et taille bornés. */
export async function fetchIcal(raw: string, opts: { lookup?: Lookup; timeoutMs?: number } = {}): Promise<string> {
  const u = new URL(parseIcalUrl(raw).url);
  const lookup: Lookup = opts.lookup ?? ((host) => dnsLookup(host, { all: true }));
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new IcalError("ICAL_TIMEOUT"));
      controller.abort();
    }, opts.timeoutMs ?? ICAL_TIMEOUT_MS);
  });
  const work = async () => {
    const addresses = await lookup(u.hostname);
    const target = addresses.find((a) => a.family === 4) ?? addresses[0];
    if (!target || addresses.some((a) => !isPublicAddress(a.address))) throw new IcalError("ICAL_FORBIDDEN_ADDRESS");
    if (controller.signal.aborted) throw new IcalError("ICAL_TIMEOUT");
    return new Promise<string>((resolve, reject) => {
      const req = request(
        u,
        {
          agent: false,
          signal: controller.signal,
          headers: { Accept: "text/calendar, */*;q=0.5", "User-Agent": "balaruc.fr-ical" },
          lookup: (_host, options, cb) => {
            const done = cb as (...args: unknown[]) => void;
            if ((options as { all?: boolean }).all) done(null, [target]);
            else done(null, target.address, target.family);
          }
        },
        (res) => {
          if (res.statusCode !== 200) {
            res.destroy();
            reject(new IcalError("ICAL_HTTP"));
            return;
          }
          const length = Number(res.headers?.["content-length"]);
          readBounded(res, ICAL_MAX_BYTES, Number.isFinite(length) ? length : undefined).then(resolve, (e: unknown) => {
            res.destroy();
            reject(e);
          });
        }
      );
      req.on("error", reject);
      req.end();
    });
  };
  try {
    return await Promise.race([work(), timeout]);
  } catch (e) {
    throw e instanceof IcalError ? e : new IcalError("ICAL_UNREACHABLE");
  } finally {
    clearTimeout(timer);
  }
}
