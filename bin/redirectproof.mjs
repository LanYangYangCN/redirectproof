#!/usr/bin/env node
// 入口只做两件事：接住 EPIPE，把退出码交给 process.exitCode。
//
// 不用 process.exit()：管道里它会丢 stdout（退出码必须能在屏幕上找到那一行）。
// 但 `redirectproof check x.json | head -1` 会让下游先关掉管道，
// 此时再写 stdout 会抛未捕获的 EPIPE 堆栈 —— 那不是程序出错，是读者走了。
// 所以只吞 EPIPE，其它写错误照抛。
import { main } from '../src/cli.mjs';

for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (err) => {
    if (err && err.code === 'EPIPE') return;
    throw err;
  });
}

process.exitCode = await main(process.argv.slice(2));
