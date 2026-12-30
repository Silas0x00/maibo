# 脉搏 UI 工艺基线（dinggao 规范合并去重版）

> 拉取时间：2026-12-29，来源为 dinggao MCP（`get_design_spec`）：20 份设计工程指南 + `UI_UX_SPEC` + `MOTION_SPEC` + 130 条 UI/UX 术语。
> 状态：草案。带「适配裁定」的条目是本项目与规范冲突时的取舍，需人拍板。
> 复核：2026-12-29 经独立复核子 Agent 逐条比对原文与源码，修订 4 处（B-06 来源、C-03 措辞、T-04 冲突、术语表行长），记录见 §14。
> 用法：排查与修复都按这里的编号引用；每条给「可执行参数」，判定用数值不用形容词。

## 0. 合并说明（去重依据）

同一件事在多份规范里反复出现，本基线按主题合并为一条，来源全部保留：

| 主题 | 合并前散落在 | 合并后 |
| --- | --- | --- |
| 按压 scale(0.97) | 004 弹簧手感、016 按压深度、MOTION_SPEC、UI_UX_SPEC §2 | B-01 |
| 微交互时长与曲线 | 004、016、UI_UX_SPEC §2、MOTION_SPEC §2 | B-02 |
| 同心圆角 | 014 同心圆角、UI_UX_SPEC §9、术语表 | R-01 |
| 等宽数字 | UI_UX_SPEC §9、术语表、130 术语 | N-01 |
| 弹层进出 | 018 弹窗纵深、UI_UX_SPEC §1 滚动穿透 | O-01 |
| 中性底与强调色预算 | 003 配色 90/8/2、MOTION_SPEC §1、013 深色层级 | C-01 / C-04 |
| 反馈就地化 | 020 就地微变形、UI_UX_SPEC §2 乐观更新 | F-01 |

不在本基线范围：dinggao 的 Logo / 品牌 VI 六条（标识笔画、负空间、黑白测试等）与本项目无关；液态 Dock、灵动岛等展示型特效不引入（AGENTS.md 已定）。

## 1. 按钮与交互（B）

| 编号 | 规则 | 可执行参数 | 来源 |
| --- | --- | --- | --- |
| B-01 | 按压微缩：按下瞬间给实体确认感，松手回弹 | 宽按钮 `scale(0.97)`（不得低于 0.95）；小图标 `scale(0.94)`；下压 70–90ms ease-out（取 80ms）；回弹 160–200ms 弹簧（取 180ms `cubic-bezier(.22,1.12,.36,1)`）；只动画 transform；`prefers-reduced-motion` 下取消缩放 | [016](https://dinggao.design/spec/motion-tactile-press-detent)、[004](https://dinggao.design/spec/motion-spring-vs-linear-overshoot) |
| B-02 | 微交互时长与曲线 | 分段、开关、页签、胶囊 200–260ms；曲线 `cubic-bezier(.22,1.12,.36,1)`（JS 物理弹簧 stiffness 360 / damping 28）；**禁 linear 位移与 CSS bounce**；不用 `transition: all`；只动 transform / opacity（位移用 translate3d）；reduced-motion 降级为 opacity 120ms 无回弹 | [004](https://dinggao.design/spec/motion-spring-vs-linear-overshoot)、MOTION_SPEC §2 |
| B-03 | 状态完整：每个可点控件都要有默认 / 悬停 / 按下 / 禁用 / 加载 / 成功 / 错误 | 异步操作防连点（幂等）；加载态延迟 150–200ms 再出现，出现后保持最短时长防频闪；禁用态要有可见变化且不可点；禁用态不得响应悬停样式 | UI_UX_SPEC §2 / §4 |
| B-04 | 指针取消：按下后拖离目标再松手不触发点击 | 可点行、图标按钮、分段控件都要成立；拖拽类控件用 `setPointerCapture` 防脱手 | UI_UX_SPEC §1 |
| B-05 | 悬停意图：扫过不误触发重交互 | 重交互（预览、预加载、展开）延迟约 100ms 或按指针减速趋势判定 | UI_UX_SPEC §1 |
| B-06 | 危险操作二次确认，确认形态优先原地变形（**项目裁定，规范来源待确认**） | 可逆操作直接执行并给撤销；不可逆操作（项目已定：清除数据 / 恢复默认 / 清除凭据）必须二次确认，形态优先「胶囊原地展开为双键」而非满屏弹窗 | 项目既定 + 60fps 定稿 `motion-delete-shred-button` / `motion-split-action-button` / `motion-hold-confirm`（参数见修复计划 §6.3）；复核未在 `UI_UX_SPEC §5` 与 [020](https://dinggao.design/spec/motion-micro-state-morph) 全文中找到「危险操作二次确认」条目，原引用作废 |

## 2. 色彩（C）

| 编号 | 规则 | 可执行参数 | 来源 |
| --- | --- | --- | --- |
| C-01 | 90/8/2 面积分配 | 中性底 85–92%（带色温的纸白 `#F6F4F0` 或冷灰白 `#F8F9FB`，优于刺眼纯白）；主文字与细线 6–10%（近黑墨 `#181715` + 约 8% 透明度 1px 描边）；强调色 ≤3%（目标 2%）且**单一色相**，只用于状态点或唯一主按钮，不铺满卡片；相邻层级明度差 2–4%；正文对比 ≥12:1、辅助文字 ≥4.8:1 | [003](https://dinggao.design/spec/vi-color-restraint-90-8-2) |
| C-02 | 双极底色 | 浅色 `#FFFFFF` / `#F8F9FB`；深色 `#040507` / `#050608` / `#060709` | MOTION_SPEC §1 |
| C-03 | 单一冷蓝高光 | `#E0F2FE` → `#38BDF8` → `#2563EB`；**严禁紫粉外发光与多巴胺霓虹**（禁令对象是发光与高饱和霓虹：`text-shadow`、`drop-shadow`、高饱和紫粉渐变；脉搏现状：`.dhero-card` 有一条按分类色 9% 的浅色渐变，内存 / 系统分类下为紫 / 靛——不是霓虹，但属「渐变铺面」，见修复计划 #24） | MOTION_SPEC §1 |
| C-04 | 深色层级靠明度微提 + 极细描边，不靠黑投影 | 底板 `#090A0D` → 卡片 `#13151B` → 浮层 `#1B1E26`（每层 +3–5% 明度）；描边 1px `rgba(255,255,255,.08)`（顶部可到 .14 模拟顶光）；正文 `#F2F3F5`、辅助 `#8E929B`，长正文不用纯白 | [013](https://dinggao.design/spec/vi-dark-mode-elevation-border) |
| C-05 | 分层用明度差 + 1px 细线，不用厚重投影 | 卡片与底板之间只用 2–4% 明度差和低透明细线；投影模糊半径收到 24–32px 档 | [003](https://dinggao.design/spec/vi-color-restraint-90-8-2) |
| C-06 | 非纯色编码 | 状态、分类、错误不只靠颜色区分，辅以图标、文字或边框形态 | UI_UX_SPEC §10 |
| C-07 | 双模式分别校准 | 同一灰阶在深浅底上明度观感不同（同时对比）；灰阶用 OKLCH 推导保证等亮；对比度按 APCA 校准 | 术语表 / UI_UX_SPEC §9 |

## 3. 圆角（R）

| 编号 | 规则 | 可执行参数 | 来源 |
| --- | --- | --- | --- |
| R-01 | 同心圆角 | **外圆角 = 内圆角 + 内边距**（反推：内圆角 = max(0, 外圆角 − 内边距)）；有内边距隔开时**禁止父子写同一个圆角值**；常用配比 24=16+8、24=14+10、16=8+8；全圆胶囊嵌套全圆胶囊天然同心；判据是四周缝隙从直边到转角处处等宽（**四边内边距不等时，顶角按 `padding-top`、侧角按 `padding-left/right` 分别验算**） | [014](https://dinggao.design/spec/vi-concentric-radius-system)、UI_UX_SPEC §9 |
| R-02 | 圆角取值成体系 | 同一层级的容器用同一档圆角；嵌套时按 R-01 反推，不新增孤立数值 | [014](https://dinggao.design/spec/vi-concentric-radius-system) |

## 4. 数字排版（N）

| 编号 | 规则 | 可执行参数 | 来源 |
| --- | --- | --- | --- |
| N-01 | 等宽数字 | 所有数值读数（速率、占用率、容量、计数、版本号、时长、阈值）开 `font-variant-numeric: tabular-nums`；数值变化时左右不抖 | UI_UX_SPEC §9、术语表 |
| N-02 | 基线对齐 | 不同字号、数字与单位、中西文混排沿统一基线；数值与单位之间不靠空格硬凑 | 术语表 |
| N-03 | 数值变化锁宽 | 计数与读数更新时容器宽度变化为 0（等宽数字 + 固定最小宽或单格网格叠放）；主读数不得被省略号裁掉 | [020](https://dinggao.design/spec/motion-micro-state-morph) |
| N-04 | 读数不闪 | 连续变化的实时读数不做整块闪烁；闪烁只留给状态级别变化、阈值跨越、用户主动刷新 | UI_UX_SPEC §7（注意力捕获） |

## 5. 字体排版（T）

| 编号 | 规则 | 可执行参数 | 来源 |
| --- | --- | --- | --- |
| T-01 | 字号级差 | 标题与正文比 2.2–3.0 倍（正文 14–15px 时主标题 34–44px）；大标题字距 −0.03em ~ −0.045em、行高 1.08–1.15 | [011](https://dinggao.design/spec/vi-typography-scale-hierarchy) |
| T-02 | 字重克制 | 全页只用常规与半粗两种字重；层级靠字号与灰度，不靠堆字重 | [011](https://dinggao.design/spec/vi-typography-scale-hierarchy) |
| T-03 | 灰度两档 | 主黑 + 次灰（`#111111` / `#6E6E73`）；辅助文字仍需 ≥4.8:1 | [011](https://dinggao.design/spec/vi-typography-scale-hierarchy) |
| T-04 | 正文行高与行长 | 行高 1.65–1.75；每行 45–70 字符（中文 ≤35 字）——011 指南写 45–70，`UI_UX_SPEC §9` 术语表写 45–75，本基线取严 | [011](https://dinggao.design/spec/vi-typography-scale-hierarchy)、术语表 |
| T-05 | 换行 | 标题 `text-wrap: balance`，正文 `text-wrap: pretty`；杜绝孤字寡行 | UI_UX_SPEC §9、术语表 |
| T-06 | 中西文混排 | 中文与英文、数字之间留呼吸微距；标点挤压、标点悬挂按需 | 术语表 |
| T-07 | 光学修正 | 图标与三角做光学对齐/居中；圆形与尖角字形超调 2–4% | 术语表 |
| T-08 | 字距成档 | 字距只允许 4 档：大读数 / 标题 `-.03em`、小标题 `-.01em`、正文 `0`、全大写小标 `.04em`；不出现 `-.005em` / `-.015em` / `-.025em` 这类碎档 | [011](https://dinggao.design/spec/vi-typography-scale-hierarchy)、术语表（整体字距） |

## 6. 网格与空间（S）

| 编号 | 规则 | 可执行参数 | 来源 |
| --- | --- | --- | --- |
| S-01 | 8px 基础网格 | 间距取 8 / 12 / 16 / 24 / 32 / 48 的整倍步长；容器内边距 28–36px（取 28–32），文字不顶边 | [012](https://dinggao.design/spec/vi-whitespace-breathing-margin) |
| S-02 | 内外关系 | 容器外留白 ≥ 内部关联元素间距的 1.5 倍；相关元素（标题 + 副标题）收紧到 6–8px，不同信息块拉开 24–32px | [012](https://dinggao.design/spec/vi-whitespace-breathing-margin) |
| S-03 | 留白面积 | 留白占 35–50%（目标 ≥40%）；留白优先于分割线，去掉多余内部分隔框 | [012](https://dinggao.design/spec/vi-whitespace-breathing-margin) |
| S-04 | 细线像素对齐 | 1px 描边对齐设备像素防发虚 | 术语表 |

## 7. 动效（M）

| 编号 | 规则 | 可执行参数 | 来源 |
| --- | --- | --- | --- |
| M-01 | 只动合成层 | 只动画 transform / opacity；布局变化用 FLIP 转成 transform；不用 `transition: all` | [004](https://dinggao.design/spec/motion-spring-vs-linear-overshoot)、UI_UX_SPEC §2 |
| M-02 | 曲线 | 位移与形变用 C2 连续缓动、带克制过冲的弹簧或帧率无关指数阻尼；**禁线性位移与 CSS bounce** | MOTION_SPEC §2 |
| M-03 | 列表错峰 | 单条步进 30–45ms（取 40ms）；第 6 条后不再叠加延迟，总延迟上限 ≤220ms；位移 8–12px（取 10px）；单条 260ms ease-out；只在首次展示触发，筛选与刷新不重播 | [017](https://dinggao.design/spec/motion-stagger-choreography) |
| M-04 | 循环动效预算 | 一屏最多一个持续循环动效；禁持续高频闪烁与无意义自动弹跳 | UI_UX_SPEC §7 |
| M-05 | 减弱动态 | `prefers-reduced-motion` 下取消位移与回弹，降级为淡入或静止 | UI_UX_SPEC §10、[004](https://dinggao.design/spec/motion-spring-vs-linear-overshoot) |
| M-06 | 可中断 | 动画中途响应新输入并平滑转向，不锁死交互；连续快速切换不闪断 | UI_UX_SPEC §2、[004](https://dinggao.design/spec/motion-spring-vs-linear-overshoot) |

## 8. 弹层与浮层（O）

| 编号 | 规则 | 可执行参数 | 来源 |
| --- | --- | --- | --- |
| O-01 | 空间纵深过渡 | 入场：opacity 0 + `scale(0.96)` + 6px Y，220ms ease-out；退场 150ms（关闭必须比打开快）；起始缩放保持在 0.95–0.97，不低于 0.94 | [018](https://dinggao.design/spec/motion-modal-depth-scale) |
| O-02 | 遮罩 | 只做纯透明度淡入淡出（180ms ease-out），绝不加弹性；不跟随面板抖动 | [018](https://dinggao.design/spec/motion-modal-depth-scale) |
| O-03 | 滚动穿透 | 浮层打开时内层滚动容器 `overscroll-behavior: contain`，阻断滚动链与穿透 | UI_UX_SPEC §1 |
| O-04 | 焦点闭环 | 打开时聚焦核心控件并启用焦点陷阱；`Esc` 关闭；关闭后焦点归还触发按钮 | UI_UX_SPEC §3 |

## 9. 反馈与状态（F）

| 编号 | 规则 | 可执行参数 | 来源 |
| --- | --- | --- | --- |
| F-01 | 就地反馈优先 | 复制、收藏、保存等同步操作在按钮原地完成图标与文案切换（150ms 过渡），锁定宽度（固定 min-width 或单格网格叠放，宽度变化 0），停留 1.6–2.0s（取 1.8s）后复原；全局 Toast 只留给后台任务与网络错误 | [020](https://dinggao.design/spec/motion-micro-state-morph) |
| F-02 | 全状态矩阵 | 每个数据面都要设计空态、初始态、加载态、理想态、边界溢出态、部分成功态、错误态 | UI_UX_SPEC §3 |
| F-03 | 零结果救援 | 搜索/筛选无命中时给清空筛选、返回上级等出口 | UI_UX_SPEC §6 |
| F-04 | 加载防闪烁 | 极快请求延迟 150–200ms 再显示 loading，一旦显示保持最短时长 | UI_UX_SPEC §2 |

## 10. 无障碍与触控（A）

| 编号 | 规则 | 可执行参数 | 来源 |
| --- | --- | --- | --- |
| A-01 | 触控目标 | 最小 44×44px；相邻可点元素间距 ≥8px；视觉尺寸可克制，热区用伪元素外扩；**高密度数据可视化（年度日历、容量分段）可豁免，但必须提供非触控替代路径** | UI_UX_SPEC §8 / §1 |
| A-02 | 焦点可见 | 全站可交互元素统一 `:focus-visible` 焦点环（高对比冷蓝）；禁止 `outline: none` 且无替代 | UI_UX_SPEC §10 |
| A-03 | 键盘可达 | 分段控件、工具栏用漫游 tabindex（方向键移动、Tab 整体进出）；非 button 元素做按钮必须补 role / tabindex / 键盘处理 | UI_UX_SPEC §3 |
| A-04 | 强制高对比 | `forced-colors` 下透明描边与选中态仍可见 | UI_UX_SPEC §10 |
| A-05 | 语义与播报 | 异步提示用 `aria-live`；结构用语义标签 | UI_UX_SPEC §10 |
| A-06 | 悬停只在有指针时生效 | 带位移 / 背景变化的 `:hover` 包进 `@media (hover: hover) and (pointer: fine)`，避免触屏点按后粘滞 | UI_UX_SPEC §1（指针取消） |

## 11. 字体排版 / 网格术语表（通用约束）

只保留本项目用得上的术语，定义取自 dinggao 130 术语表：

| 术语 | English | 定义 | 在脉搏的落点 |
| --- | --- | --- | --- |
| 等宽数字 | Tabular Figures (tnum) | 数字等宽排列，数值变化时不左右抖动 | 全部读数（已全局开启，需核查覆盖） |
| 基线对齐 | Baseline Alignment | 不同字号、数字与中西文混排沿统一基线 | 指标卡数值 + 单位、表格数值列 |
| 整体字距 | Tracking | 整段统一收紧/放宽；大标题微收、小字微放宽 | 现状 13 种取值，需收敛到 4 档（T-08） |
| 字偶间距 | Kerning | 特定双字符组合微调间距 | 中文场景收益低，仅英文/数字混排处 |
| 标点悬挂 | Hanging Punctuation | 引号句号略探出文本边缘 | 抽屉正文、说明段落 |
| 中西文混排间距 | CJK-Latin Spacing | 中英文与数字间留呼吸微距 | 文案里的型号、版本号、路径 |
| 孤字与寡行抑制 | Widows & Orphans | 标题平衡分行，杜绝末尾单字落单 | 抽屉标题、告警标题、弹层标题 |
| 行长与行高 | Measure & Leading | 行长 45–70 字符（011 指南；术语表写 45–75），行高给足呼吸 | 说明文案、设置页描述 |
| 光学对齐 / 光学居中 | Optical Alignment / Centering | 按视觉重心微调位置 | 图标按钮、圆点、三角指示 |
| 字形超调 | Overshoot | 圆形尖角略探出基线才显得齐平 | 图标与文字并排处 |
| 光学尺寸 | Optical Sizing (opsz) | 可变字体随字号优化笔画与字距 | 当前字体栈不涉及 |
| 同心圆角 | Concentric Border Radius | 外圆角 = 内圆角 + 内边距 | 卡片、抽屉、弹层、图表容器 |
| 连续曲率超椭圆 | Squircle (G²) | 消除直线接圆弧的曲率突变 | 可选增强，当前不引入 |
| 像素对齐 | Pixel Snapping | 1px 细线对齐设备像素 | 描边、分割线 |
| 感知均匀色彩空间 | OKLCH | 同明度参数下不同色相看起来等亮 | 灰阶与分类色推导 |
| APCA 感知对比度 | APCA Contrast | 兼顾明暗极性与字号的对比模型 | 辅助文字与彩色文字校准 |
| 同时对比 | Simultaneous Contrast | 同一灰阶在深浅底上观感不同 | 浅色 / 深色分别校准描边 |
| 暗黑模式海拔映射 | Dark Mode Elevation | 明度逐级微提 + 极细描边表达层级 | 深色主题卡片与浮层 |
| 视觉重量 / 视觉节奏 | Visual Weight / Rhythm | 面积、明暗、字重、密度产生的轻重与韵律 | 概览首屏、抽屉信息层级 |
| 视觉拥挤 | Visual Crowding | 间距过密导致边缘识别骤降 | 密集表格、传感器芯片 |
| 注意力捕获 | Attentional Capture | 突发运动与高频闪烁夺走焦点，须克制 | 铃铛脉冲、告警闪烁、读数闪动 |

## 12. 适配裁定（本项目与规范冲突处，需拍板）

1. **强调色单一色相 vs 监控分类色**：规范要求强调色 ≤3% 且单一色相；脉搏有 10 个板块分类色 + 7 个端口类别色 + 10 条传感曲线色。裁定方向：分类色只做**小面积标识**（图标、折线、细条、圆点、选中态），承载信息的文字统一墨色，交互强调（选中、主按钮、链接）统一一个冷蓝；背景与卡片保持中性，不铺彩色底。彩色面积超限的位置逐个收敛。
2. **留白 ≥40% vs 监控面板信息密度**：规范面向营销页；监控面板密度天然更高。裁定方向：留白纪律按「外边距 ≥ 1.5× 内部间距、8px 网格、容器内边距不顶边」执行，面积指标只作参考，不强行把面板改稀疏。
3. **中性底 `#FFFFFF` / `#F8F9FB` vs 现有 `#EFEFF4` 画布**：现有画布偏灰且叠三层径向光晕。裁定方向：画布向 `#F8F9FB` 靠拢，径向光晕按 C-01「删掉渐变与发光」评估是否移除或收敛为极弱单色。
4. **强调色 `#007AFF` vs 冷蓝光谱 `#E0F2FE → #38BDF8 → #2563EB`**：现有系统蓝接近冷蓝但不在同一光谱上。裁定方向：保持现有系统蓝（与 fnOS 生态一致）或整体迁到冷蓝光谱，二选一，不混用。**注意**：现有系统蓝做按钮底色时白字只有 4.02:1，按钮底色需单独压深一档（见修复计划 #27）。
5. **标题正文 2.2 倍 vs 仪表盘大字读数**：46px 大读数与 14px 正文比例已远超 2.2 倍，属达标；需要收敛的是中间层字号与字重数量，不是大读数。
6. **触控 44×44 vs 高密度数据可视化**：年度告警日历（371 格，最小 9px）与容量分段（10px 高）无法满足 44×44。裁定方向：豁免这两类，改提供非触控替代（列表视图）+ 选中态放大 + 触屏横向滚动。

## 13. 来源索引

- 指南（11 份，URL 形如 `https://dinggao.design/spec/<slug>`）：
  `vi-color-restraint-90-8-2`（003）、`motion-spring-vs-linear-overshoot`（004）、`vi-typography-scale-hierarchy`（011）、`vi-whitespace-breathing-margin`（012）、`vi-dark-mode-elevation-border`（013）、`vi-concentric-radius-system`（014）、`motion-tactile-press-detent`（016）、`motion-stagger-choreography`（017）、`motion-modal-depth-scale`（018）、`motion-micro-state-morph`（020）、`130-ui-ux-craft-terms`（001）。
- 团队规范：`UI_UX_SPEC`（11 章：手感、动效、状态连续性、架构可靠性、认知、信息架构、视觉感知、人体工学、视觉工艺与排版、无障碍、AI 交互）、`MOTION_SPEC`（色彩材质、物理曲线、循环与接管、零角标、工程交付）。全文经 dinggao MCP `get_design_spec(section=ui_ux_spec | motion_spec)` 取得，索引页 https://dinggao.design/spec 。
- 术语表：130 条，经 `get_design_spec(section=glossary)` 取得。

## 14. 复核修订记录（2026-12-29）

独立复核子 Agent 只读比对原文与源码后，本基线修订 4 处，并补 3 条本项目化规则（B-03 禁用态不响应悬停、T-08 字距成档、A-01 数据可视化豁免、A-06 悬停媒体查询）：

| 条目 | 原内容 | 修订后 | 依据 |
| --- | --- | --- | --- |
| B-06 | 来源标 `UI_UX_SPEC §5` + 020 | 改为「项目裁定，规范来源待确认」，来源换成 60fps 定稿 + 项目既定 | 复核在 §5（人机交互与认知）与 020 全文中均未找到「危险操作二次确认 / 原地变形」条目 |
| C-03 | 「无紫粉渐变」式表述 | 明确禁令对象是发光与高饱和霓虹，并标注 `.dhero-card` 的 9% 分类色渐变 | `maibo.css:1965` 存在 `linear-gradient(155deg, color-mix(in srgb, var(--c) 9%, …))`，`--c` 在内存 / 系统分类下为 `#AF52DE` / `#5856D6` |
| T-04 | 每行 45–75 字符 | 45–70，并标注两处来源冲突 | 011 指南 45–70 vs `UI_UX_SPEC §9` 45–75 |
| §11 术语表 | 行长 45–75 字符 | 45–70（同上） | 同上 |
| 新增 T-08 / A-06 / B-03 补句 / A-01 豁免 | — | 字距 4 档、悬停媒体查询、禁用态不响应悬停、数据可视化触控豁免 | 复核漏报清单：字距 13 种无档位、全站 0 处 `hover: hover`、`.dbtn:hover` / `.btn:hover` 未加 `:not(:disabled)`、日历格 9–19px |

其余 10 份指南的参数、曲线、时长与链接经原文比对全部为真，未改动。
