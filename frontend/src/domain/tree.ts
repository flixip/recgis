/** 把"一堆资源的平列表"折成"每个挂载点一棵目录树"。
 *
 * 后端给的是平表（`resources[]` 带绝对路径），树在这里现折：目录只是因为
 * 里面有能识别的地图文件才存在，空目录不占位置——这个面板列的本来就是
 * "能入图的东西"，不是文件管理器。
 */
import type { ResourceDto } from '../contract/types'

export interface DirNode {
  name: string
  /** 从根算起的相对片段，给 React key 和展开状态用 */
  path: string
  dirs: DirNode[]
  files: ResourceDto[]
}

export interface MountNode {
  /** 绝对路径（POSIX 形式），卸载时传回服务端 */
  root: string
  name: string
  tree: DirNode
  raster: number
  vector: number
  table: number
  /** 工程文件（`*.map.json`）：能打开，不是数据 */
  map: number
}

const norm = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '')

const emptyDir = (name: string, path: string): DirNode => ({ name, path, dirs: [], files: [] })

export function buildMounts(roots: string[], resources: ResourceDto[]): MountNode[] {
  return roots.map((root) => {
    const base = norm(root)
    const tree = emptyDir(base.split('/').pop() || base, '')
    let raster = 0
    let vector = 0
    let table = 0
    let maps = 0

    for (const resource of resources) {
      const full = norm(resource.path)
      if (full !== base && !full.startsWith(`${base}/`)) continue
      const segments = full.slice(base.length).split('/').filter(Boolean)
      segments.pop()                                   // 最后一段是文件名
      let node = tree
      for (const segment of segments) {
        const path = node.path ? `${node.path}/${segment}` : segment
        let child = node.dirs.find((item) => item.name === segment)
        if (!child) {
          child = emptyDir(segment, path)
          node.dirs.push(child)
        }
        node = child
      }
      node.files.push(resource)
      if (resource.kind === 'vector') vector += 1
      else if (resource.kind === 'table') table += 1
      else if (resource.kind === 'map') maps += 1
      else raster += 1
    }

    const sort = (node: DirNode) => {
      node.dirs.sort((a, b) => a.name.localeCompare(b.name))
      node.files.sort((a, b) => a.name.localeCompare(b.name))
      node.dirs.forEach(sort)
    }
    sort(tree)
    return { root: base, name: tree.name, tree, raster, vector, table, map: maps }
  })
}

/** 树里所有的目录路径（默认全展开用） */
export function allDirs(node: DirNode, into: string[] = []): string[] {
  for (const dir of node.dirs) {
    into.push(dir.path)
    allDirs(dir, into)
  }
  return into
}
