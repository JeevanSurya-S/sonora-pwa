import { spawn, type ChildProcessByStdio } from 'node:child_process';
import type { Readable } from 'node:stream';

export interface RunCommandOptions {
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
}

export interface RunCommandResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

export interface SpawnStreamOptions {
  signal?: AbortSignal;
}

export type StreamingProcess = ChildProcessByStdio<null, Readable, Readable>;

export interface ProcessRunner {
  run(command: string, args: string[], options?: RunCommandOptions): Promise<RunCommandResult>;
  spawnStream(command: string, args: string[], options?: SpawnStreamOptions): StreamingProcess;
}

export const defaultProcessRunner: ProcessRunner = {
  run(command: string, args: string[], options: RunCommandOptions = {}): Promise<RunCommandResult> {
    const timeoutMs = options.timeoutMs ?? 30_000;
    const maxOutputBytes = options.maxOutputBytes ?? 16 * 1024 * 1024;

    return new Promise((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(new Error('Command aborted before start'));
        return;
      }

      const child = spawn(command, args, {
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutSize = 0;
      let stderrSize = 0;
      let settled = false;

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (options.signal) {
          options.signal.removeEventListener('abort', onAbort);
        }
        fn();
      };

      const killChild = () => {
        if (!child.killed) {
          child.kill('SIGTERM');
          const killTimer = setTimeout(() => {
            if (!child.killed) child.kill('SIGKILL');
          }, 1500);
          killTimer.unref();
        }
      };

      const onAbort = () => {
        killChild();
        finish(() => reject(new Error('Command aborted')));
      };

      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      const timer = setTimeout(() => {
        killChild();
        finish(() => reject(new Error(`Command timed out after ${timeoutMs}ms`)));
      }, timeoutMs);
      timer.unref();

      child.stdout.on('data', (chunk: Buffer) => {
        stdoutSize += chunk.length;
        if (stdoutSize <= maxOutputBytes) {
          stdoutChunks.push(chunk);
        } else {
          killChild();
          finish(() => reject(new Error('Command stdout exceeded maxOutputBytes')));
        }
      });

      child.stderr.on('data', (chunk: Buffer) => {
        stderrSize += chunk.length;
        if (stderrSize <= 1024 * 1024) {
          stderrChunks.push(chunk);
        }
      });

      child.on('error', (err) => {
        finish(() => reject(err));
      });

      child.on('close', (exitCode) => {
        finish(() =>
          resolve({
            stdout: Buffer.concat(stdoutChunks).toString('utf8'),
            stderr: Buffer.concat(stderrChunks).toString('utf8'),
            exitCode,
          }),
        );
      });
    });
  },

  spawnStream(command: string, args: string[], options: SpawnStreamOptions = {}): StreamingProcess {
    const child = spawn(command, args, {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    if (options.signal) {
      const onAbort = () => {
        if (!child.killed) {
          child.kill('SIGKILL');
        }
      };
      if (options.signal.aborted) {
        onAbort();
      } else {
        options.signal.addEventListener('abort', onAbort, { once: true });
        child.once('close', () => options.signal?.removeEventListener('abort', onAbort));
      }
    }

    return child;
  },
};
