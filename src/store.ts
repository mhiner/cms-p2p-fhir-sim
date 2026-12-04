import { join } from "node:path";

import type { Job, StoredGroup } from "./types.ts";

export class JobStore {
  private jobs = new Map<string, Job>();

  create(job: Job): Job {
    this.jobs.set(job.id, job);
    return job;
  }

  get(id: string): Job | undefined {
    return this.jobs.get(id);
  }
}

export class GroupStore {
  private groups = new Map<string, StoredGroup>();

  constructor(private dir: string) {}

  async load(): Promise<void> {
    await Deno.mkdir(this.dir, { recursive: true });
    for await (const entry of Deno.readDir(this.dir)) {
      if (!entry.isFile || !entry.name.endsWith(".json")) continue;
      const text = await Deno.readTextFile(join(this.dir, entry.name));
      const stored = JSON.parse(text) as StoredGroup;
      if (stored?.id) this.groups.set(stored.id, stored);
    }
  }

  async save(group: StoredGroup): Promise<void> {
    this.groups.set(group.id, group);
    await Deno.writeTextFile(
      join(this.dir, `${group.id}.json`),
      JSON.stringify(group, null, 2) + "\n",
    );
  }

  get(id: string): StoredGroup | undefined {
    return this.groups.get(id);
  }

  list(): StoredGroup[] {
    return [...this.groups.values()].sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt)
    );
  }
}
