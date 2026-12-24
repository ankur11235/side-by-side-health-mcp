// A stand-in for Cloudflare's tool, used only by the tests. It contacts nothing:
// it just reports back what it was asked to do and what arrived on its input pipe.
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  const args = process.argv.slice(2);
  if (args.includes('FAIL_ME')) {
    console.error('pretend failure for ' + args.join(' '));
    process.exit(1);
  }
  console.log(JSON.stringify({ args, input }));
});
