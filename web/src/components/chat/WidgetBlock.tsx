import { useEffect, useRef, useState } from 'react';
import { buildWidgetShell, type WidgetScheme } from './widgetShell.js';
import { usePreferences } from '../../state/preferences.js';
import { sendWidgetPrompt } from '../../state/sessionController.js';
import { useReadOnlyTranscript } from './readOnlyTranscript.js';

// One shell per scheme, built once: React reloads the frame when srcDoc changes, so a
// frame keeps the shell it was created with and later themes arrive as messages.
const SHELLS: Partial<Record<WidgetScheme, string>> = {};
function shellFor(scheme: WidgetScheme): string {
  return (SHELLS[scheme] ??= buildWidgetShell(scheme));
}

const MAX_WIDGET_CHARS = 256 * 1024;

/** Theme values a widget can use, so it matches the app without knowing about it. */
function themeCss(): string {
  const s = getComputedStyle(document.documentElement);
  const v = (name: string) => s.getPropertyValue(name).trim();
  return [
    `--color-background-primary:${v('--n0')}`,
    `--color-background-secondary:${v('--n1')}`,
    `--color-border:${v('--n2')}`,
    `--color-text-secondary:${v('--n4')}`,
    `--color-text-primary:${v('--n5')}`,
    `--color-accent:${v('--frost')}`,
    `--color-accent-alt:${v('--aurora-purple')}`,
    `--color-teal:${v('--frost-teal')}`,
    `--color-green:${v('--aurora-green')}`,
    `--color-yellow:${v('--aurora-yellow')}`,
    `--color-orange:${v('--aurora-orange')}`,
    `--color-red:${v('--aurora-red')}`,
    `--font-body:${v('--font-body')}`,
    `--font-mono:${v('--font-mono')}`,
  ].join(';');
}

/** An agent-written widget, rendered inline in a sandboxed frame. */
export function WidgetBlock({ code }: { code: string }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [height, setHeight] = useState(120);
  const tooBig = code.length > MAX_WIDGET_CHARS;
  const resolved = usePreferences((s) => s.resolved);
  const [shell] = useState(() => shellFor(resolved));
  // A session another program made has no chat to answer a widget's prompt.
  const readOnly = useReadOnlyTranscript();

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    const onMessage = (e: MessageEvent) => {
      // Opaque origin, so origin can't identify the sender - the window can.
      if (e.source !== frame.contentWindow) return;
      const d = e.data as { type?: string; height?: number; text?: string };
      if (d?.type === 'kiro-desk:height' && typeof d.height === 'number') {
        setHeight(Math.min(Math.max(d.height, 40), 2000));
      } else if (d?.type === 'kiro-desk:prompt' && typeof d.text === 'string' && !readOnly) {
        sendWidgetPrompt(d.text);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [readOnly]);

  // Again on every theme change: the variables are read after the page has switched themes.
  useEffect(() => {
    if (!ready) return;
    frameRef.current?.contentWindow?.postMessage(
      { type: 'kiro-desk:theme', css: themeCss(), scheme: resolved },
      '*',
    );
  }, [ready, resolved]);

  useEffect(() => {
    if (!ready || tooBig) return;
    frameRef.current?.contentWindow?.postMessage(
      { type: 'kiro-desk:html', html: code.trimStart() },
      '*',
    );
  }, [code, ready, tooBig]);

  // The runtime sits at the end of the frame's body, so load means it is listening.
  const onLoad = () => setReady(true);

  if (tooBig) {
    return (
      <div className="widget-error">
        Widget is {Math.round(code.length / 1024)} KB, too large to render.
      </div>
    );
  }

  return (
    <div className="widget-wrap" style={{ height }}>
      <iframe
        ref={frameRef}
        className="widget-frame"
        title="Widget"
        sandbox="allow-scripts"
        srcDoc={shell}
        onLoad={onLoad}
      />
    </div>
  );
}
