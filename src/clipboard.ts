import { spawn } from 'node:child_process'

/** Copies text on macOS with `pbcopy`; v0.1 only guarantees macOS. */
export function copyText(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('pbcopy', [], {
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
      if (code === 0) {
        resolve()
      } else {
        reject(new Error(`pbcopy exited with ${String(code)}`))
      }
    })
    child.stdin.on('error', fail)
    child.stdin.end(text, 'utf8')
  })
}
