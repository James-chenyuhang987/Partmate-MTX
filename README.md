# 声伴 PartMate

**简体中文** · [English](README.en.md)　|　James Chen · [MIT 许可证](LICENSE)

## 🏆 MTX 2026 青少年腾讯音乐科技项目

| 获奖者 | 奖项 |
| --- | --- |
| 声伴 PartMate | **最具创新力作品** |
| PartMate 团队 | **最具创新力小组** |

声伴是一款合唱分声部陪练工具。团员可以先跟着自己的声部唱，再逐步减弱引导音，最后只听其他声部，试试能否唱稳自己的旋律。指挥可以从逐小节热力图中找出大家容易出错的段落，安排下一次合排。

## 用《送别》试唱四小节

1. 输入名字，进入「团员练习端」。点击「加载《送别》」，从女高音、女低音、男高音和男低音中选一个声部。也可以导入自己的 MusicXML 乐谱（`.xml`、`.musicxml`、`.mxl`）。
2. 戴上耳机，允许浏览器使用麦克风。第一次使用时，点击「延迟校准」，跟着提示音拍手 8 次，尤其是使用蓝牙耳机时。
3. 点击「开始跟唱」。唱完后，在「练习反馈」中对照乐谱查看音准、起唱时机和节奏，找出漏唱或被其他声部带跑的位置。
4. 进入「专项练习」重唱薄弱片段。也可以点击乐谱跳到指定小节，按住 **Shift** 依次点击起止小节，循环练习这一段。
5. 从「全引导」切换到「弱引导」，再做「无引导复测」。复测会恢复原调、原速，静音自己的声部。音准命中率达到 **70%** 即通过，每次采样与目标音相差不超过 50 音分算命中。

## 本地运行

建议使用 Node.js 22 和 npm。在项目根目录运行以下命令。

```bash
npm ci
npm run dev
```

打开 [http://localhost:5173](http://localhost:5173) 或终端显示的地址。示例曲目、MusicXML 导入、跟唱评分和专项练习都能在浏览器中运行，无需 API 密钥。

### 指挥端、扫描导入与 AI 点评

保留前端进程，在另一个终端运行 `npm run omr`。Vite 会将 `/api` 请求转发到本机的 8017 端口。

- **指挥分析端**按曲目和声部汇总团员的逐小节成绩。指挥可以查看热力图，回听团员主动提交的录音。
- **扫描导入**支持 PDF 和照片。服务依次检测 Audiveris、通过 `uvx` 运行的 homr 和 oemer。多页 PDF 建议使用 Audiveris。识别后请导出 MusicXML，用 MuseScore 校对，再重新导入。谱面上的错音会直接影响评分。
- **AI 点评**可解释练习结果。要启用它，请在启动服务前将 [`.env.example`](.env.example) 复制为 `.env`，填写模型配置和 API 密钥。评分与专项练习由本地规则生成。

**和声工坊**使用独立的 [Python 服务](harmony/README.md)，需要将 `/harmony/` 请求转发到该服务。它可以从歌曲中分离主唱、编排和声，导出完整混音和纯和声轨。

## 录音与成绩

- **本机录音**按名字保存在当前浏览器的 IndexedDB 中。「个人项目」支持回听、导出和删除。每人最多保留 60 遍、共 400 MiB，超出任一限制时会先删除最旧的录音。清除浏览器数据前请先导出要保留的录音。
- **提交录音**需要在「练习反馈」中点击「提交给指挥」。跟唱录音默认只保存在本机。
- **练习成绩**在服务可用时自动上报，包括名字、曲名、声部和逐小节得分。移调练习不计入历史，也不上报。名字用于区分练习记录，无需密码，共用设备时可在首页「切换用户」。

## 开发与测试

运行 `npm test` 执行单元测试，运行 `npm run build` 检查 TypeScript 类型并构建前端。

如果在 Node.js 26 下遇到 `localStorage` 相关测试失败，可在 macOS 或 Linux 上运行 `NODE_OPTIONS=--no-experimental-webstorage npm test`。

| 目录 | 用途 |
| --- | --- |
| [src/score](src/score/) · [src/pitch](src/pitch/) | 解析乐谱，用 pitchy 实时检测麦克风音高 |
| [src/scoring](src/scoring/) · [src/rhythm](src/rhythm/) · [src/practice](src/practice/) | 定义评分标准、分析节奏、生成专项练习 |
| [src/profile](src/profile/) · [src/conductor](src/conductor/) | 管理本机录音、展示指挥端热力图 |
| [src/vendor/sing-attune](src/vendor/sing-attune/) | 播放引擎、谱面光标、乐句分析 |
| [server](server/) | 处理扫描导入、成绩上报、录音提交和 AI 点评 |

## 署名与许可

© 2026 **James Chen**。本项目的原创代码采用 [MIT 许可证](LICENSE)。

第三方代码和素材保留各自的许可，包括 [sing-attune](https://github.com/leonarduk/sing-attune)（Apache-2.0）和 FluidR3_GM 钢琴音色（CC BY 3.0）。完整署名见 [NOTICE](NOTICE)。
