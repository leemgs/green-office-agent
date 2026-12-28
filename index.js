const modes = ['attendance', 'post', 'lottery'];
const mode = process.argv[2];
const usage = 'Usage: node index.js <attendance|post|lottery>';

if (mode === '--help' || mode === '-h') {
  console.log(usage);
} else if (!modes.includes(mode) || process.argv.length !== 3) {
  console.error(usage);
  process.exitCode = 1;
} else {
  const { runBot } = require('./bot');
  runBot(mode).catch(err => {
    console.error('Fatal error:', err);
    process.exitCode = 1;
  });
}
