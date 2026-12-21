import ael
import ael.impl
import ael.ref

# === Intent ===

ael.Requirement("guarded_goal_loop") {
    title = "Guarded goal loop"
    statement = "Goals advance designing -> implementing -> polish under deterministic gates, and complete requires an independent verifier verdict and recorded evidence."
}

ael.Requirement("adapter_isolation") {
    title = "Adapter isolation"
    statement = "Core state-machine logic stays testable without the opencode runtime; plugin, board, LSP, scripts, and herdr integrate through core."
}

# === Reasoning ===

ael.Decision("adapter_separation") {
    title = "Adapters depend on core, not vice versa"
    statement = "The opencode plugin, board, LSP client, scripts, and herdr integration depend on core modules; core never imports adapters."
    rationale = "Keeping core free of opencode and UI dependencies lets gates and verification run in plain bun tests and stops adapter concerns from leaking into the state machine."
    rejected_alternatives = {
        plugin_first = "Putting tool and hook logic in core couples tests and gates to the opencode API and blocks reuse."
        shared_utils = "Sharing helpers without ownership hides upward dependencies until they are hard to untangle."
    }
    governs = [ref.component("core"), ref.component("plugin"), ref.component("board"), ref.component("lsp"), ref.component("scripts"), ref.component("herdr")]
}

ael.Decision("ael_for_contracts") {
    title = "AEL for durable contracts"
    statement = "Durable architecture, invariants, and code bindings live in .ael/; goal-scoped decision records and logs stay in .graphhopper/plans/."
    rationale = "AEL checks spec-code consistency deterministically, while goal logs capture transient decisions and rejected alternatives without creating constant spec churn."
    rejected_alternatives = {
        markdown_only = "Markdown rules are not bound to code and do not fail when code drifts."
        everything_in_ael = "Goal-local design and progress logs change every goal and would force constant spec review."
    }
    governs = [ref.component("core"), ref.component("plugin")]
}

ael.Decision("deterministic_before_llm") {
    title = "Deterministic checks before LLM judgment"
    statement = "Static, type, test, and AEL contract checks gate completion before verifier LLM angles; verifier angles judge semantics and drift."
    rationale = "Deterministic checks are cheap and repeatable and catch structural drift; LLM angles cover meaning and intent that static checks cannot."
    rejected_alternatives = {
        llm_only = "LLM-only verification is probabilistic and can miss structural drift."
        deterministic_only = "Deterministic checks cannot judge intent or prose semantics."
    }
    governs = [ref.component("core"), ref.component("plugin")]
}

# === Architecture ===

ael.Component("core") {
    title = "Core state machine"
    statement = "Pure goal-loop state, gates, verification, records, and evidence checks shared by adapters."
    satisfies = [ref.requirement("guarded_goal_loop"), ref.requirement("adapter_isolation")]
    preserves = [
        ref.invariant("pure_layers")
        ref.invariant("decision_record_guard")
        ref.invariant("harness_integrity")
        ref.invariant("ui_evidence_gate")
        ref.invariant("fast_eval_advisory")
    ]
    forbids = [
        ael.Forbid(ref.component("plugin")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("board")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("lsp")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("scripts")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("herdr")) { per = [ref.decision("adapter_separation")] }
    ]
}

ael.Component("plugin") {
    title = "opencode plugin adapter"
    statement = "Exposes graphhopper tools, hooks, and LSP wiring to opencode v2."
    satisfies = [ref.requirement("guarded_goal_loop")]
    uses = [
        ael.Use(ref.component("core")) { purpose = "state, gates, verification, and records" }
        ael.Use(ref.component("lsp")) { purpose = "LSP tools and diagnostics" }
    ]
    preserves = [ref.invariant("tool_surface_stable")]
    forbids = [
        ael.Forbid(ref.component("board")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("scripts")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("herdr")) { per = [ref.decision("adapter_separation")] }
    ]
}

ael.Component("board") {
    title = "Board"
    statement = "Read-only goal board model, renderer, and CLI."
    uses = [ael.Use(ref.component("core")) { purpose = "goal state reads and deletion" }]
    forbids = [
        ael.Forbid(ref.component("plugin")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("lsp")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("herdr")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("scripts")) { per = [ref.decision("adapter_separation")] }
    ]
}

ael.Component("lsp") {
    title = "LSP client"
    statement = "LSP server config, client, and diagnostic formatting helpers."
    forbids = [
        ael.Forbid(ref.component("core")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("plugin")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("board")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("herdr")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("scripts")) { per = [ref.decision("adapter_separation")] }
    ]
}

ael.Component("scripts") {
    title = "Repository scripts"
    statement = "Agent catalog generation and calibration scripts."
    uses = [ael.Use(ref.component("core")) { purpose = "agent bake and config reads" }]
    forbids = [
        ael.Forbid(ref.component("plugin")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("board")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("lsp")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("herdr")) { per = [ref.decision("adapter_separation")] }
    ]
}

ael.Component("herdr") {
    title = "Herdr integration"
    statement = "Herdr plugin and app mod for viewing the goal board."
    uses = [ael.Use(ref.component("board")) { purpose = "board model, renderer, and CLI" }]
    forbids = [
        ael.Forbid(ref.component("plugin")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("lsp")) { per = [ref.decision("adapter_separation")] }
        ael.Forbid(ref.component("scripts")) { per = [ref.decision("adapter_separation")] }
    ]
}

# === Behavior ===

ael.Operation(ref.component("core"), "check_decision_record") {
    title = "Check decision record"
    statement = "Validates the three required sections and requires a guard tag in the completion evidence before implementing."
    preserves = [ref.invariant("decision_record_guard")]
}

ael.Operation(ref.component("plugin"), "register_tools") {
    title = "Register graphhopper tools"
    statement = "Registers the 14 graphhopper tools with their required inputs and enums on the opencode editor."
    preserves = [ref.invariant("tool_surface_stable")]
}

ael.Operation(ref.component("core"), "harness_fingerprint") {
    title = "Hash harness files"
    statement = "Computes a sha1 over gate, hook, and plugin files so complete can detect modification during a goal."
    preserves = [ref.invariant("harness_integrity")]
}

# === Invariants ===

ael.Invariant("pure_layers") {
    category = "safety"
    title = "Pure layers stay pure"
    statement = "angles has no runtime imports, verdict imports only angles, and pure helpers avoid node/bun runtime imports."
    scope = [ref.component("core")]
}

ael.Invariant("decision_record_guard") {
    category = "safety"
    title = "Decision record guard"
    statement = "Decision records need three non-empty sections and at least one guard tag (test/gate/実走/目視) in the completion evidence."
    scope = [ref.component("core")]
}

ael.Invariant("harness_integrity") {
    category = "safety"
    title = "Harness integrity"
    statement = "Goal start hashes gate, hook, and plugin files; complete detects harness modification."
    scope = [ref.component("core")]
}

ael.Invariant("ui_evidence_gate") {
    category = "safety"
    title = "UI runtime evidence gate"
    statement = "When UI changes match configured globs, verify reports ui:true and complete requires a screenshot plus log evidence."
    scope = [ref.component("core")]
}

ael.Invariant("fast_eval_advisory") {
    category = "consistency"
    title = "Fast eval is advisory"
    statement = "eval_fast_cmd runs after graphhopper_edit only in implementing/polish and never changes pass/fail or fail_streak."
    scope = [ref.component("core")]
}

ael.Invariant("tool_surface_stable") {
    category = "consistency"
    title = "Tool surface stays fixed"
    statement = "The 14 registered tool names, required arguments, and enums remain fixed unless the snapshot and spec are updated together."
    scope = [ref.component("plugin")]
}

# === Bindings ===

impl.Bind(ref.component("core")) { owns = [impl.glob("src/*.ts")] }
impl.Bind(ref.component("plugin")) { owns = [impl.glob(".opencode/plugins/graphhopper/*.ts")] }
impl.Bind(ref.component("board")) { owns = [impl.glob("src/board/*.ts")] }
impl.Bind(ref.component("lsp")) { owns = [impl.glob("src/lsp/*.ts")] }
impl.Bind(ref.component("scripts")) { owns = [impl.glob("scripts/*.ts")] }
impl.Bind(ref.component("herdr")) { owns = [impl.glob("herdr-plugin/*.ts"), impl.glob("herdr-app-mod/main.js")] }

impl.Bind(ref.component("core").operation("check_decision_record")) {
    code = [impl.symbol("checkDecisionRecord", file = "src/record.ts")]
    verified_by = [impl.file("src/record.test.ts", purpose = "guard-tag and section checks")]
}

impl.Bind(ref.component("plugin").operation("register_tools")) {
    code = [
        impl.symbol("registerCoreTools", file = ".opencode/plugins/graphhopper/tools-core.ts")
        impl.symbol("registerOpsTools", file = ".opencode/plugins/graphhopper/tools-ops.ts")
    ]
    verified_by = [impl.file("src/tool-surface.test.ts", purpose = "tool surface snapshot")]
}

impl.Bind(ref.component("core").operation("harness_fingerprint")) {
    code = [impl.symbol("harnessCodeHash", file = "src/harness-guard.ts")]
    verified_by = [impl.file("src/harness-guard.test.ts", purpose = "harness fingerprint changes and missing files")]
}

impl.Bind(ref.invariant("pure_layers")) {
    verified_by = [impl.file("src/layering.test.ts", purpose = "runtime import rules for pure layers and adapter isolation")]
}

impl.Bind(ref.invariant("decision_record_guard")) {
    verified_by = [impl.file("src/record.test.ts", purpose = "guard-tag and section checks")]
}

impl.Bind(ref.invariant("harness_integrity")) {
    verified_by = [impl.file("src/harness-guard.test.ts", purpose = "harness fingerprint changes and missing files")]
}

impl.Bind(ref.invariant("ui_evidence_gate")) {
    verified_by = [impl.file("src/ui-verify.test.ts", purpose = "UI glob matching and evidence checks")]
}

impl.Bind(ref.invariant("fast_eval_advisory")) {
    verified_by = [impl.file("src/fast-eval.test.ts", purpose = "fast eval pass/fail/timeout and config")]
}

impl.Bind(ref.invariant("tool_surface_stable")) {
    verified_by = [impl.file("src/tool-surface.test.ts", purpose = "tool surface snapshot")]
}
