import type { FullConfig, Reporter, Suite, TestCase, TestResult } from '@playwright/test/reporter';

export default class CiProgressReporter implements Reporter {
  onBegin(_config: FullConfig, suite: Suite): void {
    console.log(`[e2e] starting ${suite.allTests().length} tests`);
  }

  onTestBegin(test: TestCase, result: TestResult): void {
    console.log(`[e2e] START ${describe(test)} worker=${result.workerIndex} retry=${result.retry}`);
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    console.log(
      `[e2e] END   ${describe(test)} status=${result.status} duration=${result.duration}ms retry=${result.retry}`
    );
  }

  printsToStdio(): boolean {
    return false;
  }
}

function describe(test: TestCase): string {
  const project = test.parent.project()?.name ?? 'unknown';
  const file = test.location.file.split('/tests/').pop();
  return `[${project}] ${file}:${test.location.line} ${test.titlePath().slice(3).join(' > ')}`;
}
