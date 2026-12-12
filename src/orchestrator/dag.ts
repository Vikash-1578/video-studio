import type { TaskNode } from './types.js';

export class DAGOrchestrator {
  private readonly tasks = new Map<string, TaskNode>();

  /**
   * Registers a task node in the DAG.
   */
  public addTask(task: TaskNode): void {
    if (this.tasks.has(task.id)) {
      throw new Error(`Duplicate task ID registered: "${task.id}".`);
    }
    this.tasks.set(task.id, task);
  }

  /**
   * Retrieves a registered task by ID.
   */
  public getTask(id: string): TaskNode | undefined {
    return this.tasks.get(id);
  }

  /**
   * Computes a valid topological execution order using Kahn's algorithm.
   * Throws an error on missing dependencies or circular dependencies.
   */
  public getExecutionOrder(): string[] {
    const inDegree = new Map<string, number>();
    const dependents = new Map<string, string[]>();

    for (const [id] of this.tasks) {
      inDegree.set(id, 0);
      dependents.set(id, []);
    }

    for (const [id, task] of this.tasks) {
      for (const depId of task.dependencies) {
        if (!this.tasks.has(depId)) {
          throw new Error(`Task "${id}" depends on unknown task "${depId}".`);
        }
        inDegree.set(id, (inDegree.get(id) ?? 0) + 1);
        dependents.get(depId)?.push(id);
      }
    }

    const queue: string[] = [];
    for (const [id, degree] of inDegree) {
      if (degree === 0) {
        queue.push(id);
      }
    }

    const order: string[] = [];
    while (queue.length > 0) {
      const currentId = queue.shift()!;
      order.push(currentId);

      for (const dependentId of dependents.get(currentId) ?? []) {
        const nextDegree = (inDegree.get(dependentId) ?? 0) - 1;
        inDegree.set(dependentId, nextDegree);
        if (nextDegree === 0) {
          queue.push(dependentId);
        }
      }
    }

    if (order.length !== this.tasks.size) {
      const unresolved = [...inDegree.entries()]
        .filter(([, degree]) => degree > 0)
        .map(([id]) => id);
      throw new Error(
        `Circular dependency detected involving tasks: ${unresolved.join(', ')}.`,
      );
    }

    return order;
  }
}
