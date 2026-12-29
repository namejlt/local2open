import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { Local2OpenServer, createBootstrapToken } from './server.js';
import { TunnelManager } from './tunnel-manager.js';

const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
export const VERSION = packageJson.version;

export function helpText() {
  return [
    `开窗 Local2Open v${VERSION}`,
    '把本机服务临时或长期地开放到公网，同时把复杂的隧道命令留在一个本机网页里。',
    '',
    '用法：',
    '  local2open [选项]',
    '  npm start -- [选项]',
    '',
    '选项：',
    '  --port <端口>       控制台只监听 127.0.0.1 的指定端口；默认 0，由系统选择空闲端口',
    '  --no-open           只打印带一次性密钥的地址，不自动打开浏览器',
    '  --data-dir <目录>   客户端下载与运行数据目录；默认 ~/.local2open',
    '  -h, --help          显示这份帮助',
    '  -v, --version       显示版本号',
    '',
    '示例：',
    '  local2open',
    '  npm start -- --port 43127 --no-open',
    '',
    '说明：',
    '  • 控制台只在本机回环地址开放。带 #t=… 的地址含一次性密钥，请勿分享。',
    '  • 默认路线 Cloudflare Quick Tunnel 免账号、免域名，适合测试与开发；地址会变化。',
    '  • 固定地址可选 Cloudflare Named Tunnel，或已安装并登录的 Tailscale Funnel。',
    '  • 国内网络可选 cpolar 极点云免费版：需在官网注册登录并复制 Authtoken，随机地址可能变化。',
    '  • 国内网络也可选 NATAPP：需注册、手动安装官方客户端并创建自己的 Web 隧道，免费额度以官网为准。',
    '  • 在控制台按“收回这扇窗”或回到终端按 Ctrl+C，都可以停止隧道并退出。',
  ].join('\n');
}

function expandHome(value, homedir) {
  if (value === '~') return homedir;
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(homedir, value.slice(2));
  return value;
}

function parsePort(raw) {
  if (typeof raw !== 'string' || !/^\d{1,5}$/.test(raw)) {
    throw new Error('--port 需要一个 0 到 65535 的整数，例如 --port 43127。');
  }
  const port = Number(raw);
  if (!Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new Error('--port 需要一个 0 到 65535 的整数，例如 --port 43127。');
  }
  return port;
}

/** Parse command-line options without touching the network, filesystem or process. */
export function parseArgs(argv = [], { cwd = process.cwd(), homedir = os.homedir() } = {}) {
  const options = {
    help: false,
    version: false,
    port: 0,
    noOpen: false,
    dataDir: path.join(homedir, '.local2open'),
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--version' || arg === '-v') {
      options.version = true;
    } else if (arg === '--no-open') {
      options.noOpen = true;
    } else if (arg === '--port' || arg.startsWith('--port=')) {
      let value;
      if (arg === '--port') {
        index += 1;
        value = argv[index];
      } else {
        value = arg.slice('--port='.length);
      }
      if (value === undefined) throw new Error('--port 后面需要一个端口号，例如 --port 43127。');
      options.port = parsePort(value);
    } else if (arg === '--data-dir' || arg.startsWith('--data-dir=')) {
      let value;
      if (arg === '--data-dir') {
        index += 1;
        value = argv[index];
      } else {
        value = arg.slice('--data-dir='.length);
      }
      if (typeof value !== 'string' || !value.trim()) {
        throw new Error('--data-dir 后面需要一个目录路径，例如 --data-dir ./local2open-data。');
      }
      options.dataDir = path.resolve(cwd, expandHome(value.trim(), homedir));
    } else {
      throw new Error(`不认识的参数：${arg}。运行 local2open --help 查看用法。`);
    }
  }
  return options;
}

/**
 * Open a URL with the operating system's URL handler. The bootstrap capability
 * stays in this local argument and is never sent to a shell.
 */
export function openInBrowser(url, { platform = process.platform } = {}) {
  let command;
  let args;
  if (platform === 'win32') {
    command = 'rundll32';
    args = ['url.dll,FileProtocolHandler', url];
  } else if (platform === 'darwin') {
    command = 'open';
    args = [url];
  } else {
    command = 'xdg-open';
    args = [url];
  }

  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {
      // The console URL is printed in the terminal, so a missing opener is not fatal.
    });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function startupError(error, port) {
  if (error?.code === 'EADDRINUSE') {
    return `无法启动控制台：端口 ${port} 已被占用。请换一个端口（例如 --port 43127），或使用 --port 0 让系统选择。`;
  }
  if (error?.code === 'EACCES') {
    return `无法监听端口 ${port}：当前用户没有权限。请换一个大于 1024 的端口，或使用 --port 0。`;
  }
  return `控制台启动失败（${typeof error?.code === 'string' ? error.code : 'unexpected-error'}）。请确认端口可用后重试。`;
}

/**
 * Start the local console and resolve with a process exit code after a signal
 * has triggered orderly tunnel shutdown. All I/O and factories are injectable
 * so the command can be tested without a desktop session.
 */
export async function runCli({
  argv = process.argv.slice(2),
  cwd = process.cwd(),
  homedir = os.homedir(),
  platform = process.platform,
  stdout = process.stdout,
  stderr = process.stderr,
  signals = process,
  managerFactory,
  serverFactory,
  bootstrapToken,
  openBrowser = openInBrowser,
  newLine = '\n',
} = {}) {
  let options;
  try {
    options = parseArgs(argv, { cwd, homedir });
  } catch (error) {
    stderr.write(`${error.message}${newLine}`);
    return 2;
  }
  if (options.help) {
    stdout.write(`${helpText()}${newLine}`);
    return 0;
  }
  if (options.version) {
    stdout.write(`local2open ${VERSION}${newLine}`);
    return 0;
  }

  const log = (line) => stdout.write(`${line}${newLine}`);
  const manager = managerFactory
    ? managerFactory(options)
    : new TunnelManager({ dataDir: options.dataDir, logger: log });
  const token = bootstrapToken ?? createBootstrapToken();
  const server = serverFactory
    ? serverFactory({ manager, options, bootstrapToken: token, logger: log })
    : new Local2OpenServer({ manager, bootstrapToken: token, port: options.port, logger: log });

  try {
    await server.listen();
  } catch (error) {
    stderr.write(`${startupError(error, options.port)}${newLine}`);
    try { await manager.shutdown(); } catch { /* no managed child should remain */ }
    return 1;
  }

  const url = `${server.origin}/#t=${token}`;
  stdout.write([
    `开窗 Local2Open v${VERSION}`,
    `控制台已就绪：${server.origin}`,
    '',
    '在浏览器打开这个一次性地址（含本机密钥，请勿分享或截图给他人）：',
    url,
    '',
    '若浏览器没有自动打开，请复制上面整行地址。回到这里按 Ctrl+C 可收回隧道并退出。',
    '',
  ].join(newLine) + newLine);

  if (!options.noOpen) {
    try { openBrowser(url, { platform }); } catch { /* the printed URL remains available */ }
  }

  return await new Promise((resolve) => {
    let shuttingDown = false;
    const cleanup = () => {
      signals.removeListener?.('SIGINT', onSigint);
      signals.removeListener?.('SIGTERM', onSigterm);
    };
    const shutdown = async (signal) => {
      if (shuttingDown) return;
      shuttingDown = true;
      cleanup();
      stdout.write(`${newLine}收到 ${signal}，正在合上窗并收回隧道…${newLine}`);
      try {
        await manager.shutdown();
      } catch {
        stderr.write(`隧道客户端未能确认停止；请检查是否还有残留进程。${newLine}`);
      }
      try {
        await server.close();
      } catch {
        stderr.write(`控制台端口未能正常关闭。${newLine}`);
      }
      stdout.write(`已安全退出。${newLine}`);
      resolve(0);
    };
    const onSigint = () => { void shutdown('SIGINT'); };
    const onSigterm = () => { void shutdown('SIGTERM'); };
    signals.once?.('SIGINT', onSigint);
    signals.once?.('SIGTERM', onSigterm);
  });
}
