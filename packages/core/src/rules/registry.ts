import type { DetectorType } from "../types/models.js";

export interface RuleDefinition {
  id: string;
  detector: DetectorType;
  version: number;
  title: string;
  description: string;
}

/** Registry of deterministic rules. Versions must be bumped when rule logic changes. */
export class RuleRegistry {
  private readonly rules = new Map<string, RuleDefinition>();

  register(rule: RuleDefinition): void {
    if (this.rules.has(rule.id)) throw new Error(`Duplicate rule id: ${rule.id}`);
    if (!Number.isInteger(rule.version) || rule.version < 1) {
      throw new Error(`Invalid version for ${rule.id}: ${rule.version}`);
    }
    this.rules.set(rule.id, rule);
  }

  get(id: string): RuleDefinition {
    const rule = this.rules.get(id);
    if (!rule) throw new Error(`Unknown rule id: ${id}`);
    return rule;
  }

  list(): RuleDefinition[] {
    return [...this.rules.values()].sort((a, b) => a.id.localeCompare(b.id));
  }
}
