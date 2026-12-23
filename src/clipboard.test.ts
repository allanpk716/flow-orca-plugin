import { assert, test } from 'orca/testing'
import { clipboardCommandsForPlatform } from './clipboard'

test('selects clipboard commands by platform', () => {
  assert.deepEqual(clipboardCommandsForPlatform('win32'), [
    { command: 'clip.exe', args: [], encoding: 'utf16le' }
  ])
  assert.deepEqual(clipboardCommandsForPlatform('linux'), [
    { command: 'wl-copy', args: [], encoding: 'utf8' },
    { command: 'xclip', args: ['-selection', 'clipboard'], encoding: 'utf8' }
  ])
  assert.deepEqual(clipboardCommandsForPlatform('darwin'), [
    { command: 'pbcopy', args: [], encoding: 'utf8' }
  ])
})
