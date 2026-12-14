/** 展示区：工作台左右两侧那两条，专门放"作品"。
 *
 * 它和侧栏不是一类东西——侧栏放"资源"（文件夹、服务列表），会推地图；
 * 展示区放"作品"，浮在地图边上，不占地图的宽度。所以表服务发布完，
 * 它默认落到这里：不需要先有底图，也不需要先进图层。
 *
 * **这一层只做取景框**：暗带、开合动画、栏头、栏宽。里面排什么由调用方给——
 * 一摞块（ShowcaseBlock：目录的文件夹与服务、图层管理器）加一串图（ChartTiles），
 * 顺序也是调用方排的。它不认识图表，也不认识目录、图层。
 * 这样"表只是能插进来的一种内容"这句话才是真的：再插一段说明、一张量条，
 * 都不用回这里改一行。
 */
import type { ReactNode } from 'react'

/** 展示区是个"取景框"，不是等比缩放台。
 *
 *  一条栏的宽度是定死的（26vw），高度却是天生紧张的：作者按 4:3 排的图，
 *  在栏里一张就吃掉半屏，一屏最多看两张。所以这里给宽高比设一个下限——
 *  比它更"方"的一律按它铺开（图会变扁，宽度撑满），比它更扁的（16:9、2:1）
 *  按作者写的来。配置面板里的预览不夹这一刀，那里看的是"作者设的比例"；
 *  上墙时以"一屏能放下几张"为准。
 *
 *  这个数不是审美挑的，是反推的：1920×1200、26vw=499 的栏宽下，
 *  "一块 + 三张图"要在一屏里站齐——(499/2) × 3 + 20 × 3 + 8 × 3 ≈ 1084，
 *  刚好卡进 1091 的栏高。1.8 的时候是 1182，第三张会被顶出屏外。
 *  栏再宽也还是这个比例，一屏几张不会因为换显示器而变。
 *
 *  块也吃这个数**当默认**，但它不是"必须和一张图一样高"：内容多就长高，
 *  想另给比例就传 ratio。格位对齐是顺带的结果，不是规矩。
 */
const SIDE_MIN_ASPECT = 2

/** 只读分享页也吃这个数：那边是同一套"一屏几张"的取景框，不是另一种排版 */
export { SIDE_MIN_ASPECT }

/** 一块：外壳只有一个栏头 + 一段内容。装的是列表不是画布。
 *  高度默认按 SIDE_MIN_ASPECT 换出来，内容更高就跟着长——可变，不锁死。 */
export function ShowcaseBlock({ title, count, action, ratio = SIDE_MIN_ASPECT, children }: {
  title: string
  count?: number
  action?: ReactNode
  ratio?: number
  children: ReactNode
}) {
  return (
    <section className="mgis-showcase-card mgis-showcase-block"
             style={{ aspectRatio: ratio }}>
      <header className="mgis-chart-card-head mgis-showcase-block-head">
        <b>{title}</b>
        {typeof count === 'number' && <span className="mgis-showcase-block-count">{count}</span>}
        {action}
      </header>
      <div className="mgis-showcase-block-body">{children}</div>
    </section>
  )
}

/** 空栏的样子。归调用方决定什么时候出现——展示区自己已经不知道"里面有没有东西"了 */
export function ShowcaseEmpty({ hint = '发布表服务会自动落到这里' }: { hint?: string }) {
  return (
    <div className="mgis-showcase-empty">
      还没有内容
      <em>{hint}</em>
    </div>
  )
}

interface Props {
  side: 'left' | 'right'
  open: boolean
  /** 栏头上那个数：放了几件东西。调用方数得清，这里不数 */
  count?: number
  children: ReactNode
}

export function Showcase({ side, open, count, children }: Props) {
  /* 收起时不是"不渲染"而是"宽度收成 0"：留着节点，宽度才有得过渡。
     里面那层固定成栏宽，这样动画过程中卡片不会先被挤扁再消失。
     收起之后不留方块——开关在顶栏和界面偏好里，位置固定，不跟着栏一起消失。 */
  return (
    <aside className={`mgis-showcase is-${side} ${open ? 'is-open' : 'is-closed'}`}
           aria-label={`${side === 'left' ? '左' : '右'}侧展示区`}
           aria-hidden={!open}>
      <div className="mgis-showcase-inner">
        <header className="mgis-showcase-head">
          <b>{side === 'left' ? '左侧展示区' : '右侧展示区'}</b>
          {typeof count === 'number' && <span className="mgis-showcase-count">{count}</span>}
          {/* 关掉这块的入口在顶栏（一对小开关）：栏头再放个叉，就变成
              "收起来之后找不着地方再展开"，而且它贴着图层面板，容易被当成本层的东西 */}
        </header>
        <div className="mgis-showcase-body">{children}</div>
      </div>
    </aside>
  )
}
