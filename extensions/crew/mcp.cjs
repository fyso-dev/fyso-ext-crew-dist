// Crew's MCP server for the project's bots, over stdio. No settings and no credentials.
'use strict'
const lib = require('./lib.cjs')

lib.main(() => {
  const message = lib.unsupported()
  if (message) throw Error(message)
  const root = lib.root()
  lib.supervise(root, lib.ensurePackage(root), ['mcp'], lib.baseEnv())
})
