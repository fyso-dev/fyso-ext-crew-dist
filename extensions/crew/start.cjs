// The extension's service: Crew's UI in hosted mode on the extension's private socket.
'use strict'
const {spawnSync} = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const lib = require('./lib.cjs')
const hosted = require('./hosted.cjs')

/**
 * The service where Crew cannot run. It stays up, because exiting would make the supervisor repeat
 * the message forever. Native Windows also probes GET /health on the extension's private API: without
 * an answer the process never becomes ready, which holds back the other extensions' hooks.
 */
function idle(listen) {
  if (!listen) return setInterval(() => {}, 2 ** 30)
  const [host, port] = listen.split(':')
  http.createServer((request, response) => {
    response.writeHead(request.url === '/health' ? 204 : 404).end()
  }).listen(Number(port), host)
}

/** `.crew/` ignores itself, so Crew's state never leaves the project's tree dirty. */
function ignore(crew) {
  fs.mkdirSync(crew, {recursive:true, mode:0o700})
  const state = fs.lstatSync(crew)
  if (!state.isDirectory() || state.uid !== process.getuid()) throw Error('crew: .crew must be an owner-controlled directory')
  if (state.mode & 0o077) fs.chmodSync(crew,0o700)
  const file = path.join(crew, '.gitignore')
  const info = fs.lstatSync(file, {throwIfNoEntry:false})
  if (info && (!info.isFile() || info.nlink !== 1)) throw Error('crew: unsafe .crew/.gitignore')
  const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
  if (!current.split('\n').includes('*')) fs.writeFileSync(file, '*\n' + current)
}

lib.main(() => {
  const message = lib.unsupported()
  if (message) {
    console.error(message)
    idle(process.env.FYSO_EXT_LISTEN)
    return
  }
  const root = lib.root()
  const directory = lib.ensurePackage(root)
  const env = lib.uiEnv(root)
  const crew = path.join(root, '.crew')
  // Absent, or left with only our ignore file by a start whose initialization failed.
  const state = fs.lstatSync(crew, {throwIfNoEntry:false})
  if (state && !state.isDirectory()) throw Error('crew: .crew must be a directory')
  const fresh = !state || fs.readdirSync(crew).every(name => name === '.gitignore' &&
    fs.lstatSync(path.join(crew,name)).isFile() && fs.readFileSync(path.join(crew,name),'utf8') === '*\n')
  if (fresh) {
    ignore(crew)
    const init = spawnSync(process.execPath, [path.join(directory, 'crew.mjs'), 'init', '--state-root', root], {cwd:root, env:lib.baseEnv(), stdio:'inherit'})
    if (init.status !== 0) {
      // Leave only the ignore file, so the next start initializes again.
      for (const name of fs.readdirSync(crew)) if (name !== '.gitignore') fs.rmSync(path.join(crew, name), {recursive:true, force:true})
      throw Error('crew: initialization failed')
    }
  } else {
    const info = fs.lstatSync(path.join(crew, 'config.json'), {throwIfNoEntry:false})
    if (info && (!info.isFile() || info.nlink !== 1)) throw Error('crew: unsafe .crew/config.json')
    lib.updateProject(root, directory)
  }
  hosted.prepareAudit(root, fresh)
  const stopWatching = hosted.watchDepartment(root)
  lib.supervise(root, directory, ['ui','--claude'], env, () => {
    stopWatching()
    return lib.removeSocket(env.CREW_UI_SOCKET)
  })
})
