#!/usr/bin/env bash
# PreToolUse(Agent) 守卫：ts-implementer 是「双手」，模型与 effort 由
# .claude/agents/ts-implementer.md 与 .claude/settings.json 锁定，派发时不得覆写。
#
# 为什么要机械拦截：round-001 主会话 32/32 次派发都显式传了 model=sonnet，
# 把 frontmatter 的 haiku 整个架空了 —— CLAUDE.md 的口头规则没拦住。
#
# 唯一放行：CLAUDE.md「升配阶梯」第 3 步 —— 简报首行以「升配：」开头，且 model 为 sonnet。
#
# hook 输入从 stdin 读（node -e 不占用 stdin），不经环境变量传递：Windows 单个环境变量
# 上限约 32K 字符，长简报会让 node 起不来，守卫就会静默失效。
# 输入不是合法 JSON 时 node 以 1 退出，Claude Code 按非阻塞错误处理（放行并提示）。
exec node -e '
const fs = require("fs");
const input = JSON.parse(fs.readFileSync(0, "utf8"));
const t = input.tool_input || {};
if (t.subagent_type !== "ts-implementer") process.exit(0);

const escalation = /^升配[:：]/.test(String(t.prompt || "").trimStart()) && t.model === "sonnet";
let reason = "";
if (t.effort !== undefined) {
  reason = "ts-implementer 的 effort 由 frontmatter 与 .claude/settings.json 锁定，派发时不得传 effort。";
} else if (t.model !== undefined && t.model !== "haiku" && !escalation) {
  reason = "派发 ts-implementer 不得传 model（默认 haiku）。只有 CLAUDE.md「升配阶梯」第 3 步可以传 model: \"sonnet\"，且简报首行必须以「升配：<任务号>」开头。";
}
if (reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  }));
}
'
