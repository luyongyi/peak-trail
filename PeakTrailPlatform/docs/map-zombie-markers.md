# 森蕈小僵尸预设点

当前 `26542162`（3.1.0）地图标记增加 `animal-mushroom-zombie`。它与水豚同属
“生物位置”，在手动浏览地图时默认显示，可单独关闭。房间导航隐藏这些候选点和预设红圈。标记名称是网站说明“小僵尸预设点”，不是
游戏本局存活敌人的列表。点位来自 `MushroomZombieSpawner` 的原生世界坐标，
不从地形网格、蘑菇外观或录像路线猜测位置。

已核查当前 **208 张地图**：其中 **104 张森蕈有 5,062 个预设点**，
每张 39–96 个；另外 104 张地图没有这些预设点。所有点均启用随机筛选，
没有重复位置或重复组件 ID。

## 圆圈的含义

当前 `MushroomZombie` prefab 的序列化 `distanceBeforeWakeup` 为 **20 米**。
红圈位于预设点高度，半径为 20 个 Unity 世界米，是唤醒距离的**水平参考**，
不是“进入圆圈一定触发”的承诺，也不是追击范围。实际 Sleeping 判断还要求：

- 玩家与僵尸两个 `Character.Center` 的三维距离满足阈值。
- 玩家头部朝向与僵尸方向夹角满足 `lookAngleBeforeWakeup = 60°`。
- 游戏的 `TerrainMap` 视线检测通过。

玩家高低差会缩小实际水平覆盖范围，地形遮挡也会阻止唤醒。朝向条件属于玩家，
所以网页不画以僵尸朝向为轴的固定扇形。进入追击状态后的行为不由这个圆界定。
代码中的字段初始化默认值与 prefab 序列化值不同；半径使用后者。

## 生成条件

`MushroomZombieSpawner.Start` 先检查 `Ascents.shouldSpawnZombie`：
`Hazard_Zombies` 必须开启且 `currentAscent >= 0`。`cullRandomly` 为真时，
每个候选点的保留阈值是 `0.333`。保留点在玩家进入 prefab 的
`distanceToEnable = 40` 米范围后具备生成条件，由房主实际生成。

因此静态地图能完整列出预设候选点，但不能单凭这些资源确认本局随机保留了
哪些点、哪些已生成、移动或死亡。网页不把 40 米生成距离画成 20 米警戒圈，
也不把候选点数量显示为当前敌人数。
标记锚点是出生 Transform，角色中心与后续移动位置可能不同。原生 NPC
管理器当前序列化上限为 1；这是 NPC 生成管理配置，不是玩家转化或 Mod
介入后整个房间所有僵尸的数量保证。

## 数据归属与发布

`data/maps/hazards.26542162.json` 单独保存当前构建的调查，绑定每张地图的
`mapPackId`、`sceneName`、`mapSlot`、原场景 SHA-256 和每层几何 SHA-256。
每个点记录原组件、Transform、prefab 身份与条件；顶层记录当前游戏代码和
资源证据。解包缓存目录名不构成版本证据，原场景摘要必须逐图匹配当前清单。

`tools/lib/map-loot-source.mjs` 在验证既有地图物资来源后合并同构建调查，
发布为原有 `loot/<build>/<mapPackId>.json` 分片。网页只加载选中的地图，
不会下载全图库僵尸总表。旧版地图几何的等价证明不授权套用旧版敌人规则；
没有本构建调查时保留原有水豚与物资，不猜测补齐。

同章、同层且水平圆相交的点，整组高度跨度不超过 6 米时，红圈合为圆并集的
外轮廓。内部交叉弧去掉，孤立点及不同高度层分开；不使用扩大警戒范围的
包围圆或凸包。外轮廓位于组内平均高度，仅为水平距离参考。
轮廓合入共享几何，仍只增加两个绘制批次（正常可见及弱遮挡参考），
不为每个僵尸创建独立材质。图标复用当前游戏导出的头像，所有点共用一次
按需纹理请求。来源记录在 `web/src/map-markers/mushroom-zombie-source.json`。
圈和图标随章节、类型和总开关过滤，销毁时释放资源。默认相机取景不因
20 米圈外沿扩大，避免把整关视角再次拉远。

头像中的蘑菇按原生 `W/Peak_GroundTransition` 分层颜色、`_Tint` 和顶点色
合成，修正只读取白色基础色导致的灰白外观。该烘焙限定于当前构建和已核验的
材质、Shader；头像使用中性预览光照，保留游戏皮肤与表情。代表关卡内嵌
prefab 的材质参数和 Shader 程序已与资源 prefab 对照，蘑菇子节点没有
额外的运行时染色组件。

## 本局实际僵尸

静态预设点与在线实体分开。采集器的 `zombieProjectionVersion: 1`、`zombies`
完整快照来自实际 `MushroomZombie` Instantiate、角色髋部位置同步、原生状态
RPC 和 Destroy；新场景会清空旧实体。网页通过独立 `onWorld` 回调转换为已有
`world_snapshot` 时间轴。房间导航在首次观测到唤醒或活动状态后显示原生蘑菇头像；已生成但尚未观测到激活的个体保持隐藏。

状态分为未激活、已激活、已死亡、状态待同步。只有通过原生出生时间和接收时间
窄窗口确认刚生成的 NPC，才可用游戏确定的初始 Sleeping 状态；晚加入收到的
缓存出生包不能证明当前状态。后续以真实状态 RPC 为准，不能用距离或缺少激活
包推断睡眠。已激活个体在重新休眠、离开玩家预警距离或暂停位置同步时，持续显示最后观测到的位置。确认死亡后立即移除头像、位置标记和预警；活体直接销毁或切换场景时也会移除。同一编号的新个体需要独立观测到激活，未曾获得位置的个体不绘制。回拨时间轴按当时的状态显示。

采集到游戏同步的选敌动作时，已激活的小僵尸旁会显示“最近锁定”和该队员昵称。游戏会在部分情况下自行清除目标，晚加入也可能错过之前的选敌。导航只显示同一只僵尸最近一次明确选中的队员；观测到换人、解除锁定或目标离场时更新。命中与伤害需要独立证据。

只读重建命令（`--cache` 是通过当前 bundle/逐文件摘要验证的私有解包缓存）：

```powershell
python PeakTrailPlatform/tools/offline-maps/export_zombie_hazards.py --game '<PEAK 安装目录>' --cache '<私有 maps 缓存>' --catalog PeakTrailPlatform/data/maps/catalog.json --manifests PeakTrailPlatform/data/maps/verified-builds/26542162/manifests --receipt PeakTrailPlatform/data/maps/verified-builds/26542162/equivalence.json --output PeakTrailPlatform/data/maps/hazards.26542162.json
```

## 验证范围

自动检查覆盖数据身份、真实全图库调查、随机候选语义、半径与原 prefab 字段
一致性、跨章节筛选、已有水豚/物资保持、一个 Z 轴镜像、世界高度缩放、圈半径
变化、纹理复用及 GPU 资源释放。实景预览使用原始 Roots GLB 和发布分片，
不启动游戏或进入玩家房间。
