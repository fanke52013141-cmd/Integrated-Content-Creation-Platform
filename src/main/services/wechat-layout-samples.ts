import type { WechatLayoutSampleId } from '../../shared/wechat-layout-samples.js'

/** Locally embedded PNG artwork generated for the tutorial and table fixtures. */
export const WECHAT_LAYOUT_SAMPLE_IMAGES: Partial<Record<WechatLayoutSampleId, string>> = {
  'step-tutorial': 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAUAAAABUCAIAAAB8wnnEAAADIUlEQVR42u3czWsUdwDH4d+apUoVg0oEQz3oUiooaXNSPAhBVBCqWBVLKVKQiGLJwbzgS7BqCIhJsJCKxlwaRD2oCx7aYgINbSQHJVpS9CIeLIJ4STCJbu0lHgI5udtCd8eZ5Xn+gM3sN/OZ324OSY1N5gKQTHNMAAIGBAwIGAQMCBgQMCBgEDAgYEDAIGBAwICAAQGDgAEBAwIGBAzlIV3clxscfZLQIepqMlH+OEMZKnYncHK3jvjiDWWoYkkV679SzlzuF+tXJ3Tu7PDDaJ6ahjJU7E7gpG89e/GlfmoaylCxC7gMto5mcUMZKtbfgYGICRgEDAgYEDAIGBAwIGBAwCBgQMCAgEHA/B9bmk4bwVACfreJqdctnT2f7ah3axZ2/fZvXza2fX7w2J2RPw2VT+7NPw3t3V81t28/1Dp49w8Bl9z+77rWfLwilUo5XgoYezmRHRi62tn6/bFv2y5cNlQ+l2/113yy8mrH8d62ppPdPyY94HT8L7G7taFqUeW5vhtJ+Yh4u/NE9D96fGJq77ZNc1Kp6qol4xNThspnz9a6D+fNDSE8fvosna4QcMlVLapM1lmxpel09LdmZnl1Znl1COGXobsb19UaKp/KBfNDCI1nL/TfuddzqtFHaGLkr+cveq//1LxvjykK62o5eO7ooezAkBO4nP3H82H2/Hkvnwlnvc793dD+w5nD9YsrFxoqn1Pn+1oPfF1RUVG3tvZIV68TmBCHeqenp5s7evbt3PrpqoyhCph8lRsYHgkh3H/0eMVHy5zAvP+bMoRwc2Do95HR8cmpaz//On/e3N62JkO90+Fvdjd3XOy71f9BOn2msV7AEXmQvaTeAnZt3rBr8waPuX9VvXTJlY7jZXNy+AgNAgYEDAgYBAwIGBAwIGAQMCBgQMAgYEDAQNICrqvJhBCyww+TvsXMW5h5O6VgKEPF9AQug8Uj2NpQhiq61NhkrlivNTj6JNHPy1JvbShDxfo7cGS/10TflIYyVExPYCBi/goNAgYEDAgYBAwIGBAwIGAQMCBgQMAgYEDAgIABAYOAAQEDAgYEDGXiLepXL+PmbCXlAAAAAElFTkSuQmCC',
  'charts-analysis': 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAUAAAABUCAIAAAB8wnnEAAAEVklEQVR42u3df0yUdRzA8c+5dBMQjqNyBUxWIx3KpqMIJmxMt2g1By3NjVpzDTZyTOoC8pTsGj9iPoChhaTYNIs1wSCyEsKOBeQVOstlv7bWUsR+3R13B5wt2fnHudPdRfmH457n7v36j4eNe/g+997zfI/vw6Ozuz0CQJvmMQQAAQMgYAAEDBAwAAIGQMAACBgg4FlUKa1VSitjCsyZ2xgChLfevoEP+05MTXu2lGzKyli5ra7R5nCIyD9XrpwfGx/oOkzAgEo5nK5j/ZY3m+rPj12sNDd0Hni9fnuF71s9n3z6+x9/cgkNqJfT5Xqi4JF5Ot3iO253ulz+7V6vt7P34w0Fj3IJDahXSnJSSnKSiJwY+iI3K9O/fcg6mrY01aCP4wwMqN3Y+G+Hj/SUFT/t3/JO1wdPrS8Ig1+NgBHmpj2Xt9UpL71QFh8X69vy7Q8/LYqJXpKUSMCAqnm9XrPS8uT6whXL7vNvfPtId3icfpkDI8wd6//MeuqM0+V6/6PjUQsX7qqpvjB+6S+bfVX68vD4BXW38D9y+FZx7KzczPsG4AwM/JcHHi8OyeuOHm1nDgyAgAEuoYH/FbCieHJq2qy0TDhd+rhYc2V5THQUQ8QZGCrlX1Fcv72iqbVdRN7q6FyVnta+69WVK9IOvtfFEBEw1Ct4RfHIV6cfyssVkfy8nOEvTzFEXEJDvYJXFNsnJhIM8SKSkGCwOyYYIgKOCO7Jqea9Bywj1sGeDhEZPXN276F3F8yfPzMzs6V4U3raUjXvvG9FcVtjLceRS+gIZdxRuyz1Xp3u2pc1zXtqtxrblNqXK8prmveoec8DVhQb9Hqb3SEiNpvdEK/nyBJwRGiortpYeP0e1LhFsU6XW0Scbrfn8t+q3e3gFcWrMzP6B4dEpG9weHVmBkeWS+iI4Js3+pnKS4ufNyUn3nXh4qWGHS+qdreDVxQ/U7TBrLRYhq2+PyNxZAk4Er2272DNVuOa3OyBz0cswydzH7xfnfu5Ln/tuvy1N26JiY5qNJs4ggQc0X7+5de8nCwRWZOT3bC7LST7UNLWEZLX3V9axBuAObC2LUlO/Obc9yJy9rsf7158JwMCzsBaYip/Vnljv4jodFJtLGNAQMAaYOm+dtWaek/KvqY6BgQEHGLNx0+G5HWND2cz+MyBARDwXHFPTr2i7M4rvP4xZm/fQInRVFT6nPX01xxUELCqBSxIDL7ZDSBg9QpYkDjb4zOAsKfJD7ECFiTO9vgMgDOwZgQ/PgMgYG0IfnwGQMDa8K+PzwCYA2tD8M1uHFcQsNr5FyQG3+wGEHAIdFvPheR1H8tazlsBzIEBEDAAAgYIGAABAyBgAAQMEDAAAgZAwAABAyBgAAQMgIABAgZAwAAIGAABAwQMgIABEDBAwAC0QWd3e27Vz6pSWhlQ4ObtrNzMGRjgDAyAOTAAAgZAwAABAyBgAAQMgIABAgZAwAAIGCBgAAQMYE5cBehthq52lvOjAAAAAElFTkSuQmCC'
}

/** Fictional content with deterministic structure. Image placeholder is replaced in local sample preview. */
export const WECHAT_LAYOUT_SAMPLE_MARKDOWN: Record<WechatLayoutSampleId, string> = {
  'short-explainer': `# 为什么 AI 回答得流畅，也可能答错？

::: lead 语言流畅只代表表达自然，可靠结论还需要能核对的来源。
:::

## 先区分两件事

模型可以用**自然的语言**解释一个概念，但答案里的数字、日期和引用仍需要核对。遇到你打算转述的细节，先保留判断，再回到原始材料。

> 这是一条为排版测试编写的引用示例，用于检查浅底引文在保存稿件后是否还清楚易读。

### 用一个日常例子理解

旅行攻略写得很顺，也可能给错车站的末班车时间。表述完整和信息准确，是两项独立的检查。

::: key 把需要核对的事实与正文里的解释分开写，读者更容易找到证据。
:::

---

今天可以先检查一个数字、一条日期和一个引用。`,

  'step-tutorial': `# 用三个步骤整理一份会议纪要

先备份原始记录，然后逐段整理事项、负责人和截止日期。

## 01 读取原始记录

1. 复制一份作为工作副本。
2. 给原始记录标注日期。
   - 口头待确认的内容标为「待确认」。
   - 原始文件单独保存。

## 02 抽取行动项

行内命令 \`npm run check\` 用于验证等宽样式。

\`\`\`js
const actions = ["核对负责人", "确认截止日期"];
for (const action of actions) {
  console.log(action);
}
\`\`\`

![示意图：行动项的确认流程](https://sample.invalid/layout-preview.png)

### 用清单复核

- 名称可以对应到实际负责人。
- 时间写清具体日期。
- 暂未确认的事项保留原样。

## 03 生成可交付版本

::: ok 未确认项独立标出，保留证据和原始记录的对应关系。
:::`,

  'charts-analysis': `# 社区阅读活动的四周复盘

以下数据是排版验收用的虚构样本，横向比较仅用于检查长文、数据表与图注表现。

## 先看整体数据

![图 1：四周参与人数的趋势示意](https://sample.invalid/layout-preview.png)

| 指标 | 第一周 | 第二周 | 第三周 | 第四周 | 累计或变化 |
| --- | ---: | ---: | ---: | ---: | --- |
| 参与人数 | 12 | 18 | 20 | 27 | 增加 15 人 |
| 已读书目 | 4 | 6 | 7 | 9 | 累计 26 本 |
| 点评条数 | 5 | 7 | 11 | 13 | 累计 36 条 |

### 波动与解释

人数和点评在样本期内都增加。由于这里只记录四周，无法判断趋势能否持续。

> 读表先看单位，再确认比较的是同一口径。这一条是排版测试用的引用。

## 把观察转成下周安排

1. 用同一口径记录参与人数。
2. 区分按周累计和每周新增。
3. 预留一次复核时间。

::: key 一旦增加指标，应在图注或正文说明单位，避免把不同类型的值相加。
:::

---

参考链接演示：[示例资料](https://example.com/reading-review)。`
}
