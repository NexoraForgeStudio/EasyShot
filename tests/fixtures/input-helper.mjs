#!/usr/bin/env node
const id = process.argv[3];
if (id === '2') {
  console.log(JSON.stringify({ type: 'error', error: 'Synthetic input permission denied' }));
} else if (id === '1') {
  console.log(JSON.stringify({ type: 'ready' }));
  setTimeout(() => console.log(JSON.stringify({ type: 'shortcut', label: 'Cmd+S' })), 30);
}
setInterval(() => {}, 1000);
