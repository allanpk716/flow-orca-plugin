// Node built-ins the trusted worker uses, typed only as far as the plugin needs.
declare module 'node:child_process' {
  export interface SpawnOptions {
    cwd?: string
    env?: Record<string, string | undefined>
    stdio?: ('pipe' | 'ignore' | 'inherit')[]
  }

  export interface ReadableStream {
    on(event: 'data', listener: (chunk: Uint8Array) => void): void
  }

  export interface ChildProcess {
    stdin: {
      end(data?: string | Buffer): void
      on(event: 'error', listener: (error: Error) => void): void
    }
    stdout: ReadableStream
    stderr: ReadableStream
    on(event: 'exit', listener: (code: number | null, signal: string | null) => void): void
    on(event: 'close', listener: (code: number | null, signal: string | null) => void): void
    on(event: 'error', listener: (error: Error) => void): void
    kill(signal?: string): void
  }

  export function spawn(file: string, args: string[], options?: SpawnOptions): ChildProcess
}

declare module 'node:fs/promises' {
  export function readFile(path: string | URL, encoding: 'utf8'): Promise<string>
  export function stat(path: string): Promise<{ isFile(): boolean; mtimeMs: number }>
  export function realpath(path: string): Promise<string>
  export function mkdtemp(prefix: string): Promise<string>
  export function writeFile(
    path: string,
    data: string,
    options?: { mode?: number }
  ): Promise<void>
  export function utimes(path: string, atime: Date, mtime: Date): Promise<void>
}

declare module 'node:os' {
  export function homedir(): string
  export function tmpdir(): string
}

declare module 'node:path' {
  export function join(...parts: string[]): string
}

declare module 'node:url' {
  export function pathToFileURL(path: string): { href: string }
}

declare const process: {
  execPath: string
  env: Record<string, string | undefined>
  platform: string
  cwd(): string
}

declare interface Buffer {
  readonly length: number
}

declare const Buffer: {
  from(bytes: readonly number[]): Buffer
  from(text: string, encoding: 'utf8' | 'utf16le'): Buffer
  concat(parts: readonly Buffer[]): Buffer
}
