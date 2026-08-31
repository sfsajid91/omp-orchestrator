import { spawnWorker } from '../src/herdr.ts';

console.log('=== Testing Herdr Orchestrator Plugin Worker Spawn ===');

const result = await spawnWorker({
  title: 'verify plugin functionality',
  lane: 'fast',
  model: 'google-antigravity/gemini-3.7-flash',
  thinking: 'high',
  prompt:
    'Verify that the @sfsajid91/omp-orchestrator plugin is built and linked in OMP. Return a 2-sentence confirmation of its status.',
  timeout: 300000,
});

console.log('Result Status:', result.ok ? 'SUCCESS' : 'FAILED');
console.log('Worker Name:', result.name);
console.log('Tab ID:', result.tabId);
console.log('Model:', result.model);
console.log('Extracted Result:\n', result.result);

if (!result.ok) {
  console.error('Error:', result.error);
  process.exit(1);
}
