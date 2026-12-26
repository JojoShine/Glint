import { resolveWindowKind } from './lib/tauri-bridge';
import { BeautifyWindow } from './windows/beautify/BeautifyWindow';
import { CountdownPill } from './windows/countdown/CountdownPill';
import { LibraryWindow } from './windows/library/LibraryWindow';
import { OcrWindow } from './windows/ocr/OcrWindow';
import { OverlayWindow } from './windows/overlay/OverlayWindow';
import { PinWindow } from './windows/pin/PinWindow';
import { SettingsWindow } from './windows/settings/SettingsWindow';

export function App() {
  const kind = resolveWindowKind(window.location.search);

  switch (kind) {
    case 'overlay':
      return <OverlayWindow />;
    case 'countdown':
      return <CountdownPill />;
    case 'library':
      return <LibraryWindow />;
    case 'pin':
      return <PinWindow />;
    case 'beautify':
      return <BeautifyWindow />;
    case 'ocr':
      return <OcrWindow />;
    case 'settings':
    default:
      return <SettingsWindow />;
  }
}
