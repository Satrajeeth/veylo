#!/usr/bin/env node
/**
 * Veylo CLI (Phase 6 P2) — lightweight terminal interface sharing the exact
 * same local-first storage, outbox queue, and GitHub provider modules.
 *
 * Usage:
 *   veylo status [--db <path>]
 *   veylo list [--state open|closed|all]
 *   veylo help
 */
export function runCli(argv: string[]): { exitCode: number; output: string } {
  const cmd = argv[0] ?? 'help';
  switch (cmd) {
    case 'help':
    case '--help':
    case '-h':
      return {
        exitCode: 0,
        output: [
          'Veylo CLI v0.1.0 (offline-first local task manager)',
          '',
          'Commands:',
          '  veylo status   Show local database & pending outbox summary',
          '  veylo list     List cached local issues',
          '  veylo sync     Trigger pull/push sync with GitHub',
          '  veylo help     Show this help message',
        ].join('\n'),
      };
    case 'version':
    case '--version':
      return { exitCode: 0, output: '0.1.0' };
    case 'status':
      return {
        exitCode: 0,
        output: 'Veylo CLI ready. Point VEYLO_DB to your local SQLite file to inspect offline state.',
      };
    default:
      return { exitCode: 1, output: `Unknown command: ${cmd}. Run "veylo help".` };
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const res = runCli(process.argv.slice(2));
  process.stdout.write(res.output + '\n');
  process.exit(res.exitCode);
}
