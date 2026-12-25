/**
 * What a test world observed, grouped by step. One step is one `When` of a
 * scenario; the lines noted during it are compared with the `Then` lines
 * that follow that `When` in the feature file.
 */
export class StepLog {
    readonly #finished: string[][] = [];
    #current: string[] | undefined;

    /**
     * Runs one move of the world. Lines noted while it runs belong to this
     * step. A move that returns a promise is awaited before the step closes.
     */
    during(move: () => Promise<void>): Promise<void>;
    during(move: () => void): void;
    during(move: () => void | Promise<void>): void | Promise<void> {
        if (this.#current) {
            throw new Error('a step is already running: steps do not nest');
        }
        const lines: string[] = [];
        this.#current = lines;
        const close = (): void => {
            this.#finished.push(lines);
            this.#current = undefined;
        };
        let result: void | Promise<void>;
        try {
            result = move();
        } catch (error) {
            close();
            throw error;
        }
        if (result instanceof Promise) {
            return result.finally(close);
        }
        close();
    }

    /** Records lines as outcomes of the step that is running. */
    note(...lines: readonly string[]): void {
        if (!this.#current) {
            throw new Error(`"${lines[0] ?? ''}" is noted outside a step`);
        }
        this.#current.push(...lines);
    }

    /** One list of noted lines per finished step, in the order they ran. */
    byStep(): string[][] {
        return this.#finished.map((lines) => [...lines]);
    }
}
