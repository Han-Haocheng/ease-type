/*
 * Smart Pair Wrap (智能配对包裹)
 * 选中文本后按触发键：自动补全配对符号包裹选区，或应用思源行级格式。
 * CommonJS，无第三方依赖。插入通过编辑器公开接口完成，计入思源撤销栈。
 */
const {Plugin, Setting, showMessage, confirm, getActiveEditor, getAllEditor, getFrontend} = require("siyuan");

const FORMAT_OPTIONS = [
    ["em", "倾斜 *"],
    ["strong", "加粗 **"],
    ["s", "删除线 ~~"],
    ["u", "下划线"],
    ["mark", "高亮 =="],
    ["sup", "上标 ^"],
    ["sub", "下标 ~"],
    ["code", "行内代码 `"],
    ["inline-math", "行内公式 $"],
];

const DEFAULT_RULES = [
    {trigger: "(", mode: "text", prefix: "(", suffix: ")", upgradeRef: true, enabled: true},
    {trigger: "（", mode: "text", prefix: "（", suffix: "）", enabled: true},
    {trigger: "[", mode: "text", prefix: "[", suffix: "]", upgradeRef: true, enabled: true},
    {trigger: "【", mode: "text", prefix: "【", suffix: "】", upgradeRef: true, enabled: true},
    {trigger: "{", mode: "text", prefix: "{", suffix: "}", enabled: true},
    {trigger: "<", mode: "text", prefix: "<", suffix: ">", doublePrefix: "", doubleSuffix: "", enabled: true},
    {trigger: "《", mode: "text", prefix: "《", suffix: "》", doublePrefix: "", doubleSuffix: "", enabled: true},
    {trigger: "「", mode: "text", prefix: "「", suffix: "」", doublePrefix: "", doubleSuffix: "", enabled: true},
    {trigger: "『", mode: "text", prefix: "『", suffix: "』", doublePrefix: "", doubleSuffix: "", enabled: true},
    {trigger: "〖", mode: "text", prefix: "〖", suffix: "〗", doublePrefix: "", doubleSuffix: "", enabled: true},
    {trigger: "〈", mode: "text", prefix: "〈", suffix: "〉", doublePrefix: "", doubleSuffix: "", enabled: true},
    {trigger: "\"", mode: "text", prefix: "\"", suffix: "\"", doublePrefix: "", doubleSuffix: "", enabled: true},
    {trigger: "'", mode: "text", prefix: "'", suffix: "'", doublePrefix: "", doubleSuffix: "", enabled: true},
    {trigger: "“", mode: "text", prefix: "“", suffix: "”", doublePrefix: "", doubleSuffix: "", enabled: true},
    {trigger: "‘", mode: "text", prefix: "‘", suffix: "’", doublePrefix: "", doubleSuffix: "", enabled: true},
    {trigger: "`", mode: "format", format: "code", upgradeFormat: "", enabled: true},
    {trigger: "$", mode: "format", format: "inline-math", upgradeFormat: "", enabled: true},
    {trigger: "*", mode: "format", format: "em", upgradeFormat: "", enabled: true},
    {trigger: "~", mode: "format", format: "sub", upgradeFormat: "s", enabled: true},
    {trigger: "·", mode: "format", format: "code", upgradeFormat: "", enabled: true},
    {trigger: "^", mode: "format", format: "sup", upgradeFormat: "", enabled: true},
    {trigger: "=", mode: "format", format: "mark", upgradeFormat: "", enabled: true},
];

const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function firstChar(s) {
    const arr = Array.from(s || "");
    return arr.length === 1 ? arr[0] : null;
}

function normalizeRule(r) {
    if (!r || typeof r !== "object") {
        return null;
    }
    const trigger = firstChar(typeof r.trigger === "string" ? r.trigger : "");
    if (!trigger) {
        return null;
    }
    const s = (v) => (typeof v === "string" ? v : "");
    return {
        trigger,
        mode: r.mode === "format" ? "format" : "text",
        prefix: s(r.prefix),
        suffix: s(r.suffix),
        upgradeRef: r.upgradeRef === true,
        format: s(r.format),
        upgradeFormat: s(r.upgradeFormat),
        enabled: r.enabled !== false,
    };
}

/* 0.1.0-0.1.2 保存的规则不含 upgradeRef 字段（那时是双符号升级）；
 * 凡无该字段的 ( [ 【 规则一律迁移为块引用升级，避免配置盲区 */
function migrateSavedRules(rawRules) {
    const legacyTriggers = ["(", "[", "【"];
    return rawRules.map((r) => {
        if (r && typeof r === "object" && legacyTriggers.includes(r.trigger) && r.upgradeRef === undefined) {
            const def = DEFAULT_RULES.find((d) => d.trigger === r.trigger);
            if (def) {
                return Object.assign({}, def);
            }
        }
        return r;
    });
}

function mergeConfig(saved) {
    const cfg = {
        enabled: saved && typeof saved.enabled === "boolean" ? saved.enabled : true,
        doubleWindow: saved && Number.isFinite(saved.doubleWindow) ? Math.max(0, Math.floor(saved.doubleWindow)) : 400,
        insertAfter: saved && typeof saved.insertAfter === "boolean" ? saved.insertAfter : true,
        rules: [],
    };
    if (saved && Array.isArray(saved.rules)) {
        cfg.rules = migrateSavedRules(saved.rules).map(normalizeRule).filter(Boolean);
    }
    if (cfg.rules.length === 0) {
        cfg.rules = DEFAULT_RULES.map((r) => Object.assign({}, r));
    }
    return cfg;
}

function closestBlockOf(node, root) {
    let el = node.nodeType === 1 ? node : node.parentElement;
    while (el && el !== root) {
        if (el.getAttribute && el.getAttribute("data-node-id")) {
            return el;
        }
        el = el.parentElement;
    }
    return null;
}

function fragmentHTML(range) {
    const tmp = document.createElement("div");
    tmp.appendChild(range.cloneContents());
    return tmp.innerHTML;
}

/* 以 root 为原点，把 (node, offset) 换算为绝对文本偏移（UTF-16 单位） */
function absOffset(root, node, offset) {
    const r = document.createRange();
    r.selectNodeContents(root);
    r.setEnd(node, offset);
    return r.toString().length;
}

/* 在 root 中寻找绝对文本偏移 abs 对应的文本节点位置 */
function locateByAbsOffset(root, abs) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let acc = 0;
    let n = walker.nextNode();
    while (n) {
        const len = n.data.length;
        if (acc + len >= abs) {
            return {node: n, offset: Math.max(0, abs - acc)};
        }
        acc += len;
        n = walker.nextNode();
    }
    return null;
}

/* 从折叠光标向前回退 units 个字符，返回新的折叠 Range；失败返回 null */
function caretBack(range, units, root) {
    if (units <= 0 || !range || !range.collapsed) {
        return null;
    }
    const abs = absOffset(root, range.startContainer, range.startOffset);
    const target = abs - units;
    if (target < 0) {
        return null;
    }
    const pos = locateByAbsOffset(root, target);
    if (!pos) {
        return null;
    }
    const r = document.createRange();
    r.setStart(pos.node, pos.offset);
    r.collapse(true);
    return r;
}

/* 在 root 中构建覆盖绝对文本偏移 [a,b) 的 Range；越界时返回 null */
function buildRangeByAbs(root, a, b) {
    if (a < 0 || b < a) {
        return null;
    }
    const startPos = locateByAbsOffset(root, a);
    if (!startPos) {
        return null;
    }
    const endPos = locateByAbsOffset(root, b);
    if (!endPos) {
        return null;
    }
    try {
        const r = document.createRange();
        r.setStart(startPos.node, startPos.offset);
        r.setEnd(endPos.node, endPos.offset);
        return r;
    } catch (e) {
        return null;
    }
}

class SmartPairWrapPlugin extends Plugin {
    onload() {
        this.disposed = false;
        this.lastPress = null;
        this.lastWrap = null;
        this.persistTimer = null;

        const boundKey = (e) => this.handleKeyDown(e);
        const boundInput = (e) => this.handleBeforeInput(e);
        this.boundKey = boundKey;
        this.boundInput = boundInput;

        return this.loadData("config.json").then((saved) => {
            if (this.disposed) {
                return;
            }
            this.config = mergeConfig(saved && typeof saved === "object" ? saved : null);
            const fe = getFrontend();
            if (fe === "desktop" || fe === "desktop-window") {
                document.addEventListener("keydown", boundKey, true);
                document.addEventListener("beforeinput", boundInput, true);
            }
            this.buildSetting();
        }).catch((err) => {
            console.error("smart-pair-wrap: load config failed", err);
            this.config = mergeConfig(null);
            this.buildSetting();
        });
    }

    onunload() {
        this.disposed = true;
        if (this.boundKey) {
            document.removeEventListener("keydown", this.boundKey, true);
            this.boundKey = null;
        }
        if (this.boundInput) {
            document.removeEventListener("beforeinput", this.boundInput, true);
            this.boundInput = null;
        }
        if (this.persistTimer) {
            clearTimeout(this.persistTimer);
            this.persistTimer = null;
        }
        this.lastPress = null;
        this.lastWrap = null;
    }

    /* ---------- 配置持久化 ---------- */

    persist() {
        if (this.disposed || !this.config) {
            return;
        }
        if (this.persistTimer) {
            clearTimeout(this.persistTimer);
        }
        this.persistTimer = setTimeout(() => {
            this.persistTimer = null;
            if (this.disposed) {
                return;
            }
            this.saveData("config.json", this.config).catch((err) => {
                console.error("smart-pair-wrap: save config failed", err);
            });
        }, 300);
    }

    /* ---------- 按键拦截 ---------- */

    matchRule(ch) {
        if (!ch || !this.config || !this.config.enabled) {
            return null;
        }
        return this.config.rules.find((r) => r.enabled && r.trigger === ch) || null;
    }

    isUpgradePress(trigger) {
        if (!this.config || !(this.config.doubleWindow > 0) || !this.lastPress) {
            return false;
        }
        const now = Date.now();
        return this.lastPress.trigger === trigger && this.lastPress.wasWrap === true &&
            (now - this.lastPress.time) <= this.config.doubleWindow;
    }

    /* 连按达到上限后忽略后续按键，避免无限叠加符号（仅对有时窗升级的格式键生效） */
    isUpgradeLocked(rule) {
        if (rule.mode !== "format" || !rule.upgradeFormat) {
            return false;
        }
        return !!(this.lastPress && this.lastPress.trigger === rule.trigger && (this.lastPress.count || 1) >= 2 &&
            this.isUpgradePress(rule.trigger));
    }

    recordPress(trigger) {
        const now = Date.now();
        if (this.lastPress && this.lastPress.trigger === trigger && this.lastPress.wasWrap === true &&
            (now - this.lastPress.time) <= (this.config ? this.config.doubleWindow : 400)) {
            this.lastPress = {trigger, time: now, wasWrap: true, count: (this.lastPress.count || 1) + 1};
        } else {
            this.lastPress = {trigger, time: now, wasWrap: true, count: 1};
        }
    }

    resolveContext() {
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) {
            return null;
        }
        const range = sel.getRangeAt(0);
        if (range.collapsed) {
            return null;
        }
        const startNode = range.startContainer;
        const startEl = startNode.nodeType === 1 ? startNode : startNode.parentElement;
        if (!startEl) {
            return null;
        }
        const wysiwygEl = startEl.closest(".protyle-wysiwyg");
        if (!wysiwygEl ||
            !wysiwygEl.contains(range.endContainer.nodeType === 1 ? range.endContainer : range.endContainer.parentElement)) {
            return null;
        }
        if (window.siyuan && window.siyuan.config && window.siyuan.config.readonly) {
            return null;
        }
        if (startEl.closest(".CodeMirror") || startEl.closest('[data-type="NodeCodeBlock"]')) {
            return null;
        }
        let ip = null;
        try {
            const active = typeof getActiveEditor === "function" ? getActiveEditor() : null;
            if (active && active.protyle && active.protyle.wysiwyg &&
                active.protyle.wysiwyg.element === wysiwygEl) {
                ip = active.protyle;
            }
        } catch (e) {
            ip = null;
        }
        if (!ip && typeof getAllEditor === "function") {
            const editors = getAllEditor() || [];
            for (let i = 0; i < editors.length; i++) {
                const p = editors[i] && editors[i].protyle;
                if (p && p.wysiwyg && p.wysiwyg.element &&
                    p.wysiwyg.element.contains(range.startContainer) &&
                    p.wysiwyg.element.contains(range.endContainer)) {
                    ip = p;
                    break;
                }
            }
        }
        if (!ip || ip.disabled || !ip.toolbar) {
            return null;
        }
        const startBlock = closestBlockOf(range.startContainer, wysiwygEl);
        const endBlock = closestBlockOf(range.endContainer, wysiwygEl);
        return {
            range,
            wysiwygEl,
            ip,
            sameBlock: !!(startBlock && startBlock === endBlock),
        };
    }

    trackSafe(ip, range) {
        try {
            if (range && typeof ip.trackRange === "function") {
                return ip.trackRange(range, {owner: this, affinity: "after"});
            }
        } catch (e) { /* 范围无效或宿主版本不支持 */ }
        return null;
    }

    resolveSafe(ip, handle) {
        try {
            if (handle && typeof ip.resolveTrackedRange === "function") {
                const r = ip.resolveTrackedRange(handle);
                if (r && r.status === "resolved" && r.range &&
                    r.range.startContainer && r.range.startContainer.isConnected) {
                    return r.range;
                }
            }
        } catch (e) { /* 句柄已失效 */ }
        return null;
    }

    /* 包裹后把选区恢复为内部原文，保证「再按一次」语义连续 */
    restoreInnerSelection(info, handle, suffix, origLen) {
        const sel = window.getSelection();
        if (!sel) {
            return;
        }
        const inner = this.resolveSafe(info.ip, handle);
        if (inner && inner.toString().length === origLen) {
            if (origLen > 0) {
                sel.removeAllRanges();
                sel.addRange(inner);
            } else {
                const r = document.createRange();
                r.setStart(inner.startContainer, inner.startOffset);
                r.collapse(true);
                sel.removeAllRanges();
                sel.addRange(r);
            }
            return;
        }
        this.fixCaretAfterInsert(info, suffix, origLen);
    }

    /* 选区被块重绘清除时的兑底：同一触发键、5 秒内、光标紧贴被跟踪文本边界时，
     * 用官方 trackRange 解析出内部文本继续「再按一次」流程 */
    resolveFromLastWrap(trigger) {
        const lw = this.lastWrap;
        if (!lw || lw.trigger !== trigger || this.disposed || !lw.ip || lw.ip.disabled) {
            return null;
        }
        if (Date.now() - lw.time > 5000) {
            return null;
        }
        const resolved = this.resolveSafe(lw.ip, lw.handle);
        if (!resolved) {
            return null;
        }
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) {
            return null;
        }
        const cur = sel.getRangeAt(0);
        if (!cur.collapsed) {
            return null;
        }
        const root = lw.ip.wysiwyg && lw.ip.wysiwyg.element;
        const caretEl = cur.startContainer.nodeType === 1 ? cur.startContainer : cur.startContainer.parentElement;
        if (!root || !caretEl || !root.contains(caretEl)) {
            return null;
        }
        const caretAbs = absOffset(root, cur.startContainer, cur.startOffset);
        const startAbs = absOffset(root, resolved.startContainer, resolved.startOffset);
        const endAbs = absOffset(root, resolved.endContainer, resolved.endOffset);
        /* 接受内部边界及被包裹区域内（含括号外侧）的光标位置，
         * 思源重绘后恢复的光标常落在闭合符之后 */
        const wrapRule = this.matchRule(trigger);
        const padL = wrapRule ? Array.from(wrapRule.prefix).length : 0;
        const padR = wrapRule ? Array.from(wrapRule.suffix).length * 3 : 0;
        if (caretAbs < startAbs - padL || caretAbs > endAbs + padR) {
            return null;
        }
        if (window.siyuan && window.siyuan.config && window.siyuan.config.readonly) {
            return null;
        }
        return {
            range: resolved,
            wysiwygEl: root,
            ip: lw.ip,
            sameBlock: true,
        };
    }

    handleKeyDown(e) {
        if (this.disposed || e.defaultPrevented) {
            return;
        }
        const ch = firstChar(e.key || "");
        if (!ch) {
            return;
        }
        const rule = this.matchRule(ch);
        if (!rule) {
            return;
        }
        if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) {
            return;
        }
        let info = this.resolveContext();
        if (!info) {
            info = this.resolveFromLastWrap(ch);
        }
        if (!info) {
            return;
        }
        if (this.isUpgradeLocked(rule)) {
            e.preventDefault();
            e.stopImmediatePropagation();
            this.recordPress(rule.trigger);
            return;
        }
        if (!this.tryAct(rule, info)) {
            return;
        }
        try {
            info.ip.wysiwyg.preventKeyup = true;
        } catch (e) { /* 忽略 */ }
        e.preventDefault();
        e.stopImmediatePropagation();
        this.recordPress(rule.trigger);
    }

    handleBeforeInput(e) {
        if (this.disposed || e.defaultPrevented) {
            return;
        }
        if (e.inputType !== "insertText" || !e.cancelable) {
            return;
        }
        const ch = firstChar(e.data || "");
        if (!ch) {
            return;
        }
        const rule = this.matchRule(ch);
        if (!rule) {
            return;
        }
        /* 输入法组合期间的字符（拼音）不符合触发键，这里只为直接上屏的符号兜底 */
        let info = this.resolveContext();
        if (!info) {
            info = this.resolveFromLastWrap(ch);
        }
        if (!info) {
            return;
        }
        if (this.isUpgradeLocked(rule)) {
            e.preventDefault();
            if (typeof e.stopImmediatePropagation === "function") {
                e.stopImmediatePropagation();
            }
            this.recordPress(rule.trigger);
            return;
        }
        if (!this.tryAct(rule, info)) {
            return;
        }
        try {
            info.ip.wysiwyg.preventKeyup = true;
        } catch (e) { /* 忽略 */ }
        e.preventDefault();
        if (typeof e.stopImmediatePropagation === "function") {
            e.stopImmediatePropagation();
        }
        this.recordPress(rule.trigger);
    }

    /* ---------- 动作执行 ---------- */

    tryAct(rule, info) {
        const upgrade = this.isUpgradePress(rule.trigger);
        try {
            if (rule.mode === "format") {
                return this.actFormat(rule, info, upgrade);
            }
            return this.actWrap(rule, info);
        } catch (err) {
            console.error("smart-pair-wrap: action failed", err);
            const K = this.i18n.keymap || {};
            showMessage((K.actionFailed || "操作失败") + ": " + (err && err.message ? err.message : err), 6000, "error");
            return true;
        }
    }

    actFormat(rule, info, upgrade) {
        const toolbar = info.ip.toolbar;
        toolbar.range = info.range;
        if (rule.format === "inline-math") {
            /* 官方 InlineMath 按钮路径：必须带 textObj，否则内部 remove/create 判定异常 */
            toolbar.setInlineMark(info.ip, "inline-math", "range", {type: "inline-math"});
        } else if (upgrade && rule.upgradeFormat) {
            /* 升级：官方热键语义（action="range" 按选区实际格式判定切换，
             * 不依赖浮动工具栏按钮的 current 状态），应用高级格式后移除基础格式 */
            toolbar.setInlineMark(info.ip, rule.upgradeFormat, "range");
            if (rule.format !== rule.upgradeFormat) {
                toolbar.setInlineMark(info.ip, rule.format, "range");
            }
            return true;
        } else {
            /* 官方热键路径：INLINE_TYPE 格式键统一 action="range"（基于选区判定切换，
             * 状态只取决于选区本身，与浮动工具栏是否渲染无关，避免 A/B/AB 三态混乱） */
            toolbar.setInlineMark(info.ip, rule.format, "range");
        }
        return true;
    }

    /* 格式键是否还有文本插入兑底路径（当前无：官方路径已对齐） */
    isFormatPipelineKey(rule) {
        return false;
    }

    pipelineWrap(info, rule) {
        const marker = rule.format === "inline-math" ? "$" : "`";
        const html = marker + fragmentHTML(info.range) + marker;
        let wrapper = null;
        try {
            wrapper = info.ip.getInstance ? info.ip.getInstance() : null;
        } catch (e) {
            wrapper = null;
        }
        if (wrapper && typeof wrapper.insert === "function") {
            info.ip.toolbar.range = info.range;
            wrapper.insert(html, false, true);
            return true;
        }
        return false;
    }

    /* 连按升级：触发官方 Alt+[ 路径。query 用内部原文（干净搜索），
     * 面板打开后立即把替换范围扩为含括号整体，候选填充时两对括号一并替换移除 */
    openRefSearch(info, innerA, innerB, wholeA, wholeB, root) {
        const innerRange = buildRangeByAbs(root, innerA, innerB);
        const wholeRange = buildRangeByAbs(root, wholeA, wholeB);
        if (!innerRange || !wholeRange) {
            return false;
        }
        const btn = info.ip.toolbar.element.querySelector('[data-type="block-ref"]');
        if (!btn) {
            const K = this.i18n.keymap || {};
            showMessage(K.refUnavailable || "未找到引用按钮，无法打开块引用搜索", 6000, "error");
            return false;
        }
        info.ip.toolbar.range = innerRange;
        btn.dispatchEvent(new CustomEvent("click"));
        info.ip.toolbar.range = wholeRange;
        /* 官方工具栏动作路径同步 preventKeyup，否则随后的 keyup 会隐藏刚弹出的面板 */
        try {
            info.ip.wysiwyg.preventKeyup = true;
        } catch (e) { /* 字段不可用时忽略 */ }
        return true;
    }

    actWrap(rule, info) {
        if (!info.sameBlock) {
            /* 跨块选区交还原生行为处理，避免破坏块结构 */
            return false;
        }
        const prefix = rule.prefix;
        const suffix = rule.suffix;
        if (prefix === "" && suffix === "") {
            return false;
        }
        if (rule.upgradeRef) {
            const root = info.wysiwygEl;
            const sel = info.range;
            const pl = Array.from(prefix).length;
            const sl = Array.from(suffix).length;
            const absStart = absOffset(root, sel.startContainer, sel.startOffset);
            const absEnd = absOffset(root, sel.endContainer, sel.endOffset);
            const readBefore = (n) => {
                const r = buildRangeByAbs(root, absStart - n, absStart);
                return r ? r.toString() : "";
            };
            const readAfter = (n) => {
                const r = buildRangeByAbs(root, absEnd, absEnd + n);
                return r ? r.toString() : "";
            };
            const doubleWrapped = readBefore(2 * pl) === prefix + prefix && readAfter(2 * sl) === suffix + suffix;
            const singleWrapped = !doubleWrapped && readBefore(pl) === prefix && readAfter(sl) === suffix;
            if (doubleWrapped) {
                /* 已两对括号：不再叠加，重开引用搜索（整体替换范围不变） */
                return this.openRefSearch(info, absStart, absEnd, absStart - 2 * pl, absEnd + 2 * sl, root);
            }
            if (singleWrapped) {
                /* 第二次：再包一对 → 弹出引用搜索；取消则保留两对括号 */
                const wrapped = this.doWrap(info, prefix, suffix, true, rule.trigger);
                if (!wrapped) {
                    return false;
                }
                return this.openRefSearch(info, absStart + pl, absEnd + pl,
                    absStart - pl, absEnd + pl + 2 * sl, root);
            }
        }
        return this.doWrap(info, prefix, suffix, rule.upgradeRef === true, rule.trigger);
    }

    doWrap(info, prefix, suffix, keepInner, trigger) {
        const origLen = info.range.toString().length;
        const handle = this.trackSafe(info.ip, info.range);
        const html = escapeHtml(prefix) + fragmentHTML(info.range) + escapeHtml(suffix);
        let done = false;
        let wrapper = null;
        try {
            wrapper = info.ip.getInstance ? info.ip.getInstance() : null;
        } catch (e) {
            wrapper = null;
        }
        if (wrapper && typeof wrapper.insert === "function") {
            info.ip.toolbar.range = info.range;
            wrapper.insert(html, false, true);
            done = true;
        }
        if (!done) {
            done = this.execCommandWrap(info, prefix, suffix, origLen);
        }
        if (done) {
            if (keepInner && handle) {
                /* 块重绘后官方 trackRange 解析出内部原文位置，选区恢复为内部文本 */
                const inner = this.resolveSafe(info.ip, handle);
                if (inner && inner.toString().length === origLen) {
                    const sel = window.getSelection();
                    if (sel) {
                        const r = document.createRange();
                        r.setStart(inner.startContainer, inner.startOffset);
                        r.setEnd(inner.endContainer, inner.endOffset);
                        sel.removeAllRanges();
                        sel.addRange(r);
                        this.lastWrap = {trigger: trigger, ip: info.ip, handle,
                            time: Date.now()};
                        /* 思源异步重绘块后会恢复它自己记住的光标，覆盖这里设置的选区；
                         * 定时用跟踪句柄重申内部选区，直到用户主动改动为止 */
                        const reapply = () => {
                            if (this.disposed) {
                                return;
                            }
                            const inner2 = this.resolveSafe(info.ip, handle);
                            if (!inner2 || inner2.toString().length !== origLen) {
                                return;
                            }
                            const s2 = window.getSelection();
                            if (!s2 || s2.rangeCount === 0) {
                                return;
                            }
                            const c2 = s2.getRangeAt(0);
                            if (!c2.collapsed) {
                                return; /* 用户已重新手选，尊重用户选区 */
                            }
                            const root2 = info.wysiwygEl;
                            const caretAbs = absOffset(root2, c2.startContainer, c2.startOffset);
                            const a2 = absOffset(root2, inner2.startContainer, inner2.startOffset);
                            const b2 = absOffset(root2, inner2.endContainer, inner2.endOffset);
                            if (caretAbs < a2 - pl || caretAbs > b2 + pl + 2 * sl) {
                                return; /* 光标已离开包裹区域，不再干扰 */
                            }
                            const r2 = document.createRange();
                            r2.setStart(inner2.startContainer, inner2.startOffset);
                            r2.setEnd(inner2.endContainer, inner2.endOffset);
                            s2.removeAllRanges();
                            s2.addRange(r2);
                        };
                        setTimeout(reapply, 60);
                        setTimeout(reapply, 350);
                        return true;
                    }
                }
                this.fixCaretAfterInsert(info, suffix, origLen);
            } else if (keepInner) {
                /* 无追踪能力时兑底：光标回退定位内部文本 */
                this.fixCaretAfterInsert(info, suffix, origLen);
            } else {
                this.fixCaretAfterInsert(info, suffix, origLen);
            }
        }
        return done;
    }

    /* 兜底：两步 execCommand 插入（先后缀后前缀，原选区偏移不受影响） */
    execCommandWrap(info, prefix, suffix, origLen) {
        const sel = window.getSelection();
        if (!sel) {
            return false;
        }
        const range = info.range;
        const startCaret = document.createRange();
        startCaret.setStart(range.startContainer, range.startOffset);
        startCaret.collapse(true);
        const endCaret = document.createRange();
        endCaret.setStart(range.endContainer, range.endOffset);
        endCaret.collapse(true);

        sel.removeAllRanges();
        sel.addRange(endCaret);
        if (!document.execCommand("insertText", false, suffix)) {
            return false;
        }
        sel.removeAllRanges();
        sel.addRange(startCaret);
        if (!document.execCommand("insertText", false, prefix)) {
            return false;
        }
        const startB = document.createRange();
        startB.setStart(range.startContainer, range.startOffset + Array.from(prefix).length);
        startB.collapse(true);
        const endB = document.createRange();
        endB.setStart(range.endContainer, range.endOffset + Array.from(prefix).length);
        endB.collapse(true);
        if (this.config.insertAfter && origLen > 0) {
            const r = document.createRange();
            r.setStart(range.startContainer, range.startOffset + Array.from(prefix).length);
            r.setEnd(range.endContainer, range.endOffset + Array.from(prefix).length);
            sel.removeAllRanges();
            sel.addRange(r);
        } else {
            sel.removeAllRanges();
            sel.addRange(endB);
        }
        return true;
    }

    /* 插入完成后：默认光标置于闭合符之前；开启“保持选区”时重新选中原文 */
    fixCaretAfterInsert(info, suffix, origLen) {
        const sel = window.getSelection();
        if (!sel || sel.rangeCount === 0) {
            return;
        }
        const cur = sel.getRangeAt(0);
        if (!cur.collapsed) {
            return;
        }
        let endPos = caretBack(cur, Array.from(suffix).length, info.wysiwygEl);
        if (!endPos) {
            return;
        }
        if (this.config.insertAfter && origLen > 0) {
            const startPos = caretBack(endPos, origLen, info.wysiwygEl);
            if (startPos) {
                const r = document.createRange();
                r.setStart(startPos.startContainer, startPos.startOffset);
                r.setEnd(endPos.startContainer, endPos.startOffset);
                sel.removeAllRanges();
                sel.addRange(r);
                return;
            }
        }
        sel.removeAllRanges();
        sel.addRange(endPos);
    }

    /* ---------- 设置面板 ---------- */

    buildSetting() {
        const K = this.i18n.keymap || {};
        const setting = new Setting({width: "820px", height: "620px"});
        this.setting = setting;

        const general = document.createElement("div");
        general.className = "spw-general";
        general.appendChild(this.buildToggle(K.enabledTitle || "启用插件", K.enabledDesc || "", () => this.config.enabled,
            (v) => {
                this.config.enabled = v;
                this.persist();
            }));
        general.appendChild(this.buildToggle(K.doubleWindowTitle || "连按判定间隔", K.doubleWindowDesc || "",
            () => String(this.config.doubleWindow),
            (v) => {
                const n = parseInt(v, 10);
                this.config.doubleWindow = Number.isFinite(n) && n > 0 ? n : 0;
                this.persist();
            }, "number"));
        general.appendChild(this.buildToggle(K.insertAfterTitle || "包裹后保持选区", K.insertAfterDesc || "",
            () => this.config.insertAfter,
            (v) => {
                this.config.insertAfter = v;
                this.persist();
            }));
        setting.addItem({
            title: K.general || "通用设置",
            direction: "column",
            actionElement: general,
        });

        const box = document.createElement("div");
        box.className = "spw-rules";
        this.rulesBox = box;
        setting.addItem({
            title: K.title || "按键规则",
            description: K.desc || "",
            direction: "column",
            actionElement: box,
        });
        this.renderRules();
    }

    buildToggle(label, desc, get, set, type) {
        const item = document.createElement("div");
        item.className = "spw-general-item";
        const labelBox = document.createElement("div");
        labelBox.className = "spw-general-label";
        const titleEl = document.createElement("div");
        titleEl.textContent = label;
        if (desc) {
            const descEl = document.createElement("div");
            descEl.className = "spw-general-desc";
            descEl.textContent = desc;
            labelBox.appendChild(descEl);
        }
        labelBox.insertBefore(titleEl, labelBox.firstChild);
        const input = document.createElement("input");
        if (type === "number") {
            input.type = "number";
            input.min = "0";
            input.step = "50";
            input.className = "b3-text-field";
            input.style.width = "120px";
            input.value = get();
            input.addEventListener("change", () => set(input.value));
        } else {
            input.type = "checkbox";
            input.className = "b3-switch";
            input.checked = !!get();
            input.addEventListener("change", () => set(input.checked));
        }
        item.appendChild(labelBox);
        item.appendChild(input);
        return item;
    }

    renderRules() {
        const K = this.i18n.keymap || {};
        const box = this.rulesBox;
        if (!box) {
            return;
        }
        box.innerHTML = "";

        /* 工具按钮行 */
        const tools = document.createElement("div");
        tools.className = "spw-tools";
        const addBtn = document.createElement("button");
        addBtn.className = "b3-button b3-button--outline b3-button--small";
        addBtn.textContent = K.addRule || "新增规则";
        addBtn.addEventListener("click", () => {
            this.config.rules.push({
                trigger: "", mode: "text", prefix: "", suffix: "",
                doublePrefix: "", doubleSuffix: "", format: "code", upgradeFormat: "", enabled: true,
            });
            this.renderRules();
            this.persist();
        });
        const resetBtn = document.createElement("button");
        resetBtn.className = "b3-button b3-button--outline b3-button--small";
        resetBtn.textContent = K.resetDefault || "恢复默认";
        resetBtn.addEventListener("click", () => {
            confirm({
                title: K.resetDefault || "恢复默认",
                text: K.resetConfirm || "",
                confirm: () => {
                    this.config.rules = DEFAULT_RULES.map((r) => Object.assign({}, r));
                    this.renderRules();
                    this.persist();
                },
            });
        });
        const exportBtn = document.createElement("button");
        exportBtn.className = "b3-button b3-button--outline b3-button--small";
        exportBtn.textContent = K.exportRules || "导出规则";
        exportBtn.addEventListener("click", () => {
            const json = JSON.stringify({type: "smart-pair-wrap-rules", rules: this.config.rules}, null, 2);
            navigator.clipboard.writeText(json).then(() => {
                showMessage(K.exported || "已导出", 3000);
            }).catch((err) => {
                console.error("smart-pair-wrap: export failed", err);
            });
        });
        const importBtn = document.createElement("button");
        importBtn.className = "b3-button b3-button--outline b3-button--small";
        importBtn.textContent = K.importRules || "导入规则";
        importBtn.addEventListener("click", () => {
            const fileInput = document.createElement("input");
            fileInput.type = "file";
            fileInput.accept = "application/json,.json";
            fileInput.style.display = "none";
            fileInput.addEventListener("change", () => {
                const file = fileInput.files && fileInput.files[0];
                if (!file) {
                    return;
                }
                const reader = new FileReader();
                reader.onload = () => {
                    let data = null;
                    try {
                        data = JSON.parse(String(reader.result));
                    } catch (e) {
                        showMessage(K.invalidJson || "无效 JSON", 4000, "error");
                        return;
                    }
                    const list = Array.isArray(data) ? data : (data && Array.isArray(data.rules) ? data.rules : null);
                    const rules = list ? list.map(normalizeRule).filter(Boolean) : [];
                    if (rules.length === 0) {
                        showMessage(K.invalidJson || "无效 JSON", 4000, "error");
                        return;
                    }
                    confirm({
                        title: K.importRules || "导入规则",
                        text: K.importConfirm || "",
                        confirm: () => {
                            this.config.rules = rules;
                            this.renderRules();
                            this.persist();
                            showMessage((K.imported || "已导入 {n} 条规则").replace("{n}", String(rules.length)), 3000);
                        },
                    });
                };
                reader.readAsText(file);
            });
            document.body.appendChild(fileInput);
            fileInput.click();
            setTimeout(() => fileInput.remove(), 60000);
        });
        tools.appendChild(addBtn);
        tools.appendChild(resetBtn);
        tools.appendChild(exportBtn);
        tools.appendChild(importBtn);
        box.appendChild(tools);

        /* 表头 */
        const head = document.createElement("div");
        head.className = "spw-row spw-head";
        [K.thTrigger || "触发键", K.thType || "类型", K.thPrefixFormat || "前缀 / 格式",
            K.thSuffixDbl || "后缀 / 连按格式", K.thDouble || "连按", K.thEnabled || "启用",
            K.thActions || "操作"].forEach((t) => {
            const cell = document.createElement("div");
            cell.textContent = t;
            head.appendChild(cell);
        });
        box.appendChild(head);

        /* 规则行 */
        this.config.rules.forEach((rule, index) => {
            box.appendChild(this.renderRuleRow(rule, index));
        });
    }

    renderRuleRow(rule, index) {
        const K = this.i18n.keymap || {};
        const row = document.createElement("div");
        row.className = "spw-row";

        const cell = (child) => {
            const c = document.createElement("div");
            c.appendChild(child);
            row.appendChild(c);
            return c;
        };
        const textField = (value, placeholder, onChange) => {
            const input = document.createElement("input");
            input.type = "text";
            input.className = "b3-text-field";
            input.value = value;
            if (placeholder) {
                input.placeholder = placeholder;
            }
            input.addEventListener("change", () => {
                onChange(input.value);
                this.persist();
            });
            return input;
        };
        const selectField = (value, options, onChange) => {
            const select = document.createElement("select");
            select.className = "b3-select";
            options.forEach(([v, label]) => {
                const opt = document.createElement("option");
                opt.value = v;
                opt.textContent = label;
                if (v === value) {
                    opt.selected = true;
                }
                select.appendChild(opt);
            });
            select.addEventListener("change", () => {
                onChange(select.value);
                this.persist();
            });
            return select;
        };

        /* 触发键 */
        const triggerInput = textField(rule.trigger, K.triggerPlaceholder || "", (v) => {
            const ch = Array.from(v.trim())[0] || "";
            if (ch && this.config.rules.some((r, i) => i !== index && r.trigger === ch)) {
                showMessage(K.duplicateTrigger || "触发键重复", 3000, "error");
            }
            rule.trigger = ch;
            triggerInput.value = ch;
        });
        triggerInput.style.width = "56px";
        cell(triggerInput);

        /* 类型 */
        cell(selectField(rule.mode, [
            ["text", K.modeText || "文本包裹"],
            ["format", K.modeFormat || "行级格式"],
        ], (v) => {
            rule.mode = v;
            this.renderRules();
        }));

        if (rule.mode === "text") {
            cell(textField(rule.prefix, K.prefixPlaceholder || "", (v) => {
                rule.prefix = v;
            }));
            cell(textField(rule.suffix, K.suffixPlaceholder || "", (v) => {
                rule.suffix = v;
            }));
            /* 连按升级为块引用（同 Alt+[），仅支持开/关 */
            const dbl = document.createElement("input");
            dbl.type = "checkbox";
            dbl.className = "b3-switch";
            dbl.checked = rule.upgradeRef === true;
            dbl.addEventListener("change", () => {
                rule.upgradeRef = dbl.checked;
                this.persist();
            });
            cell(dbl);
        } else {
            cell(selectField(rule.format, FORMAT_OPTIONS, (v) => {
                rule.format = v;
            }));
            const upOptions = [["", K.upgradeNone || "（无）"]].concat(FORMAT_OPTIONS);
            cell(selectField(rule.upgradeFormat, upOptions, (v) => {
                rule.upgradeFormat = v;
            }));
            const dash = document.createElement("span");
            dash.textContent = "—";
            cell(dash);
        }

        /* 启用 */
        const enableInput = document.createElement("input");
        enableInput.type = "checkbox";
        enableInput.className = "b3-switch";
        enableInput.checked = rule.enabled;
        enableInput.addEventListener("change", () => {
            rule.enabled = enableInput.checked;
            this.persist();
        });
        cell(enableInput);

        /* 删除 */
        const delBtn = document.createElement("button");
        delBtn.className = "b3-button b3-button--outline b3-button--small";
        delBtn.textContent = "✕";
        delBtn.setAttribute("aria-label", K.remove || "删除");
        delBtn.addEventListener("click", () => {
            this.config.rules.splice(index, 1);
            this.renderRules();
            this.persist();
        });
        cell(delBtn);

        return row;
    }
}

module.exports = SmartPairWrapPlugin;
