// Running another program: the short commands that read an archive or a TOML file, and the commands
// with a time limit that ends a program that does not stop when it is asked to.

import { execFile as execFileCallback, spawn } from 'node:child_process'
import { promisify } from 'node:util'

export const execFile = promisify(execFileCallback)

export const commandText = async (command, arguments_, execution = {}) => {
  const executor = execution.execFile ?? execFile
  const resolvedCommand = execution.commandMap?.[command] ?? command
  const result = await executor(resolvedCommand, arguments_, { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, ...(execution.execOptions ?? {}) })
  return result.stdout.trim()
}

export const commandBuffer = async (command, arguments_, execution = {}) => {
  const executor = execution.execFile ?? execFile
  const resolvedCommand = execution.commandMap?.[command] ?? command
  const result = await executor(resolvedCommand, arguments_, { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024, ...(execution.execOptions ?? {}) })
  return result.stdout
}

const npmSpawnProcess = (command, arguments_, options = {}) => new Promise(resolve_ => {
  let child
  try {
    child = spawn(command, arguments_, { cwd: options.cwd, env: options.env, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    resolve_({ exitCode: 1, stdout: Buffer.alloc(0), stderr: Buffer.from(String(error?.message ?? error)), signal: null, timedOut: false })
    return
  }
  const stdout = []
  const stderr = []
  let stdoutBytes = 0
  let stderrBytes = 0
  let timedOut = false
  let settled = false
  let timeoutTimer
  let killTimer
  const maxBuffer = options.maxBuffer ?? 32 * 1024 * 1024
  const terminate = () => {
    if (settled) return
    try { child.kill(options.killSignal ?? 'SIGTERM') } catch {}
    killTimer = setTimeout(() => {
      if (!settled) {
        try { child.kill('SIGKILL') } catch {}
      }
    }, 100)
  }
  const finish = (exitCode, signal) => {
    if (settled) return
    settled = true
    clearTimeout(timeoutTimer)
    clearTimeout(killTimer)
    resolve_({ exitCode: Number.isInteger(exitCode) ? exitCode : 1, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr), signal, timedOut })
  }
  child.stdout.on('data', chunk => {
    const buffer = Buffer.from(chunk)
    stdoutBytes += buffer.length
    if (stdoutBytes <= maxBuffer) stdout.push(buffer)
    else terminate()
  })
  child.stderr.on('data', chunk => {
    const buffer = Buffer.from(chunk)
    stderrBytes += buffer.length
    if (stderrBytes <= maxBuffer) stderr.push(buffer)
    else terminate()
  })
  child.once('error', error => {
    if (!settled) resolve_({ exitCode: 1, stdout: Buffer.concat(stdout), stderr: Buffer.concat([...stderr, Buffer.from(String(error?.message ?? error))]), signal: null, timedOut })
    settled = true
    clearTimeout(timeoutTimer)
    clearTimeout(killTimer)
  })
  child.once('close', finish)
  if (options.timeout !== undefined) {
    timeoutTimer = setTimeout(() => {
      timedOut = true
      terminate()
    }, Math.max(1, options.timeout))
  }
})

export const npmBoundedExecFile = async (command, arguments_, options = {}) => {
  const result = await npmSpawnProcess(command, arguments_, options)
  const encoding = options.encoding === 'buffer' ? 'buffer' : options.encoding ?? 'utf8'
  const stdout = encoding === 'buffer' ? result.stdout : result.stdout.toString(encoding)
  const stderr = encoding === 'buffer' ? result.stderr : result.stderr.toString(encoding)
  if (result.exitCode !== 0) {
    const error = new Error(`Command failed: ${command}`)
    error.code = result.exitCode
    error.stdout = stdout
    error.stderr = stderr
    throw error
  }
  return { stdout, stderr }
}

export const npmDefaultRun = async (command, arguments_, options = {}) => {
  try {
    const result = await npmBoundedExecFile(command, arguments_, { ...options, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
    return { exitCode: 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
  } catch (error) {
    return { exitCode: Number.isInteger(error?.code) ? error.code : 1, stdout: error?.stdout ?? '', stderr: error?.stderr ?? '' }
  }
}
