// Isolated Electron test plumbing. Product bundles are loaded unchanged.
const fs = require('node:fs')
const path = require('node:path')
const electron = require('electron')
const base = process.env.GEN2_E2E_ROOT
const repo = process.env.GEN2_E2E_REPO
if (!base || !repo) throw new Error('Dedicated test paths required')
process.on('uncaughtException', (error) => {
  fs.appendFileSync(path.join(base, 'bootstrap-errors.log'), (error.stack || String(error)) + '\n')
  electron.app.exit(1)
})
process.on('unhandledRejection', (error) => {
  fs.appendFileSync(path.join(base, 'bootstrap-errors.log'), String(error) + '\n')
  electron.app.exit(1)
})
const profile = path.join(base, 'profile')
const projects = path.join(base, 'projects')
for (const directory of [
  profile,
  projects,
  path.join(profile, 'session'),
  path.join(profile, 'logs'),
  path.join(profile, 'User'),
]) {
  fs.mkdirSync(directory, { recursive: true })
}
electron.app.setPath('userData', profile)
electron.app.setPath('sessionData', path.join(profile, 'session'))
electron.app.setAppLogsPath(path.join(profile, 'logs'))
electron.app.setPath('documents', projects)
Object.defineProperty(process, 'resourcesPath', { value: path.join(base, 'resources') })

// Keep startup discovery deterministic and away from the user's installed
// Arduino packages and serial devices. Real GEN2 compilation has separate tests.
const childProcess = require('node:child_process')
const { promisify } = require('node:util')
const execute = promisify(childProcess.exec)
Object.defineProperty(childProcess.exec, promisify.custom, {
  configurable: true,
  value: async (command, ...options) => {
    let response
    if (/"[^"\r\n]*arduino-cli(?:\.exe)?" core list --json$/.test(command)) response = { platforms: [] }
    else if (/"[^"\r\n]*arduino-cli(?:\.exe)?" lib list --json$/.test(command)) response = { installed_libraries: [] }
    else if (/"[^"\r\n]*xml2st(?:\.exe)?" --list-ports$/.test(command)) response = { ports: [] }
    if (response) return { stdout: JSON.stringify(response), stderr: '' }
    return execute(command, ...options)
  },
})
fs.writeFileSync(
  path.join(profile, 'User', 'arduino-cli.yaml'),
  `directories:\n  data: ${JSON.stringify(path.join(profile, 'arduino-data'))}\n  downloads: ${JSON.stringify(path.join(profile, 'arduino-downloads'))}\n  user: ${JSON.stringify(path.join(profile, 'arduino-user'))}\noutput:\n  no_color: true\n`,
)

const windows = electron.BrowserWindow
const facade = Object.create(electron)
Object.defineProperty(facade, 'BrowserWindow', {
  configurable: true,
  value: class AuditWindow extends windows {
    constructor(options) {
      const prefs = { ...options.webPreferences, backgroundThrottling: false }
      // Running an unpackaged production bundle otherwise chooses a dev preload.
      if (prefs.preload) prefs.preload = path.join(repo, 'release/app/dist/main/preload.js')
      super({ ...options, show: false, webPreferences: prefs })
      // Keep owned test windows off the user's desktop; rendering stays real.
      this.show = () => {}
      this.focus = () => {}
      this.maximize = () => {
        this.setSize(1440, 1000)
      }
      this.minimize = () => {}
    }
  },
})
const Module = require('node:module')
const load = Module._load
Module._load = function (request, parent, isMain) {
  return request === 'electron' ? facade : load.call(this, request, parent, isMain)
}

global.__auditDialogPath = projects
const checkedDialogPath = () => {
  const selected = path.resolve(global.__auditDialogPath)
  const relative = path.relative(projects, selected)
  if (relative.startsWith('..') || path.isAbsolute(relative))
    throw new Error('Dialog path escaped the test project root')
  return selected
}
electron.dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [checkedDialogPath()] })
electron.dialog.showSaveDialog = async () => ({ canceled: false, filePath: checkedDialogPath() })
electron.shell.openExternal = async () => {
  throw new Error('External application launch disabled during isolated test')
}

const blocked = (kind, destination) => {
  fs.appendFileSync(
    path.join(base, 'blocked-network.jsonl'),
    JSON.stringify({ utc: new Date().toISOString(), kind, destination }) + '\n',
  )
  throw new Error('External network disabled for offline editor test: ' + destination)
}
const net = require('node:net')
const originalConnect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const target = Array.isArray(args[0]) ? args[0][0] : args[0]
  const host = typeof target === 'object' && target ? target.host : typeof args[1] === 'string' ? args[1] : undefined
  if (host && !['localhost', '127.0.0.1', '::1'].includes(host)) blocked('tcp', host)
  return originalConnect.apply(this, args)
}
require('node:dgram').Socket.prototype.send = function () {
  blocked('udp', 'datagram')
}
electron.app.whenReady().then(() => {
  electron.session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url)
    const permitted =
      ['file:', 'data:', 'blob:', 'devtools:', 'chrome-devtools:'].includes(url.protocol) ||
      ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if (!permitted)
      fs.appendFileSync(
        path.join(base, 'blocked-network.jsonl'),
        JSON.stringify({ utc: new Date().toISOString(), kind: 'renderer', destination: details.url }) + '\n',
      )
    callback({ cancel: !permitted })
  })
})
require(path.join(repo, 'release/app/dist/main/main.js'))
