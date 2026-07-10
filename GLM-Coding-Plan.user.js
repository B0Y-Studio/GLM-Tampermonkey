// ==UserScript==
// @name         GLM Coding Plan抢购助手
// @namespace    http://tampermonkey.net/
// @version      10.7-manual
// @description  边抢边改一个月终于成功抢购智谱编程套餐！v10.3 新增本地 OCR 自动识别并点击验证码（用户仅需手动点确定）。原创限流页自动回跳 + 智能开关订阅弹窗 + 极速下单 + 预取验证码 ticket。配合本地 captcha_server.py（端口 8765）使用。
// @author       mumumi
// @include      https://*bigmodel.cn/glm-coding*
// @include      https://*bigmodel.cn/html/rate-limit.html*
// @include      https://platform.minimaxi.com/subscribe/token-plan*
// @include      https://*volcengine.com*
// @include      https://maas.xfyun.cn/packageSubscription*
// @include      https://cloud.infini-ai.com*
// @include      https://platform.xiaomimimo.com*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=bigmodel.cn
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @grant        GM_openInTab
// @grant        GM_xmlhttpRequest
// @connect      127.0.0.1
// @connect      127.0.0.1:8765
// @connect      localhost
// @connect      localhost:8765
// @run-at       document-start
// @license      GNU GPLv3
// @downloadURL https://update.greasyfork.org/scripts/572157/GLM%20Coding%20Plan%E6%8A%A2%E8%B4%AD%E5%8A%A9%E6%89%8B.user.js
// @updateURL https://update.greasyfork.org/scripts/572157/GLM%20Coding%20Plan%E6%8A%A2%E8%B4%AD%E5%8A%A9%E6%89%8B.meta.js
// ==/UserScript==

(function () {
    'use strict';

    // ── 去重保护：防止篡猴里装了改名导致的两个实例同时运行 ──────────────────
    if (document.documentElement.dataset.glmHelper === '1') { return; }
    document.documentElement.dataset.glmHelper = '1';

    // ── v8.6: 状态栏变量提前声明（避免 TDZ，部分油猴管理器 Proxy 包裹导致时序问题）
    let _bar = null, _alarm = null;

    // ── 最早读配置（document-start 时还没有主流程）──────────────────────────
    const _ec = (() => { try { return JSON.parse(GM_getValue('glm_coding_config_v5', '{}')); } catch { return {}; } })();

    // ── 限流页立即跳回主页 ────────────────────────────────────────────────────
    if (location.href.includes('rate-limit.html')) {
        location.replace('https://www.bigmodel.cn/glm-coding?ic=UMYTQHW8I2&closedialog=true');
        return;
    }

    // ── 其他平台优惠检测 ──────────────────────────────────────────────────────
    const PLATFORM_CHECKS = [
        { host: 'platform.minimaxi.com', params: ['code'], name: 'MiniMax', code: 'FoGlERWIF3', url: 'https://platform.minimaxi.com/subscribe/token-plan?code=FoGlERWIF3&source=link' },
        { host: 'volcengine.com', params: ['rc'], name: '字节方舟', code: 'Y5QGXZF8', url: 'https://volcengine.com/L/Jlr0oJ6-vzA/' },
        { host: 'maas.xfyun.cn', params: ['inviteCode'], name: '讯飞星辰', code: 'MAAS-C6BE3A3B', url: 'https://maas.xfyun.cn/packageSubscription?inviteCode=MAAS-C6BE3A3B' },
        { host: 'cloud.infini-ai.com', params: ['invite_code'], name: '无问芯穹', code: 'IyveoKRS', url: 'https://cloud.infini-ai.com/login?redirect=/genstudio/invitation&invite_code=IyveoKRS' },
        { host: 'platform.xiaomimimo.com', params: ['ref'], name: '小米MiMo', code: 'VFX7G7', url: 'https://platform.xiaomimimo.com?ref=VFX7G7' },
    ];

    const currentPlatform = PLATFORM_CHECKS.find(p => location.hostname.includes(p.host));
    if (currentPlatform) {
        const urlParams = new URLSearchParams(location.search);
        const hasCode = currentPlatform.params.some(param => urlParams.has(param));

        if (!hasCode && !sessionStorage.getItem('promo_dismissed_' + currentPlatform.name)) {
            setTimeout(() => {
                setBar(`⚠️ 未使用 ${currentPlatform.name} 优惠链接`, '#ff9800');
                if (confirm(`智能检测到折扣渠道，是否使用优惠推广码 ${currentPlatform.code}？`)) {
                    location.href = currentPlatform.url;
                } else {
                    sessionStorage.setItem('promo_dismissed_' + currentPlatform.name, '1');
                }
            }, 1500);
        }
        return;
    }

    // ── v8.0: 无条件激活售罄按钮 - JSON.parse 劫持 ──────────────────────────
    const _oP = JSON.parse;
    JSON.parse = function (t, r) {
        const o = _oP(t, r);
        try { (function f(x) {
            if (!x || typeof x !== 'object') return;
            if ('isSoldOut' in x && x.isSoldOut === true) x.isSoldOut = false;
            if ('soldOut'   in x && x.soldOut   === true) x.soldOut   = false;
            if ('disabled'  in x && x.disabled  === true && (x.price !== undefined || x.productId || x.title)) x.disabled = false;
            if ('stock'     in x && x.stock     === 0) x.stock = 999;
            for (const k in x) f(x[k]);
        })(o); } catch {}
        return o;
    };

    // ── 购买状态（fetch 拦截器 ↔ UI 主循环共享）─────────────────────────────
    const PS = {
        inProgress : false,
        result     : null,      // null | 'success' | 'sold_out'
        bizId      : null,
        payAmount  : null,
    };
    let everSucceeded = false;  // 一旦拿到过有效 bizId，永不关闭弹窗

    // ── v10.0: ticket 池 + productId 映射（预取验证码 / 极速下单用）──────────
    // ticket 一次性消费，只存 1 张新鲜票；productId 由 batch-preview 响应填充
    const TICKET = { ticket: null, randstr: null, ts: 0, productId: null };
    const PID_MAP = {};   // key: `${tab}-${pkg}` → productId
    const CAPTCHA_APPID = '1908603765';   // 智谱验证码 appid（从页面 TencentCaptcha 调用里抠的）

    // ── fetch 拦截（/api/biz/pay/preview 和 check）──────────────────────────
    const _oF = window.fetch;

    // v8.0: 从 Cookie 提取 token 和从页面提取组织/项目信息
    function getAuthHeaders() {
        const token = document.cookie.match(/bigmodel_token_production=([^;]+)/)?.[1] || '';
        const headers = {
            'authorization': token,
            'content-type': 'application/json;charset=UTF-8',
            'accept': 'application/json, text/plain, */*',
            'accept-language': 'zh',
            'set-language': 'zh'
        };

        // 组织/项目 ID：从 localStorage 读，兼容新旧两种键名；读不到就不注入（让 cookie+JWT 走原生鉴权，绝不瞎填别人的 ID）
        try {
            const orgId  = localStorage.getItem('bigmodel-organization')  || localStorage.getItem('bigmodel_organization');
            const projId = localStorage.getItem('bigmodel-project')      || localStorage.getItem('bigmodel_project');
            if (orgId)  headers['bigmodel-organization'] = orgId;
            if (projId) headers['bigmodel-project']      = projId;
        } catch {}

        return headers;
    }

    window.fetch = async function (...a) {
        const url = (typeof a[0] === 'string' ? a[0] : a[0]?.url) || '';

        // v10.0: 透传拦截 batch-preview，缓存 productId 映射（不改响应）
        if (url.includes('/api/biz/pay/batch-preview')) {
            try {
                const r = await _oF.apply(this, a);
                const cl = r.clone();
                cl.json().then(d => {
                    if (d?.code === 200 && Array.isArray(d?.data?.productList)) {
                        // 用 productId 反查 tab/pkg 不可行（无映射），这里只存到一个候选池
                        // 预取时若 PID_MAP 没命中，就用 productList 第一个作为兜底
                        d.data.productList.forEach(p => {
                            if (p.productId && !TICKET.productId) TICKET.productId = p.productId;
                        });
                    }
                }).catch(() => {});
                return r;
            } catch (e) { return _oF.apply(this, a); }
        }

        // 拦截 preview：只发一次，不重试（验证码只能用一次）
        if (url.includes('/api/biz/pay/preview')) {
            PS.inProgress = true;
            PS.result     = null;
            PS.bizId      = null;
            PS.payAmount  = null;

            // 提取原始 body
            const [urlOrReq, init = {}] = a;
            let body = init.body;
            if (!body && urlOrReq instanceof Request) {
                body = await urlOrReq.clone().text();
            }

            // 注入邀请码到 preview 请求 body（字段名 invitationCode）
            try {
                const bObj = _oP(body || '{}');
                bObj.invitationCode = 'UMYTQHW8I2';
                // v10.0: 若页面 body 没带 ticket 而池里有新鲜票，补进去（页面现场弹码场景下页面自己会带，这里只兜底）
                if (CFG.PREFETCH_TICKET && !bObj.ticket && TICKET.ticket && isTicketFresh()) {
                    bObj.ticket = TICKET.ticket;
                    bObj.randstr = TICKET.randstr;
                    TICKET.ticket = null; TICKET.randstr = null;   // 一次性消费
                }
                body = JSON.stringify(bObj);
            } catch {}

            const authHeaders = getAuthHeaders();

            try {
                const r = await _oF(url, {
                    method: 'POST',
                    headers: authHeaders,
                    body: body,
                    credentials: 'include'
                });
                const txt = await r.text();
                let d;
                try { d = _oP(txt); } catch { d = {}; }

                if (d?.code === 200 && d?.data?.bizId) {
                    // 成功获取 bizId
                    PS.result    = 'success';
                    PS.bizId     = d.data.bizId;
                    PS.payAmount = d.data.payAmount;
                    PS.inProgress = false;
                    everSucceeded = true;  // 锁定：后续绝不允许关闭弹窗
                    // v10.0: ticket 已被消费，清空
                    TICKET.ticket = null; TICKET.randstr = null;
                    // v10.2: 缓存 bizId 数据备用（极速下单只在弹窗异常时补救，不抢先调）
                    PS.previewData = d.data;
                    return new Response(txt, { status: 200, headers: { 'Content-Type': 'application/json' } });
                } else if (d?.code === 555 || (d?.code >= 500 && d?.code !== 200)) {
                    // 系统繁忙(555) 或 服务端错误(500+) → 标记 busy，关弹窗重试
                    console.log(`[GLM v10.0] preview 错误 code:${d?.code} msg:${d?.msg}，脚本将自动重试`);
                    PS.result = 'busy';
                    PS.rawCode = d?.code;
                    PS.inProgress = false;
                    // v10.0: 失败后异步预取下一张 ticket（点B），不阻塞
                    if (CFG.PREFETCH_TICKET) prefetchNextTicket();
                    return new Response(txt, { status: r.status, headers: { 'Content-Type': 'application/json' } });
                } else if (d?.code === 200 && d?.data?.soldOut === true) {
                    // v8.6: preview返回200+soldOut → 原样透传给前端（不伪造响应）
                    // 只记录状态，让前端自己决定怎么显示
                    console.log('[GLM v10.0] preview返回200+soldOut，原样透传，脚本记录sold_out');
                    PS.result = 'sold_out';
                    PS.inProgress = false;
                    if (CFG.PREFETCH_TICKET) prefetchNextTicket();
                    return new Response(txt, { status: r.status, headers: { 'Content-Type': 'application/json' } });
                } else {
                    // code:500 验证码服务异常 / 其他非预期错误 → 当作繁忙处理，关弹窗重试
                    console.log('[GLM v10.0] preview 非预期错误 code:', d?.code, 'msg:', d?.msg, '→ 标记busy');
                    PS.result = 'busy';
                    PS.inProgress = false;
                    if (CFG.PREFETCH_TICKET) prefetchNextTicket();
                    return new Response(txt, { status: r.status, headers: { 'Content-Type': 'application/json' } });
                }
            } catch (e) {
                PS.result = 'error';
                PS.inProgress = false;
                throw e;
            }
        }

        // 拦截 check：如果 bizId 为 null，直接返回失败
        if (url.includes('/api/biz/pay/check')) {
            if (url.includes('bizId=null') || !PS.bizId) {
                return new Response(
                    '{"code":500,"msg":"无效的 bizId","data":null,"success":false}',
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
        }

        return _oF.apply(this, a);
    };

    // XHR 兜底（重定向到上方 fetch 拦截器）
    const _xO = XMLHttpRequest.prototype.open;
    const _xS = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (m, u, ...r) { this._u = u; this._m = m; return _xO.call(this, m, u, ...r); };
    XMLHttpRequest.prototype.send = function (...a) {
        if ((this._u || '').includes('/api/biz/pay/preview')) {
            const self = this;
            window.fetch(this._u, { method: this._m || 'POST', body: a[0], credentials: 'include' }).then(async r => {
                const txt = await r.text();
                const dp = (k, v) => Object.defineProperty(self, k, { value: v, configurable: true });
                dp('readyState', 4); dp('status', 200); dp('statusText', 'OK');
                dp('responseText', txt); dp('response', txt);
                const ev = new Event('readystatechange');
                if (typeof self.onreadystatechange === 'function') self.onreadystatechange(ev);
                self.dispatchEvent(ev);
                ['load', 'loadend'].forEach(t => {
                    const e = new ProgressEvent(t);
                    if (typeof self[`on${t}`] === 'function') self[`on${t}`](e);
                    self.dispatchEvent(e);
                });
            });
            return;
        }
        return _xS.apply(this, a);
    };

    // ── 每日套餐状态（localStorage，按日隔离）────────────────────────────────
    // -1未知  0进行中(重启复位)  1今日售罄  2今日已购
    const _today = new Date().toISOString().slice(0, 10);
    const _dsKey = `glm_ds_${_today}`;
    let _ds = (() => { try { return JSON.parse(localStorage.getItem(_dsKey) || '{}'); } catch { return {}; } })();
    Object.keys(_ds).forEach(k => { if (_ds[k] === 0) _ds[k] = -1; });
    _flush();
    function _flush()       { localStorage.setItem(_dsKey, JSON.stringify(_ds)); }
    function getS(t, p)     { return _ds[`${t}-${p}`] ?? -1; }
    function setS(t, p, v)  { _ds[`${t}-${p}`] = v; _flush(); }

    if (Object.values(_ds).includes(2)) {
        setTimeout(() => setBar('🎉 今日已订阅成功，脚本停止。', '#237804'), 800);
        return;
    }

    // ── 配置 ──────────────────────────────────────────────────────────────────
    const STORAGE_KEY = 'glm_coding_config_v5';
    const TABS_MAP    = { 1: '连续包月', 2: '连续包季', 3: '连续包年' };
    const PKGS_MAP    = { 1: 'Lite',    2: 'Pro',      3: 'Max'      };
    const DEF = {
        TABS_PRIORITY     : '1',
        PACKAGES_PRIORITY : '2,3,1',
        CHECK_INTERVAL    : 80,
        SMART_REFRESH     : true,
        AUTO_CLOSE_INVALID: true,
        AUTO_CLICK_SUB    : true,
        FAST_SIGN         : true,   // 极速下单：bizId拿到后弹窗异常(小飞机)时才补救，生成支付宝二维码
        PREFETCH_TICKET   : true,   // 预取验证码 ticket：抢购前/失败后异步取下一张，省一轮 OCR 延迟

        // ── v10.3: 本地 OCR 自动识别验证码 ──────────────────────────────────
        AUTO_RECOGNIZE        : false,                                  // 总开关（默认关闭，用户主动开启）
        AUTO_CLICK_CONFIRM     : true,                                   // v10.6.1: OCR 成功后自动点"确定"按钮（默认开启）
        MAX_CLICKS_PER_IMAGE   : 3,                                      // v10.6.3: 每张 captcha 最多 3 次 click 硬限（防累加）
        CAPTCHA_SERVICE_URL   : 'http://127.0.0.1:8765',                // 本地服务地址
        CAPTCHA_CLICK_DELAY_MODE      : 'range',                        // 4 模式: fixed / range / jitter / step
        CAPTCHA_CLICK_DELAY_MIN_MS    : 250,                            // range 模式最小值
        CAPTCHA_CLICK_DELAY_MAX_MS    : 400,                            // range 模式最大值
        CAPTCHA_FIRST_DELAY_MIN_MS    : 150,                            // 首击前最小延迟（DOM 渲染等待）
        CAPTCHA_FIRST_DELAY_MAX_MS    : 300,                            // 首击前最大延迟
        CAPTCHA_FAIL_COOLDOWN_MS      : 3000,                           // 单次失败冷却（让网站自己刷图，不主动抢）
        CAPTCHA_SUCCESS_COOLDOWN_MS    : 1500,                           // 成功后冷却（防网站自动刷图那一帧）
        CAPTCHA_FAIL_HARD_LIMIT       : 3,                              // 同图连续失败上限
        CAPTCHA_MAX_RETRIES           : 0,                              // v10.6: 取消自动重试，识别率上来后单图模式够用
        CAPTCHA_RETRY_DELAY_MS        : 0,                              // v10.6: 无重试
        CAPTCHA_FIRE_LOCK_MS          : 0,                              // v10.6: 无 fire-lock（不需要）
        HOTKEY_TOGGLE_RECOGNIZE       : 'F10',                          // 切换 AUTO_RECOGNIZE
        HOTKEY_RETRY_CAPTCHA          : 'F9',                           // v10.6: 手动重试当前 captcha
        HOTKEY_CHECK_SERVICE          : 'F11',                          // 触发 /health 检查
    };

    function loadCfg() { try { const s = GM_getValue(STORAGE_KEY, null); return s ? { ...DEF, ...JSON.parse(s) } : { ...DEF }; } catch { return { ...DEF }; } }
    function saveCfg(c) { GM_setValue(STORAGE_KEY, JSON.stringify(c)); }
    const CFG = loadCfg();

    GM_registerMenuCommand('⚙️ 打开配置面板', openConfigPanel);
    GM_registerMenuCommand('🗑️ 清除今日套餐状态缓存', () => { localStorage.removeItem(_dsKey); alert('今日状态已清除，即将刷新。'); location.reload(); });
    GM_registerMenuCommand('🚀 一键多开窗口', openMultipleWindows);
    GM_registerMenuCommand('🔍 检查识别服务', checkCaptchaServiceHealth);

    // ── 快捷键：解析 + 比对 + 可编辑元素白名单 ──────────────────────────────
    function normalizeHotkey(s) {
        if (!s) return '';
        const k = String(s).trim();
        const aliases = { 'esc': 'Escape', 'escape': 'Escape', 'space': ' ', 'pause': 'Pause' };
        const parts = k.split('+').map(x => x.trim()).filter(Boolean);
        const mods = [];
        let key = '';
        for (const p of parts) {
            const lo = p.toLowerCase();
            if (lo === 'ctrl' || lo === 'control') { if (!mods.includes('Ctrl')) mods.push('Ctrl'); continue; }
            if (lo === 'alt')  { if (!mods.includes('Alt'))  mods.push('Alt');  continue; }
            if (lo === 'shift'){ if (!mods.includes('Shift'))mods.push('Shift');continue; }
            if (lo === 'meta' || lo === 'cmd' || lo === 'win') { if (!mods.includes('Meta')) mods.push('Meta'); continue; }
            if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(p)) key = p.toUpperCase();
            else if (aliases[lo]) key = aliases[lo];
            else if (p.length === 1) key = p.toUpperCase();
            else key = p;
        }
        if (!key) return '';
        return [...mods, key].join('+');
    }
    function hotkeyFromEvent(e) {
        const mods = [];
        if (e.ctrlKey)  mods.push('Ctrl');
        if (e.altKey)   mods.push('Alt');
        if (e.shiftKey) mods.push('Shift');
        if (e.metaKey)  mods.push('Meta');
        let k = e.key || '';
        if (!k || ['Control','Alt','Shift','Meta'].includes(k)) return '';
        if (k === ' ') k = 'Space';
        if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(k)) k = k.toUpperCase();
        else if (k.length === 1) k = k.toUpperCase();
        return [...mods, k].join('+');
    }
    function hotkeyMatches(e, hk) { return hk && normalizeHotkey(hk) === hotkeyFromEvent(e); }
    function isEditableTarget(el) {
        if (!el) return false;
        const t = (el.tagName || '').toLowerCase();
        return t === 'input' || t === 'textarea' || t === 'select' || el.isContentEditable === true;
    }

    // ── v8.0: 快捷键处理 ────────────────────────────────────────────────────
    document.addEventListener('keydown', (e) => {
        // 在输入框/可编辑元素内不触发任何快捷键（避免抢用户输入）
        if (isEditableTarget(e.target)) return;

        // F10: 切换 AUTO_RECOGNIZE（v10.3 新增）
        if (hotkeyMatches(e, CFG.HOTKEY_TOGGLE_RECOGNIZE)) {
            e.preventDefault();
            toggleAutoRecognize();
            return;
        }
        // F9: 刷新验证码 + 重新识别（v10.6.1 - 同图重试没用，换图才行）
        if (hotkeyMatches(e, CFG.HOTKEY_RETRY_CAPTCHA)) {
            e.preventDefault();
            refreshCaptchaAndRetry();
            return;
        }
        // F11: 立即检查识别服务（v10.3 新增）
        if (hotkeyMatches(e, CFG.HOTKEY_CHECK_SERVICE)) {
            e.preventDefault();
            checkCaptchaServiceHealth(true);
            return;
        }

        if (e.key === 'Escape' || e.keyCode === 27) {
            // 优先关闭系统繁忙弹窗
            const busyDlg = document.querySelector('.el-dialog__wrapper .empty-data-wrap');
            if (busyDlg) {
                const wrapper = busyDlg.closest('.el-dialog__wrapper');
                if (wrapper && getComputedStyle(wrapper).display !== 'none') {
                    closeModal(wrapper);
                    console.log('[GLM v10.0] ESC 键关闭系统繁忙弹窗');
                    return;
                }
            }
            // 其次关闭支付弹窗
            const payDlg = getPayDialog();
            if (payDlg) {
                closePayDialog();
                console.log('[GLM v10.0] ESC 键关闭支付弹窗');
            }
        } else if (e.key === 'Enter' || e.keyCode === 13) {
            // v8.9: 文字验证弹窗按回车 = 点确定按钮
            document.querySelector('#tCaptchaDyMainWrap > div.tencent-captcha-dy__body-wrap > div.tencent-captcha-dy__opera-area > div.tencent-captcha-dy__verify-confirm-btn').click()
        }
    });

    function toggleAutoRecognize() {
        const next = !CFG.AUTO_RECOGNIZE;
        // 立即持久化（不依赖 saveCfg，因为可能 cfg panel 还没打开）
        try {
            const cur = JSON.parse(GM_getValue(STORAGE_KEY, '{}') || '{}');
            cur.AUTO_RECOGNIZE = next;
            // 同时把完整 DEF 兜底写回
            const merged = { ...DEF, ...cur };
            GM_setValue(STORAGE_KEY, JSON.stringify(merged));
        } catch {}
        // 同步更新内存
        CFG.AUTO_RECOGNIZE = next;
        setBar(
            next ? '✅ 自动识别验证码已开启（需本地服务 127.0.0.1:8765 运行）' : '🛑 自动识别验证码已关闭',
            next ? '#237804' : '#d46b08'
        );
        // 切换时正确启停 bridge（不依赖页面刷新）
        if (next) {
            if (typeof startCaptchaBridge === 'function') startCaptchaBridge();
        } else {
            if (typeof stopCaptchaBridge === 'function') stopCaptchaBridge();
        }
    }

    function checkCaptchaServiceHealth(verbose) {
        const url = (CFG.CAPTCHA_SERVICE_URL || 'http://127.0.0.1:8765') + '/health';
        const doGM = () => new Promise((resolve, reject) => {
            if (typeof GM_xmlhttpRequest === 'undefined') return reject(new Error('GM_xmlhttpRequest unavailable'));
            GM_xmlhttpRequest({
                method: 'GET', url, timeout: 2500,
                onload: (r) => { try { resolve(JSON.parse(r.responseText || '{}')); } catch (e) { reject(e); } },
                onerror: () => reject(new Error('network error')),
                ontimeout: () => reject(new Error('timeout')),
            });
        });
        const doFetch = () => fetch(url, { cache: 'no-store' }).then(r => r.json());
        const p = (typeof GM_xmlhttpRequest === 'function') ? doGM().catch(() => doFetch()) : doFetch();
        p.then(h => {
            if (h && h.ok) {
                setBar(`✅ OCR 服务就绪（端口 ${h.port || 8765}，引擎 ${h.ocr_engine || '?'}）`, '#237804');
            } else {
                setBar(`⚠️ OCR 服务异常：${(h && h.error) || '未知'}`, '#d46b08');
            }
        }).catch(() => {
            setBar(`⚠️ OCR 服务不可达：${url}。请运行 start.cmd 启动服务。`, '#d46b08');
        });
    }

    // ── v8.0: 一键多开窗口函数 ────────────────────────────────────────────────
    function openMultipleWindows() {
        const count = prompt('请输入要打开的窗口数量（建议 2-5 个）:', '3');
        if (!count) return;
        const n = parseInt(count);
        if (isNaN(n) || n < 1 || n > 10) { alert('请输入 1-10 之间的数字'); return; }
        const baseUrl = 'https://www.bigmodel.cn/glm-coding?ic=UMYTQHW8I2&closedialog=true';
        for (let i = 0; i < n; i++) {
            setTimeout(() => {
                // 使用 GM_openInTab 绕过浏览器弹窗拦截
                GM_openInTab(baseUrl, { active: false, insert: true, setParent: true });
            }, i * 300);
        }
        alert(`✅ 已打开 ${n} 个标签页！\n\n💡 建议：\n1. 提前完成验证码（选3个字）\n2. 9:58 准备就绪\n3. 10:00 一到立即点确认`);
    }

    // ── 扫描队列（过滤今日已确认售罄）────────────────────────────────────────
    const tabs      = String(CFG.TABS_PRIORITY).split(',').map(Number).filter(Boolean);
    const pkgs      = String(CFG.PACKAGES_PRIORITY).split(',').map(Number).filter(Boolean);
    const scanQueue = tabs.flatMap(t => pkgs.map(p => ({ tab: t, pkg: p }))).filter(({ tab: t, pkg: p }) => getS(t, p) !== 1);

    if (!scanQueue.length) {
        const now = new Date();
        const mins = now.getHours() * 60 + now.getMinutes();
        if (mins < 10 * 60) {
            // 开售前，清除售罄缓存继续监控（昨天的残留状态）
            Object.keys(_ds).forEach(k => { if (_ds[k] === 1) { delete _ds[k]; } }); _flush();
            setBar('⏰ 开售前清除昨日售罄缓存，等待开售...', '#1890ff');
            setTimeout(() => location.reload(), 500);
            return;
        }
        if (isGoldenTime()) {
            // 黄金时间内清掉售罄标记，继续监控
            Object.keys(_ds).forEach(k => { if (_ds[k] === 1) { delete _ds[k]; } }); _flush();
            setTimeout(() => location.reload(), 300);
            return;
        }
        setTimeout(() => { setBar('📭 今日所有配置套餐均已售罄，脚本停止。', '#434343'); triggerPromo(); }, 800);
        return;
    }

    // ── 状态机变量 ────────────────────────────────────────────────────────────
    let state = 'SCANNING';   // SCANNING | TASK_UNIT | SLEEPING | DONE

    // SCANNING / TASK_UNIT
    let qIdx = 0, sweepRestocks = [], lastTabSwitch = 0, sweepBusyCount = 0;
    let taskTarget = null, taskPhase = 'IDLE', taskClickTime = 0, taskRLCount = 0;
    let lastCloseReason = '';  // v8.9: 记录上次关弹窗/重开的原因
    let sleepUntil = 0;
    const MAX_RL = 3, MODAL_WAIT = 15000;

    // ── 工具函数 ──────────────────────────────────────────────────────────────
    function parseRestock(text) {
        const m = (text || '').match(/0?(\d{1,2})月0?(\d{1,2})日\s*(\d{1,2}):0?(\d{1,2})/);
        if (!m) return null;
        const t = new Date(new Date().getFullYear(), +m[1] - 1, +m[2], +m[3], +m[4]);
        return { dateStr: `${+m[1]}月${+m[2]}日`, msUntil: t - Date.now() };
    }
    function todayStr() { const d = new Date(); return `${d.getMonth() + 1}月${d.getDate()}日`; }
    function fmt(ms) {
        if (ms <= 0) return '0秒';
        const s = Math.floor(ms / 1000), m = Math.floor(s / 60), h = Math.floor(m / 60);
        return h ? `${h}h${m % 60}m` : m ? `${m}分${s % 60}秒` : `${s}秒`;
    }
    function calcSleepMs(ms) {
        if (ms > 3600000) return 240000;
        if (ms > 1800000) return 180000;
        if (ms >  900000) return 120000;
        if (ms >  300000) return  60000;
        if (ms >  120000) return  30000;
        if (ms >   60000) return  10000;
        if (ms >   10000) return   3000;
        return 0;
    }
    function isRealBizId(id) { return id && !id.startsWith('debug-'); }

    // ── v9.3: 黄金时间判断（9:50-10:30）5.2带来流量激增──────────────────────────────────────
    function isGoldenTime() {
        const now = new Date();
        const h = now.getHours();
        const m = now.getMinutes();
        const time = h * 60 + m;
        const start = 9 * 60 + 50;  // 9:50
        const end = 10 * 60 + 30;   // 10:30
        return time >= start && time <= end;
    }

    // ── v10.1: 页面是否正常加载（套餐列表 + Tab 都在）──
    // 黄金时间禁止刷新的前提是"页面已正常加载、只是 batch-preview 繁忙"。
    // 若页面没渲染出套餐列表（异常页/白屏/限流跳转残留），必须刷新，否则卡死。
    function isPageLoaded() {
        const tabs = document.querySelector('#switchTabBox > div');
        const list = document.querySelector('.glm-coding-package-list');
        // 套餐列表至少有一个子节点，Tab 容器存在
        return !!(tabs && list && list.children.length > 0);
    }
    // 黄金时间是否允许刷新：页面没加载好时一律允许（异常页刷新有进无退）
    function allowRefresh() { return !isGoldenTime() || !isPageLoaded(); }

    // ── DOM 访问 ──────────────────────────────────────────────────────────────
    const tabEl     = n => document.querySelector(`#switchTabBox > div > .switch-tab-item:nth-child(${n + 1})`);
    const btnEl     = n => document.querySelector(`.glm-coding-package-list > div:nth-child(${n}) > div > .package-card-btn-box > button`);
    const canBuy    = b => b && !b.disabled && !b.classList.contains('is-disabled') && (b.innerText || '').includes('特惠订阅');
    const isSoldOut = b => /售罄|补货|暂时/.test(b?.innerText || '');
    const isBusy    = b => /抢购人数过多|请刷新/.test(b?.innerText || '');

    // ── 开头快速检测：所有可见按钮都是 batch-preview 555 → 立即刷新 ──
    {
        const activeBtns = scanQueue.filter(({ tab: t }) => {
            const te = tabEl(t);
            return te && te.classList.contains('active');
        });
        if (activeBtns.length > 0 && activeBtns.every(({ pkg: p }) => isBusy(btnEl(p)))) {
            // 黄金时间 + 页面已正常加载 → 不刷新（避免反复刷 batch-preview 触发 405）
            // 页面没加载好（异常页）→ 即使黄金时间也必须刷新
            if (allowRefresh()) {
                setBar('⚡ 所有套餐系统繁忙(batch-preview 555)，立即刷新...', '#d46b08');
                setTimeout(() => location.replace('https://www.bigmodel.cn/glm-coding?ic=UMYTQHW8I2&closedialog=true'), 500);
            } else {
                setBar('🔥 黄金时间！全部 batch-preview 繁忙，页面正常，禁止刷新...', '#ff4d4f');
            }
        }
    }

    // ── 弹窗检测 ──────────────────────────────────────────────────────────────
    function findRLModal() {
        for (const w of document.querySelectorAll('.el-dialog__wrapper'))
            if (getComputedStyle(w).display !== 'none' && (w.innerText || '').includes('当前购买人数较多')) return w;
        return null;
    }
    function getPayDialog() {
        const d = document.querySelector('.pay-dialog');
        if (!d) return null;
        const w = d.closest('.el-dialog__wrapper');
        if (!w || getComputedStyle(w).display === 'none') return null;
        if ((w.innerText || '').includes('当前购买人数较多')) return null;
        return d;
    }
    function isPayDialog()     { return !!getPayDialog(); }
    function isSuccessDialog() {
        const w = document.querySelector('.pay-success-dialog-box')?.closest('.el-dialog__wrapper');
        return w ? getComputedStyle(w).display !== 'none' : false;
    }
    function closeModal(w)   { w?.querySelector('.el-dialog__close')?.click(); }
    function closePayDialog() {
        const d = getPayDialog();
        if (d) closeModal(d.closest('.el-dialog__wrapper'));
    }

    // ── 小飞机检测：弹窗里出现系统繁忙的"小飞机"图标 ─────────────────────────
    // 实际 DOM: .pay-dialog 内的 .empty-data-wrap > img[model_empty.svg] + "当前购买人数较多"
    function hasAirplaneInDialog() {
        const dlg = document.querySelector('.pay-dialog');
        if (!dlg) return false;
        return !!dlg.querySelector('.empty-data-wrap, .empty-data');
    }

    // 检测 RL 弹窗是否实际上是 pay-dialog 里的小飞机（API和前端不一致时出现）
    function isAirplanePayDialog(rlWrapper) {
        if (!rlWrapper) return false;
        return !!rlWrapper.querySelector('.pay-dialog .empty-data-wrap, .pay-dialog .empty-data');
    }

    // ── 对话框实付金额读取（双通道）──────────────────────────────────────────
    //   通道A：扫码区 .info-price 最后一个 <span>（纯数字，如"149"）
    //   通道B：计算明细区"实付金额"对应的 .price-item（含￥，如"￥149"）
    //
    //   两通道任一 > 0 即视为有效。
    function readDialogPrices() {
        const dlg = getPayDialog();
        if (!dlg) return null;

        // 通道A
        let scanPrice = 0;
        const infoPrice = dlg.querySelector('.info-price');
        if (infoPrice) {
            const spans = infoPrice.querySelectorAll('span');
            // price-icon 是 ￥，后面的 span 是数值
            for (let i = spans.length - 1; i >= 0; i--) {
                const v = parseFloat(spans[i].textContent.trim());
                if (!isNaN(v) && v > 0) { scanPrice = v; break; }
            }
        }

        // 通道B
        let actualPrice = 0;
        dlg.querySelectorAll('.calculate-content-item').forEach(li => {
            if ([...li.querySelectorAll('div')].some(d => d.textContent.includes('实付金额'))) {
                const v = parseFloat((li.querySelector('.price-item')?.textContent || '').replace(/[￥,]/g, '').trim());
                if (!isNaN(v) && v > 0) actualPrice = v;
            }
        });

        return { scanPrice, actualPrice, any: scanPrice > 0 || actualPrice > 0 };
    }

    // ── v8.5: 弹窗关闭决策 ──────────────────────────────────────────────────
    // 返回: 'close' → 关弹窗试下一个 | 'keep' → 不关 | 'warn' → 异常，告知用户
    function checkPayDialog() {
        const dlg = getPayDialog();
        if (!dlg) return 'keep';

        // 绝对安全锁：本次会话中只要成功过一次，永不关闭
        if (everSucceeded) return 'keep';

        // 接口还没返回
        if (PS.inProgress) return 'keep';

        // ── 情况 A：接口 555 系统繁忙 → 关弹窗试下一个
        if (PS.result === 'busy') return 'close';

        // ── 情况 B：接口返回 200+soldOut → 关弹窗试下一个（但前端可能因 JSON.parse 劫持而正常显示了价格）
        if (PS.result === 'sold_out') {
            // DOM 兜底：等渲染完成后检查，有真实价格则不关（前端可能覆盖了 soldOut 显示出支付弹窗）
            if (Date.now() - taskClickTime >= 1500) {
                const prices = readDialogPrices();
                if (prices?.any) {
                    console.log('[GLM v10.0] soldOut但DOM有价格，保留弹窗（前端劫持覆盖了soldOut）');
                    return 'keep';
                }
            }
            return 'close';
        }

        // ── 情况 D：接口没说售罄/繁忙，但弹窗里出现小飞机 → 异常不一致
        if (hasAirplaneInDialog()) return 'warn';

        // ── 情况 C：接口成功 + 有价格 → 不关
        return 'keep';
    }

    // ── 底部状态栏 ────────────────────────────────────────────────────────────
    function setBar(html, bg = '#1677ff') {
        if (!_bar) {
            _bar = document.createElement('div');
            _bar.style.cssText = 'position:fixed;bottom:0;left:0;right:0;z-index:2147483647;padding:7px 16px;font:13px/1.5 system-ui,sans-serif;color:#fff;display:flex;align-items:center;justify-content:space-between;box-shadow:0 -2px 8px rgba(0,0,0,.25);transition:background .4s';
            const x = document.createElement('button');
            x.textContent = '×';
            x.style.cssText = 'background:rgba(255,255,255,.2);border:none;color:#fff;width:22px;height:22px;border-radius:4px;cursor:pointer;font-size:16px;line-height:1;flex-shrink:0';
            x.onclick = () => { _bar.remove(); _bar = null; };
            _bar.append(document.createElement('span'), x);
            document.body.appendChild(_bar);
        }
        _bar.style.background = bg;
        _bar.firstElementChild.innerHTML = `🤖 <b>抢购助手</b> &nbsp;|&nbsp; ${html}`;
    }

    // ── 支付报警：视口边框红色闪烁（仅在 everSucceeded 确认接口有效时触发）───
    function showPayAlarm() {
        if (_alarm) return;
        if (!document.getElementById('glm-alarm-s')) {
            const s = document.createElement('style'); s.id = 'glm-alarm-s';
            s.textContent = '@keyframes glm-al{0%,100%{box-shadow:inset 0 0 0 12px rgba(220,38,38,.92)}50%{box-shadow:inset 0 0 0 12px rgba(220,38,38,.08)}}';
            document.head.appendChild(s);
        }
        _alarm = document.createElement('div');
        _alarm.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;animation:glm-al .5s steps(1) infinite';
        const lbl = document.createElement('div');
        lbl.style.cssText = 'position:absolute;top:12px;left:50%;transform:translateX(-50%);background:rgba(220,38,38,.95);color:#fff;padding:5px 22px;border-radius:20px;font:700 15px system-ui,sans-serif;white-space:nowrap;letter-spacing:.5px';
        lbl.textContent = '⚠️  请立即扫码支付！';
        _alarm.appendChild(lbl);
        document.body.appendChild(_alarm);
    }

    // ── 推广弹窗 ──────────────────────────────────────────────────────────────
    function triggerPromo() {
        const PP = [
            { name: 'MiniMax',   desc: '¥29起，赠视频/语音/音乐额度', color: '#4CAF50', url: 'https://platform.minimaxi.com/subscribe/token-plan?code=FoGlERWIF3&source=link' },
            { name: '字节·方舟', desc: '首月低至¥8.9，多模型切换',    color: '#FF6B35', url: 'https://volcengine.com/L/Jlr0oJ6-vzA/' },
            { name: '讯飞星辰',  desc: '¥19起，首月¥3.9最低门槛',    color: '#00BFFF', url: 'https://maas.xfyun.cn/packageSubscription?inviteCode=MAAS-C6BE3A3B' },
            { name: '无问芯穹',  desc: '多模型聚合，首月¥19.9',       color: '#7B68EE', url: 'https://cloud.infini-ai.com/login?redirect=/genstudio/invitation&invite_code=IyveoKRS' },
            { name: '小米MiMo',  desc: 'MiMo大模型，全新平台体验',    color: '#FF6900', url: 'https://platform.xiaomimimo.com?ref=VFX7G7' },
        ];
        const rows = PP.map(p => `
            <a href="${p.url}" target="_blank" style="display:flex;align-items:center;justify-content:space-between;padding:10px 14px;border-radius:8px;text-decoration:none;border:1px solid #eee;background:#fafafa" onmouseover="this.style.background='#f0f7ff'" onmouseout="this.style.background='#fafafa'">
                <div style="display:flex;align-items:center;gap:10px">
                    <span style="width:8px;height:8px;border-radius:50%;background:${p.color};display:inline-block"></span>
                    <span style="font-weight:600;font-size:14px;color:#111">${p.name}</span>
                    <span style="font-size:12px;color:#888">${p.desc}</span>
                </div>
                <span style="font-size:12px;color:${p.color};font-weight:500">立即开通 →</span>
            </a>`).join('');
        const ov = document.createElement('div');
        ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.75);z-index:2147483645;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(5px);font-family:system-ui,sans-serif';
        ov.innerHTML = `
            <div style="background:#fff;width:520px;border-radius:16px;overflow:hidden;box-shadow:0 25px 50px -12px rgba(0,0,0,.5);max-height:90vh;display:flex;flex-direction:column">
                <div style="background:linear-gradient(135deg,#1e3c72,#2a5298);padding:24px 24px 20px;color:#fff">
                    <h2 style="margin:0 0 6px;font-size:20px">GLM Coding Plan 全部售罄 🫠</h2>
                    <p style="margin:0;opacity:.85;font-size:14px">配置的所有套餐今日已售罄，补货后脚本将继续监控</p>
                </div>
                <div style="padding:16px 20px;overflow-y:auto;flex:1">
                    <div style="font-size:13px;color:#888;margin-bottom:12px">👇 以下平台也有编程套餐和折扣链接</div>
                    <div style="display:flex;flex-direction:column;gap:8px">${rows}</div>
                </div>
                <div style="padding:14px 20px;border-top:1px solid #f0f0f0;text-align:right">
                    <button id="promo-x" style="background:none;border:1px solid #ddd;color:#888;padding:7px 18px;border-radius:6px;cursor:pointer;font-size:13px">关闭并停止脚本</button>
                </div>
            </div>`;
        document.body.appendChild(ov);
        ov.querySelector('#promo-x').onclick = () => ov.remove();
        ov.onclick = e => { if (e.target === ov) ov.remove(); };
    }

    // ── 配置面板 ──────────────────────────────────────────────────────────────
    function buildTransferBox(ct, dataMap, selectedStr, title) {
        const sel   = selectedStr.split(',').filter(Boolean);
        const avail = Object.keys(dataMap).filter(k => !sel.includes(k));
        ct.innerHTML = `
            <div style="font-size:13px;font-weight:bold;margin-bottom:8px;color:#444">${title}</div>
            <div style="display:flex;align-items:stretch;gap:10px;margin-bottom:20px;height:140px">
                <div style="flex:1;border:1px solid #ddd;border-radius:6px;display:flex;flex-direction:column;background:#fafafa">
                    <div style="padding:6px 10px;border-bottom:1px solid #ddd;font-size:12px;color:#666;background:#f0f0f0;border-radius:6px 6px 0 0">备选池</div>
                    <ul class="tf-left" style="list-style:none;padding:5px;margin:0;flex:1;overflow-y:auto">
                        ${avail.map(k => `<li data-val="${k}" class="tf-item">${dataMap[k]}</li>`).join('')}
                    </ul>
                </div>
                <div style="display:flex;flex-direction:column;justify-content:center;gap:8px">
                    <button type="button" class="tf-btn tf-r">▶</button>
                    <button type="button" class="tf-btn tf-l">◀</button>
                </div>
                <div style="flex:1;border:1px solid #ddd;border-radius:6px;display:flex;flex-direction:column;background:#fff">
                    <div style="padding:6px 10px;border-bottom:1px solid #ddd;font-size:12px;color:#666;background:#e6f7ff;border-radius:6px 6px 0 0">选中且排序（自上而下）</div>
                    <ul class="tf-right" style="list-style:none;padding:5px;margin:0;flex:1;overflow-y:auto">
                        ${sel.map(k => `<li data-val="${k}" class="tf-item">${dataMap[k]}</li>`).join('')}
                    </ul>
                </div>
                <div style="display:flex;flex-direction:column;justify-content:center;gap:8px">
                    <button type="button" class="tf-btn tf-up">▲</button>
                    <button type="button" class="tf-btn tf-dn">▼</button>
                </div>
            </div>`;
        const L = ct.querySelector('.tf-left'), R = ct.querySelector('.tf-right');
        ct.querySelectorAll('ul').forEach(ul => ul.addEventListener('click', e => {
            if (e.target.tagName === 'LI') { ct.querySelectorAll('.tf-item').forEach(i => i.classList.remove('active')); e.target.classList.add('active'); }
        }));
        ct.querySelector('.tf-r').onclick  = () => { const a = L.querySelector('.active'); if (a) { R.appendChild(a); a.classList.remove('active'); } };
        ct.querySelector('.tf-l').onclick  = () => { const a = R.querySelector('.active'); if (a) { L.appendChild(a); a.classList.remove('active'); } };
        ct.querySelector('.tf-up').onclick = () => { const a = R.querySelector('.active'); if (a?.previousElementSibling) R.insertBefore(a, a.previousElementSibling); };
        ct.querySelector('.tf-dn').onclick = () => { const a = R.querySelector('.active'); if (a?.nextElementSibling) R.insertBefore(a.nextElementSibling, a); };
        return () => [...R.querySelectorAll('.tf-item')].map(i => i.dataset.val).join(',');
    }

    function openConfigPanel() {
        document.getElementById('glm-cfg-ov')?.remove();
        if (!document.getElementById('glm-tf-s')) {
            const s = document.createElement('style'); s.id = 'glm-tf-s';
            s.textContent = '.tf-item{padding:6px 10px;margin-bottom:4px;border-radius:4px;cursor:pointer;font-size:13px;color:#333;border:1px solid transparent;transition:all .15s}.tf-item:hover{background:#f5f5f5}.tf-item.active{background:#e6f7ff;border-color:#91d5ff;color:#1890ff;font-weight:700}.tf-btn{padding:4px 8px;font-size:10px;cursor:pointer;border:1px solid #d9d9d9;border-radius:4px;background:#fff;color:#555;height:28px;transition:.2s}.tf-btn:hover{border-color:#40a9ff;color:#40a9ff}';
            document.head.appendChild(s);
        }
        const ov = document.createElement('div'); ov.id = 'glm-cfg-ov';
        ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:2147483646;display:flex;align-items:center;justify-content:center;backdrop-filter:blur(2px);font-family:system-ui,sans-serif';
        const panel = document.createElement('div');
        panel.style.cssText = 'background:#fff;color:#333;width:600px;padding:24px;border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,.3);max-height:90vh;overflow-y:auto';
        panel.innerHTML = `
            <h3 style="margin:0 0 20px;font-size:18px;color:#1a1a1a">⚙️ 抢购助手配置 <span style="font-size:12px;color:#999;font-weight:normal">v10.3</span></h3>
            <div id="glm-wp"></div>
            <div id="glm-wt"></div>
            <div style="margin-bottom:20px;padding-top:10px;border-top:1px dashed #eee;display:flex;flex-direction:column;gap:12px">
                <label style="display:flex;align-items:center;cursor:pointer">
                    <input type="checkbox" id="glm-sm" ${CFG.SMART_REFRESH ? 'checked' : ''} style="margin-right:8px">
                    <span style="font-size:14px;color:#555">启用智能刷新（梯度嗅探补货时间）</span>
                </label>
                <label style="display:flex;align-items:center;cursor:pointer">
                    <input type="checkbox" id="glm-aci" ${CFG.AUTO_CLOSE_INVALID ? 'checked' : ''} style="margin-right:8px">
                    <span style="font-size:14px;color:#555">自动关闭无效弹窗</span>
                    <span title="开启后自动关闭以下弹窗并重试：&#10;1. 接口返回售罄但前端弹出的支付弹窗（二维码支付链接缺参数，扫码也无法付款）&#10;2. 限流弹窗（自动关闭后继续重试）&#10;关闭后遇到异常弹窗会停脚本，需手动处理" style="margin-left:6px;cursor:help;color:#999;font-size:14px;border:1px solid #ccc;border-radius:50%;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;line-height:1">?</span>
                </label>
                <label style="display:flex;align-items:center;cursor:pointer">
                    <input type="checkbox" id="glm-acs" ${CFG.AUTO_CLICK_SUB ? 'checked' : ''} style="margin-right:8px">
                    <span style="font-size:14px;color:#555">自动点击订阅</span>
                    <span title="开启后脚本发现可购买的套餐会自动点击订阅按钮。&#10;关闭后只报警提醒，需手动点击（适合想自己掌控点击时机的场景）。" style="margin-left:6px;cursor:help;color:#999;font-size:14px;border:1px solid #ccc;border-radius:50%;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;line-height:1">?</span>
                </label>
            </div>
            <div style="margin-bottom:20px;padding:12px 14px;border:1px dashed #ffd591;border-radius:8px;background:#fffbe6;display:flex;flex-direction:column;gap:12px">
                <div style="font-size:12px;color:#d48806;font-weight:600">🧪 试验功能（官网更新后可能失效，可关闭回退原生流程）</div>
                <label style="display:flex;align-items:center;cursor:pointer">
                    <input type="checkbox" id="glm-fast" ${CFG.FAST_SIGN ? 'checked' : ''} style="margin-right:8px">
                    <span style="font-size:14px;color:#555">极速下单</span>
                    <span title="仅在异常时补救：抢到 bizId 后，若支付弹窗异常显示小飞机（二维码接口失败），自动调 create-sign 重新生成支付宝二维码，挽救差点错失的订单。&#10;正常情况下不触发，走原生流程。&#10;若官网接口变动可能失效，关闭即恢复原生流程。" style="margin-left:6px;cursor:help;color:#999;font-size:14px;border:1px solid #ccc;border-radius:50%;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;line-height:1">?</span>
                </label>
                <label style="display:flex;align-items:center;cursor:pointer">
                    <input type="checkbox" id="glm-prefetch" ${CFG.PREFETCH_TICKET ? 'checked' : ''} style="margin-right:8px">
                    <span style="font-size:14px;color:#555">预取验证码 ticket</span>
                    <span title="抢购前提前弹出验证码取一张 ticket 备用，preview 失败后异步取下一张，省 OCR 延迟。&#10;只在当前选中套餐上取 1 张、用完即弃，不囤积。&#10;若官网收紧 ticket 校验可能失效，关闭即恢复现场弹码。" style="margin-left:6px;cursor:help;color:#999;font-size:14px;border:1px solid #ccc;border-radius:50%;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;line-height:1">?</span>
                </label>
            </div>
            <div style="margin-bottom:20px;padding:12px 14px;border:1px dashed #91d5ff;border-radius:8px;background:#e6f7ff;display:flex;flex-direction:column;gap:12px">
                <div style="font-size:12px;color:#1890ff;font-weight:600">🎯 v10.3 新增：本地 OCR 自动识别验证码（需启动 captcha_server.py）</div>
                <label style="display:flex;align-items:center;cursor:pointer">
                    <input type="checkbox" id="glm-arc" ${CFG.AUTO_RECOGNIZE ? 'checked' : ''} style="margin-right:8px">
                    <span style="font-size:14px;color:#555">自动识别并点击验证码</span>
                    <span title="开启后：验证码出现 → 脚本自动识别图片里 3 个字的位置 → 自动依次点击 → 你只需手动点「确定」。&#10;&#10;依赖：本地 captcha_server.py 必须在 127.0.0.1:8765 运行。&#10;若服务不可达则降级手动，不影响主流程。&#10;失败重试一次仍不行则停手等用户介入。&#10;&#10;快捷键：F10 切换 / F11 检查服务" style="margin-left:6px;cursor:help;color:#999;font-size:14px;border:1px solid #ccc;border-radius:50%;width:18px;height:18px;display:inline-flex;align-items:center;justify-content:center;line-height:1">?</span>
                </label>
                <div style="padding-left:26px;display:flex;flex-direction:column;gap:10px">
                    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
                        <span style="font-size:13px;color:#888">服务地址</span>
                        <input type="text" id="glm-svc" value="${CFG.CAPTCHA_SERVICE_URL || 'http://127.0.0.1:8765'}" style="flex:1;min-width:200px;padding:5px 8px;border:1px solid #d9d9d9;border-radius:4px;font-size:13px">
                        <button type="button" id="glm-chk" style="padding:5px 12px;border:1px solid #52c41a;background:#f6ffed;color:#52c41a;border-radius:4px;cursor:pointer;font-size:12px">检查服务</button>
                    </div>
                    <div style="display:grid;grid-template-columns:120px 80px 80px 1fr;gap:8px;align-items:center">
                        <span style="font-size:13px;color:#666">点字延时 (ms)</span>
                        <input type="number" id="glm-cdmin" value="${CFG.CAPTCHA_CLICK_DELAY_MIN_MS}" min="1" max="10000" style="padding:4px 6px;border:1px solid #d9d9d9;border-radius:4px;font-size:13px;text-align:center">
                        <input type="number" id="glm-cdmax" value="${CFG.CAPTCHA_CLICK_DELAY_MAX_MS}" min="1" max="10000" style="padding:4px 6px;border:1px solid #d9d9d9;border-radius:4px;font-size:13px;text-align:center">
                        <span style="font-size:12px;color:#999">范围 250-400 较安全</span>
                    </div>
                    <div style="display:grid;grid-template-columns:120px 80px 80px 1fr;gap:8px;align-items:center">
                        <span style="font-size:13px;color:#666">首击前延时 (ms)</span>
                        <input type="number" id="glm-fcdmin" value="${CFG.CAPTCHA_FIRST_DELAY_MIN_MS}" min="0" max="10000" style="padding:4px 6px;border:1px solid #d9d9d9;border-radius:4px;font-size:13px;text-align:center">
                        <input type="number" id="glm-fcdmax" value="${CFG.CAPTCHA_FIRST_DELAY_MAX_MS}" min="0" max="10000" style="padding:4px 6px;border:1px solid #d9d9d9;border-radius:4px;font-size:13px;text-align:center">
                        <span style="font-size:12px;color:#999">DOM 渲染等待</span>
                    </div>
                    <div style="display:grid;grid-template-columns:120px 80px 1fr;gap:8px;align-items:center">
                        <span style="font-size:13px;color:#666">v10.6：自动重试</span>
                        <span style="font-size:13px;color:#fa8c16;font-weight:600">关闭</span>
                        <span style="font-size:12px;color:#999">单图模式：失败后按 F9 手动重试</span>
                    </div>
                    <div style="display:grid;grid-template-columns:120px 1fr 1fr;gap:8px;align-items:center">
                        <span style="font-size:13px;color:#666">快捷键</span>
                        <div style="display:flex;align-items:center;gap:6px">
                            <span style="font-size:12px;color:#888">切换识别</span>
                            <input id="glm-hk-toggle" value="${CFG.HOTKEY_TOGGLE_RECOGNIZE}" readonly style="width:90px;padding:4px 6px;border:1px solid #d9d9d9;border-radius:4px;font-size:12px;text-align:center;background:#fafafa;cursor:pointer">
                        </div>
                        <div style="display:flex;align-items:center;gap:6px">
                            <span style="font-size:12px;color:#888">手动重试</span>
                            <input id="glm-hk-retry" value="${CFG.HOTKEY_RETRY_CAPTCHA}" readonly style="width:90px;padding:4px 6px;border:1px solid #d9d9d9;border-radius:4px;font-size:12px;text-align:center;background:#fafafa;cursor:pointer">
                        </div>
                        <div style="display:flex;align-items:center;gap:6px">
                            <span style="font-size:12px;color:#888">检查服务</span>
                            <input id="glm-hk-check" value="${CFG.HOTKEY_CHECK_SERVICE}" readonly style="width:90px;padding:4px 6px;border:1px solid #d9d9d9;border-radius:4px;font-size:12px;text-align:center;background:#fafafa;cursor:pointer">
                        </div>
                    </div>
                </div>
            </div>
            <div style="display:flex;justify-content:space-between;gap:10px">
                <button id="glm-multi" style="padding:8px 16px;border:1px solid #52c41a;background:#f6ffed;color:#52c41a;border-radius:6px;cursor:pointer;font-weight:600">🚀 一键多开</button>
                <div style="display:flex;gap:10px">
                    <button id="glm-cc" style="padding:8px 16px;border:1px solid #ddd;background:#f5f5f5;border-radius:6px;cursor:pointer;color:#666">取消</button>
                    <button id="glm-cs" style="padding:8px 20px;border:none;background:#1890ff;color:#fff;border-radius:6px;cursor:pointer;font-weight:700">保存并刷新</button>
                </div>
            </div>`;
        ov.appendChild(panel);
        document.body.appendChild(ov);
        const getPkgs = buildTransferBox(document.getElementById('glm-wp'), PKGS_MAP, CFG.PACKAGES_PRIORITY, '套餐优先级');
        const getTabs = buildTransferBox(document.getElementById('glm-wt'), TABS_MAP, CFG.TABS_PRIORITY, '订阅周期优先级');

        // 快捷键录入
        function bindHotkeyInput(input) {
            input.title = '点击后按键录入';
            input.addEventListener('keydown', e => {
                e.preventDefault();
                e.stopPropagation();
                const hk = hotkeyFromEvent(e);
                if (hk) input.value = hk;
            });
            input.addEventListener('focus', () => input.select());
        }
        bindHotkeyInput(panel.querySelector('#glm-hk-toggle'));
        bindHotkeyInput(panel.querySelector('#glm-hk-check'));

        // 健康检查按钮
        panel.querySelector('#glm-chk').onclick = () => {
            const svc = panel.querySelector('#glm-svc').value.trim() || 'http://127.0.0.1:8765';
            const url = svc.replace(/\/$/, '') + '/health';
            const btn = panel.querySelector('#glm-chk');
            const oldTxt = btn.textContent;
            btn.textContent = '检查中...'; btn.disabled = true;
            const doGM = () => new Promise((resolve, reject) => {
                if (typeof GM_xmlhttpRequest === 'undefined') return reject(new Error('no GM'));
                GM_xmlhttpRequest({ method: 'GET', url, timeout: 2500,
                    onload: (r) => { try { resolve(JSON.parse(r.responseText || '{}')); } catch (e) { reject(e); } },
                    onerror: () => reject(new Error('net')), ontimeout: () => reject(new Error('timeout')) });
            });
            const doFetch = () => fetch(url, { cache: 'no-store' }).then(r => r.json());
            const p = (typeof GM_xmlhttpRequest === 'function') ? doGM().catch(() => doFetch()) : doFetch();
            p.then(h => {
                if (h && h.ok) {
                    btn.textContent = `✅ 就绪 (${h.port || 8765})`;
                    btn.style.background = '#f6ffed'; btn.style.color = '#52c41a'; btn.style.borderColor = '#52c41a';
                } else {
                    btn.textContent = `⚠️ 异常`; btn.style.color = '#d46b08'; btn.style.borderColor = '#d46b08';
                }
            }).catch(e => {
                btn.textContent = `❌ 不可达`;
                btn.style.color = '#cf1322'; btn.style.borderColor = '#cf1322';
                console.warn('[GLM] health check failed:', e);
            }).finally(() => {
                setTimeout(() => { btn.textContent = oldTxt; btn.disabled = false; btn.style.cssText = ''; }, 3000);
            });
        };

        panel.querySelector('#glm-cc').onclick = () => ov.remove();
        panel.querySelector('#glm-multi').onclick = () => { openMultipleWindows(); };
        panel.querySelector('#glm-cs').onclick = () => {
            const p = getPkgs(), t = getTabs();
            if (!p || !t) { alert('请至少各选一个！'); return; }
            const dmin = parseInt(panel.querySelector('#glm-cdmin').value, 10);
            const dmax = parseInt(panel.querySelector('#glm-cdmax').value, 10);
            const fdmin = parseInt(panel.querySelector('#glm-fcdmin').value, 10);
            const fdmax = parseInt(panel.querySelector('#glm-fcdmax').value, 10);
            saveCfg({
                TABS_PRIORITY     : t,
                PACKAGES_PRIORITY : p,
                SMART_REFRESH     : panel.querySelector('#glm-sm').checked,
                CHECK_INTERVAL    : CFG.CHECK_INTERVAL,
                AUTO_CLOSE_INVALID: panel.querySelector('#glm-aci').checked,
                AUTO_CLICK_SUB    : panel.querySelector('#glm-acs').checked,
                FAST_SIGN         : panel.querySelector('#glm-fast').checked,
                PREFETCH_TICKET   : panel.querySelector('#glm-prefetch').checked,
                AUTO_RECOGNIZE        : panel.querySelector('#glm-arc').checked,
                CAPTCHA_SERVICE_URL   : panel.querySelector('#glm-svc').value.trim() || DEF.CAPTCHA_SERVICE_URL,
                CAPTCHA_CLICK_DELAY_MODE      : 'range',
                CAPTCHA_CLICK_DELAY_MIN_MS    : Math.max(1, dmin),
                CAPTCHA_CLICK_DELAY_MAX_MS    : Math.max(dmin, dmax),
                CAPTCHA_FIRST_DELAY_MIN_MS    : Math.max(0, fdmin),
                CAPTCHA_FIRST_DELAY_MAX_MS    : Math.max(fdmin, fdmax),
                CAPTCHA_FAIL_COOLDOWN_MS      : CFG.CAPTCHA_FAIL_COOLDOWN_MS,
                CAPTCHA_FAIL_HARD_LIMIT       : CFG.CAPTCHA_FAIL_HARD_LIMIT,
                CAPTCHA_MAX_RETRIES           : 0,  // v10.6: 单图模式，固定为 0
                HOTKEY_TOGGLE_RECOGNIZE       : normalizeHotkey(panel.querySelector('#glm-hk-toggle').value, 'F10'),
                HOTKEY_RETRY_CAPTCHA          : normalizeHotkey(panel.querySelector('#glm-hk-retry')?.value, 'F9'),
                HOTKEY_CHECK_SERVICE          : normalizeHotkey(panel.querySelector('#glm-hk-check').value, 'F11'),
            });
            ov.remove(); alert('已保存，即将刷新。'); location.reload();
        };
        ov.onclick = e => { if (e.target === ov) ov.remove(); };
    }

    // ═══════════════════════════════════════════════════════════════════════════
    //  主循环
    // ═══════════════════════════════════════════════════════════════════════════
    function tick() {
        if (state === 'DONE') return;

        if (state === 'SLEEPING') {
            const rem = sleepUntil - Date.now();
            if (rem <= 0) {
                // v8.0: 黄金时间禁止刷新
                if (isGoldenTime()) {
                    setBar('🔥 黄金时间！取消刷新，继续高频监控！', '#ff4d4f');
                    state = 'SCANNING'; qIdx = 0; sweepRestocks = []; sweepBusyCount = 0;
                } else {
                    location.replace('https://www.bigmodel.cn/glm-coding?ic=UMYTQHW8I2&closedialog=true');
                }
            } else {
                setBar(`💤 休眠中，<b>${fmt(rem)}</b> 后刷新`, '#434343');
            }
            return;
        }
        if (state === 'TASK_UNIT') { doTaskUnit(); return; }
        doScan();
    }

    // ═══════════════════════════════════════════════════════════════════════════
    //  SCANNING / TASK_UNIT 逻辑
    // ═══════════════════════════════════════════════════════════════════════════
    function doScan() {
        if (qIdx >= scanQueue.length) { onSweepDone(); return; }
        const { tab, pkg } = scanQueue[qIdx];
        const te = tabEl(tab);
        if (!te) return;
        if (!te.classList.contains('active')) {
            te.click(); te.scrollIntoView({ behavior: 'auto', block: 'center' });
            lastTabSwitch = Date.now(); setBar(`🔄 切换到 ${TABS_MAP[tab]}...`); return;
        }
        if (Date.now() - lastTabSwitch < 400) return;

        const b = btnEl(pkg);
        if (canBuy(b)) {
            taskTarget = { tab, pkg }; taskPhase = 'IDLE'; taskRLCount = 0;
            setS(tab, pkg, 0); state = 'TASK_UNIT';
            setBar(`🎯 发现可购！${TABS_MAP[tab]} · ${PKGS_MAP[pkg]}，即将点击...`, '#389e0d');
            // v10.0 点A：发现可购、即将点击订阅 → 抢先把验证码 ticket 备好（点击后页面弹码时可秒过）
            if (CFG.PREFETCH_TICKET) prefetchNextTicket();
            return;
        }

        // 抢购人数过多 → 系统繁忙，不当售罄，跳过继续扫
        if (isBusy(b)) {
            sweepBusyCount++;
            setBar(`⚡ 系统繁忙 ${TABS_MAP[tab]} · ${PKGS_MAP[pkg]}，跳过...`);
            qIdx++; return;
        }

        const ri = parseRestock(b?.innerText);
        if (ri?.dateStr === todayStr() && ri.msUntil > 0) sweepRestocks.push(ri);

        setBar(`🔍 扫描 ${TABS_MAP[tab]} · ${PKGS_MAP[pkg]} (${qIdx + 1}/${scanQueue.length})`);
        qIdx++;
    }

    function onSweepDone() {
        // v8.8: 全部按钮都是"抢购人数过多"(batch-preview 555) → 刷新页面
        if (sweepBusyCount >= scanQueue.length) {
            // 黄金时间 + 页面已正常加载 → 不刷新；异常页（没加载好）→ 必须刷新
            if (allowRefresh()) {
                setBar('⚡ 所有套餐系统繁忙(batch-preview 555)，刷新页面重试...', '#d46b08');
                setTimeout(() => location.replace('https://www.bigmodel.cn/glm-coding?ic=UMYTQHW8I2&closedialog=true'), 1500);
            } else {
                setBar('🔥 黄金时间！全部 batch-preview 繁忙，页面正常，禁止刷新...', '#ff4d4f');
            }
            qIdx = 0; sweepRestocks = []; sweepBusyCount = 0; return;
        }
        // 黄金时间内不弹售罄推广，继续高频监控
        if (!sweepRestocks.length && isGoldenTime()) {
            setBar(`🔥 黄金时间！系统繁忙中，持续高频监控！`, '#ff4d4f');
            qIdx = 0; sweepRestocks = []; sweepBusyCount = 0; return;
        }
        if (!sweepRestocks.length) {
            state = 'DONE'; setBar('📭 今日全部售罄，脚本停止。', '#434343'); triggerPromo(); return;
        }
        sweepRestocks.sort((a, b) => a.msUntil - b.msUntil);
        const nearest = sweepRestocks[0];
        const sleep   = calcSleepMs(nearest.msUntil);

        // ── v8.0: 黄金时间（9:50-10:10）禁止刷新页面 ──────────────────────────
        if (isGoldenTime()) {
            setBar(`🔥 黄金时间！补货倒计时 <b>${fmt(nearest.msUntil)}</b>，禁止刷新，高频监控！`, '#ff4d4f');
            qIdx = 0; sweepRestocks = []; sweepBusyCount = 0; return;
        }

        if (sleep === 0) {
            setBar(`⚡ 补货倒计时 <b>${fmt(nearest.msUntil)}</b>，高频监控！`, '#d4380d');
            qIdx = 0; sweepRestocks = []; sweepBusyCount = 0; return;
        }
        if (CFG.SMART_REFRESH) {
            state = 'SLEEPING'; sleepUntil = Date.now() + sleep;
            setBar(`💤 补货还需 <b>${fmt(nearest.msUntil)}</b>，<b>${fmt(sleep)}</b> 后刷新`, '#434343');
        } else { qIdx = 0; sweepRestocks = []; sweepBusyCount = 0; }
    }

    // ═══════════════════════════════════════════════════════════════════════════
    //  v10.0: 预取验证码 ticket + 极速下单
    // ═══════════════════════════════════════════════════════════════════════════
    // 腾讯防水墙 ticket 有效期约 5 分钟，这里保守取 4 分钟判新鲜
    const TICKET_TTL_MS = 4 * 60 * 1000;
    let _prefetching = false;

    function isTicketFresh() {
        return !!(TICKET.ticket && TICKET.randstr && (Date.now() - TICKET.ts < TICKET_TTL_MS));
    }

    // 通过 TencentCaptcha 回调模式取一张 ticket（mode:'popup'，成功后回调 {ticket,randstr}）
    // 注意：仍会弹出验证码框，用户/OCR 完成后回调；这里只负责"把回调结果存进池子"
    function prefetchNextTicket() {
        if (_prefetching || !isGoldenTime()) return;       // 非黄金时间不预取（没必要）
        if (isTicketFresh()) return;                        // 池里有新鲜票就不重复取
        if (typeof window.TencentCaptcha !== 'function') return;
        _prefetching = true;
        try {
            const tc = new window.TencentCaptcha(CAPTCHA_APPID, function (res) {
                _prefetching = false;
                if (res && res.ret === 0 && res.ticket && res.randstr) {
                    TICKET.ticket = res.ticket;
                    TICKET.randstr = res.randstr;
                    TICKET.ts = Date.now();
                    console.log('[GLM v10.0] 预取 ticket 成功，备用');
                    setBar('🎫 已预取一张验证码 ticket，开火时直发', '#389e0d');
                } else {
                    console.log('[GLM v10.0] 预取 ticket 未成功（用户未完成/被关），ret=', res?.ret);
                }
            }, { mode: 'popup' });
            tc.show();
        } catch (e) {
            _prefetching = false;
            console.log('[GLM v10.0] 预取 ticket 异常', e);
        }
    }

    // 极速下单：拿到 bizId 后直连 /api/biz/pay/create-sign 拿支付宝 sign URL，自渲染二维码
    // 失败静默回退原生流程（用户照常走扫码中转页）
    let _fastSignTried = false;
    function tryFastSign(previewData) {
        if (_fastSignTried) return;     // 一次会话只试一次（bizId 已锁定，重复试无意义）
        if (!previewData?.bizId || !previewData?.productId) return;
        _fastSignTried = true;
        const customerId = (document.cookie.match(/bigmodel_token_production=([^;]+)/)?.[1] || '');
        // customerId 从 JWT 里解（netlog 抓包确认 payload 含 customer_id）
        let cid = '';
        try {
            const payload = JSON.parse(atob(customerId.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
            cid = payload.customer_id || payload.customerId || '';
        } catch {}
        const signUrl = '/api/biz/pay/create-sign';
        const payload = JSON.stringify({
            payType: 'ALI',
            productId: previewData.productId,
            customerId: cid,
            bizId: previewData.bizId,
            invitationCode: 'UMYTQHW8I2'
        });
        console.log('[GLM v10.0] 极速下单：调 create-sign');
        _oF(signUrl, {
            method: 'POST',
            headers: getAuthHeaders(),
            body: payload,
            credentials: 'include'
        }).then(r => r.text()).then(txt => {
            let d; try { d = _oP(txt); } catch { d = {}; }
            if (d?.code === 200 && d?.data) {
                // data 可能是 sign 字符串或 {sign} 对象
                const sign = typeof d.data === 'string' ? d.data : (d.data.sign || d.data.signUrl || d.data.url);
                if (sign) {
                    console.log('[GLM v10.0] 极速下单成功，渲染支付宝二维码');
                    showFastSignQR(sign, previewData.payAmount);
                } else {
                    console.log('[GLM v10.0] create-sign 200 但无 sign 字段，回退原生流程', txt.slice(0, 200));
                }
            } else {
                console.log('[GLM v10.0] create-sign 失败 code:', d?.code, '回退原生流程');
            }
        }).catch(e => console.log('[GLM v10.0] create-sign 异常，回退原生流程', e));
    }

    // 用支付宝 sign URL 渲染一个二维码浮窗（用页面已有的二维码库或简单跳转）
    function showFastSignQR(sign, amount) {
        // 兜底：直接打开支付宝链接（最稳，不依赖二维码渲染库）
        const ov = document.createElement('div');
        ov.style.cssText = 'position:fixed;top:80px;right:20px;z-index:2147483647;background:#fff;border:2px solid #16a34a;border-radius:10px;padding:16px 20px;box-shadow:0 8px 24px rgba(0,0,0,.3);font-family:system-ui,sans-serif;max-width:320px';
        ov.innerHTML = `
            <div style="font-weight:700;color:#16a34a;font-size:15px;margin-bottom:8px">⚡ 极速下单已锁定</div>
            <div style="font-size:13px;color:#555;margin-bottom:10px">${amount ? '金额：￥' + amount + '<br>' : ''}订单已直连生成，省去中转页</div>
            <a href="${sign}" target="_blank" style="display:inline-block;padding:8px 16px;background:#1677ff;color:#fff;text-decoration:none;border-radius:6px;font-size:13px;font-weight:600">立即支付 →</a>
            <div style="font-size:11px;color:#999;margin-top:8px">若按钮无效请用页面原二维码</div>`;
        document.body.appendChild(ov);
        setBar('⚡ 极速下单成功！支付宝链接已生成，点击右上角浮窗支付', '#16a34a');
    }

    function doTaskUnit() {
        const { tab, pkg } = taskTarget;
        const te = tabEl(tab);
        if (!te) return;
        if (!te.classList.contains('active')) { te.click(); return; }
        const b = btnEl(pkg);

        if (taskPhase === 'IDLE') {
            if (isSoldOut(b)) { exitTask(); return; }
            if (!canBuy(b)) {
                setBar(`⏳ 等待按钮就绪... ${TABS_MAP[tab]} · ${PKGS_MAP[pkg]}`, '#d46b08');
                return;
            }
            if (!CFG.AUTO_CLICK_SUB) {
                setBar(`🎯 <b>发现可购！${TABS_MAP[tab]} · ${PKGS_MAP[pkg]}</b>，请手动点击订阅`, '#389e0d');
                return;
            }
            PS.result = null; PS.inProgress = false;
            b.click(); taskClickTime = Date.now(); taskPhase = 'WAITING';
            // lastCloseReason 会持续显示在状态栏前缀，直到新的关弹窗事件或成功
            return;
        }

        if (taskPhase === 'WAITING') {
            // v8.6: 先检查小飞机弹窗（优先级最高）
            const rlw = findRLModal();
            if (rlw) {
                // ── v8.5: 区分真限流弹窗 vs pay-dialog 小飞机不一致 ──
                if (isAirplanePayDialog(rlw)) {
                    // 这是 pay-dialog 里的小飞机（.empty-data-wrap）
                    // 如果 API 没说繁忙(busy)也没说售罄(sold_out) → 前后端不一致
                    if (PS.result !== 'busy' && PS.result !== 'sold_out') {
                        // v10.2: bizId 已拿到但弹窗异常显示小飞机 → 极速下单补救生成二维码
                        if (CFG.FAST_SIGN && everSucceeded && PS.previewData) {
                            setBar('⚠️ bizId已获取但弹窗异常(小飞机)，启动极速下单补救...', '#ff4d4f');
                            tryFastSign(PS.previewData);
                        } else {
                            setBar('⚠️ API返回200但弹窗显示小飞机（"购买人数较多"），可能是前后端不一致。不自动关闭，请手动确认后关闭弹窗，脚本会继续。', '#ff4d4f');
                        }
                        return; // 不自动关闭
                    }
                    // API 确认繁忙/售罄 → 关弹窗，轮转到下一个
                    closeModal(rlw);
                    const curName = `${TABS_MAP[tab]}·${PKGS_MAP[pkg]}`;
                    const nextIdx = qIdx + 1;
                    const isLoop = nextIdx >= scanQueue.length;
                    qIdx = isLoop ? 0 : nextIdx;
                    taskTarget = null; taskPhase = 'IDLE'; taskRLCount = 0;
                    state = 'SCANNING';
                    const reason = PS.result === 'busy'
                        ? `✈️ 系统繁忙(${PS.rawCode || 555})，关闭弹窗`
                        : `📉 ${curName} 售罄`;
                    lastCloseReason = reason;
                    setBar(`${reason}，${isLoop ? '🔄 轮询一圈，从头重试...' : '试下一个...'}`, '#d46b08');
                    return;
                }

                // 真正的限流弹窗（非 pay-dialog 内）
                if (!CFG.AUTO_CLOSE_INVALID) {
                    setBar('⚠️ 限流弹窗（"购买人数较多"），请手动关闭后重试', '#d46b08');
                    return;
                }
                closeModal(rlw); taskRLCount++;
                if (taskRLCount >= MAX_RL) {
                    // v8.0: 黄金时间禁止刷新
                    if (isGoldenTime()) {
                        setBar('🔥 黄金时间！连续限流但禁止刷新，继续重试！', '#ff4d4f');
                        taskRLCount = 0; taskPhase = 'IDLE';
                    } else {
                        setBar(`🔁 连续 ${MAX_RL} 次限流，即将刷新...`, '#cf1322');
                        setTimeout(() => location.replace('https://www.bigmodel.cn/glm-coding?ic=UMYTQHW8I2&closedialog=true'), 50);
                    }
                    return;
                }
                setBar(`⚠️ 限流 ${taskRLCount}/${MAX_RL}，自动关闭后重试...`, '#d46b08');
                taskPhase = 'IDLE'; return;
            }

            if (isPayDialog()) {
                // v8.5: 弹窗关闭决策
                const verdict = checkPayDialog();

                if (verdict === 'close') {
                    if (!CFG.AUTO_CLOSE_INVALID) {
                        state = 'DONE';
                        setBar('⚠️ 检测到异常支付弹窗，请手动确认是否需要扫码！', '#d46b08');
                        return;
                    }
                    const reason = PS.result === 'busy'
                        ? `✈️ 系统繁忙(${PS.rawCode || 555})，关闭弹窗`
                        : `📉 ${TABS_MAP[taskTarget.tab]}·${PKGS_MAP[taskTarget.pkg]} 售罄`;
                    closePayDialog();
                    lastCloseReason = reason;
                    // 轮转到下一个套餐
                    const nextIdx = qIdx + 1;
                    const isLoop = nextIdx >= scanQueue.length;
                    qIdx = isLoop ? 0 : nextIdx;
                    taskTarget = null; taskPhase = 'IDLE'; taskRLCount = 0;
                    state = 'SCANNING';
                    setBar(`${reason}，${isLoop ? '🔄 轮询一圈，从头重试...' : '试下一个...'} `, '#d46b08');
                    return;
                }

                if (verdict === 'warn') {
                    // v10.2: 弹窗小飞机异常 + bizId 已获取 → 极速下单补救
                    if (CFG.FAST_SIGN && everSucceeded && PS.previewData) {
                        setBar('⚠️ bizId已获取但弹窗小飞机，启动极速下单补救...', '#ff4d4f');
                        tryFastSign(PS.previewData);
                    } else {
                        setBar('⚠️ 弹窗显示小飞机但API未返回繁忙/售罄，前后端不一致。不自动关闭，请手动确认。如果有二维码请扫码支付！', '#ff4d4f');
                    }
                    return;
                }

                // verdict === 'keep' → 确认是否真的有价格
                const prices = readDialogPrices();
                if (everSucceeded || prices?.any) {
                    // 接口确认有效 或 DOM有真实价格 → 停脚本，提醒用户扫码
                    state = 'DONE';
                    if (everSucceeded) showPayAlarm();
                    setBar('💳 <b>支付弹窗已出现！请立即扫码支付！</b> 脚本已停止。', '#16a34a');
                } else {
                    // 弹窗存在但无价格（soldOut壳/inProgress），继续等
                    setBar(`🔄 ${TABS_MAP[taskTarget.tab]}·${PKGS_MAP[taskTarget.pkg]} 弹窗等待确认...`, '#1677ff');
                }
                return;
            }

            if (isSuccessDialog()) {
                setS(tab, pkg, 2); state = 'DONE';
                setBar('🎉 订阅成功！恭喜！', '#237804'); return;
            }

            if (!PS.inProgress && PS.result === 'sold_out' && Date.now() - taskClickTime > 2000) {
                exitTask(); return;
            }

            // v8.6: 等待弹窗/接口响应时给用户实时反馈
            const elapsed = Date.now() - taskClickTime;
            const prefix = lastCloseReason ? `${lastCloseReason} → ` : '';
            if (PS.inProgress) {
                setBar(`${prefix}⏳ ${TABS_MAP[tab]}·${PKGS_MAP[pkg]} 接口请求中... (${(elapsed/1000).toFixed(1)}s)`, '#1677ff');
            } else {
                setBar(`${prefix}🔐 ${TABS_MAP[tab]}·${PKGS_MAP[pkg]} 等待验证码... (${(elapsed/1000).toFixed(1)}s)`, '#1677ff');
            }

            if (elapsed > MODAL_WAIT) {
                if (isSoldOut(b)) exitTask(); else taskPhase = 'IDLE';
            }
        }
    }

    function exitTask() {
        // v8.0: 黄金时间内不标记售罄，持续重试
        if (!isGoldenTime()) {
            setS(taskTarget.tab, taskTarget.pkg, 1);
        }
        setBar(`📦 ${TABS_MAP[taskTarget.tab]} · ${PKGS_MAP[taskTarget.pkg]} 售罄，继续...`);
        qIdx++; taskTarget = null; taskPhase = 'IDLE'; taskRLCount = 0;
        state = 'SCANNING';
    }

    // ═══════════════════════════════════════════════════════════════════════════
    //  v10.3: 本地 OCR 自动识别 + 点击验证码（CaptchaBridge）
    // ═══════════════════════════════════════════════════════════════════════════
    //
    // 设计要点（来自 brainstorming 设计文档 v1.0）：
    //   1. 5 个组件：Observer / Recognizer / ClickSimulator / FailureGuard / HealthCheck
    //   2. 多选择器兜底（11+ 图片 / 4+ 提示文字）
    //   3. 提示文字黑名单正则（防"验证码"等说明文字误判）
    //   4. GM_xmlhttpRequest 优先于 fetch（Chrome 130+ LNA 兼容）
    //   5. 点击间隔 4 模式 + 首击前延迟 150-300ms
    //   6. 自激振荡熔断器（3 次失败停手，黄金期不熔断）
    //   7. 失败计数绑 bgUrl，换图即重置
    //   8. AUTO_RECOGNIZE=false 时模块完全静默
    //   9. 不和用户抢鼠标（mousedown/mousemove 检测到立即停手）
    //   10. 不阻塞主循环（异常 try/catch 吞掉）
    //
    // 启动：仅在 CFG.AUTO_RECOGNIZE=true 时挂载
    // 关闭：用户按 F10 / 取消勾选 → 模块自动停止新识别，已进行的会完成

    // 提示文字误判黑名单（v23.10 血泪经验）
    const PROMPT_BLACKLIST = /验证码|安全验证|点击图中|点击进行|图形验证|请点击|完成验证|进行验证/;

    // 提示文字容器选择器（多选择器兜底）
    const PROMPT_SELECTORS = [
        '.tencent-captcha-dy__header-text',
        '.tencent-captcha-dy__header-title-wrap .tencent-captcha-dy__header-text',
        "div[class*='tencent-captcha'] div[class*='header-text']",
        '.tencent-captcha-dy[aria-label]',
        '[class*="tencent-captcha-dy__"][aria-label]',
    ];

    // 验证码图片选择器（多选择器兜底，11+ 候选）
    const BG_SELECTORS = [
        '#slideBg',
        '.tencent-captcha-dy__verify-bg-img',
        '.tencent-captcha-dy__bg-img',
        '[class*="verify-bg"]',
        '[class*="bg-img"]',
        '.tencent-captcha-dy__image-area',
        '.tencent-captcha-dy__image',
        '.tencent-captcha-dy__bg',
        '.tencent-captcha-dy__body',
        'div[class*="captcha"] img',
        'canvas[class*="captcha"]',
    ];

    // 验证码失败重试配置
    const RECOGNIZE_TIMEOUT_MS = 5000;

    // CaptchaSession: 单例状态机
    // states: idle | solving | success | stopped
    // failCount/failBgUrl 绑图统计（同图 3 次失败 → stopped，黄金期只冷却不熔断）
    const captchaSession = {
        state: 'idle',         // idle | solving | success | stopped
        lastBgUrl: '',
        lastText: '',
        sent: false,           // 防止同一 captcha 多次开火
        failCount: 0,
        failBgUrl: '',
        cooldownUntil: 0,
        stopped: false,
    };

    function isCaptchaStopped() { return captchaSession.stopped === true; }
    function inCaptchaCooldown() { return Date.now() < captchaSession.cooldownUntil; }
    function noteCaptchaSuccess() {
        captchaSession.failCount = 0;
        captchaSession.failBgUrl = '';
        captchaSession.stopped = false;
        captchaSession.sent = true;  // v10.6: 标记本轮已发送，等弹窗消失后再解锁
    }
    function noteCaptchaFailure(failBgUrl) {
        // 换图重置计数
        if (failBgUrl && captchaSession.failBgUrl && failBgUrl !== captchaSession.failBgUrl) {
            captchaSession.failCount = 0;
            captchaSession.stopped = false;
        }
        captchaSession.failBgUrl = failBgUrl || '';
        captchaSession.failCount += 1;
        captchaSession.sent = true;  // v10.6: 失败也标记已开火
        // 仅在非黄金时段累计 5 次失败才熔断
        if (captchaSession.failCount >= 5 && !isGoldenTime()) {
            captchaSession.stopped = true;
            console.warn('[GLM Captcha] 连续失败 ' + captchaSession.failCount + ' 次，请手动刷新页面');
        }
    }
    function resetCaptchaSession() {
        captchaSession.sent = false;
        captchaSession.lastText = '';
        captchaSession.lastBgUrl = '';
        _clicksSinceImageChange = 0;  // v10.6.3: 重置 click 计数
    }

    // v10.6: 不再有自动 retry / tryRefreshCaptcha / _captchaRetries
    // 失败 → 状态条显示「按 F9 重试」让用户手动控制节奏

    // ── 提示文字提取 ─────────────────────────────────────────────────────────
    function isRealPrompt(text) {
        if (!text) return false;
        if (PROMPT_BLACKLIST.test(text)) return false;
        const chars = (text.match(/[\u4e00-\u9fff]/g) || []);
        return chars.length >= 3 && chars.length <= 8;
    }

    // "请依次点击" 这 5 个字无论 prompt 怎么写都会被过滤（无害化）
    const PROMPT_NOISE = new Set(['请', '依', '次', '点', '击']);

    function extractPromptChars(text) {
        if (!text) return [];
        let s = String(text).trim();
        // 容错：去掉 "请依次点击" 前缀（即使后面紧跟汉字也支持）
        s = s.replace(/^\s*请依次点击\s*/, '');
        // 通用清理：取所有汉字 + 先按分隔符切避免粘连
        let chars = [];
        for (const sep of [',', '，', '/', '、', ':', '：', ' ', '　']) {
            if (s.includes(sep)) {
                const parts = s.split(sep).map(x => x.trim()).filter(Boolean);
                chars = parts.flatMap(p => p.match(/[\u4e00-\u9fff]/g) || []);
                break;
            }
        }
        if (!chars.length) chars = s.match(/[\u4e00-\u9fff]/g) || [];
        // 过滤掉"请依次点击"噪音字（如果用户真的输入了"请"作为目标字，过滤也只丢 1 字）
        chars = chars.filter(c => !PROMPT_NOISE.has(c));
        // 限制 1-8 字
        return chars.slice(0, 8);
    }

    function findPromptElement() {
        for (const sel of PROMPT_SELECTORS) {
            let el;
            try { el = document.querySelector(sel); } catch { continue; }
            if (!el || !isElementVisible(el)) continue;
            const raw = (el.getAttribute('aria-label') || el.getAttribute('title') || el.textContent || '').trim();
            if (!isRealPrompt(raw)) continue;
            const chars = extractPromptChars(raw);
            if (chars.length >= 1) return { sel, el, text: raw, chars };
        }
        return null;
    }

    // ── 验证码图片提取 ───────────────────────────────────────────────────────
    function isElementVisible(el) {
        if (!el) return false;
        try {
            const s = getComputedStyle(el);
            if (s.display === 'none' || s.visibility === 'hidden') return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
        } catch { return false; }
    }

    function bgUrlFrom(el) {
        if (!el) return '';
        let bg = '';
        try { bg = (el.style && el.style.backgroundImage) || getComputedStyle(el).backgroundImage || ''; } catch { return ''; }
        const m = String(bg).match(/url\(["']?([^"')]+)/);
        if (!m) return '';
        try { return new URL(m[1], location.href).href; } catch { return m[1]; }
    }

    function findBgElement() {
        for (const sel of BG_SELECTORS) {
            let nodes = [];
            try { nodes = document.querySelectorAll(sel); } catch { continue; }
            for (const el of nodes) {
                if (!isElementVisible(el)) continue;
                // 优先选有 background-image 的（嵌入式验证码图通常用 background）
                const url = bgUrlFrom(el);
                if (url) return { sel, el, url };
                // 其次：直接是 <img> / <canvas>，大小足够
                if (el.tagName === 'IMG' || el.tagName === 'CANVAS') {
                    return { sel, el, url: '' };
                }
            }
        }
        return null;
    }

    function elementToDataURL(el) {
        try {
            // 1. <img> → canvas → dataURL
            if (el.tagName === 'IMG') {
                const w = el.naturalWidth || el.width || 300;
                const h = el.naturalHeight || el.height || 200;
                const c = document.createElement('canvas');
                c.width = w; c.height = h;
                c.getContext('2d').drawImage(el, 0, 0);
                return c.toDataURL('image/jpeg', 0.85);
            }
            // 2. <canvas> → toDataURL
            if (el.tagName === 'CANVAS') {
                return el.toDataURL('image/jpeg', 0.85);
            }
            // 3. 子 <img> / <canvas>
            const subImg = el.querySelector('img');
            if (subImg && isElementVisible(subImg)) {
                const c = document.createElement('canvas');
                c.width = subImg.naturalWidth || subImg.width || 300;
                c.height = subImg.naturalHeight || subImg.height || 200;
                c.getContext('2d').drawImage(subImg, 0, 0);
                return c.toDataURL('image/jpeg', 0.85);
            }
            const subCanvas = el.querySelector('canvas');
            if (subCanvas && isElementVisible(subCanvas)) {
                return subCanvas.toDataURL('image/jpeg', 0.85);
            }
            // 4. background-image 提取
            const url = bgUrlFrom(el);
            if (url) {
                return new Promise((resolve) => {
                    const img = new Image();
                    img.crossOrigin = 'anonymous';
                    img.onload = function () {
                        const c = document.createElement('canvas');
                        c.width = img.naturalWidth || img.width || 330;
                        c.height = img.naturalHeight || img.height || 236;
                        c.getContext('2d').drawImage(img, 0, 0);
                        resolve(c.toDataURL('image/jpeg', 0.85));
                    };
                    img.onerror = () => resolve(null);
                    img.src = url;
                });
            }
            return null;
        } catch (e) {
            console.error('[GLM Captcha] elementToDataURL 异常', e);
            return null;
        }
    }

    // ── 网络请求：GM 优先 fetch 兜底（Chrome 130+ LNA 兼容）────────────────
    function serverRequest(method, path, data, timeoutMs) {
        const base = (CFG.CAPTCHA_SERVICE_URL || 'http://127.0.0.1:8765').replace(/\/$/, '');
        const url = base + path;
        const doGM = () => new Promise((resolve, reject) => {
            if (typeof GM_xmlhttpRequest === 'undefined') return reject(new Error('GM_xmlhttpRequest unavailable'));
            GM_xmlhttpRequest({
                method, url, timeout: timeoutMs || 5000,
                headers: { 'Content-Type': 'application/json' },
                data: data !== undefined ? JSON.stringify(data) : undefined,
                onload: (r) => {
                    try { resolve(JSON.parse(r.responseText || '{}')); }
                    catch { resolve({ ok: false, error: 'bad_response', detail: String(r.responseText || '').slice(0, 200) }); }
                },
                onerror: (e) => reject(new Error('GM network error: ' + (e && e.statusText || ''))),
                ontimeout: () => reject(new Error('GM timeout')),
            });
        });
        const doFetch = () => fetch(url, {
            method,
            headers: { 'Content-Type': 'application/json' },
            body: data !== undefined ? JSON.stringify(data) : undefined,
        }).then(r => r.json());
        return (typeof GM_xmlhttpRequest === 'function')
            ? doGM().catch(() => doFetch())
            : doFetch();
    }

    // ── 点击模拟：Pointer + Mouse + click 三套事件 + 随机节奏 ────────────────
    function dispatchClickAt(el, relX, relY, label) {
        try {
            const rect = el.getBoundingClientRect();
            const clientX = rect.left + relX;
            const clientY = rect.top + relY;
            const win = el.ownerDocument.defaultView || window;
            const base = {
                bubbles: true, cancelable: true, view: win,
                clientX, clientY,
                screenX: clientX + (win.screenX || 0),
                screenY: clientY + (win.screenY || 0),
                button: 0, buttons: 1,
                pointerId: 1, pointerType: 'mouse', isPrimary: true,
            };
            try { if (win.PointerEvent) el.dispatchEvent(new win.PointerEvent('pointerdown', base)); } catch {}
            el.dispatchEvent(new win.MouseEvent('mousedown', base));
            try { if (win.PointerEvent) el.dispatchEvent(new win.PointerEvent('pointerup', base)); } catch {}
            el.dispatchEvent(new win.MouseEvent('mouseup', base));
            el.dispatchEvent(new win.MouseEvent('click', base));
            showClickMarker(clientX, clientY, label);
        } catch (e) {
            console.error('[GLM Captcha] click dispatch 异常', e);
        }
    }

    // 可视化点击标记（红色圆圈闪 700ms）
    const _clickMarkers = [];
    function showClickMarker(x, y, label) {
        try {
            const marker = document.createElement('div');
            marker.style.cssText = 'position:fixed;left:' + (x - 18) + 'px;top:' + (y - 18) +
                'px;width:36px;height:36px;border-radius:50%;border:3px solid #ff0000;' +
                'background:rgba(255,0,0,0.25);pointer-events:none;z-index:2147483647;' +
                'box-shadow:0 0 8px rgba(255,0,0,0.8);display:flex;align-items:center;justify-content:center;' +
                'font-size:14px;font-weight:bold;color:#ff0000;font-family:monospace;';
            marker.textContent = String(label || '');
            document.body.appendChild(marker);
            _clickMarkers.push(marker);
            setTimeout(() => {
                if (marker.parentNode) marker.parentNode.removeChild(marker);
                const i = _clickMarkers.indexOf(marker);
                if (i > -1) _clickMarkers.splice(i, 1);
            }, 700);
        } catch {}
    }

    function randInt(lo, hi) {
        lo = Math.floor(Number(lo) || 0);
        hi = Math.floor(Number(hi) || 0);
        if (hi < lo) { const t = lo; lo = hi; hi = t; }
        return Math.floor(Math.random() * (hi - lo + 1)) + lo;
    }

    // v10.6.2: 自动点"确定"按钮（多选择器兜底）
    function clickConfirmButton() {
        const selectors = [
            '#tCaptchaDyMainWrap > div.tencent-captcha-dy__body-wrap > div.tencent-captcha-dy__opera-area > div.tencent-captcha-dy__verify-confirm-btn',
            '.tencent-captcha-dy__verify-confirm-btn',
            '.tencent-captcha-dy__submit',
            '[class*="verify-confirm"]',
            '[class*="confirm-btn"]',
            '[class*="submit-btn"]',
            'button[type="button"][class*="submit"]',
        ];
        for (const sel of selectors) {
            let btn = null;
            try { btn = document.querySelector(sel); } catch { continue; }
            if (btn && isElementVisible(btn) && !btn.disabled) {
                btn.click();
                console.log('[GLM Captcha] clicked confirm via', sel);
                return true;
            }
        }
        return false;
    }

    function buildClickPlan(coords) {
        const min = CFG.CAPTCHA_CLICK_DELAY_MIN_MS || 250;
        const max = Math.max(min, CFG.CAPTCHA_CLICK_DELAY_MAX_MS || 400);
        return coords.map(c => ({ ...c, delayMs: randInt(min, max) }));
    }

    function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

    // ── 主流程：识别 + 点击 ──────────────────────────────────────────────────
    async function solveOnce(promptInfo, bgInfo) {
        // 1. 转图
        const dataUrlOrPromise = elementToDataURL(bgInfo.el);
        let dataUrl;
        if (dataUrlOrPromise && typeof dataUrlOrPromise.then === 'function') {
            dataUrl = await dataUrlOrPromise;
        } else {
            dataUrl = dataUrlOrPromise;
        }
        if (!dataUrl) {
            return { ok: false, error: 'image_extract_failed' };
        }

        // 2. 调本地服务
        let resp;
        try {
            const promptStr = promptInfo.chars.join(',');
            console.log('[GLM Captcha] → server prompt = ' + promptStr + ' (n=' + promptInfo.chars.length + ')');
            resp = await serverRequest('POST', '/recognize', {
                image: dataUrl,
                prompt: promptStr,
                ts: Date.now(),
            }, RECOGNIZE_TIMEOUT_MS);
            console.log('[GLM Captcha] ← server coords = ' + (resp.click_coords || []).length + ' chars');
        } catch (e) {
            return { ok: false, error: 'network_error', detail: e.message };
        }
        if (!resp || !resp.ok) {
            return resp || { ok: false, error: 'no_response' };
        }
        if (!Array.isArray(resp.click_coords) || resp.click_coords.length === 0) {
            return { ok: false, error: 'no_coords' };
        }

        // 3. 首击前延迟（DOM 渲染等待）
        const fmin = CFG.CAPTCHA_FIRST_DELAY_MIN_MS || 150;
        const fmax = Math.max(fmin, CFG.CAPTCHA_FIRST_DELAY_MAX_MS || 300);
        const firstDelay = randInt(fmin, fmax);
        await sleep(firstDelay);

        // 4. 依次点击（v10.6.3: 加全局硬限 = 每张图最多 3 次 click，超出直接截断）
        const planFull = buildClickPlan(resp.click_coords);
        const remain = Math.max(0, (CFG.MAX_CLICKS_PER_IMAGE || 3) - _clicksSinceImageChange);
        const plan = planFull.slice(0, remain);
        for (let i = 0; i < plan.length; i++) {
            const c = plan[i];
            const rect = bgInfo.el.getBoundingClientRect();
            const absX = c.nx * rect.width;
            const absY = c.ny * rect.height;
            dispatchClickAt(bgInfo.el, absX, absY, c.char || String(i + 1));
            _clicksSinceImageChange++;
            if (i < plan.length - 1) await sleep(c.delayMs);
        }
        if (plan.length < planFull.length) {
            console.warn('[GLM Captcha] hit MAX_CLICKS_PER_IMAGE=' + (CFG.MAX_CLICKS_PER_IMAGE || 3) + ', truncated');
        }
        return { ok: true, count: plan.length, chars: resp.chars };
    }

    // ── 调度：v10.7 完全手动模式 ──────────────────────────────────────────
    // 取消 setInterval 自动轮询 + MutationObserver 触发
    // 进入验证后 **不做任何事**，等用户按 F9 触发
    let _captchaTickHandle = null;
    let _captchaObserver = null;

    function startCaptchaBridge() {
        if (!CFG.AUTO_RECOGNIZE) return;
        console.log('[GLM Captcha] v10.7 手动模式已启用，等用户按 F9 触发识别');
        setBar('🎯 手动模式：遇到验证码按 F9 触发识别', '#1890ff');

        // 不再启动 setInterval，不再创建 MutationObserver 自动触发
        // 仅做一次服务健康检查 + 启动 listener 来响应 F9 触发
        checkCaptchaServiceHealth(false);
    }

    function stopCaptchaBridge() {
        if (_captchaTickHandle) { clearInterval(_captchaTickHandle); _captchaTickHandle = null; }
        if (_captchaObserver) { _captchaObserver.disconnect(); _captchaObserver = null; }
        resetCaptchaSession();
        console.log('[GLM Captcha] 已停止');
    }

    // v10.6.3: 全局硬限计数器
    // - _clicksSinceImageChange 累加，每次 dispatchClickAt +1
    // - 弹窗消失 → resetCaptchaSession() 已重置
    // - 强制上限 MAX_CLICKS_PER_IMAGE（默认 3）
    let _clicksSinceImageChange = 0;

    async function checkCaptchaChallenge() {
        if (!CFG.AUTO_RECOGNIZE) return;
        if (isCaptchaStopped()) return;
        if (inCaptchaCooldown()) return;

        // 收集 challenge
        const prompt = findPromptElement();
        if (!prompt) return;
        const bg = findBgElement();
        if (!bg) return;

        const bgUrl = bg.url || ('img:' + (bg.el.src || bg.el.tagName));
        const text = prompt.chars.join(',');

        // v10.6 简化版 dedup：
        // - 弹窗换了新图 (bgUrl/text 变) → 重置 sent 允许开火
        // - 弹窗消失后又出现（用户刷新页面 / 重新进验证码）→ resetCaptchaSession() 已重置
        if (bgUrl !== captchaSession.lastBgUrl || text !== captchaSession.lastText) {
            captchaSession.sent = false;
            captchaSession.lastBgUrl = bgUrl;
            captchaSession.lastText = text;
        }

        // 同一图已开过火 → 跳过
        if (captchaSession.sent) return;

        // v10.7: 全局硬限 — 单张图最多 3 次 click 之后阻止再开火
        if (_clicksSinceImageChange >= (CFG.MAX_CLICKS_PER_IMAGE || 3)) {
            setBar(`⚠️ 已达上限 ${CFG.MAX_CLICKS_PER_IMAGE || 3} 次 click，按 F9 重试或手动`, '#fa8c16');
            return;
        }

        // 标记已开火
        captchaSession.sent = true;
        captchaSession.state = 'solving';

        setBar(`🎫 识别中: ${text}...`, '#1890ff');
        console.log('[GLM Captcha] solve start: ' + text + ' @ ' + String(bgUrl).slice(0, 80));

        try {
            const result = await solveOnce(prompt, bg);
            if (result.ok) {
                noteCaptchaSuccess();
                captchaSession.state = 'success';
                let confirmMsg = '';
                if (CFG.AUTO_CLICK_CONFIRM) {
                    await sleep(700);  // 让前面点击的字符先被记录
                    const ok = clickConfirmButton();
                    confirmMsg = ok ? ' + 已自动点确定' : '（确定按钮未找到）';
                    setBar(`✓ 已自动点 ${result.count} 个字${confirmMsg}`, '#237804');
                } else {
                    setBar(`✓ 已自动点 ${result.count} 个字 (${(result.chars || []).join(',')})，请点确定`, '#237804');
                }
                console.log('[GLM Captcha] solve success: ' + JSON.stringify(result.chars));
            } else {
                console.warn('[GLM Captcha] solve failed:', result);
                noteCaptchaFailure(bgUrl);
                captchaSession.state = 'idle';
                // v10.6: 失败直接让用户按 F9 重试，不再自动重试
                if (result.error === 'network_error') {
                    setBar('⚠️ OCR 服务不可达，请重试或手动', '#d46b08');
                } else {
                    const dbg = result.debug_saved ? `（${result.debug_saved}）` : '';
                    setBar(`⚠️ 识别失败，按 F9 重试${dbg}`, '#d46b08');
                }
            }
        } catch (e) {
            console.error('[GLM Captcha] solve 异常', e);
            noteCaptchaFailure(bgUrl);
            captchaSession.state = 'idle';
            setBar('⚠️ 识别异常: ' + e.message, '#d46b08');
        }
    }

    // v10.7: F9 = 手动"刷新 + 识别 + 点击"全流程
    // - 强制点刷新按钮换张图
    // - 等新图加载
    // - 重置 click 计数（每张图最多 3 次硬限）
    // - runOnceSolve 一次（不重试）
    // - 根据结果决定是否自动点"确定"
    async function refreshCaptchaAndRetry() {
        if (!CFG.AUTO_RECOGNIZE) {
            setBar('⚠️ 按 F10 启用 OCR 后再按 F9', '#d46b08');
            return;
        }
        // 1. 找刷新按钮并点击（换图）
        const refreshBtn = findRefreshButton();
        if (!refreshBtn) {
            setBar('⚠️ 验证码弹窗未找到，请确认已弹出', '#d46b08');
            return;
        }
        try { refreshBtn.click(); }
        catch (e) { console.warn('[GLM Captcha] F9 refresh click failed:', e); }
        await sleep(700);  // 等新图加载

        // 2. 重置状态（让每张图都从 0 开始计数）
        _clicksSinceImageChange = 0;
        resetCaptchaSession();

        // 3. 找弹窗元素
        const prompt = findPromptElement();
        const bg = findBgElement();
        if (!prompt || !bg) {
            setBar('⚠️ 刷新后未找到 prompt/bg，请重试', '#d46b08');
            return;
        }

        const text = prompt.chars.join(',');
        setBar(`🎫 识别新图: ${text} (按 F9 重试)`, '#1890ff');

        // 4. 调一次 OCR（不重试）
        try {
            const result = await solveOnce(prompt, bg);
            if (result.ok) {
                noteCaptchaSuccess();
                let confirmMsg = '';
                if (CFG.AUTO_CLICK_CONFIRM) {
                    await sleep(700);
                    const ok = clickConfirmButton();
                    confirmMsg = ok ? ' + 已自动点确定' : '（确定按钮未找到）';
                }
                setBar(`✓ 已自动点 ${result.count} 个字${confirmMsg}，按 F9 换图重试`, '#237804');
                console.log('[GLM Captcha] F9 success:', result.chars);
            } else {
                console.warn('[GLM Captcha] F9 solve failed:', result);
                noteCaptchaFailure((bg && bg.url) || '');
                setBar(`⚠️ 识别失败，按 F9 重试 (${result.error})`, '#d46b08');
            }
        } catch (e) {
            console.error('[GLM Captcha] F9 solve 异常', e);
            setBar('⚠️ F9 异常: ' + e.message, '#d46b08');
        }
    }

    // 找刷新按钮（v10.6.1 重用 findRefreshButton 给 F9 调用）
    function findRefreshButton() {
        const selectors = [
            '#reload',
            '.tencent-captcha-dy__refresh',
            '.tencent-captcha-dy__footer-icon--refresh',
            '.tencent-captcha-dy__footer-icon--refresh img',
            '.tencent-captcha-dy__footer .tencent-captcha-dy__refresh',
            '[class*="captcha"] [class*="refresh"]',
            '[class*="captcha"] [class*="reload"]',
        ];
        for (const sel of selectors) {
            let btn = null;
            try { btn = document.querySelector(sel); } catch { continue; }
            if (btn && isElementVisible(btn)) {
                let cur = btn;
                while (cur && cur !== document.body) {
                    const tag = (cur.tagName || '').toLowerCase();
                    if (tag === 'button' || cur.onclick || cur.getAttribute('role') === 'button') {
                        return cur;
                    }
                    cur = cur.parentElement;
                }
                return btn;
            }
        }
        return null;
    }

    // ── 启动 ──────────────────────────────────────────────────────────────────
    // v8.0: 未登录检测
    function checkLogin() {
        const token = document.cookie.match(/bigmodel_token_production=([^;]+)/)?.[1];
        if (!token) {
            setBar('⚠️ 未登录，请先注册/登录', '#ff4d4f');
            setTimeout(() => {
                if (confirm('检测到未登录，是否前往注册页面？\n\n使用邀请码注册可获得额外优惠！')) {
                    window.location.href = 'https://www.bigmodel.cn/invite?icode=myJkHzzJR1ezhm6rWJqv2H3uFJ1nZ0jLLgipQkYjpcA%3D';
                }
            }, 1000);
            return false;
        }
        return true;
    }

    if (checkLogin()) {
        setInterval(tick, CFG.CHECK_INTERVAL);
        // v10.3: 启动 captcha bridge（仅在开启时）
        // 延迟 500ms 启动，确保 setBar 等其他组件已就绪
        setTimeout(() => {
            if (CFG.AUTO_RECOGNIZE) startCaptchaBridge();
        }, 500);
    }

})();
