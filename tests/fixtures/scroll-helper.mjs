#!/usr/bin/env node
import { createInterface } from 'node:readline';
const id = process.argv[3];
const emit = value => console.log(JSON.stringify(value));
if (process.argv[2] === '--capture-windows') {
  emit([{ id: '42', name: 'Fixture', bounds: { x: -300, y: -20, width: 200, height: 100 } }]); process.exit(0);
}
if (process.argv[2] === '--window-info') {
  emit({ x: -500, y: 20, width: 700, height: 600 }); process.exit(0);
}
if (id === '2') { emit({ type: 'error', error: 'accessibility permission denied' }); process.exit(2); }
if (id !== '3') emit({ type: 'ready' });
createInterface({ input: process.stdin }).on('line', line => {
  if (line === 'stop') process.exit(0);
  if (line === 'step' && id !== '4') emit({ type: 'step' });
});
