/** 图标：全用内联 SVG，不引字体也不引图标库。
 *
 * 规矩：24×24 视框、描边走 currentColor、尺寸由 props 给。这样在浅/深两套主题下
 * 颜色跟着字走，不用为图标单独维护一份颜色变量。
 */
interface IconProps {
  size?: number
  className?: string
}

const base = (size: number) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.7,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
})

export const FolderIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M3 7.2c0-1 .8-1.8 1.8-1.8h3.7l2 2.2H19c1 0 1.8.8 1.8 1.8v8.6c0 1-.8 1.8-1.8 1.8H4.8c-1 0-1.8-.8-1.8-1.8z" />
  </svg>
)

export const FolderOpenIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M3 8V6.8c0-1 .8-1.8 1.8-1.8h3.7l2 2.2H19c1 0 1.8.8 1.8 1.8V10" />
    <path d="M3.6 10h17.1l-1.9 8.1c-.2.8-.9 1.3-1.7 1.3H5.4c-1 0-1.7-.7-1.7-1.7z" />
  </svg>
)

/** 栅格：一块带格子的面 */
export const RasterIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <rect x="3.6" y="3.6" width="16.8" height="16.8" rx="2.4" />
    <path d="M3.6 9.4h16.8M3.6 14.6h16.8M9.4 3.6v16.8M14.6 3.6v16.8" />
  </svg>
)

/** 矢量：一个带节点的手画面 */
export const VectorIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M5.2 15.8 8.8 6.9l6.4 1.4 3.6 8-6.8 2.9z" />
    <circle cx="8.8" cy="6.9" r="1.3" />
    <circle cx="18.8" cy="16.3" r="1.3" />
    <circle cx="5.2" cy="15.8" r="1.3" />
  </svg>
)

/** 服务：一摞"数据"（圆柱）——"能被当瓦片/要素取的那一端"。
 *  别再用一摞图层：叠层的图形是图层管理器的身份；也别用"三横线"那种，
 *  13px 下和属性图标撞脸，一行里两样东西长得一样。 */
export const ServiceIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <ellipse cx="12" cy="6.2" rx="7.2" ry="2.8" />
    <path d="M4.8 6.2v11.6c0 1.5 3.2 2.8 7.2 2.8s7.2-1.3 7.2-2.8V6.2" />
    <path d="M4.8 12c0 1.5 3.2 2.8 7.2 2.8s7.2-1.3 7.2-2.8" />
  </svg>
)

/** 地图：一张折起来的地图——"这张图档"，不是"一份表格" */
export const MapIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="m3.4 6.4 5.2-2.2 6.8 2.2 5.2-2.2v13l-5.2 2.2-6.8-2.2-5.2 2.2z" />
    <path d="M8.6 4.2v13M15.4 6.4v13" />
  </svg>
)

/** 属性：一条一条的字段（前面带点）——"打开属性面板"。
 *  不能用侧栏那种方框+竖线：那颗图形在窄栏里跟"侧栏布局"撞脸，
 *  点一下像是要切布局，而不是看属性。 */
export const AttributesIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M9.2 6.8h10.2M9.2 12h10.2M9.2 17.2h10.2" />
    <path d="M4.6 6.8h.01M4.6 12h.01M4.6 17.2h.01" strokeWidth="2.4" />
  </svg>
)

/** 底图：地球经线 */
export const GlobeIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <circle cx="12" cy="12" r="8.4" />
    <path d="M3.6 12h16.8" />
    <path d="M12 3.6c2.4 2.3 3.7 5.2 3.7 8.4S14.4 18.1 12 20.4c-2.4-2.3-3.7-5.2-3.7-8.4S9.6 5.9 12 3.6z" />
  </svg>
)

/** 钥匙：GEE 凭证入口 */
export const KeyIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <circle cx="8.1" cy="15.7" r="3.3" />
    <path d="m10.6 13.2 8.2-8.2" />
    <path d="m15.8 8 2.3 2.3M18.3 5.5l2.2 2.2" />
  </svg>
)

/** 检索：放大镜（数据页签的 GEE 数据集检索入口） */
export const SearchIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <circle cx="10.6" cy="10.6" r="6.2" />
    <path d="m15.3 15.3 4.2 4.2" />
  </svg>
)

/** 下载：箭头落进托盘 */
export const DownloadIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M12 4v10" />
    <path d="m7.6 10.1 4.4 4.4 4.4-4.4" />
    <path d="M4.8 19.2h14.4" />
  </svg>
)

export const PlusIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M12 5v14M5 12h14" />
  </svg>
)

export const MinusIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M5 12h14" />
  </svg>
)

export const ChevronIcon = ({ size = 12, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M9 5.5 15.5 12 9 18.5" />
  </svg>
)

/** 下拉箭头：选择器触发器用（RampPicker 原来手写了个 8×5 小三角，统一到这里） */
export const ChevronDownIcon = ({ size = 10, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M6 9.5 12 15.5 18 9.5" />
  </svg>
)

/** 房子：开始页左栏的第一项（Office 那一路的"开始"） */
export const HomeIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M4 10.6 12 4l8 6.6" />
    <path d="M6 10v9h12v-9" />
    <path d="M10.4 19v-4.6h3.2V19" />
  </svg>
)

/** 空白页 + 折角：开始页"新建"那一项 */
export const FileIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M6.5 3.5h7l4 4v13h-11z" />
    <path d="M13.5 3.5v4h4" />
  </svg>
)

/** 转一圈的箭头：刷新（开始页那几栏的右上角） */
export const RefreshIcon = ({ size = 13, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" />
    <path d="M19.8 4.4v4.2h-4.2" />
  </svg>
)

/** 左右小箭头：展示区里"把这张图挪到另一侧"用 */
export const ChevronLeftIcon = ({ size = 12, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M15 5.5 8.5 12 15 18.5" />
  </svg>
)

export const ChevronRightIcon = ({ size = 12, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M9 5.5 15.5 12 9 18.5" />
  </svg>
)

export const SunIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <circle cx="12" cy="12" r="4" />
    <path d="M12 3.2v2.2M12 18.6v2.2M3.2 12h2.2M18.6 12h2.2M5.8 5.8l1.6 1.6M16.6 16.6l1.6 1.6M18.2 5.8l-1.6 1.6M7.4 16.6l-1.6 1.6" />
  </svg>
)

export const MoonIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M20 14.4A8.2 8.2 0 1 1 9.6 4a6.6 6.6 0 0 0 10.4 10.4z" />
  </svg>
)

export const PanelIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <rect x="3.4" y="4.4" width="17.2" height="15.2" rx="2.4" />
    <path d="M9.4 4.4v15.2" />
  </svg>
)

export const PublishIcon = ({ size = 13, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M12 16.4V4.8M7.6 9 12 4.6 16.4 9" />
    <path d="M4.6 16v2.2c0 .7.6 1.2 1.2 1.2h12.4c.7 0 1.2-.6 1.2-1.2V16" />
  </svg>
)

export const MoreIcon = ({ size = 13, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M5 12h.01M12 12h.01M19 12h.01" strokeWidth="2.4" />
  </svg>
)

export const TrashIcon = ({ size = 13, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M4.8 7.2h14.4M9.6 7.2V5.4h4.8v1.8M6.6 7.2l.9 11.2c.1.7.6 1.2 1.3 1.2h6.4c.7 0 1.2-.5 1.3-1.2l.9-11.2" />
  </svg>
)

export const EyeIcon = ({ size = 13, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M2.6 12S6 5.8 12 5.8 21.4 12 21.4 12 18 18.2 12 18.2 2.6 12 2.6 12z" />
    <circle cx="12" cy="12" r="2.8" />
  </svg>
)

export const EyeOffIcon = ({ size = 13, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M4.2 5.4 19.8 18.6" />
    <path d="M9.5 6.3A9.6 9.6 0 0 1 12 6c6 0 9.4 6 9.4 6a17 17 0 0 1-3.2 3.9M6.5 7.9A17.4 17.4 0 0 0 2.6 12s3.4 6 9.4 6c1.2 0 2.3-.2 3.3-.6" />
  </svg>
)

export const LocateIcon = ({ size = 13, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <circle cx="12" cy="12" r="5.2" />
    <path d="M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3" />
  </svg>
)

export const ArrowUpIcon = ({ size = 13, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M12 19V5M6.4 10.6 12 5l5.6 5.6" />
  </svg>
)

export const ArrowDownIcon = ({ size = 13, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M12 5v14M6.4 13.4 12 19l5.6-5.6" />
  </svg>
)

/** 返回：一枚左向箭头（回工作区这种"退回去"的动作，和上下移箭头同一副画法） */
export const BackIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M19 12H5M11 6l-6 6 6 6" />
  </svg>
)

export const XIcon = ({ size = 12, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
)

/** 展示区：一块贴着边的栏，一边是实心的。不用层叠图形——那是图层管理器的身份，
 *  两者混在一起就分不清点哪个是哪个了。 */
export const BoardLeftIcon = ({ size = 15, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <rect x="3.2" y="4.6" width="17.6" height="14.8" rx="2.4" />
    <path d="M8.8 4.6v14.8" />
    <rect x="4.6" y="6.6" width="2.6" height="10.8" rx="0.8"
          fill="currentColor" stroke="none" opacity="0.55" />
  </svg>
)

export const BoardRightIcon = ({ size = 15, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <rect x="3.2" y="4.6" width="17.6" height="14.8" rx="2.4" />
    <path d="M15.2 4.6v14.8" />
    <rect x="16.8" y="6.6" width="2.6" height="10.8" rx="0.8"
          fill="currentColor" stroke="none" opacity="0.55" />
  </svg>
)

/** 操作：一把扳手，用来指"对数据做一步加工"。
 *  斜放的东西描边重心天然偏右上，光靠 viewBox 居中不够——整体左移一点补回来，
 *  34px 的方块里才看着在正中间。 */
export const ToolIcon = ({ size = 13, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <g transform="translate(-1.1 0.3)">
      <path d="M14.4 6.4a3.6 3.6 0 0 1 4.9-4.6l-2.5 2.5.9 3 3 .9 2.5-2.5a3.6 3.6 0 0 1-4.6 4.9l-8.4 8.4a2 2 0 1 1-2.8-2.8z" />
    </g>
  </svg>
)

/** 镶嵌：四块拼一起，其中一块错位——"多张拼成一整片" */
export const MosaicIcon = ({ size = 15, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <rect x="3.2" y="3.2" width="7.6" height="7.6" rx="1.4" />
    <rect x="13.2" y="3.2" width="7.6" height="7.6" rx="1.4" />
    <rect x="3.2" y="13.2" width="7.6" height="7.6" rx="1.4" />
    <rect x="13.2" y="13.2" width="7.6" height="7.6" rx="1.4" />
  </svg>
)

/** 地形：两座起伏的山峰——"DEM 转出来的立体地形" */
export const TerrainIcon = ({ size = 15, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M2.8 18.6 9.2 8.4l3.4 5.4 2.2-3.2 6.4 8z" />
    <path d="M7.4 11.4 9.2 8.4l1.6 2.5" />
  </svg>
)

/** 坡度：一段斜坡配一条角度弧——"由 DEM 算地表倾斜" */
export const SlopeIcon = ({ size = 15, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M3 18.6h18" />
    <path d="M3 18.6 18.2 6.4" />
    <path d="M11.4 18.6a8.4 8.4 0 0 1 2.6-6.1" />
  </svg>
)

/** 转 COG：三层叠起来的瓦片——"重排成一摞带概览的" */
export const StackIcon = ({ size = 15, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M12 3.4 21 8l-9 4.6L3 8z" />
    <path d="m3.4 12.4 8.6 4.4 8.6-4.4" />
    <path d="m3.4 16.8 8.6 4.4 8.6-4.4" />
  </svg>
)

/** 表：带表头的一页——"有列名、有行，但没有范围"（它不是地理数据） */
export const TableIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <rect x="3.4" y="4.6" width="17.2" height="14.8" rx="1.8" />
    <path d="M3.4 9.4h17.2M9.2 9.4v10M15 9.4v10" />
  </svg>
)

/** 表达式：一条折线——"在像元上算一步" */
export const FormulaIcon = ({ size = 15, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M3.4 17.6c2.6 0 3.4-11.2 6-11.2s2.6 5.6 4.6 5.6 2.2-3.5 6.6-3.5" />
    <path d="M3.4 20.4h17.2" />
  </svg>
)

/** 信息：圆圈里一个 i。后台页「信息」那一栏要的就是"这张图自己的情况" */
export const InfoIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <circle cx="12" cy="12" r="8.4" />
    <path d="M12 11v5.2" />
    <path d="M12 7.9v.1" />
  </svg>
)

/** 保存：软盘外框 + 上沿的写口。一眼认得出，不用想 */
export const SaveIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M4.4 4.4h11l4.2 4.2v11a0 0 0 0 1 0 0H4.4a0 0 0 0 1 0 0z" />
    <path d="M8 4.4v4.6h6.4V4.4" />
    <rect x="7.6" y="13.2" width="8.8" height="6.4" rx="1" />
  </svg>
)

/** 共享：一个人形挑出一根箭头，指到外面去 */
export const ShareIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M8.6 10.4a2.9 2.9 0 1 0 0-5.8 2.9 2.9 0 0 0 0 5.8z" />
    <path d="M3.4 19.6c0-2.8 2.4-4.8 5.2-4.8 1.1 0 2.1.3 3 .9" />
    <path d="M19.4 4.6v5h-5" />
    <path d="M19.4 9.6 14 15" />
  </svg>
)

/** 偏好：真齿轮——外圈一圈齿、中间一个孔。
 *  别用"圆 + 八条短线"那种，那是太阳，和主题开关认不出谁是谁。 */
export const GearIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M12 2.6a2 2 0 0 1 2 2v.7a6 6 0 0 1 1.6.9l.6-.4a2 2 0 0 1 2.8 2.8l-.4.6a6 6 0 0 1 .9 1.6h.7a2 2 0 0 1 0 4h-.7a6 6 0 0 1-.9 1.6l.4.6a2 2 0 1 1-2.8 2.8l-.6-.4a6 6 0 0 1-1.6.9v.7a2 2 0 0 1-4 0v-.7a6 6 0 0 1-1.6-.9l-.6.4a2 2 0 1 1-2.8-2.8l.4-.6a6 6 0 0 1-.9-1.6h-.7a2 2 0 0 1 0-4h.7a6 6 0 0 1 .9-1.6l-.4-.6a2 2 0 1 1 2.8-2.8l.6.4a6 6 0 0 1 1.6-.9v-.7a2 2 0 0 1 2-2z" />
    <circle cx="12" cy="12" r="3.1" />
  </svg>
)

/** 选择：鼠标指针箭头 */
export const CursorIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M5.2 3.8 18.6 12l-5.5 1.5-2.9 5.2z" />
  </svg>
)

/** 漫游：手掌 */
export const HandIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M8.4 11V6.2a1.4 1.4 0 0 1 2.8 0V10" />
    <path d="M11.2 10V4.8a1.4 1.4 0 0 1 2.8 0V10" />
    <path d="M14 10V5.8a1.4 1.4 0 0 1 2.8 0V12" />
    <path d="M16.8 11.2a1.4 1.4 0 0 1 2.8 0v3.2c0 3.1-2.1 5.6-5.2 5.6h-1.6c-2 0-3.4-.8-4.6-2.5L5 13.4a1.4 1.4 0 0 1 2.2-1.8l1.2 1.4" />
  </svg>
)

/** 绘点：圆点 + 中心 */
export const PointIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <circle cx="12" cy="12" r="5.2" />
    <circle cx="12" cy="12" r="1.2" fill="currentColor" stroke="none" />
  </svg>
)

/** 绘折线：折线和节点 */
export const LineIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="m4.6 16.8 4.6-7.2 5 3.8 5.2-7" />
    <circle cx="4.6" cy="16.8" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="9.2" cy="9.6" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="14.2" cy="13.4" r="1.4" fill="currentColor" stroke="none" />
    <circle cx="19.4" cy="6.4" r="1.4" fill="currentColor" stroke="none" />
  </svg>
)

/** 绘面：五边形轮廓 */
export const PolygonIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M12 3.8 19.4 9.5 16.6 18.4H7.4L4.6 9.5z" />
    <circle cx="12" cy="3.8" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="19.4" cy="9.5" r="1.2" fill="currentColor" stroke="none" />
    <circle cx="7.4" cy="18.4" r="1.2" fill="currentColor" stroke="none" />
  </svg>
)

/** 捕捉：马蹄形磁铁 */
export const SnapIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M5.2 5v7.2a6.8 6.8 0 0 0 13.6 0V5h-4v7.2a2.8 2.8 0 0 1-5.6 0V5z" />
    <path d="M5.2 8.6h4M14.8 8.6h4" />
  </svg>
)

/** 符号化：调色盘 + 三个色点 */
export const PaletteIcon = ({ size = 14, className }: IconProps) => (
  <svg {...base(size)} className={className}>
    <path d="M12 3.8c4.6 0 8.2 3.4 8.2 7.5 0 2.6-1.8 4.2-3.8 4.2h-1.3c-1.1 0-1.8.7-1.5 1.7.3 1.2-.4 2.5-1.6 2.5-4.6 0-8.2-3.7-8.2-8.1S7.4 3.8 12 3.8z" />
    <circle cx="8.2" cy="10.2" r="1" fill="currentColor" stroke="none" />
    <circle cx="12" cy="7.8" r="1" fill="currentColor" stroke="none" />
    <circle cx="15.8" cy="10.2" r="1" fill="currentColor" stroke="none" />
  </svg>
)
