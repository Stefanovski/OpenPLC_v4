import { realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'

/** Limit opt-in fixture operations to an explicitly selected, existing test root.
 * Preparation additionally uses non-recursive mkdir, so existing projects cannot
 * be reused or overwritten. Resolve parents to reject symlink/junction escapes.
 */
export const checkedFixturePath = (directory: string | undefined, root: string | undefined, existing = false) => {
  if (!directory || !root || !isAbsolute(directory) || !isAbsolute(root))
    throw new Error('Absolute fixture path and GEN2_TEST_ROOT are required')
  const project = resolve(directory)
  const base = realpathSync(root)
  const candidate = existing
    ? realpathSync(project)
    : resolve(realpathSync(dirname(project)), project.split(sep).pop()!)
  const inside = relative(base, candidate)
  if (!inside || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside))
    throw new Error('Fixture must be inside GEN2_TEST_ROOT')
  return candidate
}

export const checkedDeviceTarget = (host: string | undefined, uid: string | undefined) => {
  // Only an explicit hostname/IP, never a URL, credentials, path or port.
  if (!host || !/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host) || !uid || !/^[a-fA-F0-9]{24}$/.test(uid))
    throw new Error('Explicit GEN2_DEBUG_PROOF_HOST and 24-digit hexadecimal GEN2_DEBUG_PROOF_UID required')
  return { host, uid }
}
