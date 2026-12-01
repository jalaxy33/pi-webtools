import assert from "node:assert/strict";

function format(value: unknown): string {
	if (typeof value === "string") return JSON.stringify(value);
	if (value === undefined) return "undefined";
	try {
		return JSON.stringify(value) ?? String(value);
	} catch {
		return String(value);
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function matchObject(actual: unknown, expected: unknown, path = "value"): void {
	if (expected === null || typeof expected !== "object") {
		assert.deepStrictEqual(actual, expected, `${path} does not match`);
		return;
	}
	if (Array.isArray(expected)) {
		assert.ok(Array.isArray(actual), `${path} is not an array`);
		assert.equal(actual.length, expected.length, `${path} length differs`);
		expected.forEach((value, index) => matchObject(actual[index], value, `${path}[${index}]`));
		return;
	}
	assert.ok(actual && typeof actual === "object", `${path} is not an object`);
	for (const [key, value] of Object.entries(expected)) {
		assert.ok(key in (actual as Record<string, unknown>), `${path} is missing ${key}`);
		matchObject((actual as Record<string, unknown>)[key], value, `${path}.${key}`);
	}
}

class Expectation {
	private actual: unknown;
	private negated: boolean;

	constructor(actual: unknown, negated: boolean) {
		this.actual = actual;
		this.negated = negated;
	}

	get not(): Expectation {
		return new Expectation(this.actual, !this.negated);
	}

	private check(pass: boolean, message: string): void {
		if (this.negated ? pass : !pass) assert.fail(`${this.negated ? "not " : ""}${message}`);
	}

	toBe(expected: unknown): void {
		this.check(Object.is(this.actual, expected), `expected ${format(this.actual)} to be ${format(expected)}`);
	}

	toEqual(expected: unknown): void {
		let pass = true;
		try {
			assert.deepStrictEqual(this.actual, expected);
		} catch {
			pass = false;
		}
		this.check(pass, `expected ${format(this.actual)} to equal ${format(expected)}`);
	}

	toMatchObject(expected: unknown): void {
		let pass = true;
		try {
			matchObject(this.actual, expected);
		} catch {
			pass = false;
		}
		this.check(pass, `expected ${format(this.actual)} to match ${format(expected)}`);
	}

	toBeNull(): void {
		this.check(this.actual === null, `expected ${format(this.actual)} to be null`);
	}

	toBeUndefined(): void {
		this.check(this.actual === undefined, `expected ${format(this.actual)} to be undefined`);
	}

	toBeGreaterThan(value: number): void {
		this.check(typeof this.actual === "number" && this.actual > value, `expected ${format(this.actual)} to be greater than ${value}`);
	}

	toBeLessThan(value: number): void {
		this.check(typeof this.actual === "number" && this.actual < value, `expected ${format(this.actual)} to be less than ${value}`);
	}

	toContain(value: unknown): void {
		let pass = false;
		if (typeof this.actual === "string") pass = this.actual.includes(String(value));
		else if (Array.isArray(this.actual)) {
			pass = this.actual.some((entry) => {
				try {
					assert.deepStrictEqual(entry, value);
					return true;
				} catch {
					return false;
				}
			});
		}
		this.check(pass, `expected ${format(this.actual)} to contain ${format(value)}`);
	}

	toHaveLength(length: number): void {
		const actual = this.actual as { length?: unknown };
		this.check(typeof actual?.length === "number" && actual.length === length, `expected length ${length}, got ${String(actual?.length)}`);
	}

	toStartWith(value: string): void {
		this.check(typeof this.actual === "string" && this.actual.startsWith(value), `expected ${format(this.actual)} to start with ${value}`);
	}

	toEndWith(value: string): void {
		this.check(typeof this.actual === "string" && this.actual.endsWith(value), `expected ${format(this.actual)} to end with ${value}`);
	}

	toThrow(expected?: unknown): void {
		if (typeof this.actual !== "function") throw new Error("toThrow expects a function");
		let threw = false;
		let error: unknown;
		try {
			this.actual();
		} catch (caught) {
			threw = true;
			error = caught;
		}
		if (!threw) {
			this.check(false, "expected function to throw");
			return;
		}
		if (expected !== undefined) {
			const message = errorMessage(error);
			const matches = expected instanceof RegExp ? expected.test(message) : message.includes(String(expected));
			this.check(matches, `expected error ${format(message)} to match ${String(expected)}`);
			return;
		}
		this.check(true, "expected function not to throw");
	}

	get rejects(): PromiseExpectation {
		return new PromiseExpectation(Promise.resolve(this.actual), this.negated);
	}

	get resolves(): PromiseExpectation {
		return new PromiseExpectation(Promise.resolve(this.actual), this.negated);
	}
}

class PromiseExpectation {
	private promise: Promise<unknown>;
	private negated: boolean;

	constructor(promise: Promise<unknown>, negated: boolean) {
		this.promise = promise;
		this.negated = negated;
	}

	private check(pass: boolean, message: string): void {
		if (this.negated ? pass : !pass) assert.fail(`${this.negated ? "not " : ""}${message}`);
	}

	async toThrow(expected?: unknown): Promise<void> {
		let threw = false;
		let error: unknown;
		try {
			await this.promise;
		} catch (caught) {
			threw = true;
			error = caught;
		}
		if (!threw) {
			this.check(false, "expected promise to reject");
			return;
		}
		if (expected !== undefined) {
			const message = errorMessage(error);
			const matches = expected instanceof RegExp ? expected.test(message) : message.includes(String(expected));
			this.check(matches, `expected rejection ${format(message)} to match ${String(expected)}`);
			return;
		}
		this.check(true, "expected promise not to reject");
	}

	async toBeUndefined(): Promise<void> {
		let value: unknown;
		let rejected = false;
		try {
			value = await this.promise;
		} catch (error) {
			rejected = true;
			value = error;
		}
		this.check(!rejected && value === undefined, `expected promise to resolve to undefined, got ${format(value)}`);
	}
}

export function expect(actual: unknown): Expectation {
	return new Expectation(actual, false);
}
