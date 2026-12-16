/** In-memory implementation of the store interface used by LocalBackend tests. */
export class MemoryStore {
  constructor() {
    this.progress = new Map();
    this.attempts = [];
    this.nextId = 1;
  }

  async open() {
    return this;
  }

  async getAllProgress() {
    return new Map(Array.from(this.progress, ([id, card]) => [id, { ...card }]));
  }

  async getProgress(wordId) {
    const card = this.progress.get(wordId);
    return card ? { ...card } : null;
  }

  async saveAnswer(card, attempt) {
    this.progress.set(card.wordId, { ...card });
    this.attempts.push({ id: this.nextId++, ...attempt });
  }

  async getAllAttempts() {
    return this.attempts.map((attempt) => ({ ...attempt }));
  }

  async reset() {
    this.progress.clear();
    this.attempts = [];
  }

  async exportData() {
    return {
      progress: Array.from(this.progress.values(), (card) => ({ ...card })),
      attempts: this.attempts.map((attempt) => ({ ...attempt })),
    };
  }

  async replaceAll(progressRows, attemptRows) {
    this.progress = new Map(progressRows.map((row) => [row.wordId, { ...row }]));
    this.attempts = attemptRows.map((row, index) => ({ id: index + 1, ...row }));
  }
}
