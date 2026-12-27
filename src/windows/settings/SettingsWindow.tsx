import { isWindows } from '../../lib/tauri-bridge';
import { getVersion } from '@tauri-apps/api/app';
import { useEffect, useState } from 'react';
import './settings.css';
import { CaptureAppearance, DEFAULT_APPEARANCE } from '../../lib/capture-appearance';
import { CaptureAppearanceGroup } from './CaptureAppearanceGroup';
import {
  Camera,
  CheckCircle2,
  ClipboardList,
  Keyboard,
  Settings,
  Accessibility,
  Mic,
  Monitor,
  RefreshCw,
  Video,
} from 'lucide-react';
import {
  SegmentedControl,
  ShortcutRecorder,
  SliderRow,
  ToggleRow,
} from '../../components/AppleControls';
import { formatBridgeError, invokeCommand, isTauriRuntime } from '../../lib/tauri-bridge';

type SectionId =
  | 'general'
  | 'shortcuts'
  | 'capture'
  | 'media'
  | 'menubar';

interface PermissionStatus {
  screenRecording: boolean;
  accessibility: boolean;
  microphone: boolean;
}

interface AppSettings {
  saveDir: string;
  lastSavedDir: string;
  launchAtLogin: boolean;
  playCaptureSound: boolean;
  includeWindowShadow: boolean;
  captureAppearance: CaptureAppearance;
  defaultDelaySeconds: number;
  defaultImageFormat: string;
  recordFps: number;
  recordSystemAudio: boolean;
  recordMicrophone: boolean;
  recordExportGif: boolean;
  clipboardHistoryEnabled: boolean;
  clipboardHistoryLimit: number;
  clipboardBlockedBundles: string[];
  menubarHidden: boolean;
  shortcuts: Record<string, string>;
}

const SECTIONS: Array<{ id: SectionId; label: string; Icon: typeof Settings }> = [
  { id: 'general', label: '通用', Icon: Settings },
  { id: 'shortcuts', label: '快捷键', Icon: Keyboard },
  { id: 'capture', label: '截图与标注', Icon: Camera },
  { id: 'media', label: '录屏与录音', Icon: Video },
  { id: 'menubar', label: isWindows ? '托盘与剪贴板' : '菜单栏与剪贴板', Icon: ClipboardList },
];

const SHORTCUT_LABELS: Array<[string, string]> = [
  ['capture', '区域 / 窗口截图'],
  ['long_screenshot', '滚动长截图'],
  ['delayed_capture', '延时全屏截图'],
  ['beautify', '带壳截图'],
  ['ocr', '截图 OCR'],
  ['toggle_screen_record', '开始 / 停止录屏'],
  ['toggle_audio_record', '开始 / 停止录音'],
  ['pin_clipboard', '从剪贴板贴图'],
  ['open_library', '打开贴图库 & 剪贴板'],
];

const FALLBACK_SETTINGS: AppSettings = {
  saveDir: '~/Pictures/Glint',
  lastSavedDir: '~/Pictures/Glint',
  launchAtLogin: false,
  playCaptureSound: true,
  includeWindowShadow: true,
  captureAppearance: DEFAULT_APPEARANCE,
  defaultDelaySeconds: 3,
  defaultImageFormat: 'png',
  recordFps: 60,
  recordSystemAudio: true,
  recordMicrophone: false,
  recordExportGif: false,
  clipboardHistoryEnabled: true,
  clipboardHistoryLimit: 50,
  clipboardBlockedBundles: [],
  menubarHidden: false,
  shortcuts: {
    capture: 'Alt+A',
    pin_clipboard: 'Alt+S',
    delayed_capture: 'Alt+D',
    beautify: 'Alt+R',
    ocr: 'Alt+O',
    toggle_screen_record: 'Alt+W',
    toggle_audio_record: 'Alt+E',
    open_library: 'Alt+F',
    long_screenshot: 'Alt+L',
  },
};

export function SettingsWindow() {
  const [section, setSection] = useState<SectionId>('general');
  const [settings, setSettings] = useState<AppSettings>(FALLBACK_SETTINGS);
  const [perms, setPerms] = useState<PermissionStatus>({
    screenRecording: false,
    accessibility: false,
    microphone: false,
  });
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [version, setVersion] = useState('');
  const [loginEnabled, setLoginEnabled] = useState(false);
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  const [updating, setUpdating] = useState(false);
  const [newBlockedBundle, setNewBlockedBundle] = useState('');

  const flash = (kind: 'ok' | 'err', text: string) => {
    setFeedback({ kind, text });
  };

  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(null), 2600);
    return () => clearTimeout(timer);
  }, [feedback]);

  const openWindowsSettings = (permission: 'microphone' | 'taskbar') =>
    invokeCommand('open_permission_settings', { permission })
      .catch((e) => flash('err', formatBridgeError(e)));

  const checkUpdate = async () => {
    setUpdating(true);
    try {
      const next = await invokeCommand<string | null>('check_update', { installVersion: updateVersion });
      setUpdateVersion(next);
      if (!next) flash('ok', '已是最新版本');
    } catch (e) {
      flash('err', formatBridgeError(e));
    } finally {
      setUpdating(false);
    }
  };

  const refreshPermissions = async () => {
    if (!isTauriRuntime()) return;
    try {
      setPerms(await invokeCommand<PermissionStatus>('get_permissions'));
    } catch (e) {
      flash('err', formatBridgeError(e));
    }
  };

  useEffect(() => {
    async function load() {
      if (!isTauriRuntime()) return;
      try {
        const [cfg, p, current] = await Promise.all([
          invokeCommand<AppSettings>('get_settings'),
          invokeCommand<PermissionStatus>('get_permissions'),
          getVersion(),
        ]);
        setVersion(current);
        setSettings(cfg);
        setPerms(p);
        if (isWindows) setLoginEnabled(await invokeCommand<boolean>('plugin:autostart|is_enabled'));
      } catch (e) {
        flash('err', formatBridgeError(e));
      }
    }
    load();
    window.addEventListener('focus', refreshPermissions);
    return () => window.removeEventListener('focus', refreshPermissions);
  }, []);

  const persistSettings = async (next: AppSettings) => {
    setSettings(next);
    if (!isTauriRuntime()) return;
    try {
      await invokeCommand('update_settings', { settings: next });
      flash('ok', '设置已保存');
    } catch (e) {
      flash('err', formatBridgeError(e));
    }
  };

  const updateShortcut = async (action: string, binding: string) => {
    const nextShortcuts = { ...settings.shortcuts, [action]: binding };
    if (!isTauriRuntime()) {
      setSettings({ ...settings, shortcuts: nextShortcuts });
      return;
    }
    try {
      const updated = await invokeCommand<AppSettings>('update_shortcuts', {
        shortcuts: nextShortcuts,
      });
      setSettings(updated);
      flash('ok', `已更新快捷键 (${binding})`);
    } catch (e) {
      flash('err', `快捷键冲突，已回滚原绑定：${formatBridgeError(e)}`);
    }
  };

  return (
    <div className="settings-window">
      <nav aria-label="偏好设置" className="settings-toolbar" data-tauri-drag-region>
        {SECTIONS.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            aria-current={section === id ? 'page' : undefined}
            onClick={() => setSection(id)}
          >
            <Icon aria-hidden="true" size={22} strokeWidth={1.7} />
            {label}
          </button>
        ))}
      </nav>

      <main key={section} aria-label={SECTIONS.find((s) => s.id === section)?.label}>
        <div className="settings-pane">
          {section === 'general' && (
            <>
              <section className="settings-group">
                <div className="settings-row">
                  <label htmlFor="save-dir">默认保存目录</label>
                  <div className="settings-path">
                    <input
                      id="save-dir"
                      value={settings.saveDir}
                      onChange={(e) => setSettings({ ...settings, saveDir: e.target.value })}
                      onBlur={() => persistSettings(settings)}
                    />
                    <button
                      type="button"
                      className="hig-btn"
                      onClick={() => invokeCommand('open_last_saved_dir').catch((e) => flash('err', formatBridgeError(e)))}
                    >
                      打开上次保存位置
                    </button>
                  </div>
                </div>
                <ToggleRow
                  title="登录时启动 Glint"
                  description={isWindows ? '启动后仅在系统托盘显示图标' : '启动后仅在菜单栏显示图标'}
                  checked={isWindows ? loginEnabled : settings.launchAtLogin}
                  onChange={async (v) => {
                    if (!isWindows) return persistSettings({ ...settings, launchAtLogin: v });
                    try {
                      await invokeCommand(v ? 'plugin:autostart|enable' : 'plugin:autostart|disable');
                      setLoginEnabled(v);
                    } catch (e) {
                      flash('err', formatBridgeError(e));
                    }
                  }}
                />
                <ToggleRow
                  title="截图时播放快门声"
                  checked={settings.playCaptureSound}
                  onChange={(v) => persistSettings({ ...settings, playCaptureSound: v })}
                />
                <div className="settings-row">
                  <span>Glint {version}</span>
                  <button className="hig-btn" type="button" onClick={checkUpdate} disabled={updating}>
                    {updating
                      ? updateVersion ? '正在下载并验证…' : '正在检查…'
                      : updateVersion ? `安装 ${updateVersion} 并重启` : '检查更新…'}
                  </button>
                </div>
              </section>
              {isWindows ? (
                <section className="settings-group" aria-label="系统权限">
                  <div className="settings-row">
                    <span>麦克风访问权限</span>
                    <button type="button" className="hig-btn" onClick={() => openWindowsSettings('microphone')}>打开隐私设置…</button>
                  </div>
                </section>
              ) : (<>
              <div className="settings-heading">
                <h2>系统权限</h2>
                <button type="button" className="settings-refresh" onClick={refreshPermissions}>
                  <RefreshCw size={12} aria-hidden="true" />重新检测
                </button>
              </div>
              <section className="settings-group" aria-label="系统权限">
                {([
                  ['screen_recording', Monitor, '屏幕录制', '用于截图、录屏和文字识别', perms.screenRecording],
                  ['accessibility', Accessibility, '辅助功能', '用于全局快捷键和滚动截图', perms.accessibility],
                  ['microphone', Mic, '麦克风', '用于录音和录屏配音', perms.microphone],
                ] as const).map(([permission, Icon, label, detail, granted]) => (
                  <div className="settings-row" key={permission}>
                    <div className="permission-label">
                      <Icon size={19} strokeWidth={1.7} aria-hidden="true" />
                      <div>{label}<p>{detail}</p></div>
                    </div>
                    {granted ? (
                      <span className="permission-granted"><CheckCircle2 size={15} />已授权</span>
                    ) : (
                      <button
                        type="button"
                        aria-label={`前往授权${label}`}
                        className="hig-btn"
                        onClick={() => invokeCommand('open_permission_settings', { permission })
                          .catch((e) => flash('err', formatBridgeError(e)))}
                      >
                        前往授权…
                      </button>
                    )}
                  </div>
                ))}
              </section>
              </>)}
            </>
          )}

          {section === 'shortcuts' && (
            <section className="settings-group shortcut-group">
              {SHORTCUT_LABELS.map(([action, label]) => (
                <ShortcutRecorder
                  key={action}
                  label={label}
                  value={settings.shortcuts[action] ?? ''}
                  onChange={(next) => updateShortcut(action, next)}
                />
              ))}
              <div className="settings-row">
                <p className="settings-note">点按右侧按键组合进行更改，按 Esc 取消。</p>
                <button
                  type="button"
                  className="hig-btn"
                  onClick={async () => {
                    const defaults = await invokeCommand<Record<string, string>>(
                      'get_default_shortcuts',
                    );
                    const updated = await invokeCommand<AppSettings>('update_shortcuts', {
                      shortcuts: defaults,
                    });
                    setSettings(updated);
                    flash('ok', '已恢复默认快捷键');
                  }}
                >
                  恢复默认快捷键
                </button>
              </div>
            </section>
          )}

          {section === 'capture' && (
            <>
              <CaptureAppearanceGroup
                value={settings.captureAppearance}
                onChange={(captureAppearance) => persistSettings({ ...settings, captureAppearance })}
              />
              <section className="settings-group">
                {settings.captureAppearance.enabled && settings.captureAppearance.shadow && (
                  <ToggleRow
                    title="窗口截图包含阴影"
                    description={isWindows ? undefined : '点选窗口时优先保留系统原生外观。'}
                    checked={settings.includeWindowShadow}
                    onChange={(v) => persistSettings({ ...settings, includeWindowShadow: v })}
                  />
                )}
                <div className="settings-row">
                  <span className="font-medium">延时截图倒计时</span>
                  <SegmentedControl
                    value={String(settings.defaultDelaySeconds)}
                    options={[
                      { value: '3', label: '3 秒' },
                      { value: '5', label: '5 秒' },
                      { value: '10', label: '10 秒' },
                    ]}
                    onChange={(v) =>
                      persistSettings({ ...settings, defaultDelaySeconds: Number(v) })
                    }
                  />
                </div>
                <div className="settings-row">
                  <span className="font-medium">默认图片格式</span>
                  <SegmentedControl
                    value={settings.defaultImageFormat}
                    options={[
                      { value: 'png', label: 'PNG 无损' },
                      { value: 'jpeg', label: 'JPEG' },
                    ]}
                    onChange={(v) => persistSettings({ ...settings, defaultImageFormat: v })}
                  />
                </div>
              </section>
            </>
          )}

          {section === 'media' && (
            <section className="settings-group">
              <div className="settings-row">
                <span className="font-medium">录屏帧率</span>
                <SegmentedControl
                  value={String(settings.recordFps)}
                  options={[
                    { value: '30', label: '30 fps' },
                    { value: '60', label: '60 fps' },
                  ]}
                  onChange={(v) => persistSettings({ ...settings, recordFps: Number(v) })}
                />
              </div>
              <ToggleRow
                title="录屏时包含系统音频"
                checked={settings.recordSystemAudio}
                onChange={(v) => persistSettings({ ...settings, recordSystemAudio: v })}
              />
              <ToggleRow
                title="录屏时包含麦克风声音"
                description={isWindows ? '需在 Windows 中允许桌面应用访问麦克风' : '需要 macOS 15 或更高版本和麦克风权限'}
                checked={settings.recordMicrophone}
                onChange={(v) => persistSettings({ ...settings, recordMicrophone: v })}
              />
              <ToggleRow
                title="录屏结束后同时导出 GIF"
                description="保留 MP4 视频，另存前 15 秒为动图"
                checked={settings.recordExportGif}
                onChange={(v) => persistSettings({ ...settings, recordExportGif: v })}
              />
            </section>
          )}

          {section === 'menubar' && (
            <>
              <section className="settings-group">
                {isWindows ? (
                  <div className="settings-row">
                    <span>系统托盘图标</span>
                    <button type="button" className="hig-btn" onClick={() => openWindowsSettings('taskbar')}>打开任务栏设置…</button>
                  </div>
                ) : (
                  <ToggleRow
                    title="隐藏 Glint 左侧的菜单栏图标"
                    checked={settings.menubarHidden}
                    onChange={async (v) => {
                      if (isTauriRuntime()) {
                        await invokeCommand('toggle_menubar_hider', { hidden: v });
                      }
                      await persistSettings({ ...settings, menubarHidden: v });
                    }}
                  />
                )}
              </section>
              <div className="settings-heading"><h2>剪贴板</h2></div>
              <section className="settings-group">
                <ToggleRow
                  title="保留本机剪贴板历史"
                  description="自动忽略常用密码管理器和系统标记的敏感内容"
                  checked={settings.clipboardHistoryEnabled}
                  onChange={(v) => persistSettings({ ...settings, clipboardHistoryEnabled: v })}
                />
                <div className="settings-slider">
                  <SliderRow
                    title="剪贴板保留上限"
                    value={settings.clipboardHistoryLimit}
                    min={10}
                    max={200}
                    step={10}
                    unit=" 条"
                    onChange={(v) => persistSettings({ ...settings, clipboardHistoryLimit: v })}
                  />
                </div>
                <div className="space-y-2">
                  <div className="font-medium">{isWindows ? '额外忽略的应用进程名' : '额外忽略的应用 Bundle ID'}</div>
                  <div className="settings-path">
                    <input
                      aria-label={isWindows ? '忽略的应用进程名' : '忽略的应用 Bundle ID'}
                      value={newBlockedBundle}
                      onChange={(e) => setNewBlockedBundle(e.target.value)}
                      placeholder={isWindows ? '例如 passwordmanager.exe' : '例如 com.example.passwordmanager'}
                    />
                    <button
                      type="button"
                      className="hig-btn"
                      disabled={!newBlockedBundle.trim()}
                      onClick={() => {
                        const clean = newBlockedBundle.trim();
                        if (!clean) return;
                        setNewBlockedBundle('');
                        persistSettings({
                          ...settings,
                          clipboardBlockedBundles: Array.from(
                            new Set([...settings.clipboardBlockedBundles, clean]),
                          ),
                        });
                      }}
                    >
                      添加
                    </button>
                  </div>
                  {settings.clipboardBlockedBundles.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {settings.clipboardBlockedBundles.map((b) => (
                        <span key={b} className="hig-kbd max-w-full gap-1 break-all">
                          {b}
                          <button
                            type="button"
                            aria-label={`移除 ${b}`}
                            onClick={() =>
                              persistSettings({
                                ...settings,
                                clipboardBlockedBundles: settings.clipboardBlockedBundles.filter(
                                  (item) => item !== b,
                                ),
                              })
                            }
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            </>
          )}
        </div>
      </main>
      {feedback && (
        <div className="settings-feedback" role={feedback.kind === 'err' ? 'alert' : 'status'}>
          {feedback.kind === 'ok' && <CheckCircle2 size={15} />}
          {feedback.text}
        </div>
      )}
    </div>
  );
}
