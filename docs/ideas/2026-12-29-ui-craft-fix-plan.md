# 脉搏 UI 工艺修复计划（仅视觉与动效，不改业务逻辑）

> 生成：2026-12-29 · 范围：`package/app/www/`（`index.html` 1771 行 / `maibo.css` 3727 行 / `maibo.js` 17487 行）
> 判定依据：`docs/ideas/2026-12-29-ui-craft-baseline.md`（下称「基线」，编号 B/C/R/N/T/S/M/O/F/A）
> 性质：**只规划，不改代码**。所有建议只动样式与动效参数，不改 API 调用、事件委托、状态机、权限判定、轮询与缓存、路由与本地存储契约。**触碰 JS / ARIA / 布局状态的条目单独标注授权级别**（见 §3.2）。
> 方法：4 个只读子 Agent 分域盘点（按钮与状态 / 圆角与结构 / 配色与排版 / 动效与空间）+ 主会话逐条复核（脚本统计、几何验算、对比度验算、源码抽查）+ **1 个独立复核子 Agent 逐条复验**。
> 复核结论：独立复核判定初版 **FAIL**（统计口径失真、6 条建议会破坏现有行为、8 条越界、20 条漏报）。本版已按复核意见修订：更正 9 处数字、重写 §1 / #06 / #28 / §5、新增 #48–#51、把越界项拆出授权边界、补齐断言锁定清单。第二轮定点复验又查出 4 项表述错误并已修正（见 §6.2）；**修正后未再复验**。
> 行号约定：指向 `maibo.css` / `maibo.js` 在 HEAD `da2a084` 时**相关声明所在行**（如 `transition` / `border-radius` / `padding` 行）。

## 0. 结论摘要

1. **外部报告三条点名问题，核对结果一真两不成立**
   - 同心圆角 `div.relative.box-border` 外 16px → 目标 24px：**该选择器与该精确组合在脉搏源码中不存在（0 处）**，脉搏前端没有 Tailwind 类名。但**同类问题成立且是系统性的**：一级容器 24px + 内边距 12–22px 内嵌 10–20px 内件，转角缝隙比直边宽 0.8–5.4px（量化表见 §1，24 行）。
   - 价格/统计数字 `tabular-nums` 缺失：**不成立**。`maibo.css:199` 全局开启并继承，另有 79 处显式声明，全仓 0 处覆盖或关闭。唯一缺口是 Canvas 导出的分享图 / 体检图（Canvas 2D 不支持该属性）。
   - 90-8-2 配色（`#FFFFFF`/`#050608` 中性画布、结构文字与极细描边、≤2% 冷冰蓝强调色）：**部分成立**。1px 细线与墨色层级基本合规，深色底 `#07080B` 接近 `#050608`；但中性底是 `#EFEFF4` 且叠三层彩色径向光晕，强调色远超 2%（约 11 个色相族）。
2. **两条禁令达标，但有一处需要改措辞**：全站**没有 linear 过渡**（唯一 `linear` 是飞书授权 spinner 的旋转动画，属合理用法）；**没有霓虹与发光**（无 `text-shadow`、无 `drop-shadow`、无 `conic-gradient`、无高饱和紫粉渐变）。但 `.dhero-card`（`1965`）有一条按分类色 9% 的浅色渐变，内存 / 系统分类下为紫 / 靛——不是霓虹，但属「渐变铺面」，已计入 #24。
3. **按压覆盖远未到位**：统一规则（`212–216`）只覆盖 23 个类；另有 **27 个基类直接可点、11 个只在限定形态可点、4 个 `<summary>` 元素**完全没有按压反馈。更关键的是统一规则用 `:where()` 把特异性压到 (0,1,0)，**已有 4 处会被后续规则覆盖**（`.bas-tl-mark` 基础位移、`button.statcard:hover` 上浮、`.pg-caret` / `.bnet-caret` 展开态旋转）——即使把类名加进列表也按不动（#06）。
4. **最影响「生产级手感」的三类**：弹层进出场节奏（240ms 同速、0.98 缩放、遮罩硬切、命令面板提前 20ms 被隐藏）、按压瞬切（多数按钮无 transform 过渡）、禁用态不可辨（告警处置按钮无 `:disabled`，且禁用按钮仍会响应悬停）。
5. **风险提示（已按实测更正）**：`tests/*.py` 共 **568 处 `in css` / `in CSS` 文本比较，分布在 12 个文件**；14 个测试文件运行时共 **2163 项 check，当前全部 PASS**（`test_review_round.py` 未运行）。其中 `test_production_round.py:2529–2532` 精确锁定了 `--dur-1..4` / `--dur-grow` / `--ease-*` / `--press` / `--press-icon` 的字面值，`2538–2539` 还要求 CSS 里**必须存在** width 过渡——改 token、删 width 过渡都会直接红。逐条锁定清单见 §5.2。
6. **越界项**：7 条建议会触碰 JS / ARIA / 布局状态（#09、#11、#12、#19、#41 的抽屉部分、#45 的焦点部分、#46 的 smooth 部分），已从「可执行」降级为「需授权」，见 §3.2。

## 1. 量化证据：同心圆角偏离

判据：`外圆角 = 内圆角 + 内边距`。转角缝隙与直边缝隙之差 **Δ = (√2−1) × (内边距 + 内圆角 − 外圆角) ≈ 0.414 × (p + r − R)**；Δ=0 即同心，正值表示转角比直边更空（内件太圆），负值表示内件太方。

**p 的口径（复核后更正）**：容器四边内边距不等时，**顶角用 `padding-top`、侧角用 `padding-left/right`**，两个 Δ 不同。下表 24 行里有 12 行四边不等，已分列给出；「目标内 r」= 外 R − p（侧 / 顶）。

| 结构 | 外 R | 内 r | 目标内 r（侧/顶） | p（侧/顶） | Δ 侧 | Δ 顶 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 抽屉 `.drawer` → 主卡 `.dhero-card` | 24 | 18 | 8 / 8 | 16 / 16 | +4.14 | +4.14 |
| 抽屉 → 指标卡 `.dtile` / `.dchart` | 24 | 16 | 8 / 8 | 16 / 16 | +3.31 | +3.31 |
| 抽屉 → 小卡 `.dmini-card` | 24 | 14 | 8 / 8 | 16 / 16 | +2.49 | +2.49 |
| 主面板 `.panel` → 列表行 `.row` / `.nowcard` | 24 | 16 | 8 / 8 | 16 / 16 | +3.31 | +3.31 |
| 体检弹框 → 预览框 `.hm-stage` | 24 | 16 | 6 / 8 | 18 / 16 | +4.14 | +3.31 |
| 预览框 → 画布 `#healthCanvas` | 16 | 12 | 8 / 8 | 8 / 8 | +1.66 | +1.66 |
| 存储双卡 `.dcard` → KPI `.st-kpi` | 24 | 14 | 4 / 6 | 20 / 18 | +4.14 | +3.31 |
| 设置主区 → 分区卡 `.rulecard` / `.ncard` | 24 | 14 | 2 / 10 | 22 / 14 | **+4.97** | +1.66 |
| 规则卡 → 输入框 `.rinput` | 14 | 9 | 2 / 3 | 12 / 11 | +2.90 | +2.49 |
| 规则卡 → 分段 `.rseg` | 14 | 10 | 2 / 3 | 12 / 11 | +3.31 | +2.90 |
| 结论弹框 → 条目 `.ans-item` | 24 | 13 | 6 / 8 | 18 / 16 | +2.90 | +2.07 |
| 网卡卡 `.netcard` → 速率子卡 `.nc-rates > span` | 18 | 12 | 5 / 6 | 13 / 12 | +2.90 | +2.49 |
| 存储池卡 → 阵列块 `.pool-array` | 22 | 12 | 10 / 10 | 12 / 12 | +0.83 | +0.83 |
| 阵列块 → 成员盘 `.membtn` | 12 | 10 | 1 / 2 | 11 / 10 | +3.73 | +3.31 |
| 分享弹框 → 预览框 `.sh-stage` | 24 | 16 | 6 / 8 | 18 / 16 | +4.14 | +3.31 |
| 分享预览框 → 画布 `#shareCanvas` | 16 | 12 | 6 / 6 | 10 / 10 | +2.49 | +2.49 |
| 表格卡 → 悬浮行 `.trow[data-entity]` | 24 | 12 | 8 / 10 | 16 / 14 | +1.66 | +0.83 |
| 告警表行 → 图标 `.tname > span.tavatar` | 12 | 8 | 4 / 3 | 8 / 9 | +1.66 | +2.07 |
| 移动更多面板 → 页签 `.more-item` | 22 | 16 | 8 / 10 | 14 / 12 | +3.31 | +2.49 |
| 移动结论弹框 → `.answer`（父子同值） | 20 | 20 | 7 / 7 | 13 / 13 | **+5.38** | **+5.38** |
| 移动体检弹框 → `.hm-stage` | 20 | 16 | 7 / 7 | 13 / 13 | +3.73 | +3.73 |
| 命令面板 → 结果项 `.pitem` | 22 | 12 | 14 / 14 | 8 / 8 | −0.83 | −0.83 |
| 移动底栏 → 页签 `.mtab` | 26 | 18 | 20 / 20 | 6 / 6 | −0.83 | −0.83 |
| 概览卡 `.card` → 图标容器 `.chip`（**合规先例**） | 24 | 8 | 8 / 8 | 16 / 16 | **0.00** | 0.00 |

读表要点：
- 最大偏离 **+5.38px**（移动端 `.conclmodal` → `.answer` 父子同值 20px）；次大 +4.97px（设置主区侧角）。
- 目标内 r 落到 1–3px 的三处（`.membtn`、`.rinput`、`.rseg`）建议**取消子件圆角或收进无圆角容器**，不新造 2px 档。
- 负值两处（`.pitem` / `.mtab`）是内件太方，方向相反，改的时候不要一起套公式。

## 2. 修复项清单

优先级：**P0** = 可感知的状态 / 反馈错误；**P1** = 工艺主项；**P2** = 一致性与收敛；**P3** = 补齐与打磨。
标注「测试锁定」的条目改样式必须同步改断言（清单见 §5.2）；标注「需授权 / 需确认」的条目不在本轮直接可执行范围（分类见 §3.2）。

### 2.1 圆角（R）

**#01 · 同心圆角系统性偏离（内件过圆）· P1**
- 位置：`.drawer` `1934` → `.dhero-card` `1963` / `.dtile` `1955` / `.dmini-card` `1995` / `.dchart` `2018`；`.panel` `652` → `.row` `668` / `.nowcard` `691`；`.alertmodal/.dialog` `2503` → `.am-head .chip` `2516`；`.conclmodal` `2937` → `.ans-item` `2900`；`.healthmodal` `3573` → `.hm-stage` `3585` → `#healthCanvas` `3586`；`.sharemodal` `2979` → `.sh-stage` `2992` → `#shareCanvas` `2995`；`.dcard` `931` → `.st-kpi` `2152`；`.netcard` `1287` → `.nc-rates > span` `1312`；`.poolcard` `2168` → `.pool-array` `2205` → `.membtn` `2223`；`.tablecard` `1793` → `.trow[data-entity]` `1800` → `.tname > span.tavatar` `1848`；`.settings` `1876` → `.settings-main` `1894` → `.rulecard` `2365` → `.rinput` `2378` / `.rseg` `2384`；`.moresheet` `3009` → `.more-item` `3019`；移动 `.conclmodal` `3659` → `.answer` `3176`；移动 `.healthmodal` `3660`。
- 判定依据：基线 R-01，[vi-concentric-radius-system](https://dinggao.design/spec/vi-concentric-radius-system) + UI_UX_SPEC §9；量化见 §1（24 行）。
- 影响范围：全站 10 页 + 8 类抽屉 + 8 类弹层。
- 建议修改：建立圆角档位表，按 `内圆角 = 外圆角 − 内边距` 逐容器反推；一级容器维持 24px（移动 20px），内件统一收到 8px 档；深嵌套（目标 1–3px）取消子件圆角或收进无圆角容器。**方向需拍板**（§4-1）。
- **JS 耦合（复核新增）**：`maibo.js:13657` 用 `pad = drv-row ? 4 : 6`、`13665` 把导览高亮环圆角硬编码为 `'16px'` / `'18px'`；改 `.drv-row`（现 14px）或卡片圆角后导览环会错位，必须同步这两行。
- **测试锁定**：`test_production_round.py:2345`（`.drv-row` 整串含 `border-radius: 14px`）、`2346`、1170（`.al-rules .rule-ico` r9）、1820（`.brand` r12）。
- 验证要点：按 §1 公式逐容器复算 Δ=0（顶角 / 侧角分别算）；截图比对四角与直边缝隙等宽；移动端（≤760px）单独复算；导览环仍贴合目标。

**#02 · 移动端结论弹框父子同值 20px · P1**
- 位置：`maibo.css:3659` `.conclmodal`（移动 20px / padding 13px）→ `3176` `.answer`（20px / padding 13px）；同批还有 `3660` 移动 `.healthmodal`（20px / 13px）→ `.hm-stage`（16px），Δ=+3.73。
- 判定依据：基线 R-01「有内边距隔开时禁止父子同值」。
- 影响范围：概览「系统结论」弹框、体检弹框的移动端。
- 建议修改：移动端 `.answer` 去壳或降到 7px 档。
- 验证要点：≤760px 打开系统结论与体检，四角缝隙等宽。

**#03 · 圆角无 token、35 种字面写法 · P2**
- 位置：token 区 `1–184` 无任何圆角变量；全站 `border-radius` **35 种字面写法**（含 `inherit` ×2 与 `6px !important` ×1；去掉这两类后 33 种纯数值）。高频值：`999px` 69 / `50%` 44 / `14px` 27 / `12px` 23 / `10px` 17 / `8px` 16 / `16px` 16 / `20px` 15 / `9px` 12 / `11px` 12 / `6px` 11 / `24px` 11；`1784` `.scchip` 用 `!important`。
- 判定依据：基线 R-02。
- 影响范围：全站。
- 建议修改：在 token 区新增按层级命名的圆角 token（`--r-0/--r-1/--r-2/--r-pill`），逐条替换写死值；`.scchip` 的 `!important` 单独清理。
- 验证要点：全站 `border-radius` 字面量收敛到 token；回归断言同步。

**#04 · 图标容器（chip / tavatar）半径未按父级反推 · P3**
- 位置：`532` `.chip`（24×24 / r8）、`674` `.row .chip`（r10）、`695` `.nc-head .chip`（r7）、`1848` `.t-alert .tname > span.tavatar`（24px / r8）、`1944` / `2516`（r11）、`2945` / `2987` / `3581`。
- 判定依据：基线 R-01。
- 影响范围：列表行、此刻卡、抽屉头、五类弹框标题、移动统计卡。
- 建议修改：chip 半径改为 `父容器半径 − 父内边距`，不再固定 7 / 10 / 11 / 12px。
- 验证要点：图标容器四角与父容器同心。

### 2.2 按钮与交互（B）

**#05 · 按压反馈无过渡，按下是瞬切 · P0**
- 位置：统一按压规则 `212–216`；`.btn` `2527–2531`（transition 只含 background / color）、`.dbtn` `2043–2048`（同）、`.sbtn` `1913`（**完全无 transition**）、`.tool` `405–413`（含 transform，但用 `--ease-standard` 而非弹簧）。
- 判定依据：基线 B-01（[motion-tactile-press-detent](https://dinggao.design/spec/motion-tactile-press-detent)）：80ms 下压 / 180ms 弹簧回弹；B-02。
- 影响范围：全站按钮、列表行、分段、开关。
- 建议修改：给按压类补 `transition: transform 180ms var(--ease-spring)`，并在统一 `:active` 规则上加 `transition-duration: 80ms`（按下快、松手慢）；`prefers-reduced-motion` 下取消缩放本身（现在 `2846–2859` 只把时长降到 .01ms，缩放仍在）。
- **测试锁定**：`test_production_round.py:2529–2532`（`--dur-*` / `--ease-*` / `--press` / `--press-icon` 字面值）、`2535–2537`（禁裸 `ease`、禁 `transition: all`）、`2545–2547`（`transform: scale(var(--press))` / `scale(var(--press-icon))` 字符串）。
- 验证要点：浏览器录屏按下 80ms 内到 0.97、松手 180ms 回弹；连续快点不闪断；reduced-motion 下无缩放。

**#06 · 按压覆盖缺口 + 统一规则被覆盖（复核后重写）· P1**
- 位置与分类（脚本按 `cursor: pointer` 统计后人工分类，剔除选择器里的非可点 token）：
  - **A 类 · 基类直接可点（27 个）**：`.af-call .am-close .ans-item .ans-item-act .bas-more .bas-tl-mark .bnet-caret .cat-row .chev .dcap-seg .drv-row .more-item .mtab .net-busiest-link .notif-close .notif-open .pg-row .pick-reset .pick-trigger .pitem .pl-row .rc-revert .sh-opt .snav .tmore .topo-disk .tour-skip`（`.pg-row` 例外：`.is-static` 不可点）。
  - **B 类 · 只在限定形态可点（11 个）**：`button.ans-recent-row`、`button.bas-ev`、`button.cat-find`、`button.dcap-row`、`button.membtn`、`button.pg-caret`、`button.statcard`、`.gh-cell[data-date]`、`.hm-item.is-link`、`.nl-row[data-entity]` / `.nl-row[data-memcat]`、`.ts-row[data-entity]`。
  - **C 类 · `<summary>` 元素（4 个）**：`.raidbox > summary`、`.capbox > summary`（`2289`）、`.coredeets summary`（`3197`）、`.nadv > summary`（`3280`）。
  - **统一规则被覆盖的 4 处（即使加进 `:where()` 列表也按不动）**：
    1. `.bas-tl-mark`（`3444`）：基础规则 `transform: translate(-50%,-50%)` 特异性 (0,1,0) 且行号更后，压过 `:where(...):active` 的 (0,1,0)。
    2. `button.statcard:hover`（`1778`）：`transform: translateY(-1px)` 特异性 (0,2,1)（`button` 类型选择器 + `.statcard` + `:hover`），悬停时压过按压。
    3. `.pgroup-item.is-open .pg-caret`（`3233`）：`transform: rotate(90deg)` 特异性 (0,3,0)。
    4. `.bnet-row.is-open .bnet-caret`（`3058`）：同上。
- 判定依据：基线 B-01；特异性事实（`:where()` 归零，`:active` 只给 (0,1,0)）。
- 影响范围：9 页 + 6 抽屉 + 8 弹层。
- 建议修改（两条路线，**需拍板** §4-10）：
  - **路线 1（推荐，改动最小）**：A 类并入 `:where()`；B 类只在限定选择器上给（`button.dcap-row`、`.hm-item.is-link`、`.nl-row[data-entity]` 等，不动基类，避免给不可点行加缩放）；C 类加 `summary`；4 处冲突单独写组合 transform（`.bas-tl-mark:active { transform: translate(-50%,-50%) scale(var(--press-icon)) }`、`button.statcard:active { transform: translateY(-1px) scale(var(--press)) }`、`.pgroup-item.is-open .pg-caret:active { transform: rotate(90deg) scale(var(--press-icon)) }`、`.bnet-row.is-open .bnet-caret:active { … }`），且新增的 `:active` 规则必须写在对应 `:hover` / `.is-open` 规则之后（特异性相同时按源码顺序决胜）。小图标（≤24px）用 `--press-icon`。
  - **路线 2**：统一规则改用独立 `scale` 属性（`scale: var(--press)`），与 `transform` 复合，4 处冲突自然消失；代价是必须同步改 `test_production_round.py:2545–2547`，并确认目标 WebView 支持（Chromium 104+ / Safari 14.1+）。
- 验证要点：逐页点击抽检；脚本复核「有 `cursor:pointer` 但无按压」归零；4 处冲突项按下有可见缩放；`<summary>` 展开 / 收起仍正常。

**#07 · `.tool` 两套缩放常量冲突（死规则清理）· P3**
- 位置：`217`（`.tool:not(:disabled):active` → `--press-icon`）与 `415`（`.tool:active` → `.96`）。
- 判定依据：基线 B-01；`415` 特异性 (0,2,0) 低于 `217` 的 (0,3,0)，永远不生效。
- **复核更正**：`index.html:110–126` 的 5 个 `.tool` 都没有 `disabled`，`maibo.js` 也没有 `.tool` 相关代码——**不存在「禁用态仍缩放」的可触发场景**，本条只是死规则清理，不是可感知缺陷。
- 影响范围：顶栏工具按钮（含带文字的 `#openPalette`）。
- 建议修改：删除 `415`；带文字的 `.tool` 用 `--press`、`.tool.round` 用 `--press-icon`。
- 验证要点：带文字工具按钮按 0.97、圆形按 0.94。

**#08 · `.dbtn:disabled` 缺失 + 禁用态仍会响应悬停 · P0**
- 位置：`.dbtn`（`2043–2052`）只有 `:hover`；使用处 `maibo.js:14763`（非管理员「查看最近日志」）、`15124–15138`（`ackLock` 生成的 8 个告警处置按钮）。
- 判定依据：基线 B-03；对比 `.btn:disabled`（`2537` opacity .5 / cursor default）、`.sbtn:disabled`（`2362` opacity .45 / cursor not-allowed）。
- **复核新增**：
  - 禁用按钮仍会悬停：`.dbtn:hover`（`2049`）、`.btn:hover`（`2532`）都没加 `:not(:disabled)`；同文件 `1296` 的 `.net-busiest-link:hover:not(:disabled)` 是正确写法。
  - 禁用语义不一致：`cursor` 有 `default`（`2537`、`1297`、`883`）与 `not-allowed`（`2362`、`1917`、`2393`）两套；`883` 的 `.notif-actions .link:disabled` 只换色、不降透明度。
- 影响范围：告警抽屉、容器抽屉、进程 / 服务抽屉、通知面板。
- 建议修改：补 `.dbtn:disabled { opacity: .45–.5; cursor: not-allowed }`；所有 `:hover` 加 `:not(:disabled)`；`cursor` 统一 `not-allowed`；`883` 补透明度。
- 验证要点：非管理员与处置锁定时按钮明显变淡且不可点、悬停无变化。

**#09 · 告警处置无在途保护（**需授权**）· P1**
- 位置：`maibo.js:10734` `setAlertState()` 发 `POST /api/alerts/state` 前不置 `disabled`、无 loading；按钮渲染 `15128–15138`；事件委托 `16570–16580` 已检查 `alertStateEl.disabled` / `alertSnoozeEl.disabled`。
- 判定依据：基线 B-03（异步防连点）；F-04（加载防闪烁）。
- 影响范围：告警抽屉 8 个处置按钮。
- **越界说明**：加在途 `disabled` 会改 `setAlertState` 调用链与按钮状态机，超出「只动样式」。委托侧已认 `disabled`，技术上门当户对，但需另行授权与回归。
- 建议修改（授权后）：点击后置 `disabled` 并换「处理中…」文案，完成或失败后恢复；**不改请求语义与幂等逻辑**。
- 验证要点：连点只发一次请求；失败后可重试；按钮宽度不抖。

**#10 · 重试 / 刷新类按钮无在途态（12 处，**需确认**）· P2**
- 位置：`maibo.js:5138`（`data-proc-retry`）、`8729/8736`（`data-catalog-retry`）、`11411/11420`（`data-health-retry`）、`12985/12992/13256`（`data-notify-log-refresh`）、`13038/13058`（`data-notify-retry`）、`9673` 等 `data-empty-act="retry-*"`。
- 判定依据：基线 B-03。
- 影响范围：CPU / 内存 / 容器 / 服务 / 告警 / 体检 / 通知 / 设置数据页。
- 建议修改：统一在途态（`disabled` + `aria-busy` + 文案），加载延迟 150–200ms 再显示。属「极小 JS」（只写属性与 class，不改请求与事件绑定）。
- 验证要点：点击后立即有反馈；重复点击不重发。

**#11 · `doneMark` 就地反馈未锁宽度（**需授权**）· P1**
- 位置：`maibo.js:1341–1353`（默认 2000ms；直接替换 `innerHTML`，无 `min-width` 锁定）；样式 `maibo.css:3040–3041`。
- 判定依据：基线 F-01（[motion-micro-state-morph](https://dinggao.design/spec/motion-micro-state-morph)）：宽度变化必须为 0，停留 1.6–2.0s（目标 1.8s）。**时长 2000ms 在区间内，不算违规**；真正违规是宽度抖动。
- 影响范围：复制摘要、分享复制、体检、测试发送等全部 `doneMark` 调用方。
- **越界说明**：`doneMark` 是全站共享函数，改它会影响所有调用方的 DOM 写入；纯 CSS 替代不可行（CSS 不知道原宽度）。
- 建议修改（授权后）：在 `doneMark` 内记录并锁定按钮宽度（或给 `.is-done` 固定 `min-width`），切换用 150ms 过渡；时长可取 1800ms。
- 验证要点：复制前后按钮与相邻元素横向位移为 0；停留约 1.8s 后复原。

**#12 · 同一类操作两套反馈口径（**需授权**）· P2**
- 位置：飞书「复制链接」`maibo.js:13109` 成功后走 `showFlash('授权链接已复制')`（`16708`），其余复制走 `doneMark` 原地换勾（`1341`）；此外「告警规则已恢复默认」（`9393`）、「已撤销」（`10830`）、「已全部标为未读」（`12703`）等**同步成功**也走全局 flash；`1447` 的复制摘要是 `doneMark` 不可用时的兜底，可保留。
- 判定依据：基线 F-01：同步操作就地反馈，全局 Toast 只留给后台任务、网络错误与不可逆操作结果。
- 影响范围：设置 → 通知页、告警规则、告警处置、通知中心。
- **越界说明**：改的是用户反馈路径（`copyText` 调用链），需授权。
- 建议修改（授权后）：复制类统一原地 `doneMark`；同步成功（恢复默认 / 标为未读）改就地或降级为行内状态；后台任务（连接状态 `3333/3350/3366`、告警恢复 `10902`）与不可逆操作结果（清空数据 `12661–12688`）保留 flash。
- 验证要点：同步操作点击后视线不必离开操作点；全局提示只在后台 / 错误 / 不可逆场景出现。

**#13 · 三套主操作按钮规格不一 · P1**
- 位置：`.btn`（`2527`，padding 7×13、圆角 10、字重 500、transition 180ms、有 `:disabled`）、`.sbtn`（`1913`，padding 5×10、圆角 9、无字重、**无 transition**、`:disabled` 在 `2362`）、`.dbtn`（`2043`，padding 7×11、圆角 10、无字重、transition 240ms、**无 `:disabled`**）。
- 判定依据：基线 B-02 / B-03；一致性。
- 影响范围：对话框、设置页、抽屉。
- 建议修改：抽一组按钮 token（高度 / 内边距 / 圆角 / 字重 / 过渡 / 禁用态），三套并入同一规格；`.sbtn` 补过渡。
- 验证要点：三类按钮在同屏下尺寸、圆角、字重、禁用态一致；悬停不再瞬切。

**#14 · 关闭按钮四套规格 · P2**
- 位置：`.notif-close`（`884`，28×28 / icon 14）、`.am-close`（`2509`，28×28 / 14）、`.settings-close`（`2352`，30×30 / 14）、`.drawer-close`（`1952`，30×30 / 15）。
- 判定依据：一致性；基线 B-01（`.am-close` / `.notif-close` 无按压反馈）。
- **复核新增**：`.drawer-close` 全库无 `:hover`（其余三个都有）。
- 影响范围：6 处弹层 + 通知面板 + 抽屉。
- 建议修改：收敛为一套（建议 30×30 / icon 15），补 `.drawer-close:hover` 与按压反馈。
- 验证要点：全站关闭按钮同尺寸同图标、都有悬停与按压。

**#15 · 图标尺寸八档、线宽两档 · P2**
- 位置：12 / 13 / 13.5 / 14 / 15 / 16 / 18 / 20px（**8 档**；`1687/3039/2052/331/551/1953/422/224–229/826`）；线宽基础 1.8（`227`），仅 `.seg .ic` 为 1.9（`331`）。
- 判定依据：一致性；基线 T-07（光学对齐）。
- 影响范围：全站。
- 建议修改：收敛为 3–4 档（如 13 / 15 / 18 / 20），线宽统一 1.8（小尺寸可 1.9 但需成规则）。
- 验证要点：同类控件图标尺寸一致。

**#16 · 小按钮圆角 6–14px 混用 · P2**
- 位置：`.bas-more` `3512`(6)、`.link` `659`(8)、`.rc-revert` `2413`(8)、`.sbtn` `1913`(9)、`.btn`/`.dbtn`/`.snav`/`.pick-opt`(10)、`.cat-find` `3376`(11)、`.tmore` `1803`(12)、`.ans-item` `2900`(13)、`.tcat` `1119`(14)。
- 判定依据：基线 R-02（同级同档）。
- 影响范围：全站文字按钮与小控件。
- 建议修改：按控件层级归入 2–3 档（建议 8 / 10 / 12），与 #03 的圆角 token 一起做。
- 验证要点：同级按钮圆角一致。

**#17 · 缺 hover 态（复核后更正）· P2**
- 位置：`.topo-disk`（`3080`）、`.mtab`（`820`）、`.drawer-close`（`1952`）、`.switch`（`1915`）全库无 `:hover`。
- **复核澄清**：`.pitem` 只有 `.sel`（`860`）——命令面板的悬停与键盘选中共用 `.sel`（JS 驱动），不算缺失但无法区分两种来源；`.gh-cell` 用 JS 的 `.is-hot` 表达悬停；`.notif-open` 无 hover 但父级 `.notif-item:hover`（`895`）已覆盖。
- 判定依据：基线 B-03（状态完整）。
- 影响范围：拓扑磁盘、移动底栏、抽屉关闭、设置开关。
- 建议修改：给四个缺口补 hover 背景 / 文字变化；`.pitem` 另加独立 `:hover` 态以便与键盘选中区分。
- 验证要点：桌面端悬停有可点暗示；命令面板悬停与键盘选中可区分。

**#18 · 焦点环缺口 · P2**
- 位置：统一焦点环 `209`（`button`）与 `220–222`（`a/[role=button]/[tabindex]/[data-entity]`）未覆盖 `<summary>`（`.coredeets summary` `3197`、`.raidbox > summary` / `.capbox > summary` `2289`、`.nadv > summary` `3280`）；`.gh-cell:focus-visible { outline: none }`（`1553`）显式移除焦点环，改由脚本 `.gh-ring` 绘制。
- 判定依据：基线 A-02。
- 影响范围：CPU 每核明细、存储阵列 / 容量折叠、通知高级设置、年度日历。
- **测试锁定**：`test_production_round.py:2542` 锁定 `220` 的整串选择器，加 `summary` 必须同步改。
- 建议修改：把 `summary` 纳入统一焦点环；确认 `.gh-ring` 在键盘聚焦时必定显示，否则恢复原生焦点环。
- 验证要点：全键盘 Tab 遍历，每个可聚焦元素都有可见焦点环。

**#19 · 分段控件缺 `role="tab"` / `aria-selected`（**需授权**）· P2**
- 位置：`.seg` 导航（`index.html:97–106`）、趋势 / 范围 / 容器页签 / 设置分段，只用 `.on` 表示选中；`.more-item.is-current` 无 `aria-current`。
- 判定依据：基线 A-03 / A-05。
- **越界说明**：补 `role="tablist/tab"` + `aria-selected` 会改既有 ARIA 语义与读屏行为，与「只补齐、不改语义」冲突。
- 建议修改（授权后）：先确认是否已由外层 ARIA 承载；若无再补。
- 验证要点：读屏器能播报选中项。

**#20 · 触控目标小于 44×44px · P1**
- 位置：`@media (pointer: coarse)` 补丁 `3152–3161`；未覆盖且明显偏小（尺寸为**估算值，未逐条实测**）：`.link`(~25)、`.dbtn`(~33)、`.ni-read`(~22)、`.chev`(23)、`.bnet-caret`(16×16)、`.pg-caret`(18×18，热区 26×28)、`.rc-revert`(~24)、`.tour-skip`(~26)、`.pick-trigger`(26)、`.pick-opt`(~29)、`.pm-cell`(~38)、`.pg-row`(~36)、`.pl-row`(~31)、`.cat-row`(~33)、`.bas-ev`(~30)、`.bas-tl-mark`(12×12)、`.bas-more`(~19)、`.ans-item-act`(~18)、`.rinput`(~29)、`.proc-search`(28/32)、`.coredeets summary`、`.nadv > summary`；`.infoi` 视觉 15px、热区 29px（`352/360`）。
- **复核新增三处**：
  1. 补丁只给 `min-height`、没给 `min-width`：`3154` 的 `.seg, .sbtn, .btn, .af-call, .topo-disk` 只有高度；`.sbtn`（「重试」约 40px 宽）、`.af-call`、`.topo-disk` 触屏仍不足 44×44。
  2. 年度日历格 `.gh-cell`（`1476`，`--gh-min: 9px` / `--gh-gap: 3px` / 正方形）桌面约 19px、移动 9px，间距 3px；容量分段 `.dcap-seg`（`2116`，高 10px，`::after` 上下各扩 6px → 22px）同类。
  3. 全站 0 处 `@media (hover: hover)`（见 #50）。
- 判定依据：基线 A-01（UI_UX_SPEC §8：44×44 且相邻 ≥8px）。
- 影响范围：约 20+ 类控件 + 2 类数据可视化，全站。
- 建议修改：coarse 下统一抬到 44×44（图标类用伪元素扩热区，视觉尺寸不变），并给 `.sbtn` / `.af-call` / `.topo-disk` 补 `min-width`；**日历格与容量段建议豁免 44×44**（371 格 / 10px 段无法满足），改为提供非触控替代（告警表已有列表视图）+ 选中态放大 + 触屏横向滚动，并在规范里写明豁免（**需拍板** §4-9）。
- **测试锁定**：`test_0_2_frontend.py:163`（`@media (pointer: coarse)` + `min-height: 44px`）、`test_production_round.py:1164`（`min-width: calc(var(--gh-weeks, 53) * var(--gh-min)`）。
- 验证要点：触屏模拟下逐控件量命中矩形 ≥44×44；日历 / 容量段走豁免路径且替代路径可达。

**#21 · 相邻可点元素间距小于 8px · P2**
- 位置：`.tools`（≤480px `gap:2px`，`3299`）、`.nav` 换行态 `gap:2px`（`2611/2625/2660`）、`.rseg gap:2px`（`2384`）、`.settings-side`（移动 `gap:4px`，`2789`）、`.notif-actions gap:4px`（`882`）、`.apg-nav gap:4px`（`1613`）、`.dctx-list gap:4px`（`1763`）、`.cat-finds gap:4px`（`3375`）、`.portchips gap:6px`（`1338`）、`.hd-list gap:6px`（`1747`）、`.tour-nav gap:6px`（`2587`）。
- 判定依据：基线 A-01（相邻 ≥8px）。
- 影响范围：移动顶栏、设置侧栏、通知面板、告警筛选、端口芯片、抽屉列表。
- 建议修改：可点元素间距统一 ≥8px；分段控件用内部留白区分而非零间隙。
- 验证要点：移动端相邻可点间距 ≥8px。

### 2.3 色彩（C）

**#22 · 全站 body 三层彩色径向光晕 · P1（需拍板）**
- 位置：`maibo.css:200–204`（三层 `radial-gradient`，820–1100px，alpha .10–.20）+ token `78–80`（浅）/ `174–176`（深）；`.glass` 的 `backdrop-filter: blur(28px) saturate(1.7)`（`232–233`）会放大色偏。
- 判定依据：基线 C-01（[vi-color-restraint-90-8-2](https://dinggao.design/spec/vi-color-restraint-90-8-2)「彻底删掉紫蓝渐变与发光」）+ MOTION_SPEC §1（单光谱冷蓝）。
- 影响范围：全站（1 处规则 × 3 条渐变）。
- 建议修改：删除 body 三条渐变与 `--glow-*`，背景只留 `var(--stage)`；若要保留氛围，只留单色相、极低透明度的单一光晕并写进规范豁免。
- 验证要点：浅 / 深色全站截图无彩色光斑；玻璃卡色偏消失。

**#23 · 年度告警日历整面板红 / 绿多档色块 · P1**
- 位置：`maibo.css:1427–1439`（`--hm-ok` = `--net` 18%；`--hm1..4` = `--red` 22/36/55/78%）、落格 `1476–1484`、图例 `1557–1561`、悬停彩色投影 `1512–1515`；页面 `index.html:1251`。
- 判定依据：基线 C-01（强调色 ≤3%、单一色相、不铺满卡片）。
- 影响范围：告警页日历视图整面板（最多 371 格）。
- **测试锁定**：`test_production_round.py:1163`（`aspect-ratio: 1 / 1; border-radius: 24%;`）、`1164`、`1165–1166`。
- 建议修改：改中性明度阶（4 档灰）承载密度，仅最高档与「今日」用单一强调色；保留图例与非纯色编码（形状 / 描边）。
- 验证要点：面板彩色面积显著下降；密度差异仍可读；不只靠颜色区分。

**#24 · 大面积淡色铺底（约 12 组）· P2**
- 位置：`1196/1198` `.drv-row.is-warn/.is-crit` 整行；`1771–1772` / `1852–1854` 告警表整行；`3125` 服务表整行；`2071–2084` `.st-alert` 整块；`2206/2239/2228–2229` 存储池卡；`2425` `.nrow` 整卡渐变；`1962–1966` `.dhero-card` 整卡按分类上色（含 9% 分类色渐变，内存 / 系统为紫 / 靛）；`600–612` 概览堆叠条三色；`2115–2130` 容量条。
- 判定依据：基线 C-01（彩色只做小面积标识）；C-03 措辞修订后的落点。
- 影响范围：存储 / 传感 / 告警 / 容器服务 / 设置 / 抽屉。
- 建议修改：整行整卡改中性明度差 + 左侧 3px 色条或状态点承载语义；`.dhero-card` / `.nrow` 的整卡渐变改纯底色。
- 验证要点：彩色只出现在条、点、图标、折线；文字仍为墨色。

**#25 · 实心彩色填充与彩色镜头 · P2（部分需拍板）**
- 位置：`.btn.primary/.danger`（`2533/2535`）、`.sbtn.primary`（`2360`）、`.dbtn.primary`（`2050`）、`.switch.on` 实心绿（`1919`）、`.nav .lens` 按页着 15%/27% 分类色（`310–317`）、`.lens-seg.is-wrapped .seg.on`（`341–348`）、`.snav.on`（`1888`）、`.more-item.is-current`（`3025`）。
- 判定依据：基线 C-01（唯一主按钮可用强调色；不得多色相铺面）。
- 影响范围：按钮、开关、导航、分段、设置侧栏。
- 建议修改：主按钮统一一个强调色；危险操作保留红色但只在按钮内；导航激活态改中性浅底 + 墨色文字，图标保留板块色；开关选中态改单色相。
- 验证要点：同屏彩色面积与色相数下降；导航激活态仍清晰。

**#26 · 深色依赖黑色大投影；浅色也有重投影 · P2**
- 位置：深色 `115`（`--glass-shadow` 26–60px 模糊 rgba(0,0,0,.85)）、`122` `--lens-shadow`、`316/347/3418` 镜头、`373` `.infopop`、`3033` `.undo-bar`、`2561` 引导；**浅色（复核新增）** `12` `--glass-shadow`（`0 20px 50px -26px rgba(31,41,55,.30)`）、`19` `--lens-shadow`（`0 6px 16px -7px rgba(31,41,55,.30)`）与 C-05 冲突。
- 判定依据：基线 C-04（[vi-dark-mode-elevation-border](https://dinggao.design/spec/vi-dark-mode-elevation-border)）、C-05。
- 影响范围：深浅两套主题的全部玻璃面板、卡片与浮层。
- 建议修改：深色去掉 50–60px 黑模糊，改 1px `rgba(255,255,255,.08)` 描边 + 表面明度分档（`#0B0C10 → #14151A → #1B1E26`）；浅色把 50px 级投影收到 24–32px 档，或只留 1px 发丝 + 2–4% 明度差。
- 验证要点：深色截图层级靠明度与细边成立，无黑雾；浅色卡片不靠投影浮起。

**#27 · 对比度三处不过线 · P1（部分需拍板）**
- 位置与实测：
  1. `--ink-3` 在裸画布上 **4.65:1**（`4` `--stage:#EFEFF4`、`7` `--ink-3: rgba(60,60,67,.74)`）；ink/stage 14.85:1 ✓、ink-2 5.77:1 ✓；卡内 4.88–4.97:1 ✓；画布改 `#F8F9FB` 后 ink-3 升至 4.88:1 ✓。
  2. **主按钮白字 on `--accent #007AFF` = 4.02:1**（`.btn.primary` `2533`、`.sbtn.primary` `2360`、`.dbtn.primary` `2050`）——低于 4.5:1。
  3. **危险按钮白字 on `--red #FF3B30` = 3.55:1**（`.btn.danger` `2535`）——低于 4.5:1。
- 判定依据：基线 C-01（正文 ≥12:1、辅助 ≥4.8:1）、T-03；按钮文字 12px / 600 属正文级，需 ≥4.5:1。
- 影响范围：全站底色与辅助文字；全部主按钮与危险按钮。
- 建议修改：① 画布改 `#F8F9FB`（同时解决 1）或把 `--ink-3` 提到 .78–.80；② 按钮底色压深一档、**不动 `--accent` / `--red` 本身**（文字与链接仍用原色）：`--accent-btn: #0066CC`（白字 5.57:1）、`--red-btn: #D70015`（白字 5.38:1）；③ 若维持现值需在规范里写明门槛。**②需拍板**（§4-5）。
- 验证要点：全站辅助文字 ≥4.8:1；按钮白字 ≥4.5:1；浅色整体不发灰。

**#28 · 硬编码色值绕过 token（43 行 / 11 组）· P2**
- 位置（复核后按行补全，行号为字面量所在行）：
  - 深色镜头局部覆盖：`316`（`[data-theme="dark"] .nav .lens`）、`347`（`.lens-seg.is-wrapped .seg.on`）、`3418`（`.bas-metrics .rseg-btn.on`）——同一对 `rgba(0,0,0,.55)` + `rgba(255,255,255,.18)`。
  - 浅色导航文字对比度补丁：`337–338`（`#146427` / `#B80012`）。
  - 深色玻璃浮层：`372–373`（`.infopop` 描边与投影）、`393/398/402`（`ip-title` / `ip-row em` / `ip-core span`）、`3207–3209`（移动端 `ip-kv` 系列）。
  - tooltip：`447–448`。
  - 语义白字（可豁免）：`432`（铃铛计数）、`1077`（每核柱）、`1495`（日历今日环）、`2050–2051`（`.dbtn.primary`）、`2360–2361`（`.sbtn.primary`）、`2533–2536`（`.btn.primary` / `.btn.danger`）。
  - 投影：`1347`（`.portbubble`）、`2561`（`.tour-card`）、`2995`（`#shareCanvas`）、`3033`（`.undo-bar`）、`3460`（`.btl-peaklabel`）。
  - 日历面板：`1435–1437`（`--hm-halo: #ffffff` / `--hm-today: #ffffff` / `--hm-glow`）、`1441–1443`（深色 `#24242a` / `#f5f5f7` / `rgba(0,0,0,.42)`）。
  - 深色输入框：`2379`（`rgba(255,255,255,.05)`）。
  - 撤销条链接色：`3037–3038`（`#8EC5FF` / `#B7DAFF`）。
  - 降透明兜底：`3164–3165`（`#EFEFF4` / `#F7F7FA` / `#FFFFFF` / `#16171B` / `#1A1B20` / `#1D1E23` / `#25262C`）。
  - Canvas 白底：`2995`（`#shareCanvas`）、`3586`（`#healthCanvas`）。
- 判定依据：基线 C-01（token 化）。
- 影响范围：顶栏、浮层、tooltip、日历、撤销条、分享 / 体检弹层、降透明模式。
- 建议修改：新增 `--link-on-dark` / `--canvas-paper` / `--scrim-strong` / `--lens-shadow-dark` 等 token 并给深色值；白字 / 黑字这类语义固定值可豁免；**深色局部覆盖与降透明兜底必须 token 化**（现在直接写死，主题切换与系统设置变化时会漂）。
- 验证要点：token 区外只剩语义固定值；深浅主题与降透明模式切换无残留色。

**#29 · 强调色单一色相与分类色板冲突 · 需拍板**
- 位置：`maibo.css:20–66`、`72`（浅）/ `123–168`（深）：分类 9 色 + 方向 2 色 + 端口 7 色 + 传感 10 色 + 语义 3 色 + 10 个 `-ink` 文字变体 ≈ 11 个色相族。
- 判定依据：基线 C-01（≤3% 且单一色相）vs 项目既有口径（`AGENTS.md`：分类色只做图标 / 折线 / 细条 / 圆点等小面积标记，文字统一墨色）。
- 影响范围：全站。
- 建议修改：**不改色板**（分类色是数据语义），只按 #23–#25 收敛彩色面积与铺面；色板本身在规范里显式豁免并写明理由。
- 验证要点：彩色仅出现在小面积标识；同屏彩色面积占比显著下降。

### 2.4 数字与字体排版（N / T）

**#30 · `tabular-nums` 报告项不成立；唯一缺口在 Canvas 导出图 · P3**
- 位置：`maibo.css:199` 全局开启 + **79 处显式**（`font-variant-numeric` 共 80 处，含 199 行本身）；0 处 `normal` / `font:` 简写覆盖 / `font-feature-settings`；`.mono`（`1844`）走等宽字体。缺口：`maibo.js:1584–1693`、`11484–11545` 用 Canvas 绘制分享图 / 体检图数值（Canvas 2D 不支持该属性）。
- 判定依据：基线 N-01。
- 影响范围：分享图、体检图导出。
- 建议修改：如需严格对齐，为 Canvas 数值改用等宽字体或按列自绘；否则在规范里注明导出图例外。
- 验证要点：导出图数值列不抖动。

**#31 · 字重 4 种（要求 2 种）· P2**
- 位置：600（167 处）、500（67 处）、400（8 处）、700（3 处：`356` `.infoi`、`1813` `.tavatar`、`2179` `.raidbadge`）。
- 判定依据：基线 T-02（[vi-typography-scale-hierarchy](https://dinggao.design/spec/vi-typography-scale-hierarchy)）。
- 影响范围：全站。
- 建议修改：`700` 并回 `600`；`500` 视层级并回 `400` 或 `600`（建议保留 `600` + `400`）。
- 验证要点：全站字重只剩 2 种；层级仍清晰。

**#32 · 字号 31 档（含 0.5px 碎档）· P2（回归风险高）**
- 位置：8 / 9 / 9.5 / 10 / 10.5 / 11 / 11.5 / 12 / 12.5 / 13 / 13.5 / 14 / 14.5 / 15 / 15.5 / 16 / 17 / 18 / 19 / 20 / 21 / 22 / 23 / 24 / 26 / 30 / 34 / 36 / 38 / 40 / 46px（31 个 px 值，实测一致）。
- 判定依据：基线 T-01（层级纪律）。
- 影响范围：全站。
- **复核新增**：主读数有被省略号截断的风险——`.st-kpi b`（`2156`，`white-space: nowrap; overflow: hidden; text-overflow: ellipsis`）、`.rside .nowv`（`681`，`width: 7.4em` + 省略号）；调字号前必须先量这两处的实际位数（见 #49）。
- **测试锁定**：`test_0_6_network.py:94`（`.net-hero` 整块）、`98`（`.net-rate .hnum { font-size: 36px; letter-spacing: -.03em; line-height: 1.04; }`）。
- 建议修改：收敛为 6–8 档（建议 10 / 12 / 14 / 16 / 22 / 30 / 46），取消 0.5px 中间档；**必须分批做并逐页回归**，因为表格列宽与截断依赖字号。
- 验证要点：无横向溢出、无截断；全站字号档位收敛。

**#33 · 行高 19 种取值（含 2 处 px）· P3**
- 位置：`body 1.45`（`196`）；实测 19 种：`1.5`(34) / `1.45`(27) / `1.55`(15) / `1.4`(13) / `1.3`(11) / `1.6`(9) / `1.35`(8) / `1.15`(5) / `1.1`(5) / `1.2`(5) / `1.25`(5) / `1`(4) / `1.05`(2) / `1.02`(2) / `1.04`(1) / `1.65`(1) / `16px`(1) / `15px`(1) / `inherit`(1)。
- **复核新增**：`431`（`line-height: 16px`）、`1469`（`15px`）用 px 行高，子元素字号变化时不会跟着缩放，应改无单位。
- 判定依据：基线 T-04。
- 影响范围：全站。
- 建议修改：按字号绑两档行高（小字 1.45 / 正文 1.55，大数字 1.0–1.05）；px 行高改无单位。
- 验证要点：同字号行高一致；子元素字号变化时行高跟随。

**#34 · `text-wrap` 覆盖不全 · P3**
- 位置：已有 `maibo.css:3149–3150`（h1/h2/`.ans-label`/`.fr-t b`/`.sh-title b` balance；p/li/`.meta`/`.sd`/`.ans-item-desc`/`.am-desc` pretty）；未覆盖 `.pool-title h3`（`2175`）、`.fr-sec h3`（`2967`）、`.hm-col h3`（`3605`）、`.cm-title b`（`2947`）、`.hm-title b`（`3583`）、`.hm-concl b`（`3593`）。
- 判定依据：基线 T-05。
- 影响范围：抽屉 / 弹层标题、设置分区标题。
- 建议修改：把上述选择器并入 balance 列表。
- 验证要点：标题无孤字。

**#35 · 标题 / 正文字号比 1.57（要求 ≥2.2）· 需拍板**
- 位置：`body 14px`（`195`）、`.pagetitle h1 22px`（`482`，移动 20px）、`.panel-head h2 15px`（`654`）；大读数 `.hnum 46px`（`965`）= 3.29×。
- 判定依据：基线 T-01。
- 影响范围：页面标题与面板标题。
- 建议修改：仪表盘以主读数为视觉标题，语义标题维持现状并在规范里注明豁免；若要合规则把 `h1` 提到 30–32px。
- 验证要点：首屏 3 秒内能抓住重点。

**#48 · `letter-spacing` 13 种取值无档位（复核新增）· P2**
- 位置：实测 13 种：`-.01em`(12) / `-.02em`(11) / `.01em`(6) / `.02em`(5) / `0`(4) / `.03em`(3) / `-.005em`(3) / `-.03em`(3) / `.04em`(3) / `-.035em`(2) / `-.025em`(1) / `.05em`(1) / `-.015em`(1)。
- 判定依据：基线 T-08（字距成档）、T-01（大标题 −0.03~−0.045em）；初版 T 系列完全未审字距。
- 影响范围：全站标题、读数、标签。
- 建议修改：收敛为 4 档（大读数 / 标题 `-.03em`、小标题 `-.01em`、正文 `0`、全大写小标 `.04em`），删除 `-.005em` / `-.015em` / `-.025em` 碎档。
- **测试锁定**：`test_0_6_network.py:98`（`.net-rate .hnum` 的 `-.03em`）、`test_production_round.py:1819`（`.brand-sub` 的 `.02em`）。
- 验证要点：同类元素字距一致；大读数仍紧凑不散。

**#49 · 读数未锁宽 + 主读数会被省略号截断（复核新增）· P1**
- 位置：`.hnum`（`965`，46px）与 `.net-rate .hnum`（`3695`，36px）只有 `tabular-nums`、**没有 `min-width`**——位数变化（如 9.9 → 10.0 MB/s、99 → 100%）会推移同排的单位与图例；`.st-kpi b`（`2156`）、`.rside .nowv`（`681`，`width: 7.4em`）在位数变多时直接被省略号裁掉主读数。
- 判定依据：基线 N-03（数值变化锁宽，宽度变化为 0）、N-01。
- 影响范围：概览 / CPU / 内存 / 网络 / 存储的所有主读数与 KPI。
- 建议修改：给主读数容器固定 `min-width`（按最大位数 + 单位）或用单格网格叠放；`.st-kpi b` / `.rside .nowv` 放宽到实际最大位数，或改右对齐 + 不裁剪。
- 验证要点：读数在阈值附近跳变时，同排单位 / 图例 / 相邻元素横向位移为 0；无省略号裁掉数字。

### 2.5 网格与空间（S）

**#36 · 无间距 token，取值大量偏离 4px 刻度 · P2**
- 位置（**两种口径都已实测，范围统一为「含长写属性」，勿混用**）：
  - 声明口径（含长写属性）：`padding` 401 条，其中 86% 的声明含至少一个非 4 倍数 px；`gap` 471 条（含 `row-gap` / `column-gap`），65%；`margin` 358 条，71%。
  - 数值口径（按 px 数值个数）：`padding` 738 个 px 值，63.4% 非 4 倍数；`gap` 514 个，60.3%；`margin` 290 个，68.6%。
  - 只看简写属性时（供对照）：`padding` 334 条 / 678 值 / 63.1%；`gap` 459 条 / 503 值 / 60.2%；`margin` 98 条 / 92 值 / 58.7%。
  - 高频零散值 5 / 7 / 9 / 11 / 13 / 14px。
- 判定依据：基线 S-01（[vi-whitespace-breathing-margin](https://dinggao.design/spec/vi-whitespace-breathing-margin)：8/12/16/24/32/48 步长）。
- 影响范围：全站。
- 建议修改：建立 4/8 步进间距 token，逐步替换零散值（先改高频值 14 → 16、10 → 12、6 → 8）。
- 验证要点：取值分布收敛；无横向溢出。

**#37 · 外间距小于内部间距 · P2**
- 位置：`.grid gap 14px`（`505`）< `.card padding 16px`（`527`）；`.statstrip gap 10px`（`1775`）< `.statcard padding 11–12px`（`1776`）；`.fangrid gap 8px`（`1363`）< `.fancard padding 10–12px`（`1367`）；`.nlog gap 6px`（`2486`）< `.nlog-row padding 8–10px`（`2489`）；`.dctx-list gap 4px`（`1763`）< `.dctx-item padding 6–8px`（`1764`）。
- 判定依据：基线 S-02（外留白 ≥ 内部间距的 1.5 倍）。
- 影响范围：卡片网格、统计条、风扇卡、通知日志、抽屉列表。
- 建议修改：外层 gap 至少不小于卡内边距，理想 1.5 倍。
- 验证要点：分组关系清晰，不显拥挤。

### 2.6 动效与弹层（M / O）

**#38 · 弹层进场参数偏离，且出场与进场同速 · P0**
- 位置：`.alertmodal/.dialog`（`2502–2505`）、`.conclmodal`（`2936–2939`）、`.firstrun`（`2951–2954`）、`.sharemodal`（`2978–2981`）、`.healthmodal`（`3572–3575`）均为 `translateY(8px) scale(.98)` + 240ms；`.notif`（`867–872`）`translateY(-6px) scale(.98)` 240ms；`.palette`（`836–841`）、`.settings`（`1874–1878`）`scale(.96)+6px` 240ms；`.moresheet`（`3008–3011`）仅 `translateY(10px)` 240ms；`.drawer-col`（`1926–1928`）width 320ms。
- 判定依据：基线 O-01（[motion-modal-depth-scale](https://dinggao.design/spec/motion-modal-depth-scale)）：`scale(0.96)` + 6px Y、220ms 入、**150ms 出**（关闭必须比打开快）。
- 影响范围：10 个弹层 / 浮层 + 抽屉 + 引导层。
- **测试锁定**：`test_production_round.py:2529–2532`（`--dur-3: 240ms` / `--dur-4: 320ms` 字面值）——改时长必须同步改断言。
- 建议修改：统一 `scale(.96)` + 6px Y、220ms 入；出场单独 150ms（用 `.on` 移除时的独立时长）；`.moresheet` 补缩放。
- 验证要点：录屏确认入场 220ms / 出场 150ms；关闭明显比打开利落。

**#39 · 遮罩无过渡或过渡永不触发 · P1**
- 位置：`.modal-scrim`（`2501`）、`.more-scrim`（`3007`）有 `background: var(--scrim)` 但**没有 opacity 过渡**，打开即硬切；`.palette-scrim`（`835`）、`.settings-scrim`（`1873`）写了 `transition: opacity`，但遮罩本身没有初始 / `.on` 透明度状态，**过渡永远不触发**。`.notif-scrim`（`866`）是 `background: transparent`，本就无遮罩，不算缺陷。
- 判定依据：基线 O-02（遮罩只做纯透明度淡入淡出 180ms ease-out，绝不加弹性）。
- 影响范围：除通知面板外的全部弹层。
- 建议修改：给所有实色遮罩补 `opacity: 0 → 1` 状态与 180ms ease-out 过渡，与面板同步；`.palette-scrim` / `.settings-scrim` 补上缺失的状态类。
- 验证要点：遮罩与面板同起同落，无硬切、无回弹。

**#40 · JS 隐藏延时与 CSS 时长不一致（**需确认**）· P1**
- 位置：`maibo.js:15812`（`.palette` 220ms 隐藏，早于 CSS 240ms 过渡 → 面板被提前 20ms 截断）；其余关闭延时 220 / 240 / 260 / 280 / 300 / 420ms（`12516`、`11370/13761`、`1990/11017/11336/13862/13930`、`11268/15881`、`15526`）。
- 判定依据：基线 O-01；实现一致性。
- 影响范围：全部弹层与抽屉。
- 建议修改：把关闭延时与新的 150ms 出场时长对齐（统一常量），避免 `hidden` 早于过渡结束。属「极小 JS」（只改常量，不改时序逻辑）。
- 验证要点：关闭过程无截断闪烁。

**#41 · 过渡动画使用触发布局的属性（19 条 / 17 个选择器）· P2**
- 位置（复核后补全）：`.lens`（`307`，width）、`.infopop`（`376`，left/top）、`.tb-range`（`633`，left/width）、`.tb-cur`（`640`，left）、`.coreplot i`（`1071`，height）、`.fanbar i`（`1377`，width）、`.al-tbar i`（`1396`，height）、`.tbar i u`（`1832`，width）、`.drawer-col`（`1928`，width）、`.dh-bar i`（`1978`，width）、**`.st-alert-bar i`（`2100`，width）**、`.dcap-seg i`（`2128`，width）、`.capbar i`（`2194`，width）、**`.pa-prog i`（`2214`，width）**、`.ar-bar i`（`2344`，width）、`.tour-dot`（`2585`，width）、`.skip-link`（`3144`，top）。
- 判定依据：基线 M-01（只动 transform / opacity）。
- 影响范围：导航指示器、浮层定位、数据条、抽屉、引导点、跳过链接。
- **越界（抽屉部分需授权）**：`maibo.js:17169–17171` 监听 `transitionend` 且 `propertyName === 'width'` 才调用 `refreshLayoutAfterPush()`；把 `.drawer-col` 的 width 过渡改成 transform 会直接丢掉推挤后的布局重算。抽屉这一条**不在本轮可执行范围**。
- **测试锁定（反向锁定）**：`test_production_round.py:2538–2539` 要求 CSS 里**必须存在** width 过渡且含 `--dur-grow`——把 width 过渡全部改掉会让这条断言红，要么保留至少一条，要么同步改断言。
- 建议修改：条 / 滑块改 `transform: scaleX()` + `transform-origin`；浮层定位改 transform 平移；`skip-link` 改 transform；抽屉保持现状（另议）。
- 验证要点：Chrome Performance 面板确认过渡期间无 Layout / Paint 触发；抽屉推挤后布局仍正确重算。

**#42 · 微交互超过 260ms · P2**
- 位置：`.card:hover`（`528/530`，320ms + `translateY(-2px)`）、`.lens`（`307`，320ms 弹簧）、`.chart .bar`（`576`，320ms）、`.al-tbar i`（`1396`，320ms）、`.drawer-col`（`1928`，320ms）；数据条 700ms 属数据可视化可豁免。
- 判定依据：基线 B-02（分段 / 开关 ≤260ms）。
- 影响范围：概览卡片、导航指示器、趋势图、抽屉。
- **测试锁定**：`test_production_round.py:1354` / `1695`（`.lens` 的 `transition: transform var(--dur-4) var(--ease-spring), width var(--dur-4) var(--ease-spring);` 整串）。
- 建议修改：hover 位移与分段指示器压到 ≤260ms；`.card:hover` 上浮是否保留需拍板（属装饰性位移，见 #47）。
- 验证要点：连续切换跟手不拖沓。

**#43 · 错峰步进与总时长超限 · P2**
- 位置：`.coreplot i`（`1071–1072`，步进 `calc(var(--i)*14ms)`，最多 210ms 延迟 + 700ms 过渡 = 910ms）；概览微图 `maibo.js:2465/2472`（步进 5ms × 40 根 = 195ms + 320ms = 515ms）。
- 判定依据：基线 M-03（[motion-stagger-choreography](https://dinggao.design/spec/motion-stagger-choreography)：步进 30–45ms、总延迟 ≤220ms、总长 ≤400ms）。
- 影响范围：CPU 每核柱、概览微图。
- 建议修改：步进改 35–45ms 或取消错峰，保证总长 ≤400ms；列表 / 卡片目前没有入场错峰，可按需补克制的 10px 淡入（仅首次展示触发）。
- 验证要点：整组 ≤400ms 落位；筛选与刷新不重播。

**#44 · 循环动画同屏超量 · P2**
- 位置：`maiboPulse`（`2600`，铃铛 / 告警页签图标 1.3s）、`maiboDotPulse`（`2601`，铃铛圆点 1.3s，与图标必然同时）、`sensLivePulse`（`956`，传感实时点 2s）、`maiboSpin`（`3277`，设置 spinner 1s）。JS 已有预算（`maibo.js:10871–10878`：铃铛闪时告警页签不闪），但未覆盖圆点、传感点与 spinner。
- 判定依据：基线 M-04（一屏最多一个持续循环动效）；`box-shadow` 循环非合成属性。
- 影响范围：概览 / 告警铃铛、传感页、设置通知页。
- 建议修改：铃铛图标与圆点合并为一个循环；传感页 / 设置页期间暂停背景循环；脉冲改 `transform` / `opacity`。
- 验证要点：任意页面同屏 ≤1 个循环动效。

**#45 · 弹层滚动穿透未隔离、初始焦点缺口 · P2**
- 位置：缺 `overscroll-behavior: contain` 的滚动容器：`.palette-list`（`849`）、`.notif-list`（`888`）、`.pick-list`（`1695`）、`.alertmodal/.dialog`（`2506`）、`.tour-card`（`2559`）、`.conclmodal`（`2940`）、`.firstrun`（`2955`）、`.sharemodal`（`2982`）、`.moresheet`（`3010`）、`.healthmodal`（`3576`）；全库现有 6 处 `overscroll-behavior`（`255/1465/1895/1935/3048/3511`）。焦点：`maibo.js:11342–11363` `openHealthCheck()` 只 `rememberFocus('health')`，未把焦点移入弹框（对比 `openPalette` 的 `input.focus()`）。
- 判定依据：基线 O-03（阻断滚动穿透）、O-04（焦点闭环）。
- 影响范围：体检弹框 + 全部弹层滚动区。
- 授权分级：`overscroll-behavior` 是纯 CSS（可执行）；焦点移入需改 JS（**需授权**）。
- 建议修改：滚动容器统一 `overscroll-behavior: contain`；体检弹框打开后聚焦关闭按钮或标题（授权后）。
- 验证要点：弹层滚到底不带动底层；打开后焦点在弹层内，`Esc` 关闭后归还。

**#46 · `prefers-reduced-motion` 边角 · P3**
- 位置：3 处固定 `behavior:'smooth'` 未降级（`maibo.js:1049` `scrollToId`、`9983` 告警日历下钻、`16963` 容器页签跳转）；按压缩放本身在 reduce 下未取消（`2846–2859` 只把时长降到 .01ms）。
- 判定依据：基线 M-05。
- 影响范围：锚点跳转、日历下钻、页签切换、全站按压。
- 授权分级：CSS 侧把按压 `transform` 置 `none`（可执行）；3 处 smooth 需改 JS 行为（**需授权**，低风险）。
- 建议修改：3 处按 reduce 切 `auto`；reduce 下把按压 `transform` 置为 `none`。
- 验证要点：开启系统减弱动态后无位移与缩放。

**#47 · 卡片悬停上浮是伪可供性（不可点的容器暗示可点）· P2**
- 位置：`maibo.css:528/530` `.card:hover { transform: translateY(-2px) }`（320ms）；复核确认全站没有任何点击委托指向 `.card` / `.panel` / `.glass`（事件委托全部走 `data-*`，`maibo.js:16513` 起），`.card` 也没有 `role` / `tabindex` / `data-*`。
- 判定依据：基线 B-03（状态完整）与 UI_UX_SPEC §5「清晰意符」——悬停位移是「可点击」的强暗示。
- 影响范围：概览及各页所有 `.card` 容器。
- 建议修改：二选一——① 去掉 `.card:hover` 上浮（推荐：与克制原则一致）；② 只在真正可点的卡片上启用（需先给可点卡片加独立类）。
- 验证要点：悬停任何不可点卡片不再位移；可点卡片（如 `button.statcard`、带 `[data-entity]` 的行）保留自己的反馈。

**#50 · 无 `@media (hover: hover)`，触屏粘滞 hover（复核新增）· P2**
- 位置：全站 0 处 `hover: hover`；`.card:hover`（`530`）、`button.statcard:hover`（`1778`）、`button.portbubble:hover` 等在触屏点按后保持悬停态（背景 / 位移粘滞）。
- 判定依据：基线 A-06、UI_UX_SPEC §1（指针取消）。
- 影响范围：全站所有带 `:hover` 的可点元素。
- 建议修改：把带位移 / 背景变化的 `:hover` 包进 `@media (hover: hover) and (pointer: fine)`；触屏只保留 `:active`。
- 验证要点：触屏模拟点按后元素回到默认态；桌面悬停不变。

**#51 · 按压与开关的缓动曲线不是弹簧（复核新增）· P2**
- 位置：`.tool`（`412`）的 `transform var(--dur-2) var(--ease-standard)`；`.switch::after`（`1918`）的 `transform var(--dur-3) var(--ease-out)`；`.bnet-caret`（`3053`）、`.pg-caret`（`3226`）用 `--ease-standard`。
- 判定依据：基线 B-01 / B-02（回弹用 `cubic-bezier(.22,1.12,.36,1)`，即 `--ease-spring`）。
- 影响范围：顶栏工具按钮、设置开关、进程 / 容器展开箭头。
- 建议修改：这些位移改 `--ease-spring`（时长保持 ≤260ms）；开关滑块位移改弹簧。
- **测试锁定**：`2535–2536`（禁裸 `ease`）；`--ease-spring` 字面值在 `2530`。
- 验证要点：开关与箭头位移有克制的回弹感，不生硬也不弹过头。

## 3. 边界与授权

### 3.1 不动清单（业务逻辑保护）

以下内容**不在本计划范围内**，任何实施都不得触碰：

- 后端接口、请求参数、轮询与缓存、`AbortController` 竞态处理、权限判定（管理员 / 非管理员）与 403 行为。
- 事件委托结构、状态机、`localStorage` 键（`maibo-theme` / `maibo-storage-mode` / `maibo-alert-range` / `maibo-alert-page-size` / `maibo-sensor-vis` / `maibo-onboarded-v1`）、`?page=` / `?theme=` 同步。
- DOM `id` / `data-*` 契约（测试与脚本依赖）、`role` / `aria` 既有语义（只补齐、不改语义）。
- 文案含义与业务口径（只统一风格，不改信息）。
- 版本号与发布流程（实施时按 AGENTS.md 递增补丁版本并同步五处）。
- **导览高亮环的 JS 硬编码圆角**（`maibo.js:13657/13665`）与 `.drv-row` 圆角耦合——改 CSS 圆角必须同步这两行，否则导览环错位。
- **测试断言里的 CSS 字面量**（§5.2）——改样式必须同步改断言，不许为了让测试通过而放宽断言。

### 3.2 三类改动与授权边界

| 类别 | 定义 | 本轮状态 | 条目 |
| --- | --- | --- | --- |
| 纯样式 | 只改 `maibo.css` / `index.html` 的样式与属性，不改 JS | **可执行** | #01–#08、#13–#18、#20–#39、#41（除 `.drawer-col`）、#42–#44、#45（`overscroll-behavior`）、#46（CSS 按压部分）、#47–#51 |
| 极小 JS | 只改常量 / 写 class / 写属性，不改请求、事件绑定、状态机 | **需确认** | #10（12 处在途态）、#40（关闭延时常量） |
| 触碰行为或契约 | 改请求时序、焦点管理、ARIA 语义、布局重算、共享函数 | **需授权** | #09（告警处置在途）、#11（`doneMark` 共享函数）、#12（反馈路径）、#19（ARIA 语义）、#41（`.drawer-col` width→transform）、#45（焦点移入）、#46（3 处 smooth） |

## 4. 需拍板项

1. **圆角方向**（#01）：① 内件降到 `外圆角 − 内边距`（24/16 → 8px，**推荐**：零布局风险，与既有合规先例 `.card → .chip` 一致）；② 内边距收到 12px + 内件 12px（保持圆润，密度收紧 4px，涉及全站布局）；③ 外层升到 32px（容器更圆）。三选一，不混用。
2. **强调色与分类色**（#29）：建议不改色板，只收敛彩色面积与铺面，并在规范里对分类色做显式豁免。
3. **body 光晕是否删除**（#22）：删除会改变全站观感；若保留需降为单色相极弱光晕并写进规范。
4. **中性底是否改 `#F8F9FB`**（#27）：改后同时解决 `--ink-3` 对比度 4.65 → 4.88。
5. **主按钮 / 危险按钮底色是否压深**（#27）：`--accent-btn: #0066CC`（白字 5.57:1）、`--red-btn: #D70015`（白字 5.38:1）；不动 `--accent` / `--red` 本身，只换按钮填充。现状 4.02:1 / 3.55:1 不过 4.5:1。
6. **`.card:hover` 上浮是否保留**（#42 / #47）：属装饰性位移 + 伪可供性，规范倾向克制。
7. **字号 31 档是否收敛**（#32）：收益是层级纪律，代价是全站表格列宽与截断回归风险。
8. **标题 / 正文字号比是否豁免**（#35）：仪表盘以主读数为视觉标题。
9. **日历格与容量段的触控豁免**（#20）：371 格 / 10px 段无法满足 44×44，建议豁免并提供非触控替代路径。
10. **按压实现路线**（#06）：路线 1（统一 `transform` + 4 处冲突单独写组合 transform，改动最小）还是路线 2（改用独立 `scale` 属性，冲突自然消失但需改测试断言并确认 WebView 支持）。

## 5. 验证方案

### 5.1 规模与命令

- 静态：`node --check package/app/www/maibo.js`；`python3 scripts/preflight.py`。
- 回归：14 个测试文件（`test_review_round.py` 除外，AGENTS.md 注明沙箱可能卡 AF_UNIX），运行时共 **2163 项 check**，当前全部 PASS；静态 `check(` 调用点 1862 个，分布在 15 个文件。
- CSS 文本断言：**568 处 `in css` / `in CSS`**，分布在 12 个文件（`test_production_round.py` 434、`test_0_3_rework.py` 35、`test_0_5_baseline.py` 32、`test_0_6_hdd.py` 16、`test_0_6_icons.py` 13、`test_0_6_network.py` 11、`test_0_2_frontend.py` 8、`test_0_3_notify.py` 5、`test_0_4_context.py` 5、`test_0_6_process.py` 4、`test_production_hardening.py` 4、`test_alert_disposition.py` 1）。
- 打包前跑 `bash scripts/package.sh --test`（先全量回归再打包）。

### 5.2 断言锁定清单（改样式必同步）

| 断言位置 | 锁定的内容 | 会被哪些条目命中 |
| --- | --- | --- |
| `test_production_round.py:2529–2532` | `--dur-1: 120ms` / `--dur-2: 180ms` / `--dur-3: 240ms` / `--dur-4: 320ms` / `--dur-grow: 700ms` / `--ease-spring` / `--ease-soft` / `--ease-standard` / `--press: .97` / `--press-icon: .94` 字面值 | #05 #38 #40 #42 #44 #51 |
| `2535–2537` | 无裸 `ease`；无 `transition: all` | #05 #51 |
| `2538–2539` | CSS 里**必须存在** width 过渡且含 `--dur-grow` | #41 |
| `2542` | 统一焦点环选择器整串 | #18 |
| `2545–2547` | `transform: scale(var(--press))` / `scale(var(--press-icon))` 字符串 | #05 #06（路线 2） |
| `2548–2550` | `.switch:disabled`、`.infoi::after` + `inset: -7px`、`.notif-close:hover` | #08 #17 #20 |
| `1354` / `1695` | `.lens` 的 transition 整串 | #41 #42 |
| `2345–2347` | `.drv-row` 整串（含 `border-radius: 14px`）、`.drv-xrow` | #01 |
| `1163–1166` | 日历格 `aspect-ratio: 1 / 1; border-radius: 24%;`、`min-width: calc(var(--gh-weeks, 53) * var(--gh-min)` | #20 #23 |
| `1170` | `.al-rules .rule-ico` r9 | #01 #04 |
| `1819–1821` | `.brand-sub`（含 `letter-spacing: .02em`）、`.brand`（r12）、`.brand-text` | #01 #48 |
| `test_0_6_network.py:94–108` | `.net-hero` 整块、`.net-rate .hnum`（36px / -.03em / 1.04）、`.net-legend` | #32 #35 #48 #49 |
| `test_0_2_frontend.py:163` | `@media (pointer: coarse)` + `min-height: 44px` | #20 |
| `test_0_5_baseline.py:238–239` | `.sc-top > span:not(.scchip)`、`.tablehead #boxTabs` | #01 #32 |

### 5.3 浏览器、量化验收、真机与文档同步

**浏览器**：浅色 / 深色 × 桌面 / ≤760px / ≤480px × `prefers-reduced-motion` / `forced-colors` / `pointer: coarse` 组合截图对比；逐页打开全部抽屉与弹层。

**量化验收**：
- 同心圆角：按 §1 公式逐容器 Δ=0（顶角 / 侧角分别算）。
- 按压：下压 80ms 到 0.97、回弹 180ms；小图标 0.94；reduce 下无缩放；4 处冲突项按下可见缩放。
- 弹层：220ms 入 / 150ms 出 / 0.96 + 6px；遮罩 180ms 同步。
- 触控：命中矩形 ≥44×44，相邻 ≥8px；日历 / 容量段走豁免路径。
- 循环动效：任意页面 ≤1。
- 数字：保持全局 `tabular-nums`，0 处覆盖；主读数跳变时同排元素位移 0。
- 对比度：正文 ≥12:1、辅助 ≥4.8:1、按钮白字 ≥4.5:1。

**真机**：`solozed.fnos.net` 安装后复验（版本按 AGENTS.md 递增并同步五处），重点看真机 sysfs / 容器 / 抽屉滚动与触控表现。

**文档与版本同步（实施时按 AGENTS.md 执行）**
- 界面规范变化 → 同步 `docs/ui-spec.md`（圆角档位、按钮规格、弹层时长、色彩口径、字距档位都要写进去，避免下一轮又漂回去）。
- 发布记录 → `CHANGELOG.md`；未完成项 → `docs/roadmap.md`。
- 版本递增 → 补丁版本（如 0.6.5），同步五处：`package/manifest`（version + changelog）、`package/app/maibo/__init__.py`、`package/app/www/index.html` `#aboutVersion`、`package/app/www/maibo.js` 回退值、`package/cmd/main` 回退值。

## 6. 附录：证据与来源

### 6.1 证据与未验证项

- 规范来源：dinggao MCP `get_design_spec`（20 份指南 + `UI_UX_SPEC` + `MOTION_SPEC` + 130 术语），索引 https://dinggao.design/spec 。
- 代码证据：`package/app/www/maibo.css`、`index.html`、`maibo.js`（行号对应 HEAD `da2a084`）。
- 复核手段：脚本统计（按压覆盖、过渡 / 动画清单、间距取值两种口径、字距 / 行高 / 字号 / 圆角取值分布、色值字面量定位）、几何验算（同心圆角 Δ，顶角 / 侧角分列）、对比度验算（WCAG 相对亮度）、源码抽查（`doneMark`、`openHealthCheck`、`closePalette`、`setAlertState`、`transitionend` 宽度耦合、导览环圆角、`.coreplot` 错峰、`prefers-reduced-motion`、`pointer: coarse` 补丁）。
- **未验证项**：#20 中各控件的视觉尺寸估算值（~25 / ~33 等）未逐条实测；触控命中矩形未在真机量；同心圆角四角缝隙的渲染结果未截图比对；Canvas 导出图数字是否对齐未看；留白面积占比未测；`div.relative.box-border` 所属页面（脉搏源码中不存在）。

### 6.2 独立复核记录（2026-12-29）

- **方式**：独立复核子 Agent（verifier，只读）逐行比对源码 + 脚本统计 + 复算对比度 + 重新拉取 10 份指南与 `UI_UX_SPEC` / `MOTION_SPEC` 原文比对 + 实跑 14 个测试文件。
- **结论**：初版 **FAIL**。20 条抽验中 12 条「准确」、8 条「部分准确」、0 条「不准确」；基线 10 份指南的参数、曲线、时长与链接经原文比对全部为真，唯一错配是 B-06 的 `UI_UX_SPEC §5`。
- **已采纳（12 项）**：测试规模与断言锁定清单（§5.1 / §5.2）；#06 拆成 A/B/C 三类并补 4 处特异性冲突；#07 删除「禁用态仍缩放」的错误描述；§1 改为顶角 / 侧角分列并补 8 行；#27 补主按钮 / 危险按钮白字对比度；#28 补全到 43 行 / 11 组；#33 行高 18 → 19 并补 px 行高；#41 15 → 19 条并标出 `transitionend` 耦合；#20 补 `min-width` 缺口、日历格与粘滞 hover；#45 / #46 / #09 / #11 / #12 / #19 标为越界；基线 B-06 / C-03 / T-04 修订；新增 #48–#51（字距、读数锁宽、hover 媒体查询、弹簧曲线）。
- **改判（3 项）**：① 日历格与容量段**不按 44×44 强改**（会破坏信息密度），改为豁免 + 非触控替代；② #07 从「可感知缺陷」降为「死规则清理」；③ 基线 C-03 的「无紫粉渐变」改为「无发光与高饱和霓虹」（`.dhero-card` 有 9% 分类色渐变）。
- **未采纳（1 项）**：复核建议 #03 的圆角写法按 34 种计；实测 35 种（含 `inherit` ×2 与 `6px !important` ×1），文档保留 35 并注明口径。
- **状态**：本次修订由主会话完成，随后做了第二轮定点复验（见下）。**修正后未再复验**，建议实施前对 §1 表、#06 分类、#28 清单、§5.2 锁定清单再做一次定点复验。
- **第二轮定点复验（2026-12-30）**：只读 verifier 复验修订版，判定 **FAIL（4 项表述错误）**，已全部修正——① §1 的「10 行四边不等」实为 12 行（表内 24 行的 R / r / p / Δ 逐行重算全部正确）；② `button.statcard:hover` 的特异性应为 (0,2,1) 而非 (0,2,0)，结论不变；③ #36 两种口径的统计范围统一为「含长写属性」并重列数字（原来 `padding` 数值口径只算简写、`gap` 声明口径只算简写、`margin` 却含长写）；④ #28 的分组数由 21 改为 11（43 行不变）。
- **第二轮核对通过项**：§1 表内全部数值、#06 的 A 类 27 / B 类 11 / C 类 4 与 4 处冲突、#28 的 43 行字面量（无漏无编）、#48–#51 事实、§5.1 的 568 / 1862 两个静态数字与 §5.2 每条断言的行号与内容、§3.2 的 51 条覆盖与 7 条「需授权」判定、对比度与取值统计（行高 19、字号 31、圆角 35、布局过渡 19 条 / 17 个选择器、六个间距百分比）。
- **第二轮未复验项**：§5.1 的「14 个文件运行时 2163 项 check」——复验 Agent 按要求未重跑测试套件；该数字由主会话实跑核实（14 个文件全部 PASS，退出码 0）。

### 6.3 Dinggao 60fps 定稿：可迁移参数（12 个定稿实测提取）

来源：`mcp__dinggao__get_design`（lang=zh, include_code=true），slug：`motion-specular-cta`、`motion-depth-modal`、`motion-liquid-counter`、`motion-billing-toggle`、`motion-copy-morph-chip`、`motion-toast-deck`、`motion-delete-shred-button`、`motion-hold-confirm`、`motion-upload-ring-button`、`motion-split-action-button`、`motion-segmented-capsule`（Free）、`motion-check-capsule`。

**先读三条限制，否则会照搬错：**
1. 这些定稿是 **Canvas 2D / WebGL2 逐帧绘制**，只取参数与手法，**不引入 canvas**。
2. 定稿里的时长是 **5–8 秒展示循环内的片段**（例如弹层 960ms、分段 480ms），**不是 UI 规范值**。UI 过渡一律以规范为准（弹层 220ms 入 / 150ms 出、微交互 ≤260ms）；只有状态机类时长可参考（长按蓄力 ≈1.28s、复制确认停留 ≈1.69s）。
3. 12 份定稿**没有禁用态、没有错误态、没有 `prefers-reduced-motion`、没有焦点环 / aria / 键盘处理、也没有 `will-change`**——这些必须在脉搏侧自行补齐（现状已部分具备，见 #18 / #46）。

**可迁移参数（按主题）**

| 主题 | 参数 | 值 | 来源 |
| --- | --- | --- | --- |
| 按压 | 压缩比例 | `scale(1 − press × 0.026 ~ 0.036)`（即 0.964–0.974） | specular-cta / hold-confirm / delete-shred / upload-ring / split |
| 按压 | 弹簧 | `k=320, d=22`（复制键）、`k=340, d=24`（分体主键）、CTA 用 `damp(20)` | copy-morph-chip / split-action-button / specular-cta |
| 阻尼 | 帧率无关写法 | `damp(k, dt) = 1 − exp(−k × min(dt, 0.05))`，dt 上限 0.05s | 全库 / MOTION_SPEC §2 |
| 阻尼 | k 常用档 | 悬停 10–14、按压 18–24、展开 10.5–14、指针追随 12–13.5 | 全库 |
| 弹层 | 背景退让 | 底层容器 `scale 1 → 0.93`、上移 8px、圆角 16 → 18、冷调遮罩 `rgba(15,23,42,.22)` | depth-modal |
| 弹层 | 面板入场 | 从视口下方 28px 弹入，`springQuint` 极小过冲 | depth-modal |
| 复制反馈 | 胶囊同心圆角 | 外 r 34 / 内边距 8 / 内 r 26（`34 = 26 + 8`） | copy-morph-chip |
| 复制反馈 | 状态切换 | 图标 0→0.48 淡出缩放、对勾逐笔描画 + `easeOutBack(1.4)` pop；文案垂直滑切 14px；停留 ≈1.69s | copy-morph-chip |
| 危险确认 | 原地展开 | 胶囊 154 → 304 横向展开为「取消 / 确认」双键（780ms），**全程不用红色**（Design Notes 明确「零红暴警示色」） | delete-shred-button |
| 长按确认 | 蓄力与取消 | 填充 0.78/s（≈1.28s 蓄满）；松手未满用 `damp(9)` 平滑回退 | hold-confirm |
| 加载 / 成功 | 状态机 | 胶囊 → 圆环（约 1.17 rev/s 旋转）→ 成功胶囊；圆环底轨 `rgba(255,255,255,.14)` 3.2px、进度弧 `#38BDF8` | check-capsule / upload-ring-button |
| 分段控件 | 滑块 | 切换 480ms smootherstep；速度形变 `+20%` 宽 / `−5%` 高；指针跟随 `damp(13.5)`，松手吸附最近段 | segmented-capsule |
| 数字 | 逐位滚动 | 等宽数字，从右到左每 60ms 延迟，`springQuint` 过冲 0.09，只动纵移 + 透明度 | liquid-counter |
| Toast | 叠层 | 三层 `scale 1 / 0.942 / 0.884`、步进 13.5px、透明度 `1 / 0.84 / 0.68`、展开错峰 168ms | toast-deck |
| 颜色 | 舞台与墨色 | 浅 `#FFFFFF` / `#F8F9FB` / `#EEF1F6`；深 `#040507` / `#050608` / `#090a0d`；墨 `#0F172A` / `#64748B` / `#94A3B8`；强调 `#0284C7` / `#1D4ED8` / `#2563EB` | 全库 / MOTION_SPEC §1 |
| 颜色 | 发丝描边 | 浅色卡 `rgba(15,23,42,.06–.10)`；深色 `rgba(255,255,255,.11)` | toast-deck / depth-modal / specular-cta |
| 阴影 | 浅色两层 | `rgba(15,23,42,.065–.085)` blur 32–36 / Y 12–16 + `.045` blur 6–8 / Y 2 | copy-morph-chip / split / depth-modal |
| 排版 | 字号字重 | 按钮主标 600（14.5–19.5px）；副文案 400（10–10.5px `#64748B`）；数值 500–600 + 等宽字体 | depth-modal / toast-deck / liquid-counter |
| 圆角 | 组件档位 | 弹窗 16、按钮 9、Toast 14；分段轨道 r = 高/2、滑块 r = (高 − 2×3px)/2 | depth-modal / toast-deck / billing-toggle |

**与本计划的衔接**
- #05 按压：定稿的压缩比例（0.964–0.974）与规范 0.97 一致，可直接沿用现有 `--press`；弹簧可取 `k=320, d=22` 折算为 CSS 曲线，或继续用 `cubic-bezier(.22,1.12,.36,1)`。
- #11 复制反馈：定稿用「外 34 = 内 26 + 8」的同心胶囊与 1.69s 停留，与基线 F-01 完全一致，可作为落地参照。
- #25 危险按钮：定稿的危险确认**不用红色**（暗板 + 冷蓝）。脉搏的红色承担告警语义，是否向定稿靠拢需拍板，不建议在本轮强改。
- #38 弹层：定稿额外做了「背景退让」（底层 scale 0.93）。这属于增强项，不是规范要求；脉搏若要做，需评估对现有滚动区与固定定位的影响。
- #41 布局属性：定稿的加载 / 成功变形靠单容器宽高 + 圆角过渡实现（canvas 无布局成本）。DOM 侧若照做会触发布局，建议用 `transform` + `clip-path` 近似，或接受一次性短过渡。
