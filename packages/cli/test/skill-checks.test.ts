/**
 * Skill 格式/安全/隐私检查与工具依赖命令的 wire 契约测试
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { PortalError } from '../src/client.js';
import {
  detectSkillPrivacy,
  formatVerdict,
  getLatestFormatValidation,
  getLatestSecurityScan,
  listToolsForSkill,
  publishSkillReferencedPlugins,
  refreshSkillToolVersions,
  scanVerdict,
  startFormatValidation,
  startSecurityScan,
} from '../src/skill/checks.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

function withInputFile<T>(value: unknown, exercise: (file: string) => Promise<T>): Promise<T> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-checks-'));
  const file = path.join(directory, 'input.json');
  fs.writeFileSync(file, JSON.stringify(value));
  return exercise(file).finally(() => fs.rmSync(directory, { recursive: true, force: true }));
}

test('扫描判定空数组与混合状态为 pending，不看单个结果', () => {
  assert.equal(scanVerdict([]), 'pending');
  assert.equal(scanVerdict([
    { asyncStatus: 'PASS', riskCount: 0, createTime: 'fixture' },
    { asyncStatus: 'RUNNING', riskCount: 0, createTime: 'fixture' },
  ]), 'pending');
  assert.equal(scanVerdict([{ asyncStatus: 'FAIL', riskCount: 1, createTime: 'fixture' }]), 'failed');
  assert.equal(scanVerdict([{ asyncStatus: 'EXCEPTION', riskCount: 0, createTime: 'fixture' }]), 'failed');
  assert.equal(scanVerdict([{ asyncStatus: 'PASS', riskCount: 0, createTime: 'fixture' }]), 'passed');
  assert.equal(scanVerdict([{ asyncStatus: 'UNKNOWN', riskCount: 0, createTime: 'fixture' }]), 'pending');
});

test('格式判定以明细为准，latest 的 passed="1" 不误判 pending', () => {
  assert.equal(formatVerdict({
    passed: '1', warningCount: 0, errorCount: 0,
    checkItems: [{ name: 'SKILL_MD_EXISTS', result: 'PASS', violations: null }],
  }), 'passed');
});

test('提示卡违规即使 result 为 PASS 也阻断格式判定', () => {
  assert.equal(formatVerdict({
    passed: '1', errorCount: 0,
    checkItems: [{
      name: 'TOOL_VERSION_VALID',
      result: 'PASS',
      violations: [{ action: 'PUBLISH_PLUGIN', type: 'TOOL_UNPUBLISHED', pluginCode: 'p.a' }],
    }],
  }), 'failed');
});

test('WARN 项不阻断格式判定', () => {
  assert.equal(formatVerdict({
    passed: '1', warningCount: 1, errorCount: 0,
    checkItems: [
      { name: 'SKILL_MD_EXISTS', result: 'PASS' },
      { name: 'DESCRIPTION_VALID', result: 'WARN', message: '描述偏短' },
    ],
  }), 'passed');
});

test('无明细时仅 start 口径的 passed="true" 判通过，其余保守 pending', () => {
  assert.equal(formatVerdict({ passed: '1', errorCount: 0 }), 'pending');
  assert.equal(formatVerdict({ passed: '1', errorCount: 0, checkItems: [] }), 'pending');
  assert.equal(formatVerdict({ passed: 'true', errorCount: 0, checkItems: [] }), 'passed');
});

test('旧字段 toolVersionViolations 同样阻断格式判定', () => {
  assert.equal(formatVerdict({
    passed: '1', errorCount: 0,
    checkItems: [{ name: 'TOOL_VERSION_VALID', result: 'PASS', toolVersionViolations: [{ pluginCode: 'p.a' }] }],
  }), 'failed');
});

test('格式校验 start 保留 passed 字符串，失败非零且带安全明细', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { id: 1, passed: 'true', warningCount: 0, errorCount: 0, createTime: 't', checkItems: [] } }),
    async (portal, calls) => {
      const result = await startFormatValidation(portal, 'abcde-s');
      assert.equal(result.passed, 'true');
      assert.deepEqual(calls[0].body, { payload: [{ slug: 'abcde-s' }] });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/startFormatValidation');
    },
  );
  await withPortalFixture(
    () => ({
      success: true,
      data: {
        id: 2, passed: 'false', warningCount: 0, errorCount: 1, createTime: 't', operator: 'someone',
        checkItems: [{ name: 'SKILL_MD', result: 'FAIL', message: '缺少描述' }],
      },
    }),
    async (portal) => {
      const out: string[] = [];
      const code = await runCli(['skill', 'validate', 'start', 'abcde-s', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 1);
      const envelope = JSON.parse(out.join(''));
      assert.equal(envelope.error.details.passed, 'false');
      assert.equal(envelope.error.details.checkItems[0].name, 'SKILL_MD');
      assert.equal('operator' in envelope.error.details, false);
    },
  );
});

test('格式 status 查询 null 为 pending，PUBLISH_PLUGIN 项不触发发布', async () => {
  await withPortalFixture(
    () => ({ success: true, data: null }),
    async (portal, calls) => {
      const out: string[] = [];
      const code = await runCli(['skill', 'validate', 'status', 'abcde-s', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 0);
      const envelope = JSON.parse(out.join(''));
      assert.equal(envelope.data.verdict, 'pending');
      assert.equal(envelope.data.validation, null);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/getLatestFormatValidation');
    },
  );
  await withPortalFixture(
    () => ({
      success: true,
      data: {
        id: 3, passed: 'false', warningCount: 0, errorCount: 1, createTime: 't',
        checkItems: [{ name: 'PUBLISH_PLUGIN', result: 'FAIL', message: '存在待发布插件' }],
      },
    }),
    async (portal, calls) => {
      const out: string[] = [];
      const code = await runCli(['skill', 'validate', 'status', 'abcde-s', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 0);
      const envelope = JSON.parse(out.join(''));
      assert.equal(envelope.data.verdict, 'failed');
      assert.equal(envelope.data.validation.checkItems[0].name, 'PUBLISH_PLUGIN');
      assert.equal(calls.length, 1);
    },
  );
});

test('安全扫描 start 返回触发记录，status 混合状态保留 pending', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [{ asyncStatus: 'RUNNING', gopExtBizNo: 'biz-1' }] }),
    async (portal, calls) => {
      const records = await startSecurityScan(portal, 'abcde-s');
      assert.deepEqual(records, [{ asyncStatus: 'RUNNING', gopExtBizNo: 'biz-1' }]);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/startSecurityScan');
      assert.deepEqual(calls[0].body, { payload: [{ slug: 'abcde-s' }] });
    },
  );
  await withPortalFixture(
    () => ({
      success: true,
      data: [
        { asyncStatus: 'PASS', riskCount: 0, createTime: 't' },
        { asyncStatus: 'RUNNING', riskCount: 0, createTime: 't' },
      ],
    }),
    async (portal, calls) => {
      const out: string[] = [];
      const code = await runCli(['skill', 'scan', 'status', 'abcde-s', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 0);
      const envelope = JSON.parse(out.join(''));
      assert.equal(envelope.data.verdict, 'pending');
      assert.equal(envelope.data.records.length, 2);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/getLatestSecurityScan');
    },
  );
});

test('隐私检测保留 null 与空数组区别', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { privacyScopes: null } }),
    async (portal, calls) => {
      const result = await detectSkillPrivacy(portal, 'abcde-s');
      assert.equal(result.privacyScopes, null);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/detectSkillPrivacy');
      assert.deepEqual(calls[0].body, { payload: [{ slug: 'abcde-s' }] });
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: { privacyScopes: [] } }),
    async (portal) => {
      const result = await detectSkillPrivacy(portal, 'abcde-s');
      assert.deepEqual(result.privacyScopes, []);
    },
  );
});

test('工具候选无筛选发送空对象，refresh 需 --yes', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { pluginList: [] } }),
    async (portal, calls) => {
      await listToolsForSkill(portal);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/toolFacade/listToolsForSkill');
      assert.deepEqual(calls[0].body, { payload: [{}] });
      await listToolsForSkill(portal, { keyword: '天气' });
      assert.deepEqual(calls[1].body, { payload: [{ keyword: '天气' }] });
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: { changed: true, skillMd: '# x', toolSchema: null } }),
    async (portal, calls) => {
      const out: string[] = [];
      const err: string[] = [];
      const denied = await runCli(['skill', 'tools', 'refresh', 'abcde-s', '--json'], {
        stdout: text => out.push(text),
        stderr: text => err.push(text),
        createApi: () => portal,
      });
      assert.equal(denied, 2);
      assert.equal(calls.length, 0);
      out.length = 0;
      const code = await runCli(['skill', 'tools', 'refresh', 'abcde-s', '--yes', '--json'], {
        stdout: text => out.push(text),
        stderr: text => err.push(text),
        createApi: () => portal,
      });
      assert.equal(code, 0);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/refreshSkillToolVersions');
      assert.deepEqual(calls[0].body, { payload: [{ slug: 'abcde-s' }] });
      assert.equal(JSON.parse(out.join('')).data.changed, true);
      assert.ok(err.join('').includes('重新'));
    },
  );
});

test('依赖发布必须显式非空 pluginCodes 与 --yes，完整 body 发送', async () => {
  await withInputFile({ pluginCodes: ['p.a', 'p.b'], comment: '依赖发布' }, async file => {
    await withPortalFixture(
      () => ({ success: true, data: { publishedPlugins: [{ pluginCode: 'p.a', version: '20261125000000' }], changed: true, skillMd: '# x' } }),
      async (portal, calls) => {
        const out: string[] = [];
        const denied = await runCli(['skill', 'tools', 'publish', 'abcde-s', '--input', file, '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(denied, 2);
        assert.equal(calls.length, 0);
        out.length = 0;
        const code = await runCli(['skill', 'tools', 'publish', 'abcde-s', '--input', file, '--yes', '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 0);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/publishSkillReferencedPlugins');
        assert.deepEqual(calls[0].body, { payload: [{ slug: 'abcde-s', pluginCodes: ['p.a', 'p.b'], comment: '依赖发布' }] });
      },
    );
  });
  await withInputFile({ pluginCodes: [] }, async file => {
    await withPortalFixture(
      () => ({ success: true, data: {} }),
      async (portal, calls) => {
        const out: string[] = [];
        const code = await runCli(['skill', 'tools', 'publish', 'abcde-s', '--input', file, '--yes', '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 2);
        assert.equal(calls.length, 0);
      },
    );
  });
  await withPortalFixture(
    () => ({ success: true, data: {} }),
    async (portal) => {
      await assert.rejects(() => publishSkillReferencedPlugins(portal, 'abcde-s', [''], undefined), Error);
      await assert.rejects(() => publishSkillReferencedPlugins(portal, 'abcde-s', ['p.a'], 'x'.repeat(201)), Error);
    },
  );
});

test('扫描 start 触发即失败时命令非零', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [{ asyncStatus: 'FAIL', gopExtBizNo: 'biz-1' }] }),
    async (portal) => {
      const out: string[] = [];
      const code = await runCli(['skill', 'scan', 'start', 'abcde-s', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 1);
      assert.equal(JSON.parse(out.join('')).error.code, 'SCAN_FAILED');
    },
  );
});

test('检查函数业务失败保留 PortalError', async () => {
  await withPortalFixture(
    () => ({ success: false, errorCode: 500, errorMessage: '无权限' }),
    async (portal) => {
      await assert.rejects(() => getLatestFormatValidation(portal, 's'), PortalError);
      await assert.rejects(() => getLatestSecurityScan(portal, 's'), PortalError);
      await assert.rejects(() => refreshSkillToolVersions(portal, 's'), PortalError);
    },
  );
});

test('skill validate start 与 formatVerdict 口径统一：passed="1" 但含错误或违规时返回 VALIDATION_FAILED', async () => {
  for (const data of [
    { id: 10, passed: '1', warningCount: 0, errorCount: 1, checkItems: [] },
    {
      id: 11, passed: '1', warningCount: 0, errorCount: 0,
      checkItems: [{ name: 'TOOL_VERSION_VALID', result: 'PASS', violations: [{ action: 'PUBLISH_PLUGIN', pluginCode: 'p.a' }] }],
    },
  ]) {
    await withPortalFixture(
      () => ({ success: true, data }),
      async portal => {
        const out: string[] = [];
        const code = await runCli(['--json', 'skill', 'validate', 'start', 'abcde-s'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 1);
        const envelope = JSON.parse(out.join(''));
        assert.equal(envelope.error.code, 'VALIDATION_FAILED');
      },
    );
  }
});