/** 侧栏导航和当前作品的创作阶段定义。 */
export type RouteId =
  | 'home'
  | 'accounts'
  | 'hotspots'
  | 'topics'
  | 'frameworks'
  | 'articles'
  | 'reviews'
  | 'visuals'
  | 'layouts'
  | 'publishing'
  | 'materials'
  | 'providers'
  | 'prompts'
  | 'data'

/** 侧边栏分组名 */
export type NavGroupTitle = '总览' | '准备' | '创作' | '发布'

/**
 * 创作主链路。顺序即用户实际创作顺序，三处导航全部按此顺序渲染。
 *
 * 阶段 id 与 RouteId 一致，便于直接 onNavigate(stage.id)。
 * sidebar:是否出现在侧边栏主链路中（素材库是资源区，不属于创作阶段）
 * workBar: 是否出现在「当前作品」阶段切换器中（只包含成稿之后的阶段）
 */
export interface FlowStage {
  id: RouteId
  /** 作品阶段的短标签 */
  label: string
  /** 侧边栏用的完整标签 */
  sidebarLabel: string
  /** 作品栏用的标签；缺省时复用 label */
  workBarLabel?: string
  group: NavGroupTitle
  /** 作品栏只关心成稿之后的推进阶段 */
  inWorkBar: boolean
}

/** 创作主链路。素材库在侧栏资源区独立显示。 */
export const CREATION_FLOW: readonly FlowStage[] = [
  { id: 'accounts',   label: '账号',   sidebarLabel: '账号定位', group: '创作', inWorkBar: false },
  { id: 'hotspots',   label: '热点',   sidebarLabel: '热点洞察', group: '创作', inWorkBar: false },
  { id: 'topics',     label: '选题',   sidebarLabel: '选题生成', group: '创作', inWorkBar: false },
  { id: 'frameworks', label: '框架',   sidebarLabel: '内容框架', group: '创作', inWorkBar: false },
  { id: 'articles',   label: '文章',   sidebarLabel: '文章创作', workBarLabel: '正文', group: '创作', inWorkBar: true },
  { id: 'reviews',    label: '评审',   sidebarLabel: '内容评审', group: '创作', inWorkBar: true },
  { id: 'visuals',    label: '配图',   sidebarLabel: '智能配图', group: '创作', inWorkBar: true },
  { id: 'layouts',    label: '排版',   sidebarLabel: '文章排版', group: '创作', inWorkBar: true },
  { id: 'publishing', label: '发布',   sidebarLabel: '发布管理', group: '发布', inWorkBar: true }
] as const

/** 侧边栏分组顺序。 */
export const NAV_GROUP_ORDER: readonly NavGroupTitle[] = ['总览', '创作', '发布'] as const

/** 作品栏阶段：只取成稿之后的推进阶段 */
export const WORKBAR_STAGES = CREATION_FLOW.filter((stage) => stage.inWorkBar)

/** 总览（创作台）是入口，不属于创作阶段 */
export const HOME_STAGE = { id: 'home' as RouteId, label: '创作台', sidebarLabel: '创作台', group: '总览' as NavGroupTitle }

/**
 * 资源区：不属于创作链路，但在创作过程中会被反复访问。
 * 放在侧边栏独立分区，避免与创作阶段混在一起造成顺序误读。
 */
export const RESOURCE_ROUTES: readonly RouteId[] = ['materials'] as const

/** 全部可路由的 RouteId（用于路径合法性校验，避免再维护一份手写清单） */
export const ALL_ROUTE_IDS: readonly RouteId[] = [
  HOME_STAGE.id,
  ...CREATION_FLOW.map((stage) => stage.id),
  ...RESOURCE_ROUTES,
  'providers',
  'prompts',
  'data'
] as const

const EXTRA_ROUTE_LABELS = { materials: '素材库', data: '数据与备份', providers: '模型配置', prompts: '提示词' }

export const ROUTE_LABELS = {} as Record<RouteId, string>

ROUTE_LABELS[HOME_STAGE.id] = HOME_STAGE.sidebarLabel
for (const stage of CREATION_FLOW) {
  ROUTE_LABELS[stage.id] = stage.sidebarLabel
}
for (const [id, label] of Object.entries(EXTRA_ROUTE_LABELS)) {
  ROUTE_LABELS[id as RouteId] = label
}

/**
 * 生成侧边栏主链路分组（不含总览与资源区）
 *
 * 「发布」是创作链路的最后一步，语义上属于创作但视觉上需要收尾感，
 * 因此仍单列一组；「准备」已并入「创作」（见 CREATION_FLOW）。
 */
export function buildSidebarGroups(): Array<{ title: NavGroupTitle; items: FlowStage[] }> {
  return NAV_GROUP_ORDER
    .filter((title) => title !== '总览')
    .map((title) => ({
      title,
      items: CREATION_FLOW.filter((stage) => stage.group === title)
    }))
    .filter((group) => group.items.length > 0)
}
