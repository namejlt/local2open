#!/usr/bin/env node

import { runCli } from '../src/cli.js';

runCli().then((code) => {
  process.exitCode = code;
}).catch((error) => {
  process.stderr.write(`开窗 Local2Open 遇到未预期的问题（${typeof error?.code === 'string' ? error.code : 'unexpected-error'}）。请重新运行，或到项目 Issues 反馈。\n`);
  process.exitCode = 1;
});
