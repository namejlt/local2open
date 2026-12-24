import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEMO_MARKER = 'LOCAL2OPEN_DEMO_OPEN_WINDOW_20261224';

const PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>窗里的小店 · Local2Open 示例</title>
  <style>
    :root { color-scheme: light; font-family: "Microsoft YaHei", "PingFang SC", system-ui, sans-serif; }
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 28px; color: #183a34;
      background: radial-gradient(circle at 16% 20%, #ffe2ad 0 9%, transparent 32%), linear-gradient(145deg, #f8f2e7, #e7eadb); }
    main { width: min(760px, 100%); padding: clamp(28px, 6vw, 62px); border: 1px solid rgba(24,58,52,.14); border-radius: 36px;
      background: rgba(255,252,244,.86); box-shadow: 0 25px 80px rgba(35,61,48,.15); }
    .tag { display: inline-block; padding: 7px 14px; border-radius: 99px; background: #dcebdd; font-size: 13px; font-weight: 700; letter-spacing: .08em; }
    h1 { margin: 24px 0 16px; font: 700 clamp(36px, 8vw, 68px)/1.1 Georgia, "Songti SC", serif; letter-spacing: -.04em; }
    p { margin: 0 0 16px; font-size: clamp(16px, 2.5vw, 19px); line-height: 1.85; }
    .window { margin: 32px 0; height: 178px; border-radius: 100px 100px 24px 24px; border: 10px solid #1b3b35; position: relative; overflow: hidden;
      background: linear-gradient(#8ec8c6 0 55%, #377d6c 55%); box-shadow: inset 0 0 0 5px #f6d186; }
    .sun { position: absolute; right: 60px; top: 32px; width: 48px; height: 48px; border-radius: 50%; background: #ffc65c; box-shadow: 0 0 30px #ffd889; }
    .hill { position: absolute; width: 240px; height: 180px; border-radius: 50%; background: #246150; bottom: -110px; }
    .hill.one { left: -30px; } .hill.two { right: 15px; background: #184b40; }
    .status { padding: 16px 18px; border-radius: 16px; background: #173a33; color: #f7f0df; font-family: ui-monospace, Consolas, monospace; font-size: 13px; overflow-wrap: anywhere; }
    code { color: #f7c76a; } a { color: #a3472e; font-weight: 700; }
  </style>
</head>
<body>
  <main>
    <span class="tag">LOCAL2OPEN · 示例服务</span>
    <h1>窗已打开，<br>你好，远方的访客。</h1>
    <div class="window" aria-hidden="true"><span class="sun"></span><span class="hill one"></span><span class="hill two"></span></div>
    <p>你看到的这扇小窗，原本只住在某台电脑的 <strong>localhost</strong> 里。现在它穿过安全隧道，来到了你的浏览器。</p>
    <p>这是开窗 Local2Open 自带的演示页面，用来验证一次真实的公网往返。<a href="/healthz">查看健康检查</a></p>
    <p class="status">DEMO_MARKER=<code>${DEMO_MARKER}</code><br>served_by=examples/demo-site/server.js</p>
  </main>
</body>
</html>`;

/**
 * A deliberately tiny business service. It knows nothing about tunnels, so it
 * is a clean outside-in fixture for both the CLI and the live smoke test.
 */
export function createDemoServer({ host = '127.0.0.1', port = 0 } = {}) {
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Method Not Allowed');
      return;
    }
    if (pathname === '/healthz') {
      const body = JSON.stringify({ ok: true, marker: DEMO_MARKER });
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(request.method === 'HEAD' ? undefined : body);
      return;
    }
    if (pathname === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }
    if (pathname !== '/') {
      response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      response.end('Not Found');
      return;
    }
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'",
    });
    response.end(request.method === 'HEAD' ? undefined : PAGE);
  });
  return {
    server,
    async listen(requestedPort = port) {
      await new Promise((resolve, reject) => {
        const onError = (error) => reject(error);
        server.once('error', onError);
        server.listen(requestedPort, host, () => {
          server.off('error', onError);
          resolve();
        });
      });
      const address = server.address();
      return `http://${host}:${address.port}`;
    },
    close() {
      if (!server.listening) return Promise.resolve();
      return new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections?.();
      });
    },
  };
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  const port = process.argv[2] === undefined ? 4173 : Number(process.argv[2]);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    process.stderr.write('用法：node examples/demo-site/server.js [端口]，端口范围 0–65535。\n');
    process.exitCode = 2;
  } else {
    const demo = createDemoServer({ port });
    try {
      const origin = await demo.listen();
      process.stdout.write(`示例小站已就绪：${origin}\n在 Local2Open 的“本地服务地址”里填入 ${origin}\n按 Ctrl+C 停止示例小站。\n`);
    } catch (error) {
      process.stderr.write(`示例小站启动失败（${error.code ?? 'unknown'}）。请换一个端口再试。\n`);
      process.exitCode = 1;
    }
  }
}
