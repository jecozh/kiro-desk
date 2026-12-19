import { useEffect, useRef, useState } from 'react';
import { usePreferences } from '../../state/preferences.js';
import { CheckIcon, CopyIcon } from '../common/icons.js';
import { highlightToHtml } from '../../util/highlighter.js';

interface Props {
  code: string;
  lang: string;
}

export function CodeBlock({ code, lang }: Props) {
  const [html, setHtml] = useState<string | null>(null);
  // The previous HTML stays on screen until the re-highlight for the new theme arrives.
  const resolved = usePreferences((s) => s.resolved);

  useEffect(() => {
    let cancelled = false;
    highlightToHtml(code, lang, resolved)
      .then((out) => {
        if (!cancelled) setHtml(out);
      })
      .catch(() => {
        if (!cancelled) setHtml(null);
      });
    return () => {
      cancelled = true;
    };
  }, [code, lang, resolved]);

  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = () => {
    void navigator.clipboard?.writeText(code);
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="codeblock">
      <div className="codeblock-bar">
        <span className="codeblock-lang">{lang || 'text'}</span>
        <button
          className={`codeblock-copy${copied ? ' is-copied' : ''}`}
          onClick={copy}
          aria-label="Copy code"
          title={copied ? 'Copied' : 'Copy code'}
        >
          {copied ? <CheckIcon size={15} /> : <CopyIcon size={15} />}
        </button>
      </div>
      {html ? (
        <div className="codeblock-body" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <pre className="codeblock-body codeblock-plain">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
}
