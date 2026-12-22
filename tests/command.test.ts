// The dashboard's command, executed by the real Bash with curl replaced by a function that prints the body.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { chatCommand, SAMPLE_QUESTION } from '../src/lib/command.ts';

const body = (question: string) => JSON.parse(execFileSync('bash', ['--noprofile', '--norc', '-c',
	`curl() { cat > /dev/null; printf %s "\${@: -1}"; }\n${chatCommand('http://127.0.0.1:1', 'r-1', question)}`],
	{ encoding: 'utf8', env: { PATH: process.env.PATH, HOME: '/expanded', GANNET_KEY: 'synthetic' } }));

test('a question passes through Bash and JSON unchanged', () => {
	for (const question of [SAMPLE_QUESTION, `It's "late": $HOME \`id\` $(id) \\n !! ' '\\'' 遅い?\nSecond line\t\u2028end`]) {
		assert.deepEqual(body(question).messages, [{ role: 'user', content: question }]);
	}
});

test('the body carries the question and an output limit, and no count of its own', () => {
	assert.deepEqual(body('Hello?'), {
		request: 'r-1', model: 'deepseek-v4.1-flash-1214', messages: [{ role: 'user', content: 'Hello?' }], max_output_tokens: 2000
	});
});
