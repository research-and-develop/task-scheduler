---
type: audit
title: {{TITLE}}
status: open
created: {{YYYY-MM-DD}}
updated: {{YYYY-MM-DD}}
scope: {{packages/core}}
related: []
---

# Audit: {{TITLE}}

**Date:** {{YYYY-MM-DD}} · **Auditor:** {{agent / harness}} · **Audited:** `{{branch}}` @ `{{sha}}`
**Scope:** {{the area / commits / callers reviewed}} · **Checklist categories:** {{numbers}}
**Method:** {{code review; event sequences written out; reproductions (tests, tmp/ scripts)? file:line refs are as of {{sha}} and may drift.}}

Severity meaning: **HIGH** = {{a lost or doubled run, lost or corrupt state, a scheduler that stops scheduling, two schedulers on one store}} · **MEDIUM** = {{needs unusual but possible timing or input, or a trap users will hit}} · **LOW** = polish, docs, error text.

---

## 1. Verified working (no action needed)

<!-- What you checked and confirmed correct, with the paths and sequences you traced. -->

- {{confirmed behaviour}}

## 2. Findings

<!-- Most severe first. When fixed, prepend "✅ FIXED {{date}}: <what changed>" to the title line;
     when ALL are closed, set status: resolved. -->

### 🔴 HIGH

#### H1: {{one-line defect}} (`verified` | `agent-reported`)
- **Where:** `{{path}}` (`~L{{xx}}`)
- **Defect:** {{what the code does vs what it must do}}
- **Scenario:** {{trigger → wrong outcome, as a sequence of events}}
- **Suggested fix:** {{specific remediation}}
- **Acceptance:** {{the test that proves it fixed, e.g. a named regression test with the fake clock}}

### 🟠 MEDIUM

#### M1: {{...}}
- **Where:** {{...}}
- **Defect:** {{...}}
- **Scenario:** {{...}}
- **Suggested fix:** {{...}}
- **Acceptance:** {{...}}

### 🟡 LOW

#### L1: {{...}}
- **Where:** {{...}}
- **Defect:** {{...}}
- **Suggested fix:** {{...}}
