// Session storage survives service-worker suspension, but not a browser restart.
export class TaskSessions {
  constructor(storage, makeId = () => crypto.randomUUID()) {
    this.storage = storage;
    this.makeId = makeId;
    this.queues = new Map();
  }
  run(tabId, operation) {
    const previous = this.queues.get(tabId) || Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      const key = `compass:${tabId}`;
      return operation((await this.storage.get(key))[key], key);
    });
    this.queues.set(tabId, next);
    void next.finally(() => { if (this.queues.get(tabId) === next) this.queues.delete(tabId); }).catch(() => {});
    return next;
  }
  begin(tabId, task) {
    return this.run(tabId, async (_, key) => {
      const session = { id: this.makeId(), task, active: true, requestId: null, confirmationRequestId: null, stepsSinceConfirmation: 0, lastActionId: null };
      await this.storage.set({ [key]: session });
      return session;
    });
  }
  get(tabId) { return this.run(tabId, session => session?.active ? session : null); }
  recordStep(tabId, id, actionId) {
    return this.run(tabId, async (session, key) => {
      if (!session?.active || session.id !== id || session.confirmationRequestId) throw new Error("This task is stopped or awaiting confirmation.");
      const steps = (session.stepsSinceConfirmation || 0) + (session.lastActionId === actionId ? 0 : 1);
      await this.storage.set({ [key]: { ...session, stepsSinceConfirmation: steps, lastActionId: actionId } });
      return steps;
    });
  }
  cancel(tabId, id) {
    return this.run(tabId, async (session, key) => {
      if (session?.id === id) await this.storage.remove(key);
    });
  }
  remove(tabId) { return this.run(tabId, (_, key) => this.storage.remove(key)); }
  invalidate(tabId) {
    return this.run(tabId, async (session, key) => {
      if (session?.active) await this.storage.set({ [key]: { ...session, requestId: null, confirmationRequestId: null } });
    });
  }
  claim(tabId, id, requestId) {
    return this.run(tabId, async (session, key) => {
      if (!session?.active || session.id !== id) throw new Error("This task has stopped. Start a new task from DOMCompass.");
      await this.storage.set({ [key]: { ...session, requestId, confirmationRequestId: null } });
      return session;
    });
  }
  finish(tabId, id, requestId, requiresConfirmation) {
    return this.run(tabId, async (session, key) => {
      if (!session?.active || session.id !== id || session.requestId !== requestId) return false;
      // An AI result alone never completes the task.
      await this.storage.set({ [key]: { ...session, confirmationRequestId: requiresConfirmation ? requestId : null } });
      return true;
    });
  }
  confirm(tabId, id, requestId, accepted) {
    return this.run(tabId, async (session, key) => {
      if (!session?.active || session.id !== id || session.requestId !== requestId || session.confirmationRequestId !== requestId) return false;
      await this.storage.set({ [key]: { ...session, active: !accepted, requestId: accepted ? null : requestId, confirmationRequestId: null,
        stepsSinceConfirmation: accepted ? 0 : (session.stepsSinceConfirmation || 0), lastActionId: accepted ? null : session.lastActionId } });
      return true;
    });
  }
}
