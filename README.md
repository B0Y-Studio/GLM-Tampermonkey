# GLM Coding Plan 抢购助手

> 智谱 GLM Coding Plan 月度套餐抢购自动化工具。Tampermonkey 油猴脚本 + 本地 OCR 服务。

[![version](https://img.shields.io/badge/version-v10.7--manual-orange)]()
[![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-blue)]()
[![python](https://img.shields.io/badge/python-3.8%2B-blue)]()

---

## 🎯 这是什么

智谱 GLM Coding Plan（连续包月 Max / Lite）抢单辅助：
1. ⏰ 准点监控订阅页面（`platform.bigmodel.cn`）
2. 🪟 自动弹出验证码弹窗
3. 🖼️ **手动按 F9** → 截图 + 本地双引擎 OCR（ddddocr + PaddleOCR server）+ 自动点击
4. ✅ 自动点确认按钮 → 提交订单 → 走支付宝

**OCR 引擎在子项目 [B0Y-Studio/GLM-OCR](https://github.com/B0Y-Studio/GLM-OCR)**（单独部署为独立服务）

---

## 📦 项目结构

```
GLM-Tampermonkey/                          ← 本仓库
├── GLM-Coding-Plan.user.js                # 油猴脚本（v10.7-manual）
├── README.md                              ← 你正在看
├── requirements.txt                       # Python OCR 服务依赖（与 GLM-OCR 同步）
├── install.cmd                            # Windows 一键安装 Python 依赖
└── start.cmd                              # Windows 一键启动 OCR 服务

GLM-OCR/                                   ← 子项目（见 B0Y-Studio/GLM-OCR 仓库）
└── captcha_server.py                      # FastAPI OCR 后端（v1.2 并行 OCR）
```

---

## 🚀 完整安装步骤

### 前置
- Python 3.8+（推荐 3.11）
- Chrome / Edge / Firefox + Tampermonkey 扩展

### 第 1 步：装 Python 依赖

```powershell
# 进入此仓库目录
cd GLM-Tampermonkey

# 双击或 PowerShell 运行
.\install.cmd
# 等 5-10 分钟（下载 ddddocr + paddlepaddle + paddleocr + 模型 ~500MB）
```

或者手动：
```bash
pip install -r requirements.txt
```

> ⚠️ 装完后第一次跑 PaddleOCR 会再下载中文模型到 `%USERPROFILE%\.paddleocr\whl\`（约 100MB）。

### 第 2 步：装 server 模型（可选，提升精度）

如果想要 PaddleOCR 精度更高的 server 模型：

```powershell
# PowerShell
$dst = "$env:USERPROFILE\.paddleocr\whl_server"
mkdir $dst -ErrorAction SilentlyContinue
cd $dst

curl -O https://paddleocr.bj.bcebos.com/PP-OCRv4/chinese/ch_PP-OCRv4_det_server_infer.tar
curl -O https://paddleocr.bj.bcebos.com/PP-OCRv4/chinese/ch_PP-OCRv4_rec_server_infer.tar

tar -xvf ch_PP-OCRv4_det_server_infer.tar
tar -xvf ch_PP-OCRv4_rec_server_infer.tar
```

会得到：
```
%USERPROFILE%\.paddleocr\whl_server\
├── ch_PP-OCRv4_det_server_infer\    # 推理模型（108MB）
└── ch_PP-OCRv4_rec_server_infer\    # 识别模型（88MB）
```

> 不装 server 模型也能跑（只用 mobile 模型）。server 模型精度高 ~2-5%，对艺术字和浅色背景字符有明显优势。

### 第 3 步：启动 OCR 服务

```powershell
# 双击或命令行
.\start.cmd
```

> 启动后访问 http://127.0.0.1:8765/health 看返回 `{"ocr_engine_b": "server+mobile"}` 就绪。

> ⚠️ **第一次跑会延迟 30-60 秒**：PaddleOCR 模型首次加载。后续单次 OCR ~2-3s。

### 第 4 步：装油猴脚本

1. 浏览器装 [Tampermonkey](https://www.tampermonkey.net/) 扩展
2. 打开本仓库的 `GLM-Coding-Plan.user.js`
3. 全选复制 → Tampermonkey 控制面板 → ➕ 新建脚本 → 粘贴 → Ctrl+S 保存
4. 验证：顶部应显示 `@version 10.7-manual`

---

## 🎮 快捷键

| 按键 | 作用 |
|---|---|
| **F10** | 切换 OCR 总开关（默认 off，开启后状态条显示"手动模式已启用"）|
| **F9** | **核心操作** —— 刷新验证码图 + OCR + 自动点击（每次手动触发，绝不自动跑）|
| **F11** | 检查 OCR 服务健康度 |

---

## 🧠 工作流（v10.7-manual）

```
智谱页面订阅
   ↓
准点监控 tick（不变，订阅辅助是 Tampermonkey 主功能）
   ↓
弹验证码弹窗（弹窗出现）
   ↓
OCR 看到弹窗 → 状态条: "手动模式：按 F9 触发识别"   ← 等待你按 F9
   ↓                                     ▲
你按 F9 ─────────────────────────────────┘
   ↓
刷新验证码图（换张新的）
   ↓
ddddocr + PaddleOCR server 并行 OCR（~2.5s）
   ↓
投票 / fallback → 取出 click_coords（≤ 3 字）
   ↓
依次 click（最多 3 次硬限，超出截断）
   ↓
自动点"确定"按钮（可选，AUTO_CLICK_CONFIRM）
   ↓
弹窗消失 / 跳支付页
```

---

## 🛡️ v10.7 防累加点击的设计

旧版本（v10.4-v10.6）因为自动轮询 + 自动 retry，导致同一张图被多次点 6-9 次。v10.7 重构后：

- ❌ **取消** 80ms setInterval 自动轮询
- ❌ **取消** MutationObserver 自动触发
- ❌ **取消** 自动 retry（最多 N 次刷图重试）
- ❌ **取消** 自动 tryRefreshCaptcha（脚本主动刷图）
- ✅ **保留** F9 触发 OCR
- ✅ **保留** 单图 click 硬限（`MAX_CLICKS_PER_IMAGE = 3`）
- ✅ **保留** AUTO_CLICK_CONFIRM（成功后自动点确定）

**结论**：
- 弹验证码时脚本**完全静默**
- 只在你按 F9 时触发一次 OCR + 一次 click cycle
- 重复点击 bug **不可能再发生**（没有 race 入口）

---

## 🧪 油猴脚本配置项

进 Tampermonkey 菜单 → ⚙️ 打开配置面板：

| 配置 | 默认 | 说明 |
|---|---|---|
| AUTO_RECOGNIZE | `false` | OCR 总开关（F10 切换）|
| AUTO_CLICK_CONFIRM | `true` | OCR 成功后自动点"确定"按钮 |
| CAPTCHA_SERVICE_URL | `http://127.0.0.1:8765` | 本地 OCR 服务地址 |
| MAX_CLICKS_PER_IMAGE | `3` | 单张验证码最多点 3 次（防累加）|
| HOTKEY_TOGGLE_RECOGNIZE | `F10` | 切换 OCR |
| HOTKEY_RETRY_CAPTCHA | `F9` | 手动触发 OCR |
| HOTKEY_CHECK_SERVICE | `F11` | 检查 OCR 服务 |

---

## 🔧 故障排查

### /health 报 `not_loaded_yet`
PaddleOCR 还没首次调用。只需要打一次 `/recognize` 触发懒加载，等 30s。

### OCR 失败率高（>40%）
- 确认 server 模型装了（看 `/health` 返回 `server+mobile`）
- 把失败样本保存到 `captcha_debug/`，看是不是 prompt 文字有杂字符（"请依次点击"被 OCR 一起进了目标字）
- 如提示"字符未匹配"，说明 prompt 含 prompt 之外字符 → 检查油猴端 `extractPromptChars` 过滤逻辑

### 点击没反应
- 弹验证码时必须按 F10 启用 OCR
- 看 Tampermonkey console 是否报错（`Inspect Element` → Console）
- 单图 click 硬限触发？看状态条是否显示"已达上限 N 次 click"

### 服务挂在某个 PaddleOCR 调用
PaddleOCR 是单线程 CPU bound，**并发调用可能互锁**。多 tab 同时请求时需要注意 CPU 占用。

---

## 📚 版本历史

### v10.7-manual（当前）
- **完全手动**：进弹窗不自动 OCR，只有 F9 触发
- 取消 setInterval 自动轮询 + MutationObserver 触发
- 取消自动 retry + tryRefreshCaptcha
- 保留单图 click 硬限 `MAX_CLICKS_PER_IMAGE = 3`

### v10.6.3
- 加 click 硬限（每图 ≤ 3 次），保留自动 retry 3 次

### v10.6.2
- 加入自动点"确定"按钮

### v10.6.1
- F9 = 刷新验证码 + 重新识别（同图重试→换图）

### v10.6
- 双引擎集成 (ddddocr + PaddleOCR server)
- 并行 OCR (mobile + server) 节省 50% 时间

### v10.5 / 10.4
- 初版 PaddleOCR 集成

---

## ⚠️ 已知限制

1. **GLM 验证码字体花哨、字符艺术化变形**：通用 OCR 模型对 `袂`/`色` 等少数字识别 0%。需要专门训练。
2. **服务端是单 GPU/CPU**：并发性能有限，5 个 tab 同时请求会排队
3. **Tampermonkey 编辑器锁文件**：编辑后必须 Ctrl+S 保存生效
4. **PaddleOCR numpy 2.x 兼容**：必须 `numpy<2.0`（requirements.txt 已锁）

---

## 📂 相关项目

- **[GLM-OCR](../GLM-OCR)** — OCR 后端（Python FastAPI）作为独立项目
- **[原始 GLM 抢购脚本](https://update.greasyfork.org/scripts/572157)** — 旧版油猴脚本（含订阅主流程）

---

## 📜 License

本仓库基于 GNU GPLv3。
