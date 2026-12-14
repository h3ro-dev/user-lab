import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readJSON} from './serve.mjs';

export async function loadTest(site, options, out) {
  const reads = site.load.map(({path, name, contains}) => ({name, url: site.base + path, contains}));
  const output = resolve(out, 'k6-custom.json');
  const start = performance.now();
  const script = fileURLToPath(new URL('../scripts/load.js', import.meta.url));
  const processK6 = spawn('k6', ['run', '--quiet', '--no-usage-report', script], {
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, LAB_READS: JSON.stringify(reads), LAB_OUTPUT: output,
      LAB_VUS: String(options.vus), LAB_ITERATIONS: String(options.iterations), LAB_P95: String(options.p95 || ''),
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const code = await new Promise((done, fail) => {
    processK6.once('error', error => fail(error.code === 'ENOENT'
      ? Error('Install k6 and make it available on PATH to run the load suite.')
      : error));
    processK6.once('close', done);
  });
  const record = readJSON(output);
  const metrics = record.metrics;
  const completed = metrics.iterations.values.count;
  const failed = metrics.http_req_failed.values.rate;
  return {
    product: 'custom', scope: site.meta.product + ' · local HTTP reads',
    code, requested: options.iterations, completed, vus: options.vus,
    requests: metrics.http_reqs.values.count, durationMs: Math.round(performance.now() - start),
    rate: metrics.http_reqs.values.rate, checkRate: metrics.checks.values.rate,
    pairP95: metrics.pair_duration.values['p(95)'], checks: record.checks,
    p50: metrics.http_req_duration.values.med, p95: metrics.http_req_duration.values['p(95)'],
    p99: metrics.http_req_duration.values['p(99)'],
    status: code === 0 && completed === options.iterations && metrics.checks.values.rate === 1 && failed === 0
      ? 'pass' : 'fail',
  };
}
