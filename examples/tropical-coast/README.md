# 热带海岸 · Tropical Coast

![从海岬上空回望沙滩](./thumbnail.png)

打开 [project.esproject](./project.esproject) 即可编辑 [主场景](./assets/scenes/main.esscene)。这是一个实时 3D 场景。山脊、落石、灌木、沙滩和海面分开绘制。所有网格和贴图均随工程提供，可离线重建。建议用 16∶10 的窗口查看默认构图。首次启动需要编译水面着色器。

| 播放时的按键 | 操作 |
| --- | --- |
| C | 按航拍、沿崖、近滩的顺序循环切换，并回到固定机位 |
| 空格 | 开始、暂停或继续横向移动，镜头跟踪当前观察点 |
| 1 / 2 / 3 | 选择低、中、高画质。默认为高档。低档保留动态水色和碎光，关闭波浪几何位移、独立浪花粒子和局部波浪模拟 |

## 如何调整画面

- **构图和光线**　初始相机保存在场景的 `Camera` 中。要改变切换后的机位，修改 [src/main.ts](./src/main.ts) 的 `views`，每一行是相机和观察点的坐标，单位为米。`Late morning` 的时间和北向同时改变悬崖的投影和海面反光的位置。
- **崖壁和滩面**　`Limestone escarpment` 是带退凹崖脚的网格，`Beach and submarine shelf` 是连续的地形。水区从地形读取水深和岸线。水下岩台取到两侧崖线最近的距离，沟槽和外侧陡坎会改变浪峰位置。改动海岬轮廓时，请在 [coast.mjs](./tools/coast.mjs) 中调整断面和海床后一起重新生成。单独移动崖壁网格会使浪线与崖脚错位。
- **岩石和植被**　`Fallen blocks` 收纳崖底碎石，`Sea stacks` 和海床共享礁石轮廓。`Coastal scrub` 用 `PlacedFoliage` 保存三种两级精度的灌木和带卷叶的露兜树。叶面图的 RGB 编码切线空间法线，透明度控制透光。可在 [scrub.mjs](./tools/scrub.mjs) 修改叶形和密度，在 [coast.mjs](./tools/coast.mjs) 修改分布。
- **水面**　`Open ocean` 控制浪高和衰减深度，`Reef and breakers` 控制浪向、碎浪和飞沫。在 [lagoon.esmaterial](./assets/materials/lagoon.esmaterial) 调整吸收、粗糙度和泡沫。`u_surfTrail` 从 0 调到 1，可观察碎浪间的白水如何填充浅滩。开启 `surfSpread` 后，海床浅脊会延迟其背后的波峰。`u_surfTransport` 控制破碎浪、沿岸流和退水对泡沫的输运，`u_foamHalfLife` 以秒计。`spindrift` 的红通道控制泡沫细节，绿通道记录开孔，`u_foamPorosity` 控制开孔的影响。高档下，局部波浪和飞沫的计算范围随视线落点移动。
- **海面和光照**　`u_rippleVariance` 将小于像素的波纹坡度变化计入反射粗糙度。相机的后处理栈包含环境遮蔽、屏幕空间间接光、接触阴影、雾、辉光、色彩分级、抗锯齿和受限锐化。

## 重建和检查

以下命令从 Estella 仓库根目录运行，需要仓库依赖、已构建的 SDK、Web 运行时和 Playwright Chromium。直接打开工程无需运行生成器。修改引擎后请使用相同版本的 Web 内核与 SDK。水材质声明了 `ES_MESH_FIRST`，异步编译时只在首次需要批处理绘制时才编译对应程序。运行 `node tools/verify-mesh-first.mjs` 可独立检查这条路径。

**重建会覆盖场景、网格、材质和纹理。** 生成器保留已有的资源 UUID。若要保留手动调整，请先备份工程或把改动同步到生成脚本。

```powershell
node examples/tropical-coast/tools/build.mjs
node examples/tropical-coast/tools/verify-shelf.mjs
node tools/asset-meta.js examples/tropical-coast --check
node pipeline/bin/estella.mjs export examples/tropical-coast --out output/coast --platform web --no-aot
node examples/tropical-coast/tools/verify.mjs output/coast output/coast-webgpu webgpu full
node examples/tropical-coast/tools/verify.mjs output/coast output/coast-webgl2 webgl2 full
```

验证脚本只启动无头浏览器。它检查实际渲染后端、着色器和资源加载、三个机位、镜头移动与画质切换。两张同机位相隔 30 帧的画面用于检查海面碎光和浅滩变化。每次验证都会在指定目录保存 PNG 和 `report.json`。不支持指定后端时会报错。

`full` 使用 1440 × 900 画布。每次计时在固定航拍机位连续测 5 组，每组步进 6 帧，模拟步长为 1/60 秒。用 WebGPU 队列完成信号或 WebGL2 单像素读回等待 GPU，取每组平均帧耗时的中位数。记录包含 CPU、GPU 及同步等待，不含截图。前后两次高档采样分别为 `highEarly` 和 `high`，随后依次测中档和低档。设备提供时间戳时，`gpuGraphMs` 还会列出最近已完成的渲染图耗时，仅涵盖图内 GPU 工作，不能换算为游戏帧率。

`bench` 保持航拍机位并跳过切换检查，`quick` 只在 960 × 600 拍摄首个机位。比较改动前后的耗时时，在同一台机器上使用相同的后端、分辨率、画质和测试模式，并留意其他程序对显卡的占用。

## 航拍和近滩验收

```powershell
node examples/tropical-coast/tools/verify.mjs output/coast output/air-gl webgl2 reference
node examples/tropical-coast/tools/verify.mjs output/coast output/air-gpu webgpu reference
node examples/tropical-coast/tools/measure.mjs output/air-gl/air.png output/air-gpu/air.png
```

`reference` 固定 1440 × 900 高画质，分别记录启动、海面就绪、航拍和近滩帧耗。无头测试通过 `setPaused(true, { manualFrames: true })` 接管帧时钟，在场景就绪后等待 240 毫秒，检查有无额外绘制。WebGL2 还会检查该场景是否只编译实际需要的网格水面程序。每次计时包含 6 帧，并等待 GPU 完成，取 5 组平均帧耗的中位数。近滩每隔 0.4 秒采样一次，共 10 张图，检查水线前进和回撤。可把本地参考照片的路径作为 `measure.mjs` 的额外参数，比较相同取景区域的亮度、细节和过曝比例。照片不会进入工程或导出包。可选环境变量 `COAST_BATCH_PAUSE_MS` 可让非计时批次间隔指定毫秒，便于在共用显卡时给其他应用留出时间。请在改动前后保持一致。

## 手动启动的离线预览

```powershell
node pipeline/bin/estella.mjs export examples/tropical-coast --out output/coast-play --platform playable --no-aot
node examples/tropical-coast/tools/preview.mjs output/coast-play output/air-gl output/Tropical-Coast.html
node examples/tropical-coast/tools/verify-preview.mjs output/Tropical-Coast.html output/check controls
node examples/tropical-coast/tools/verify-preview.mjs output/Tropical-Coast.html output/check-gl hardware
```

请打开第二条命令生成的 HTML。首次打开只显示三个机位的渲染截图，选择“启动 3D”并确认才加载引擎。预览固定高画质，在窗口实际像素下绘制，最高 1440 × 900，限制到每秒 30 帧。首次编译可能超过一分钟。等待期间保持显示截图和进度，超时 120 秒后自动退出。按 Esc、点击停止或切换到后台都会卸载游戏。离线包按桌面浏览器设计，体积超过广告平台的可玩广告上限。

`controls` 只检查静态页面、取消和后台退出。`hardware` 会启动完整的 WebGL2 渲染，等 GPU 空闲时再运行。也可指定 `software` 用 SwiftShader 检查启动与退出，耗时不代表真实显卡表现。
