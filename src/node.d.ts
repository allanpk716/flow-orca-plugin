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
  export function stat(path: string): Promise<{
    isFile(): boolean
    isDirectory(): boolean
    mtimeMs: number
    size: number
  }>
  export function readdir(path: string): Promise<string[]>
  export function readdir(
    path: string,
    options: { withFileTypes: true }
  ): Promise<{ name: string; isFile(): boolean; isDirectory(): boolean }[]>
  export function realpath(path: string): Promise<string>
  export function mkdtemp(prefix: string): Promise<string>
  export function mkdir(path: string, options?: { recursive?: boolean }): Promise<string | undefined>
  export function rm(
    path: string,
    options?: { recursive?: boolean; force?: boolean }
  ): Promise<void>
  export function cp(
    source: string,
    destination: string,
    options?: { recursive?: boolean; dereference?: boolean }
  ): Promise<void>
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
  export function dirname(path: string): string
  export function basename(path: string): string
}

declare module 'node:url' {
  export function pathToFileURL(path: string): { href: string }
}

declare module 'node:crypto' {
  export function createHash(algorithm: string): {
    update(data: string): { digest(encoding: 'hex'): string }
  }
}

declare const process: {
  execPath: string
  env: Record<string, string | undefined>
  platform: string
  versions: Record<string, string | undefined>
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
