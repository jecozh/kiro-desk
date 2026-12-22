import { useEffect, useRef } from 'react';

const KEY_STEP = 16;

export interface ResizeHandleProps {
  side: 'left' | 'right' | 'top';
  value: number;
  min: number;
  max: number;
  defaultValue: number;
  label: string;
  onChange: (next: number) => void;
  onCommit?: (finalValue: number) => void;
  onReset: () => void;
}

export function ResizeHandle({
  side,
  value,
  min,
  max,
  defaultValue,
  label,
  onChange,
  onCommit,
  onReset,
}: ResizeHandleProps) {
  const onChangeRef = useRef(onChange);
  const onCommitRef = useRef(onCommit);
  const cleanupRef = useRef<(() => void) | null>(null);

  onChangeRef.current = onChange;
  onCommitRef.current = onCommit;

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();

    cleanupRef.current?.();

    const startX = e.clientX;
    const startY = e.clientY;
    const startValue = value;
    let latestValue = startValue;

    document.documentElement.classList.add('is-resizing');

    const cleanup = () => {
      document.documentElement.classList.remove('is-resizing');
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerEnd);
      window.removeEventListener('pointercancel', onPointerEnd);
      if (cleanupRef.current === cleanup) cleanupRef.current = null;
    };

    const onPointerMove = (ev: PointerEvent) => {
      const delta =
        side === 'left'
          ? ev.clientX - startX
          : side === 'right'
            ? startX - ev.clientX
            : startY - ev.clientY;
      latestValue = startValue + delta;
      onChangeRef.current(latestValue);
    };

    const onPointerEnd = () => {
      cleanup();
      onCommitRef.current?.(latestValue);
    };

    cleanupRef.current = cleanup;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (side === 'top' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const next = value + (e.key === 'ArrowUp' ? KEY_STEP : -KEY_STEP);
      onChange(next);
      onCommit?.(next);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      const next = value + (side === 'left' ? KEY_STEP : -KEY_STEP);
      onChange(next);
      onCommit?.(next);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = value + (side === 'left' ? -KEY_STEP : KEY_STEP);
      onChange(next);
      onCommit?.(next);
    } else if (e.key === 'Home') {
      e.preventDefault();
      onChange(min);
      onCommit?.(min);
    } else if (e.key === 'End') {
      e.preventDefault();
      onChange(max);
      onCommit?.(max);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      onReset();
    }
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    onReset();
  };

  return (
    <div
      role="separator"
      aria-orientation={side === 'top' ? 'horizontal' : 'vertical'}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      title={`Drag to resize (double-click to reset to ${defaultValue}px)`}
      className={`pane-resizer pane-resizer-${side}`}
      onPointerDown={handlePointerDown}
      onKeyDown={handleKeyDown}
      onDoubleClick={handleDoubleClick}
    />
  );
}
