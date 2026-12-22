import { RuleRegistry } from "./registry.js";

/** Built-in rule catalog. Bump a version whenever the logic of that rule changes. */
export function createDefaultRuleRegistry(): RuleRegistry {
  const registry = new RuleRegistry();
  registry.register({
    id: "RG-001",
    detector: "REALITY_GAP",
    version: 1,
    title: "Release readiness contradiction",
    description: "Release is in a ready status while a required review child is not Done.",
  });
  registry.register({
    id: "RG-002",
    detector: "REALITY_GAP",
    version: 1,
    title: "Parent-child completion contradiction",
    description: "Parent is Done while required child issues remain open.",
  });
  registry.register({
    id: "RG-003",
    detector: "REALITY_GAP",
    version: 1,
    title: "Required documentation incomplete",
    description: "Issue is Done while a linked required document has a recorded non-approved status.",
  });
  registry.register({
    id: "HD-001",
    detector: "HIDDEN_DEPENDENCY",
    version: 1,
    title: "Cross-project unfinished dependency",
    description: "Explicit blocks/depends-on link from an unfinished cross-project issue to an unfinished issue.",
  });
  registry.register({
    id: "HD-002",
    detector: "HIDDEN_DEPENDENCY",
    version: 1,
    title: "Unresolved referenced issue",
    description: "Text references an issue key of a known project that does not exist in the visible snapshot.",
  });
  registry.register({
    id: "HD-003",
    detector: "HIDDEN_DEPENDENCY",
    version: 1,
    title: "Cross-project blocker chain",
    description: "Chain of two or more unfinished explicit blocker links that crosses a project boundary.",
  });
  registry.register({
    id: "KI-001",
    detector: "KNOWLEDGE_ISLAND",
    version: 1,
    title: "Critical component with concentrated activity",
    description: "Share of attributable activity in a configured critical component from one contributor meets the threshold.",
  });
  registry.register({
    id: "KI-002",
    detector: "KNOWLEDGE_ISLAND",
    version: 1,
    title: "Documentation with low contributor diversity",
    description: "Document with enough attributable edits but fewer distinct contributors than configured.",
  });
  registry.register({
    id: "KI-003",
    detector: "KNOWLEDGE_ISLAND",
    version: 1,
    title: "Critical issue with limited ownership coverage",
    description: "Open critical issue whose retrieved assignee field is empty.",
  });
  registry.register({
    id: "SR-001",
    detector: "SILENT_RISK",
    version: 1,
    title: "Blocked language without blocker",
    description: "Blocked/waiting/unresolved language in an open issue with no blocker link or risk label.",
  });
  registry.register({
    id: "SR-002",
    detector: "SILENT_RISK",
    version: 1,
    title: "Security concern without tracked risk",
    description: "Security or data-loss concern language in an open issue with no tracked risk.",
  });
  registry.register({
    id: "SR-003",
    detector: "SILENT_RISK",
    version: 1,
    title: "Temporary workaround without linked follow-up",
    description: "Workaround or temporary-fix language in an open issue with no linked follow-up.",
  });
  return registry;
}
