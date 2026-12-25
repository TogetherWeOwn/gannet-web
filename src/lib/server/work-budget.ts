export type WorkMeter = { steps: number };

class Budget {
	readonly #out = new Error('Out of work');
	readonly #most: number;
	readonly #meter?: WorkMeter;
	#steps = 0;
	#limit: number;
	constructor(most: number, meter?: WorkMeter) {
		this.#most = most;
		this.#limit = most;
		this.#meter = meter;
	}
	spend(work: number) {
		if ((this.#steps += work) > this.#limit) throw this.#out;
	}
	exhaust() {
		this.#steps = this.#most + 1;
		throw this.#out;
	}
	allow<T>(work: number, task: () => T): T | undefined {
		const before = this.#limit;
		if (this.#steps + work < this.#limit) this.#limit = this.#steps + work;
		try {
			return task();
		} catch (error) {
			if (error !== this.#out) throw error;
		} finally {
			this.#limit = before;
			if (this.#meter) this.#meter.steps = this.#steps;
		}
	}
	left() { return this.#steps <= this.#most; }
}

class Counted<T> implements Iterable<T> {
	readonly #budget: Budget;
	readonly #items: readonly T[];
	#reversed?: Iterable<T>;
	constructor(budget: Budget, items: readonly T[]) {
		this.#budget = budget;
		this.#items = items;
	}
	get length() { return this.#items.length; }
	[Symbol.iterator]() {
		this.#budget.spend(this.#items.length);
		return this.#items[Symbol.iterator]();
	}
	reversed(): Iterable<T> {
		if (!this.#reversed) {
			const budget = this.#budget, rev = this.#items.toReversed();
			this.#reversed = {
				[Symbol.iterator]() {
					budget.spend(rev.length);
					return rev[Symbol.iterator]();
				}
			};
		}
		return this.#reversed;
	}
	from(start: number): Iterable<T> {
		const budget = this.#budget, items = this.#items;
		return {
			[Symbol.iterator]() {
				let i = start;
				return {
					next() {
						if (i >= items.length) return { value: undefined, done: true };
						budget.spend(1);
						return { value: items[i++], done: false };
					}
				};
			}
		};
	}
	map<U>(fn: (item: T, index: number) => U): Counted<U> {
		const items = this.#items;
		this.#budget.spend(items.length);
		const next: U[] = [];
		for (let i = 0; i < items.length; i++) next.push(fn(items[i], i));
		return new Counted(this.#budget, next);
	}
	filter(pred: (item: T, index: number) => boolean): Counted<T> {
		const items = this.#items;
		this.#budget.spend(items.length);
		const next: T[] = [];
		for (let i = 0; i < items.length; i++) if (pred(items[i], i)) next.push(items[i]);
		return new Counted(this.#budget, next);
	}
	some(pred: (item: T, index: number) => boolean) {
		const items = this.#items;
		this.#budget.spend(items.length);
		for (let i = 0; i < items.length; i++) if (pred(items[i], i)) return true;
		return false;
	}
	every(pred: (item: T, index: number) => boolean) {
		const items = this.#items;
		this.#budget.spend(items.length);
		for (let i = 0; i < items.length; i++) if (!pred(items[i], i)) return false;
		return true;
	}
	find(pred: (item: T, index: number) => boolean) {
		const items = this.#items;
		this.#budget.spend(items.length);
		for (let i = 0; i < items.length; i++) if (pred(items[i], i)) return items[i];
		return undefined;
	}
	findIndex(pred: (item: T, index: number) => boolean) {
		const items = this.#items;
		this.#budget.spend(items.length);
		for (let i = 0; i < items.length; i++) if (pred(items[i], i)) return i;
		return -1;
	}
	sorted(compare: (a: T, b: T) => number): Counted<T> {
		this.#budget.spend(this.#items.length);
		return new Counted(this.#budget, this.#items.toSorted(compare));
	}
	at(index: number) {
		this.#budget.spend(1);
		return this.#items[index];
	}
}

class CountedNumbers extends Counted<number> {
	readonly #budget: Budget;
	readonly #nums: readonly number[];
	constructor(budget: Budget, items: readonly number[]) {
		super(budget, items);
		this.#budget = budget;
		this.#nums = items;
	}
	below(value: number) {
		this.#budget.spend(1);
		const items = this.#nums;
		let low = 0, high = items.length;
		while (low < high) {
			const middle = (low + high) >> 1;
			if (items[middle] < value) low = middle + 1;
			else high = middle;
		}
		return low;
	}
	slice(from: number, to?: number): CountedNumbers {
		const items = this.#nums;
		const start = from > 0 ? from : 0, end = to !== undefined && to < items.length ? to : items.length;
		this.#budget.spend(end > start ? end - start : 0);
		return new CountedNumbers(this.#budget, items.slice(start, end));
	}
}

class CountedList<T> extends Counted<T> {
	readonly #budget: Budget;
	readonly #mut: T[];
	constructor(budget: Budget, items: T[] = []) {
		super(budget, items);
		this.#budget = budget;
		this.#mut = items;
	}
	override reversed(): Iterable<T> {
		const budget = this.#budget, items = this.#mut;
		return {
			[Symbol.iterator]() {
				budget.spend(items.length);
				return items.toReversed()[Symbol.iterator]();
			}
		};
	}
	push(item: T) {
		this.#budget.spend(1);
		this.#mut.push(item);
	}
	sort(compare: (a: T, b: T) => number) {
		this.#budget.spend(this.#mut.length);
		this.#mut.sort(compare);
	}
	remove(item: T) {
		this.#budget.spend(this.#mut.length);
		const index = this.#mut.indexOf(item);
		if (index >= 0) this.#mut.splice(index, 1);
	}
	seal(): Counted<T> {
		return new Counted(this.#budget, this.#mut);
	}
}

class Chain<T> {
	readonly #budget: Budget;
	readonly #items: (T | undefined)[] = [];
	constructor(budget: Budget) {
		this.#budget = budget;
	}
	set(index: number, value: T) { this.#items[index] = value; }
	walk(start: number, next: (item: T) => number): Iterable<T> {
		const budget = this.#budget, items = this.#items;
		return {
			[Symbol.iterator]() {
				const seen = new Set<number>();
				let at = start;
				return {
					next() {
						if (at < 0 || seen.has(at)) return { value: undefined, done: true };
						const item = items[at];
						if (!item) return { value: undefined, done: true };
						seen.add(at);
						budget.spend(1);
						at = next(item);
						return { value: item, done: false };
					}
				};
			}
		};
	}
}

declare const boxBrand: unique symbol;
declare const planBrand: unique symbol;
export type Box = { readonly [boxBrand]: true; low: number[]; high: number[]; least: number[][]; most: number[][] };
export type Plan = { readonly [planBrand]: true; counts: number[][]; finish(): Plan };
export type { Chain, Counted, CountedList, CountedNumbers };

export function allowance(most: number, meter?: WorkMeter) {
	const budget = new Budget(most, meter);
	return {
		list: <T>(items: readonly T[]) => new Counted(budget, items),
		numbers: (items: readonly number[]) => new CountedNumbers(budget, items),
		mutable: <T>() => new CountedList<T>(budget),
		chain: <T>() => new Chain<T>(budget),
		boxes: (cells: number) => ({
			start(low: number[], high: number[], least: number[][], most: number[][]): Box {
				budget.spend(cells);
				return { low, high, least, most } as Box;
			},
			split(box: Box, life: number, key: number, count: number): [Box, Box] {
				budget.spend(cells);
				const fewer = {
					low: [...box.low],
					high: [...box.high],
					least: box.least.map(row => [...row]),
					most: box.most.with(life, box.most[life].with(key, count - 1))
				} as Box;
				const more = {
					low: box.low,
					high: box.high,
					least: box.least.with(life, box.least[life].with(key, count)),
					most: box.most.map(row => [...row])
				} as Box;
				return [fewer, more];
			},
			plan(box: Box): Plan {
				budget.spend(cells);
				const counts = box.least.map(row => row.map(() => 0));
				const built = {
					counts,
					finish() {
						for (const row of counts) for (let key = 1; key < row.length; key++) row[key] += row[key - 1];
						return built;
					}
				} as Plan;
				return built;
			}
		}),
		exhaust: () => budget.exhaust(),
		allow: <T>(work: number, task: () => T) => budget.allow(work, task),
		left: () => budget.left()
	};
}

export type Allowance = ReturnType<typeof allowance>;
