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
- **崖壁和滩面**　`Limestone escarpment` 是带退凹崖脚的网格，`Beach and submarine shelf` 是连续的地形。水区从地形读取水深和岸线。改动海岬轮廓时，请在 [coast.mjs](./tools/coast.mjs) 中调整断面和海床后一起重新生成。单独移动崖壁网格会使浪线与崖脚错位。
- **岩石和植被**　`Fallen blocks` 收纳崖底碎石。`Coastal scrub` 用 `PlacedFoliage` 保存三种色调的灌木，使用两级叶簇网格。可在 [scrub.mjs](./tools/scrub.mjs) 修改叶形和密度，在 [coast.mjs](./tools/coast.mjs) 修改分布。
- **水面**　`Open ocean` 控制浪高和衰减深度，`Reef and breakers` 控制浪向、碎浪和飞沫。在 [lagoon.esmaterial](./assets/materials/lagoon.esmaterial) 调整吸收、粗糙度和泡沫。`u_surfTrail` 从 0 调到 1，可观察碎浪间的白水如何填充浅滩。高档下，单相机俯视海洋时，局部波浪和飞沫的计算范围随视线落点移动。

## 重建和检查

以下命令从 Estella 仓库根目录运行，需要仓库依赖、已构建的 SDK、Web 运行时和 Playwright Chromium。直接打开工程无需运行生成器。

**重建会覆盖场景、网格、材质和纹理。** 生成器保留已有的资源 UUID。若要保留手动调整，请先备份工程或把改动同步到生成脚本。

```powershell
node examples/tropical-coast/tools/build.mjs
node tools/asset-meta.js examples/tropical-coast --check
node pipeline/bin/estella.mjs export examples/tropical-coast --out output/coast --platform web
node examples/tropical-coast/tools/verify.mjs output/coast output/coast-webgpu webgpu full
node examples/tropical-coast/tools/verify.mjs output/coast output/coast-webgl2 webgl2 full
```

验证脚本只启动无头浏览器。它检查实际渲染后端、着色器和资源加载、三个机位、镜头移动与画质切换。两张同机位相隔 30 帧的画面用于检查海面碎光和浅滩变化。每次验证都会在指定目录保存 PNG 和 `report.json`。不支持指定后端时会报错。

`full` 使用 1440 × 900 画布。每次计时在固定航拍机位连续测 5 组，每组步进 6 帧，模拟步长为 1/60 秒。用 WebGPU 队列完成信号或 WebGL2 单像素读回等待 GPU，取每组平均帧耗时的中位数。记录包含 CPU、GPU 及同步等待，不含截图。前后两次高档采样分别为 `highEarly` 和 `high`，随后依次测中档和低档。设备提供时间戳时，`gpuGraphMs` 还会列出最近已完成的渲染图耗时，仅涵盖图内 GPU 工作，不能换算为游戏帧率。

`bench` 保持航拍机位并跳过切换检查，`quick` 只在 960 × 600 拍摄首个机位。比较改动前后的耗时时，在同一台机器上使用相同的后端、分辨率、画质和测试模式，并留意其他程序对显卡的占用。
