const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');
const { test } = require('node:test');

const guard = path.join(__dirname, 'guard.js');

// Проверяем решение PreToolUse. Текст команды получает только guard.js через stdin.
function check(command, blocked, tool = 'PowerShell') {
  const codex = tool === 'PowerShell';
  const result = spawnSync(process.execPath, codex ? [guard, '--codex'] : [guard], {
    input: JSON.stringify({ tool_name: tool, tool_input: { command } }),
    encoding: 'utf8',
    env: { ...process.env, CLAUDE_PROJECT_DIR: process.cwd() },
  });
  assert.ifError(result.error);
  const context = JSON.stringify(command) + ': ' + result.stderr;
  assert.equal(result.status, blocked && !codex ? 2 : 0, context);
  if (codex && blocked) {
    const { hookSpecificOutput } = JSON.parse(result.stdout);
    assert.equal(hookSpecificOutput.permissionDecision, 'deny', context);
    assert.match(hookSpecificOutput.permissionDecisionReason, /core\.hooksPath/i);
  } else if (blocked) {
    assert.match(result.stderr, /core\.hooksPath/i);
  } else {
    assert.equal(result.stdout, '', context);
  }
}

for (const [label, eol] of [['LF', '\n'], ['CRLF', '\r\n']]) {
  for (const read of ['git config core.hooksPath', 'git config --get core.hooksPath', 'git config get core.hooksPath']) {
    test(label + ' допускает чтение: ' + read, () => {
      check(read + eol + 'git status -sb', false);
      check(read + ' \t' + eol + '  set value', false, 'Bash');
    });
  }

  for (const args of [
    'core.hooksPath other',
    '--local core.hooksPath\tother',
    '--global --add core.hooksPath other',
    '--replace-all core.hooksPath other',
    'set core.hooksPath other',
    '--unset core.hooksPath',
    '--unset-all core.hooksPath',
    'unset core.hooksPath',
    '--edit core.hooksPath',
    'edit core.hooksPath',
  ]) {
    test(label + ' запрещает изменение: ' + args, () => {
      const change = 'git config ' + args;
      check(change + eol + 'git status', true, 'Bash');
      check('git config --get core.hooksPath' + eol + '  ' + change, true);
    });
  }
}

test('чтение в конвейере и временное переопределение пути', () => {
  check('git config --get core.hooksPath | Out-String', false);
  check('git -c core.hooksPath=other status', true);
});
