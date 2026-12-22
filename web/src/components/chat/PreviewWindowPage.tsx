import { useParams, useSearchParams } from 'react-router';
import { FilePreviewView, usePreviewFile } from './FilePreview.js';
import { Spinner } from '../common/icons.js';
import { closeWindow, isDesktop } from '../../util/desktop.js';

/**
 * A popped-out file preview in its own window. It is self-contained: the URL names
 * the chat and file, and it fetches the file through the same API with the
 * same-origin session cookie, so reconnecting or reloading keeps working.
 */
export function PreviewWindowPage() {
  const { chatId = '' } = useParams();
  const [params] = useSearchParams();
  const path = params.get('path') ?? '';
  const lineRaw = params.get('line');
  const lineNumber = lineRaw === null ? Number.NaN : Number(lineRaw);
  const highlightLine = Number.isFinite(lineNumber) && lineNumber > 0 ? Math.floor(lineNumber) : null;
  const preview = usePreviewFile(path || null, chatId || null);

  if (!chatId || !path) {
    return (
      <div className="preview-window preview-window-empty">
        <p>No file to preview.</p>
      </div>
    );
  }
  if (!preview) {
    return (
      <div className="preview-window preview-window-empty">
        <Spinner size={40} />
      </div>
    );
  }
  return (
    <div className="preview-window">
      <FilePreviewView
        preview={preview}
        chatId={chatId}
        highlightLine={highlightLine}
        showPath
        appActions={false}
        onClose={() => {
          if (isDesktop()) {
            void closeWindow().catch(() => {});
          } else {
            window.close();
          }
        }}
      />
    </div>
  );
}
