# 微信兼容样稿与复验步骤

这三份样稿使用虚构内容和本地 PNG 预览资源。可以在「账号定位 → 公众号版式 → 预览内容」或「文章排版 → 预览完整组件样稿 → 兼容样稿」切换。样稿只用于本地预览，公众号复验时先把它做成独立测试文章。

| 样稿 | 核查内容 | 失败信号 |
| --- | --- | --- |
| 短科普 | 导语、二三级标题、引用、重点卡和分隔线 | 标题丢失、引文退回普通正文、标签与正文重叠、段落顺序变化 |
| 实操教程 | 有序列表和嵌套列表、行内与多行代码、流程图、图注及结论 | 编号重复或丢失、嵌套错级、代码缩进明显变化、图片或图注丢失 |
| 图表长文 | 趋势图、6 列含数字的表格、引用、列表及参考链接 | 图片丢失、表格嵌套、数据换列、末列不可访问、参考链接丢失 |

## 本地检查

1. 选一套模板分别打开三种样稿。在 320、375、430 像素下检查断行、间距、引文和表格。暗色预览仅供比对。
2. 保存测试排版稿后打开「公众号兼容检查」。逐条读格式和 375 像素渲染结果。未处理的图片、正文损失和不可读的代码或表格是阻断项。
3. 在仓库根目录运行 `node node_modules/vitest/vitest.mjs run tests/wechat-layout-samples.test.ts`，检查三份样稿的渲染、结构和嵌入图片。

## 准备真实公众号测试稿

在仓库根目录的 PowerShell 使用 Node.js 24 将固定输入导出到 `artifacts/wechat-layout-fixtures/`。命令只生成本地文件。

```powershell
@'
import { mkdirSync, writeFileSync } from 'node:fs'
import { WECHAT_LAYOUT_SAMPLE_MARKDOWN, WECHAT_LAYOUT_SAMPLE_IMAGES } from './src/main/services/wechat-layout-samples.ts'
const folder = 'artifacts/wechat-layout-fixtures'
mkdirSync(folder, { recursive: true })
for (const [id, markdown] of Object.entries(WECHAT_LAYOUT_SAMPLE_MARKDOWN)) {
  const image = WECHAT_LAYOUT_SAMPLE_IMAGES[id]
  if (image) writeFileSync(`${folder}/${id}.png`, Buffer.from(image.split(',')[1], 'base64'))
  const body = image ? markdown.replace('https://sample.invalid/layout-preview.png', `${id}.png`) : markdown
  writeFileSync(`${folder}/${id}.md`, body)
}
'@ | node --input-type=module
```

为每个样稿在心流创建一篇隔离测试文章。教程与长文先导入对应 PNG，再用文章工具插入已登记的本地素材，替换 Markdown 中的同名相对路径，并保留图注。正常生成、保存排版稿并记下模板版本。预览中使用的内嵌 PNG 只用于本地显示，测试草稿 API 使用通过心流上传后的正文图。标题与封面字段单独核对。

## 分渠道验证

| 渠道 | 操作 | 留下的证据 |
| --- | --- | --- |
| 富文本复制 | 复制带格式图文，在测试号新建草稿中粘贴。保存、关闭、重新打开，再进手机预览 | 分别记录「刚粘贴」「保存重开」「手机预览」的截图及账号编辑器情况 |
| 草稿 API | 在心流发布管理为测试稿选择封面并推送到具有测试权限的公众号草稿箱。到后台重开草稿并检查手机效果 | 保存草稿标识、模板和文章版本、编辑器重开的截图。若维护环境有草稿读取权限，可额外读回正文对照结构 |

验收记录需要注明日期、目标公众号、入口、系统、微信版本和模板版本。在 iOS、Android 微信检查正文是否完整，以及标题、图片、图注、代码和表格是否仍可读。某个装饰发生变化时，把差异定位到组件并记录可接受的降级；同类数据变化、缺图或正文缺失应先修复再验收。流程只需测试草稿，正式发表另行操作。

[官方新增草稿接口](https://developers.weixin.qq.com/doc/service/api/draftbox/draftmanage/api_draft_add.html) · [官方正文图片接口](https://developers.weixin.qq.com/doc/service/api/material/permanent/api_uploadimage.html) · [官方读取草稿接口](https://developers.weixin.qq.com/doc/service/api/draftbox/draftmanage/api_getdraft.html)
