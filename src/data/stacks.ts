// Ported from legacy/src/constants/stackConst.ts and
// legacy/src/components/portfolio/stacks/{PortfolioStacks,StackStatCard}.tsx.
export interface StackMetric {
  /** Display label, e.g. 'Favor' (legacy StackStatCard labels). */
  label: string;
  value: number;
  /** When set, the metric is a 0–scale percentage (favor/skill): render a bar
   *  with width = value% and the value as `value / scale`. */
  scale?: number;
}

export interface StackTech {
  name: string;
  metrics: StackMetric[];
}

export const stacks: StackTech[] = [
  {
    name: 'Flutter',
    metrics: [
      { label: 'Favor', value: 100, scale: 100 },
      { label: 'Skill', value: 80, scale: 100 },
      { label: 'Single projects', value: 4 },
      { label: 'Team projects', value: 4 },
      { label: 'Releases', value: 3 },
      { label: 'Contributes', value: 2 },
    ],
  },
  {
    name: 'React',
    metrics: [
      { label: 'Favor', value: 80, scale: 100 },
      { label: 'Skill', value: 40, scale: 100 },
      { label: 'Single projects', value: 5 },
      { label: 'Team projects', value: 2 },
      { label: 'Releases', value: 2 },
      { label: 'Contributes', value: 0 },
    ],
  },
  {
    name: 'Next JS',
    metrics: [
      { label: 'Favor', value: 80, scale: 100 },
      { label: 'Skill', value: 20, scale: 100 },
      { label: 'Single projects', value: 1 },
      { label: 'Team projects', value: 1 },
      { label: 'Releases', value: 2 },
      { label: 'Contributes', value: 0 },
    ],
  },
];