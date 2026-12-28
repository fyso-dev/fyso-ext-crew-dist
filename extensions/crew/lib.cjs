// Shared by the extension's scripts: the vendored package and what Crew's processes receive.
'use strict'
const {spawn, spawnSync, execFileSync} = require('node:child_process')
const {createHash} = require('node:crypto')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const {pathToFileURL} = require('node:url')

const root = () => path.resolve(process.env.FYSO_ROOT || path.join(__dirname, '../..'))
const vendor = root => path.join(root, 'extensions/crew/vendor')

function unsupported(platform = process.platform) {
  return platform === 'darwin' || platform === 'linux' ? null
    : 'Crew runs on macOS and Linux only; native Windows is not supported. Uninstall the crew extension on this machine.'
}

/** The vendored package, its bytes checked against the recorded digest. */
function verifyPackage(root) {
  const file = path.join(vendor(root), 'crew.json')
  let manifest
  try { manifest = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { throw Error('Invalid Crew package manifest: extensions/crew/vendor/crew.json') }
  if (typeof manifest.file !== 'string' || path.basename(manifest.file) !== manifest.file || !/^[0-9a-f]{64}$/.test(manifest.sha256))
    throw Error('Invalid Crew package manifest: extensions/crew/vendor/crew.json')
  const bytes = fs.readFileSync(path.join(vendor(root), manifest.file))
  if (createHash('sha256').update(bytes).digest('hex') !== manifest.sha256)
    throw Error(`The Crew package digest does not match: extensions/crew/vendor/${manifest.file} was changed or is incomplete. Reinstall the crew extension.`)
  return {manifest, bytes}
}

/**
 * The extracted package, under .data/ext/crew/<sha256>. Only the verified bytes are extracted, with
 * the system tar: no npm, no lifecycle script and no network.
 */
function ensurePackage(root) {
  const {manifest, bytes} = verifyPackage(root)
  const base = path.join(root, '.data/ext/crew')
  const target = path.join(base, manifest.sha256)
  if (fs.existsSync(path.join(target, 'crew.mjs'))) return target
  fs.mkdirSync(base, {recursive:true})
  const work = fs.mkdtempSync(path.join(base, '.extract-'))
  try {
    execFileSync('tar', ['-xzf', '-', '-C', work], {input:bytes, stdio:['pipe','ignore','pipe']})
    if (!fs.existsSync(path.join(work, 'package/crew.mjs'))) throw Error('The Crew package has no crew.mjs')
    try { fs.renameSync(path.join(work, 'package'), target) }
    // Another process of this project extracted the same digest first.
    catch (error) { if (!fs.existsSync(path.join(target, 'crew.mjs'))) throw error }
  } finally {
    fs.rmSync(work, {recursive:true, force:true})
  }
  return target
}

/**
 * Crew refuses a project that records another of its versions, which is what a newer package
 * finds. `crew update` moves the project forward; it refuses a downgrade or a new major.
 */
function updateProject(root, packageDir) {
  let recorded
  try { recorded = JSON.parse(fs.readFileSync(path.join(root, '.crew/config.json'), 'utf8')).framework } catch {}
  const {version} = verifyPackage(root).manifest
  // Without a readable record, Crew's own refusal says more than an update would.
  if (typeof recorded !== 'string' || recorded === version) return
  const result = spawnSync(process.execPath, [path.join(packageDir, 'crew.mjs'), 'update', '--state-root', root], {cwd:root, env:baseEnv(), stdio:'inherit'})
  if (result.status !== 0) throw Error(`crew: could not update .crew/ from Crew ${recorded} to ${version}`)
}

/**
 * The environment of every Crew process, built from nothing. Crew launches agents, and this
 * process holds the project's secrets: only these names are ever copied. USER and LOGNAME come from
 * the system: the framework's launcher drops them, and on macOS Claude Code needs USER to read its
 * sign-in from the keychain.
 */
function baseEnv(env = process.env) {
  const {username} = os.userInfo()
  return {
    ...Object.fromEntries(['PATH','HOME','LANG','TMPDIR'].filter(name => env[name] !== undefined).map(name => [name, env[name]])),
    USER: username,
    LOGNAME: username,
  }
}

function required(env, names) {
  const absent = names.filter(name => !env[name])
  if (absent.length) throw Error(`crew: missing ${absent.join(', ')}; run it through framework/scripts/run-ext.sh in a running project`)
}

const webOrigin = (root, env) => require(path.join(root, 'framework/scripts/web-origin.cjs')).origin('crew', env)

/** The hosted UI: its socket, origin and administrators, and the project's own Dagu. */
function uiEnv(root, env = process.env) {
  required(env, ['FYSO_EXT_SOCKET','FYSO_HTTP_PORT','FYSO_WEB_DOMAIN','FYSO_DAGU_PORT','FYSO_ADMIN_USER','FYSO_ADMIN_PASSWORD'])
  return {
    ...baseEnv(env),
    CREW_UI_SOCKET: env.FYSO_EXT_SOCKET,
    CREW_UI_ORIGIN: webOrigin(root, env),
    CREW_UI_ADMIN_USERS: env.FYSO_EXT_CREW_ADMIN_USERS || env.FYSO_ADMIN_USER,
    ...(env.FYSO_EXT_CREW_ADMIN_GROUP && {CREW_UI_ADMIN_GROUP: env.FYSO_EXT_CREW_ADMIN_GROUP}),
    ...(env.FYSO_EXT_CREW_APPROVALS === '1' && {CREW_UI_APPROVALS: '1'}),
    CREW_DAGU_URL: `http://127.0.0.1:${env.FYSO_DAGU_PORT}`,
    CREW_DAGU_USERNAME: env.FYSO_ADMIN_USER,
    CREW_DAGU_PASSWORD: env.FYSO_ADMIN_PASSWORD,
  }
}

/**
 * Removes the socket a finished Crew left behind: a signal ends it without closing its server.
 * Only a socket of this user that nothing serves; anything else at that path is not ours.
 */
async function removeSocket(file) {
  const ours = () => {
    try {
      const stat = fs.lstatSync(file)
      return stat.isSocket() && stat.uid === process.getuid()
    } catch { return false }
  }
  if (!ours()) return
  const abandoned = await new Promise(resolve => {
    const connection = net.connect(file)
    connection.once('connect', () => { connection.destroy(); resolve(false) })
    connection.once('error', error => resolve(error.code === 'ECONNREFUSED'))
  })
  try { if (abandoned && ours()) fs.unlinkSync(file) }
  catch (error) { console.error(`crew: could not remove the socket: ${error.code}`) }
}

/**
 * Run one Crew command as this process: signals go to it and its status comes back. `after` runs
 * once the command has exited.
 */
function supervise(root, packageDir, args, env, after) {
  const child = spawn(process.execPath, [path.join(packageDir, 'crew.mjs'), ...args, '--state-root', root], {cwd:root, env, stdio:'inherit'})
  const signals = ['SIGTERM','SIGINT','SIGHUP']
  for (const signal of signals) process.on(signal, () => child.kill(signal))
  child.on('error', error => { console.error(error.message); process.exit(1) })
  child.on('exit', async (code, signal) => {
    await after?.()
    if (!signal) process.exit(code ?? 1)
    for (const name of signals) process.removeAllListeners(name)
    process.kill(process.pid, signal)
  })
}

/** Crew's own module from the extracted package: its rules are asked for, never copied. */
const crewModule = (root, file) => import(pathToFileURL(path.join(ensurePackage(root), file)))

/** Run `main`, reporting a refusal on stderr: stdout belongs to the protocol of the command. */
async function main(run) {
  try { await run() } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

module.exports = {root, unsupported, verifyPackage, ensurePackage, updateProject, baseEnv, uiEnv, webOrigin, removeSocket, supervise, crewModule, main}
