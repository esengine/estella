# 余烬礼堂 · Rose Abbey

一个可以直接打开的 Estella 3D 场景。破损的中殿通往烛光祭坛，十二瓣玫瑰窗、尖拱、折叠的旗帜、石材铺地和嵌花红毯都是场景中的立体网格。两侧火盆使用点光和粒子，光线从破损的屋顶投下阴影。所有几何和纹理均由本目录的工具生成，无外部美术资源依赖。

在 Estella 打开 [project.esproject](./project.esproject)，默认场景为 [main.esscene](./assets/scenes/main.esscene)。点击播放后按数字键选择机位。首次运行会等待着色器编译，时间取决于显卡和浏览器缓存。

| 操作 | 视角 |
| --- | --- |
| 1 或 Home | 左后方俯瞰中殿 |
| 2 | 中轴正对花窗与祭坛 |
| 3 | 右侧回看断拱 |
| 4 | 祭坛和烛台近景 |
| ← 或 → | 上一个或下一个机位 |
| 空格或单击 | 下一个机位 |

## 编辑

- 在 `Views` 下移动四台相机，用 `Camera brain` 调节切换时间。
- `Sanctuary` 包含祭坛、台阶、玫瑰窗和烛台。移动 `Rose window` 时，石质窗棂、发光玻璃、透光薄雾和两盏窗光会一起移动。
- `Arcades` 包含侧廊和柱组。火盆与挂旗跟随各自的柱组。`Choir stalls` 下的每个 `Oak pew` 都包含长椅和对应的落地阴影。
- 在 `Nave floor` 中分别编辑地砖、风向玫瑰镶嵌和破损红毯。`Collapse` 收纳倒塌的石柱、碎石和远景遗迹。
- `Daybreak` 控制日光、环境光、雾和镜头效果。带 `Firelight` 组件的点光在播放时围绕该组件的强度闪动；它们的可动性是「固定」，照到哪里和影子都已烘焙，移动后要重新烘焙。

## 生成与验证

运行场景无需重建资源。若要修改网格，在 Estella 源码仓库中编译 SDK，然后编辑 `tools/` 下对应的模块。以下命令在仓库根目录运行。**第一条命令会覆盖生成的场景和网格，请先保存手工编辑的副本。** 已有资源的 UUID 会保留。

```powershell
node examples/rose-abbey/tools/build.mjs
node pipeline/bin/estella.mjs bake-scene examples/rose-abbey/assets/scenes/main.esscene
node tools/asset-meta.js examples/rose-abbey/assets --check
node pipeline/bin/estella.mjs export examples/rose-abbey --out output/rose-abbey/web --no-aot
node examples/rose-abbey/tools/verify.mjs
node pipeline/bin/estella.mjs export examples/rose-abbey --platform playable --out output/rose-abbey/offline --no-aot
node examples/rose-abbey/tools/offline.mjs
```

光照是烘焙过的：晨光和不闪烁的灯（天窗、玫瑰窗、反射天光、金饰光晕、烛光反射）设为静态，它们的直接光、阴影和多次反弹存进 `scenes/main_lightmap.png`，墙和地面不再逐帧计算这些灯。火盆和烛台的灯会闪动，保持实时。改动网格或静态灯之后，要再执行第二条命令重新烘焙。

验证使用无头 Chromium 和 Playwright，检查 Web 导出的光源变化、阴影贴图分配、粒子、镜头切换和加载错误。截图和报告保存在 `output/rose-abbey/`。最后一条命令在断网状态下打开 `offline/index.html`，检查初始画面和切换后的画面。
