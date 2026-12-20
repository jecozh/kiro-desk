import { spawn, type ChildProcess } from 'node:child_process';

export interface StartEmbeddedServerOptions {
  serverEntry: string;
  webDist: string;
  host?: string;
  port?: number;
  token: string;
  env?: Record<string, string>;
  startupTimeoutMs?: number;
}

export interface EmbeddedServerHandle {
  host: string;
  port: number;
  baseUrl: string;
  token: string;
  stop: () => Promise<void>;
  isRunning: () => boolean;
}

interface ReadyMessage {
  type?: unknown;
  host?: unknown;
  port?: unknown;
}

function connectHostFor(bindHost: string): string {
  return bindHost === '0.0.0.0' || bindHost === '::' ? '127.0.0.1' : bindHost;
}

/**
 * Spawns the bundled Kiro Desk server using Electron's embedded Node runtime
 * (`ELECTRON_RUN_AS_NODE=1`) and resolves once the server reports its bound port.
 */
export async function startEmbeddedServer(
  opts: StartEmbeddedServerOptions,
): Promise<EmbeddedServerHandle> {
  const bindHost = opts.host ?? '127.0.0.1';
  const requestedPort = opts.port ?? 0;
  const timeoutMs = opts.startupTimeoutMs ?? 15_000;

  const childEnv: Record<string, string> = {
    ...(opts.env ?? {}),
    ELECTRON_RUN_AS_NODE: '1',
    KIRO_DESK_DESKTOP: '1',
    KIRO_DESK_HOST: bindHost,
    KIRO_DESK_PORT: String(requestedPort),
    KIRO_DESK_TOKEN: opts.token,
    KIRO_DESK_WEB_DIST: opts.webDist,
    NODE_ENV: 'production',
  };

  const child = spawn(process.execPath, [opts.serverEntry, 'start'], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: childEnv,
  });

  let running = true;
  let stderrTail = '';
  const appendLog = (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-4000);
  };
  child.stderr?.on('data', appendLog);
  child.stdout?.on('data', appendLog);

  const stop = createStopper(child, () => running);

  return new Promise<EmbeddedServerHandle>((resolve, reject) => {
    let settled = false;
    let pollTimer: NodeJS.Timeout | undefined;
    let timeoutTimer: NodeJS.Timeout | undefined;

    const cleanup = () => {
      if (pollTimer) clearInterval(pollTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      child.off('message', onMessage);
      child.off('error', onError);
      child.off('exit', onEarlyExit);
    };

    const finish = (host: string, port: number) => {
      if (settled) return;
      settled = true;
      cleanup();
      const baseUrl = `http://${connectHostFor(host)}:${port}`;
      resolve({
        host,
        port,
        baseUrl,
        token: opts.token,
        stop,
        isRunning: () => running,
      });
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      void stop();
      reject(err);
    };

    const onMessage = (raw: unknown) => {
      if (!raw || typeof raw !== 'object') return;
      const msg = raw as ReadyMessage;
      if (msg.type === 'ready' && typeof msg.port === 'number' && msg.port > 0) {
        const readyHost = typeof msg.host === 'string' && msg.host ? msg.host : bindHost;
        finish(readyHost, msg.port);
      }
    };

    const onError = (err: Error) => {
      running = false;
      fail(new Error(`Failed to spawn embedded server: ${err.message}`));
    };

    const onEarlyExit = (code: number | null, signal: NodeJS.Signals | null) => {
      running = false;
      const detail = stderrTail.trim();
      const suffix = detail ? `\n${detail}` : '';
      fail(
        new Error(
          `Embedded server exited before ready (code=${code}, signal=${signal})${suffix}`,
        ),
      );
    };

    child.once('exit', () => {
      running = false;
    });
    child.on('message', onMessage);
    child.once('error', onError);
    child.once('exit', onEarlyExit);

    // Fallback health probe when a fixed port was requested.
    if (requestedPort > 0) {
      const probeUrl = `http://${connectHostFor(bindHost)}:${requestedPort}/api/health`;
      pollTimer = setInterval(async () => {
        if (settled) return;
        try {
          const res = await fetch(probeUrl, { signal: AbortSignal.timeout(1000) });
          if (res.ok) finish(bindHost, requestedPort);
        } catch {
          // keep waiting until ready or timeout
        }
      }, 250);
    }

    timeoutTimer = setTimeout(() => {
      const detail = stderrTail.trim();
      const suffix = detail ? `\n${detail}` : '';
      fail(new Error(`Embedded server timed out after ${timeoutMs}ms${suffix}`));
    }, timeoutMs);
  });
}

function createStopper(child: ChildProcess, isRunning: () => boolean): () => Promise<void> {
  let stopping: Promise<void> | undefined;

  return () => {
    if (!isRunning()) return Promise.resolve();
    if (stopping) return stopping;

    stopping = new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(killTimer);
        resolve();
      };
      child.once('exit', done);

      const killTimer = setTimeout(() => {
        if (isRunning()) {
          try {
            child.kill('SIGKILL');
          } catch {
            // already exited
          }
        }
        resolve();
      }, 5000);
      killTimer.unref();

      try {
        child.kill('SIGTERM');
      } catch {
        done();
      }
    });

    return stopping;
  };
}
