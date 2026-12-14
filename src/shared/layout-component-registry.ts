/**
 * 一套正文语义，多个主题。组合也只产生现有 Markdown，不向正文写入 HTML、CSS 或另一套 AST。
 * planned 条目只有契约，不出现在可用菜单或渲染样稿中。
 */
const nativeBlocks = [
  { id: 'title', name: '主标题', markdown: '# 固定版式标准样稿' },
  { id: 'lead', name: '导读', markdown: '::: lead 先用一句话说明读者能解决什么问题，再展开背景。\n:::' },
  { id: 'toc', name: '目录', markdown: '[[toc]]' },
  { id: 'heading', name: '章节标题', markdown: '## 二级标题 · 章节层级\n\n### 三级标题 · 小节层级' },
  { id: 'paragraph', name: '正文', markdown: '正文段落用于检查阅读节奏。重点内容会以**强调文字**呈现，行内代码例如 `const layout = \'consistent\'` 也应保持清晰。这里有一条[外部参考链接](https://example.com/reference)，公众号输出会把它转换成文末脚注。' },
  { id: 'image', name: '单图及图注', markdown: '![图片说明会显示在图片下方，用于验证图注字号与颜色](https://sample.invalid/layout-preview.png)' },
  { id: 'quote', name: '引用', markdown: '> 这是一段引用示例。它用于检查背景、边线、留白和多行文本的阅读效果。' },
  { id: 'list', name: '列表', markdown: '- 无序列表第一项\n- 无序列表第二项\n  - 嵌套列表项目\n\n1. 有序列表第一项\n2. 有序列表第二项' },
  { id: 'callout', name: '提示卡', markdown: [
    '::: tip 阅读前先明确目标。\n:::',
    '::: warn 核对原始资料，避免数字抄错。\n:::',
    '::: key 对比不同方案时，先说明判断依据，再给出建议。\n:::',
    '::: note 这里是对背景的补充说明。\n:::',
    '::: ok 读者可以从一个低风险的小任务开始，把效果和人工做法对比。\n:::'
  ].join('\n\n') },
  { id: 'table', name: '表格', markdown: '| 项目 | 说明 |\n| --- | --- |\n| 标题 | 文章标题与正文分开 |\n| 版式 | 新文章沿用账号当前版本 |' },
  { id: 'code', name: '代码', markdown: '```text\n代码块示例：检查背景、缩进和长行换行\n```' },
  { id: 'divider', name: '分隔线', markdown: '---' },
  { id: 'hero', name: '金句', markdown: '::: hero 好的排版，让读者先看到内容。\n:::' }
] as const

type NativeId = typeof nativeBlocks[number]['id']
interface Composition {
  id: string
  name: string
  uses: readonly NativeId[]
  /** 无样式时仍能读懂的核心信息。 */
  fallback: string
}

export const LAYOUT_RECIPES = [
  {
    id: 'steps', name: '步骤', uses: ['heading', 'list'], fallback: '按序保留动作与说明',
    markdown: '### 三步复盘\n\n1. **记录**：写下容易误判的条件。\n2. **归因**：说明当时为什么会漏看。\n3. **重做**：下次先验证这个条件。'
  },
  {
    id: 'timeline', name: '时间线', uses: ['heading', 'quote'], fallback: '按原序保留时间和事件',
    markdown: '### 一周计划\n\n> **周一** · 整理易错题  \n> **周三** · 交换思路  \n> **周日** · 独立重做'
  },
  {
    id: 'checklist', name: '核对清单', uses: ['heading', 'list'], fallback: '每一项的状态直接写入文字',
    markdown: '### 提交前核对\n\n- ☑ 已核对原始数据\n- ☐ 待复查图片说明\n- ☐ 待确认落款'
  },
  {
    id: 'compare', name: '两栏对比', uses: ['heading', 'table'], fallback: '两列标题和各行数据一同保留',
    markdown: '### 两种复习方式\n\n| 抄写答案 | 回顾错误 |\n| --- | --- |\n| 重复原解法 | 找出误判原因 |\n| 检查抄写进度 | 一周后独立复测 |'
  }
] as const satisfies readonly (Composition & { markdown: string })[]

const planned = [
  { id: 'metrics', name: '指标', uses: ['heading', 'table'], fallback: '保留口径、数值与单位' },
  { id: 'faq', name: '问答', uses: ['heading', 'paragraph'], fallback: '保留问题及其对应回答' },
  { id: 'gallery', name: '图组', uses: ['image'], fallback: '按顺序保留每张图片与图注' },
  { id: 'profile', name: '作者或机构名片', uses: ['image', 'paragraph'], fallback: '保留名称和简介' },
  { id: 'further-reading', name: '延伸阅读', uses: ['heading', 'list'], fallback: '保留标题与可追溯来源' }
] as const satisfies readonly Composition[]

export const LAYOUT_COMPONENTS = [
  ...nativeBlocks.map(block => ({ ...block, stage: 'native' as const })),
  ...LAYOUT_RECIPES.map(block => ({ ...block, stage: 'composed' as const })),
  ...planned.map(block => ({ ...block, stage: 'planned' as const }))
]

/** 与可复制的组合共用同一份内容，避免组件样稿与实际排版脱节。 */
export const STANDARD_LAYOUT_SAMPLE = [
  ...nativeBlocks.map(block => block.markdown),
  '## 组合示例',
  ...LAYOUT_RECIPES.map(block => block.markdown),
  '最后一段用于观察分割线后的收尾空间。'
].join('\n\n')
