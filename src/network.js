import net from 'node:net';

/**
 * Check that something accepts TCP connections on the loopback target.
 * A TCP handshake is enough: this avoids triggering side effects or requiring
 * a particular HTTP response code before opening a tunnel.
 */
export function probeLocal(target, { timeoutMs = 1500, signal } = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ ok: false, reason: 'cancelled' });
      return;
    }
    let url;
    try {
      url = new URL(target);
    } catch {
      resolve({ ok: false, reason: 'invalid-target' });
      return;
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    let settled = false;
    const socket = net.createConnection({ host, port });
    const finish = (result) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      socket.destroy();
      resolve(result);
    };
    const onAbort = () => finish({ ok: false, reason: 'cancelled' });
    try {
      socket.setTimeout(timeoutMs);
      socket.once('connect', () => finish({ ok: true }));
      socket.once('timeout', () => finish({ ok: false, reason: 'timeout' }));
      socket.once('error', (error) => finish({ ok: false, reason: error.code ?? 'connect-failed' }));
      signal?.addEventListener('abort', onAbort, { once: true });
    } catch (error) {
      finish({ ok: false, reason: error.code ?? 'connect-failed' });
    }
  });
}
