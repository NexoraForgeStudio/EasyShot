import { createRoot } from 'react-dom/client';
import { startAppearance } from './appearance';
import { startLocale } from './locale';
import './styles.css';
import './appearance.css';
import './recording-editor.css';
import './redesign.css';
import './image-inspector.css';

const params = new URLSearchParams(location.search);
const ocrViewerUUID = params.get('ocr-viewer');
// The flight window must be transparent from its very first paint, before any tool data arrives.
if (params.get('tool') === 'flight') document.documentElement.dataset.tool = 'flight';
// The main process only adds this when the window really is a macOS vibrancy surface.
if (params.get('vibrancy') === 'on') document.documentElement.dataset.vibrancy = 'on';
// Locale is text, so every page needs it — including the recognition viewer that skips appearance.
window.addEventListener('beforeunload', startLocale(), { once: true });
if (!ocrViewerUUID) window.addEventListener('beforeunload', startAppearance(), { once: true });
const root = createRoot(document.getElementById('root')!);

// Every overlay window loads this same page, so each surface pulls in only its own code: a region
// overlay must not parse the editor and recorder just to draw a dimmed screenshot.
if (ocrViewerUUID) {
  void import('./components/RecognitionViewer').then(({ RecognitionViewer }) => root.render(<RecognitionViewer uuid={ocrViewerUUID} />));
} else if (params.has('tool')) {
  void Promise.all([import('./components/DesktopWindow'), import('./components/AppearanceControls')])
    .then(([{ DesktopWindow }, { AppearanceWarning }]) => root.render(<><AppearanceWarning /><DesktopWindow /></>));
} else {
  void Promise.all([import('./App'), import('./components/ColorControl')])
    .then(([{ default: App }, { ColorPaletteProvider }]) => root.render(<ColorPaletteProvider><App /></ColorPaletteProvider>));
}
