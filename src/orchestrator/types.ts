export enum PipelinePhase {
  RESEARCH = 'RESEARCH',
  SCRIPTING = 'SCRIPTING',
  VISUAL_ENGINE = 'VISUAL_ENGINE',
  AUDIO_ENGINE = 'AUDIO_ENGINE',
  PUBLISHING = 'PUBLISHING',
}

export interface TaskNode {
  id: string;
  phase: PipelinePhase;
  execute: () => Promise<unknown>;
  dependencies: string[];
}
