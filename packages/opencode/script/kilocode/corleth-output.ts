import path from "node:path"

export function directory(root: string, override?: string, production = false) {
  const base = path.join(root, "dist")
  const dir = path.resolve(root, override ?? "dist")
  const relative = path.relative(base, dir)
  if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
    throw new Error("Release output must stay inside this package's dist directory")
  if (production && !dir.startsWith(path.join(base, "production") + path.sep))
    throw new Error("Production builds require --dist=dist/production/<version> to preserve development releases")
  return dir
}
