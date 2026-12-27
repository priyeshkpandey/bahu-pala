import { run } from './run.ts';

run({ env: process.env, log: (l) => console.log(l) })
  .then((r) => {
    if (r.failed) {
      console.log(
        `::error::PR Risk Gate: risk band ${r.report?.band} is at or above the fail-on threshold.`,
      );
      process.exitCode = 1;
    }
  })
  .catch((e: unknown) => {
    // Our failure must never block a pull request.
    console.log(
      `::warning::PR Risk Gate could not analyze this pull request: ${(e as Error).message}`,
    );
  });
