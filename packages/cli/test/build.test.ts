/**
 * 环境构建产物、配置加载与凭据隔离测试
 * @date 2026-11-24
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { FileCredentialBackend } from '../src/auth/credentials.js';

const CLI_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const REPO_ROOT = path.resolve(CLI_ROOT, '../..');
const WORKSPACE_DEPENDENCIES = path.join(REPO_ROOT, 'node_modules');

test('CLI workspace owns explicit build scripts and npm publishing metadata', () => {
  const rootManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const cliManifest = JSON.parse(fs.readFileSync(path.join(CLI_ROOT, 'package.json'), 'utf8'));
  assert.equal(rootManifest.name, 'qianwen-device-cli-workspace');
  assert.equal(rootManifest.private, true);
  assert.deepEqual(rootManifest.workspaces, ['packages/cli']);
  assert.equal(rootManifest.bin, undefined);
  assert.equal(rootManifest.publishConfig, undefined);
  const cliShortcuts = {
    'build:cli:pre': 'npm run build:pre --workspace packages/cli',
    'build:cli:prod': 'npm run build:prod --workspace packages/cli',
    'typecheck:cli': 'npm run typecheck --workspace packages/cli',
    'test:cli': 'npm test --workspace packages/cli',
    'test:cli:e2e': 'npm run test:e2e --workspace packages/cli',
  };
  for (const [shortcut, command] of Object.entries(cliShortcuts)) {
    assert.equal(rootManifest.scripts?.[shortcut], command, shortcut);
  }
  assert.equal(rootManifest.scripts.build, undefined);
  assert.equal(rootManifest.scripts['build:cli'], undefined, '根构建命令必须显式选择环境');
  assert.equal(cliManifest.scripts.build, undefined, '裸 build 不得隐式指向正式环境');
  for (const task of ['build:pre', 'build:prod', 'build:test', 'typecheck', 'test', 'test:e2e']) {
    assert.equal(typeof cliManifest.scripts[task], 'string', task);
  }
  for (const lifecycle of ['prepack', 'prepublishOnly', 'postpublish']) {
    assert.equal(rootManifest.scripts[lifecycle], undefined, '发布生命周期只属于 CLI 子包');
    assert.equal(typeof cliManifest.scripts[lifecycle], 'string');
  }
  assert.equal(cliManifest.private, undefined);
  assert.equal(cliManifest.name, 'qianwen-device-cli');
  assert.deepEqual(cliManifest.bin, { 'qianwen-device-cli': 'dist/index.js' });
  assert.deepEqual(cliManifest.publishConfig, { registry: 'https://registry.npmjs.org', access: 'public' });
  const homepage = 'https://github.com/alibaba/ai-wearables';
  const repositoryUrl = `git+${homepage}.git`;
  for (const manifest of [rootManifest, cliManifest]) {
    assert.equal(manifest.repository.url, repositoryUrl);
    assert.equal(manifest.homepage, homepage);
    assert.equal(manifest.bugs.url, `${homepage}/issues`);
  }
});

test('lockfile matches the renamed workspace manifests and removes the old workspace link', () => {
  const rootManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const cliManifest = JSON.parse(fs.readFileSync(path.join(CLI_ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  assert.deepEqual(lock.packages['node_modules/qianwen-device-cli'], { resolved: 'packages/cli', link: true });
  assert.equal(lock.name, rootManifest.name);
  assert.equal(lock.packages[''].name, rootManifest.name);
  const lockedCli = lock.packages['packages/cli'];
  assert.equal(lockedCli.name, cliManifest.name);
  assert.equal(lockedCli.version, cliManifest.version);
  assert.deepEqual(lockedCli.bin, cliManifest.bin);
});

test('build:test runs E2E without dist or a repository working directory', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-test-build-'));
  const projectDir = path.join(tempDir, 'project');
  try {
    fs.mkdirSync(projectDir);
    for (const entry of ['src', 'workbench', 'scripts', 'lib', 'config', 'package.json', 'tsconfig.json', 'tsconfig.test.json', 'vite.config.ts']) {
      fs.cpSync(path.join(CLI_ROOT, entry), path.join(projectDir, entry), { recursive: true });
    }
    fs.mkdirSync(path.join(projectDir, 'test'));
    fs.copyFileSync(path.join(CLI_ROOT, 'test/e2e.test.ts'), path.join(projectDir, 'test/e2e.test.ts'));
    fs.symlinkSync(WORKSPACE_DEPENDENCIES, path.join(projectDir, 'node_modules'), 'dir');
    fs.writeFileSync(path.join(projectDir, 'config/pre.json'), JSON.stringify({ env: 'pre', origin: 'https://pre.portal.test' }));
    assert.equal(fs.existsSync(path.join(projectDir, 'dist')), false);
    const manifestPath = path.join(projectDir, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.name = '@ali/device-cli-fixture';
    manifest.bin = { 'device-cli-fixture': 'dist/index.js' };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    const build = spawnSync('npm', ['run', 'build:test'], { cwd: projectDir, encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr || build.stdout);
    const configuration = JSON.parse(fs.readFileSync(path.join(projectDir, 'dist-test/src/portal-config.json'), 'utf8'));
    assert.equal(configuration.packageName, manifest.name);
    assert.equal(configuration.commandName, 'device-cli-fixture');
    assert.equal(configuration.version, manifest.version);
    assert.equal(configuration.nodeEngine, manifest.engines.node, 'Node 门槛须与 package.json engines.node 单一来源一致');
    const testEntry = path.join(projectDir, 'dist-test/test/e2e.test.js');
    const childEnv: NodeJS.ProcessEnv = { ...process.env, QIANWEN_DEVICE_CLI_TEST_PRE: '0' };
    // 独立运行器不能继承父测试的递归标记，否则会跳过所有文件。
    delete childEnv.NODE_TEST_CONTEXT;
    const result = spawnSync(process.execPath, ['--test', '--test-reporter=tap', testEntry], {
      cwd: tempDir,
      env: childEnv,
      encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    assert.match(result.stdout, /# pass 2/, '独立运行器须真跑 e2e 的两条非 skip 用例');
    assert.equal(fs.existsSync(path.join(projectDir, 'dist')), false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

const BUILD_TARGETS = [
  { env: 'pre', origin: 'https://pre.portal.test', ticket: 'pre-ticket-fixture' },
  { env: 'prod', origin: 'https://prod.portal.test', ticket: 'prod-ticket-fixture' },
] as const;

for (const target of BUILD_TARGETS) {
  test(`build:${target.env} uses its configuration and credentials outside the repo`, () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-build-'));
    const projectDir = path.join(tempDir, 'project');
    const credentialsDir = path.join(tempDir, 'credentials');
    try {
      fs.mkdirSync(projectDir);
      for (const entry of ['src', 'workbench', 'scripts', 'lib', 'config', 'README.md', 'package.json', 'tsconfig.json', 'vite.config.ts']) {
        fs.cpSync(path.join(CLI_ROOT, entry), path.join(projectDir, entry), { recursive: true });
      }
      fs.cpSync(path.join(REPO_ROOT, 'skills'), path.join(projectDir, 'skills'), { recursive: true });
      fs.symlinkSync(WORKSPACE_DEPENDENCIES, path.join(projectDir, 'node_modules'), 'dir');
      const configDir = path.join(projectDir, 'config');
      for (const configuration of BUILD_TARGETS) {
        const configPath = path.join(configDir, `${configuration.env}.json`);
        const config = JSON.stringify({ env: configuration.env, origin: configuration.origin });
        fs.writeFileSync(configPath, config);
      }

      const fixtureVersion = '9.8.7';
      const versioning = spawnSync('npm', ['version', fixtureVersion, '--no-git-tag-version', '--allow-same-version'], {
        cwd: projectDir,
        encoding: 'utf8',
      });
      assert.equal(versioning.status, 0, versioning.stderr || versioning.stdout);
      const build = spawnSync('npm', ['run', `build:${target.env}`], {
        cwd: projectDir,
        encoding: 'utf8',
      });
      assert.equal(build.status, 0, build.stderr || build.stdout);
      const configuration = JSON.parse(fs.readFileSync(path.join(projectDir, 'dist/portal-config.json'), 'utf8'));
      const manifest = JSON.parse(fs.readFileSync(path.join(projectDir, 'package.json'), 'utf8'));
      assert.equal(configuration.packageName, manifest.name);
      assert.equal(configuration.commandName, 'qianwen-device-cli');
      assert.equal(configuration.version, fixtureVersion);

      const backend = new FileCredentialBackend(credentialsDir);
      backend.save('pre', 'pre-ticket-fixture');
      backend.save('prod', 'prod-ticket-fixture');
      const hookPath = path.join(tempDir, 'fetch-hook.cjs');
      fs.writeFileSync(hookPath, `
globalThis.fetch = async (url, options) => {
  process.stderr.write(JSON.stringify({ url, ticket: options.headers['x-qwen-ticket'], userAgent: options.headers['User-Agent'] }) + '\\n');
  return new Response(JSON.stringify({ retCode: 0, retValue: { isLogin: true } }));
};
`);
      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        QIANWEN_DEVICE_CLI_CREDENTIAL_BACKEND: 'file',
        QIANWEN_DEVICE_CLI_CREDENTIALS_DIR: credentialsDir,
        DO_NOT_TRACK: '1', // 隔离埋点：本测试只验构建/凭证/user-info wire，避免实跑 auth status 写真实 home 并发真实 AEM
      };
      delete childEnv.QIANWEN_DEVICE_CLI_QWEN_TICKET;
      const entry = path.join(projectDir, 'dist', 'index.js');
      const status = spawnSync(process.execPath, ['--require', hookPath, entry, '--json', 'auth', 'status'], {
        cwd: tempDir,
        env: childEnv,
        encoding: 'utf8',
      });
      assert.equal(status.status, 0, status.stderr);
      assert.deepEqual(JSON.parse(status.stdout), { success: true, data: { isLogin: true } });
      assert.deepEqual(JSON.parse(status.stderr), {
        url: `${target.origin}/api/qwDevice/user/info`,
        ticket: target.ticket,
        userAgent: `qianwen-device-cli/${fixtureVersion}`,
      });

      const packed = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
        cwd: projectDir,
        encoding: 'utf8',
      });
      assert.equal(packed.status, 0, packed.stderr);
      const files: Array<{ path: string }> = JSON.parse(packed.stdout)[0].files;
      assert.ok(files.some(file => file.path === 'dist/index.js'));
      assert.ok(files.some(file => file.path === 'dist/device/qr-page.html'),
        '扫码页模板须随 CLI 分发');
      assert.ok(files.some(file => file.path === 'dist/aiui/workbench/workbench-ui.js'), '工作台 JS 须随 CLI 分发');
      const workbenchEntry = 'dist/aiui/workbench/index.html';
      assert.ok(files.some(file => file.path === workbenchEntry), 'Vite 生成的工作台入口须随 CLI 分发');
      const workbenchHtml = fs.readFileSync(path.join(projectDir, workbenchEntry), 'utf8');
      assert.match(workbenchHtml, /<script\b[^>]*\btype="module"[^>]*\bsrc="\.\/workbench-ui\.js"/,
        '构建后的 HTML 须用相对路径加载工作台脚本');
      assert.equal(files.some(file => file.path === 'dist/aiui/workbench.js' || file.path === 'dist/aiui/workbench-styles.js'), false,
        '纯浏览器源码不得作为 Node 产物冗余打包');
      assert.ok(files.some(file => file.path === 'lib/waft-lite/dist/waft-lite-wasm.wasm'),
        'AIUI WASM 须随 CLI 分发');
      assert.ok(files.some(file => file.path === 'lib/waft-lite/dist/waft-lite-wasm.data'),
        'AIUI 数据资源须随 CLI 分发');
      assert.equal(files.some(file => /^(src|test|dist-test|config|scripts)\//.test(file.path)), false,
        '源码、测试、配置源文件和发布脚本不得进入 CLI 包');
      assert.equal(files.some(file => file.path.startsWith('skills/') || file.path.startsWith('dist/skills/')), false,
        'the independently maintained SKILL must not be distributed with the CLI');
      fs.writeFileSync(path.join(projectDir, 'package.json'), JSON.stringify({ type: 'module' }));
      const help = spawnSync(process.execPath, [entry, '--help'], {
        cwd: tempDir,
        encoding: 'utf8',
      });
      assert.equal(help.status, 0, help.stderr);
      assert.match(help.stdout, /^Usage: qianwen-device-cli\b/m);
      assert.equal(help.stdout.includes('--env'), false);
      const version = spawnSync(process.execPath, [entry, '-V'], { cwd: tempDir, encoding: 'utf8' });
      assert.equal(version.status, 0, version.stderr);
      assert.equal(version.stdout.trim(), fixtureVersion);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
}

test('build injects aemPid sP27ie, copies vendored tracker into dist-test/lib only, and disables telemetry in test builds', () => {
  const cliManifest = JSON.parse(fs.readFileSync(path.join(CLI_ROOT, 'package.json'), 'utf8'));
  assert.equal(cliManifest.dependencies.undici, '^6.27.0'); // vendor 硬依赖
  // dist-test 由 npm test 前置 build:test 产出：测试构建默认关闭埋点 + vendor 拷入 dist-test/lib
  const testConfig = JSON.parse(fs.readFileSync(path.join(CLI_ROOT, 'dist-test/src/portal-config.json'), 'utf8'));
  assert.equal(testConfig.aemPid, 'sP27ie');
  assert.equal(testConfig.telemetry, false);
  assert.ok(fs.existsSync(path.join(CLI_ROOT, 'dist-test/lib/remote-telemetry/tracker.cjs')));
  assert.ok(fs.existsSync(path.join(CLI_ROOT, 'dist-test/lib/remote-telemetry/event-plugin.cjs')));

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-build-aem-'));
  const projectDir = path.join(tempDir, 'project');
  try {
    fs.mkdirSync(projectDir);
    for (const entry of ['src', 'workbench', 'scripts', 'config', 'lib', 'package.json', 'tsconfig.json', 'vite.config.ts']) {
      fs.cpSync(path.join(CLI_ROOT, entry), path.join(projectDir, entry), { recursive: true });
    }
    fs.symlinkSync(WORKSPACE_DEPENDENCIES, path.join(projectDir, 'node_modules'), 'dir');
    const build = spawnSync('npm', ['run', 'build:prod'], { cwd: projectDir, encoding: 'utf8' });
    assert.equal(build.status, 0, build.stderr || build.stdout);
    const prodConfig = JSON.parse(fs.readFileSync(path.join(projectDir, 'dist/portal-config.json'), 'utf8'));
    assert.equal(prodConfig.aemPid, 'sP27ie');
    assert.equal(prodConfig.telemetry, undefined);
    assert.equal(fs.existsSync(path.join(projectDir, 'dist/lib')), false); // prod 产物 ../../lib 直接解析到包根 lib/，不冗余拷贝
    const override = spawnSync('npm', ['run', 'build:prod'], {
      cwd: projectDir, encoding: 'utf8', env: { ...process.env, QIANWEN_DEVICE_CLI_AEM_PID: 'override-pid' },
    });
    assert.equal(override.status, 0, override.stderr || override.stdout);
    const overridden = JSON.parse(fs.readFileSync(path.join(projectDir, 'dist/portal-config.json'), 'utf8'));
    assert.equal(overridden.aemPid, 'override-pid');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
