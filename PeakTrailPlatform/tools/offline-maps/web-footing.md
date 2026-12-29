# 3.2 网页路线更新

在 PeakTrailPlatform 目录运行。输入使用同一批 3.2 地形和已经验收的本地导航包。原始 ZIP、游戏文件、测试轨迹和硬件信息均保存在仓库外。

```sh
python -B tools/offline-maps/export_web_footing.py "$NAVIGATOR_ZIP" data/maps
node tools/build-camp-overviews.mjs "$PEAK_TRAIL_ASSET_ROOT/maps/ascent/27441198" --write
node tools/build-camp-overviews.mjs "$PEAK_TRAIL_ASSET_ROOT/maps/ascent/27441198"
```

第一步需要 NumPy。第二步生成按关打包的总览和清单。第三步只读重建全部 1,040 关，核对每个可达位置的策略是否收敛到营地、体力预算是否满足、总览解压后是否一致。一起提交 `footing.27441198.json`、`footing.27441198.pwo` 以及 `footing/27441198/*.pwc`。保留原始 PWL2 和 PTN3，以便核验地形、版本、方山起跳证据和兼容旧预览。

站点构建时将总览拆成独立的 PWL3 文件。普通地图仅在打开路线时取当前关的总览。实时跟随还会取同关的 PTN3 和 PWC1，由单个 Worker 处理。只有双向、安全的步行边能合并为同一平台。狭窄落脚面额外计入 0.30 秒对位时间，体力仍按动作计费。站稳并观察到回体时才提示贴墙。网页没有游戏碰撞检测或本地键盘输入。未验证的邻近站位只作候选，禁止跨越断开的地形补线。

物资点采用独立的分图 gzip 文件，清单中的字节数和 SHA-256 均对应解压后的 UTF-8 原文。旧版未压缩分图仍可读取。正式发布前应检查中英文界面、跟随切换、离开平台与取消导航，并运行仓库的 Web 发布检查。
