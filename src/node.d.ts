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
      end(data?: string): void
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
  export function stat(path: string): Promise<{ isFile(): boolean }>
  export function realpath(path: string): Promise<string>
}

declare module 'node:os' {
  export function homedir(): string
}

declare module 'node:url' {
  export function pathToFileURL(path: string): { href: string }
}
