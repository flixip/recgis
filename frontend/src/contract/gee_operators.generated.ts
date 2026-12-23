// 此文件由 scripts/sync_gee_metadata.py 自动生成，不要手改。
// 真源：minigis/gee/operators.py 的 OPERATOR_SPECS / LAYER_OPS / METADATA_OP_CHOICES。
// 改完算子注册表后运行：python scripts/sync_gee_metadata.py

export interface GeeOperatorSpec {
  name: string
  label: string
  input: string | string[] | null
  output: string
  summary: string
  layer: boolean
}

export type GeeOperatorName = "filterMetadata" | "select" | "median" | "max" | "min" | "first" | "mean" | "mosaic" | "clip" | "visualize" | "autovisualize"

export const GEE_OPERATOR_SPECS: readonly GeeOperatorSpec[] = [
  {
    name: "filterMetadata",
    label: "属性筛选",
    input: "ImageCollection",
    output: "ImageCollection",
    summary: "按影像属性比较过滤",
    layer: false,
  },
  {
    name: "select",
    label: "波段选择",
    input: ["Image", "ImageCollection"],
    output: "SAME",
    summary: "选出指定波段，保持输入类型不变",
    layer: false,
  },
  {
    name: "median",
    label: "中值合成",
    input: "ImageCollection",
    output: "Image",
    summary: "逐像元中值 -> 单景 Image",
    layer: false,
  },
  {
    name: "max",
    label: "最大值合成",
    input: "ImageCollection",
    output: "Image",
    summary: "逐像元最大值 -> 单景 Image",
    layer: false,
  },
  {
    name: "min",
    label: "最小值合成",
    input: "ImageCollection",
    output: "Image",
    summary: "逐像元最小值 -> 单景 Image",
    layer: false,
  },
  {
    name: "first",
    label: "首景",
    input: "ImageCollection",
    output: "Image",
    summary: "取集合第一景 -> Image",
    layer: false,
  },
  {
    name: "mean",
    label: "均值合成",
    input: "ImageCollection",
    output: "Image",
    summary: "逐像元均值 -> 单景 Image",
    layer: false,
  },
  {
    name: "mosaic",
    label: "镶嵌",
    input: "ImageCollection",
    output: "Image",
    summary: "按场景顺序合成 -> 单景 Image",
    layer: false,
  },
  {
    name: "clip",
    label: "裁剪",
    input: "Image",
    output: "Image",
    summary: "裁剪到面状范围（默认同影像集合范围）",
    layer: false,
  },
  {
    name: "visualize",
    label: "可视化",
    input: "Image",
    output: "SAME",
    summary: "旁路产出一个瓦片图层，不改变后续图像",
    layer: true,
  },
  {
    name: "autovisualize",
    label: "自动拉伸可视化",
    input: "Image",
    output: "SAME",
    summary: "旁路产出一个瓦片图层：AOI 内采样直方图，按 2%–98% 自动拉伸",
    layer: true,
  },
]

export const GEE_METADATA_OPS: readonly string[] = [
  "equals",
  "not_equals",
  "less_than",
  "greater_than",
  "not_less_than",
  "not_greater_than",
]
