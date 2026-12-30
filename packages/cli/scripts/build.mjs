/**
 * 按目标环境编译 CLI（tsc）并打包浏览器工作台（Vite），写入运行配置
 * @date 2026-12-29
 */
import { execFileSync } from 'node:child_process';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build as viteBuild } from 'vite';

const env = process.argv[2];
if (env !== 'pre' && env !== 'prod') {
  throw new Error('构建环境仅支持 pre 或 prod');
}

const testBuild = process.argv[3] === '--test';
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const outRoot = testBuild ? 'dist-test' : 'dist';
const outputDir = testBuild ? 'dist-test/src' : 'dist';

const configText = readFileSync(new URL(`../config/${env}.json`, import.meta.url), 'utf8');
const { origin, aemPid } = JSON.parse(configText);

// 产品身份和版本来自 package.json，运行时只读构建产物配置。
const packageText = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
const { name: packageName, bin, version, publishConfig, engines } = JSON.parse(packageText);
const commandNames = Object.keys(bin ?? {});
const [commandName] = commandNames;
if (typeof packageName !== 'string' || commandNames.length !== 1 || !commandName
  || (packageName !== commandName && !packageName.endsWith(`/${commandName}`))
  || bin[commandName] !== 'dist/index.js') {
  throw new Error('CLI 包名和唯一 bin 不匹配');
}
if (typeof version !== 'string') throw new Error('package.json 缺少 version');
const registry = publishConfig?.registry;
if (typeof registry !== 'string' || registry.length === 0) {
  throw new Error('package.json 缺少非空的 publishConfig.registry');
}
const nodeEngine = engines?.node;
if (typeof nodeEngine !== 'string' || !/^>=\d+\.\d+\.\d+$/.test(nodeEngine)) {
  throw new Error('package.json engines.node 必须是 >=x.y.z 形式');
}

rmSync(new URL(`../${outRoot}`, import.meta.url), { recursive: true, force: true });

const require = createRequire(import.meta.url);
const tscBin = require.resolve('typescript/bin/tsc');

// 1. 纯 Node TypeScript 编译
execFileSync(process.execPath, [tscBin, '-p', testBuild ? 'tsconfig.test.json' : 'tsconfig.json'], {
  cwd: projectRoot,
  stdio: 'inherit',
});

// 2. 纯浏览器工作台 SPA 打包（独立输出到 <outputDir>/aiui/workbench/）
await viteBuild({
  configFile: fileURLToPath(new URL('../vite.config.ts', import.meta.url)),
  mode: testBuild ? 'test' : env,
});

// 3. 写入构建配置与静态模板
cpSync(
  new URL('../src/device/qr-page.html', import.meta.url),
  new URL(`../${outputDir}/device/qr-page.html`, import.meta.url),
);
const buildConfig = JSON.stringify({
  env, origin, packageName, commandName, version, registry, nodeEngine,
  aemPid: process.env.QIANWEN_DEVICE_CLI_AEM_PID || aemPid || '',
  ...(testBuild ? { telemetry: false } : {}),
}, null, 2);
writeFileSync(new URL(`../${outputDir}/portal-config.json`, import.meta.url), `${buildConfig}\n`);

// 编译后 dist-test/src/{telemetry,aiui}/*.js 以 ../../lib/* 解析到 dist-test/lib；
// prod/pre 产物 dist/{telemetry,aiui}/*.js 的 ../../lib 直接解析到包根 lib/，无需再拷贝。
if (testBuild) {
  cpSync(
    new URL('../lib/remote-telemetry', import.meta.url),
    new URL('../dist-test/lib/remote-telemetry', import.meta.url),
    { recursive: true },
  );
  cpSync(
    new URL('../lib/waft-lite', import.meta.url),
    new URL('../dist-test/lib/waft-lite', import.meta.url),
    { recursive: true },
  );
}
