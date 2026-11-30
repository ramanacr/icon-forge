export class ProjectWriteLock {
  private readonly name: string;
  private readonly channel: BroadcastChannel;
  private readonly flush: () => Promise<void>;
  private state: 'writer' | 'readonly' = 'readonly';
  private releaseHeld: (() => void) | null = null;
  private heldRequest: Promise<void> | null = null;
  private readonly revisionListeners = new Set<(revision: number) => void>();
  private readonly modeListeners = new Set<(mode: 'writer' | 'readonly') => void>();

  private constructor(projectId: string, flush: () => Promise<void>) {
    this.name = `iconforge:project:${projectId}`;
    this.flush = flush;
    this.channel = new BroadcastChannel(this.name);
    this.channel.addEventListener('message', event => { void this.onMessage(event.data); });
  }

  static async open(projectId: string, flush: () => Promise<void>): Promise<ProjectWriteLock> {
    if (!navigator.locks || !globalThis.BroadcastChannel) throw new TypeError('project-lock.unsupported');
    const instance = new ProjectWriteLock(projectId, flush);
    await instance.tryAcquire();
    return instance;
  }

  get mode(): 'writer' | 'readonly' { return this.state; }

  onModeChange(callback: (mode: 'writer' | 'readonly') => void): () => void {
    this.modeListeners.add(callback);
    return () => { this.modeListeners.delete(callback); };
  }

  private setMode(mode: 'writer' | 'readonly'): void {
    this.state = mode;
    for (const listener of this.modeListeners) listener(mode);
  }

  onRevision(callback: (revision: number) => void): () => void {
    this.revisionListeners.add(callback);
    return () => { this.revisionListeners.delete(callback); };
  }

  publishRevision(revision: number): void {
    if (this.state !== 'writer') throw new TypeError('project-lock.readonly');
    if (!Number.isSafeInteger(revision) || revision < 0) throw new TypeError('project-lock.revision.invalid');
    this.channel.postMessage({ type: 'revision', revision });
  }

  private async tryAcquire(): Promise<boolean> {
    let decide!: (value: boolean) => void;
    let fail!: (error: unknown) => void;
    const acquired = new Promise<boolean>((resolve, reject) => { decide = resolve; fail = reject; });
    this.heldRequest = navigator.locks.request(this.name, { mode: 'exclusive', ifAvailable: true }, async lock => {
      if (!lock) { decide(false); return; }
      this.setMode('writer');
      decide(true);
      await new Promise<void>(resolve => { this.releaseHeld = resolve; });
    });
    void this.heldRequest.catch(fail);
    return acquired;
  }

  private async release(): Promise<void> {
    this.releaseHeld?.();
    this.releaseHeld = null;
    await this.heldRequest;
    this.heldRequest = null;
    this.setMode('readonly');
  }

  private async onMessage(data: unknown): Promise<void> {
    if (typeof data === 'object' && data !== null && 'type' in data && data.type === 'revision'
      && 'revision' in data && Number.isSafeInteger(data.revision) && Number(data.revision) >= 0) {
      if (this.state === 'readonly') for (const listener of this.revisionListeners) listener(Number(data.revision));
      return;
    }
    if (typeof data !== 'object' || data === null || !('type' in data) || data.type !== 'takeover' || this.state !== 'writer') return;
    try {
      await this.flush();
      await this.release();
      this.channel.postMessage({ type: 'released' });
    } catch {
      this.channel.postMessage({ type: 'denied' });
    }
  }

  async takeOver(): Promise<boolean> {
    if (this.state === 'writer') return true;
    const released = await new Promise<boolean>(resolve => {
      const listener = (event: MessageEvent): void => {
        if (event.data?.type !== 'released' && event.data?.type !== 'denied') return;
        clearTimeout(timeout);
        this.channel.removeEventListener('message', listener);
        resolve(event.data.type === 'released');
      };
      const timeout = setTimeout(() => { this.channel.removeEventListener('message', listener); resolve(false); }, 5_000);
      this.channel.addEventListener('message', listener);
      this.channel.postMessage({ type: 'takeover' });
    });
    if (!released) return false;
    // The previous writer confirmed it released, but a browser may publish the freed lock to other contexts a moment later
    // (observed in WebKit under load): retry the non-blocking acquire briefly instead of reporting a failed takeover.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (await this.tryAcquire()) return true;
      await new Promise<void>(resolve => { setTimeout(resolve, 100); });
    }
    return false;
  }

  async close(): Promise<void> {
    if (this.state === 'writer') await this.release();
    this.revisionListeners.clear();
    this.modeListeners.clear();
    this.channel.close();
  }
}
