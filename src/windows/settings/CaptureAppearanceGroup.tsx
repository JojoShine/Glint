import { useEffect, useRef } from 'react';
import { ToggleRow } from '../../components/AppleControls';
import { applyCaptureAppearance, CaptureAppearance } from '../../lib/capture-appearance';

function Preview({ value }: { value: CaptureAppearance }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const preview = canvas.current?.getContext('2d');
    if (!preview) return;
    const sample = document.createElement('canvas');
    sample.width = 144;
    sample.height = 94;
    const ctx = sample.getContext('2d')!;
    const sky = ctx.createLinearGradient(0, 0, 0, 80);
    sky.addColorStop(0, '#6f9cf6');
    sky.addColorStop(1, '#ffe8d7');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 144, 94);
    ctx.fillStyle = '#fff8da';
    ctx.beginPath();
    ctx.arc(101, 33, 12, 0, 2 * Math.PI);
    ctx.fill();
    ctx.fillStyle = '#798bc5';
    ctx.fill(new Path2D('M0 60 Q45 21 84 54 T144 47 V94 H0Z'));
    ctx.fillStyle = '#374c88';
    ctx.fill(new Path2D('M0 76 C65 100 99 40 144 59 V94 H0Z'));
    ctx.fillStyle = '#213967';
    ctx.fill(new Path2D('M0 58 Q48 68 104 94 H0Z'));
    const output = applyCaptureAppearance(sample, value);
    const { width, height } = preview.canvas;
    preview.clearRect(0, 0, width, height);
    preview.drawImage(output, (width - output.width) / 2, (height - output.height) / 2);
  }, [value]);

  return <canvas ref={canvas} width={216} height={176} aria-label="截图外观预览" />;
}

export function CaptureAppearanceGroup({ value, onChange }: {
  value: CaptureAppearance;
  onChange: (value: CaptureAppearance) => void;
}) {
  const update = (patch: Partial<CaptureAppearance>) => onChange({ ...value, ...patch });
  const slider = (key: 'radius' | 'opacity' | 'blur' | 'offsetY', title: string,
    min: number, max: number, unit = 'px') => (
    <label className="appearance-slider">
      {title}
      <input type="range" aria-label={title} min={min} max={max} value={value[key]}
        onChange={(e) => update({ [key]: Number(e.target.value) })} />
      <span>{value[key]} {unit}</span>
    </label>
  );

  return (
    <section className="settings-group appearance-group">
      <ToggleRow title="截图外观" description="复制或保存时自动应用，不影响滚动截图、文字识别和带壳截图。"
        checked={value.enabled} onChange={(enabled) => update({ enabled })} />
      {value.enabled && (
        <div className="settings-row">
          <Preview value={value} />
          <div className="appearance-controls">
            <ToggleRow title="圆角" checked={value.rounded} onChange={(rounded) => update({ rounded })} />
            {value.rounded && slider('radius', '半径', 1, 32)}
            <ToggleRow title="阴影" checked={value.shadow} onChange={(shadow) => update({ shadow })} />
            {value.shadow && (
              <>
                <label className="settings-row">颜色
                  <input type="color" value={value.shadowColor}
                    onChange={(e) => update({ shadowColor: e.target.value })} />
                </label>
                {slider('opacity', '不透明度', 1, 100, '%')}
                {slider('blur', '模糊', 1, 32)}
                {slider('offsetY', '垂直偏移', -16, 16)}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
