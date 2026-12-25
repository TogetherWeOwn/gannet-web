// Each entry is one change to src/lib/server/computer-view.ts: an ID, what it does, and [old text, new text] pairs.
const EV = '\tconst used = events.findIndex(', PL = '\t\t\tif (days.some(d => d.from >= gap)) return;';
const FT = 'return work.allow(MOST_STEPS, () => timeline(work, facts, use));', SH = '\tconst shapes = ids.map(id => {\n';
const RA = '\tconst { complete, as_of, active, retry_at, runs, storage, snapshots } = facts;\n', IM = 'import { MACHINE_SIZE }';
const NA = '\t\t\t\t\tif (renews) raise(few, key, 1 - shown);', LO = '\t\t\tif (low.some((time, i) => time > high[i])) return false;';
const before = (anchor, code) => [anchor, code + anchor];
const perEvent = (code) => before(EV, `\tfor (const _ of events) ${code}\n`);
export const defects = [
	['A01', 'place: gap scan not counted', ['\t\t\tspend(days.length);\n\t\t\tlet taken', '\t\t\tlet taken'], ['\t\t\t\tspend(days.length);\n', '']],
	['A02', 'place: kept-gap scan not counted', ['\t\t\t\tspend(kept.length);\n', '']],
	['A03', 'place: plan copy not counted', ['\t\tspend(cells);\n\t\tfor (const gap of gaps.toR', '\t\tfor (const gap of gaps.toR']],
	['A04', 'search: box copy not counted', ['\t\t\tspend(cells);\n\t\t\tconst fewer', '\t\t\tconst fewer']],
	['A05', 'timeline: owner job scan per snapshot', ['return latestOf(until[below(at, time) - 1] ?? 0, ...still', 'return latestOf(...jobs.filter(r => !r.takenBy && r.size === first.size && opened(r) < time).map(r => (r.stop ?? as_of) + DAY), 0, ...still']],
	['A06', 'requireAgreement: storage scan per unpaid snapshot', ['requireValid(!named.has(id))', 'requireValid(!storage.some(d => d.id === id || d.snapshot === id))']],
	['A07', 'requireAgreement: job scan per owner snapshot', ['started.has(size)', 'runs.some(r => r.start !== null && r.size === size)']],
	['A08', 'timeline: obeys reads all later events per event', ['const obeys = events.map(e => e.lastCommand);\n\tfor (let i = events.length - 2; i >= 0; i--) if (obeys[i + 1] < obeys[i]) obeys[i] = obeys[i + 1];', 'const obeys = events.map((_, i) => events.slice(i).reduce((m, e) => Math.min(m, e.lastCommand), Infinity));']],
	['A09', 'timeline: asked reads the events per event', ['noted.get(e.answers) ?? -1', '(e.answers ? events.findIndex(x => x.notes === e.answers) : -1)']],
	['A10', 'timeline: spans loop not counted', ['\t\t\tspend(1);\n\t\t\tif (spans.length', '\t\t\tif (spans.length']],
	['A11', 'timeline: lives by spans loop not counted', ['\t\t\tspend(1);\n\t\t\tif (++held', '\t\t\tif (++held']],
	['A12', 'narrow: round not counted', ['\t\t\tspend(work);\n', '']],
	['A13', 'date: round not counted', ['\t\t\tspend(reasons.length + limits.length);\n', '']],
	['A14', 'date: explain walk not counted', ['\t\t\t\tspend(reason.cuts.length + 1);\n', '']],
	['A15', 'timeline: parts setup not counted', ['\t\tspend(2 * parts.length);\n', '']],
	['C01', 'timeline: loop over a [...runs] copy per snapshot', [SH, `\tconst rawRuns = [...runs];\n${SH}\t\tfor (const r of rawRuns) if (r.id === '') return undefined as never;\n`]],
	['C02', 'timeline: Array.from(runs).some per snapshot', [SH, `\tconst rawRuns = Array.from(runs);\n${SH}\t\tif (rawRuns.some(r => r.id === '')) return undefined as never;\n`]],
	['C03', 'timeline: alias of obeys per event', before(EV, '\tconst alias = obeys;\n\tfor (const _ of events) for (const x of alias) if (x === -1) return false;\n')],
	['C04', 'timeline: helper in this module over latest per event', ['\nfunction timeline(', '\nfunction hasNegative(list: number[]) {\n\tfor (const x of list) if (x === -1) return true;\n\treturn false;\n}\n\nfunction timeline('], perEvent('if (hasNegative(latest)) return false;')],
	['C05', 'timeline: helper in another module over latest per event', before(IM, "import { hasNegative } from './zz-helper.ts';\n"), perEvent('if (hasNegative(latest)) return false;')],
	['C06', 'fitsTimeline: helper in another module over runs per storage row', before(IM, "import { hasBlank } from './zz-helper.ts';\n"), [FT, 'return work.allow(MOST_STEPS, () => facts.storage.some(() => hasBlank(facts.runs)) ? false : timeline(work, facts, use));']],
	['C07', 'fitsTimeline: storage by runs', before(FT, "for (const d of facts.storage) for (const r of facts.runs) if (d.id === r.id + '\\0') return false;\n\t")],
	['C08', 'fitsTimeline: storage by storage', before(FT, "for (const d of facts.storage) for (const r of facts.storage) if (d.id === r.id + '\\0') return false;\n\t")],
	['C09', 'requireAgreement: snapshots by storage', before(RA, "\tfor (const s of facts.snapshots) if (facts.storage.some(d => d.id === s.id + '\\0')) return false;\n")],
	['C10', 'requireAgreement: snapshots by snapshots', before(RA, "\tfor (const s of facts.snapshots) if (facts.snapshots.some(d => d.id === s.id + '\\0')) return false;\n")],
	['C11', 'timeline: obeys.some per event', perEvent('if (obeys.some(x => x === -1)) return false;')],
	['C12', 'timeline: latest.indexOf per event', perEvent('if (latest.indexOf(-1) >= 0) return false;')],
	['C13', 'timeline: index loop over obeys per event', before(EV, '\tfor (let i = 0; i < events.length; i++) for (let j = 0; j < obeys.length; j++) if (obeys[j] === -1) return false;\n')],
	['C14', 'timeline: generator over latest per event', before(EV, '\tfunction* negatives() { for (const x of latest) if (x === -1) yield x; }\n\tfor (const _ of events) for (const _x of negatives()) return false;\n')],
	['C15', 'timeline: latest.includes in a callback per event', before(EV, '\tif (events.some(() => latest.includes(-1))) return false;\n')],
	['C16', 'timeline: copy and sort of latest per event', perEvent('if ([...latest].sort((a, b) => a - b)[0] === -1) return false;')],
	['C17', 'place: room.reduce per gap', before(PL, '\t\t\tif (room.reduce((a, x) => (a < x ? a : x), 0) < 0) return;\n')],
	['C18', 'place: least.flatMap copy per gap', before(PL, '\t\t\tif (least.flatMap(c => c).includes(-1)) return;\n')],
	['C19', 'place: index loop over obeys per gap', before(PL, '\t\t\tfor (let j = 0; j < obeys.length; j++) if (obeys[j] === -1) return;\n')],
	['C20', 'narrow: low.includes per part', before(NA, '\t\t\t\t\tif (low.includes(-1)) return false;\n')],
	['C21', 'narrow: low by high per round', before(LO, '\t\t\tfor (const a of low) for (const c of high) if (a === -1 && c === -1) return false;\n')],
	['C22', 'date: times.some per reason that moves', before('\t\t\t\ttimes[to] = times[from] + by;', '\t\t\t\tif (times.some(x => x === -1)) return;\n')],
	['C23', 'date: index loop over high per reason', before('\t\t\t\tif (times[from] + by <= times[to]) continue;', '\t\t\t\tfor (let j = 0; j < high.length; j++) if (high[j] === -1) return;\n')],
	['C24', 'timeline: second budget per event', before(EV, '\tconst fresh = allowance(MOST_STEPS);\n\tif (fresh.allow(MOST_STEPS, () => { for (const _ of events) { fresh.spend(obeys.length); if (obeys.includes(-1)) return true; } return false; })) return false;\n')],
	['C25', 'narrow: open.slice(0, -1) copy per part', before(NA, '\t\t\t\t\tif (open.slice(0, -1).length < 0) return false;\n')],
	['C26', 'search: box copy without spend, as A04', ['\t\t\tspend(cells);\n\t\t\tconst fewer', '\t\t\tconst fewer']],
	['C27', 'search: extra structuredClone(box) per box', ['const plan = narrow(box) &&', 'const plan = narrow(structuredClone(box)) && narrow(box) &&']],
	['C28', 'timeline: latest.some once (linear)', before(EV, '\tif (latest.some(x => x === -1)) return false;\n')],
	['C29', 'narrow: low.some once per round (linear)', before(LO, '\t\t\tif (low.some(x => x === -1)) return false;\n')]
];
export const helper = `export function hasNegative(list: readonly number[]) {
	for (const x of list) if (x === -1) return true;
	return false;
}
export function hasBlank(rows: readonly { id: string }[]) {
	return rows.some(r => r.id === '');
}
`;
