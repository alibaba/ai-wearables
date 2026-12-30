/**
 * 发布分支守卫：只允许已合入 master 的提交进入 npm 包
 * @date 2026-12-08
 */
import { execFileSync } from 'node:child_process';

const MAIN_REF = process.argv[2] ?? 'origin/master';

// 预发通道显式放行未合入 master 的提交：预发包供联调，不占用正式发版路径。
if (process.env.QIANWEN_DEVICE_CLI_RELEASE_CHANNEL === 'pre') {
  console.error('警告: 预发通道跳过 master 合入校验，当前提交未合入 master 也允许发布');
  process.exit(0);
}

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

try {
  git(['fetch', '--quiet', 'origin']);
} catch {
  console.error(`错误: 无法获取 ${MAIN_REF}，无法确认当前提交是否已合入 master，禁止发布`);
  process.exit(1);
}

try {
  git(['merge-base', '--is-ancestor', 'HEAD', MAIN_REF]);
} catch {
  console.error(`错误: 当前提交尚未合入 ${MAIN_REF}，禁止发布；请先把改动合并到 master 再发版`);
  process.exit(1);
}
