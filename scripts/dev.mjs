// Starts the local bridge and the Vite dev server together. Ctrl+C stops both.
import { spawn } from 'node:child_process'

// Developer mode (model thinking and errors in the ` panel) is on for local dev unless BOARD_DEV=0.
const env = { ...process.env, BOARD_DEV: process.env.BOARD_DEV ?? '1' }
const procs = [
  spawn('npx', ['tsx', 'watch', 'server/index.ts'], { stdio: 'inherit', env }),
  spawn('npx', ['vite'], { stdio: 'inherit', env: process.env }),
]
const stop = () => { for (const p of procs) p.kill('SIGTERM') }
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
for (const p of procs) p.on('exit', (code) => { stop(); process.exitCode = code ?? 0 })
