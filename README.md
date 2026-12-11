# Ease Type 便捷输入

[English](#english) | [中文](#中文)

<a id="中文"></a>

更便捷的输入：选中文本后按一个键，自动补全配对括号/引号包裹选区；再按一次直接转为块引用；格式键一键应用思源行级格式。

## 功能

### 括号包裹与块引用
- 选中 `文字` 按 `(` → `(文字)`，选区自动保持为内部文字
- 再按一次 `(` → `((文字))` 并弹出**块引用搜索**；选择候选即整体替换为块引用（括号消失），取消则保留纯文本
- `[` `【` 同理（`[[ ]]` `【【 】】` 为思源原生引用语法）；`（` `《` `「` `『` `〖` `〈` `<` `"` `'` `“` `‘` 每次包一层

### 行级格式
选中文本后按键：`` ` ``/`·` 行内代码 · `$` 行内公式 · `*` 斜体 · `~` 下标（连按升级删除线） · `^` 上标 · `=` 高亮

### 行为细节
- 仅当选区位于可编辑正文且非折叠时拦截按键，其余完全放行原生行为
- 代码块、只读文档、输入法组合输入不触发；跨块选区交还原生处理
- 所有编辑经思源公开编辑器 API 完成，计入撤销栈（Ctrl+Z 可撤销）

## 设置

设置 → 集市 → 已启用插件 → 便捷输入：总开关、连按判定间隔、规则表增删改、恢复默认、导入/导出规则 JSON。

## 环境要求

思源 3.9.0+，桌面端。

## 版本

- 0.3.0 更名 Ease Type 便捷输入，新增图标
- 0.2.0 修复旧配置迁移盲区
- 0.1.x 功能迭代（括号包裹/引用升级/行级格式）

## License

MIT

---

<a id="english"></a>

# Ease Type

Type smarter in SiYuan: press one key with text selected to wrap it in paired brackets/quotes; press again to turn it into a block reference; single keys apply native inline formats.

## Features

- **Wrap**: select text, press `(` / `[` / `【` / `《` / quotes … → `(text)` with the inner text kept selected
- **Reference**: press the same key again → `((text))` plus the block-reference search panel; picking a candidate replaces the whole thing with a reference, Esc keeps plain text
- **Inline formats**: `` ` ``/`·` code · `$` math · `*` italic · `~` subscript (again for strikethrough) · `^` superscript · `=` highlight

Keys are only intercepted when a non-collapsed selection sits inside an editable body — everything else behaves natively. All edits go through the editor's public APIs and the undo stack.

Requires SiYuan 3.9.0+, desktop.

## License

MIT
