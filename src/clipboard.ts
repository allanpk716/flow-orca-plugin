import { spawn } from 'node:child_process'

export interface ClipboardCommand {
  command: string
  args: string[]
  encoding: 'utf8' | 'utf16le'
}

/** Pure platform selection, so Windows and Linux behavior is unit-testable on macOS. */
export function clipboardCommandsForPlatform(platform: string): ClipboardCommand[] {
  if (platform === 'win32') {
    // clip.exe expects UTF-16LE; the BOM keeps non-ASCII text from being mangled.
    return [{ command: 'clip.exe', args: [], encoding: 'utf16le' }]
  }
  if (platform === 'linux') {
    return [
      { command: 'wl-copy', args: [], encoding: 'utf8' },
      { command: 'xclip', args: ['-selection', 'clipboard'], encoding: 'utf8' }
    ]
  }
  return [{ command: 'pbcopy', args: [], encoding: 'utf8' }]
}

function inputFor(text: string, encoding: ClipboardCommand['encoding']): Buffer {
  if (encoding === 'utf16le') {
    return Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')])
  }
  return Buffer.from(text, 'utf8')
}

function copyWith(command: ClipboardCommand, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command.command, command.args, {
      stdio: ['pipe', 'ignore', 'ignore']
    })
    let settled = false
    const fail = (error: Error): void => {
      if (settled) return
      settled = true
      reject(error)
    }
    child.on('error', fail)
    child.on('close', (code) => {
      if (settled) return
      settled = true
      if (code === 0) resolve()
      else reject(new Error(`${command.command} exited with ${String(code)}`))
    })
    child.stdin.on('error', fail)
    child.stdin.end(inputFor(text, command.encoding))
  })
}

/** Copies text with the platform's clipboard command, trying Linux fallbacks in order. */
export async function copyText(text: string): Promise<void> {
  const commands = clipboardCommandsForPlatform(process.platform)
  const failures: string[] = []
  for (const command of commands) {
    try {
      await copyWith(command, text)
      return
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error))
    }
  }
  throw new Error(failures.join('; ') || '没有可用的剪贴板命令')
}
