/**
 * 发版后自动创建并推送版本 tag
 * @date 2026-12-08
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const { version } = JSON.parse(readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'));
const tag = process.env.QIANWEN_DEVICE_CLI_RELEASE_CHANNEL === 'pre' ? `v${version}-pre` : `v${version}`;

function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

try {
  git(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`]);
  console.error(`错误: tag ${tag} 已存在，未重复创建`);
  process.exit(1);
} catch {
  // tag 不存在，继续创建
}

git(['tag', tag]);

try {
  git(['push', 'origin', tag]);
} catch {
  console.error(`错误: tag ${tag} 已创建但推送 origin 失败，请手动执行 git push origin ${tag}`);
  process.exit(1);
}
