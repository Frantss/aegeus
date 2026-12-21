const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

function loopbackHostname(host: string | null): string | undefined {
  if (host === null) return undefined;
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(host.toLowerCase());
  if (match === null || !LOOPBACK_HOSTNAMES.has(match[1]!)) return undefined;
  return match[1];
}

export function isLoopbackRequest(headers: Headers, port: number): boolean {
  const host = headers.get("host");
  if (host === null) return false;
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(host.toLowerCase());
  if (match === null || !LOOPBACK_HOSTNAMES.has(match[1]!)) return false;
  if (match[2] !== undefined && Number(match[2]) !== port) return false;

  const origin = headers.get("origin");
  if (origin !== null) {
    try {
      const url = new URL(origin);
      if (url.protocol !== "http:") return false;
      if (loopbackHostname(url.host) === undefined) return false;
    } catch {
      return false;
    }
  }
  return true;
}
