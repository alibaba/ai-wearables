// @date 2026-12-29
import { useLayoutEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { createPortal, flushSync } from 'react-dom';
import { Button, ConfigProvider, Dropdown, Input, Modal, Select, Switch, Tooltip, type ButtonProps, type InputRef, type SelectProps } from 'antd';
import zhCN from 'antd/locale/zh_CN';
import { Search, Ellipsis, RotateCcw, Info, ArrowUp, ChevronDown, Crosshair, FileText, Maximize2, Minimize2, Mic, Plus, Trash2, Check, Braces } from 'lucide-react';
import type { WorkbenchBootstrap, WorkbenchUI } from '../src/aiui/workbench-types.ts';
import { WorkbenchPage } from './WorkbenchPage.tsx';

type ReloadChoice = 'cancel' | 'replace' | 'keep';

interface UiState {
  device: string;
  scenes: string[];
  scene: string;
  busy: boolean;
  applied: boolean;
  camera: boolean;
  full: boolean;
  original: boolean;
  level: string;
  source: string;
  sandbox?: boolean;
  stopped: boolean;
  stopping: boolean;
  locating: boolean;
  logClearDisabled: boolean;
  historyClearDisabled: boolean;
  chatBlocked: boolean;
  chatSendDisabled: boolean;
  voiceDisabled: boolean;
  uploadDisabled: boolean;
  running?: 'apply' | 'reset' | null;
  invalid?: boolean;
  latInvalid?: boolean;
  lngInvalid?: boolean;
  geoDirty?: boolean;
  replay?: boolean;
  version?: string;
  query?: string;
  copyScene?: ((name: string) => string) | null;
  dialog?: { canKeep: boolean; choose: (choice: ReloadChoice) => void } | null;
}

declare global {
  interface Window {
    workbenchUI: WorkbenchUI;
  }
}

const container = document.getElementById('ui-root')!;
const root = createRoot(container);
let page: ReactNode;
let slots: HTMLElement[] = [];
const writers = new Map<string, (value: string) => void>();
let state: UiState = {
  device: 'S1', scenes: [], scene: '', busy: true, applied: false, camera: false,
  full: false, original: false, level: '', source: '',
  stopped: false, stopping: false, locating: false,
  logClearDisabled: true, historyClearDisabled: true,
  chatBlocked: true, chatSendDisabled: true, voiceDisabled: true, uploadDisabled: true,
};
const ui: WorkbenchUI = window.workbenchUI = {
  update(patch: Partial<UiState>) {
    if ((Object.keys(patch) as Array<keyof UiState>).every(key => state[key] === patch[key])) return;
    state = { ...state, ...patch };
    flushSync(() => root.render(<Surface/>));
  },
  write(id: string, value: string) { flushSync(() => writers.get(id)?.(value)); },
  confirmReload(canKeep: boolean) {
    return new Promise<ReloadChoice>(resolve => {
      const choose = (choice: ReloadChoice) => { ui.update({ dialog: null }); resolve(choice); };
      ui.update({ dialog: { canKeep, choose } });
    });
  },
};

const theme = {
  token: {
    fontFamily: '"PingFang SC", -apple-system, system-ui, "Segoe UI", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Arial, sans-serif',
    colorPrimary: '#0011ff', colorBorder: 'rgba(0,0,0,.08)', borderRadius: 10,
    colorBgMask: 'rgba(0,0,0,.45)', boxShadowSecondary: '0 4px 16px rgba(13,14,20,.06)',
  },
  components: {
    Button: {
      colorPrimary: '#000', colorPrimaryHover: '#222', colorPrimaryActive: '#444',
      fontWeight: 600, defaultShadow: 'none', primaryShadow: 'none', dangerShadow: 'none', borderRadiusSM: 8,
    },
    Switch: { colorPrimary: '#421aff', trackHeightSM: 16, trackMinWidthSM: 28, handleSizeSM: 12 },
    Tooltip: { colorBgSpotlight: 'rgba(34,34,34,.95)' },
    Modal: { titleFontSize: 18, titleLineHeight: 26 / 18 },
  },
};

const fieldTheme = {
  token: {
    controlHeight: 36, borderRadius: 12, colorBorder: 'transparent', colorBgContainer: 'rgba(0,0,0,.04)',
    colorPrimaryHover: 'rgba(0,0,0,.08)', colorPrimary: 'rgba(0,0,0,.15)', controlOutline: 'rgba(0,0,0,.06)',
  },
  components: {
    Input: { activeBg: '#fff', activeShadow: '0 0 0 2.5px rgba(0,0,0,.06)' },
    Select: { activeOutlineColor: 'rgba(0,0,0,.06)' },
  },
};

const arrow = <ChevronDown size={14} aria-hidden="true"/>;
function FilledFields({ children }: { children: ReactNode }) {
  return <ConfigProvider theme={fieldTheme} select={{ suffixIcon: arrow }}>{children}</ConfigProvider>;
}

function FilterSelect({ label, ...props }: SelectProps & { label: string }) {
  return <Select {...props} aria-label={label} prefix={label} suffixIcon={arrow} popupMatchSelectWidth={false}/>;
}

interface TextControlProps {
  id: string;
  initial?: string;
  disabled?: boolean;
  placeholder?: string;
  inputMode?: 'decimal';
  'aria-label'?: string;
}

function TextControl({ id, initial = '', ...props }: TextControlProps) {
  const [value, setValue] = useState(initial);
  useLayoutEffect(() => { writers.set(id, setValue); return () => { writers.delete(id); }; }, [id]);
  const handleChange = (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const next = event.target.value;
    flushSync(() => setValue(next));
    document.getElementById(id)?.dispatchEvent(new Event('edited'));
  };
  if (id === 'data-source') {
    return <FilledFields><Input.TextArea id={id} value={value} onChange={handleChange} disabled={props.disabled} rows={3} spellCheck={false}
      aria-label="JSON 数据" aria-describedby="editor-notice" status={state.invalid ? 'error' : undefined}/></FilledFields>;
  }
  if (id === 'chat-input') {
    return <Input.TextArea id={id} value={value} onChange={handleChange} disabled={props.disabled} variant="borderless"
      autoSize={{ minRows: 2, maxRows: 6 }} placeholder="对眼镜说一句话，或添加图片…" aria-label="对话输入"/>;
  }
  if (id === 'device-lat' || id === 'device-lng') {
    const invalid = id === 'device-lat' ? state.latInvalid : state.lngInvalid;
    return <FilledFields><Input id={id} value={value} onChange={handleChange} inputMode={props.inputMode}
      aria-label={props['aria-label']} prefix={<span aria-hidden="true">{props['aria-label']}</span>}
      styles={{ input: { textAlign: 'right', fontVariantNumeric: 'tabular-nums' } }}
      status={invalid ? 'error' : undefined} aria-invalid={invalid} aria-describedby="device-notice"/></FilledFields>;
  }
  return <FilledFields><Input id={id} value={value} onChange={handleChange} placeholder={props.placeholder} aria-label={props['aria-label']}/></FilledFields>;
}

function GuideLabel({ cli }: { cli?: string }) {
  const [visible, setVisible] = useState(false);
  useLayoutEffect(() => {
    if (!visible) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopImmediatePropagation();
        setVisible(false);
      }
    };
    window.addEventListener('keydown', dismiss, true);
    return () => window.removeEventListener('keydown', dismiss, true);
  }, [visible]);
  const content = <div className="guide-body">
    <strong>如何用沙箱数据验证此草稿</strong>
    <p>本页不调用沙箱工具。要用目标 Skill 的真实回包验证草稿，请改用「Skill 沙箱联调」：</p>
    <p>1. 还没有平台 Skill：先在开放平台创建或导入 Skill 到工作区（不是发布），取响应里的完整 slug；确认目标模板已入库（没有时经确认先登记一份本地验证过的基线模板）。</p>
    <p>2. 已有平台 Skill：先纯沙箱跑一轮已入库基线，确认目标与登录态：</p>
    <p><code className="guide-command">{cli} --json skill aiui preview --slug &lt;完整slug&gt;</code></p>
    <p>3. 再带上本地草稿混调，验证未保存改动如何消费沙箱数据（模板名不一致时加 <code>--template-name</code>）：</p>
    <p><code className="guide-command">{cli} --json skill aiui preview --slug &lt;完整slug&gt; --xml template.xml</code></p>
    <p>混调页不提供 Mock 编辑；改样例数据请回到本预览页。保存改动须另行取得确认，预览不写回平台。</p>
  </div>;
  return <Tooltip placement="bottomRight" trigger={['hover', 'focus']} title={content}
    open={visible} onOpenChange={setVisible} mouseLeaveDelay={0.2}
    styles={{ root: { maxWidth: 'min(560px, calc(100vw - 32px))' } }}>
    <span className="guide-trigger" tabIndex={0}>
      <Info size={16} aria-hidden="true"/>沙箱指引
    </span>
  </Tooltip>;
}

function control(slot: HTMLElement) {
  const id = slot.dataset.ui ?? '';
  const button = (text: ReactNode, props: ButtonProps = {}, hint?: string) => {
    const item = <Button id={id} {...props}>{text}</Button>;
    return hint ? <Tooltip title={hint}>{item}</Tooltip> : item;
  };
  const change = <K extends keyof UiState>(key: K, value: UiState[K]) => {
    ui.update({ [key]: value });
    slot.dispatchEvent(new CustomEvent('choice', { detail: value }));
  };
  switch (id) {
    case 'guide-label': return <GuideLabel cli={slot.dataset.cli}/>;
    case 'device-model':
      return <Dropdown trigger={['click']} placement="bottomLeft" rootClassName="device-menu"
        disabled={state.stopped} menu={{
          selectable: true, selectedKeys: [state.device],
          items: ['S1', 'G1'].map(key => ({
            key, label:
              <span className="device-option">千问AI眼镜 {key}{key === state.device && <Check size={16} aria-hidden="true"/>}</span>,
          })),
          onClick: ({ key }) => change('device', key),
        }}>
        <Button id={id} type="text" aria-label={'设备型号 千问AI眼镜 ' + state.device}>千问AI眼镜 {state.device}<ChevronDown size={16}/></Button>
      </Dropdown>;
    case 'file-info':
      return <Dropdown trigger={['click']} placement="bottomRight" popupRender={() =>
        <div className="files"><b>{slot.dataset.label}</b><div>{slot.dataset.filename}</div>
          <span>{state.version}</span><b>数据来源</b><div>{slot.dataset.data}</div>
          {!state.sandbox && <span>当前场景 · {state.scene}</span>}</div>}>
        <Button id={id} type="text" size="small" icon={<FileText size={14}/>} aria-label={'模板详情 ' + slot.dataset.name}>
          <span className="truncate">{slot.dataset.name}</span><ChevronDown size={14}/></Button>
      </Dropdown>;
    case 'scenarios': return <FilledFields><Select id={id} style={{ width: '100%' }} aria-label="数据场景"
      options={state.scenes.map(value => ({ value, label: value }))} value={state.scene} disabled={state.busy}
      onChange={(value: string) => change('scene', value)}/></FilledFields>;
    case 'data-source': return <TextControl id={id} disabled={state.busy}/>;
    case 'chat-input': return <TextControl id={id} disabled={state.chatBlocked}/>;
    case 'voice-mock-input': return <TextControl id={id} placeholder="手动输入转写文本" aria-label="手动转写文本"/>;
    case 'device-lat': case 'device-lng': return <TextControl id={id} inputMode="decimal"
      aria-label={id === 'device-lat' ? '纬度' : '经度'} initial={id === 'device-lat' ? '30.29388' : '10.58672'}/>;
    case 'log-search': return <Input prefix={<Search size={16} aria-hidden="true"/>} id={id} aria-label="搜索日志" placeholder="搜索日志" allowClear onChange={e => change('query', e.target.value)}/>;
    case 'log-level': return <FilterSelect id={id} label="级别" value={state.level} onChange={(value: string) => change('level', value)}
      options={['', 'DEBUG', 'INFO', 'WARN', 'ERROR'].map(value => ({ value, label: value || '全部' }))}/>;
    case 'log-source': return <FilterSelect id={id} label="来源" value={state.source} onChange={(value: string) => change('source', value)}
      options={Object.entries({ '': '全部', 'action-log': 'UI Action', 'image-log': '图片加载', 'kernel-log': '按键与内核' }).map(([value, label]) => ({ value, label }))}/>;
    case 'camera-toggle': return <Switch id={id} size="small" aria-label="摄像头开关" checked={state.camera} disabled={state.stopped}/>;
    case 'apply': return button('应用数据', { type: 'primary', disabled: state.busy || state.applied, loading: state.running === 'apply' }, '将当前数据应用到眼镜画面');
    case 'restore-data': return button('重置数据', { size: 'small', type: 'text', disabled: state.busy, icon: <RotateCcw size={14}/> }, '恢复当前场景的初始数据，不自动应用');
    case 'reset': return button('从入口重跑', { disabled: state.busy, loading: state.running === 'reset' }, '使用当前数据，从模板入口重新运行');
    case 'format-json': return button('格式化', { type: 'text', size: 'small', icon: <Braces size={14}/>, disabled: state.busy }, '格式化 JSON，不应用到画面');
    case 'copy-scene':
      return <Dropdown trigger={['click']} placement="bottomRight" disabled={state.busy}
        menu={{
          items: [{ key: 'copy', label: '复制为新场景', icon: <Plus size={14}/> }],
          onClick: () => slot.dispatchEvent(new CustomEvent('choice', { detail: 'copy' })),
        }}>
        <Button id={id} type="text" aria-label="更多场景操作" icon={<Ellipsis size={18}/>}/>
      </Dropdown>;
    case 'reload': return button('载入最新文件', { disabled: state.stopped }, '使用磁盘中的最新模板和数据');
    case 'device-locate': return button('获取当前位置', { size: 'small', type: 'text', disabled: state.stopped || state.locating, icon: <Crosshair size={14}/> }, '使用电脑浏览器的定位填入坐标');
    case 'device-apply': return button('应用位置', { type: 'primary', disabled: !state.geoDirty || state.stopped });
    case 'stop': return button(state.sandbox ? '停止联调' : '停止预览', { danger: true, type: 'text', disabled: state.stopping || state.stopped });
    case 'history-clear': return button('清空', { type: 'text', disabled: state.historyClearDisabled, icon: <Trash2 size={14}/> }, '清空调试轮次');
    case 'log-clear': return button('清空', { type: 'text', disabled: state.logClearDisabled, icon: <Trash2 size={14}/> }, '清空全部日志');
    case 'log-expand': {
      const label = state.full ? '还原日志' : '放大日志';
      return button(null, { type: 'text', 'aria-label': label, icon: state.full ? <Minimize2 size={16}/> : <Maximize2 size={16}/> }, label);
    }
    case 'original': return button(state.original ? '适配窗口' : '原尺寸', { type: 'text', size: 'small', 'aria-pressed': state.original }, state.original ? '适配当前窗口' : '以 640 × 290 显示');
    case 'camera-capture': return button('拍照', { hidden: !state.camera });
    case 'image-upload-btn': return button(null, { 'aria-label': '上传图片', hidden: state.camera, disabled: state.uploadDisabled, icon: <Plus size={16}/> }, '上传图片');
    case 'voice-btn': return button(null, { 'aria-label': '语音输入', disabled: state.voiceDisabled, icon: <Mic size={16}/> }, '语音输入');
    case 'chat-send': return button(null, { 'aria-label': '发送到沙箱', type: 'primary', disabled: state.chatSendDisabled, icon: <ArrowUp size={16}/> }, '发送到沙箱');
    case 'resume-live': return button('返回实时', { size: 'small', hidden: !state.replay });
    case 'voice-mock-send': return button('转写发送', { disabled: state.chatBlocked });
    default: throw Error('Unknown component: ' + id);
  }
}

function CopySceneDialog({ copyScene }: { copyScene: (name: string) => string }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const input = useRef<InputRef>(null);
  const close = () => {
    ui.update({ copyScene: null });
    document.getElementById('copy-scene')?.focus();
  };
  useLayoutEffect(() => {
    // Keep Escape local to the dialog, including during the opening animation.
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    };
    window.addEventListener('keydown', dismiss, true);
    return () => window.removeEventListener('keydown', dismiss, true);
  }, []);
  const submit = () => {
    if (state.busy) return;
    const message = copyScene(name.trim());
    if (!message) return close();
    setError(message);
    input.current?.focus();
  };
  return <Modal open keyboard={false} title="复制为新场景" width={420} onCancel={close} onOk={submit}
    styles={{ header: { marginBottom: 24 } }}
    okText="确定" cancelText="取消" okButtonProps={{ id: 'new-scene', disabled: state.busy }}
    cancelButtonProps={{ id: 'cancel-scene' }} afterOpenChange={open => { if (open) input.current?.focus(); }}>
    <FilledFields>
      <Input autoFocus ref={input} id="scenario-name" value={name} maxLength={40} placeholder="新场景名称"
        aria-label="新场景名称" aria-invalid={!!error} aria-describedby={error ? 'scene-notice' : undefined}
        status={error ? 'error' : undefined} onChange={event => { setName(event.target.value); setError(''); }}
        onPressEnter={event => { if (!event.nativeEvent.isComposing) { event.preventDefault(); submit(); } }}/>
    </FilledFields>
    {error && <div role="alert" id="scene-notice">{error}</div>}
  </Modal>;
}

function Surface() {
  const dialog = state.dialog;
  return <ConfigProvider theme={theme} button={{ autoInsertSpace: false }} locale={zhCN} wave={{ disabled: true }} tooltip={{ arrow: false }}>
    {page}
    {slots.map(slot => createPortal(control(slot), slot, slot.dataset.ui))}
    {state.copyScene && <CopySceneDialog copyScene={state.copyScene}/>}
    {dialog && <Modal open title="本地文件已更新" onCancel={() => dialog.choose('cancel')}
      footer={<><Button onClick={() => dialog.choose('cancel')}>取消</Button>
        <Button danger onClick={() => dialog.choose('replace')}>放弃修改并载入</Button>
        <Button type="primary" disabled={!dialog.canKeep} onClick={() => dialog.choose('keep')}>保留为新场景并载入</Button></>}>
      载入最新文件会替换「磁盘数据」中的编辑内容。{dialog.canKeep ? '可先将当前修改保留在本次预览中。' : '已达到 20 个场景上限，请先自行复制修改内容。'}
    </Modal>}
  </ConfigProvider>;
}

async function startWorkbench() {
  const response = await fetch('./bootstrap');
  if (!response.ok) throw new Error(`工作台启动数据加载失败：HTTP ${response.status}`);
  const bootstrap = await response.json() as WorkbenchBootstrap;
  const sandbox = bootstrap.mode === 'sandbox-debug';
  document.body.dataset.workbench = bootstrap.mode;
  document.title = sandbox ? 'Skill 沙箱联调' : 'AIUI 模板预览';
  state = { ...state, sandbox };
  // 保留页面元素实例，控制器会直接更新画布和日志节点。
  page = <WorkbenchPage {...bootstrap}/>;
  flushSync(() => root.render(<Surface/>));
  slots = [...container.querySelectorAll<HTMLElement>('[data-ui]')];
  flushSync(() => root.render(<Surface/>));
  await import('./controller.ts');
}

void startWorkbench().catch(error => {
  console.error(error);
  root.render(<p role="alert">工作台启动失败，请关闭页面并重新运行预览命令。</p>);
});
