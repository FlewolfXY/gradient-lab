# 给接手这个仓库的 Agent

## 这个产品是什么

Gradient Lab 把一幅画读成一首**可以继续改**的小曲，给会画画、不懂乐理的人。判断一个改动好不好，先问三件事：

1. 第一次点画面的那十秒，是不是更好听、更好看了？
2. 用户能不能更容易地“留住喜欢的，改掉其余的”？改一处会不会意外重写别处？
3. 画面与声音的对应，是不是仍然能用画画的人的话一句说清？

不要把它做成随机音乐按钮、参数面板墙、或需要注册和后端的服务。界面文案用中文，用颜色、明暗、笔触、主角、底色这些词；乐理词（调、和弦、级数）只出现在解释里。

## 三条不变量（有测试守着）

1. **存下来的音符是事实源**（`piece.parts`）。生成器（`compose.js`）只是往“没留住（`bars[b].lock`）、没手改（`hand[role][b]`）”的小节里写的工具。打开存档、换读法、换调，都不能重写用户留下的东西。新增任何“重新生成”路径，都走 `writeBars` / `changeReading`，不要直接调 `composeBar` 覆盖 `parts`。
2. **改一处只动一处。** `composeBar(plan, bar, role, variation, tweak)` 是纯函数，不依赖相邻小节的实际音符（旋律用 `plan.anchor` 接缝）。给生成器加东西时保持这一点，否则“换个说法”会波及邻居。
3. **确定性。** 同样的像素 + 同样的选择 = 同样的音符；随机数只来自 `hashInts(seed, bar, variation, …)`。分享链接靠这一点重现曲子。**任何会改变已有输入的输出的编曲改动，必须提升 `piece.js` 里的 `ARRANGER_VERSION`**（链接会提示“来自旧版读法”；小曲集和工程文件存的是音符，不受影响）。坐标一律保留到千分位（`normalizePoint`），不要引入未取整的坐标。

另外：

- 外来数据（工程文件、链接、IndexedDB 里的旧存档）只能经 `normalizePiece` / `decodeShare` 进入，它们负责裁剪和丢弃一切不认识的字段。
- 每个改乐谱的操作返回新的 piece，不原地修改；撤销历史直接持有旧对象。
- 现场播放和离线导出共用 `buildMix` + `fire`，不要给其中一边单独加效果。
- 没有构建步骤、没有运行时依赖、不发网络请求、不上传用户图片。要打破其中任何一条，先问作者。

## 常用命令

```bash
npm test                                             # 必跑。纯 node，不需要安装
python3 -m http.server 8080                          # 本地看（仓库根目录就是站点）
tools/sync-pages.sh                                  # 改了站点文件后同步 docs/，Pages 发布的是这一份
NODE_PATH=<含 puppeteer-core 的 node_modules> node tools/e2e.mjs      # 改了交互必跑：25 步真实浏览器操作
NODE_PATH=… node tools/render.mjs /tmp/out native    # 改了音色/混音必跑：响度应在 −16 到 −19 LUFS，峰值低于 −3 dBFS
node tools/music.mjs [ripple|lr|tb|light]            # 改了编曲先看这个：四幅画的调、和弦、旋律与统计
```

`tools/` 里的探针需要本机有 Chrome 和（部分）ffmpeg；`puppeteer-core` 故意不写进 `package.json`，应用本身零依赖。

## 改不同部分时要知道的

- **编曲**（`src/core/compose.js`, `harmony.js`）：先保证“在调上、好唱”的硬规则（`tests/music.test.mjs` 对四幅画 × 六种读法逐一检查），再谈表达。改完用 `tools/music.mjs` 读一遍旋律：重复音比例、级进比例、有没有两个音来回晃。
- **音色**（`src/audio/voices.js`）：每个音色是 `play(ac, out, note)`，自己负责停掉自己的节点。新音色加进 `TIMBRES` 和 `TIMBRE_SHELF`，在 `exporters.js` 的 `GM_PROGRAM` 里给一个 MIDI 音色号。没人能替你听：至少用 `tools/render.mjs` 看响度、四个频段和频谱图，并在交接说明里写明“未经人耳确认”。
- **舞台**（`src/stage/stage.js`）：每一种画面效果都要对应一件音乐上的事（读到哪里、哪个音、哪种颜色）。不要加纯装饰的动效。新读法只需要在 `field.js` 里给出一个标量场，着色器不用动。
- **界面**（`src/ui/`）：`app.js` 是唯一的状态持有者，改乐谱一律走 `commit(piece, ctx, key?)`（`key` 相同的连续手势合并成一步撤销）。桌面和 860px 以下的手机布局都要看；`tools/e2e.mjs` 里有手机一步。
- **存储**（`src/store/db.js`）：只有两个东西——台上的这首（`kv/session`）和小曲集（`pieces`）。改存档格式要给 `PIECE_VERSION` 加一并在 `normalizePiece` 里写迁移，旧存档必须还能打开。

## 提交前

`npm test` 全过；改了交互跑 `tools/e2e.mjs`；在提交说明里写清楚哪些是跑过的、哪些没法在当前环境验证（典型的是：人耳听感、真机性能、Safari/iOS）。
