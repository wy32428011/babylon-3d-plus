export const STACKER_SIMULATION_SCENARIOS = ['cycle', 'target', 'movement', 'fault'] as const;

export type StackerSimulationScenario = (typeof STACKER_SIMULATION_SCENARIOS)[number];
