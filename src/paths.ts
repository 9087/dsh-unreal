/**
 * Small path helpers shared by the host-side probes.
 *
 * Installed Unreal engines report project/engine paths relative to the engine
 * binaries directory (`../../../../../../PROJECTS/Petridish`). A relative path
 * cannot be joined with `Plugins` or shown to a reader, so the probes ask the
 * engine to convert it and only fall back to the raw text when it cannot.
 *
 * @module dsh-unreal/paths
 */

/** Whether one path is already absolute on this platform (`C:\…`, `\\server\…`, `/…`). */
export function isAbsolutePath(path: string): boolean {
  return /^[A-Za-z]:[\\/]/u.test(path) || /^\\\\/u.test(path) || path.startsWith('/')
}

/** Strip trailing separators without touching a root path. */
export function trimTrailingSeparators(path: string): string {
  const trimmed = path.replace(/[\\/]+$/u, '')
  return trimmed === '' ? path.slice(0, 1) : trimmed
}

/** The last segment of a path. */
export function lastSegment(path: string): string | undefined {
  const trimmed = trimTrailingSeparators(path)
  const parts = trimmed.split(/[\\/]/u)
  return parts[parts.length - 1]
}
