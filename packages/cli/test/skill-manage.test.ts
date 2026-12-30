/**
 * Skill 创建/复制/模板/删除与既有查询迁移的 wire 契约测试
 * @date 2026-11-25
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { InvalidArgumentError } from 'commander';

import { PortalError } from '../src/client.js';
import { buildConfig } from '../src/build-config.js';
import {
  copySkill,
  createSkill,
  createSkillFromTemplate,
  deleteSkill,
  getSkillOptions,
  listSkillTemplates,
  updateSkillInfo,
} from '../src/skill/manage.js';
import { runCli } from '../src/cli.js';
import { withPortalFixture } from './support/portal-fixture.js';

function withInputFile<T>(value: unknown, exercise: (file: string) => Promise<T>): Promise<T> {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-skill-'));
  const file = path.join(directory, 'input.json');
  fs.writeFileSync(file, JSON.stringify(value));
  return exercise(file).finally(() => fs.rmSync(directory, { recursive: true, force: true }));
}

test('创建后保留服务端完整 slug 和位置参数', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { slug: 'abcde-weather', displaySlug: 'weather' } }),
    async (portal, calls) => {
      const created = await createSkill(portal, { name: '天气', description: '查询天气', slug: 'weather' });
      assert.equal(created.slug, 'abcde-weather');
      assert.deepEqual(calls[0].body, { payload: [{ name: '天气', description: '查询天气', slug: 'weather' }] });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/createSkill');
    },
  );
});

test('skill create 命令输出完整 slug，缺 slug 退出 2 零请求', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { slug: 'abcde-weather', displaySlug: 'weather' } }),
    async (portal, calls) => {
      await withInputFile({ name: '天气', description: '查询天气', slug: 'weather' }, async file => {
        const out: string[] = [];
        const code = await runCli(['skill', 'create', '--input', file, '--yes', '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 0);
        assert.equal(JSON.parse(out.join('')).data.slug, 'abcde-weather');
      });
      await withInputFile({ name: '天气', description: '查询天气' }, async file => {
        const out: string[] = [];
        const code = await runCli(['skill', 'create', '--input', file, '--yes', '--json'], {
          stdout: text => out.push(text),
          stderr: () => {},
          createApi: () => portal,
        });
        assert.equal(code, 2);
        assert.equal(JSON.parse(out.join('')).error.code, 'USAGE_ERROR');
      });
      assert.equal(calls.length, 1);
    },
  );
});

test('创建 deviceCompact 必须是字符串数组', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { slug: 's', displaySlug: 's' } }),
    async (portal, calls) => {
      await assert.rejects(
        () => createSkill(portal, { name: 'n', description: 'd', slug: 's', deviceCompact: [1] as unknown as string[] }),
        InvalidArgumentError,
      );
      await createSkill(portal, { name: 'n', description: 'd', slug: 's', deviceCompact: ['gop:d:all'] });
      assert.deepEqual(calls[0].body, { payload: [{ name: 'n', description: 'd', slug: 's', deviceCompact: ['gop:d:all'] }] });
    },
  );
});

test('删除显式发送 confirmSlug，且保留 false 业务失败', async () => {
  await withPortalFixture(
    () => ({ success: true, data: false }),
    async (portal, calls) => {
      await assert.rejects(
        () => deleteSkill(portal, 'abcde-weather'),
        (error: unknown) => error instanceof PortalError && error.message === '平台未确认 Skill 删除',
      );
      assert.equal(calls.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/deleteSkill');
      assert.deepEqual(calls[0].body, { payload: [{ slug: 'abcde-weather', confirmSlug: 'abcde-weather' }] });
    },
  );
});

test('skill delete 缺 --yes 零请求，--yes 后发送完整确认字段', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      const out: string[] = [];
      const denied = await runCli(['skill', 'delete', 'abcde-weather', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(denied, 2);
      assert.equal(calls.length, 0);
      const code = await runCli(['skill', 'delete', 'abcde-weather', '--yes', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 0);
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].body, { payload: [{ slug: 'abcde-weather', confirmSlug: 'abcde-weather' }] });
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: false }),
    async (portal) => {
      const out: string[] = [];
      const code = await runCli(['skill', 'delete', 'abcde-weather', '--yes', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 1);
      assert.equal(JSON.parse(out.join('')).error.code, 'BUSINESS_ERROR');
    },
  );
});

test('skill update --yes 提交修改并输出更新结果', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      const output: string[] = [];
      const code = await runCli(['--json', 'skill', 'update', 'abcde-weather', '--name', '新名', '--description', '新描述', '--yes'], {
        stdout: text => output.push(text),
        stderr: () => {},
        createApi: () => portal,
      });
      assert.equal(code, 0);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/quickUpdateSkillInfo');
      assert.deepEqual(calls[0].body, { payload: [{ slug: 'abcde-weather', name: '新名', description: '新描述' }] });
      assert.deepEqual(JSON.parse(output.join('')), { success: true, data: { updated: true, slug: 'abcde-weather' } });
    },
  );
});

test('快捷修改发送 slug/name/description，false 报错', async () => {
  await withPortalFixture(
    () => ({ success: true, data: true }),
    async (portal, calls) => {
      await updateSkillInfo(portal, 'abcde-weather', '新名', '新描述');
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/quickUpdateSkillInfo');
      assert.deepEqual(calls[0].body, { payload: [{ slug: 'abcde-weather', name: '新名', description: '新描述' }] });
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: false }),
    async (portal) => {
      await assert.rejects(() => updateSkillInfo(portal, 's', 'n', 'd'), PortalError);
    },
  );
});

test('复制只发送 slug/name/description，不发送 targetSlug', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { slug: 'abcde-copy', displaySlug: 'copy' } }),
    async (portal, calls) => {
      const copied = await copySkill(portal, { slug: 'abcde-weather', name: '副本', targetSlug: 'should-not-send' });
      assert.deepEqual(copied, { slug: 'abcde-copy', displaySlug: 'copy' });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/copySkill');
      assert.deepEqual(calls[0].body, { payload: [{ slug: 'abcde-weather', name: '副本' }] });
    },
  );
});

test('模板列表无过滤发送空对象参数，模板创建必有 templateId/slug/name', async () => {
  await withPortalFixture(
    () => ({ success: true, data: [{ templateId: 't1', name: '模板' }] }),
    async (portal, calls) => {
      const templates = await listSkillTemplates(portal);
      assert.deepEqual(templates, [{ templateId: 't1', name: '模板' }]);
      assert.deepEqual(calls[0].body, { payload: [{}] });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/getSkillTemplates');
    },
  );
  await withPortalFixture(
    () => ({ success: true, data: { slug: 'abcde-tpl', displaySlug: 'tpl' } }),
    async (portal, calls) => {
      await assert.rejects(
        () => createSkillFromTemplate(portal, { slug: 'tpl', name: 'n' }),
        InvalidArgumentError,
      );
      const created = await createSkillFromTemplate(portal, {
        templateId: 't1', slug: 'tpl', name: 'n', description: 'd', deviceCompact: ['gop:d:all'], extra: 'x',
      });
      assert.equal(created.slug, 'abcde-tpl');
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].body, {
        payload: [{ templateId: 't1', slug: 'tpl', name: 'n', description: 'd', deviceCompact: ['gop:d:all'] }],
      });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/createSkillFromTemplate');
    },
  );
});

test('skill options 发送 payload:[{}] 而非空数组', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { visibility: [], deviceCompact: [] } }),
    async (portal, calls) => {
      const options = await getSkillOptions(portal);
      assert.deepEqual(options, { visibility: [], deviceCompact: [] });
      assert.deepEqual(calls[0].body, { payload: [{}] });
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/getSkillOptions');
    },
  );
});

test('skill get 迁移后仅调用 getSkillBySlug，不刷新工具版本', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { slug: 'abcde-weather', name: '天气' } }),
    async (portal, calls) => {
      const out: string[] = [];
      const code = await runCli(['skill', 'get', 'abcde-weather', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createPortal: () => portal,
      });
      assert.equal(code, 0);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/skillFacade/getSkillBySlug');
      assert.deepEqual(calls[0].body, { payload: [{ slug: 'abcde-weather' }] });
    },
  );
});

test('skill get 平台返回 null 时报 NOT_FOUND_OR_DENIED，不误报成功', async () => {
  await withPortalFixture(
    () => ({ success: true, data: null }),
    async (portal) => {
      const out: string[] = [];
      const code = await runCli(['skill', 'get', 'no-such-slug', '--json'], {
        stdout: text => out.push(text),
        stderr: () => {},
        createPortal: () => portal,
      });
      assert.equal(code, 1);
      const envelope = JSON.parse(out.at(-1)!);
      assert.equal(envelope.success, false);
      assert.equal(envelope.error.code, 'NOT_FOUND_OR_DENIED');
    },
  );
});

test('skill list 每项输出平台 URL 且保留原字段', async () => {
  const out: string[] = [];
  const code = await runCli(['skill', 'list', '--json'], {
    stdout: text => out.push(text), stderr: () => {},
    createPortal: () => ({
      async identity() { return { isLogin: true }; },
      async query() { return { total: 1, list: [{ slug: 'abc-weather', name: '天气', stage: 'developing' }] }; },
    }),
  });
  assert.equal(code, 0);
  const item = JSON.parse(out.join('')).data.list[0];
  assert.equal(item.platformUrl, `${buildConfig.origin}/aistudio/skill-editor?slug=abc-weather`);
  assert.equal(item.name, '天气');
  assert.equal(item.stage, 'developing');
});

test('skill get 输出平台 URL 且保留原字段', async () => {
  const out: string[] = [];
  const code = await runCli(['skill', 'get', 'abc-weather', '--json'], {
    stdout: text => out.push(text), stderr: () => {},
    createPortal: () => ({
      async identity() { return { isLogin: true }; },
      async query() { return { slug: 'abc-weather', name: '天气', description: '查询天气' }; },
    }),
  });
  assert.equal(code, 0);
  const data = JSON.parse(out.join('')).data;
  assert.equal(data.platformUrl, `${buildConfig.origin}/aistudio/skill-editor?slug=abc-weather`);
  assert.equal(data.description, '查询天气');
});

test('skill categories 查询市场类目字典', async () => {
  const out: string[] = [];
  let called: unknown[] | null = null;
  const code = await runCli(['skill', 'categories', '--json'], {
    stdout: text => out.push(text), stderr: () => {},
    createPortal: () => ({
      async identity() { return { isLogin: true }; },
      async query(service: string, operation: string, fields: Record<string, unknown>) {
        called = [service, operation, fields];
        return { categories: [{ code: 'weather', name: '天气', sort: 1 }] };
      },
    }),
  });
  assert.equal(code, 0);
  assert.deepEqual(called, ['marketOpsFacade', 'getMarketDict', {}]);
  assert.deepEqual(JSON.parse(out.join('')).data, { categories: [{ code: 'weather', name: '天气', sort: 1 }] });
});

test('skill categories 响应缺 categories 报结构异常', async () => {
  const code = await runCli(['skill', 'categories', '--json'], {
    stdout: () => {}, stderr: () => {},
    createPortal: () => ({
      async identity() { return { isLogin: true }; },
      async query() { return {}; },
    }),
  });
  assert.equal(code, 1);
});

test('skill aiui list 按 skillSlug 查询屏显模板并原样透传', async () => {
  const out: string[] = [];
  let called: unknown[] | null = null;
  const templates = [{
    id: 12,
    name: 'weather-detail',
    uri: 'waft://lite/dsl/weather/detail',
    templateXml: '<page/>',
    dataSourceMock: { city: '杭州' },
    config: { a: 1 },
  }];
  const code = await runCli(['skill', 'aiui', 'list', 'abc-weather', '--json'], {
    stdout: text => out.push(text), stderr: () => {},
    createPortal: () => ({
      async identity() { return { isLogin: true }; },
      async query(service: string, operation: string, fields: Record<string, unknown>) {
        called = [service, operation, fields];
        return templates;
      },
    }),
  });
  assert.equal(code, 0);
  assert.deepEqual(called, ['uiTemplateFacade', 'listTemplates', { skillSlug: 'abc-weather' }]);
  assert.deepEqual(JSON.parse(out.join('')).data, templates);
});

test('skill aiui save 创建 XML 只发送白名单字段并原样输出服务端回执', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { templateId: 123, affectedTemplates: [123] } }),
    async (portal, calls) => {
      await withInputFile({
        name: 'Weather2-Detail',
        templateXml: '<view/>',
        skillSlug: 'other-skill',
        description: '不应透传',
        config: { extra: true },
        dataSourceSchema: { type: 'object' },
      }, async file => {
        const out: string[] = [];
        const code = await runCli(['skill', 'aiui', 'save', 'abc-weather', '--input', file, '--yes', '--json'], {
          stdout: text => out.push(text), stderr: () => {}, createApi: () => portal,
        });
        assert.equal(code, 0);
        assert.equal(calls.length, 1);
        assert.equal(calls[0].method, 'POST');
        assert.equal(calls[0].endpoint, '/api/qwDevice/hsf/uiTemplateFacade/saveTemplate');
        assert.deepEqual(calls[0].body, {
          payload: [{ skillSlug: 'abc-weather', name: 'Weather2-Detail', templateXml: '<view/>' }],
        });
        assert.deepEqual(JSON.parse(out.join('')).data, { templateId: 123, affectedTemplates: [123] });
      });
    },
  );
});

test('skill aiui save 更新数据保留模板 ID 和 null 数据', async () => {
  const scenarios = [
    {
      input: { templateId: 123, name: '2-detail', dataSourceMock: { city: '杭州' } },
      expected: { payload: [{ templateId: 123, skillSlug: 'abc-weather', name: '2-detail', dataSourceMock: { city: '杭州' } }] },
    },
    {
      input: { templateId: 123, name: '2-detail', dataSourceMock: null },
      expected: { payload: [{ templateId: 123, skillSlug: 'abc-weather', name: '2-detail', dataSourceMock: null }] },
    },
  ];
  for (const scenario of scenarios) {
    await withPortalFixture(
      () => ({ success: true, data: { templateId: 123 } }),
      async (portal, calls) => {
        await withInputFile(scenario.input, async file => {
          const out: string[] = [];
          const code = await runCli(['skill', 'aiui', 'save', 'abc-weather', '--input', file, '--yes', '--json'], {
            stdout: text => out.push(text), stderr: () => {}, createApi: () => portal,
          });
          assert.equal(code, 0);
          assert.equal(calls.length, 1);
          assert.deepEqual(calls[0].body, scenario.expected);
          assert.deepEqual(JSON.parse(out.join('')).data, { templateId: 123 });
        });
      },
    );
  }
});

test('skill aiui save 省略 null ID 且空 XML 原样交服务端校验', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { templateId: 124 } }),
    async (portal, calls) => {
      await withInputFile({ templateId: null, name: 'empty-page', templateXml: '' }, async file => {
        const code = await runCli(['skill', 'aiui', 'save', 'abc-weather', '--input', file, '--yes', '--json'], {
          stdout: () => {}, stderr: () => {}, createApi: () => portal,
        });
        assert.equal(code, 0);
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0].body, {
          payload: [{ skillSlug: 'abc-weather', name: 'empty-page', templateXml: '' }],
        });
      });
    },
  );
});

test('skill aiui save 非法模板名称退出 2 且不发业务请求', async () => {
  await withPortalFixture(
    () => ({ success: true, data: { templateId: 123 } }),
    async (portal, calls) => {
      for (const name of ['天气', 'weather detail', 'weather_detail', 'weather.detail', 'weather/detail', ' weather-detail ', 'Ｗeather', 'weather\n']) {
        await withInputFile({ name, templateXml: '<view/>' }, async file => {
          const out: string[] = [];
          const code = await runCli(['skill', 'aiui', 'save', 'abc-weather', '--input', file, '--yes', '--json'], {
            stdout: text => out.push(text), stderr: () => {}, createApi: () => portal,
          });
          assert.equal(code, 2, name);
          const error = JSON.parse(out.join('')).error;
          assert.equal(error.code, 'USAGE_ERROR');
          assert.match(error.message, /模板名称/, name);
          assert.equal(calls.length, 0, name);
        });
      }
    },
  );
});

test('skill aiui save 名称校验不依赖登录或客户端创建', async () => {
  await withInputFile({ name: '天气详情', templateXml: '<view/>' }, async file => {
    const out: string[] = [];
    let createdClients = 0;
    const code = await runCli(['skill', 'aiui', 'save', 'abc-weather', '--input', file, '--yes', '--json'], {
      stdout: text => out.push(text), stderr: () => {},
      createApi: () => {
        createdClients += 1;
        throw new PortalError('AUTH_REQUIRED', '请先登录');
      },
    });
    assert.equal(code, 2);
    assert.equal(createdClients, 0);
    assert.match(JSON.parse(out.join('')).error.message, /模板名称/);
  });
});

test('skill aiui save 非法输入退出 2 且不发业务请求', async () => {
  const invalidInputs = [
    { input: { name: '', templateXml: '<view/>' }, message: /name/ },
    { input: { name: 'page' }, message: /templateXml.*dataSourceMock/ },
    { input: { name: 'page', templateXml: '<view/>', dataSourceMock: {} }, message: /templateXml.*dataSourceMock/ },
    { input: { name: 'page', templateXml: null, dataSourceMock: null }, message: /templateXml.*dataSourceMock/ },
    { input: { name: 'page', templateXml: null }, message: /类型/ },
    { input: { name: 'page', templateXml: 1 }, message: /类型/ },
    { input: { name: 'page', dataSourceMock: [] }, message: /类型/ },
    { input: { name: 'page', dataSourceMock: 'data' }, message: /类型/ },
    { input: { name: 'page', dataSourceMock: false }, message: /类型/ },
    { input: { name: 'page', templateXml: '<view/>', meta: {} }, message: /meta/ },
    ...[0, -1, 1.5, '123', 9007199254740992].map(templateId => ({
      input: { name: 'page', templateXml: '<view/>', templateId }, message: /templateId/,
    })),
  ];
  await withPortalFixture(
    () => ({ success: true, data: { templateId: 123 } }),
    async (portal, calls) => {
      for (const scenario of invalidInputs) {
        await withInputFile(scenario.input, async file => {
          const out: string[] = [];
          const code = await runCli(['skill', 'aiui', 'save', 'abc-weather', '--input', file, '--yes', '--json'], {
            stdout: text => out.push(text), stderr: () => {}, createApi: () => portal,
          });
          assert.equal(code, 2);
          const error = JSON.parse(out.join('')).error;
          assert.equal(error.code, 'USAGE_ERROR');
          assert.match(error.message, scenario.message);
          assert.equal(calls.length, 0);
        });
      }
    },
  );
});

test('skill aiui save 缺 --yes 时不读取输入或创建客户端', async () => {
  const out: string[] = [];
  let createdClients = 0;
  const code = await runCli(['skill', 'aiui', 'save', 'abc-weather', '--input', '/missing.json', '--json'], {
    stdout: text => out.push(text), stderr: () => {},
    createApi: () => {
      createdClients += 1;
      throw new Error('不应创建客户端');
    },
  });
  assert.equal(code, 2);
  assert.equal(createdClients, 0);
  assert.match(JSON.parse(out.join('')).error.message, /--yes/);
});

test('skill aiui save 平台业务失败退出 1 并保留原错误且不重试', async () => {
  await withPortalFixture(
    () => ({ success: false, errorCode: 43001, errorMessage: '模板参数校验失败', data: null }),
    async (portal, calls) => {
      await withInputFile({ name: 'page', templateXml: '<view/>' }, async file => {
        const out: string[] = [];
        const code = await runCli(['skill', 'aiui', 'save', 'abc-weather', '--input', file, '--yes', '--json'], {
          stdout: text => out.push(text), stderr: () => {}, createApi: () => portal,
        });
        assert.equal(code, 1);
        assert.equal(calls.length, 1);
        const result = JSON.parse(out.join(''));
        assert.equal(result.success, false);
        assert.equal(result.error.message, '模板参数校验失败');
      });
    },
  );
});

test('skill aiui save 支持 --name --xml/--data [--template-id] 直读文件免转义并与 --input 互斥', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qianwen-device-cli-aiui-save-direct-'));
  const xmlFile = path.join(dir, 'template.xml');
  const dataFile = path.join(dir, 'data.json');
  const inputFile = path.join(dir, 'input.json');
  const xmlContent = '<view width="100%" height="100%">\n  <label text="{{city}}" />\n</view>\n';
  fs.writeFileSync(xmlFile, xmlContent);
  fs.writeFileSync(dataFile, JSON.stringify({ city: '杭州', temp: 22 }));
  fs.writeFileSync(inputFile, JSON.stringify({ name: 'weather-detail', templateXml: '<view/>' }));
  try {
    await withPortalFixture(
      () => ({ success: true, data: { templateId: 456 } }),
      async (portal, calls) => {
        const outXml: string[] = [];
        const codeXml = await runCli(
          ['--json', 'skill', 'aiui', 'save', 'abc-weather', '--name', 'weather-detail', '--xml', xmlFile, '--yes'],
          { stdout: text => outXml.push(text), stderr: () => {}, createApi: () => portal },
        );
        assert.equal(codeXml, 0);
        assert.equal(calls.length, 1);
        assert.deepEqual(calls[0].body, {
          payload: [{ skillSlug: 'abc-weather', name: 'weather-detail', templateXml: xmlContent }],
        });

        const outData: string[] = [];
        const codeData = await runCli(
          ['--json', 'skill', 'aiui', 'save', 'abc-weather', '--name', 'weather-detail', '--data', dataFile, '--template-id', '456', '--yes'],
          { stdout: text => outData.push(text), stderr: () => {}, createApi: () => portal },
        );
        assert.equal(codeData, 0);
        assert.equal(calls.length, 2);
        assert.deepEqual(calls[1].body, {
          payload: [{ skillSlug: 'abc-weather', name: 'weather-detail', templateId: 456, dataSourceMock: { city: '杭州', temp: 22 } }],
        });

        // 互斥与缺参全部退出 2 且零请求
        const invalidCombos = [
          ['--input', inputFile, '--xml', xmlFile, '--yes'],
          ['--input', inputFile, '--name', 'weather-detail', '--yes'],
          ['--name', 'weather-detail', '--xml', xmlFile, '--data', dataFile, '--yes'],
          ['--name', 'weather-detail', '--yes'],
          ['--xml', xmlFile, '--yes'],
          ['--yes'],
        ];
        for (const args of invalidCombos) {
          const out: string[] = [];
          const code = await runCli(['--json', 'skill', 'aiui', 'save', 'abc-weather', ...args], {
            stdout: text => out.push(text),
            stderr: () => {},
            createApi: () => portal,
          });
          assert.equal(code, 2, args.join(' '));
          assert.equal(JSON.parse(out.join('')).error.code, 'USAGE_ERROR');
        }
        assert.equal(calls.length, 2);
      },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});