/* Isolated, recorded Electron acceptance driver. No application source changes.
 * Run with a JSON command list argument for replay, or JSON lines on stdin.
 * Native directory dialogs return only paths under the owned project root.
 */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const readline = require('node:readline')
const { _electron: electron } = require('@playwright/test')
const repo = path.resolve(__dirname, '..')
const root = process.env.GEN2_E2E_ROOT
  ? path.resolve(process.env.GEN2_E2E_ROOT)
  : fs.mkdtempSync(path.join(os.tmpdir(), 'openplc-e2e-'))
if (process.env.GEN2_E2E_ROOT) fs.mkdirSync(root, { recursive: false })
// Reproduce the packaged resource layout in the owned session, not in the repo.
fs.cpSync(path.join(repo, 'resources/bin', process.platform, process.arch), path.join(root, 'resources/bin'), {
  recursive: true,
})
fs.cpSync(path.join(repo, 'resources/sources'), path.join(root, 'resources/sources'), { recursive: true })
const trace = path.join(root, 'workflow-trace.jsonl')
if (fs.existsSync(trace)) throw new Error('Use a new session directory rather than overwrite evidence')
let application, page
const record = (value) => {
  const item = { utc: new Date().toISOString(), ...value }
  fs.appendFileSync(trace, JSON.stringify(item) + '\n')
  process.stdout.write(JSON.stringify(item) + '\n')
}
const output = fs.createWriteStream(path.join(root, 'electron-output.log'), { flags: 'wx' })
async function launch() {
  application = await electron.launch({
    executablePath: require('electron'),
    args: [path.join(__dirname, 'gen2-offline-bootstrap.cjs')],
    cwd: repo,
    timeout: 30000,
    env: { ...process.env, NODE_ENV: 'production', GEN2_E2E_ROOT: root, GEN2_E2E_REPO: repo },
  })
  application.process().stdout.on('data', (data) => output.write(data))
  application.process().stderr.on('data', (data) => output.write(data))
  const end = Date.now() + 30000
  while (Date.now() < end) {
    page = application.windows().find((window) => window.url().endsWith('/index.html'))
    if (page) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  if (!page) throw new Error('No rendered editor window appeared')
  page.setDefaultTimeout(10000)
  await page.waitForLoadState('domcontentloaded')
  await page.locator('body').waitFor()
  record({
    event: 'launched',
    pid: application.process().pid,
    url: page.url(),
    profile: await application.evaluate(({ app }) => app.getPath('userData')),
  })
}
async function snapshot() {
  return {
    text: (await page.locator('body').innerText()).slice(0, 18000),
    aria: (await page.locator('body').ariaSnapshot()).slice(0, 22000),
  }
}
async function action(command) {
  record({ event: 'command', command })
  let result
  switch (command.op) {
    case 'snapshot':
      result = await snapshot()
      break
    case 'click':
      await page
        .locator(command.selector)
        .nth(command.index || 0)
        .click()
      break
    case 'clickText':
      await page
        .getByText(command.text, { exact: true })
        .nth(command.index || 0)
        .click()
      break
    case 'role':
      await page
        .getByRole(command.role, { name: command.name, exact: command.exact !== false })
        .nth(command.index || 0)
        .click()
      break
    case 'fill':
      await page
        .locator(command.selector)
        .nth(command.index || 0)
        .fill(command.value)
      break
    case 'press':
      await page.keyboard.press(command.key)
      break
    case 'type':
      await page.keyboard.insertText(command.value)
      break
    case 'waitText':
      await page
        .getByText(command.text, { exact: command.exact !== false })
        .first()
        .waitFor({ timeout: command.timeout || 120000 })
      break
    case 'dialog':
      await application.evaluate((_electron, value) => {
        global.__auditDialogPath = value
      }, command.path)
      break
    case 'evaluate':
      result = await page.evaluate(command.expression)
      break
    case 'screenshot':
      if (!/^[a-z0-9_-]+\.png$/.test(command.name)) throw new Error('Invalid screenshot basename')
      await page.screenshot({ path: path.join(root, command.name), fullPage: true })
      break
    case 'restart':
      await application.close()
      await launch()
      break
    case 'close':
      await application.close()
      application = null
      break
    default:
      throw new Error('Unknown operation ' + command.op)
  }
  record({ event: 'result', op: command.op, result: result ?? 'ok' })
}
;(async () => {
  await launch()
  record({ event: 'initial', ...(await snapshot()) })
  if (process.argv[2]) {
    for (const command of JSON.parse(fs.readFileSync(process.argv[2], 'utf8'))) await action(command)
  } else {
    const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
    for await (const line of lines) {
      if (!line.trim()) continue
      try {
        await action(JSON.parse(line))
      } catch (error) {
        record({ event: 'action-error', message: String(error) })
      }
      if (!application) break
    }
  }
})()
  .catch((error) => {
    record({ event: 'fatal', message: error.stack || String(error) })
    process.exitCode = 1
  })
  .finally(async () => {
    if (application) await application.close().catch(() => application.process().kill())
    output.end()
    if (fs.existsSync(path.join(root, 'bootstrap-errors.log'))) process.exitCode = 1
  })
