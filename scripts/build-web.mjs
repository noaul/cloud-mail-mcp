import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

function runNpm(args) {
  if (process.platform === 'win32') {
    execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm', ...args], { stdio: 'inherit' })
  } else {
    execFileSync('npm', args, { stdio: 'inherit' })
  }
}

if (!existsSync('web/node_modules')) {
  runNpm(['--prefix', 'web', 'ci'])
}
runNpm(['--prefix', 'web', 'run', 'build'])
